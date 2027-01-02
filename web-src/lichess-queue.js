// All export consumers on this page share one slot, held until the body
// (including a streamed Scout export) is consumed, cancelled or timed out. A
// `long` read (Scout's hundreds of games) lets every waiting short one go first.
export class LichessRateLimited extends Error {
  constructor(retryInMs) {
    super(`Lichess is busy. Try again in ${Math.ceil(retryInMs / 1000)} s.`);
    this.name = "LichessRateLimited";
    this.retryInMs = retryInMs;
    this.status = 429;
  }
}

export function createLichessQueue(now = Date.now) {
  const waiting = [];
  let busy = false, cooldownUntil = 0;
  function check(response) {
    if (response.status === 429) {
      const seconds = Number(response.headers?.get?.("retry-after"));
      const delay = Math.max(60000, Number.isFinite(seconds) ? seconds * 1000 : 0);
      cooldownUntil = now() + delay;
      throw new LichessRateLimited(delay);
    }
    return response;
  }
  async function run({ task, signal }) {
    signal?.throwIfAborted?.();
    const remaining = cooldownUntil - now();
    if (remaining > 0) throw new LichessRateLimited(remaining);
    return task(check);
  }
  async function drain() {
    if (busy) return;
    busy = true;
    while (waiting.length) {
      const job = waiting.shift();
      await run(job).then(job.resolve, job.reject);
    }
    busy = false;
  }
  return (task, signal, { long = false } = {}) => new Promise((resolve, reject) => {
    const ahead = long ? -1 : waiting.findIndex((job) => job.long);
    waiting.splice(ahead < 0 ? waiting.length : ahead, 0, { task, signal, long, resolve, reject });
    void drain();
  });
}

export const queueLichess = createLichessQueue();
