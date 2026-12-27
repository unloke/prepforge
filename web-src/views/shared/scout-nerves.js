import { WORTH, centerOf, gainOn, nameOf } from "./position-marks.js";

// How the carrot loses its nerve. It plays sound moves until a horse comes at
// it; then it stops seeing where horses can jump next, and its move leaves them
// something to take or two men to attack at once. The more often it is scared,
// the more it leaves. Everything here is read from the position and the moves.

const HOPS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const hopsFrom = (square) => {
  const { x, y } = centerOf(square);
  return HOPS.map(([dx, dy]) => [x + dx - 0.5, y + dy - 0.5]).filter(([a, b]) => a >= 0 && a < 8 && b >= 0 && b < 8).map(([a, b]) => nameOf(a, b));
};
const menOf = (chess, color, type) => chess.board().flat().filter((man) => man?.color === color && (!type || man.type === type));
export const horsesOf = (chess) => menOf(chess, "w", "n").map(({ square }) => square);

// What a white horse standing on `square` attacks, dearest first. `worth` is
// what taking it would win: a guarded man costs the horse.
export function preyFrom(chess, square) {
  return hopsFrom(square).map((at) => ({ at, man: chess.get(at) })).filter(({ man }) => man?.color === "b").map(({ at, man }) => ({
    at, type: man.type, worth: man.type === "k" ? WORTH.k : WORTH[man.type] - (chess.attackers(at, "b").length ? WORTH.n : 0),
  })).filter(({ worth }) => worth > 0).sort((a, b) => b.worth - a.worth);
}

// What the horse on `from` gains by jumping to `to`, in pawns: the man it takes,
// less the horse if it is lost there, and the second man of a fork.
export function jumpWorth(chess, from, to) {
  const taken = chess.get(to)?.type, guards = chess.attackers(to, "b").map((at) => WORTH[chess.get(at).type]).sort((a, b) => a - b);
  const friends = chess.attackers(to, "w").filter((at) => at !== from).length;
  const least = guards[0] === WORTH.k && friends ? undefined : guards[0];
  const risk = least === undefined ? 0 : friends ? Math.max(0, WORTH.n - least) : WORTH.n;
  const prey = preyFrom(chess, to).filter(({ at }) => at !== from), traded = least !== undefined && least <= WORTH.n;
  const fork = !risk && !traded && prey.length > 1 && prey[0].worth > 1 ? prey[1].worth : 0;
  return { worth: (taken ? WORTH[taken] : 0) - risk + fork, taken, prey, fork };
}

// Every jump worth making, best first. It must be White's move.
export function jumpsOf(chess, square) {
  return (square ? [square] : horsesOf(chess)).flatMap((from) => chess.moves({ square: from, verbose: true })
    .map(({ to }) => ({ from, to, ...jumpWorth(chess, from, to) }))).filter(({ worth }) => worth >= 1).sort((a, b) => b.worth - a.worth);
}

// A horse that comes forward, takes something or attacks something scares it;
// one that trots home does not.
export function scares(chess, move) {
  return move.piece === "n" && move.color === "w" && (!!move.captured || move.to[1] > move.from[1] || preyFrom(chess, move.to).length > 0);
}

// Material White is ahead, and what Black can take back at once.
export function leadOf(chess) {
  const sum = (color) => menOf(chess, color).reduce((total, { type }) => total + (type === "k" ? 0 : WORTH[type]), 0);
  const back = chess.turn() === "b" ? Math.max(0, ...menOf(chess, "w").filter(({ type }) => type !== "k").map(({ square }) => gainOn(chess, square, "b"))) : 0;
  return sum("w") - sum("b") - back;
}

const LEFT = [[0, 1], [1, 3], [3, 5], [4, 9]]; // what each scare leaves the horses, in pawns; it falls into a
// fork sooner than it hangs its queen

// How natural a move looks when nobody mentions the horses.
function looks(move) {
  const middle = (square) => { const { x, y } = centerOf(square); return 3.5 - Math.max(Math.abs(x - 4), Math.abs(y - 4)); };
  let score = (middle(move.to) - middle(move.from)) * (/[kq]/.test(move.piece) ? 0.1 : 0.5);
  if (/[nb]/.test(move.piece) && move.from[1] === "8") score += 1.2;
  if (move.piece === "p" && /[de]/.test(move.from[0])) score += 0.8;
  if (/[fgh]/.test(move.from[0]) && move.piece === "p") score -= 1;
  if (move.isKingsideCastle() || move.isQueensideCastle()) score += 2;
  else if (/[kr]/.test(move.piece)) score -= 1.5;
  if (move.captured) score += 0.5;
  return score;
}

// The carrot's reply to its nth scare. `shied` is a horse it could have taken and
// did not dare to; `doubt` the sound move it lets go of.
export function rattledReply(chess, scare, { passed = false } = {}) {
  const horses = horsesOf(chess), moves = chess.moves({ verbose: true });
  const onHorse = moves.filter((move) => move.captured === "n");
  const free = onHorse.filter((move) => gainOn(chess, move.to, "b") >= 2).sort((a, b) => WORTH[a.piece] - WORTH[b.piece])[0];
  const others = moves.filter((move) => move.captured !== "n");
  if (free && (!others.length || (passed && horses.length > 1))) return { uci: free.lan, brave: true };
  const [low, high] = LEFT[Math.min(LEFT.length, scare) - 1];
  const rated = (others.length ? others : moves).map((move) => {
    chess.move(move);
    const over = chess.isGameOver(), jump = over ? null : jumpsOf(chess)[0], best = jump?.worth || 0;
    const rest = over ? 0 : Math.max(0, ...menOf(chess, "b").filter(({ square, type }) => type !== "k" && chess.attackers(square, "w").some((at) => chess.get(at).type !== "n")).map(({ square }) => gainOn(chess, square, "w")));
    chess.undo();
    const leaves = Math.min(WORTH.q, best), fit = leaves < low ? (leaves - low) * 1.5 : leaves > high ? (high - leaves) * 2.5 : 3 + leaves * 0.2;
    return { uci: move.lan, leaves, sound: looks(move) - (leaves + rest) * 2, score: looks(move) + fit - rest * 1.6 + (jump?.fork > 1 ? 2.5 : 0) - (jump?.taken === "q" ? 2.5 : 0) };
  }).sort((a, b) => b.score - a.score);
  const [pick] = rated, doubt = [...rated].sort((a, b) => b.sound - a.sound).find(({ uci }) => uci.slice(0, 2) !== pick.uci.slice(0, 2));
  return { uci: pick.uci, leaves: pick.leaves, shied: free?.lan || null, doubt: doubt?.uci || null };
}

// Never the last horse: that one it will not touch.
export function sparesLast(chess, replies) {
  if (horsesOf(chess).length !== 1) return replies;
  const at = horsesOf(chess)[0], left = replies.filter(({ uci }) => uci.slice(2, 4) !== at);
  return left.length ? left : replies;
}

// What the game so far has done to it: bites (men a horse has taken; a queen is
// two), scares, and which horse each scare was about, by the square it began on.
export function storyOf(history) {
  const home = new Map([["b1", "b1"], ["g1", "g1"]]);
  let bites = 0;
  for (const { color, piece, from, to, captured, promotion } of history) {
    if (color === "b") { home.delete(to); continue; }
    if (piece === "n") {
      home.set(to, home.get(from) || from);
      home.delete(from);
      if (captured) bites += captured === "q" ? 2 : 1;
    } else if (promotion === "n") home.set(to, to);
  }
  return { bites, homeOf: (square) => home.get(square) };
}
