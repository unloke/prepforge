import { centerOf } from "./position-marks.js";
import { createSpring, lerp, ribbon, svgEl } from "./stage.js";

// The board gives way under a man that goes wrong, the more the wider: one fault
// for a little given up, up to four for a lot. Faults run right across the square
// under the man's feet, in jags, and thin out over its edge. A crack that opens
// elsewhere leaves the last to close by itself. Distances are in squares.

export const WIDE = 0.5, BROKEN = 0.75; // the worry that splits a square, and that shakes the whole army
const STEPS = 5;

export function createCracks({ board, ground }) {
  const pit = svgEl("g", {}, ground);
  let pits = []; // { at, worry, open, arms, el }

  function split(at, worry) {
    const el = svgEl("g", {}, pit), arms = [];
    const { x, y } = centerOf(at), foot = [x, y + 0.2], faults = worry < WIDE ? 1 : worry < BROKEN ? 2 : 4, reach = lerp(1.1, 1.5, worry);
    const thick = Math.max(1, 820 / (board.board.clientWidth || 820)), odd = (n) => Math.sin(n * 12.9 + x * 7.1 + y * 3.7), lean = 0.45 * (Math.sign(odd(1)) || 1);
    const arm = (from, angle, long, broad, late = 0) => {
      const points = [from];
      for (let i = 1, side = Math.sign(odd(angle)) || 1; i <= STEPS; i++, side = -side) {
        const a = angle + side * (0.45 + 0.35 * odd(angle + i * 1.7)), [px, py] = points.at(-1);
        points.push([px + Math.cos(a) * long / STEPS, py + Math.sin(a) * long / STEPS]);
      }
      arms.push({ points, broad, late, paths: ["glint", "crack"].map((name) => svgEl("path", { class: name }, el)) });
      return points;
    };
    for (let i = 0; i < 2 * faults; i++) {
      const angle = lean + Math.floor(i / 2) * Math.PI / faults + i * Math.PI + 0.2 * odd(i), long = reach * (1 + 0.2 * odd(i + 9)), points = arm(foot, angle, long, thick * lerp(0.05, 0.08, worry));
      arm(points[2 + i % 2], angle + (i % 4 < 2 ? 0.95 : -0.95), long * 0.32, thick * lerp(0.032, 0.045, worry), 0.4);
    }
    return { at, worry, open: createSpring(0, 90, 19), arms, el };
  }

  return {
    // Opens the board under a square as far as `upto`, and closes it elsewhere.
    open(at, worry, upto) {
      let here = pits.find((it) => it.at === at && it.worry === worry);
      if (!here && worry) pits.push(here = split(at, worry));
      for (const it of pits) it.open.to = it === here ? upto : 0;
    },
    paint(ms) {
      pits = pits.filter(({ open, arms, el }) => {
        const shut = open.step(ms) && !open.to;
        if (shut) el.remove();
        else for (const { points, broad, late, paths } of arms) {
          const grown = (Math.min(1, open.at) - late) / (1 - late), end = Math.min(1, grown * 1.3);
          for (const path of paths) path.setAttribute("d", grown > 0.02 ? ribbon(points, (k) => Math.max(0, broad * grown * (1 - (k / end) ** 2))) : "");
        }
        return !shut;
      });
    },
  };
}
