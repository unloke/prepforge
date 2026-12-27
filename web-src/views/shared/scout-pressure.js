import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, linesOf, nameOf } from "./position-marks.js";

// What a move of White's does to Black, read from the board: which men it
// attacks, ties down or leaves without a square. Everything here is new with the
// move and true of the position after it. A pressure is
// { kind, weight, by, on, ties, square }: `by` is the white man it comes from,
// `on` the black men it bears on, `ties` the men that stand by them, `square` one
// that is no longer to be had. Weights run from 0 to 1.

const CENTER = /[cdef]/;
const near = (a, b) => { const p = centerOf(a), q = centerOf(b); return Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)); };
const least = (chess, squares) => [...squares].sort((a, b) => WORTH[chess.get(a).type] - WORTH[chess.get(b).type])[0];
const menOf = (chess, color) => chess.board().flat().filter((man) => man?.color === color);

export function pressuresOf(before, uci) {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), chess = new Chess(before.fen()), found = [];
  chess.move({ from, to, promotion: uci[4] });
  const add = (kind, weight, by, on, rest = {}) => found.push({ kind, weight: Math.min(1, weight), by, on, ties: [], square: null, ...rest });
  const hitters = (square) => chess.attackers(square, "w"), guards = (square) => chess.attackers(square, "b");
  // White men that attack a square only since this move.
  const fresh = (square) => { const was = before.attackers(square, "w"); return hitters(square).filter((at) => (at === to ? !was.includes(from) : !was.includes(at))); };
  const black = menOf(chess, "b"), king = black.find(({ type }) => type === "k").square, men = black.filter(({ type }) => type !== "k");
  // A man that can simply be taken frightens nobody.
  const bold = chess.get(to).type !== "k" && gainOn(chess, to, "b") > 0;

  const hits = [];
  for (const { square, type } of men) {
    const by = least(chess, fresh(square));
    if (!by || (bold && by === to)) continue;
    const gain = gainOn(chess, square, "w"), dear = WORTH[type] - WORTH[chess.get(by).type], guard = least(chess, guards(square)) || null;
    if (gain || dear > 0) hits.push({ square, by });
    add("hit", gain || dear > 0 ? 0.3 + 0.06 * Math.min(9, Math.max(gain, dear)) : type === "p" ? 0.12 : 0.24, by, [square], { ties: guard && guard !== king ? [guard] : [] });
  }
  const both = hits.filter(({ by }) => by === to);
  if (both.length + (chess.isCheck() ? 1 : 0) > 1) add("fork", 0.72, to, [...(chess.isCheck() ? [king] : []), ...both.map(({ square }) => square)].slice(0, 2));

  // Who may not leave, for the sake of the man behind.
  const pinsIn = (board) => menOf(board, "w").flatMap((man) => linesOf(board, man).filter(([front, behind]) => front?.color === "b" && behind?.color === "b" && front.type !== "p" && WORTH[behind.type] > Math.max(WORTH[front.type], WORTH[man.type])).map(([front, behind]) => ({ by: man.square, front: front.square, behind })));
  const pinned = pinsIn(before);
  for (const { by, front, behind } of pinsIn(chess)) if (!(bold && by === to) && !pinned.some((it) => it.front === front && it.behind.square === behind.square)) add("pin", behind.type === "k" ? 0.46 : 0.4, by, [front], { ties: [behind.square] });

  // The king: a check, or a square beside it that only the king holds.
  const beside = (square) => men.filter((man) => man.square !== square && near(man.square, king) === 1).map((man) => man.square).slice(0, 3);
  if (chess.isCheck()) add("king", 0.75, least(chess, hitters(king)), [king], { ties: beside(king), square: king });
  else {
    const { x, y } = centerOf(king);
    const ring = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => [x + dx, y + dy])).filter(([a, b]) => a > 0 && a < 8 && b > 0 && b < 8).map(([a, b]) => nameOf(a - 0.5, b - 0.5)).filter((at) => at !== king && !(bold && fresh(at).includes(to)));
    const weak = ring.filter((at) => fresh(at).length && guards(at).every((guard) => guard === king)).sort((a, b) => hitters(b).length - hitters(a).length || Number(!!chess.get(b)) - Number(!!chess.get(a)))[0];
    if (weak) add("king", 0.3 + 0.14 * (hitters(weak).length - 1), least(chess, fresh(weak)), [king], { ties: beside(weak), square: weak });
  }

  // One man that alone holds two that are attacked.
  const jobsIn = (board) => {
    const jobs = new Map();
    for (const { square, type } of menOf(board, "b")) {
      const hold = board.attackers(square, "b");
      if (type !== "k" && hold.length === 1 && hold[0] !== board.findPiece({ type: "k", color: "b" })[0] && board.attackers(square, "w").length) jobs.set(hold[0], [...(jobs.get(hold[0]) || []), square]);
    }
    return jobs;
  };
  const had = jobsIn(before);
  for (const [holder, held] of jobsIn(chess)) if (held.length > 1 && (had.get(holder)?.length || 0) < held.length) add("torn", 0.42, least(chess, held.flatMap(hitters)), [holder], { ties: held.slice(0, 2) });

  // Two pawns that may take each other, or a pawn that can no longer step on.
  if (chess.get(to).type === "p") for (const at of guards(to)) if (chess.get(at).type === "p" && centerOf(at).y < centerOf(to).y) add("clash", CENTER.test(to[0]) && CENTER.test(at[0]) ? 0.34 : 0.26, to, [at]);
  const ahead = to[0] + (Number(to[1]) + 1), stopped = chess.get(ahead);
  if (stopped?.type === "p" && stopped.color === "b") add("block", chess.get(to).type === "p" ? 0.2 : 0.16, to, [ahead], { square: to });

  // Squares that a man could have gone to before, and would be lost on now.
  const old = new Chess(before.fen().replace(/ w (\S+) \S+/, " b $1 -"));
  const lostOn = (board, square, man) => {
    const goes = board.moves({ square: man.square, verbose: true }).find((move) => move.to === square);
    if (!goes) return false;
    board.move(goes);
    const lost = gainOn(board, square, "w") > 0;
    board.undo();
    return lost;
  };
  for (const man of men) if (/[nbqp]/.test(man.type) && !hits.some(({ square }) => square === man.square)) {
    const goes = chess.moves({ square: man.square, verbose: true }).filter((move) => !move.captured).map((move) => move.to);
    const gone = goes.filter((at) => at !== from && fresh(at).length && lostOn(chess, at, man) && !lostOn(old, at, man)), left = gone.length ? goes.filter((at) => !lostOn(chess, at, man)).length : 0;
    const wish = gone.sort((a, b) => near(a, "d5") + near(a, "e5") - near(b, "d5") - near(b, "e5"))[0];
    if (wish && man.type === "p") { if (CENTER.test(wish[0])) add("shut", /[de]/.test(wish[0]) ? 0.12 : 0.1, least(chess, fresh(wish)), [man.square], { square: wish }); } else if (wish) add("shut", 0.13 + 0.04 * Math.min(3, gone.length) + (left < 2 ? 0.14 : 0) + (man.type === "q" ? -0.08 : 0), least(chess, fresh(wish)), [man.square], { square: wish });
  }

  // What a man was about to take, and now cannot: held after all, or gone.
  for (const { square, type } of menOf(before, "w")) {
    const worth = type === "k" ? 0 : gainOn(before, square, "b");
    if (!worth || (square !== from && (chess.get(square)?.color !== "w" || gainOn(chess, square, "b")))) continue;
    const eager = least(chess, before.attackers(square, "b").filter((at) => chess.get(at)?.color === "b" && chess.get(at).type !== "k"));
    if (eager && !(bold && square === from)) add("spoil", 0.2 + 0.03 * Math.min(5, worth), to, [eager], { square });
  }

  // A square that one of White's men could not get to before, and from which it
  // would attack something next.
  const next = (board) => new Chess(board.fen().replace(/ [wb] (\S+) \S+/, " w $1 -"));
  if (!chess.isCheck()) {
    const could = new Set(before.moves({ verbose: true }).map((move) => move.from + move.to)), plan = next(chess);
    for (const move of plan.moves({ verbose: true })) {
      if (move.captured || move.piece === "k" || could.has(move.from + move.to) || (move.from === to && could.has(from + move.to)) || Number(move.to[1]) < 4) continue;
      plan.move(move);
      if (!gainOn(plan, move.to, "b")) {
        const prey = men.filter(({ square, type }) => plan.attackers(square, "w").includes(move.to) && !chess.attackers(square, "w").length && (WORTH[type] > WORTH[move.piece] || gainOn(plan, square, "w") > 0)).sort((a, b) => WORTH[b.type] - WORTH[a.type])[0];
        if (prey) add("loom", 0.14 + (WORTH[prey.type] > WORTH[move.piece] ? 0.05 : 0) + (move.from === to ? 0.02 : 0), move.from, [prey.square], { square: move.to });
      }
      plan.undo();
    }
  }
  return found.sort((a, b) => b.weight - a.weight);
}

// The pressure to show: the strongest, unless one of its kind was shown just now.
// `recent` lists the kinds shown, latest first.
export const pickPressure = (found, recent) => found.map((it) => ({ it, worth: it.weight - (it.kind === recent[0] ? 0.2 : 0) - (it.kind === recent[1] ? 0.08 : 0) })).sort((a, b) => b.worth - a.worth)[0]?.it || null;

// What the answer to a pressure is: how it goes, and whom it concerns. `chess` is
// the position it is played in.
export function mannerOf(chess, uci, pressure) {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), play = new Chess(chess.fen()), move = play.move({ from, to, promotion: uci[4] });
  if (move.captured) return { manner: "take", other: to };
  const struck = menOf(play, "w").filter(({ square, type }) => play.attackers(square, "b").some((at) => at === to || !chess.attackers(square, "b").includes(at)) && !chess.attackers(square, "b").includes(from) && (type === "k" || gainOn(play, square, "b") > 0 || WORTH[type] > WORTH[move.piece])).sort((a, b) => WORTH[b.type] - WORTH[a.type])[0];
  if (pressure?.on.includes(from)) return { manner: "flee", other: struck?.square || null };
  if (struck) return { manner: "counter", other: struck.square };
  const held = pressure?.on.find((at) => play.get(at)?.color === "b" && play.attackers(at, "b").includes(to));
  return held ? { manner: "guard", other: held } : { manner: "firm", other: null };
}
