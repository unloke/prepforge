import { Chess } from "chess.js";
import { WORTH, centerOf, gainOn, linesOf } from "./position-marks.js";

// Which black man a move of White's presses, and whether an answer sees to it.
// Read from the board: a pressure is { at, by, tie, weight }, the man, the white
// man that presses it, the one behind it if it is pinned, and how hard, from 0
// to 1. Only what is new with the move counts.

const least = (chess, squares) => [...squares].sort((a, b) => WORTH[chess.get(a).type] - WORTH[chess.get(b).type])[0];
const menOf = (chess, color) => chess.board().flat().filter((man) => man?.color === color);
const pinsIn = (chess) => menOf(chess, "w").flatMap((man) => linesOf(chess, man)
  .filter(([front, behind]) => front?.color === "b" && behind?.color === "b" && front.type !== "p" && WORTH[behind.type] > Math.max(WORTH[front.type], WORTH[man.type]))
  .map(([front, behind]) => ({ at: front.square, by: man.square, tie: behind.square })));

// The man a move presses hardest, or null.
export function pressureOf(before, uci) {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), chess = new Chess(before.fen()), found = [];
  chess.move({ from, to, promotion: uci[4] });
  const fresh = (square) => { const was = before.attackers(square, "w"); return chess.attackers(square, "w").filter((by) => (by === to ? !was.includes(from) : !was.includes(by))); };
  // A man that can simply be taken frightens nobody, unless pawn meets pawn.
  const idle = chess.get(to).type !== "k" && gainOn(chess, to, "b") > 0 ? to : null;
  for (const { square: at, type } of menOf(chess, "b")) {
    const by = least(chess, fresh(at));
    const clash = type === "p" && by && chess.get(by).type === "p";
    if (!by || (by === idle && !clash)) continue;
    if (type === "k") { found.push({ at, by, tie: null, weight: 0.6 }); continue; }
    const cost = Math.max(gainOn(chess, at, "w"), WORTH[type] - WORTH[chess.get(by).type]);
    if (cost > 0 || clash || type !== "p") found.push({ at, by, tie: null, weight: cost > 0 ? 0.3 + 0.06 * Math.min(9, cost) : 0.25 });
  }
  const old = pinsIn(before);
  for (const pin of pinsIn(chess)) if (pin.by !== idle && !old.some(({ at, tie }) => at === pin.at && tie === pin.tie)) found.push({ ...pin, weight: 0.4 });
  return found.sort((a, b) => b.weight - a.weight)[0] || null;
}

// What White could win at once from the men that Black leaves standing: `took` is
// what Black has just taken on `to`, which pays for a man lost there.
export const leftHanging = (chess, to = null, took = null) => Math.max(0, ...menOf(chess, "b").map(({ square, type }) => (type === "k" ? 0 : gainOn(chess, square, "w") - (square === to && took ? WORTH[took] : 0))));

// Whether an answer sees to the man under pressure: moves it, guards it, gets in
// the way, takes what presses it or drives that away. `chess` is the position the
// answer is played in.
export function seesTo(chess, { at, by, tie }, uci) {
  const from = uci.slice(0, 2), to = uci.slice(2, 4), play = new Chess(chess.fen());
  play.move({ from, to, promotion: uci[4] });
  if (chess.get(at).type === "k" || from === at || play.get(by)?.color !== "w") return true;
  if (gainOn(play, at, "w")) return false;
  if (gainOn(chess, at, "w") || from === tie || !play.attackers(at, "w").includes(by)) return true;
  const helps = (square, color) => play.attackers(square, color).includes(to) && !chess.attackers(square, color).includes(from);
  return helps(at, "b") || (helps(by, "b") && WORTH[play.get(to).type] <= WORTH[play.get(by).type]) || (!!tie && centerOf(to).x !== centerOf(from).x && !pinsIn(play).some((pin) => pin.at === at && pin.tie === tie));
}
