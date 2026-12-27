import { Chess } from "chess.js";
import { openingBook, positionOf } from "../../opening-start.js";

// What a teammate would mark on a position, and what the other side would
// answer. Every mark is counted from the pieces: exchanges on a square, lines
// that run on behind a piece, squares both sides fight for. Only the moves to
// play can come from an engine that has weighed the position.

export const WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };
const RAYS = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] };
RAYS.q = [...RAYS.b, ...RAYS.r];
const KEY_SQUARES = ["d4", "e4", "d5", "e5", "c4", "c5", "f4", "f5"];
const other = (color) => (color === "w" ? "b" : "w");
export const nameOf = (x, y) => "abcdefgh"[x] + (8 - y);
// Board units: a square is 1 wide, a8 is the corner (White's side of the board).
export const centerOf = (square) => ({ x: "abcdefgh".indexOf(square[0]) + 0.5, y: 8.5 - Number(square[1]) });
const centrality = (square) => { const { x, y } = centerOf(square); return 3.5 - Math.max(Math.abs(x - 4), Math.abs(y - 4)); };

// Material `by` wins by starting the exchange on a square.
export function gainOn(chess, square, by) {
  const men = (color) => chess.attackers(square, color).map((from) => WORTH[chess.get(from).type]).sort((a, b) => a - b);
  const take = (worth, [man, ...rest], theirs) => (!man || (man === WORTH.k && theirs.length) ? 0 : Math.max(0, worth - take(man, theirs, rest)));
  return take(WORTH[chess.get(square).type], men(by), men(other(by)));
}

const best = (chess, victims, by) => Math.max(0, ...victims.map(({ square }) => (chess.get(square).type === "k" ? 0 : gainOn(chess, square, by))));

// How often each reply is met in the named openings.
function bookCounts(fen) {
  const position = positionOf(fen), counts = new Map();
  for (const { at, ucis } of openingBook().entries) {
    const uci = ucis[at.indexOf(position)];
    if (uci) counts.set(uci, (counts.get(uci) || 0) + 1);
  }
  return counts;
}

function rankMoves(chess) {
  const me = chess.turn(), book = bookCounts(chess.fen());
  const men = (color) => chess.board().flat().filter((man) => man?.color === color);
  return chess.moves({ verbose: true }).map((move) => {
    const won = move.isEnPassant() ? 1 : move.captured ? gainOn(chess, move.to, me) : 0;
    chess.move(move);
    const lost = best(chess, men(me), other(me));
    let score = won * 2 - lost * 2 + best(chess, men(other(me)), me) * 0.5
      + (centrality(move.to) - centrality(move.from)) * (move.piece === "k" || move.piece === "q" ? -0.2 : 0.4);
    if (chess.isCheckmate()) score += 100;
    else if (chess.isCheck()) score += 0.4;
    chess.undo();
    if (/[nb]/.test(move.piece) && /[18]/.test(move.from[1])) score += 1.2;
    if (move.isKingsideCastle() || move.isQueensideCastle()) score += 3;
    else if (/[kr]/.test(move.piece)) score -= 1;
    if (move.promotion) score += move.promotion === "q" ? 8 : -5;
    if (book.has(move.lan)) score += 3 + Math.min(3, book.get(move.lan) / 3);
    return { uci: move.lan, from: move.from, to: move.to, score };
  }).sort((a, b) => b.score - a.score);
}

// The pieces a line piece meets: the first in its way and the one behind it.
export function linesOf(chess, { square, type }) {
  const { x, y } = centerOf(square);
  return (RAYS[type] || []).map(([dx, dy]) => {
    const met = [];
    for (let cx = x + dx - 0.5, cy = y + dy - 0.5; cx >= 0 && cx < 8 && cy >= 0 && cy < 8 && met.length < 2; cx += dx, cy += dy) {
      const man = chess.get(nameOf(cx, cy));
      if (man) met.push({ ...man, square: nameOf(cx, cy) });
    }
    return met;
  });
}

// Up to three arrows and two circles. Green is a move to play, red a danger,
// blue a line of pressure, yellow a square to watch.
export function marksFor(fen, weighed = null) {
  const chess = new Chess(fen), me = chess.turn(), foe = other(me);
  const men = chess.board().flat().filter(Boolean), found = [];
  const arrow = (score, ink, from, to) => found.push({ kind: "arrow", score, ink, from, to });
  const circle = (score, ink, to) => found.push({ kind: "circle", score, ink, to });
  const cheapest = (square, color) => chess.attackers(square, color).sort((a, b) => WORTH[chess.get(a).type] - WORTH[chess.get(b).type])[0];

  const guards = (square, color) => chess.attackers(square, color).map((from) => chess.get(from).type).join("");

  for (const man of men) {
    const hunter = other(man.color), mine = man.color === me;
    if (man.type === "k") {
      if (chess.isAttacked(man.square, hunter)) arrow(12, "r", cheapest(man.square, hunter), man.square);
    } else {
      const won = gainOn(chess, man.square, hunter);
      if (won && mine) arrow(6 + won, "r", cheapest(man.square, hunter), man.square);
      else if (won) circle(6 + won, "g", man.square);
      else if (!mine && man.type === "p" && guards(man.square, foe) === "k") circle(2.6, "b", man.square);
      else if (!mine && /[nbq]/.test(man.type) && !chess.attackers(man.square, foe).length) circle(3.2, "y", man.square);
    }
    for (const [front, behind] of linesOf(chess, man)) {
      if (front?.color !== hunter) continue;
      const pinned = behind?.color === hunter && WORTH[behind.type] > WORTH[front.type] && WORTH[behind.type] > WORTH[man.type];
      const king = men.find((it) => it.type === "k" && it.color === hunter);
      const a = centerOf(king.square), b = centerOf(front.square);
      if (pinned && front.type !== "p") arrow(behind.type === "k" ? 7 : 5.5, mine ? "b" : "r", man.square, behind.square);
      else if (mine && front.type === "p" && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) === 1) arrow(5.2, "b", man.square, front.square);
    }
  }
  const [first, ...rest] = weighed || rankMoves(chess);
  if (first) arrow(9, "g", first.from, first.to);
  const second = rest.find((move) => move.from !== first.from && move.to !== first.to && move.score > first.score - (weighed ? 0.6 : 4));
  if (second) arrow(5, "g", second.from, second.to);
  for (const square of KEY_SQUARES) {
    const ours = chess.attackers(square, me).length, theirs = chess.attackers(square, foe).length;
    if (ours || theirs) circle((ours && theirs ? 1.5 : 0.5) + (ours + theirs) * 0.4 + centrality(square) * 0.3, "y", square);
  }

  const marks = [], left = { arrow: 3, circle: 2 };
  for (const mark of found.sort((a, b) => b.score - a.score)) {
    if (!left[mark.kind] || marks.some((it) => it.kind === mark.kind && (it.to === mark.to || (it.from && (it.from === mark.from || it.from === mark.to && it.to === mark.from))))) continue;
    left[mark.kind] -= 1;
    marks.push(mark);
  }
  return marks;
}

export const inBook = (fen) => bookCounts(fen).size > 0;

// What the other side may play here, likeliest first, as shares of one: the
// named openings' moves, or the best-looking ones once those run out.
export function repliesTo(fen, most = 6) {
  const book = [...bookCounts(fen)].map(([uci, count]) => ({ uci, share: Math.sqrt(count) }));
  const ranked = book.length ? book : rankMoves(new Chess(fen)).slice(0, 4).map(({ uci, score }, _, [top]) => ({ uci, share: Math.exp((score - top.score) / 2) }));
  const replies = ranked.sort((a, b) => b.share - a.share).slice(0, most), sum = replies.reduce((total, { share }) => total + share, 0);
  return replies.map(({ uci, share }) => ({ uci, share: share / sum }));
}

export function pickReply(replies, random = Math.random()) {
  return replies.find(({ share }) => (random -= share) < 0) || replies.at(-1);
}
