// The edit queue against a server that behaves like the real one: edits applied in
// order, answered by id, remembered for a repeated request.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { buildState, trainState } from "./core/state.js";
import { hooks } from "./core/hooks.js";
import { postJson, setStatus, setStatusError } from "./core/api.js";
import { resetState } from "./state/state-view.fixture.js";
import { indexBuildNodes } from "./build-tree.js";
import { deleteBuildNodeLocal, drawOnBuildNode, editBuild, enableBuildNode, makeBuildMainline, noteBuildNode, queueBuildAdd,
  undoBuildEdit } from "./build-entry.js";
import { continuedElsewhere, hasPendingBuildOpsFor, isBuildNodeOff, queueBuildOp, reapplyBuildOps, resolveBuildId } from "./build-ops.js";
import { createSyncController } from "./controllers/sync.js";
import { composeOutboxMerge } from "./outbox-state.js";
import { buildOutbox } from "./build-outbox.js";
import { trainOutbox } from "./train-outbox.js";
import { loadDurableOutbox } from "./outbox-db.js";
import { MAX_BUILD_EDITS } from "./generated/shared-constants.js";

vi.mock("./core/api.js", async (orig) => ({ ...await orig(), currentOwnerId: () => "owner", OUTBOX_TAB_ID: "tab",
  activeViewName: () => "build", api: vi.fn(), postJson: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn(), keepaliveHeaders: () => ({}) }));
vi.mock("./core/problem-report.js", () => ({ reportGivenUp: vi.fn() }));
vi.mock("./coverage-entry.js", () => ({ scheduleReplyMeasure: vi.fn(), coverageView: null }));
vi.mock("./undo.js", () => {
  const cards = new Set();
  return {
    UNDO_TOAST_MS: 5000,
    showUndoToast: vi.fn(({ onCommit, onUndo }) => {
      const close = (run) => () => { if (cards.delete(commit)) return run(); };
      const commit = close(() => onCommit());
      commit.undo = close(() => onUndo());
      cards.add(commit);
      return commit;
    }),
    commitPendingUndos: () => { for (const commit of [...cards]) commit(); },
  };
});

const REP = "r";
const START = [["root", null], ["e4", "root", "e2e4"], ["e5", "e4", "e7e5"], ["nf3", "e5", "g1f3"], ["c5", "e4", "c7c5"]];

function server() {
  const nodes = new Map();
  const done = new Map();
  const history = [];
  let revision = 1, minted = 0;
  const put = (id, parent_id, uci = null) => nodes.set(id, { id, parent_id, uci, san: uci, depth: parent_id ? nodes.get(parent_id).depth + 1 : 0,
    fen_after: id, comment: "", arrows: [], circles: [], is_enabled: true, is_mainline: ![...nodes.values()].some((n) => n.parent_id === parent_id) });
  for (const row of START) put(...row);
  const line = (id) => [id, ...[...nodes.values()].filter((n) => n.parent_id === id).flatMap((n) => line(n.id))];
  const self = {
    nodes, line, offline: false, lose: false, requests: history,
    moves: (parent) => [...nodes.values()].filter((n) => n.parent_id === parent).map((n) => n.uci),
    payload: () => ({ repertoire_id: REP, color: "white", role: "owner", revision, nodes: [...nodes.values()].map((n) => structuredClone(n)) }),
    async post(path, body) {
      if (self.offline) throw new TypeError("Failed to fetch");
      history.push([path, structuredClone(body)]);
      if (path === "/api/build/activity/revert") {
        for (const node of done.get(body.revision)) nodes.set(node.id, node);
        revision += 1;
        return self.payload();
      }
      const reply = { role: "owner", ops: [], id_map: {}, revisions: {}, dropped: [], rejected: [], removed: [], nodes: [] };
      const real = (id) => reply.id_map[id] || done.get(id)?.id || id;
      const touched = new Set();
      for (const op of body.ops) {
        if (done.has(op.id)) { if (done.get(op.id).id) reply.id_map[op.id] = done.get(op.id).id; continue; }
        const node = nodes.get(real(op.do === "add" ? op.parent : op.node));
        if (op.uci === "bad") { reply.rejected.push({ op: op.id, message: "illegal" }); continue; }
        if (!node) { if (op.do !== "delete") reply.dropped.push(op.id); continue; }
        revision += 1;
        reply.revisions[op.id] = revision;
        done.set(op.id, {});
        if (op.do === "add") {
          const there = [...nodes.values()].find((n) => n.parent_id === node.id && n.uci === op.uci);
          const id = there?.id || `n${++minted}`;
          if (!there) put(id, node.id, op.uci);
          reply.id_map[op.id] = id;
          done.set(op.id, { id });
          touched.add(id);
        } else if (op.do === "delete") {
          const gone = line(node.id).map((id) => nodes.get(id));
          done.set(revision, gone);
          for (const { id } of gone) { nodes.delete(id); reply.removed.push(id); touched.delete(id); }
        } else {
          if (op.do === "note") node.comment = node.comment && ![op.was, op.value].includes(node.comment) ? `${node.comment}\n\n${op.value}` : op.value;
          if (op.do === "draw") Object.assign(node, { arrows: op.arrows, circles: op.circles });
          if (op.do === "enable") node.is_enabled = op.on;
          if (op.do === "mainline") for (const n of nodes.values()) if (n.parent_id === node.parent_id) n.is_mainline = n === node;
          touched.add(node.id);
        }
      }
      reply.revision = revision;
      reply.nodes = [...touched].map((id) => structuredClone(nodes.get(id)));
      if (self.lose) { self.lose = false; throw new TypeError("Failed to fetch"); }
      return reply;
    },
  };
  return self;
}

async function hydrate(payload, selected) {
  buildState.build = payload;
  buildState.buildNodeById = indexBuildNodes(payload.nodes);
  reapplyBuildOps();
  await select(resolveBuildId(selected));
}
async function select(id) {
  buildState.buildCurrentNodeId = buildState.buildNodeById.has(id) ? id : "root";
}

let remote, sync;
// A page load: this tab's memory is gone, the device's outbox and the server stay.
async function open() {
  resetState({ accountUserId: "owner", signedIn: true });
  trainState.trainSync = { pending: [], dirty: false, retry: 0 };
  Object.assign(buildState, { build: null, buildNodeById: new Map(), buildOps: [], buildSending: new Set(), buildSettled: [], buildCuts: new Map(),
    buildEdits: [], buildRevisions: {}, buildUndoCard: null, buildIdMap: {}, buildFlushTimer: null, buildFlushing: null,
    buildMutationSaving: null, buildSyncState: "saved", buildSyncRetry: 0 });
  sync = createSyncController({ captureBuildContext: () => () => true, hydrateBuild: hydrate });
  hooks.build = { selectBuildNode: select, syncViewHeads: vi.fn(), scheduleBuildFlush: sync.scheduleBuildFlush,
    setBuildSync: vi.fn(), session: { hydrateBuild: hydrate }, view: { renderBuilderTree: vi.fn() } };
  if (!remote.offline) await hydrate(remote.payload(), "root");
  await sync.restoreOutbox();
  if (!remote.offline) await hydrate(remote.payload(), "root");
}
let made = 0;
const move = (parent, uci) => {
  const id = `tmp-tab-${++made}`;
  const at = buildState.buildNodeById.get(parent);
  editBuild({ do: "add", shown: { id, parent_id: parent, uci, san: uci, depth: at.depth + 1, is_enabled: true } });
  return id;
};
const at = (id) => buildState.buildNodeById.get(resolveBuildId(id));
const shown = (parent) => buildState.build.nodes.filter((n) => n.parent_id === resolveBuildId(parent)).map((n) => n.uci);
const flush = () => sync.flushBuildMoves();
// Six seconds on: the Undo card another tab might have open is closed by now.
async function later(run) {
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
  try { return await run(); } finally { Date.now.mockRestore(); }
}
const undo = () => buildState.buildUndoCard.undo();

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("document", { getElementById: () => null, querySelector: (q) => (q.includes("inline-undo") && buildState.buildUndoCard
    ? { click: () => undo() } : null) });
  const locks = new Map();
  vi.stubGlobal("localStorage", { getItem: (k) => locks.get(k), setItem: (k, v) => locks.set(k, v), removeItem: (k) => locks.delete(k) });
  remote = server();
  postJson.mockReset().mockImplementation((...args) => remote.post(...args));
  setStatus.mockReset();
  setStatusError.mockReset();
  await open();
});
afterEach(() => { clearTimeout(buildState.buildFlushTimer); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("has the round that is open in Train read its moves again", async () => {
  trainState.smart = { sessionId: "s1" };
  move("e4", "g8f6");
  expect(trainState.smart.changed).toBe(true);
  trainState.smart = null;
});

describe("deleting a line", () => {
  it("goes out when the Undo card closes, whatever happens in between", async () => {
    await deleteBuildNodeLocal("e5");
    expect(shown("e4")).toEqual(["c7c5"]);
    // Leaving the tab saves what is ready; the card keeps its time.
    move("c5", "g1f3");
    await sync.settleBuildOutbox();
    expect(remote.moves("e4")).toEqual(["e7e5", "c7c5"]);
    expect(remote.moves("c5")).toEqual(["g1f3"]);
    expect(shown("e4")).toEqual(["c7c5"]);
    buildState.buildUndoCard();
    await flush();
    expect(remote.moves("e4")).toEqual(["c7c5"]);
    expect(shown("e4")).toEqual(["c7c5"]);
    expect(buildState.buildOps).toEqual([]);
  });

  it("puts the line back on Undo, with a teammate's change to it meanwhile", async () => {
    await deleteBuildNodeLocal("e5");
    remote.nodes.get("nf3").comment = "Theirs";
    postJson.mockImplementationOnce(async (path, body) => {
      const reply = await remote.post(path, body);
      return { ...reply, nodes: [...reply.nodes, structuredClone(remote.nodes.get("nf3"))] };
    });
    move("c5", "g1f3");
    await flush();
    expect(at("nf3")).toBeUndefined();
    await undo();
    expect(shown("e4").sort()).toEqual(["c7c5", "e7e5"]);
    expect(at("nf3").comment).toBe("Theirs");
    await flush();
    expect(remote.moves("e4")).toEqual(["e7e5", "c7c5"]);
  });

  it("is kept through a reload while the card was open, and through a lost connection", async () => {
    remote.offline = true;
    await deleteBuildNodeLocal("e5");
    await vi.waitFor(async () => expect((await stored()).build.ops).toHaveLength(1));
    remote.offline = false;
    await open();
    expect(shown("e4")).toEqual(["c7c5"]);
    expect(await flush()).toBe(true); // still inside the five seconds: nothing to send yet
    expect(remote.requests).toEqual([]);
    await later(flush);
    expect(remote.moves("e4")).toEqual(["c7c5"]);
  });

  it("keeps a move played again right after, also when the page closes at once", async () => {
    const beacons = [];
    vi.stubGlobal("fetch", (path, options) => { beacons.push([path, JSON.parse(options.body)]); return remote.post(...beacons.at(-1)); });
    await deleteBuildNodeLocal("e5");
    const again = move("e4", "e7e5");
    move(again, "f1c4");
    sync.beaconFlushBuild();
    expect(beacons).toHaveLength(1); // one request, so nothing can overtake
    expect(remote.moves("e4")).toEqual(["c7c5", "e7e5"]);
    const [line] = [...remote.nodes.values()].filter((n) => n.uci === "e7e5");
    expect(remote.moves(line.id)).toEqual(["f1c4"]);
  });

  it("is remembered when it is undone, repeated and offline", async () => {
    await deleteBuildNodeLocal("e5");
    await undo();
    remote.offline = true;
    await deleteBuildNodeLocal("e5");
    buildState.buildUndoCard();
    await flush();
    expect(hasPendingBuildOpsFor(REP)).toBe(true);
    remote.offline = false;
    await open();
    expect(shown("e4")).toEqual(["c7c5"]);
    await later(flush);
    expect(remote.moves("e4")).toEqual(["c7c5"]);
  });

  it("still happens when another repertoire is opened or made meanwhile", async () => {
    await deleteBuildNodeLocal("e5");
    buildState.build = { repertoire_id: "new", color: "white", role: "owner", revision: 1, nodes: [{ id: "x", parent_id: null, depth: 0 }] };
    buildState.buildNodeById = indexBuildNodes(buildState.build.nodes);
    buildState.buildUndoCard();
    await flush();
    expect(remote.moves("e4")).toEqual(["c7c5"]);
    expect(buildState.build.repertoire_id).toBe("new");
  });

  it("forgets a move the server never heard of", async () => {
    remote.offline = true;
    const a = move("c5", "g1f3");
    move(a, "d7d6");
    noteBuildNode(at(a), "Open Sicilian", "");
    await deleteBuildNodeLocal(a);
    buildState.buildUndoCard();
    expect(buildState.buildOps).toEqual([]);
  });

  it("deletes a move whose save is on its way", async () => {
    const a = move("c5", "g1f3");
    const saving = flush();
    await deleteBuildNodeLocal(a);
    buildState.buildUndoCard();
    await saving;
    expect(shown("c5")).toEqual([]);
    await flush();
    expect(remote.moves("c5")).toEqual([]);
    expect(buildState.buildOps).toEqual([]);
  });
});

describe("one mistaken delete after another", () => {
  it("offers the first again once the second is taken back", async () => {
    await deleteBuildNodeLocal("c5");
    await deleteBuildNodeLocal("e5"); // its card takes the first one's place
    await flush();
    expect(remote.moves("e4")).toEqual(["e7e5"]); // the second still waits
    await undo();
    expect(shown("e4")).toEqual(["e7e5"]);
    await undo();
    expect(shown("e4").sort()).toEqual(["c7c5", "e7e5"]);
    expect(buildState.buildEdits).toEqual([]);
    expect(buildState.buildUndoCard).toBeNull();
  });
});

describe("Ctrl/Cmd+Z takes back the last change", () => {
  it("leaves another repertoire's changes for when it is open again", async () => {
    await deleteBuildNodeLocal("c5");
    buildState.buildUndoCard();
    await flush();
    const mine = buildState.build;
    buildState.build = { ...mine, repertoire_id: "other" };
    await undoBuildEdit();
    expect(setStatus).toHaveBeenLastCalledWith("Nothing to undo");
    buildState.build = mine;
    await undoBuildEdit();
    expect(shown("e4").sort()).toEqual(["c7c5", "e7e5"]);
  });

  it("takes back everything one action added, and says nothing is left to save", async () => {
    const first = move("e5", "b1c3"), second = move("c5", "b1c3");
    buildState.buildEdits.splice(0, 2, { op: { do: "add", id: first, repertoire_id: REP }, inverse: [], also: [second] });
    await undoBuildEdit();
    expect([shown("e5"), shown("c5")]).toEqual([["g1f3"], []]);
    buildState.buildUndoCard();
    expect(buildState.buildOps).toEqual([]);
    expect(buildState.buildSyncState).toBe("saved");
  });

  it("whatever it was, one at a time", async () => {
    const a = move("c5", "g1f3");
    noteBuildNode(at(a), "Mine", "");
    drawOnBuildNode(at(a), ["Ge2e4"], []);
    drawOnBuildNode(at(a), ["Ge2e4", "Gd2d4"], []);
    enableBuildNode(at("e5"), false);
    makeBuildMainline(at("c5"));
    await flush();
    await undoBuildEdit();
    expect([at("e5").is_mainline, at("c5").is_mainline]).toEqual([true, false]);
    await undoBuildEdit();
    expect(at("e5").is_enabled).toBe(true);
    await undoBuildEdit();
    expect(at(a).arrows).toEqual(["Ge2e4"]);
    await undoBuildEdit();
    expect(at(a).arrows).toEqual([]);
    await undoBuildEdit();
    expect(at(a).comment).toBe("");
    expect(shown("c5")).toEqual(["g1f3"]);
    await undoBuildEdit();
    expect(shown("c5")).toEqual([]);
    buildState.buildUndoCard();
    await flush();
    expect(remote.moves("c5")).toEqual([]);
    expect(remote.nodes.get("e5")).toMatchObject({ is_enabled: true, is_mainline: true });
  });

  it("brings a deleted line back, before and after it was saved", async () => {
    move("c5", "b1c3");
    await deleteBuildNodeLocal("e5");
    await undoBuildEdit(); // the card is open
    expect(shown("e4").sort()).toEqual(["c7c5", "e7e5"]);
    expect(shown("c5")).toEqual(["b1c3"]);
    await deleteBuildNodeLocal("e5");
    buildState.buildUndoCard(); // waiting to be sent
    await undoBuildEdit();
    expect(shown("e5")).toEqual(["g1f3"]);
    await deleteBuildNodeLocal("e5");
    buildState.buildUndoCard();
    await flush(); // saved
    expect(remote.moves("e4")).toEqual(["c7c5"]);
    await undoBuildEdit();
    expect(remote.moves("e4").sort()).toEqual(["c7c5", "e7e5"]);
    expect(shown("e5")).toEqual(["g1f3"]);
  });

  it("says so when there is nothing left", async () => {
    await undoBuildEdit();
    expect(setStatus).toHaveBeenCalledWith("Nothing to undo");
  });
});

describe("notes, drawings and switches", () => {
  it("are kept without a connection and survive a reload", async () => {
    remote.offline = true;
    drawOnBuildNode(at("e4"), ["Ge2e4"], ["Rd4"]);
    noteBuildNode(at("e4"), "Plan", "");
    enableBuildNode(at("c5"), false);
    await flush();
    expect(buildState.buildSyncState).toBe("error");
    remote.offline = false;
    await open();
    expect(at("e4")).toMatchObject({ comment: "Plan", arrows: ["Ge2e4"], circles: ["Rd4"] });
    expect(at("c5").is_enabled).toBe(false);
    await flush();
    expect(remote.nodes.get("e4")).toMatchObject({ comment: "Plan", arrows: ["Ge2e4"], circles: ["Rd4"] });
    expect(buildState.buildSyncState).toBe("saved");
  });

  it("send one drawing for five arrows and tell what a note said before", async () => {
    for (let i = 1; i <= 5; i += 1) drawOnBuildNode(at("e4"), Array(i).fill("Ge2e4"), []);
    noteBuildNode(at("e4"), "One", "");
    noteBuildNode(at("e4"), "Two", "One");
    remote.nodes.get("e4").comment = "Theirs";
    await flush();
    expect(remote.requests[0][1].ops).toMatchObject([{ do: "draw", arrows: Array(5).fill("Ge2e4") }, { do: "note", value: "Two", was: "" }]);
    expect(at("e4").comment).toBe("Theirs\n\nTwo");
  });

  it("dim a whole line that is off, and bring it back with the way to it", () => {
    enableBuildNode(at("e4"), false);
    expect([at("nf3").is_enabled, isBuildNodeOff(at("nf3")), isBuildNodeOff(at("root"))]).toEqual([true, true, false]);
    enableBuildNode(at("c5"), false);
    enableBuildNode(at("e4"), true);
    expect(isBuildNodeOff(at("nf3"))).toBe(false);
    expect(isBuildNodeOff(at("c5"))).toBe(true); // it was switched off by itself
    enableBuildNode(at("e4"), false);
    enableBuildNode(at("nf3"), true);
    expect(isBuildNodeOff(at("nf3"))).toBe(false);
    enableBuildNode(at("nf3"), false);
    enableBuildNode(at("e5"), false);
    enableBuildNode(at("e5"), true);
    expect(isBuildNodeOff(at("nf3"))).toBe(true);
  });

  it("know a position the opponent reaches by another order of moves", () => {
    // The clocks differ between the two orders; the position is the same.
    const children = new Map([[at("e5").id, [at("nf3")]]]);
    const answered = (fen) => continuedElsewhere(children)({ fen });
    expect(answered(at("e5").fen.replace(/ \d+ \d+$/, " 7 9"))).toBe(true);
    expect(answered(at("nf3").fen)).toBe(false);
    enableBuildNode(at("nf3"), false);
    expect(answered(at("e5").fen)).toBe(false);
  });

  it("leave out characters no database keeps", async () => {
    noteBuildNode(at("e4"), "a\0b\ud800c \ud83d\ude00", "");
    expect(at("e4").comment).toBe("abc \ud83d\ude00");
  });
});

describe("saving", () => {
  it("saves once with three durable writes and remembers the ids", async () => {
    const writes = vi.spyOn(IDBObjectStore.prototype, "put");
    const a = move("c5", "g1f3");
    await select(a);
    expect(await flush()).toBe(true);
    expect(postJson).toHaveBeenCalledOnce();
    expect(postJson.mock.calls[0][1]).toMatchObject({ repertoire_id: REP, since: 1, ops: [{ id: a, do: "add", parent: "c5", uci: "g1f3" }] });
    expect(writes).toHaveBeenCalledTimes(3);
    writes.mockRestore();
    expect(buildState.buildCurrentNodeId).toBe("n1");
    expect((await stored()).build).toMatchObject({ ops: [], idMap: { [a]: "n1" }, settled: [a] });
  });

  it("keeps a move played during the request, under its real parent", async () => {
    const a = move("c5", "g1f3");
    const saving = flush();
    const b = move(a, "d7d6");
    await select(b);
    await saving;
    expect(buildState.buildSyncState).toBe("dirty");
    expect(at(b).parent_id).toBe("n1");
    expect(buildState.buildCurrentNodeId).toBe(b);
    await flush();
    expect(remote.moves("n1")).toEqual(["d7d6"]);
  });

  it("does an edit once when the answer to it was lost", async () => {
    const a = move("c5", "g1f3");
    remote.lose = true;
    expect(await flush()).toBe(false);
    expect(buildState.buildSyncState).toBe("error");
    move(a, "d7d6");
    await flush();
    expect(remote.moves("c5")).toEqual(["g1f3"]);
    expect(remote.moves("n1")).toEqual(["d7d6"]);
    expect(buildState.buildOps).toEqual([]);
  });

  it("tells about a refused edit once and saves the rest", async () => {
    move("c5", "bad");
    move("c5", "g1f3");
    await flush();
    expect(setStatusError).toHaveBeenCalledWith("1 edit could not be saved: illegal");
    expect(remote.moves("c5")).toEqual(["g1f3"]);
    expect(shown("c5")).toEqual(["g1f3"]);
    expect(buildState.buildOps).toEqual([]);
  });

  it("tells about edits to a line someone else deleted", async () => {
    move("c5", "g1f3");
    remote.nodes.delete("c5");
    await flush();
    expect(setStatus).toHaveBeenCalledWith("1 edit not saved: line deleted elsewhere", { severity: "warning" });
    expect(buildState.buildOps).toEqual([]);
  });

  it("finds the one edit a refused request is about", async () => {
    postJson.mockImplementation((path, body) => (body.ops.some((op) => op.value === "x")
      ? Promise.reject(Object.assign(new Error("No"), { status: 400 })) : remote.post(path, body)));
    noteBuildNode(at("e4"), "x", "");
    move("c5", "g1f3");
    expect(await flush()).toBe(false);
    expect(await flush()).toBe(false);
    expect(setStatusError).toHaveBeenCalledWith("1 edit could not be saved: No");
    expect(await flush()).toBe(true);
    expect(remote.moves("c5")).toEqual(["g1f3"]);
  });

  it("gives up a repertoire's edits when the right to edit is gone", async () => {
    postJson.mockRejectedValue(Object.assign(new Error("Read-only"), { status: 403, detail: "Read-only" }));
    move("c5", "g1f3");
    noteBuildNode(at("e4"), "x", "");
    await flush();
    expect(postJson).toHaveBeenCalledOnce();
    expect(setStatusError).toHaveBeenCalledWith("2 edits could not be saved: Read-only");
    expect(buildState.buildOps).toEqual([]);
  });

  it("does not call an edit unsaved when only showing it failed", async () => {
    sync = createSyncController({ captureBuildContext: () => () => true, hydrateBuild: async () => { throw new Error("paint"); } });
    move("c5", "g1f3");
    expect(await sync.flushBuildMoves()).toBe(true);
    expect(buildState.buildOps).toEqual([]);
    expect(setStatusError.mock.calls[0][0]).toMatch(/^Edits saved/);
  });

  it("saves edits of a repertoire that is not open, and long imports in parts", async () => {
    for (let i = 0; i < MAX_BUILD_EDITS + 5; i += 1) queueBuildAdd({ id: `tmp-${i}`, parent_id: "c5", uci: `m${i}`, depth: 3 });
    buildState.build = null;
    expect(await flush()).toBe(true);
    expect(await flush()).toBe(true);
    expect(remote.requests.map(([, body]) => body.ops.length)).toEqual([MAX_BUILD_EDITS, 5]);
    expect(remote.moves("c5")).toHaveLength(MAX_BUILD_EDITS + 5);
  });

  it("drains everything, an open Undo card included, for what needs the server's tree", async () => {
    await deleteBuildNodeLocal("e5");
    move("c5", "g1f3");
    await sync.hardFlushBuild();
    expect(buildState.buildOps).toEqual([]);
    expect(remote.moves("e4")).toEqual(["c7c5"]);
    remote.offline = true;
    move("c5", "b1c3");
    await expect(sync.hardFlushBuild()).rejects.toThrow(/not synced/);
  });

  it("queues under the real parent when it was named while the move was being worked out", () => {
    buildState.buildIdMap["tmp-parent"] = "c5";
    const op = queueBuildOp({ id: "tmp-x", do: "add", parent: "tmp-parent", uci: "g1f3", shown: { id: "tmp-x", uci: "g1f3" } });
    expect(op.shown.parent_id).toBe("c5");
    expect(shown("c5")).toEqual(["g1f3"]);
  });
});

function stored() {
  return loadDurableOutbox("owner", composeOutboxMerge([buildOutbox, trainOutbox]));
}
