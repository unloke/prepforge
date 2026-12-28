// Review tool only (delete before any PR): a deeper look at White's moves in the recordings.
import { createEngineProvider } from "../../engine/stockfish-provider.js";
import { waitForEngineSearch } from "../../engine/engine-search-wait.js";

let engine = null;
globalThis.repWeigh = async (fen, depth = 16) => {
  const first = !engine;
  engine ||= createEngineProvider({ maxDepth: depth, maxMultipv: 5 });
  await engine[first ? "open" : "update"]({ fen, multipv: 5 });
  const { pvs } = await waitForEngineSearch(engine, { timeoutMs: 20000, fen });
  return pvs.filter((pv) => pv?.pv_uci?.length).map(({ pv_uci: [uci], score_cp: cp, mate_in: mate }) => ({ uci, score: mate == null ? cp / 100 : Math.sign(mate) * 100 }));
};
