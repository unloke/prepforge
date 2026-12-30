import {
  CP_CLAMP, EXCELLENT_MAX_LOSS, GOOD_MAX_LOSS, INACCURACY_MAX_LOSS, MISSED_MATE_MAX, MISTAKE_MAX_LOSS, WC_SIGMOID_SCALE,
} from "./grade-thresholds.js";

// Move grades while the whole-game pass is still running. A move is gradable as
// soon as Stockfish has read the position before it and the one after, so the
// list fills in behind the eval graph instead of waiting for Maia and the save.
// Review uses this same base grade before applying Maia upgrades.

function whiteWin(ev) {
  const mate = Number(ev.mate_in) || 0;
  const cp = mate ? Math.sign(mate) * CP_CLAMP : Number(ev.score_cp) || 0;
  return 1 / (1 + Math.exp(-WC_SIGMOID_SCALE * Math.max(-CP_CLAMP, Math.min(CP_CLAMP, cp))));
}

// What a move cost its mover, in points of win chance.
function winLoss(move, before, after) {
  const mover = (ev) => (move.side === "black" ? 1 - whiteWin(ev) : whiteWin(ev));
  return Math.max(0, mover(before) - mover(after)) * 100;
}

export function liveGrade(move, before, after) {
  if (before.best_move_uci && before.best_move_uci === move.uci) return "best";
  const loss = winLoss(move, before, after);
  // The evaluation is capped, so a mate let go for a won position costs next to nothing.
  const mate = (ev) => (move.side === "black" ? -1 : 1) * (Number(ev.mate_in) || 0);
  const mated = Number(after.depth) === 0 && loss === 0; // the move itself mates
  if (mate(before) > 0 && mate(before) <= MISSED_MATE_MAX && !(mate(after) > 0) && !mated && loss <= MISTAKE_MAX_LOSS) return "missed_win";
  if (loss <= EXCELLENT_MAX_LOSS) return "excellent";
  if (loss <= GOOD_MAX_LOSS) return "good";
  if (loss <= INACCURACY_MAX_LOSS) return "inaccuracy";
  if (loss <= MISTAKE_MAX_LOSS) return "mistake";
  return "blunder";
}

// A grade that says "mistake" ought to stand up to a longer look. Where one search puts a
// move at or just short of a mistake (or a mate let go), both of its positions are worth
// a second one. A move that threw the game away is wrong at any depth.
const DOUBT_FROM = INACCURACY_MAX_LOSS - 2, DOUBT_TO = 25;
export function doubtfulPositions(moves, evals) {
  const fens = new Set();
  for (const move of moves) {
    const before = evals.get(move.fen_before), after = evals.get(move.fen_after);
    if (!before || !after) continue;
    const loss = winLoss(move, before, after), grade = liveGrade(move, before, after);
    if (grade === "best" || !(grade === "missed_win" || (loss > DOUBT_FROM && loss < DOUBT_TO))) continue;
    for (const fen of [move.fen_before, move.fen_after]) if (Number(evals.get(fen).depth) > 0) fens.add(fen);
  }
  return [...fens];
}

// push(fen, eval) takes each result of the pass; onGrade(ply, grade) fires once
// per move. `grades` is the ply -> grade map the move list reads.
export function createLiveGrader(moves, onGrade) {
  const evals = new Map();
  const grades = new Map();
  const waiting = new Map(); // fen -> moves that have it before or after them
  for (const move of moves || []) {
    for (const fen of [move.fen_before, move.fen_after]) {
      if (!waiting.has(fen)) waiting.set(fen, []);
      waiting.get(fen).push(move);
    }
  }
  return {
    grades,
    push(fen, ev) {
      if (!ev || evals.has(fen)) return;
      evals.set(fen, ev);
      for (const move of waiting.get(fen) || []) {
        const ply = Number(move.ply);
        const before = evals.get(move.fen_before), after = evals.get(move.fen_after);
        if (grades.has(ply) || !before || !after) continue;
        grades.set(ply, liveGrade(move, before, after));
        onGrade?.(ply, grades.get(ply));
      }
    },
  };
}

// The running pass's grades on `state.liveGrades`, with the move list repainted
// (throttled) as they land. They stay until the saved review or another game
// replaces them, so a stopped run keeps the grades it reached.
export function startLiveGrades(state, moves, { isCurrent, repaint }) {
  let timer = 0;
  const mine = () => isCurrent() && state.liveGrades === grader.grades;
  const grader = createLiveGrader(moves, () => {
    if (timer || !mine()) return;
    timer = setTimeout(() => {
      timer = 0;
      if (mine()) repaint();
    }, 250);
  });
  state.liveGrades = grader.grades;
  return grader;
}
