// "Find mistakes": the mistakes a scouted player repeats, out of the engine scan's game
// records (scout-engine.js), and their place in the game plan. A mistake counts once it
// recurs in three games and in one game in ten at that position; it is measured on that
// move alone, and by position, so move orders into it add up.

import { fitsPreparation } from "./prep-answers.js";
import { positionKey } from "./board/move-motion.js";
import { GAME_PLAN_MIN_GAMES, PLAN_ROWS, SCOUT_MIN_ROUTE_REACH, branchPathKey, fenAfterLine, playedChance, uciToSan } from "./scout.js";

/**
 * Map path -> the costliest recurring mistake in the position it reaches: { ucis, sans (the
 * way there most games took), playedUci, playedSan, occurrences, visits, avgCpLoss,
 * replyUci, yourCp }.
 */
export function recurringMistakes(scanRecords) {
  const positions = new Map();
  for (const record of scanRecords || []) {
    for (const move of record.moves || []) {
      const key = positionKey(move.fenBefore);
      if (!positions.has(key)) positions.set(key, { visits: 0, paths: new Map(), mistakes: new Map() });
      const at = positions.get(key);
      at.visits += 1;
      const path = at.paths.get(move.pathKey) || { games: 0, move };
      at.paths.set(move.pathKey, { ...path, games: path.games + 1 });
      if (!move.isInaccuracy) continue;
      if (!at.mistakes.has(move.playedUci)) at.mistakes.set(move.playedUci, []);
      at.mistakes.get(move.playedUci).push(move);
    }
  }
  const patterns = new Map();
  for (const { visits, paths, mistakes } of positions.values()) {
    let worst = null;
    for (const moves of mistakes.values()) {
      if (moves.length < GAME_PLAN_MIN_GAMES || moves.length < visits * SCOUT_MIN_ROUTE_REACH) continue;
      const totalCpLoss = moves.reduce((sum, m) => sum + m.cpLoss, 0);
      if (!worst || totalCpLoss > worst.totalCpLoss) worst = { moves, totalCpLoss };
    }
    if (!worst) continue;
    const [pathKey, { move: way }] = [...paths].sort((a, b) => b[1].games - a[1].games)[0];
    const [move] = worst.moves;
    patterns.set(pathKey, {
      ucis: way.pathUcis, sans: way.pathSans, playedUci: move.playedUci, playedSan: move.playedSan,
      occurrences: worst.moves.length, visits, avgCpLoss: worst.totalCpLoss / worst.moves.length,
      replyUci: move.ourReplyUci, yourCp: move.yourCp,
    });
  }
  return patterns;
}

/** Marks each line that contains a recurring mistake with the last one in it. */
export function markMistakes(targets, patterns) {
  if (!patterns?.size) return targets;
  return targets.map((target) => {
    for (let ply = target.ucis.length - 1; ply >= 0; ply -= 1) {
      const pattern = patterns.get(branchPathKey(target.ucis.slice(0, ply)));
      if (pattern?.playedUci === target.ucis[ply]) return { ...target, enginePattern: pattern };
    }
    return target;
  });
}

const cost = (pattern) => pattern.occurrences * Math.min(pattern.avgCpLoss, 1000);

// Leaving your repertoire for one of their mistakes has to win about a piece.
const WORTH_LEAVING_PREP_CP = 200;

/**
 * The plan with their recurring mistakes in it, before anything the model expects: those
 * your repertoires lead to, costliest first, then the blunders that need another move of
 * yours.
 */
export function planWithMistakes(plan, patterns, { games, lookups, oppColor }) {
  const side = oppColor === "white" ? "black" : "white";
  const rows = [...(patterns?.values() || [])]
    .map((pattern) => ({ pattern, ucis: [...pattern.ucis, pattern.playedUci], fits: fitsPreparation(lookups, pattern.ucis, side) }))
    .filter(({ pattern, fits }) => pattern.replyUci && (fits || pattern.avgCpLoss >= WORTH_LEAVING_PREP_CP))
    .sort((a, b) => Number(b.fits) - Number(a.fits) || cost(b.pattern) - cost(a.pattern))
    // A costlier mistake further down the same line says it all.
    .filter(({ ucis }, i, all) => !all.slice(0, i).some((worse) => branchPathKey(worse.ucis).startsWith(`${branchPathKey(ucis)}>`)))
    .map(({ pattern, ucis }) => ({
      ucis, sans: [...pattern.sans, pattern.playedSan], prepCategory: "mistake",
      engineAnswer: { uci: pattern.replyUci, san: uciToSan(fenAfterLine(ucis), pattern.replyUci) },
      personalModel: { endCp: pattern.yourCp, reachPct: playedChance(games, ucis, oppColor) * 100,
        replyProb: (pattern.occurrences / pattern.visits) * 100, played: true },
    }));
  const taken = new Set(rows.map((row) => branchPathKey(row.ucis)));
  return markMistakes([...rows, ...plan.filter((row) => !taken.has(branchPathKey(row.ucis)))].slice(0, PLAN_ROWS), patterns);
}
