import { ribbon, svgEl } from "./shared/stage.js";
import { branchMoves } from "../engine/build-generate-settings.js";

// What Generate is about to grow, drawn by its own rules: the trunk as long as
// it was pulled, and at each move a branch for every further reply it answers,
// as long as that reply's share of the most played one earns.

const REPLIES = [0.42, 0.2, 0.13, 0.09, 0.06, 0.04]; // how opponents typically split
const TOTAL = REPLIES.reduce((sum, share) => sum + share, 0);
const LANES = 0.6; // short branches stand apart too
const ROOT = 10; // the trunk begins this far before its first branch
const PAD = 22; // the handle's own half width: the ends of the scale stay in reach

// 0..1, how far the k-th reply is in as the coverage slides past it.
const presence = (k, coverage) => {
  const before = REPLIES.slice(0, k).reduce((sum, share) => sum + share, 0) / TOTAL;
  return Math.max(0, Math.min(1, (coverage - before - 0.01) / 0.03));
};

export function createGenerateTree(svg, { max, saved, first, from }) {
  const make = (name, className, parent = svg) => svgEl(name, { class: className }, parent);
  const ruler = make("g", "tree-ruler"), reach = make("path", "tree-reach"), limbs = make("path", "tree-limbs"),
    buds = make("path", "tree-buds");
  const trunk = make("path", "tree-trunk"), kept = make("path", "tree-kept"), handle = make("g", "tree-handle");
  svgEl("circle", { r: 15 }, handle);
  svgEl("circle", { r: 8 }, handle);
  let width = 0, height = 0, now = null;
  const x = (moves) => PAD + (moves / max) * (width - 2 * PAD);

  // A branch leaves the trunk along it, climbs to its own lane and runs on. The
  // longer lanes are the outer ones, so branches of one side never cross.
  function limb(from, y, side, long, thick, unit, rise) {
    const lift = rise * long ** LANES, run = long * unit;
    const points = Array.from({ length: 17 }, (_, i) => {
      const t = i / 16;
      return [from + run * t, y - side * lift * (1 - (1 - t) ** 2.6)];
    });
    return { points, d: ribbon(points, (k) => thick * (1 - k) + 0.7) };
  }
  const bud = ([bx, by], r) => `M${(bx - r).toFixed(1)} ${by.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

  function draw({ moves, coverage }) {
    now = { moves, coverage };
    if (!width) return;
    const mid = (height - 22) / 2, unit = x(1) - x(0);
    const longest = Math.max(1, (max - 1) * (REPLIES[1] / REPLIES[0]));
    const rise = (mid - 12) / longest ** LANES;
    const lines = [], ends = [];
    for (let at = 0; at < moves; at++) {
      const left = moves - at;
      for (let k = 1; k < REPLIES.length; k++) {
        const here = presence(k, coverage);
        if (!here) break;
        const ratio = REPLIES[k] / REPLIES[0];
        const long = Math.max(0.45, (left - 1) * ratio) * here * Math.min(1, left);
        const side = (at + k) % 2 ? 1 : -1;
        const main = limb(x(at), mid, side, long, 1 + Math.min(2.6, long * 0.4), unit, rise);
        lines.push(main.d);
        ends.push(bud(main.points.at(-1), 1.3 + Math.min(1.5, long * 0.25)));
        // Its own replies, one step smaller.
        for (let step = 1; k === 1 && step < long - 0.6; step++) {
          const sub = Math.max(0.4, branchMoves(long - step, REPLIES[1] / REPLIES[0]) || 0) * here;
          const [sx, sy] = main.points[Math.min(15, Math.round((step / long) * 16))];
          const twig = limb(sx, sy, step % 2 ? side : -side, sub, 1.1, unit, rise * 0.62);
          lines.push(twig.d);
          ends.push(bud(twig.points.at(-1), 1.2));
        }
      }
    }
    limbs.setAttribute("d", lines.join(""));
    buds.setAttribute("d", ends.join(""));
    const along = (from, to) => Array.from({ length: 9 }, (_, i) => [x(from) - ROOT + (x(to) - x(from) + ROOT) * (i / 8), mid]);
    reach.setAttribute("d", `M${x(moves)} ${mid}H${x(max)}`);
    trunk.setAttribute("d", ribbon(along(0, moves), (k) => 5 - 2.4 * k));
    kept.setAttribute("d", saved ? ribbon(along(0, Math.min(saved, moves)), (k) => 5 - 2.4 * k * (Math.min(saved, moves) / moves)) : "");
    handle.setAttribute("transform", `translate(${x(moves).toFixed(2)} ${mid})`);
    ruler.replaceChildren();
    if (from) svgEl("text", { x: x(0) - ROOT, y: height - 4, class: "is-from" }, ruler).textContent = from;
    const every = unit < 15 ? 5 : unit < 24 ? 2 : 1;
    for (let n = 1; n <= max; n++) {
      const move = first + n - 1, reached = n <= Math.round(moves);
      if (from && n * unit < 11 + from.length * 5 && n !== Math.round(moves)) continue;
      if (every > 1 && move % every && n !== Math.round(moves)) continue;
      if (every > 1 && n !== Math.round(moves) && Math.abs(n - Math.round(moves)) * unit < 18) continue;
      const label = svgEl("text", { x: x(n).toFixed(1), y: height - 4, class: n === Math.round(moves) ? "is-end" : reached ? "is-in" : "" }, ruler);
      label.textContent = move;
    }
  }

  const resized = new ResizeObserver(() => {
    ({ width, height } = svg.getBoundingClientRect());
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    if (now) draw(now);
  });
  resized.observe(svg);
  return { draw };
}
