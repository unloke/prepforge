import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chess } from "chess.js";

const state = vi.hoisted(() => ({ busy: false, pending: false, maia: "ready", handheld: false, live: null, provider: null, rating: 1500, known: true, trees: {}, downloaded: null }));
const postJson = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => vi.fn());
const schedule = vi.hoisted(() => vi.fn());
vi.mock("./core/state.js", () => ({ appState: { ownerGeneration: 1 }, buildState: {}, notices: { isBusy: () => state.busy } }));
vi.mock("./core/api.js", () => ({ currentOwnerId: () => "me", api, postJson }));
vi.mock("./core/prefs.js", () => ({ effectiveMaiaRating: () => state.rating, maiaRatingKnown: () => state.known }));
vi.mock("./engine/engine-ladder.js", () => ({ isHandheld: () => state.handheld }));
vi.mock("./engine/engine-downloads.js", () => ({ refreshDownloads: async () => {}, downloadState: () => ({ phase: state.maia }), subscribeDownloads: (fn) => { state.downloaded = fn; return () => { state.downloaded = null; }; } }));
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
  Object.assign(state, { busy: false, pending: false, maia: "ready", handheld: false, live: null, rating: 1500, known: true, downloaded: null });
  state.provider = { batch: vi.fn(async (_type, { fens }) => fens.map(() => ({
    predictions: [{ move_uci: "c7c5", probability: 0.3 }, { move_uci: "d7d6", probability: 0.6 }] }))) };
  // The server: one revisionless store of odds per tree, as the routes keep it.
  const replies = (rep) => rep.nodes.filter((n) => n.depth % 2 === 0 && n.depth && n.is_enabled);
  postJson.mockReset().mockImplementation(async (_url, body) => {
    const rep = state.trees[body.repertoire_id];
    if (rep.rating !== body.rating) for (const n of rep.nodes) n.maia_probability = null;
    rep.rating = body.rating;
    for (const n of rep.nodes) n.maia_probability ??= body.probabilities[n.id] ?? null;
    return { probabilities: body.probabilities };
  });
  api.mockReset().mockImplementation(async (url) => {
    const id = new URL(url, "http://x").searchParams.get("repertoire_id");
    if (id) return { repertoire_id: id, revision: 7, color: "white", nodes: structuredClone(state.trees[id].nodes) };
    return { repertoires: Object.entries(state.trees).map(([id, rep]) => ({
      id, rating: rep.rating, replies: replies(rep).length, missing: replies(rep).filter((n) => n.maia_probability == null).length,
    })) };
  });
  schedule.mockReset();
  globalThis.document = { hidden: false };
  ({ buildState } = await import("./core/state.js"));
  const nodes = tree();
  state.trees = { r: { rating: 1500, nodes: structuredClone(nodes) } };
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
      { repertoire_id: "r", revision: 3, rating: 1500, probabilities: { c5: 0.3, d6: 0.6 } });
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

  it("recovers from a transient save error without disabling inference", async () => {
    postJson.mockRejectedValueOnce(new Error("offline"));
    await fill();
    expect(schedule).toHaveBeenCalledOnce();
    await fill();
    expect(Object.keys(postJson.mock.calls[1][1].probabilities)).toEqual(["c5", "d6"]);
  });

  it("adopts odds already written elsewhere and never loops on a stale revision", async () => {
    postJson.mockRejectedValueOnce(Object.assign(new Error("revision"), { status: 409 }));
    await fill();
    expect(schedule).not.toHaveBeenCalled();
    buildState.build.revision++;
    postJson.mockResolvedValueOnce({ probabilities: { c5: 0.2, d6: 0.4 } });
    await fill();
    expect(buildState.buildNodeById.get("c5").maia_probability).toBe(0.2);
    await fill();
    expect(postJson).toHaveBeenCalledTimes(2);
    expect(schedule).not.toHaveBeenCalled();
  });

  it("leaves someone else's tree alone and gives up after a Maia failure", async () => {
    // The server lists the caller's own repertoires only.
    const own = state.trees;
    state.trees = {};
    await fill();
    expect(state.provider.batch).not.toHaveBeenCalled();
    state.trees = own;
    state.provider.batch.mockRejectedValue(new Error("no memory"));
    await fill();
    await fill();
    expect(state.provider.batch).toHaveBeenCalledOnce();
    expect(schedule).not.toHaveBeenCalled();
  });

  it("fills the repertoires that are not open, after the open one", async () => {
    const nodes = tree().map((n) => (n.parent_id ? { ...n, id: `o-${n.id}`, parent_id: n.parent_id && `o-${n.parent_id}` } : { ...n, id: "o-root" }));
    state.trees = { other: { rating: null, nodes: nodes.map(({ fen, ...n }) => ({ ...n, fen_after: fen })) }, ...state.trees };
    await fill();
    expect(postJson.mock.calls.map(([, body]) => [body.repertoire_id, body.revision, Object.keys(body.probabilities)]))
      .toEqual([["r", 3, ["c5", "d6"]], ["other", 7, ["o-c5", "o-d6"]]]);
    await fill();
    expect(postJson).toHaveBeenCalledTimes(2);
  });

  it("reads the odds again once the player's strength has moved well away", async () => {
    await fill();
    state.rating = 1650; // a normal swing keeps what is there, and fills at that strength
    await fill();
    expect(postJson).toHaveBeenCalledOnce();
    state.rating = 1900;
    state.known = false; // the linked profile has not answered yet
    await fill();
    expect(postJson).toHaveBeenCalledOnce();
    state.known = true;
    state.provider.batch.mockImplementation(async (_type, { fens }) => fens.map(() => ({
      predictions: ["e7e5", "c7c5", "d7d6"].map((move_uci) => ({ move_uci, probability: 0.1 })) })));
    await fill();
    expect(state.provider.batch.mock.lastCall[1].rating).toBe(1900);
    expect(postJson.mock.lastCall[1]).toMatchObject({ rating: 1900, probabilities: { e5: 0.1, c5: 0.1, d6: 0.1 } });
    expect(buildState.buildNodeById.get("e5").maia_probability).toBe(0.1);
  });

  it("starts by itself when Maia has been downloaded", async () => {
    state.maia = "absent";
    await fill();
    state.downloaded();
    expect(schedule).not.toHaveBeenCalled();
    state.maia = "ready";
    state.downloaded();
    expect(schedule).toHaveBeenCalledOnce();
    expect(state.downloaded).toBeNull();
  });
});
