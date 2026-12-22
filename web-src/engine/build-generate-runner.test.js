import { describe, it, expect } from "vitest";

import {
  createEngineCandidateAdapter,
  createMaiaPredictionAdapter,
  createChessAdapter,
  runBrowserBuildGenerate,
} from "./build-generate-runner.js";
import { SOURCE } from "./build-generator.js";
import { mainlineEnd } from "../build-tree.js";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
// Fool's mate — White is checkmated, no legal continuation.
const MATE_FEN = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";

import { pv, fakeEngineProvider, fakeMaiaProvider } from "./generation-providers.fixture.js";

describe("engine candidate adapter", () => {
  it("maps the top MultiPV lines to ranked White-POV candidates and reuses one provider", async () => {
    const provider = fakeEngineProvider({
      [START_FEN]: [pv(1, ["e2e4"], 30), pv(2, ["d2d4"], 20)],
      "fen2": [pv(1, ["g1f3"], 15)],
    });
    const adapter = createEngineCandidateAdapter(provider);

    const first = await adapter.candidates(START_FEN, 2);
    expect(first).toEqual([
      { moveUci: "e2e4", rank: 1, evaluation: { engine: "fake-sf", depth: 8, score_cp: 30, mate_in: null, best_move_uci: "e2e4", pv: ["e2e4"] } },
      { moveUci: "d2d4", rank: 2, evaluation: { engine: "fake-sf", depth: 8, score_cp: 20, mate_in: null, best_move_uci: "d2d4", pv: ["d2d4"] } },
    ]);

    await adapter.candidates("fen2", 1);
    // one open then one update (single reused worker), never two opens
    expect(provider.calls.filter((c) => c.type === "open").length).toBe(1);
    expect(provider.calls.filter((c) => c.type === "update").length).toBe(1);
  });

  it("requests the full count when within the cap (no silent clamp)", async () => {
    const provider = fakeEngineProvider({
      [START_FEN]: [pv(1, ["e2e4"], 30), pv(2, ["d2d4"], 25), pv(3, ["c2c4"], 20), pv(4, ["g1f3"], 15), pv(5, ["b1c3"], 10), pv(6, ["e2e3"], 5)],
    });
    const adapter = createEngineCandidateAdapter(provider, { maxMultipv: 6 });
    const out = await adapter.candidates(START_FEN, 6);
    expect(provider.calls[0].multipv).toBe(6); // requested 6, not clamped
    expect(out).toHaveLength(6);
  });

  it("THROWS when the requested count exceeds the provider cap (never silently under-serves)", async () => {
    const provider = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    const adapter = createEngineCandidateAdapter(provider, { maxMultipv: 5 });
    await expect(adapter.candidates(START_FEN, 6)).rejects.toThrow(/at most 5 candidate lines/);
    expect(provider.calls).toEqual([]); // never even opened a search
  });

  it("THROWS on search timeout instead of returning a partial candidate set", async () => {
    // provider that never finishes: still running, no depth reached.
    const provider = {
      kind: "wasm",
      calls: [],
      async open() { return; },
      async update() { return; },
      snapshot: () => ({ running: true, current_depth: 0, max_depth: 8, error: null, pvs: [] }),
      async close() {},
    };
    const adapter = createEngineCandidateAdapter(provider, { maxMultipv: 5, pollMs: 1, timeoutMs: 30 });
    await expect(adapter.candidates(START_FEN, 1)).rejects.toThrow(/timed out after 30ms/);
  });

  it("returns [] for a terminal position without opening the provider", async () => {
    const provider = fakeEngineProvider({});
    const adapter = createEngineCandidateAdapter(provider);
    const out = await adapter.candidates(MATE_FEN, 3);
    expect(out).toEqual([]);
    expect(provider.calls).toEqual([]);
  });

  it("throws AbortError when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    const adapter = createEngineCandidateAdapter(provider, { signal: controller.signal });
    await expect(adapter.candidates(START_FEN, 1)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("surfaces a provider error", async () => {
    const provider = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    provider.snapshot = () => ({ running: false, current_depth: 8, max_depth: 8, error: "engine died", pvs: [] });
    const adapter = createEngineCandidateAdapter(provider);
    await expect(adapter.candidates(START_FEN, 1)).rejects.toThrow(/engine died/);
  });
});

describe("maia prediction adapter", () => {
  it("passes the rating through and returns provider predictions", async () => {
    const provider = fakeMaiaProvider({ [START_FEN]: [{ move_uci: "e7e5", probability: 0.5, rank: 1 }] });
    const adapter = createMaiaPredictionAdapter(provider);
    const out = await adapter.predictions(START_FEN, 1900);
    expect(out).toEqual([{ move_uci: "e7e5", probability: 0.5, rank: 1 }]);
    expect(provider.calls).toEqual([{ fen: START_FEN, rating: 1900 }]);
  });

  it("passes through an empty (terminal) prediction list", async () => {
    const provider = fakeMaiaProvider({});
    const adapter = createMaiaPredictionAdapter(provider);
    expect(await adapter.predictions(START_FEN, 1500)).toEqual([]);
  });

  it("throws AbortError when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const adapter = createMaiaPredictionAdapter(fakeMaiaProvider({}), { signal: controller.signal });
    await expect(adapter.predictions(START_FEN, 1500)).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("chess adapter (real chess.js)", () => {
  const chess = createChessAdapter();
  it("reports side to move", () => {
    expect(chess.sideToMove(START_FEN)).toBe("white");
  });
  it("applies a legal move and returns the resulting fen", () => {
    const r = chess.applyUci(START_FEN, "e2e4");
    expect(r.uci).toBe("e2e4");
    expect(r.fenAfter.split(" ")[1]).toBe("b"); // black to move after 1.e4
  });
  it("returns null for an illegal move", () => {
    expect(chess.applyUci(START_FEN, "e2e5")).toBe(null);
  });
});

describe("orchestrator runBrowserBuildGenerate", () => {
  const build = {
    color: "white",
    repertoire_id: "r1",
    nodes: [
      { id: "anchor", parent_id: null, depth: 0, fen: START_FEN, side_to_move: "white", uci: null, source: "manual", is_mainline: true, is_prepared: false },
    ],
  };

  it("stops when the Coverage scan reaches its target, including an already prepared tree", async () => {
    const chess = createChessAdapter();
    const moves = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"];
    const nodes = [...build.nodes];
    const pvs = {}, reads = {};
    for (const [index, move] of moves.entries()) {
      const parent = nodes.at(-1);
      pvs[parent.fen] = [pv(1, [move], 15)];
      if (index % 2) reads[parent.fen] = [{ move_uci: move, probability: 0.9 }];
      nodes.push({ id: String(index), parent_id: parent.id, depth: index + 1, uci: move,
        fen: chess.applyUci(parent.fen, move).fenAfter, is_prepared: !(index % 2), is_mainline: true });
    }
    const progress = [];
    const options = {
      rootNodeId: "anchor", maiaRating: 1500, coverageTarget: 0.8,
      onCoverage: mass => progress.push(mass),
      createEngine: () => fakeEngineProvider(pvs), createMaia: () => fakeMaiaProvider(reads),
      isEngineAvailable: () => true,
    };
    const plan = await runBrowserBuildGenerate({ ...options, build });
    expect(plan.changes.map(c => c.moveUci)).toEqual(moves);
    expect(progress.at(-1)).toBeCloseTo(0.81);
    const existing = await runBrowserBuildGenerate({ ...options, build: { ...build, nodes } });
    expect(existing.changes).toEqual([]);
  });

  it("continues a prepared line from its last move, so Generate run again keeps extending it", async () => {
    const chess = createChessAdapter();
    const line = ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"];
    const nodes = [...build.nodes];
    for (const [index, move] of line.entries()) {
      const parent = nodes.at(-1);
      nodes.push({ id: String(index), parent_id: parent.id, depth: index + 1, uci: move,
        fen: chess.applyUci(parent.fen, move).fenAfter, is_prepared: !(index % 2), is_mainline: true });
    }
    const leaf = nodes.at(-1);
    const afterA6 = chess.applyUci(leaf.fen, "a7a6").fenAfter;
    const afterBa4 = chess.applyUci(afterA6, "b5a4").fenAfter;
    const pvs = { [leaf.fen]: [pv(1, ["a7a6"], 20)], [afterA6]: [pv(1, ["b5a4"], 25)], [afterBa4]: [pv(1, ["g8f6"], 20)] };
    const reads = { [leaf.fen]: [{ move_uci: "a7a6", probability: 0.95 }], [afterBa4]: [{ move_uci: "g8f6", probability: 0.95 }] };
    const options = {
      build: { ...build, nodes }, maiaRating: 1500, coverageTarget: 0.7,
      createEngine: () => fakeEngineProvider(pvs), createMaia: () => fakeMaiaProvider(reads),
      isEngineAvailable: () => true,
    };
    // Measured from the start, the line already covers its first two moves.
    expect((await runBrowserBuildGenerate({ ...options, rootNodeId: "anchor" })).changes).toEqual([]);
    // Build anchors Generate on the end of the line instead, and the line grows.
    const anchor = mainlineEnd({ revision: 1, nodes }, "anchor");
    expect(anchor).toBe(leaf.id);
    const plan = await runBrowserBuildGenerate({ ...options, rootNodeId: anchor });
    expect(plan.changes.slice(0, 2)).toMatchObject([
      { action: "planned_add", parentRef: leaf.id, moveUci: "a7a6", intendedMainline: true },
      { action: "planned_add", moveUci: "b5a4", intendedMainline: true },
    ]);
  });

  it("wires the real adapters end-to-end and tears the providers down", async () => {
    const engine = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    const maia = fakeMaiaProvider({});
    const plan = await runBrowserBuildGenerate({
      build,
      rootNodeId: "anchor",
      budget: 1,
      maiaRating: 1500,
      createEngine: () => engine,
      createMaia: () => maia,
      isEngineAvailable: () => true,
    });

    expect(plan.rootNodeId).toBe("anchor");
    expect(plan.addedCount).toBe(1);
    expect(plan.changes[0]).toMatchObject({ action: "planned_add", moveUci: "e2e4", source: SOURCE.GENERATED_STOCKFISH, parentRef: "anchor" });
    // providers torn down
    expect(engine.calls.some((c) => c.type === "close")).toBe(true);
    expect(maia.terminated).toBe(true);
  });

  it("builds the engine at the requested Stockfish depth (Settings → maxDepth)", async () => {
    const engine = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    const maia = fakeMaiaProvider({});
    let engineOpts = null;
    await runBrowserBuildGenerate({
      build,
      rootNodeId: "anchor",
      budget: 1,
      maiaRating: 1500,
      depth: 22, // a non-default Settings depth must reach the provider factory
      createEngine: (opts) => {
        engineOpts = opts;
        return engine;
      },
      createMaia: () => maia,
      isEngineAvailable: () => true,
    });
    expect(engineOpts).toMatchObject({ maxDepth: 22 });
  });

  it("defaults the engine depth when none is supplied", async () => {
    const engine = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    const maia = fakeMaiaProvider({});
    let engineOpts = null;
    await runBrowserBuildGenerate({
      build,
      rootNodeId: "anchor",
      budget: 1,
      maiaRating: 1500,
      createEngine: (opts) => {
        engineOpts = opts;
        return engine;
      },
      createMaia: () => maia,
      isEngineAvailable: () => true,
    });
    expect(engineOpts.maxDepth).toBe(8); // DEFAULT_GEN_DEPTH
  });

  it("borrows a shared maia provider: reuses it, never terminates it, and routes+clears its init-progress handler (Stage 4b)", async () => {
    const engine = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    const handlerLog = [];
    const sharedMaia = {
      ...fakeMaiaProvider({}),
      handlers: handlerLog,
      subscribeInitProgress() {
        handlerLog.push("set");
        return () => handlerLog.push("cleared");
      },
    };
    let factoryCalled = false;
    const plan = await runBrowserBuildGenerate({
      build,
      rootNodeId: "anchor",
      budget: 1,
      maiaRating: 1500,
      createEngine: () => engine,
      // Borrowed provider is passed directly; createMaia must NOT be used for it.
      maiaProvider: sharedMaia,
      onMaiaInitProgress: () => {},
      createMaia: () => {
        factoryCalled = true;
        return fakeMaiaProvider({});
      },
      isEngineAvailable: () => true,
    });

    expect(plan.addedCount).toBe(1);
    expect(factoryCalled).toBe(false); // borrowed, not created
    expect(sharedMaia.terminated).toBe(false); // borrowed → stays warm for reuse
    expect(handlerLog).toEqual(["set", "cleared"]); // attached for the run, detached after
  });

  it("follows all prepared answers without replacing them", async () => {
    const chess = createChessAdapter();
    const manualUcis = ["e2e4", "d2d4", "c2c4", "g1f3", "b1c3"];
    const buildWithManual = {
      color: "white",
      repertoire_id: "r1",
      nodes: [
        { id: "anchor", parent_id: null, depth: 0, fen: START_FEN, side_to_move: "white", uci: null, source: "manual", is_mainline: true, is_prepared: false },
        ...manualUcis.map((uci, i) => ({
          id: `m${i}`, parent_id: "anchor", depth: 1, fen: chess.applyUci(START_FEN, uci).fenAfter, side_to_move: "black",
          uci, source: "manual", is_mainline: i === 0, is_prepared: true,
        })),
      ],
    };
    // The saved moves should avoid a search at the anchor.
    const engine = fakeEngineProvider({
      [START_FEN]: [
        pv(1, ["e2e4"], 30), pv(2, ["d2d4"], 25), pv(3, ["c2c4"], 20),
        pv(4, ["g1f3"], 15), pv(5, ["b1c3"], 10), pv(6, ["e2e3"], 5),
      ],
    });
    const maia = fakeMaiaProvider({});
    const plan = await runBrowserBuildGenerate({
      build: buildWithManual,
      rootNodeId: "anchor",
      budget: 1,
      maiaRating: 1500,
      createEngine: () => engine,
      createMaia: () => maia,
      isEngineAvailable: () => true,
    });

    expect(maia.calls.map(call => call.fen)).toEqual(buildWithManual.nodes.slice(1).map(node => node.fen));
    expect(engine.calls.some(call => call.fen === START_FEN)).toBe(false);
    expect(plan.changes).toEqual([]);
  });

  it("extends the imported choice through an authored reply and leaves a disabled variation alone", async () => {
    const chess = createChessAdapter();
    const fenAfter = (fen, uci) => chess.applyUci(fen, uci).fenAfter;
    const d4 = fenAfter(START_FEN, "d2d4");
    const nf6 = fenAfter(d4, "g8f6");
    const nodes = [
      { id: "r", fen: START_FEN },
      { id: "mine", parent_id: "r", fen: d4, uci: "d2d4", source: "imported_pgn", is_prepared: true, is_mainline: true },
      { id: "reply", parent_id: "mine", fen: nf6, uci: "g8f6", source: "manual", is_mainline: true },
      { id: "off", parent_id: "mine", fen: fenAfter(d4, "d7d5"), uci: "d7d5", source: "manual", is_enabled: false },
    ];
    const engine = fakeEngineProvider({
      [START_FEN]: [pv(1, ["e2e4"], 32)],
      [d4]: [pv(1, ["d7d5"], 20)],
      [nf6]: [pv(1, ["c2c4"], 25)],
    });
    const maia = fakeMaiaProvider({ [d4]: [{ move_uci: "d7d5", probability: 0.9, rank: 1 }] });
    const plan = await runBrowserBuildGenerate({
      build: { color: "white", nodes }, rootNodeId: "r", budget: 1,
      createEngine: () => engine, createMaia: () => maia, isEngineAvailable: () => true,
    });
    expect(plan.changes).toEqual([expect.objectContaining({ parentRef: "reply", moveUci: "c2c4" })]);
  });

  it("throws an actionable error (no fallback) when the browser engine is unavailable", async () => {
    await expect(
      runBrowserBuildGenerate({
        build,
        rootNodeId: "anchor",
        budget: 1,
        maiaRating: 1500,
        isEngineAvailable: () => false,
      }),
    ).rejects.toThrow(/cross-origin isolated|no server fallback/i);
  });

  it("awaits an already-warming borrowed Maia provider instead of creating a second one", async () => {
    // Click-time lifecycle: warmup() starts the shared init BEFORE the runner
    // import finishes; the orchestrator must reuse that same warming provider
    // (one worker/session/download), never createMaia() a second one.
    const engine = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e4"], 30)] });
    let initResolver;
    const warmingInit = new Promise((resolve) => { initResolver = resolve; });
    const warmingMaia = {
      ...fakeMaiaProvider({}),
      warm() { return warmingInit; },
    };
    const runPromise = runBrowserBuildGenerate({
      build,
      rootNodeId: "anchor",
      budget: 1,
      maiaRating: 1500,
      createEngine: () => engine,
      maiaProvider: warmingMaia,
      createMaia: () => { throw new Error("must not create a second Maia provider"); },
      isEngineAvailable: () => true,
    });
    // Init lands while the pipeline is already running: no second provider.
    initResolver({ backend: "wasm" });
    const plan = await runPromise;
    expect(plan.addedCount).toBe(1);
    expect(warmingMaia.terminated).toBe(false);
  });

  it("tears providers down even when generation throws", async () => {
    // engine returns an illegal move → planner throws; providers must still close.
    const engine = fakeEngineProvider({ [START_FEN]: [pv(1, ["e2e5"], 30)] });
    const maia = fakeMaiaProvider({});
    await expect(
      runBrowserBuildGenerate({
        build,
        rootNodeId: "anchor",
        budget: 1,
        maiaRating: 1500,
        createEngine: () => engine,
        createMaia: () => maia,
        isEngineAvailable: () => true,
      }),
    ).rejects.toThrow(/illegal move/);
    expect(engine.calls.some((c) => c.type === "close")).toBe(true);
    expect(maia.terminated).toBe(true);
  });

  it("fast-paths sideToMove from valid FEN", () => {
    const adapter = createChessAdapter();
    expect(adapter.sideToMove(START_FEN)).toBe("white");
    expect(adapter.sideToMove("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")).toBe("black");
  });

  it("ignores the fullmove number when caching Stockfish results and upgrades when multipv grows", async () => {
    const fenMove1 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const fenMove3 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3";
    const provider = fakeEngineProvider({
      [fenMove1]: [pv(1, ["e7e5"], -25), pv(2, ["c7c5"], -28), pv(3, ["e7e6"], -22)],
      [fenMove3]: [pv(1, ["e7e5"], -25), pv(2, ["c7c5"], -28), pv(3, ["e7e6"], -22)],
    });
    const adapter = createEngineCandidateAdapter(provider, { maxMultipv: 5 });
    const first = await adapter.candidates(fenMove1, 2);
    const transposed = await adapter.candidates(fenMove3, 1);
    expect(first).toHaveLength(2);
    expect(transposed).toHaveLength(1);
    expect(provider.calls).toHaveLength(1); // Transposition served from canonical cache!

    const wider = await adapter.candidates(fenMove3, 3);
    expect(wider).toHaveLength(3);
    expect(provider.calls).toHaveLength(2); // Upgraded cache when wider MultiPV requested!
  });

  it("searches separately when the halfmove clock changes the Stockfish result", async () => {
    const fresh = "7k/8/8/8/8/8/8/KR6 w - - 0 60";
    const nearDraw = "7k/8/8/8/8/8/8/KR6 w - - 99 60";
    const provider = fakeEngineProvider({
      [fresh]: [pv(1, ["b1b7", "h8g8"], 520)],
      [nearDraw]: [pv(1, ["b1c1"], 0)],
    });
    const adapter = createEngineCandidateAdapter(provider);
    await adapter.candidates(fresh, 1);
    expect(await adapter.candidates(nearDraw, 1)).toMatchObject([
      { moveUci: "b1c1", evaluation: { score_cp: 0 } },
    ]);
    expect(provider.calls).toHaveLength(2);
  });

  it("threads ancestor historyFens and cross-repertoire transposition context from build.nodes", async () => {
    const chess = createChessAdapter();
    const afterD4 = chess.applyUci(START_FEN, "d2d4").fenAfter;
    const afterNf6 = chess.applyUci(afterD4, "g8f6").fenAfter;
    const afterBf4 = chess.applyUci(afterNf6, "c1f4").fenAfter;
    // Sibling branch 1.d4 d5 2.Bf4 Nf6 3.e3 already exists in the repertoire!
    const altD5 = chess.applyUci(afterD4, "d7d5").fenAfter;
    const altBf4 = chess.applyUci(altD5, "c1f4").fenAfter;
    const altNf6 = chess.applyUci(altBf4, "g8f6").fenAfter;
    const altE3 = chess.applyUci(altNf6, "e2e3").fenAfter;
    // Target anchor is 1.d4 Nf6 2.Bf4 d5 (same 4-field position as altNf6, reached by different move order!)
    const anchorFen = chess.applyUci(afterBf4, "d7d5").fenAfter;

    const nodes = [
      { id: "r", parent_id: null, fen: START_FEN, side_to_move: "white", is_mainline: true },
      { id: "n1", parent_id: "r", fen: afterD4, uci: "d2d4", side_to_move: "black", source: "manual", is_prepared: true, is_mainline: true },
      { id: "a1", parent_id: "n1", fen: altD5, uci: "d7d5", side_to_move: "white", source: "manual", is_mainline: true },
      { id: "a2", parent_id: "a1", fen: altBf4, uci: "c1f4", side_to_move: "black", source: "manual", is_prepared: true, is_mainline: true },
      { id: "a3", parent_id: "a2", fen: altNf6, uci: "g8f6", side_to_move: "white", source: "manual", is_mainline: true },
      { id: "a4", parent_id: "a3", fen: altE3, uci: "e2e3", side_to_move: "black", source: "manual", is_prepared: true, is_mainline: true },
      { id: "b1", parent_id: "n1", fen: afterNf6, uci: "g8f6", side_to_move: "white", source: "manual" },
      { id: "b2", parent_id: "b1", fen: afterBf4, uci: "c1f4", side_to_move: "black", source: "manual", is_prepared: true },
      { id: "target", parent_id: "b2", fen: anchorFen, uci: "d7d5", side_to_move: "white", source: "manual" },
    ];
    const engine = fakeEngineProvider({
      // Engine slightly prefers Nf3 (+24) over e3 (+19), but e3 matches existing repertoire transposition!
      [anchorFen]: [pv(1, ["g1f3"], 24), pv(2, ["e2e3"], 19)],
    });
    const maiaHistories = [];
    const maia = {
      terminated: false,
      async predictions({ fen, historyFens }) {
        maiaHistories.push({ fen, historyFens });
        return [{ move_uci: "g1f3", probability: 0.55, rank: 1 }, { move_uci: "e2e3", probability: 0.45, rank: 2 }];
      },
      terminate() { this.terminated = true; },
    };

    const plan = await runBrowserBuildGenerate({
      build: { color: "white", nodes },
      rootNodeId: "target",
      budget: 1,
      maiaRating: 1500,
      createEngine: () => engine,
      createMaia: () => maia,
      isEngineAvailable: () => true,
    });
    expect(plan.changes[0]).toMatchObject({ action: "planned_add", parentRef: "target", moveUci: "e2e3" });
    expect(maiaHistories[0].historyFens).toEqual([START_FEN, afterD4, afterNf6, afterBf4, anchorFen]);
  });

  it("scores rescued Maia3 terminal draws (50-move rule / non-mate check) as 0cp instead of +9990 and never attaches another move's eval", async () => {
    const fiftyFen = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 99 50";
    // White has winning pawn capture exd5 (+180cp, resets 50-move clock), while Maia3 wants Nf3 or Bb5+ (both hit halfmove 100 → 50-move draw!).
    const winEngine = fakeEngineProvider({
      [fiftyFen]: [pv(1, ["e4d5"], 180), pv(2, ["d2d4"], 120), pv(3, ["c2c4"], 110)],
    });
    const drawMaia = fakeMaiaProvider({
      [fiftyFen]: [{ move_uci: "f1b5", probability: 0.52, rank: 1 }, { move_uci: "g1f3", probability: 0.38, rank: 2 }, { move_uci: "e4d5", probability: 0.05, rank: 3 }],
    });
    const winPlan = await runBrowserBuildGenerate({
      build: { color: "white", nodes: [{ id: "anchor", parent_id: null, fen: fiftyFen, side_to_move: "white", is_mainline: true }] },
      rootNodeId: "anchor", budget: 1, maiaRating: 1500,
      createEngine: () => winEngine, createMaia: () => drawMaia, isEngineAvailable: () => true,
    });
    expect(winPlan.changes[0]).toMatchObject({ moveUci: "e4d5", engineEvaluation: { best_move_uci: "e4d5", score_cp: 180 } });

    // When White is losing (-180cp), rescuing with Nf3 to claim the 50-move draw (0cp) attaches Nf3's own 0cp terminal eval, NOT e4's eval.
    const startFiftyFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 99 50";
    const loseEngine = fakeEngineProvider({
      [startFiftyFen]: [pv(1, ["e2e4"], -180), pv(2, ["d2d4"], -190), pv(3, ["c2c4"], -200)],
    });
    const nf3Maia = fakeMaiaProvider({
      [startFiftyFen]: [{ move_uci: "g1f3", probability: 0.75, rank: 1 }, { move_uci: "e2e4", probability: 0.10, rank: 2 }],
    });
    const savePlan = await runBrowserBuildGenerate({
      build: { color: "white", nodes: [{ id: "anchor", parent_id: null, fen: startFiftyFen, side_to_move: "white", is_mainline: true }] },
      rootNodeId: "anchor", budget: 1, maiaRating: 1500,
      createEngine: () => loseEngine, createMaia: () => nf3Maia, isEngineAvailable: () => true,
    });
    expect(savePlan.changes[0]).toMatchObject({
      moveUci: "g1f3",
      engineEvaluation: { engine: "fake-sf", depth: 1, score_cp: 0, mate_in: null, best_move_uci: "g1f3", pv: ["g1f3"] },
    });

    // Actual checkmate in 1 rescued via Maia3 gets mate_in: 1 and its own PV, not another move's eval.
    const scholarFen = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
    const stubEngine = fakeEngineProvider({
      [scholarFen]: [pv(1, ["d2d3"], 40), pv(2, ["g1f3"], 35), pv(3, ["b1c3"], 30)],
    });
    const mateMaia = fakeMaiaProvider({
      [scholarFen]: [{ move_uci: "h5f7", probability: 0.82, rank: 1 }, { move_uci: "d2d3", probability: 0.08, rank: 2 }],
    });
    const matePlan = await runBrowserBuildGenerate({
      build: { color: "white", nodes: [{ id: "anchor", parent_id: null, fen: scholarFen, side_to_move: "white", is_mainline: true }] },
      rootNodeId: "anchor", budget: 1, maiaRating: 1500,
      createEngine: () => stubEngine, createMaia: () => mateMaia, isEngineAvailable: () => true,
    });
    expect(matePlan.changes[0]).toMatchObject({
      moveUci: "h5f7",
      engineEvaluation: { engine: "fake-sf", depth: 1, score_cp: null, mate_in: 1, best_move_uci: "h5f7", pv: ["h5f7"] },
    });
  });

  it("extracts capture features on saved opponent moves so natural recaptures fast-path without Maia", async () => {
    const chess = createChessAdapter();
    const step = (f, u) => chess.applyUci(f, u).fenAfter;
    const f1 = step(START_FEN, "e2e4"), f2 = step(f1, "e7e5"), f3 = step(f2, "g1f3"), f4 = step(f3, "b8c6"), f5 = step(f4, "d2d4"), f6 = step(f5, "e5d4");
    const nodes = [
      { id: "n0", parent_id: null, fen: f5, side_to_move: "black", is_mainline: true },
      { id: "saved-cap", parent_id: "n0", fen: f6, uci: "e5d4", side_to_move: "white", source: "manual", is_mainline: true },
    ];
    const engine = fakeEngineProvider({
      [f5]: [pv(1, ["e5d4"], 20)],
      [f6]: [pv(1, ["f3d4"], 30)],
    });
    const maia = fakeMaiaProvider({
      [f5]: [{ move_uci: "e5d4", probability: 0.85, rank: 1 }],
    });
    const plan = await runBrowserBuildGenerate({
      build: { color: "white", nodes }, rootNodeId: "n0", budget: 1, maiaRating: 1500,
      createEngine: () => engine, createMaia: () => maia, isEngineAvailable: () => true,
    });
    expect(plan.changes).toContainEqual(expect.objectContaining({ action: "planned_add", parentRef: "saved-cap", moveUci: "f3d4" }));
    // Because saved e5d4's capturedSquare ("d4") was extracted, White's natural recapture Nxd4 skipped Maia on f6!
    expect(maia.calls.some((c) => c.fen === f6)).toBe(false);
  });
});
