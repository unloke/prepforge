// Where White's army is headed. From any position it finds the setup that a few
// sensible moves lead to: the center claimed, the minor men on squares where they
// see something, the king castled. It knows no openings. It walks White's own quiet
// moves one after the other, keeps the walks that stand best, and says where each
// man has come to. The other side's men stay where they are, and what they attack
// is avoided.
//
// Squares are 0 (a1) to 63 (h8). A board is an array of letters, as in a FEN.

const WALK = 6, WIDE = 14; // how many moves ahead, and how many walks it keeps
const STEP = 11, STAY = 9; // a move's cost, and what a man is worth where it was already headed
const WORTH = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 99 };
const JUMPS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]], ASLANT = [[1, 1], [1, -1], [-1, -1], [-1, 1]], ALONG = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const at = (file, rank) => (file >= 0 && file < 8 && rank >= 0 && rank < 8 ? rank * 8 + file : -1);
const step = (square, [df, dr]) => at((square & 7) + df, (square >> 3) + dr);
const nameOf = (square) => "abcdefgh"[square & 7] + ((square >> 3) + 1);
const KNIGHT = { f3: 52, c3: 46, e2: 24, d2: 27, b3: 14, g3: 16, d4: 40, e4: 40, d5: 50, e5: 50, c4: 30, f4: 28, c5: 30, f5: 40, e3: 24, d3: 20, b1: 0, g1: 0 };

function* lines(board, square, ways) {
  for (const way of ways) for (let to = step(square, way); to >= 0; to = step(to, way)) {
    yield to;
    if (board[to]) break;
  }
}
// The men of a color that attack a square, cheapest first, as what they are worth.
function hitters(board, square, white) {
  const found = [], is = (to, letters) => to >= 0 && board[to] && (board[to] < "a") === white && letters.includes(board[to].toLowerCase());
  for (const df of [-1, 1]) if (is(step(square, [df, white ? -1 : 1]), "p")) found.push(1);
  for (const jump of JUMPS) if (is(step(square, jump), "n")) found.push(3);
  for (const [ways, letters] of [[ASLANT, "bq"], [ALONG, "rq"]]) for (const to of lines(board, square, ways)) if (is(to, letters)) found.push(WORTH[board[to].toLowerCase()]);
  for (const way of [...ASLANT, ...ALONG]) if (is(step(square, way), "k")) found.push(99);
  return found.sort((a, b) => a - b);
}
// What stands to be lost on a square that White holds. `feared`: the squares that
// the other side could reach if White's men were not there.
function risk(board, square, feared) {
  if (!feared[square]) return 0;
  const foes = hitters(board, square, false);
  if (!foes.length) return 0;
  const own = WORTH[board[square].toLowerCase()], friends = hitters(board, square, true).length;
  if (own === 1 && foes[0] > 1) return friends ? 0 : 1;
  return foes[0] < own ? own - foes[0] : friends >= foes.length ? 0 : own;
}
function fearedOn(board) {
  const bare = board.map((man) => (man && man < "a" ? "" : man));
  return bare.map((_, square) => hitters(bare, square, false).length > 0);
}

// How well White's men stand together. The pawns decide what goes with what.
function worthOf(board, { castled, feared }) {
  const own = (square, man) => board[square] === man, pawn = (name) => own("abcdefgh".indexOf(name[0]) + (name[1] - 1) * 8, "P"), foe = (name) => board["abcdefgh".indexOf(name[0]) + (name[1] - 1) * 8] === "p";
  const e4 = pawn("e4"), d4 = pawn("d4"), c4 = pawn("c4"), f4 = pawn("f4"), flank = pawn("g3") || pawn("g4"), wing = pawn("b3") || pawn("b4");
  let sum = 0;
  // A center pawn first; a second beside it where nothing stands in its way.
  if (e4 && d4) sum += foe("d5") || foe("e5") || foe("c5") ? 78 : 98;
  else if (e4) sum += 62 + (pawn("d3") ? 24 : 0) + (pawn("c3") ? 10 : 0);
  else if (d4) sum += 62 + (pawn("e3") ? 22 : 0) + (pawn("c3") ? 4 : 0);
  else sum += pawn("d3") ? 26 : pawn("e3") ? 18 : 0;
  if (e4 && d4 && c4) sum += 4;
  else if (c4) sum += d4 ? 22 : e4 ? -4 : 20;
  if (f4) sum += e4 && !d4 ? 12 : 4;
  for (const name of ["e5", "d5"]) if (pawn(name)) sum += 58;
  // What a man already out asks of the pawns.
  const stands = (man, ...names) => names.some((name) => board["abcdefgh".indexOf(name[0]) + (name[1] - 1) * 8] === man);
  if (f4 && stands("N", "e2", "h3")) sum += 34;
  if (f4 && e4 && stands("N", "c3") && !stands("N", "f3")) sum += 10;
  if (stands("N", "d2", "a3") && (c4 || pawn("c3"))) sum += 18;
  if (stands("B", "b5") && pawn("c3")) sum += 24;
  if (stands("B", "d3", "e2") && c4) sum += 10;
  sum += (flank ? -14 : 0) + (wing ? -14 : 0) + (pawn("f3") ? -34 : 0) + (pawn("h3") || pawn("h4") ? -13 : 0) + (pawn("a3") || pawn("a4") ? -13 : 0);
  for (let square = 0; square < 64; square++) {
    const man = board[square];
    if (!man || man > "Z") continue;
    const file = square & 7, rank = square >> 3, name = nameOf(square);
    if (man === "N") {
      sum += KNIGHT[name] ?? 4;
      // Not in its own c pawn's way where that belongs beside the d pawn.
      if (name === "c3" && pawn("c2") && d4 && !e4) sum -= 26;
      if (name === "f3" && pawn("f2") && e4 && c4) sum -= 26;
    } else if (man === "B") {
      let sees = 0;
      for (const to of lines(board, square, ASLANT)) sees += !board[to] || board[to] > "Z" ? ((to >> 3) > 3 ? 7 : 3) : board[to] === "P" ? 0 : 3;
      sum += Math.min(52, sees) * (rank ? 1 : 0.35) + (rank ? 14 : 0);
      if ((file === 3 && pawn("d2")) || (file === 4 && pawn("e2"))) sum -= 60;
      if (/[ah]/.test(name) || rank > 4) sum -= 20;
      if (name === "g2" && flank) sum += c4 || (!e4 && !d4) ? 46 : 34;
      if (name === "b2" && wing) sum += 40;
    } else if (man === "R" && castled) {
      const col = [0, 1, 2, 3, 4, 5, 6, 7].map((up) => board[up * 8 + file]);
      sum += col.includes("P") ? 0 : col.includes("p") ? 14 : 22;
    }
    if (man !== "K") sum -= 34 * risk(board, square, feared);
  }
  // A king behind pawns that have not run away.
  return sum + (castled ? 74 - (own(6, "K") && !own(14, "P") && !own(14, "B") ? 26 : 0) : 0);
}

// White's quiet moves that can belong to a setup: no queen's outings, no king's walks.
const home = (man, square) => (man === "P" ? square >> 3 === 1 : square >> 3 === 0);
function movesOf(board, { may, moved, feared }) {
  const moves = [];
  for (let square = 0; square < 64; square++) {
    const man = board[square];
    if (!man || man > "Z") continue;
    const go = (to) => { if (to >= 0 && !board[to]) moves.push([square, to]); };
    if (man === "P") {
      const one = square + 8;
      if (one < 56 && !board[one]) { go(one); if (square >> 3 === 1) go(one + 8); }
    } else if (man === "N") for (const jump of JUMPS) go(step(square, jump));
    else if (man === "B") for (const to of lines(board, square, ASLANT)) go(to);
    else if (man === "R" && !may.length && square >> 3 === 0) for (const to of lines(board, square, [[1, 0], [-1, 0]])) go(to);
  }
  for (const side of may) {
    const way = side === "K" ? [5, 6] : [3, 2, 1];
    if (board[4] === "K" && way.every((to) => !board[to]) && ![4, ...way.slice(0, 2)].some((to) => hitters(board, to, false).length)) moves.push([4, side === "K" ? 6 : 2, side === "K" ? [7, 5] : [0, 3]]);
  }
  // A man that stands somewhere already was put there: it stays, unless it is in danger.
  return moves.filter(([from]) => !moved.has(from) && (home(board[from], from) || risk(board, from, feared) > 0));
}

// The setup from a position: [{ from, to, piece }], the first moves first. `was` is the
// setup before, which it keeps to where that is as good. It pauses often, so that a
// frame can be drawn between.
export function* think(fen, was = []) {
  const [rows, , rights] = fen.split(" "), start = Array(64).fill("");
  rows.split("/").forEach((row, r) => { let file = 0; for (const it of row) { if (it > "8") start[(7 - r) * 8 + file++] = it; else file += Number(it); } });
  const heading = new Set(was.map(({ piece, to }) => piece + to)), kept = (board) => [...heading].filter((it) => board["abcdefgh".indexOf(it[1]) + (it[2] - 1) * 8] === it[0]).length * STAY;
  const castled = (board) => ["K", "Q"].every((side) => !rights.includes(side)) && [6, 2, 1, 7].some((to) => board[to] === "K");
  const origin = new Map(start.flatMap((man, square) => (man && man < "a" ? [[square, square]] : [])));
  const first = { board: start, origin, moved: new Map(), may: [...rights].filter((it) => it < "a" && it !== "-"), castled: castled(start), feared: fearedOn(start), cost: 0, order: [] };
  first.score = worthOf(start, first) + kept(start);
  let best = first, open = [first];
  for (let depth = 0; depth < WALK; depth++) {
    const next = new Map();
    for (const path of open) for (const [i, [from, to, rook]] of movesOf(path.board, path).entries()) {
      if (i % 12 === 11) yield;
      const board = path.board.slice(), now = new Map(path.origin), moved = new Map(path.moved), order = [...path.order];
      for (const [a, b] of rook ? [[from, to], rook] : [[from, to]]) {
        board[b] = board[a]; board[a] = "";
        now.set(b, now.get(a)); now.delete(a);
        moved.set(b, (moved.get(a) || 0) + 1); moved.delete(a);
        order.push(now.get(b));
      }
      const key = board.join("|") + (rook ? "c" : "");
      // The e pawn does not go where nobody holds it, nor beside the d pawn unasked.
      const bold = to === 28 && !hitters(path.board, 28, true).length ? 30 : 0, late = to === 28 && path.board[27] === "P" ? 26 : 0;
      const cost = path.cost + bold + late + STEP, it = { board, origin: now, moved, order, cost, castled: path.castled || !!rook, feared: path.feared, may: rook || path.castled ? [] : path.may.filter((side) => board[side === "K" ? 7 : 0] === "R") };
      it.score = worthOf(board, it) + kept(board) - cost;
      if (!next.has(key) || next.get(key).score < it.score) next.set(key, it);
    }
    yield;
    open = [...next.values()].sort((a, b) => b.score - a.score).slice(0, WIDE);
    if (!open.length) break;
    if (open[0].score > best.score) best = open[0];
  }
  return [...best.origin].filter(([to, from]) => to !== from).map(([to, from]) => ({ from: nameOf(from), to: nameOf(to), piece: best.board[to], when: best.order.lastIndexOf(from) })).sort((a, b) => a.when - b.when);
}
export function setupOf(fen, was) {
  const thought = think(fen, was);
  for (;;) { const { done, value } = thought.next(); if (done) return value; }
}
