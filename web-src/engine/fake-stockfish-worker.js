// A controllable stand-in for fast-web-stockfish's st-worker.js. It answers `init` with
// `ready` on the next microtask, records every UCI command, and lets the test deliver UCI
// lines back on demand. `isready` → `readyok` is auto-answered so open()/update() resolve.
export class FakeWorker {
  // `autoReady = false` models a worker still starting up: it never answers `isready`, so the
  // provider stays mid-handshake — the state needed to exercise close()-during-init.
  constructor({ autoReady = true } = {}) {
    this.posted = [];
    this.init = null;
    this.onmessage = null;
    this.onerror = null;
    this.terminated = false;
    this.autoReady = autoReady;
  }
  postMessage(msg) {
    if (this.terminated) return;
    if (msg.type === "init") {
      this.init = msg;
      this.stopFlag = new Int32Array(msg.stopBuffer);
      queueMicrotask(() => this.send({ type: "ready" }));
      return;
    }
    if (typeof msg.gen === "number") this.gen = msg.gen;
    this.posted.push(msg.cmd);
    if (msg.cmd === "isready" && this.autoReady) this.emit("readyok");
  }
  // The engine's view of the shared stop flag: has the latest `go` been told to stop?
  stopRequested() {
    return Atomics.load(this.stopFlag, 0) >= this.gen;
  }
  // A terminated worker delivers no more messages, like the real Worker.terminate().
  terminate() {
    this.terminated = true;
  }
  send(data) {
    if (!this.terminated) this.onmessage?.({ data });
  }
  emit(line) {
    this.send({ type: "out", line });
  }
}
