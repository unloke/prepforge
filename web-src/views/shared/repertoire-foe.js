import { Chess } from "chess.js";
import { inBook, pickReply, repliesTo } from "./position-marks.js";
import { playOn, prepared } from "./repertoire-tree.js";
import { decide, eye } from "./scout-mind.js";
import { weigh } from "./sparring.js";

// The other side on Repertoire's first screen.

export const SOUND = 1; // pawns: a visitor's move that gives away more leaves the repertoire, and the other side makes none that does
const CLOSE = 0.6; // pawns below the best: what else the other side might play

// What the other side plays: a usual move in the opening, a different one each
// time, then what a club player would, who gives a little up now and then. At a
// second look it leaves out what gives up more, or gets it cornered.
export async function choice(position, { list = [], usual = false, due = false } = {}) {
  const { fen } = position, known = usual && inBook(fen) ? repliesTo(fen, 8).filter(({ uci }) => list.includes(uci)) .map(({ uci, share }) => ({ uci, share: share ** 2 })) : [], sum = known.reduce((all, { share }) => all + share, 0);
  const uci = known.length ? pickReply(known.map(({ uci, share }) => ({ uci, share: share / sum }))).uci : (await decide(fen, null, due))?.uci;
  if (!uci) return null;
  const lines = await weigh(fen, 8, 11) || [], close = lines.filter(({ score }) => lines[0].score - score <= CLOSE).map((line) => line.uci);
  const others = eye(new Chess(fen), new Set(close)).map((it) => it.uci).filter((it) => it !== uci && close.includes(it)), [best] = await weigh(fen, 1, 13) || [];
  for (const it of best ? [uci, ...others.slice(0, 3)] : []) {
    const next = playOn(position, it), [foe] = next.over ? [] : await weigh(next.fen, 1, 13) || [];
    if (foe && best.score + foe.score <= SOUND && !(await cornered(next))) return it;
  }
  return best?.uci || uci;
}
// After the best answer only one quiet move would hold, or the king would have
// to walk: nobody gets there on purpose, and what follows looks odd.
async function cornered(position) {
  const next = playOn(position, await prepared(position.fen)), [first, second] = next.over ? [] : await weigh(next.fen, 8, 11) || [];
  if (!first || !second) return false;
  const chess = new Chess(next.fen), { piece, captured, color, flags } = chess.move(first.uci), home = /[kq]/.test(next.fen.split(" ")[2]);
  return !captured && (first.score - second.score > 1.5 || (color === "b" && piece === "k" && home && !/[kq]/.test(flags)));
}
