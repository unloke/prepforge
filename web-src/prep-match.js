import { Chess } from "./chess.js";
import { positionKey } from "./board/move-motion.js";

// Hydrated moves already use legal en passant. Custom FENs may name an
// uncapturable square. Keep turn and castling, drop only the move clocks.
export function prepKey(fen) {
  const key = positionKey(fen);
  if (!key || key.endsWith(" -")) return key;
  try { return positionKey(new Chess(fen).fen()); } catch { return null; }
}

// Book objects are immutable snapshots, replaced on an edit. Replay reachable
// edges once per snapshot, keeping the actual tree parent for Build and Train.
const indexes = new WeakMap();
export function positions(rep) {
  if (indexes.has(rep)) return indexes.get(rep);
  const index = new Map();
  const seen = new Set();
  const stack = [{ id: rep.rootId, fen: rep.rootFen }];
  while (stack.length) {
    const { id, fen } = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const key = prepKey(fen);
    if (!index.has(key)) index.set(key, []);
    const entry = { rep, nodeId: id, moves: [] };
    index.get(key).push(entry);
    for (const child of rep.kids.get(id) || []) {
      if (child.is_enabled === false || !child.uci) continue;
      const uci = child.uci;
      try {
        const board = new Chess(fen);
        const move = board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        if (move.lan !== uci) continue;
        entry.moves.push({ rep, nodeId: id, child, san: move.san });
        stack.push({ id: child.id, fen: board.fen() });
      } catch { /* An illegal edge also disconnects its descendants. */ }
    }
  }
  indexes.set(rep, index);
  return index;
}

// The plies one side played as its own repertoire for that colour has them. A repertoire
// that starts later counts from the position it starts at.
function preparedPlies(moves, reps, side) {
  const plies = new Set();
  if (!moves.length || !reps.length) return plies;
  const keys = moves.map((move) => prepKey(move.fen_before));
  for (const rep of reps) {
    if (side && rep.color !== side) continue;
    const start = keys.indexOf(prepKey(rep.rootFen));
    if (start < 0) continue;
    const index = positions(rep);
    for (const [i, move] of moves.entries()) {
      if (i < start || move.side !== rep.color) continue;
      if (index.get(keys[i])?.some((entry) => entry.moves.some(({ child }) => child.uci === move.uci))) plies.add(Number(move.ply));
    }
  }
  return plies;
}

// What the repertoires of `side` play in a position, as { uci, san }: the main line's
// move where they hold several, or `played`, the one the game went on with, when it is
// among them. Null off the book, or when it is not that side's move.
export function preparedMove(fen, reps, side, played = null) {
  if (!fen || !reps.length || fen.split(" ")[1] !== side?.[0]) return null;
  const key = prepKey(fen);
  const moves = reps.flatMap((rep) => rep.color === side ? (positions(rep).get(key) || []).flatMap((entry) => entry.moves) : []);
  const own = (played && moves.find(({ child }) => child.uci === played)) || moves.find(({ child }) => child.is_mainline) || moves[0];
  return own ? { uci: own.child.uci, san: own.san } : null;
}

// What the engine calls a move that is no more than playable. Best, great and brilliant say more.
const BOOK_OVER = new Set(["excellent", "good", "inaccuracy", "mistake", "blunder", "missed_win"]);

/**
 * Show the reader's prepared moves as book: a gambit from their own repertoire is a
 * choice, not a mistake. Only what the page shows changes: the evaluation stays, the
 * engine's grade is kept beside it (`engine_grade`) and comes back when the move leaves
 * the book. Returns whether any grade changed.
 */
export function gradePrepared(analysis, reps, side) {
  const moves = analysis?.moves || [];
  const prepared = preparedPlies(moves, reps, side);
  const points = new Map((analysis?.eval_graph || []).map((point) => [Number(point.ply), point]));
  let changed = false;
  for (const move of moves) {
    const engineGrade = move.engine_grade ?? move.classification;
    const grade = prepared.has(Number(move.ply)) && BOOK_OVER.has(engineGrade) ? "book" : engineGrade;
    if (grade === move.classification) continue;
    changed = true;
    move.engine_grade = engineGrade;
    move.classification = grade;
    const point = points.get(Number(move.ply));
    if (point) point.classification = grade;
  }
  return changed;
}

// White's first move and Black's reply to it choose the opening
// (services/repertoire_matching.py).
const FIRST_CHOICE_PLIES = 2;

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// The final prepared position determines the departure. Earlier detours
// disappear on reentry. A custom root must have been reached by this ply. The
// player's own first move leaves nothing: it chose another opening.
export function matchPreparation(moves, reps, side) {
  if (!moves.length || !reps.length) return null;
  const keys = moves.map((move) => prepKey(move.fen_before));
  keys.push(prepKey(moves.at(-1).fen_after));
  const books = [];
  for (const rep of reps) {
    if (side && rep.color !== side) continue;
    const root = prepKey(rep.rootFen);
    const start = root ? keys.indexOf(root) : -1;
    if (start < 0) continue;
    const index = positions(rep);
    if (index.get(root)?.[0]?.moves.length) books.push({ start, index });
  }
  for (let i = moves.length; i >= 0; i--) {
    if (!keys[i]) continue;
    const peers = books.flatMap(({ start, index }) => i >= start ? index.get(keys[i]) || [] : []);
    if (!peers.length) continue;
    if (i === moves.length) return null;
    const candidates = peers.flatMap((peer) => peer.moves);
    if (candidates.some(({ child }) => child.uci === moves[i].uci)) return null;
    // Same ordering as Games. Never let the most recently edited book win a tie.
    candidates.sort((a, b) => Number(!!b.child.is_mainline) - Number(!!a.child.is_mainline)
      || compare(a.rep.id, b.rep.id) || (a.rep === b.rep ? compare(a.child.id, b.child.id) : 0));
    const best = candidates[0] || peers.sort((a, b) => compare(a.rep.id, b.rep.id) || compare(a.nodeId, b.nodeId))[0];
    if (candidates.length && moves[i].side === best.rep.color && Number(moves[i].ply) <= FIRST_CHOICE_PLIES) return null;
    return { index: i, best, candidates };
  }
  return null;
}
