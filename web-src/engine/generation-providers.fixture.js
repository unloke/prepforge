export const pv = (rank, pv_uci, score_cp) => ({ rank, depth: 8, score_cp, mate_in: null, pv_uci, pv_san: [] });

// Fake Stockfish provider: open/update/snapshot/close. Completes immediately (running:false,
// current_depth == max_depth) and returns the configured pvs for the current fen, sliced to
// the requested MultiPV — exactly the contract the real provider exposes.
export function fakeEngineProvider(pvsByFen, { maxDepth = 8 } = {}) {
  let current = null;
  let multipv = 1;
  const calls = [];
  const snap = () => ({
    running: false,
    current_depth: maxDepth,
    max_depth: maxDepth,
    engine: "fake-sf",
    error: null,
    pvs: (pvsByFen[current] || []).slice(0, multipv),
  });
  return {
    kind: "wasm",
    calls,
    async open({ fen, multipv: m }) { calls.push({ type: "open", fen, multipv: m }); current = fen; multipv = m; return snap(); },
    async update({ fen, multipv: m }) { calls.push({ type: "update", fen, multipv: m }); current = fen; multipv = m; return snap(); },
    snapshot: snap,
    async close() { calls.push({ type: "close" }); },
  };
}

export function fakeMaiaProvider(predsByFen) {
  const calls = [];
  return {
    calls,
    terminated: false,
    async predictions({ fen, rating }) { calls.push({ fen, rating }); return predsByFen[fen] || []; },
    terminate() { this.terminated = true; },
  };
}
