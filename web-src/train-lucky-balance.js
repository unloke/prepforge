import { waitForEngineSearch } from "./engine/engine-search-wait.js";

export const LUCKY_MAX_ABS_CP = 150;

export function balancedPracticeEval(pv) {
  return !!pv && pv.mate_in == null && typeof pv.score_cp === "number"
    && Number.isFinite(pv.score_cp) && Math.abs(pv.score_cp) <= LUCKY_MAX_ABS_CP;
}

// One worker per click, reused across candidates via update() and always released.
export function createLuckyBalanceCheck({ signal = null, createProvider = null } = {}) {
  let provider = null;
  let opened = false;
  const cache = new Map();
  return {
    async evaluate(fen) {
      if (cache.has(fen)) return cache.get(fen);
      if (!provider) {
        if (createProvider) {
          provider = createProvider({ maxDepth: 14, maxNodes: 250000, priority: "interactive" });
        } else {
          const { createStockfishWasmProvider } = await import("./engine/stockfish-provider.js");
          provider = createStockfishWasmProvider({ maxDepth: 14, maxNodes: 250000, priority: "interactive" });
        }
      }
      if (!opened) {
        await provider.open({ fen, multipv: 1, depth: 14 });
        opened = true;
      } else {
        await provider.update({ fen, multipv: 1, depth: 14 });
      }
      const snap = await waitForEngineSearch(provider, { targetDepth: 14, timeoutMs: 10000, fen, cancelled: () => signal?.aborted });
      const pv = snap.pvs[0];
      cache.set(fen, pv);
      return pv;
    },
    close() {
      provider?.close();
      provider = null;
      opened = false;
    },
  };
}
