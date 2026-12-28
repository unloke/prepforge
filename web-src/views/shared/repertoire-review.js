// Review tool only (delete before any PR): a deeper look at White's moves in the recordings.
import { createEngineProvider } from "../../engine/stockfish-provider.js";
import { waitForEngineSearch } from "../../engine/engine-search-wait.js";

const engines = new Map();
globalThis.repWeigh = async (fen, depth = 11, lines = 4) => {
  const key = `${depth} ${lines}`, first = !engines.has(key);
  if (first) engines.set(key, createEngineProvider({ maxDepth: depth, maxMultipv: lines }));
  const engine = engines.get(key);
  await engine[first ? "open" : "update"]({ fen, multipv: lines });
  const { pvs } = await waitForEngineSearch(engine, { timeoutMs: 30000, targetDepth: depth, fen });
  return pvs.filter((pv) => pv?.pv_uci?.length).map(({ pv_uci: [uci], score_cp: cp, mate_in: mate }) => ({ uci, score: mate == null ? cp / 100 : Math.sign(mate) * 100 }));
};
