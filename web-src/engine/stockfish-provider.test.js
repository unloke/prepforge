import { describe, it, expect, vi } from "vitest";

import { createStockfishWasmProvider, engineIdentity, engineScriptUrl, engineModuleUrl, STOCKFISH } from "./stockfish-provider.js";
import { setEngineProfile, resetEngineProfile, reportEngineFailure, guardEngineStartup,
  createEngineProfileManager, usableEngineProfile } from "./engine-profile.js";
import { EngineAssetError } from "./engine-assets.js";
import { createComputeBudget } from "./compute-budget.js";
import { FakeWorker } from "./fake-stockfish-worker.js";

vi.mock("./engine-profile.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual,
    usableEngineProfile: vi.fn(actual.usableEngineProfile),
    guardEngineStartup: vi.fn(actual.guardEngineStartup),
    engineStarted: vi.fn(), reportEngineFailure: vi.fn(actual.reportEngineFailure) };
});
vi.mock("./engine-assets.js", async importOriginal => ({ ...await importOriginal(),
  loadEngineNet: vi.fn(async () => new ArrayBuffer(8)),
}));

const FEN_A = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const FEN_B = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const FEN_C = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

function makeProvider() {
  const fake = new FakeWorker();
  const provider = createStockfishWasmProvider({ createWorker: () => fake });
  return { provider, fake };
}

// Let queued microtasks/timers drain so the provider's internal `await readyPromise` hop and
// the `stop` it posts settle before we assert on them.
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("per-net provider identity", () => {
  it("starts lite at the user's depth while the recommended full asset is not ready", async () => {
    const data = new Map();
    const manager = createEngineProfileManager({ storage: () => ({ getItem: k => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, v) }), assetState: () => ({ phase: "download" }),
    device: () => ({ hardwareConcurrency: 4, deviceMemory: 8 }) });
    manager.setEngineProfile({ net: "big", workers: 3 });
    expect(manager.engineProfile()).toMatchObject({ net: "big", workers: 3 });
    const originalUsable = usableEngineProfile.getMockImplementation();
    usableEngineProfile.mockImplementation(manager.usableEngineProfile);
    const worker = new FakeWorker(), loadNet = vi.fn(async () => new ArrayBuffer(8));
    const provider = createStockfishWasmProvider({ maxDepth: 23, loadNet, createWorker: () => worker });
    try {
      await provider.open({ fen: FEN_A });
      expect(loadNet).toHaveBeenCalledWith("lite");
      expect(provider.snapshot().engine).toBe(engineIdentity("lite"));
      expect(worker.posted).toContain("go depth 23");
    } finally { await provider.close(); usableEngineProfile.mockImplementation(originalUsable); }
  });
  it.each(["big", "lite"])("loads %s with its own URL and snapshot identity", async net => {
    const worker = new FakeWorker();
    const factory = vi.fn(() => worker);
    const provider = createStockfishWasmProvider({ net, createWorker: factory });
    await provider.open({ fen: FEN_A });
    expect(factory).toHaveBeenCalledWith(`/static/engine/${STOCKFISH[net].dir}/st-worker.js`);
    expect(worker.init.moduleUrl).toBe(engineModuleUrl(net));
    expect(engineModuleUrl(net)).toMatch(new RegExp(`^/static/engine/${STOCKFISH[net].dir}/${STOCKFISH[net].prefix}st-(relaxed|simd)\\.mjs$`));
    expect(provider.snapshot().engine).toBe(`${STOCKFISH[net].id} t1 h16`);
    expect(engineScriptUrl(net)).toContain(STOCKFISH[net].dir);
    expect(engineIdentity("big")).not.toBe(engineIdentity("lite"));
    await provider.close();
  });
  it("keeps an active worker and its identity across a profile change", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A });
    const waiting = provider.waitForSearchComplete({ targetDepth: 16, timeoutMs: 1000 });
    const identity = provider.snapshot().engine;
    setEngineProfile({ net: "big", workers: 2 });
    fake.emit("info depth 16 score cp 20 pv e2e4");
    await waiting;
    expect(provider.snapshot().engine).toBe(identity);
    expect(fake.terminated).toBe(false);
    await provider.close();
    resetEngineProfile();
  });
});

describe("provider compute allocation lifecycle", () => {
  it("loads the net, then starts the worker with it before any UCI", async () => {
    const bytes = new ArrayBuffer(8);
    const worker = new FakeWorker();
    const events = [];
    const loadNet = vi.fn(async net => { events.push("net"); expect(net).toBe("big"); return bytes; });
    const provider = createStockfishWasmProvider({ net: "big", loadNet,
      createWorker: () => { events.push("worker"); return worker; } });
    await provider.prepare();
    expect(events).toEqual(["net", "worker"]);
    expect(worker.init).toEqual({ type: "init", moduleUrl: engineModuleUrl("big"), nnueBuffer: bytes,
      stopBuffer: expect.any(SharedArrayBuffer) });
    expect(worker.posted.slice(0, 3)).toEqual(["uci", "setoption name Hash value 16", "isready"]);
    await provider.close();
  });

  it("starts on the net it is handed without loading another", async () => {
    const nnue = new ArrayBuffer(8), worker = new FakeWorker(), loadNet = vi.fn();
    const provider = createStockfishWasmProvider({ nnue, loadNet, createWorker: () => worker });
    await provider.prepare();
    expect(loadNet).not.toHaveBeenCalled();
    expect(worker.init.nnueBuffer).toBe(nnue);
    await provider.close();
  });

  it("fails startup on the worker's own error message", async () => {
    const worker = new FakeWorker();
    worker.postMessage = function (msg) {
      if (msg.type === "init") queueMicrotask(() => this.send({ type: "error", message: "Invalid NNUE buffer" }));
    };
    const provider = createStockfishWasmProvider({ createWorker: () => worker, computeBudget: null });
    await expect(provider.prepare()).rejects.toThrow("Invalid NNUE buffer");
    expect(worker.terminated).toBe(true);
    await provider.close();
  });

  it("waits beyond the startup deadline for the net with no worker, crash guard or timer", async () => {
    vi.useFakeTimers();
    const create = vi.fn();
    vi.stubGlobal("Worker", class extends FakeWorker { constructor() { super(); create(); } });
    guardEngineStartup.mockClear();
    let resolveNet;
    const pendingNet = new Promise(resolve => { resolveNet = resolve; });
    const provider = createStockfishWasmProvider({ computeBudget: null, loadNet: () => pendingNet });
    try {
      const ready = provider.prepare();
      await vi.advanceTimersByTimeAsync(120000);
      expect(create).not.toHaveBeenCalled();
      expect(guardEngineStartup).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      resolveNet(new ArrayBuffer(8));
      await ready;
      expect(create).toHaveBeenCalledTimes(1);
      expect(guardEngineStartup).toHaveBeenCalledTimes(1);
    } finally { await provider.close(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it.each([new Error("download aborted"), new RangeError("Array buffer allocation failed")])(
    "does not step down the profile for asset failure: %s", async cause => {
      vi.stubGlobal("Worker", vi.fn());
      guardEngineStartup.mockClear(); reportEngineFailure.mockClear();
      const provider = createStockfishWasmProvider({ computeBudget: null,
        loadNet: async () => { throw cause; } });
      try {
        await expect(provider.prepare()).rejects.toBeInstanceOf(EngineAssetError);
        expect(Worker).not.toHaveBeenCalled();
        expect(guardEngineStartup).not.toHaveBeenCalled();
        expect(reportEngineFailure).not.toHaveBeenCalled();
        expect(provider.snapshot().error).toBe("The engine didn't load. Check your connection.");
      } finally { await provider.close(); vi.unstubAllGlobals(); }
    });

  it("does not resurrect a closed provider when its net becomes ready", async () => {
    let resolveNet;
    const bytes = new Promise(resolve => { resolveNet = resolve; });
    const createWorker = vi.fn(() => new FakeWorker());
    const provider = createStockfishWasmProvider({ createWorker, loadNet: () => bytes });
    const pending = provider.prepare().catch(error => error);
    await tick();
    await provider.close();
    resolveNet(new ArrayBuffer(8));
    expect((await pending).message).toMatch(/closed/);
    expect(createWorker).not.toHaveBeenCalled();
    await provider.prepare();
    expect(createWorker).toHaveBeenCalledTimes(1);
    await provider.close();
  });

  it("keeps the crash mark while the worker holds its heap, reports a live failure, then rebuilds", async () => {
    const workers = [];
    vi.stubGlobal("Worker", class extends FakeWorker { constructor() { super(); workers.push(this); } });
    guardEngineStartup.mockClear();
    const provider = createStockfishWasmProvider({ computeBudget: null });
    try {
      await provider.open({ fen: FEN_A });
      workers[0].emit("info depth 18 score cp 20 pv e2e4");
      // Past its first search the worker still holds its heap: its crash mark stays armed.
      const [done, fail] = ["done", "fail"].map(k => vi.spyOn(guardEngineStartup.mock.results[0].value, k));
      workers[0].emit("bestmove e2e4");
      workers[0].emit("Aborted(OOM)");
      expect([done.mock.calls.length, fail.mock.calls.length, workers[0].terminated]).toEqual([0, 1, true]);
      await provider.open({ fen: FEN_B });
      expect(workers).toHaveLength(2);
      expect(provider.snapshot()).toMatchObject({ fen: FEN_B, error: null });
    } finally { await provider.close(); vi.unstubAllGlobals(); }
  });

  it("closing a queued provider settles its open without creating a worker", async () => {
    const budget = createComputeBudget({ limit: 1, backgroundLimit: 1 });
    const release = await budget.acquire();
    const factory = vi.fn(() => new FakeWorker());
    const provider = createStockfishWasmProvider({ createWorker: factory, computeBudget: budget });
    const pending = provider.open({ fen: FEN_A }).catch((error) => error);
    await tick();
    expect(budget.snapshot().queued).toBe(1);
    await provider.close();
    expect(await pending).toMatchObject({ name: "AbortError" });
    expect(factory).not.toHaveBeenCalled();
    expect(budget.snapshot().queued).toBe(0);
    release();
    await provider.open({ fen: FEN_A });
    expect(factory).toHaveBeenCalledTimes(1);
    await provider.close();
    expect(budget.snapshot().used).toBe(0);
  });

  it("factory failures and worker crashes free their lifetime leases", async () => {
    const budget = createComputeBudget({ limit: 1, backgroundLimit: 1 });
    const fake = new FakeWorker();
    const factory = vi.fn().mockImplementationOnce(() => { throw new Error("startup failure"); })
      .mockImplementation(() => fake);
    const provider = createStockfishWasmProvider({ createWorker: factory, computeBudget: budget });
    await expect(provider.open({ fen: FEN_A })).rejects.toThrow("startup failure");
    expect(budget.snapshot().used).toBe(0);
    await provider.open({ fen: FEN_A });
    expect(budget.snapshot().used).toBe(1);
    fake.onerror({ message: "crashed" });
    expect(fake.terminated).toBe(true);
    expect(budget.snapshot().used).toBe(0);
    await provider.close();
    expect(budget.snapshot().used).toBe(0);
  });

  it("unrelated providers share a four-worker ceiling with an interactive reserve", async () => {
    const budget = createComputeBudget();
    const providers = Array.from({ length: 5 }, (_, i) => createStockfishWasmProvider({
      createWorker: () => new FakeWorker(), computeBudget: budget,
      priority: i === 4 ? "interactive" : "background",
    }));
    await Promise.all(providers.slice(0, 3).map((provider) => provider.open({ fen: FEN_A })));
    const waiting = providers[3].open({ fen: FEN_A });
    await providers[4].open({ fen: FEN_A });
    expect(budget.snapshot()).toMatchObject({ used: 4, background: 3, queued: 1 });
    await providers[0].close();
    await waiting;
    expect(budget.snapshot().used).toBe(4);
    await Promise.all(providers.map((provider) => provider.close()));
    expect(budget.snapshot()).toMatchObject({ used: 0, queued: 0 });
  });
});

describe("createStockfishWasmProvider — search lifecycle", () => {
  it("parses an info line into a White-POV pv", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    fake.emit("info depth 20 score cp 35 pv e2e4 e7e5");
    const snap = provider.snapshot();
    expect(snap.fen).toBe(FEN_A);
    expect(snap.current_depth).toBe(20);
    expect(snap.pvs[0].score_cp).toBe(35);
    expect(snap.pvs[0].pv_uci).toEqual(["e2e4", "e7e5"]);
  });

  it("tells its watcher about every depth it reaches, not just the last one", async () => {
    const { provider, fake } = makeProvider();
    const depths = [];
    provider.watch(() => depths.push(provider.snapshot().current_depth));
    await provider.open({ fen: FEN_A, multipv: 1 });
    fake.emit("info depth 3 score cp 10 pv e2e4");
    fake.emit("info depth 4 score cp 12 pv e2e4");
    fake.emit("info depth 5 score cp 14 pv e2e4");
    fake.emit("bestmove e2e4");
    // Each depth wakes the consumer as it arrives, so a panel can deepen its rows in place.
    expect(depths).toEqual([3, 4, 5, 5]);
    provider.watch(null);
    fake.emit("info depth 6 score cp 16 pv e2e4");
    expect(depths).toEqual([3, 4, 5, 5]);
  });

  it("restricts the root moves with searchmoves when given candidates", async () => {    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 3, searchmoves: ["e2e4", "d2d4", "bogus", "g1f3"] });
    expect(fake.posted).toContain("setoption name MultiPV value 3");
    expect(fake.posted).toContain("go depth 18 searchmoves e2e4 d2d4 g1f3");
    fake.emit("bestmove e2e4");
    await provider.update({ fen: FEN_B, multipv: 1 });
    expect(fake.posted[fake.posted.length - 1]).toBe("go depth 18");
  });

  it("adds a node budget to the depth limit when maxNodes is set", async () => {
    const fake = new FakeWorker();
    const provider = createStockfishWasmProvider({
      maxDepth: 16,
      maxNodes: 1500000,
      createWorker: () => fake,
    });
    await provider.open({ fen: FEN_A, multipv: 1 });
    expect(fake.posted[fake.posted.length - 1]).toBe("go depth 16 nodes 1500000");
  });

  it("lets one search ask for its own depth without changing the provider's", async () => {
    const fake = new FakeWorker();
    const provider = createStockfishWasmProvider({ maxDepth: 16, createWorker: () => fake });
    await provider.open({ fen: FEN_A, multipv: 1, depth: 10 });
    expect(fake.posted[fake.posted.length - 1]).toBe("go depth 10");
    expect(provider.snapshot().max_depth).toBe(10);
    fake.emit("info depth 10 multipv 1 score cp 20 nodes 900 pv e2e4");
    fake.emit("bestmove e2e4");
    await provider.update({ fen: FEN_A, multipv: 3 });
    expect(fake.posted[fake.posted.length - 1]).toBe("go depth 16");
  });

  // The Explorer eval worker parks its search while the next position's rows load.
  // The engine's one thread is busy searching, so the stop goes through the shared flag
  // and the worker (with its hash) stays for the next search.
  it("stopSearch halts a running search through the stop flag and keeps the worker", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 2, searchmoves: ["e2e4", "d2d4"] });
    expect(provider.snapshot().running).toBe(true);
    expect(fake.stopRequested()).toBe(false);
    provider.stopSearch();
    expect(provider.snapshot().running).toBe(false);
    expect(fake.stopRequested()).toBe(true);
    expect(fake.terminated).toBe(false);
    expect(fake.posted).not.toContain("stop");
    fake.emit("bestmove e2e4");
    await provider.update({ fen: FEN_B, multipv: 1 });
    expect(fake.posted.at(-1)).toBe("go depth 18");
    expect(fake.stopRequested()).toBe(false);
    expect(provider.snapshot().running).toBe(true);
  });

  it("stopSearch is a no-op when no search is running", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    fake.emit("bestmove e2e4");
    expect(provider.snapshot().running).toBe(false);
    const before = fake.posted.length;
    provider.stopSearch();
    await tick();
    expect(fake.posted.length).toBe(before);
    expect(fake.terminated).toBe(false);
  });

  function trackedProvider(options = {}) {
    const workers = [];
    const provider = createStockfishWasmProvider({ ...options,
      createWorker: () => { const w = new FakeWorker(options.worker?.(workers.length)); workers.push(w); return w; } });
    return { provider, workers };
  }

  it("a switch mid-search stops the old search in the same worker, and its late lines cannot pollute the next FEN (#6)", async () => {
    const { provider, workers } = trackedProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    workers[0].emit("info depth 99 score cp 50 pv e2e4");
    expect(provider.snapshot().running).toBe(true);

    await provider.update({ fen: FEN_B, multipv: 1 });
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(false);
    expect(workers[0].posted.filter(c => c === "ucinewgame")).toHaveLength(1); // hash kept
    expect(workers[0].posted.at(-2)).toBe("position fen " + FEN_B);

    // The stopped search's output up to its bestmove never reaches B's state.
    workers[0].emit("info depth 99 score cp 9999 pv a2a3");
    workers[0].emit("bestmove a2a3");
    let snap = provider.snapshot();
    expect(snap.fen).toBe(FEN_B);
    expect(snap.pvs).toEqual([]);
    expect(snap.current_depth).toBe(0);
    expect(snap.running).toBe(true);

    workers[0].emit("info depth 30 score cp -10 pv d7d5");
    snap = provider.snapshot();
    expect(snap.current_depth).toBe(30);
    expect(snap.pvs[0].score_cp).toBe(10); // -10 from Black's POV → +10 White-POV
  });

  it("serializes overlapping update() calls so neither caller's promise is orphaned (P1)", async () => {
    const { provider, workers } = trackedProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    workers[0].emit("info depth 99 score cp 10 pv e2e4"); // A running

    const p1 = provider.update({ fen: FEN_B, multipv: 1 });
    const p2 = provider.update({ fen: FEN_C, multipv: 1 });
    const [b, c] = await Promise.all([p1, p2]);
    expect(b.fen).toBe(FEN_B);
    expect(c.fen).toBe(FEN_C);
    expect(provider.snapshot().fen).toBe(FEN_C);
    expect(workers).toHaveLength(1);
    expect(workers[0].posted.filter(cmd => cmd.startsWith("go "))).toHaveLength(3);
    // A's and B's searches each end with a bestmove that belongs to neither C nor the caller.
    workers[0].emit("bestmove e2e4");
    workers[0].emit("info depth 5 score cp 1 pv a2a3");
    workers[0].emit("bestmove a2a3");
    expect(provider.snapshot().running).toBe(true);
    expect(provider.snapshot().pvs).toEqual([]);
    workers[0].emit("info depth 7 score cp -20 pv d7d5");
    expect(provider.snapshot().pvs[0].pv_uci).toEqual(["d7d5"]);
  });

  it("close() during the init handshake settles the pending op and keeps opChain usable (P1)", async () => {
    let autoReady = false; // first worker hangs in handshake; later workers answer normally
    const { provider, workers } = trackedProvider({ worker: () => ({ autoReady }) });

    let firstSettled = null;
    const firstOpen = provider
      .open({ fen: FEN_A, multipv: 1 })
      .then(() => (firstSettled = "resolved"), () => (firstSettled = "rejected"));
    await tick(); // worker created, `isready` posted, but no `readyok` → open() is awaiting
    expect(firstSettled).toBe(null);
    expect(workers.length).toBe(1);

    await provider.close(); // must settle the pending handshake, not leave it hanging
    await firstOpen;
    expect(firstSettled).toBe("rejected");

    // opChain must not be wedged: a fresh open() on the reused instance still works.
    autoReady = true;
    await provider.open({ fen: FEN_B, multipv: 1 });
    expect(workers.length).toBe(2);
    expect(provider.snapshot().fen).toBe(FEN_B);
    expect(provider.snapshot().running).toBe(true);
  });

  it("a worker's error surfaces instead of silently rebuilding (P2)", async () => {
    const { provider, workers } = trackedProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    workers[0].emit("info depth 99 score cp 10 pv e2e4"); // A running

    workers[0].onerror({ message: "worker crashed" });
    expect(workers.length).toBe(1); // no second worker silently created
    expect(provider.snapshot().error).toBe("worker crashed");
    expect(provider.snapshot().running).toBe(false);

    // A fresh open() recovers cleanly AND re-sends ucinewgame.
    await provider.open({ fen: FEN_C, multipv: 1 });
    expect(workers.length).toBe(2);
    expect(workers[1].posted).toContain("ucinewgame");
    expect(provider.snapshot().error).toBe(null);
    expect(provider.snapshot().fen).toBe(FEN_C);
  });

  it("waitForSearchComplete rejects at the exact timeout deadline (>=, not >)", async () => {
    vi.useFakeTimers();
    try {
      const { provider } = makeProvider();
      await provider.open({ fen: FEN_A, multipv: 1 });

      const waitPromise = provider.waitForSearchComplete({ targetDepth: 20, timeoutMs: 1000 });
      const assertion = expect(waitPromise).rejects.toThrow(/timed out after 1000ms/);
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("close() immediately rejects pending waitForSearchComplete waiters", async () => {
    const { provider } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });

    const waitPromise = provider.waitForSearchComplete({ targetDepth: 20, timeoutMs: 30000 });
    await provider.close();

    await expect(waitPromise).rejects.toThrow(/Browser engine closed/);
  });

  it("waitForSearchComplete resolves immediately when the search already finished", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    fake.emit("info depth 20 score cp 40 pv e2e4");
    fake.emit("bestmove e2e4");
    expect(provider.snapshot().running).toBe(false);

    const snap = await provider.waitForSearchComplete({ targetDepth: 20, timeoutMs: 30000 });
    expect(snap.current_depth).toBe(20);
    expect(snap.pvs[0].score_cp).toBe(40);
  });

  it("waitForSearchComplete resolves on worker messages without polling (background-tab safe)", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });

    const waitPromise = provider.waitForSearchComplete({ targetDepth: 20, timeoutMs: 30000 });
    await tick();
    fake.emit("info depth 20 score cp 40 pv e2e4");
    fake.emit("bestmove e2e4");

    const snap = await waitPromise;
    expect(snap.current_depth).toBe(20);
    expect(snap.pvs[0].score_cp).toBe(40);
    // Resolves as soon as target depth is reached — need not wait for bestmove (game-analyzer parity).
    expect(snap.running).toBe(true);
  });

  it("keeps the worker when the previous search already finished", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 1 });
    fake.emit("info depth 20 score cp 40 pv e2e4");
    fake.emit("bestmove e2e4"); // A done, running=false
    expect(provider.snapshot().running).toBe(false);

    await provider.update({ fen: FEN_B, multipv: 1 });
    expect(fake.terminated).toBe(false);
    expect(provider.snapshot().fen).toBe(FEN_B);
    expect(provider.snapshot().running).toBe(true);
  });

  it("ignores lowerbound/upperbound aspiration lines and waits for all multipv lines at target depth", async () => {
    const { provider, fake } = makeProvider();
    await provider.open({ fen: FEN_A, multipv: 3 });

    const waitPromise = provider.waitForSearchComplete({ targetDepth: 16, timeoutMs: 5000 });
    await tick();
    // Aspiration fail-high at depth 16 must not advance current_depth or resolve.
    fake.emit("info depth 16 multipv 1 score cp 90 lowerbound pv e2e4");
    expect(provider.snapshot().current_depth).toBe(0);
    // Exact multipv 1 at depth 16 is not enough while multipv 2 & 3 are still missing.
    fake.emit("info depth 16 multipv 1 score cp 45 pv e2e4 e7e5");
    fake.emit("info depth 15 multipv 2 score cp 30 pv d2d4 d7d5");
    fake.emit("info depth 15 multipv 3 score cp 20 pv c2c4 e7e5");
    let settled = false;
    waitPromise.then(() => { settled = true; });
    await tick();
    expect(settled).toBe(false);
    // Once all 3 exact lines reach depth 16, waitForSearchComplete resolves.
    fake.emit("info depth 16 multipv 2 score cp 32 pv d2d4 d7d5");
    fake.emit("info depth 16 multipv 3 score cp 22 pv c2c4 e7e5");
    const snap = await waitPromise;
    expect(snap.pvs.map((p) => p.depth)).toEqual([16, 16, 16]);
    expect(snap.pvs[0].score_cp).toBe(45);
  });
});
