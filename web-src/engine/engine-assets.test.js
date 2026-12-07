import { afterEach, describe, expect, it, vi } from "vitest";
import { createEngineAssetManager, EngineAssetError, NET_HOLD_MS } from "./engine-assets.js";

const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const builds = { big: { dir: "1234abcd", net: "nn-big.nnue", bytes: bytes.length },
  lite: { dir: "5678abcd", net: "nn-lite.nnue", bytes: bytes.length } };
const url = net => `/static/engine/${builds[net].dir}/${builds[net].net}`;
const same = buffer => expect(new Uint8Array(buffer)).toEqual(bytes);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function fixture(options = {}) {
  const saved = new Map();
  const cache = {
    match: vi.fn(async key => saved.has(key) ? new Response(saved.get(key)) : undefined),
    put: vi.fn(async (key, response) => { saved.set(key, await response.arrayBuffer()); }),
    keys: vi.fn(async () => [...saved.keys()].map(key => ({ url: new URL(key, "https://test.invalid").href }))),
    delete: vi.fn(async key => saved.delete(typeof key === "string" ? key : new URL(key.url).pathname)),
  };
  const fetchAsset = vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 4));
      controller.enqueue(bytes.slice(4));
      controller.close();
    },
  }), { headers: { "Content-Type": "application/octet-stream", "Content-Length": "2" } }));
  const cacheStorage = vi.fn(() => ({ open: vi.fn(async () => cache) }));
  const manager = createEngineAssetManager({ builds, fetchAsset, cacheStorage, ...options });
  return { ...manager, saved, cache, fetchAsset, cacheStorage };
}

describe("shared engine assets", () => {
  it("fetches each URL once, replays state and uses exact manifest bytes", async () => {
    const f = fixture(), states = [], late = [];
    const unsubscribe = f.subscribeEngineAsset("big", state => states.push(state));
    expect(states).toEqual([{ net: "big", phase: "idle", loaded: 0, total: 8, error: null }]);
    const first = f.loadEngineNet("big");
    expect(f.loadEngineNet("big")).toBe(first);
    same(await first);
    expect(f.engineAssetState("big")).toMatchObject({ phase: "ready", loaded: 8, total: 8 });
    const snapshot = f.engineAssetState("big"); snapshot.phase = "idle";
    expect(f.engineAssetState("big").phase).toBe("ready");
    expect(f.fetchAsset).toHaveBeenCalledExactlyOnceWith(url("big"));
    expect(states.map(s => s.phase)).toEqual(["idle", "download", "download", "download", "ready"]);
    expect(states.map(s => s.loaded)).toEqual([0, 0, 4, 8, 8]);
    f.subscribeEngineAsset("big", state => late.push(state));
    expect(late).toEqual([{ net: "big", phase: "ready", loaded: 8, total: 8, error: null }]);
    unsubscribe();
    await f.loadEngineNet("lite");
    expect(states).toHaveLength(5);
    expect(f.fetchAsset).toHaveBeenCalledTimes(2);
  });

  it("reads stored bytes on another visit without network and keeps both current folders", async () => {
    const f = fixture();
    f.saved.set("/static/engine/deadbeef/nn-old.nnue", bytes);
    f.saved.set(url("lite"), bytes);
    f.saved.set("/static/engine/ort/ort.wasm", bytes);
    await f.loadEngineNet("big");
    await tick(); // persistence/pruning is independent of readiness
    expect(f.saved.has("/static/engine/deadbeef/nn-old.nnue")).toBe(false);
    expect(f.saved.has(url("lite"))).toBe(true);
    expect(f.saved.has("/static/engine/ort/ort.wasm")).toBe(true);
    const reload = createEngineAssetManager({ builds, cacheStorage: f.cacheStorage, fetchAsset: f.fetchAsset });
    const phases = [];
    reload.subscribeEngineAsset("big", s => phases.push(s.phase));
    same(await reload.loadEngineNet("big"));
    expect(phases).not.toContain("download");
    expect(phases.at(-1)).toBe("ready");
    expect(f.fetchAsset).toHaveBeenCalledTimes(1);
  });

  it("keeps one promise when a progress listener requests the net with cache access denied", async () => {
    const f = fixture({ cacheStorage: () => { throw new Error("denied"); } });
    let joined;
    f.subscribeEngineAsset("big", state => {
      if (state.phase === "download") joined = f.loadEngineNet("big");
    });
    const first = f.loadEngineNet("big");
    await first;
    expect(joined).toBe(first);
    expect(f.fetchAsset).toHaveBeenCalledTimes(1);
  });

  it.each(["unavailable", "open", "match", "put", "put-after-read", "keys", "delete"])(
    "cache %s failure leaves the network load usable", async boundary => {
      const f = fixture();
      f.saved.set("/static/engine/deadbeef/nn-old.nnue", bytes);
      const denied = () => { throw new Error("denied/quota/private mode"); };
      if (boundary === "unavailable") f.cacheStorage.mockImplementation(denied);
      else if (boundary === "open") f.cacheStorage.mockReturnValue({ open: denied });
      else if (boundary === "put-after-read") f.cache.put.mockImplementation(async (_url, response) => {
        await response.body.getReader().read();
        throw new Error("quota");
      });
      else f.cache[boundary].mockImplementation(denied);
      same(await f.loadEngineNet("big"));
      await tick();
      expect(f.fetchAsset).toHaveBeenCalledTimes(1);
      if (boundary.startsWith("put")) expect(f.cache.delete).not.toHaveBeenCalled();
    });

  it("backpressures a stalled cache reader instead of buffering an unattended clone", async () => {
    let reader, pulls = 0;
    const f = fixture({ fetchAsset: async () => new Response(new ReadableStream({
      pull(controller) {
        pulls++;
        if (pulls <= 2) controller.enqueue(bytes.slice((pulls - 1) * 4, pulls * 4));
        else controller.close();
      },
    }, { highWaterMark: 0 })) });
    f.cache.put.mockImplementation(async (_key, response) => {
      reader = response.body.getReader();
      // Simulate Cache Storage not reading yet.
      await new Promise(resolve => { f.resumeCache = resolve; });
      while (!(await reader.read()).done) { /* drain */ }
    });
    const pending = f.loadEngineNet("big");
    await tick();
    expect(pulls).toBe(1);
    f.resumeCache();
    same(await pending);
  });

  it("reads a response with no body in one piece", async () => {
    const arrayBuffer = vi.fn(async () => bytes.buffer);
    const noBody = fixture({ fetchAsset: async () => ({ ok: true, body: null, arrayBuffer }) });
    same(await noBody.loadEngineNet("big"));
    expect(arrayBuffer).toHaveBeenCalledTimes(1);
  });

  it.each(["network", "http", "stream"])("replays %s errors without refetch", async boundary => {
    const f = fixture(), states = [];
    if (boundary === "network") f.fetchAsset.mockRejectedValue(new Error("offline"));
    if (boundary === "http") f.fetchAsset.mockResolvedValue(new Response(null, { status: 503 }));
    if (boundary === "stream") f.fetchAsset.mockResolvedValue(new Response(new ReadableStream({
      start(controller) { controller.error(new Error("download interrupted")); },
    })));
    const pending = f.loadEngineNet("big");
    await expect(pending).rejects.toBeInstanceOf(EngineAssetError);
    f.subscribeEngineAsset("big", state => states.push(state));
    expect(states[0]).toMatchObject({ net: "big", phase: "error", total: 8, error: expect.any(EngineAssetError) });
    expect(f.loadEngineNet("big")).toBe(pending);
    await expect(f.loadEngineNet("big")).rejects.toBeInstanceOf(EngineAssetError);
    expect(f.fetchAsset).toHaveBeenCalledTimes(1);
  });

  // A device that steps down from the full net keeps none of its 94 MB: the
  // cached file goes and the entry starts over, so a later yes downloads again.
  it("deletes a net's cached bytes and forgets them", async () => {
    const f = fixture();
    await f.loadEngineNet("big");
    await tick();
    expect(f.saved.has(url("big"))).toBe(true);
    await f.removeEngineAsset("big");
    expect(f.cache.delete).toHaveBeenCalledWith(url("big"));
    expect(f.saved.has(url("big"))).toBe(false);
    expect(f.engineAssetState("big")).toMatchObject({ phase: "idle", loaded: 0 });
    same(await f.loadEngineNet("big"));
    expect(f.fetchAsset).toHaveBeenCalledTimes(2);
  });

  it("stops an in-flight download before deleting, so nothing is written behind it", async () => {
    const gates = [];
    const f = fixture({ fetchAsset: async () => new Response(new ReadableStream({
      start(controller) { gates.push(() => { controller.enqueue(bytes); controller.close(); }); },
    }, { highWaterMark: 0 })) });
    const pending = f.loadEngineNet("big").catch(error => error);
    await tick();
    expect(f.saved.has(url("big"))).toBe(false);
    await f.removeEngineAsset("big");
    expect(await pending).toBeInstanceOf(EngineAssetError);
    expect(f.saved.has(url("big"))).toBe(false);
    expect(f.cache.delete).toHaveBeenCalledWith(url("big"));
    expect(f.engineAssetState("big")).toMatchObject({ phase: "idle", loaded: 0 });
    // The next load is a real download, not the stopped one.
    const next = f.loadEngineNet("big");
    await tick();
    gates[1]();
    same(await next);
  });

  // Each worker gets its own copy at start; the page's copy of the full net is 94 MB
  // that only spares the next start a disk read, so it goes once nothing asks for it.
  describe("the page's copy of a net", () => {
    afterEach(() => vi.useRealTimers());

    it("goes once no engine has asked for a while, and the next start reads it from disk", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const f = fixture(), phases = [];
      const first = f.loadEngineNet("big");
      same(await first);
      await vi.advanceTimersByTimeAsync(0); // the cache write lands
      await vi.advanceTimersByTimeAsync(NET_HOLD_MS - 1);
      expect(f.loadEngineNet("big")).toBe(first); // still asked for: the hold starts over
      await vi.advanceTimersByTimeAsync(NET_HOLD_MS - 1);
      expect(f.loadEngineNet("big")).toBe(first);
      await vi.advanceTimersByTimeAsync(NET_HOLD_MS);
      f.subscribeEngineAsset("big", s => phases.push(s));
      const second = f.loadEngineNet("big");
      expect(second).not.toBe(first);
      same(await second);
      expect(f.fetchAsset).toHaveBeenCalledTimes(1);
      expect(phases.map(s => s.phase)).not.toContain("download");
      expect(f.engineAssetState("big")).toMatchObject({ phase: "ready", loaded: 8, total: 8 });
    });

    it("stays when Cache Storage could not keep it, so the net never downloads twice", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const f = fixture();
      f.cache.put.mockRejectedValue(new Error("quota"));
      const first = f.loadEngineNet("big");
      same(await first);
      await vi.advanceTimersByTimeAsync(NET_HOLD_MS * 2);
      expect(f.loadEngineNet("big")).toBe(first);
      expect(f.fetchAsset).toHaveBeenCalledTimes(1);
    });
  });
});