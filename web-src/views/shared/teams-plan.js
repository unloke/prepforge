import { inkArrow, inkRing, isHop, RING, rimOf } from "../../board/ink.js";
import { centerOf } from "./position-marks.js";

// The studio's marks in squares: { kind, ink, from, to }, and who has to do what
// to turn the marks on the board into the ones it should have.

export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const units = ({ x, y }) => ({ x: x * 12.5, y: y * 12.5 });
export const north = ({ x, y }) => ({ x, y: y - (RING - 0.4) / 12.5 });
export const knights = ({ from, to }) => !!from && isHop({ from: units(from), to: units(to) });
export const shapeOf = ({ from, to, bow = 0, elbow = 0, sweep = 1 }, upto = 1) => (from ? inkArrow({ from: units(from), to: units(to), bow, elbow, upto }) : inkRing(units(to), sweep * upto));
// Where the end of a ring's line is.
export const rim = ({ to, sweep }) => { const { x, y } = rimOf(units(to), sweep); return { x: x / 12.5, y: y / 12.5 }; };
export const alike = (a, b) => a.kind === b.kind && gap(a.to, b.to) < 0.01 && (!a.from || gap(a.from, b.from) < 0.01);
export const toLive = (mark) => ({ ...mark, from: mark.from && centerOf(mark.from), to: centerOf(mark.to) });

// How the marks on the board become the marks it should have: what stays, what
// is carried, what is thrown away and what is drawn.
export function planWork(live, wanted) {
  const spare = [...live], open = wanted.map(toLive), carry = [];
  const cost = (a, b) => (a.kind !== b.kind ? Infinity
    : gap(a.to, b.to) + (a.from ? gap(a.from, b.from) : 0) + (a.ink === b.ink ? 0 : 1.4));
  for (;;) {
    let pick = null;
    for (const mark of spare) for (const goal of open) {
      const price = cost(mark, goal);
      if (price < (pick?.price ?? 4.6)) pick = { price, mark, goal };
    }
    if (!pick) break;
    spare.splice(spare.indexOf(pick.mark), 1);
    open.splice(open.indexOf(pick.goal), 1);
    if (pick.price > 0.01) carry.push(pick);
  }
  return { carry, spare, draw: open };
}
