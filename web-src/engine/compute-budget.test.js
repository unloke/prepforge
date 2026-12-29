import { describe, expect, it, vi } from "vitest";
import { createComputeBudget } from "./compute-budget.js";

describe("app-wide Stockfish allocation", () => {
  it("pauses live engines during a game batch without an extra memory slot", async () => {
    const budget = createComputeBudget({ limit: 2, backgroundLimit: 2 });
    const releaseLive = await budget.acquire({ interactive: true, reclaim: () => releaseLive() });
    const end = budget.beginBatch();
    expect(budget.snapshot().used).toBe(0);
    const a = await budget.acquire({ batch: true });
    const b = await budget.acquire({ batch: true });
    let resumed = false;
    const live = budget.acquire({ interactive: true }).then(release => { resumed = true; return release; });
    a(); b();
    expect(resumed).toBe(false);
    end();
    (await live)();
    expect(budget.snapshot().used).toBe(0);
  });
  it("yields the idle probe immediately to foreground allocation without reclaiming foreground engines", async () => {
    let idle;
    const budget = createComputeBudget({ scheduleIdle: fn => { idle = fn; return 1; } });
    const onDemand = vi.fn();
    const probing = budget.acquireProbe({ onDemand });
    idle();
    const endProbe = await probing;
    budget.configure(1);
    const reclaim = vi.fn();
    const release = await budget.acquire({ interactive: true, reclaim });
    expect(onDemand).toHaveBeenCalledTimes(1);
    expect(reclaim).not.toHaveBeenCalled();
    release(); endProbe();
    expect(budget.snapshot()).toMatchObject({ used: 0, limit: 1, backgroundLimit: 1 });
  });

  it("waits across all batches and Maia gaps for a session boundary, then an idle window", async () => {
    let idle;
    const budget = createComputeBudget({ scheduleIdle: fn => { idle = fn; return 1; } });
    const endSession = budget.beginSession();
    const probing = budget.acquireProbe({ onDemand: vi.fn() });
    const endBatch = budget.beginBatch();
    const release = await budget.acquire({ batch: true });
    release(); endBatch();
    expect(idle).toBeUndefined();
    const endFollowup = budget.beginBatch(); endFollowup();
    expect(idle).toBeUndefined();
    endSession();
    idle();
    (await probing)();
  });

  it("keeps live workers out through Maia gaps and persistence, not only each search batch", async () => {
    const budget = createComputeBudget({ limit: 2, backgroundLimit: 2 });
    const releaseWarm = await budget.acquire({ interactive: true });
    const reclaim = vi.fn(releaseWarm);
    budget.registerIdle(reclaim);
    const endSession = budget.beginSession();
    expect(reclaim).toHaveBeenCalledOnce();
    let liveStarted = false;
    const live = budget.acquire({ interactive: true }).then(release => { liveStarted = true; return release; });
    const endMain = budget.beginBatch();
    (await budget.acquire({ batch: true }))();
    endMain();
    await Promise.resolve();
    expect(liveStarted).toBe(false);
    expect(budget.snapshot().used).toBe(0);
    // The phone's one-worker follow-up must not hold a second, live heap beside it.
    const endFollowup = budget.beginBatch();
    const releaseFollowup = await budget.acquire({ batch: true });
    expect(budget.snapshot().used).toBe(1);
    releaseFollowup(); endFollowup();
    await Promise.resolve();
    expect(liveStarted).toBe(false);
    // Local checkpoint + cloud save/render still belong to the same session.
    expect(budget.snapshot().used).toBe(0);
    endSession(); endSession();
    (await live)();
    expect(budget.snapshot()).toMatchObject({ used: 0, queued: 0 });
  });

  it("never reclaims a busy worker for detection, and reclaims only its idle registration", async () => {
    let idle;
    const budget = createComputeBudget({ settleMs: 0, scheduleIdle: fn => { idle = fn; return 1; } });
    const reclaim = vi.fn();
    const release = await budget.acquire({ reclaim });
    const probing = budget.acquireProbe({ onDemand: vi.fn() });
    expect(reclaim).not.toHaveBeenCalled();
    expect(idle).toBeUndefined();
    budget.registerIdle(release);
    idle();
    (await probing)();
  });
  it("leaves a warm worker alone between two searches, and probes once it stays unused", async () => {
    vi.useFakeTimers();
    try {
      const budget = createComputeBudget({ limit: 1, backgroundLimit: 1, scheduleIdle: fn => setTimeout(fn, 0) });
      const release = await budget.acquire();
      const reclaim = vi.fn(release), started = vi.fn();
      void budget.acquireProbe({ onDemand: vi.fn() }).then(started);
      // Ten searches in a row on the same engine, resting a moment after each.
      for (let i = 0; i < 10; i++) {
        const unregister = budget.registerIdle(reclaim);
        await vi.advanceTimersByTimeAsync(200);
        unregister();
        await vi.advanceTimersByTimeAsync(300);
      }
      expect(reclaim).not.toHaveBeenCalled();
      expect(started).not.toHaveBeenCalled();
      budget.registerIdle(reclaim);
      await vi.advanceTimersByTimeAsync(1100);
      expect(reclaim).toHaveBeenCalledOnce();
      expect(started).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("reserves interactive capacity across unrelated background consumers", async () => {
    const budget = createComputeBudget();
    const releases = await Promise.all([budget.acquire(), budget.acquire(), budget.acquire()]);
    let backgroundStarted = false;
    const waiting = budget.acquire().then((release) => { backgroundStarted = true; return release; });
    const interactive = await budget.acquire({ interactive: true });
    expect(budget.snapshot()).toMatchObject({ used: 4, background: 3, queued: 1 });
    expect(backgroundStarted).toBe(false);
    interactive();
    expect(backgroundStarted).toBe(false);
    releases[0]();
    const last = await waiting;
    releases.forEach((release) => release());
    last(); last();
    expect(budget.snapshot().used).toBe(0);
  });

  it("reclaims warm idle workers immediately when another consumer needs capacity", async () => {
    const budget = createComputeBudget({ limit: 1, backgroundLimit: 1 });
    const release = await budget.acquire();
    let reclaimed = 0;
    const unregister = budget.registerIdle(() => { reclaimed++; release(); });
    const next = await budget.acquire();
    expect(reclaimed).toBe(1);
    expect(budget.snapshot()).toMatchObject({ used: 1, queued: 0 });
    unregister();
    next();
    expect(budget.snapshot().used).toBe(0);
  });

  it("lets interactive requests overtake queued background work and cancel independently", async () => {
    const budget = createComputeBudget({ limit: 1, backgroundLimit: 1 });
    const first = await budget.acquire();
    const controller = new AbortController();
    const cancelled = budget.acquire({ signal: controller.signal }).catch((error) => error.name);
    const order = [];
    const background = budget.acquire().then((release) => { order.push("background"); return release; });
    const interactive = budget.acquire({ interactive: true }).then((release) => { order.push("interactive"); return release; });
    controller.abort();
    expect(await cancelled).toBe("AbortError");
    first();
    const release = await interactive;
    expect(order).toEqual(["interactive"]);
    release();
    (await background)();
    expect(order).toEqual(["interactive", "background"]);
    expect(budget.snapshot()).toMatchObject({ used: 0, queued: 0 });
  });

  // The device's worker bound is applied here, which is why it holds for every
  // consumer: Scout asks for 3 and the trap pass for 2, but no more than the
  // device's limit is ever resident, so a one-engine phone keeps one heap.
  it("holds a device at its worker bound whatever a consumer requests", async () => {
    const budget = createComputeBudget({ limit: 3, backgroundLimit: 3 });
    budget.configure(1);
    expect(budget.snapshot()).toMatchObject({ limit: 1, backgroundLimit: 1 });
    const first = await budget.acquire();
    let secondStarted = false;
    const second = budget.acquire().then((release) => { secondStarted = true; return release; });
    await Promise.resolve();
    expect(secondStarted).toBe(false);
    expect(budget.snapshot()).toMatchObject({ used: 1, queued: 1 });
    first();
    (await second)();
    expect(budget.snapshot()).toMatchObject({ used: 0, queued: 0 });
  });
});
