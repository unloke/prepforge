// What the scouted player's own games say in each opening position, and the habits
// among it: a move they repeat more than players of their level do, that suits you.

import { Chess } from "chess.js";
import { normalizedSubsetProbs, sfEvalToStmWinProb, terminalStmWinProb } from "./scout-prep-tree.js";
import { applyUciMove, legalColsAndUcis, posKey } from "./engine/opponent-model-encoding.js";
import { GAME_PLAN_MIN_GAMES } from "./scout.js";

/** How much a habit must be worth to you, in win probability. */
export const HABIT_GAIN = 0.015;

/**
 * Their games by position, with them to move: Map key -> { key, ucis, games, moves,
 * and the model's context for it }. `rows` are the opponent model's opening rows, one
 * per game and turn, oldest game first (engine/opponent-model-encoding.js).
 */
export function observedPositions(rows, { maxPly = 10 } = {}) {
  const positions = new Map();
  for (const row of rows || []) {
    if (row.ply >= maxPly) continue;
    let at = positions.get(row.key);
    if (!at) positions.set(row.key, (at = { key: row.key, games: 0, moves: new Map() }));
    if (at.line === row.line) continue; // the same game back in the same position
    at.games += 1;
    at.moves.set(row.uci, (at.moves.get(row.uci) || 0) + 1);
    // The newest game's way there stands for the position.
    Object.assign(at, { line: row.line, ply: row.ply, ucis: row.line.slice(0, row.ply), fen: `${row.key} 0 1`,
      boards: row.boards, kpf: row.kpf, own: row.own, opp: row.opp });
  }
  return positions;
}

/**
 * How likely they are to go down a line when you play your moves in it: the product of
 * their shares at each of their turns. 0 once a turn was never seen.
 */
export function observedChance(positions, ucis, oppColor) {
  const chess = new Chess();
  const turn = oppColor === "white" ? "w" : "b";
  let chance = 1;
  for (const uci of ucis) {
    if (chess.turn() === turn) {
      const at = positions.get(posKey(chess));
      chance *= at ? (at.moves.get(uci) || 0) / at.games : 0;
    }
    if (!chance || !applyUciMove(chess, uci)) return 0;
  }
  return chance;
}

/**
 * One habit per position: the move they have played in at least GAME_PLAN_MIN_GAMES
 * games there that the model gives them more often than their level, by as much as the
 * extra share is worth to you. Best first: { ucis, prob, gain }, `ucis` ending on it.
 */
export async function findHabits({ positions, policyBatchFn, sfSingleFn, shouldCancel = () => false }) {
  const items = [];
  for (const at of positions) {
    const repeated = [...at.moves].filter(([, n]) => n >= GAME_PLAN_MIN_GAMES).map(([uci]) => uci);
    if (!repeated.length) continue;
    const { cols, ucis: legalUcis } = legalColsAndUcis(new Chess(at.fen));
    items.push({ ...at, cols, legalUcis, repeated: repeated.map((uci) => legalUcis.indexOf(uci)).filter((i) => i >= 0) });
  }
  if (!items.length) return [];
  const preds = await policyBatchFn(items);
  const habits = [];
  for (const [i, it] of items.entries()) {
    if (shouldCancel()) return [];
    const pred = preds[i];
    if (!pred?.lpFinal) continue;
    const base = pred.lpBase || pred.lpFinal;
    // The replies that matter at their level, and the ones they repeat.
    const usual = it.cols.map((_, j) => j).sort((a, b) => base[b] - base[a]).slice(0, 4);
    const kept = [...new Set([...usual, ...it.repeated])];
    const theirs = normalizedSubsetProbs(pred.lpFinal, kept);
    const level = normalizedSubsetProbs(base, kept);
    const extra = (j) => (it.repeated.includes(kept[j]) ? theirs[j] - level[j] : 0);
    // A share cannot be worth more than itself: no engine read for a player like any other.
    if (!kept.some((_, j) => extra(j) >= HABIT_GAIN)) continue;
    const wins = await Promise.all(kept.map((idx) => yourWinAfter(it.fen, it.legalUcis[idx], sfSingleFn)));
    if (wins.some((win) => win == null)) continue;
    const usualWin = level.reduce((sum, p, j) => sum + p * wins[j], 0);
    let best = null;
    for (let j = 0; j < kept.length; j++) {
      const gain = extra(j) * (wins[j] - usualWin);
      if (gain >= HABIT_GAIN && (!best || gain > best.gain)) {
        best = { ucis: [...it.ucis, it.legalUcis[kept[j]]], prob: Math.exp(pred.lpFinal[kept[j]]), gain, games: it.games };
      }
    }
    if (best) habits.push(best);
  }
  return habits.sort((a, b) => b.gain * b.games - a.gain * a.games);
}

async function yourWinAfter(fen, uci, sfSingleFn) {
  const chess = new Chess(fen);
  if (!applyUciMove(chess, uci)) return null;
  return terminalStmWinProb(chess) ?? sfEvalToStmWinProb(await sfSingleFn(chess.fen()));
}
