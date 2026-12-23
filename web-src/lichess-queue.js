// All export consumers on this page share one slot, held until the body
// (including a streamed Scout export) is consumed, cancelled or timed out.
export class LichessRateLimited extends Error {
  constructor(retryInMs) {
    super("Lichess game export rate limit - try again shortly");
    this.name = "LichessRateLimited";
    this.retryInMs = retryInMs;
    this.status = 429;
  }
}

export function createLichessQueue(now = Date.now) {
  let turn = Promise.resolve(), cooldownUntil = 0;
  function check(response) {
    if (response.status === 429) {
      const seconds = Number(response.headers?.get?.("retry-after"));
      const delay = Math.max(60000, Number.isFinite(seconds) ? seconds * 1000 : 0);
      cooldownUntil = now() + delay;
      throw new LichessRateLimited(delay);
    }
    return response;
  }
  return (task, signal) => {
    const run = turn.then(() => {
      signal?.throwIfAborted?.();
      const remaining = cooldownUntil - now();
      if (remaining > 0) throw new LichessRateLimited(remaining);
      return task(check);
    });
    turn = run.catch(() => {});
    return run;
  };
}

export const queueLichess = createLichessQueue();
