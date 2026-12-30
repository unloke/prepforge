import { planFor } from "./repertoire-plan.js";

// Works out White's setups away from the page, a man at a time, and drops a position
// as soon as another is asked about.
let latest = 0;
self.onmessage = async ({ data: { id, fen, ucis, was } }) => {
  latest = id;
  for (const part of planFor(fen, ucis, was)) {
    self.postMessage({ id, ...part });
    await new Promise((done) => { setTimeout(done, 0); });
    if (latest !== id) return;
  }
  self.postMessage({ id, done: true });
};
