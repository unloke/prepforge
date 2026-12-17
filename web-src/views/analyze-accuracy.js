import { moveAccuracy } from "../explain.js";

// Game accuracy per side, on the scale Lichess publishes (lichess.org/page/accuracy):
// each move's accuracy is weighted by how swingy the game was around it, and the
// weighted mean is averaged with the harmonic mean so one blunder still counts.

const spread = (values) => {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length);
};

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// White win % after each ply, with the starting position first.
function winTrail(rows) {
  return [rows[0].winBefore, ...rows.map((row) => row.winAfter)];
}

// Volatility around move i: the spread of `span` consecutive win values that end
// just after it, slid back to the start of the game for the opening moves.
function volatility(trail, i, span) {
  const start = Math.max(0, i + 2 - span);
  const values = trail.slice(start, start + span);
  return values.some((v) => v == null) ? null : clamp(spread(values), 0.5, 12);
}

function sideScore(scored) {
  if (!scored.length) return null;
  let weightSum = 0, weighted = 0, inverse = 0;
  for (const { accuracy, weight } of scored) {
    weightSum += weight;
    weighted += accuracy * weight;
    inverse += 1 / Math.max(1, accuracy);
  }
  return Math.round((weighted / weightSum + scored.length / inverse) / 2);
}

export function averageAccuracy(rows) {
  if (!rows.length) return null;
  const trail = winTrail(rows);
  const span = clamp(Math.floor(rows.length / 10), 2, 8);
  const scored = { white: [], black: [] };
  rows.forEach((row, i) => {
    if (row.winBefore == null || row.winAfter == null) return;
    if (row.move?.classification === "forced") return;
    const weight = volatility(trail, i, span);
    if (weight == null) return;
    const mover = (win) => (row.side === "black" ? 100 - win : win);
    const isBest = !!(row.move?.uci && row.move.uci === row.move.best_move_uci);
    const accuracy = isBest ? 100 : moveAccuracy(mover(row.winBefore), mover(row.winAfter));
    scored[row.side]?.push({ accuracy, weight });
  });
  return { white: sideScore(scored.white), black: sideScore(scored.black) };
}
