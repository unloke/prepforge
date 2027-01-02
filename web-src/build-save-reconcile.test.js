import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { indexBuildNodes } from "./build-tree.js";
import { createSyncController } from "./controllers/sync.js";
import { hasPendingBuildOpsFor, queueBuildOp, reapplyBuildOps, resolveBuildId } from "./build-ops.js";
import { appSource } from "./test-app-source.js";
import { appState as sharedState, buildState, trainState } from "./core/state.js";
import { resetState } from "./state/state-view.fixture.js";
import { postJson, setStatus, setStatusError } from "./core/api.js";

vi.mock("./core/api.js", async (orig) => ({ ...await orig(), currentOwnerId: () => "owner", OUTBOX_TAB_ID: "save-test",
  postJson: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn() }));
vi.mock("./build-entry.js", async (orig) => ({ ...await orig(), setBuildSync: vi.fn() }));

const source = appSource();
function compile(name, deps) {
  const at = source.indexOf(`function ${name}(`);
  const start = source.slice(at - 6, at) === "async " ? at - 6 : at;
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
}
const node = (id, parent_id, depth) => ({ id, parent_id, depth, fen: id, san: id, uci: id });
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const locks = new Map();
  vi.stubGlobal("localStorage", { getItem: k => locks.get(k),
    setItem: (k, v) => locks.set(k, v), removeItem: k => locks.delete(k) });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function harness() {
  const root = node("root", null, 0), saved = node("saved", "root", 1);
  const pending = node("tmp-next", "saved", 2);
  // The sync controller reads the shared state, so the harness fills that, each
  // field on the slice that owns it.
  const appState = resetState({
    build: { repertoire_id: "r", nodes: [root, saved, pending] },
    buildNodeById: new Map([root, saved, pending].map(n => [n.id, n])),
    buildCurrentNodeId: pending.id, buildIdMap: {},
    buildOps: [{ id: pending.id, repertoire_id: "r", do: "add", parent: saved.id, uci: pending.uci, shown: pending }],
    buildCuts: new Map(), buildSending: new Set(), buildSettled: [],
  });
  const positions = [];
  const deps = {
    appState: sharedState, buildState, trainState, coverageView: null, indexBuildNodes, announceRepertoireChanged: vi.fn(), updateBuildReadOnlyUi: vi.fn(), LAST_BUILD_KEY: "", LAST_BUILD_SIDE_KEY: "", writeLayoutPref: vi.fn(), buildMastery: { refresh: vi.fn() }, renderBuildRepHeader: vi.fn(),
    boards: { build: { setPosition: vi.fn(p => positions.push(p.fen)), setAnnotations: vi.fn() } },
    resolveBuildId, hasPendingBuildOpsFor, reapplyBuildOps, showBuildNodeLabel: vi.fn(), rememberBuildPlace: vi.fn(), buildNodePath: () => "",
    setBuildSync: vi.fn(), scheduleBuildFlush: vi.fn(), scheduleReplyMeasure: vi.fn(), renderBuildSync: vi.fn(), syncWorkspaceUrl: vi.fn(),
    boardInfo: vi.fn(async () => ({ legal_moves: [] })),
    document: { getElementById: () => ({}) }, buildView: { updateBuildTreeSelection: vi.fn() },
    renderBuilderTree: vi.fn(), engineWidget: { onBoardChanged: vi.fn() }, scheduleExplorerRefresh: vi.fn(),
  };
  deps.selectBuildNode = compile("selectBuildNode", deps);
  return { appState, deps, positions, hydrate: compile("hydrateBuild", deps),
    payload: { repertoire_id: "r", nodes: [root, saved] } };
}

describe("repertoire save reconciliation", () => {
  it("keeps the pending selection throughout the save response, without an ancestor repaint", async () => {
    const h = harness();
    await h.hydrate(h.payload, "tmp-next");
    expect(h.positions).toEqual(["tmp-next"]);
    expect(h.appState.buildCurrentNodeId).toBe("tmp-next");
    expect(h.deps.engineWidget.onBoardChanged).toHaveBeenCalledOnce();
    // The owner's mastery is its own read, asked for the tree that just landed.
    expect(h.deps.buildMastery.refresh).toHaveBeenCalledOnce();
  });

  it("chooses the nearest surviving ancestor when the selected line was removed", async () => {
    const h = harness();
    h.appState.buildOps = [];
    await h.hydrate(h.payload, "tmp-next");
    expect(h.positions).toEqual(["saved"]);
  });

  it("prunes pending deletions before painting the selected position", async () => {
    const h = harness();
    h.appState.buildOps = [{ id: "d", repertoire_id: "r", do: "delete", node: "saved" }];
    await h.hydrate(h.payload, "saved");
    expect(h.positions).toEqual(["root"]);
  });

  it("does not let delayed board data repaint an older selection", async () => {
    const h = harness();
    let finish;
    h.deps.boardInfo.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const old = h.deps.selectBuildNode("saved");
    await h.deps.selectBuildNode("tmp-next");
    finish({ legal_moves: [] });
    await old;
    expect(h.positions).toEqual(["tmp-next"]);
  });

  it("translates an acknowledged selection and its branch choice in one paint", async () => {
    const h = harness();
    h.appState.buildCurrentNodeId = "tmp-saved";
    h.appState.buildBranchChoiceId = "tmp-next";
    h.appState.buildIdMap["tmp-saved"] = "saved";
    await h.hydrate(h.payload, "tmp-saved");
    expect(h.positions).toEqual(["saved"]);
    expect(h.appState.buildBranchChoiceId).toBe("tmp-next");
  });

});

function syncHarness() {
  const h = harness();
  Object.assign(h.appState, { ownerGeneration: 1, trainSync: { pending: [] }, buildOps: [] });
  postJson.mockReset();
  setStatus.mockReset();
  setStatusError.mockReset();
  const controller = createSyncController({ captureBuildContext: () => () => true, hydrateBuild: h.hydrate });
  return { ...h, controller };
}

describe("repertoire durable save", () => {
  // Review of #325: an autosave that failed after the account changed put the
  // old account's moves back on the queue, which now belonged to the new
  // account. They stay in the old account's durable outbox instead.
  it("does not requeue a failed save into another account's queue", async () => {
    const h = syncHarness();
    let fail;
    postJson.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    queueBuildOp({ id: "tmp-old", do: "add", parent: "root", uci: "e2e4" });
    const saving = h.controller.flushBuildMoves();
    await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
    h.appState.ownerGeneration += 1; // someone else signed in while the save was in flight
    h.appState.buildOps = [];
    fail(Object.assign(new Error("Service unavailable"), { status: 503 }));
    expect(await saving).toBe(false);
    expect(h.appState.buildOps).toEqual([]);
  });
});
