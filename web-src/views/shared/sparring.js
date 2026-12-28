import { createEngineProvider } from "../../engine/stockfish-provider.js";
import { waitForEngineSearch } from "../../engine/engine-search-wait.js";
import { inBook, repliesTo } from "./position-marks.js";

// Stockfish as a sparring partner for a visitor: a shallow look at a position,
// and a choice among its better moves, so the strongest one is only the
// likeliest. Scores are in pawns for the side to move; a mate is near 100.

const DEPTH = 10, LINES = 5, MOST = 10, SLACK = 1, REACH = 3; // how far below the best a move may fall
const MATE = 100;
let engine = null, queue = Promise.resolve();

const known = new Map();

// Resolves to [{ uci, line, from, to, score }], best first, or null without an engine.
export function weigh(fen, lines = LINES, depth = DEPTH) {
  const key = `${lines} ${depth} ${fen}`;
  if (known.has(key)) return known.get(key);
  const look = async () => {
    const first = !engine;
    engine ||= createEngineProvider({ maxDepth: DEPTH, maxMultipv: MOST });
    if (engine.kind === "unavailable") return null;
    await engine[first ? "open" : "update"]({ fen, multipv: lines, depth });
    const { pvs } = await waitForEngineSearch(engine, { timeoutMs: 8000, targetDepth: depth, fen });
    const turn = fen.split(" ")[1] === "w" ? 1 : -1;
    return pvs.filter((pv) => pv?.pv_uci?.length).map(({ pv_uci: line, score_cp: cp, mate_in: mate }) => [line[0], line, cp, mate]).map(([uci, line, cp, mate]) => ({
      uci, line, from: uci.slice(0, 2), to: uci.slice(2, 4),
      score: turn * (mate == null ? cp / 100 : Math.sign(mate) * (MATE - Math.abs(mate))),
    }));
  };
  const answer = queue.then(look).catch(() => null);
  queue = answer;
  known.set(key, answer);
  return answer;
}

// A move's chance falls with what it gives up; a mate is always played.
export function sharesOf(moves) {
  const [best] = moves, open = best.score > MATE / 2 ? [best] : moves.filter(({ score }) => score > best.score - REACH);
  const weights = open.map(({ score }) => Math.exp((score - best.score) / SLACK)), sum = weights.reduce((a, b) => a + b, 0);
  return open.map(({ uci }, i) => ({ uci, share: weights[i] / sum }));
}

// An answer, or null if it takes longer than a visitor would wait.
export const soon = (answer, ms) => Promise.race([answer, new Promise((resolve) => { setTimeout(resolve, ms, null); })]);

// What the other side may play: a named opening's moves, then Stockfish's.
export async function answersTo(fen) {
  const moves = inBook(fen) ? null : await soon(weigh(fen), 2500);
  return moves?.length ? sharesOf(moves) : repliesTo(fen);
}
