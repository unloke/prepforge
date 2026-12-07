// At most one copy of each net's bytes per page; Cache Storage keeps them between visits.
const CACHE_NAME = "prepforge-stockfish";
// How long the page keeps a net's bytes after the last engine asked for them. Every
// worker gets its own copy at start, so the page's copy only saves the next start a
// disk read; holding the full net's 94 MB for the tab's whole life bought nothing more.
export const NET_HOLD_MS = 60_000;

export class EngineAssetError extends Error {
  constructor(cause) {
    super(`Engine asset failed: ${cause.message}`, { cause });
    this.name = "EngineAssetError";
  }
}

export function createEngineAssetManager({
  builds = globalThis.__STOCKFISH__,
  fetchAsset = (...args) => fetch(...args),
  cacheStorage = () => globalThis.caches,
  holdMs = NET_HOLD_MS,
} = {}) {
  const entries = new Map();
  const urlFor = net => `/static/engine/${builds[net].dir}/${builds[net].net}`;
  const folders = new Set(Object.values(builds).map(b => b.dir));
  function entryFor(net) {
    const url = urlFor(net);
    if (!entries.has(url)) entries.set(url, {
      state: { net, phase: "idle", loaded: 0, total: builds[net].bytes, error: null },
      listeners: new Set(), promise: null, generation: 0, abort: null, onDisk: false, release: null,
    });
    return entries.get(url);
  }
  function emit(entry, changes) {
    Object.assign(entry.state, changes);
    for (const fn of [...entry.listeners]) {
      try { fn({ ...entry.state }); } catch { /* consumer error */ }
    }
  }
  async function prune(cache) {
    for (const key of await cache.keys()) {
      const folder = new URL(key.url).pathname.match(/^\/static\/engine\/([0-9a-f]{8})\//)?.[1];
      if (folder && !folders.has(folder)) await cache.delete(key);
    }
  }
  // A net this device no longer runs keeps no bytes: the load in flight is
  // stopped, the entry starts over, and its cached file is gone. A load that was
  // already running cannot write behind the delete (see `live` below).
  async function remove(net) {
    const entry = entryFor(net);
    entry.generation++;
    entry.abort?.();
    entry.abort = null;
    entry.promise = null;
    entry.onDisk = false;
    clearTimeout(entry.release);
    entry.release = null;
    emit(entry, { phase: "idle", loaded: 0, error: null });
    try {
      const cache = await cacheStorage()?.open(CACHE_NAME);
      await cache?.delete(urlFor(net));
    } catch { /* denied, private mode or already evicted */ }
  }
  async function load(entry, url) {
    const generation = entry.generation;
    const live = () => entry.generation === generation;
    let cache, response;
    try {
      cache = await cacheStorage()?.open(CACHE_NAME);
      response = await cache?.match(url);
    } catch { /* denied, private mode or eviction: use the network */ }
    const cached = !!response;
    if (cached) entry.onDisk = true;
    else emit(entry, { phase: "download" });
    if (!response) response = await fetchAsset(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} loading ${url}`);
    if (!live()) throw new Error(`net ${entry.state.net} removed`);

    // Cache.put consumes its stream concurrently. Await each write so a slower
    // cache consumer cannot accumulate an entire second net in a tee/clone queue.
    let writer, stored;
    if (cache && !cached) {
      const stream = new TransformStream();
      writer = stream.writable.getWriter();
      stored = Promise.resolve().then(() => cache.put(url, new Response(stream.readable, {
        headers: { "Content-Type": "application/octet-stream" },
      }))).then(() => {
        if (live()) entry.onDisk = true;
        void prune(cache).catch(() => {});
      }).catch(() => {
        const failed = writer;
        writer = null;
        void failed?.abort().catch(() => {});
      });
    }
    const reader = response.body?.getReader();
    let stopped = false;
    // remove() fails the stream a consumer is reading: the read that is waiting
    // rejects at once, so the load ends here instead of after the whole net.
    let failStream = null;
    let loaded = 0;
    const counted = new ReadableStream({
      async pull(controller) {
        failStream = (reason) => { stopped = true; try { controller.error(reason); } catch { /* already closed */ } };
        try {
          const chunk = reader ? await reader.read() : { done: true };
          if (stopped || !live()) return;
          if (chunk.done) {
            // Responses without streaming bodies still use exactly one byte read.
            if (!reader) {
              const bytes = new Uint8Array(await response.arrayBuffer());
              if (writer) await Promise.race([writer.write(bytes), stored]).catch(() => {});
              if (stopped || !live()) return;
              controller.enqueue(bytes);
              emit(entry, { loaded: loaded = bytes.byteLength });
            }
            if (writer) void writer.close().catch(() => {});
            controller.close();
          } else {
            emit(entry, { loaded: loaded += chunk.value.byteLength });
            if (writer) await Promise.race([writer.write(chunk.value), stored]).catch(() => {});
            if (stopped || !live()) return;
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          if (writer) void writer.abort(error).catch(() => {});
          controller.error(error);
        }
      },
      cancel(reason) {
        stopped = true;
        if (writer) void writer.abort(reason).catch(() => {});
        return reader?.cancel(reason);
      },
    });
    entry.abort = () => { stopped = true; failStream?.(new Error(`net ${entry.state.net} removed`)); void counted.cancel().catch(() => {}); };
    try {
      const bytes = await new Response(counted).arrayBuffer();
      if (stopped || !live()) throw new Error(`net ${entry.state.net} removed`);
      emit(entry, { phase: "ready" });
      return bytes;
    } catch (error) {
      // Stop both consumers, rather than leaving a fetch or cache write waiting on
      // abandoned pulls.
      stopped = true;
      if (writer) void writer.abort(error).catch(() => {});
      await reader?.cancel(error).catch(() => {});
      throw error;
    }
  }
  // Let go of the page's copy once no engine has asked for it in `holdMs`, but only
  // when Cache Storage holds the same bytes: the next start reads them from disk.
  // Bytes that could not be stored stay, so no start ever downloads the net twice.
  function hold(entry, promise) {
    clearTimeout(entry.release);
    entry.release = setTimeout(() => {
      entry.release = null;
      if (entry.promise === promise && entry.onDisk) entry.promise = null;
    }, holdMs);
  }
  return {
    engineAssetState(net) { return { ...entryFor(net).state }; },
    // The net's bytes as an ArrayBuffer; each engine worker gets its own copy.
    loadEngineNet(net) {
      const entry = entryFor(net);
      const generation = entry.generation;
      entry.promise ||= Promise.resolve().then(() => load(entry, urlFor(net))).catch(cause => {
        const error = new EngineAssetError(cause);
        // A load stopped by remove() is not this net's failure: the entry is
        // already back to idle, and the next yes downloads again.
        if (entry.generation === generation) emit(entry, { phase: "error", error });
        throw error;
      });
      const promise = entry.promise;
      promise.then(() => { if (entry.promise === promise) hold(entry, promise); }, () => {});
      return promise;
    },
    removeEngineAsset: remove,
    // Whether this net's bytes are on disk: a later visit runs it without a download.
    async isEngineAssetCached(net) {
      try {
        return !!(await (await cacheStorage()?.open(CACHE_NAME))?.match(urlFor(net)));
      } catch { return false; }
    },
    subscribeEngineAsset(net, fn) {
      const entry = entryFor(net);
      entry.listeners.add(fn);
      fn({ ...entry.state });
      return () => entry.listeners.delete(fn);
    },
  };
}

export const { loadEngineNet, removeEngineAsset, subscribeEngineAsset, engineAssetState, isEngineAssetCached } = createEngineAssetManager();
