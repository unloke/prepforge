import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, nameOf } from "./position-marks.js";

// The opponent of Scout's first screen and its one habit: its queen comes out
// at once, to f6 when it can, and will not go home. Left alone it plays sound
// moves and takes what it is given. Chased, it runs, each time to a worse square,
// until there is none left. Everything is read from the position and the moves;
// its old games (OLD_GAMES) were played by this same code.

const RAYS = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] };
RAYS.q = [...RAYS.b, ...RAYS.r];
const HOME = "d8";
const FAVORITES = ["f6", "h4", "g5"];
const xy = (square) => { const { x, y } = centerOf(square); return [x - 0.5, y - 0.5]; };
const onBoard = (x, y) => x >= 0 && x < 8 && y >= 0 && y < 8;
export const queenOf = (chess) => chess.findPiece({ type: "q", color: "b" })[0] || null;

// Would a white man of this type on `at` attack `target`, once it has left `from`?
function attacks(chess, type, at, target, from) {
  const [ax, ay] = xy(at), [tx, ty] = xy(target), dx = tx - ax, dy = ty - ay;
  if (type === "p") return dy === -1 && Math.abs(dx) === 1;
  if (type === "n") return Math.abs(dx * dy) === 2;
  if (type === "k") return Math.max(Math.abs(dx), Math.abs(dy)) === 1;
  const straight = !dx || !dy, slant = Math.abs(dx) === Math.abs(dy);
  if (!(type !== "b" && straight) && !(type !== "r" && slant)) return false;
  const steps = Math.max(Math.abs(dx), Math.abs(dy)), sx = Math.sign(dx), sy = Math.sign(dy);
  for (let i = 1; i < steps; i++) {
    const via = nameOf(ax + sx * i, ay + sy * i);
    if (via !== from && chess.get(via)) return false;
  }
  return true;
}

// White's moves that attack the queen and lose nothing by it. White is to move.
export function chasesOf(chess, queen = queenOf(chess)) {
  if (!queen) return [];
  return chess.moves({ verbose: true }).filter((move) => {
    if (move.to === queen || !attacks(chess, move.promotion || move.piece, move.to, queen, move.from)) return false;
    const guards = chess.attackers(move.to, "b").map((at) => WORTH[chess.get(at).type]), worth = WORTH[move.piece];
    const friends = chess.attackers(move.to, "w").filter((at) => at !== move.from).length;
    if (!guards.length || (friends && guards.every((guard) => guard === WORTH.k))) return true;
    return friends > 0 && worth + 0.5 <= Math.min(...guards) + (move.captured ? WORTH[move.captured] : 0) + 0.5;
  });
}

const attackedAt = (chess, square) => chess.attackers(square, "w").some((at) => chess.get(at).type !== "k" || chess.attackers(square, "b").filter((it) => it !== queenOf(chess)).length === 0);

// Squares the queen can still run to, by the look of the board.
function waysOut(chess, queen) {
  const [qx, qy] = xy(queen), hunters = chess.attackers(queen, "w").filter((at) => /[brq]/.test(chess.get(at).type)).map(xy);
  return RAYS.q.flatMap(([dx, dy]) => {
    const squares = [];
    // Straight away from a hunter on the line is no way out.
    if (hunters.some(([hx, hy]) => Math.sign(qx - hx) === dx && Math.sign(qy - hy) === dy)) return squares;
    for (let x = qx + dx, y = qy + dy; onBoard(x, y); x += dx, y += dy) {
      const square = nameOf(x, y), man = chess.get(square);
      if (man?.color === "b") break;
      if (!attackedAt(chess, square)) squares.push(square);
      if (man) break;
    }
    return squares;
  });
}

// The queen's moves that do not lose it, with what each takes and how it leaves
// the queen: `hits` ways to chase it on, `outs` squares left after the worst one.
function runsOf(chess) {
  const queen = queenOf(chess);
  if (!queen) return [];
  return chess.moves({ square: queen, verbose: true }).flatMap((move) => {
    chess.move(move);
    let run = null;
    if (!attackedAt(chess, move.to) && !chess.isGameOver()) {
      const hits = chasesOf(chess, move.to);
      let outs = 9;
      for (const hit of hits.slice(0, 8)) {
        chess.move(hit);
        outs = Math.min(outs, waysOut(chess, move.to).length);
        chess.undo();
      }
      run = { uci: move.lan, to: move.to, takes: move.captured ? WORTH[move.captured] : 0, hits: hits.length, outs };
    }
    chess.undo();
    return run ? [run] : [];
  });
}

const PATIENCE = 5;
// Each chase wears it down, and so does a long game.
const wornOut = (chess, times) => times >= 2 && times + chess.moveNumber() / 5 >= 5;

// Queen's moves to squares a white man already attacks, the least obvious first.
function blunders(chess, queen) {
  const value = (at) => WORTH[chess.get(at).type], spread = ([ax, ay], [bx, by]) => Math.hypot(ax - bx, ay - by);
  return chess.moves({ square: queen, verbose: true }).flatMap((move) => {
    chess.move(move);
    const hunters = attackedAt(chess, move.to) ? chess.attackers(move.to, "w").filter((at) => chess.get(at).type !== "k") : [];
    const far = hunters.length ? Math.min(...hunters.map((at) => spread(xy(at), xy(move.to)))) : 0, check = chess.isCheck();
    const worst = hunters.length ? Math.max(...hunters.map(value)) : 0;
    chess.undo();
    return hunters.length ? [{ uci: move.lan, score: far + (check ? 1.5 : 0) + (move.captured ? WORTH[move.captured] * 0.8 : 0) - (hunters.length - 1) * 0.5 - (worst === 9 ? 1 : 0) - (move.to[1] > "6" ? 2 : 0) }] : [];
  }).sort((a, b) => b.score - a.score).map(({ uci }) => uci);
}

export const chased = (chess) => { const queen = queenOf(chess); return !!queen && queen !== HOME && attackedAt(chess, queen); };

const safePawn = (chess, uci) => {
  const move = chess.moves({ verbose: true }).find(({ lan }) => lan === uci);
  if (!move) return false;
  chess.move(move);
  const lost = gainOn(chess, move.to, "w");
  chess.undo();
  return lost <= 0;
};

// What the habit says to play, or null when the position asks for a sound move.
// `times` is how often the queen has been chased already.
export function habitReply(chess, times) {
  const queen = queenOf(chess);
  if (!queen) return null;
  const runs = runsOf(chess);
  if (chased(chess)) {
    if (chess.isCheck() && !runs.length) return null;
    if (!runs.length) {
      // Nowhere to go: it sells itself for the most it can get.
      const sales = chess.moves({ square: queen, verbose: true }).filter(({ captured }) => captured).sort((a, b) => WORTH[b.captured] - WORTH[a.captured]);
      return sales[0] ? { uci: sales[0].lan, caught: true } : { uci: null, caught: true };
    }
    const rate = ({ to, takes, hits, outs }) => takes * 0.7 + (to === HOME ? -4 : to[1] > "6" ? -1.5 : 0) + (hits ? 1.5 : -1) - outs * 0.22 + (hits && !outs ? [-1, 1, 4, 6][Math.min(3, times)] : 0);
    const ranked = [...runs].sort((a, b) => rate(b) - rate(a)), [run] = ranked;
    const doubt = ranked.slice(1).sort((a, b) => b.outs - a.outs)[0];
    // Chased this often it no longer looks where it lands: it runs into a man
    // that was standing there all along, as far from the chaser as it can.
    if (wornOut(chess, times) && (run.outs || !run.hits || times > PATIENCE)) {
      const [slip] = blunders(chess, queen);
      if (slip) return { uci: slip, chased: true, doubt: run.uci };
      // Or it freezes where it is.
      if (times > PATIENCE) return { uci: null, caught: true };
    }
    return { uci: run.uci, chased: true, doubt: doubt?.uci || null };
  }
  if (chess.isCheck()) return null;
  if (queen === HOME) {
    for (const to of FAVORITES) {
      const run = runs.find((it) => it.to === to);
      if (run) return { uci: run.uci, out: true };
    }
    // The way out first: the king's pawn steps aside.
    if (chess.get("e7")?.type === "p" && chess.get("e7").color === "b") for (const uci of ["e7e5", "e7e6"]) if (safePawn(chess, uci)) return { uci };
    return null;
  }
  const meal = runs.filter(({ takes }) => takes > 0).sort((a, b) => b.takes + (b.hits ? 0.5 : 0) - a.takes - (a.hits ? 0.5 : 0))[0];
  if (meal) return { uci: meal.uci, meal: true };
  // Out of everyone's reach it gets bored, and goes where there is something on.
  const [, , castles] = chess.fen().split(" ");
  if (chasesOf(new Chess(chess.fen().replace(/ b .*/, ` w ${castles} - 0 1`)), queen).length) return null;
  const jaunt = runs.filter(({ hits }) => hits).sort((a, b) => a.outs - b.outs)[0];
  return jaunt ? { uci: jaunt.uci, out: true } : null;
}

// Among sound moves: never a mate, never the queen's way home, and rather one
// after which the queen can still be chased.
export function soundOnes(chess, replies) {
  const moves = chess.moves({ verbose: true }), queen = queenOf(chess);
  const seen = replies.map((reply) => {
    const move = moves.find(({ lan }) => lan === reply.uci);
    if (!move || move.san.endsWith("#")) return { reply, rank: 0 };
    if (move.piece === "q" && queen !== HOME) return { reply, rank: 1 };
    chess.move(move);
    const open = !queenOf(chess) || queenOf(chess) === HOME || chasesOf(chess).length > 0;
    chess.undo();
    return { reply, rank: open ? 3 : 2 };
  });
  const top = Math.max(0, ...seen.map(({ rank }) => rank));
  if (top) return seen.filter(({ rank }) => rank === top).map(({ reply }) => reply);
  const other = moves.find(({ san }) => !san.endsWith("#"));
  return other ? [{ uci: other.lan, share: 1 }] : replies;
}

const leadOf = (chess) => chess.board().flat().reduce((sum, man) => sum + (!man || man.type === "k" ? 0 : man.color === "w" ? WORTH[man.type] : -WORTH[man.type]), 0);
// It gives up with its queen, unless the queens were traded before any chase; or
// far behind.
export const beaten = (chess, times) => {
  if (!queenOf(chess) && (times || chess.findPiece({ type: "q", color: "w" }).length)) return true;
  const back = chess.turn() === "b" ? Math.max(0, ...chess.board().flat().filter((man) => man?.color === "w" && man.type !== "k").map(({ square }) => gainOn(chess, square, "b"))) : 0;
  return leadOf(chess) - back >= (queenOf(chess) ? 6 : 1);
};

// Games it lost, played by the code above against a chance opponent.
export const OLD_GAMES = [
  "e4 e5 Nc3 Qf6 Nd5 Qg5 Nf3 Qg4 d3 Bc5 Ne3 Qf4 Nd5 Qh6 Bxh6",
  "d4 e6 e4 Qf6 e5 Qf5 Bd3 Qxd3 cxd3",
  "c4 e5 Nc3 Qf6 Nd5 Qg5 Nf3 Qg4 Ne3 Qh5 g4 Qxg4 Nxg4",
  "e4 e5 Nf3 Qf6 Nc3 Bc5 Nd5 Qe6 Nxc7+ Kf8 Nxe6+",
  "d4 e6 Bf4 Qf6 Be5 Qh6 Qd2 Qh4 Bg3 Qg4 f3 Qxg3+ hxg3",
];
