const NODE_FIELDS = ["id", "parent_id", "fen", "uci", "is_enabled", "is_prepared", "is_mainline"];
const ATLAS_CACHE_CAP = 8;
const cacheByWorker = new WeakMap();

function getAtlasCache() {
  const ctor = typeof Worker === "function" ? Worker : null;
  if (!ctor) return null;
  let map = cacheByWorker.get(ctor);
  if (!map) { map = new Map(); cacheByWorker.set(ctor, map); }
  return map;
}

function atlasCacheKey(input) {
  const nodes = input.nodes || [];
  let h = 2166136261;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const sig = `${n.id}|${n.parent_id || ""}|${n.uci || ""}|${n.is_enabled === false ? 0 : 1}|${n.is_prepared ? 1 : 0}|${n.is_mainline ? 1 : 0}`;
    for (let j = 0; j < sig.length; j++) { h ^= sig.charCodeAt(j); h = Math.imul(h, 16777619) >>> 0; }
  }
  return `${input.myColor || ""}|${input.rootNodeId || ""}|${input.horizon || ""}|${nodes.length}|${h.toString(16)}`;
}

export function startAtlasPreparation(input, { onResult, onError }) {
  const atlasCache = getAtlasCache();
  const key = atlasCache ? atlasCacheKey(input) : null;
  if (atlasCache && atlasCache.has(key)) {
    const cached = atlasCache.get(key);
    atlasCache.delete(key);
    atlasCache.set(key, cached);
    let active = true;
    queueMicrotask(() => { if (active) onResult(cached); });
    return () => { active = false; };
  }
  let worker, active = true;
  const cancel = () => {
    if (!active) return;
    active = false;
    worker?.terminate();
  };
  const finish = (callback, value) => {
    if (!active) return;
    cancel();
    callback(value);
  };
  try {
    worker = new Worker(new URL("./atlas-preparation-worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => {
      if (data.error !== undefined) finish(onError, new Error(data.error));
      else {
        if (atlasCache) {
          atlasCache.set(key, data.result);
          if (atlasCache.size > ATLAS_CACHE_CAP) atlasCache.delete(atlasCache.keys().next().value);
        }
        finish(onResult, data.result);
      }
    };
    worker.onerror = (event) => finish(onError, new Error(event.message || "Atlas worker failed"));
    worker.onmessageerror = () => finish(onError, new Error("Atlas worker returned unreadable data"));
    worker.postMessage({
      nodes: (input.nodes || []).map((node) => Object.fromEntries(NODE_FIELDS.map((field) => [field, node[field]]))),
      myColor: input.myColor, rootNodeId: input.rootNodeId, horizon: input.horizon,
    });
  } catch (error) {
    finish(onError, error instanceof Error ? error : new Error(String(error)));
  }
  return cancel;
}
