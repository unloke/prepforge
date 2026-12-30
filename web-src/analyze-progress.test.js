import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { loadCheckpoint, saveCheckpoint } from "./analyze-checkpoint.js";
import { engineIdentity } from "./engine/stockfish-provider.js";
import { interruptedRun, keepRun } from "./analyze-progress.js";

const A = "a w - - 0 1", B = "b b - - 0 1", C = "c w - - 1 2";
const run = { ownerId: "ann", pgn: "1. e4 e5", depth: 16, positions: [A, B, C] };
const engine = engineIdentity("lite");
const ev = (score_cp, depth = 16) => ({ score_cp, mate_in: null, best_move_uci: "e2e4", pv: ["e2e4"], depth, nodes: 9, pv_san: ["e4"] });
// The locks of one tab: a page that goes away gives up what it held.
function tab() {
  const held = new Set();
  const all = tab.all ??= [];
  all.push(held);
  vi.stubGlobal("navigator", { locks: { async request(name, _options, run) {
    if (all.some((names) => names.has(name))) return run(null);
    held.add(name);
    try { return await run({ name }); } finally { held.delete(name); }
  } } });
  return { close: () => held.clear() };
}

beforeEach(() => {
  tab.all = [];
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
// The write follows a second behind; reading the slot back lets the store settle.
const written = async (n) => {
  await vi.advanceTimersByTimeAsync(1000);
  for (let i = 0; i < 50 && (await loadCheckpoint("running", "ann")).evals.length !== n; i += 1);
};

describe("a review that is still running", () => {
  it("goes on after its page went away, from the positions it had finished", async () => {
    const page = tab();
    const keeper = await keepRun(run);
    keeper.add(A, ev(10), engine);
    keeper.add(B, ev(20, 12), engine); // node budget met before depth 16
    await written(2);
    expect(await interruptedRun("ann")).toBeNull(); // still running in this tab
    page.close();
    tab();
    expect(await interruptedRun("ann")).toMatchObject({ pgn: run.pgn, mode: "single" });
    const next = await keepRun(run);
    expect([...next.reads.keys()]).toEqual([A, B]);
    expect(next.reads.get(A)).toMatchObject({ score_cp: 10, depth: 16, engine });
  });

  it("is not resumed once it was stopped, but keeps its positions for the same game", async () => {
    tab();
    const keeper = await keepRun(run);
    keeper.add(A, ev(10), engine);
    await keeper.end("stopped");
    expect(await interruptedRun("ann")).toBeNull();
    const again = await keepRun(run);
    expect([...again.reads.keys()]).toEqual([A]);
    await again.end("stopped");
    expect((await keepRun({ ...run, depth: 18 })).reads.size).toBe(0); // a deeper review searches again
  });

  it("leaves nothing behind when it is done, and never looks like an unsaved review", async () => {
    tab();
    const keeper = await keepRun(run);
    keeper.add(A, ev(10), engine);
    expect(await loadCheckpoint(null, "ann")).toBeNull();
    await saveCheckpoint({ gameId: "g", ownerId: "ann", requestId: "r", savedAt: 1, evals: [] });
    expect(await loadCheckpoint(null, "ann")).toMatchObject({ gameId: "g" });
    await keeper.end("done");
    expect(await loadCheckpoint("running", "ann")).toBeNull();
  });

  it("stops coming back when it keeps dying without one more position", async () => {
    let page = tab();
    const keeper = await keepRun(run);
    keeper.add(A, ev(10), engine);
    await written(1);
    for (let i = 0; i < 3; i += 1) {
      page.close(); page = tab();
      expect(await interruptedRun("ann")).not.toBeNull();
      await keepRun(run);
    }
    page.close(); tab();
    expect(await interruptedRun("ann")).toBeNull();
  });

  it("does not write over the review another tab is running", async () => {
    tab();
    await keepRun(run);
    tab();
    const second = await keepRun({ ...run, pgn: "1. d4" });
    second.add(A, ev(5), engine);
    await second.end("done");
    expect(await loadCheckpoint("running", "ann")).toMatchObject({ pgn: run.pgn, running: true });
  });
});
