// Worker-lifetime budget shared by every browser Stockfish consumer.
export function createComputeBudget({ limit = 4, backgroundLimit = 3,
  scheduleIdle = fn => globalThis.requestIdleCallback ? requestIdleCallback(fn) : setTimeout(fn, 100),
  settleMs = 1000,
  cancelIdle = id => globalThis.cancelIdleCallback ? cancelIdleCallback(id) : clearTimeout(id),
} = {}) {
  let used = 0, background = 0;
  const queue = [];
  const idle = new Map(); // reclaim -> when it went idle
  const allocations = new Set();
  let batches = 0;
  let sessions = 0, probe = null, idleTask = null, settling = null;
  const probes = [];
  function demand() { probe?.onDemand?.(); }
  function drainProbe() {
    if (!probes.length || probe || sessions || batches || queue.length) return;
    // Only warm workers nobody has come back to may be reclaimed for a probe: one that
    // rests between two searches would be started again at once, over and over.
    clearTimeout(settling);
    const rests = Math.max(0, ...[...idle.values()].map((since) => since + settleMs - Date.now()));
    if (rests) { settling = setTimeout(drainProbe, rests); return; }
    for (const reclaim of [...idle.keys()]) { idle.delete(reclaim); reclaim(); }
    if (used || idleTask !== null) return;
    idleTask = scheduleIdle(() => {
      idleTask = null;
      if (used || sessions || batches || queue.length || probe || !probes.length) return;
      const entry = probes.shift();
      entry.cleanup();
      probe = entry;
      entry.resolve(() => { if (probe === entry) { probe = null; drainProbe(); } });
    });
  }
  function reclaimIdle() {
    if (!queue.length) return;
    const reclaim = idle.keys().next().value;
    if (reclaim) {
      idle.delete(reclaim);
      reclaim();
    }
  }
  function drain() {
    queue.sort((a, b) => Number(b.interactive) - Number(a.interactive));
    while (used < limit) {
      const i = queue.findIndex((entry) => (!batches || entry.batch) && (entry.interactive || background < backgroundLimit));
      if (i < 0) { reclaimIdle(); drainProbe(); return; }
      const entry = queue.splice(i, 1)[0];
      entry.cleanup();
      used++;
      if (!entry.interactive) background++;
      allocations.add(entry);
      let released = false;
      entry.resolve(() => {
        if (released) return;
        released = true;
        allocations.delete(entry);
        used--;
        if (!entry.interactive) background--;
        drain();
      });
    }
    reclaimIdle();
    drainProbe();
  }
  function acquire({ interactive = false, signal, batch = false, reclaim } = {}) {
    if (signal?.aborted) return Promise.reject(new DOMException("Engine allocation stopped", "AbortError"));
    demand();
    return new Promise((resolve, reject) => {
      const abort = () => {
        const i = queue.indexOf(entry);
        if (i >= 0) queue.splice(i, 1);
        entry.cleanup();
        reject(new DOMException("Engine allocation stopped", "AbortError"));
        drainProbe();
      };
      const entry = { interactive, batch, reclaim, resolve, cleanup: () => signal?.removeEventListener("abort", abort) };
      signal?.addEventListener("abort", abort, { once: true });
      queue.push(entry);
      drain();
    });
  }
  function registerIdle(reclaim) {
    idle.set(reclaim, Date.now());
    reclaimIdle();
    drainProbe();
    return () => idle.delete(reclaim);
  }
  function beginBatch() {
    batches++;
    demand();
    for (const entry of [...allocations]) if (!entry.batch) entry.reclaim?.();
    for (const reclaim of [...idle.keys()]) reclaim();
    let ended = false;
    return () => { if (!ended) { ended = true; batches--; drain(); } };
  }
  return {
    acquire, registerIdle,
    configure(workers) { limit = backgroundLimit = workers; drain(); },
    beginSession() {
      sessions++;
      // Maia follow-ups and save/render still belong to the whole-game run.
      // Reopening live engines between its batches defeats the phone's one-worker
      // follow-up limit and leaves a full heap resident during persistence.
      const endBatch = beginBatch();
      let ended = false;
      return () => { if (!ended) { ended = true; sessions--; endBatch(); } };
    },
    acquireProbe({ signal, onDemand } = {}) {
      if (signal?.aborted) return Promise.reject(new DOMException("Detection stopped", "AbortError"));
      return new Promise((resolve, reject) => {
        const abort = () => {
          const i = probes.indexOf(entry);
          if (i >= 0) probes.splice(i, 1);
          entry.cleanup();
          if (!probes.length && idleTask !== null) { cancelIdle(idleTask); idleTask = null; }
          reject(new DOMException("Detection stopped", "AbortError"));
        };
        const entry = { resolve, onDemand, cleanup: () => signal?.removeEventListener("abort", abort) };
        signal?.addEventListener("abort", abort, { once: true });
        probes.push(entry);
        drainProbe();
      });
    },
    beginBatch,
    snapshot: () => ({ used, background, queued: queue.length, limit, backgroundLimit }),
  };
}

export const stockfishBudget = createComputeBudget({ limit: 1, backgroundLimit: 1 });
