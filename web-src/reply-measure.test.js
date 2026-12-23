import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chess } from "chess.js";

const state = vi.hoisted(() => ({ busy: false, pending: false, maia: "ready", handheld: false, live: null, provider: null }));
const postJson = vi.hoisted(() => vi.fn());
const schedule = vi.hoisted(() => vi.fn());
vi.mock("./core/state.js", () => ({ appState: { ownerGeneration: 1 }, buildState: {}, notices: { isBusy: () => state.busy } }));
vi.mock("./core/api.js", () => ({ currentOwnerId: () => "me", postJson }));
vi.mock("./core/prefs.js", () => ({ effectiveMaiaRating: () => 1500 }));
vi.mock("./engine/engine-ladder.js", () => ({ isHandheld: () => state.handheld }));
vi.mock("./engine/engine-downloads.js", () => ({ refreshDownloads: async () => {}, downloadState: () => ({ phase: state.maia }) }));
vi.mock("./engine/maia3-provider.js", () => ({
  getSharedMaia3Provider: () => state.provider, peekSharedMaia3Provider: () => state.live,
}));

// White's 1.e4 against two replies, one of them measured, plus 1...c5 2.Nf3 d6.
function tree() {
  const nodes = [{ id: "root", parent_id: null, depth: 0, fen: new Chess().fen(), is_enabled: true, maia_probability: null }];
  const add = (id, parent, uci, extra = {}) => {
    const from = nodes.find((n) => n.id === parent);
    const chess = new Chess(from.fen);
    chess.move(uci);
    nodes.push({ id, parent_id: parent, depth: from.depth + 1, uci, fen: chess.fen(), is_enabled: true, maia_probability: null, ...extra });
  };
  add("e4", "root", "e2e4");
  add("e5", "e4", "e7e5", { maia_probability: 0.4 });
  add("c5", "e4", "c7c5");
  add("off", "e4", "a7a6", { is_enabled: false });
  add("nf3", "c5", "g1f3");
  add("d6", "nf3", "d7d6");
  return nodes;
}

let fill, buildState;
beforeEach(async () => {
  vi.resetModules();
  Object.assign(state, { busy: false, pending: false, maia: "ready", handheld: false, live: null });
  state.provider = { batch: vi.fn(async (_type, { fens }) => fens.map(() => ({
    predictions: [{ move_uci: "c7c5", probability: 0.3 }, { move_uci: "d7d6", probability: 0.6 }] }))) };
  postJson.mockReset().mockImplementation(async (_url, body) => ({ saved: Object.keys(body.probabilities) }));
  schedule.mockReset();
  globalThis.document = { hidden: false };
  ({ buildState } = await import("./core/state.js"));
  const nodes = tree();
  buildState.build = { repertoire_id: "r", revision: 3, color: "white", nodes };
  buildState.buildNodeById = new Map(nodes.map((n) => [n.id, n]));
  const { fillReplyOdds } = await import("./reply-measure.js");
  fill = () => fillReplyOdds({ hasPending: () => state.pending, retry: schedule });
});
afterEach(() => { delete globalThis.document; });

describe("reply odds", () => {
  it("fills only enabled opponent replies that have none, once", async () => {
    await fill();
    expect(postJson).toHaveBeenCalledExactlyOnceWith("/api/build/reply-probabilities",
      { repertoire_id: "r", revision: 3, probabilities: { c5: 0.3, d6: 0.6 } });
    expect(buildState.buildNodeById.get("c5").maia_probability).toBe(0.3);
    expect(buildState.buildNodeById.get("e5").maia_probability).toBe(0.4);
    await fill();
    expect(state.provider.batch).toHaveBeenCalledOnce();
    expect(schedule).not.toHaveBeenCalled();
  });

  it("never downloads Maia, and on a phone uses only one already running", async () => {
    state.maia = "absent";
    await fill();
    state.maia = "ready";
    state.handheld = true;
    await fill();
    expect(state.provider.batch).not.toHaveBeenCalled();
    state.live = { ...state.provider, isAvailable: () => true };
    await fill();
    expect(postJson).toHaveBeenCalledOnce();
  });

  it("waits for a running job or an unsaved edit, then carries on", async () => {
    state.busy = true;
    await fill();
    expect(state.provider.batch).not.toHaveBeenCalled();
    state.busy = false;
    state.pending = true;
    await fill();
    expect(state.provider.batch).not.toHaveBeenCalled();
    expect(schedule).toHaveBeenCalledTimes(2);
    state.pending = false;
    await fill();
    expect(postJson).toHaveBeenCalledOnce();
  });

  it("reads again what an edit kept from being saved", async () => {
    postJson.mockResolvedValueOnce({ saved: [] });
    await fill();
    expect(schedule).toHaveBeenCalledOnce();
    await fill();
    expect(Object.keys(postJson.mock.calls[1][1].probabilities)).toEqual(["c5", "d6"]);
  });

  it("leaves someone else's tree alone and gives up after a Maia failure", async () => {
    buildState.build.role = "edit";
    await fill();
    expect(state.provider.batch).not.toHaveBeenCalled();
    delete buildState.build.role;
    state.provider.batch.mockRejectedValue(new Error("no memory"));
    await fill();
    await fill();
    expect(state.provider.batch).toHaveBeenCalledOnce();
    expect(schedule).not.toHaveBeenCalled();
  });
});
