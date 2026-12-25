import { isKnightHop } from "../board-arrows.js";
import { TAU, curve, lerp } from "../views/shared/stage.js";

// Marks as a brush leaves them, in the overlay's 0..100 units (a square is 12.5).
// An arrow is one stroke, thin where it starts, whose last stretch swells into
// the head; a ring goes a little past where it began. Each is one outline that
// winds one way, so it is whole wherever it crosses itself, and `upto` or
// `sweep` cuts it anywhere.

const at3 = (n) => (Math.abs(n) < 5e-4 ? "0" : n.toFixed(3));
const TAIL = 1.25, NECK = 2.12, HEAD = 5.25, WING = 5.5, STEPS = 72;
export const RING = 5.95; // its outside

function stroke(points, widthAt) {
  if (points.length < 2) return "";
  const left = [], right = [];
  points.forEach(({ x, y }, i) => {
    let a = i, b = i;
    while (a > 0 && Math.hypot(points[a].x - x, points[a].y - y) < 0.05) a--;
    while (b < points.length - 1 && Math.hypot(points[b].x - x, points[b].y - y) < 0.05) b++;
    const dx = points[b].x - points[a].x, dy = points[b].y - points[a].y, long = Math.hypot(dx, dy) || 1, half = widthAt(i) / 2;
    left.push(`${at3(x - dy / long * half)} ${at3(y + dx / long * half)}`);
    right.unshift(`${at3(x + dy / long * half)} ${at3(y - dx / long * half)}`);
  });
  return `M${[...left, ...right].join("L")}Z`;
}

export const isHop = ({ from, to }) => isKnightHop(from, to);

// `bow` curves the arrow like a sprung wire, `elbow` folds it into a knight's L,
// `short` keeps its tip off a square that several arrows share.
export function inkArrow({ from, to, bow = 0, elbow = 0, upto = 1, short = 0, scale = 1 }) {
  const long = Math.hypot(to.x - from.x, to.y - from.y);
  if (long < 1) return "";
  const wide = Math.max(0, Math.min(1, 0.5 + 2.5 * (Math.abs(to.x - from.x) - Math.abs(to.y - from.y)) / long)), corner = { x: lerp(from.x, to.x, wide), y: lerp(to.y, from.y, wide) };
  const first = Math.hypot(corner.x - from.x, corner.y - from.y), whole = first + Math.hypot(to.x - corner.x, to.y - corner.y);
  const turn = Math.min(4.2, first / 2, (whole - first) / 2), along = (a, b, d) => { const k = d / (Math.hypot(b.x - a.x, b.y - a.y) || 1); return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) }; };
  const leg = (d) => {
    const k = (d - first + turn) / (2 * turn || 1);
    if (k <= 0) return along(from, corner, d);
    if (k >= 1) return along(corner, to, d - first);
    const a = along(corner, from, turn), b = along(corner, to, turn), part = (axis) => (1 - k) ** 2 * a[axis] + 2 * k * (1 - k) * corner[axis] + k * k * b[axis];
    return { x: part("x"), y: part("y") };
  };
  const path = curve(from, to, bow, STEPS).map(([x, y], i) => {
    if (!elbow) return { x, y };
    const bent = leg((i / STEPS) * whole);
    return { x: lerp(x, bent.x, elbow), y: lerp(y, bent.y, elbow) };
  });
  const far = [0];
  for (let i = 1; i < path.length; i++) far.push(far[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  const spot = (d) => {
    const i = Math.max(1, far.findIndex((n) => n >= d)), k = (d - far[i - 1]) / (far[i] - far[i - 1] || 1);
    return { x: lerp(path[i - 1].x, path[i].x, k), y: lerp(path[i - 1].y, path[i].y, k) };
  };
  const end = far.at(-1) - short, size = Math.min(1, end / 11) * scale, head = HEAD * size, neck = end - head, stop = end * Math.min(1, upto);
  const shaft = (d) => lerp(TAIL, NECK, d / neck) * size, tip = (d) => (WING * size * (end - d)) / head;
  const cuts = [...Array.from({ length: STEPS + 1 }, (_, i) => (i / STEPS) * Math.min(neck, stop)).map((d) => [d, shaft(d)])];
  if (stop > neck) cuts.push([neck + 0.001, WING * size], [stop, tip(stop)]);
  // The head keeps one direction, whatever the wire does under it.
  const points = cuts.map(([d]) => spot(Math.min(d, end - 1e-4)));
  return stroke(points, (i) => cuts[i][1]);
}

// From due north, swelling as it goes round, and a little past where it began.
// Its outside is a true circle, so it sits flush with whatever it is drawn
// round; the hand shows inside, where the line is thicker and thinner and its
// end runs off over the beginning.
const ringWidth = (k, a, { x, y }) => 0.5 + 0.72 * Math.sin(Math.PI * Math.min(1, 0.12 + k * 0.88)) ** 0.6 + 0.09 * Math.sin(3 * a + x * 0.4 + y * 0.24);
const lifted = (k) => Math.sqrt(Math.min(1, (1 - k) / 0.07)); // the pen leaves the paper in a point
export function inkRing({ x, y }, sweep = 1) {
  const turn = 1.06 * sweep, steps = Math.ceil(96 * turn);
  if (steps < 2) return "";
  const outside = [], inside = [];
  for (let i = 0; i <= steps; i++) {
    const k = i / steps, a = k * turn * TAU - Math.PI / 2, rim = RING - 12.5 * Math.max(0, k * turn - 1), r = rim - ringWidth(k, a, { x, y }) * lifted(k), [cos, sin] = [Math.cos(a), Math.sin(a)];
    outside.push(`${at3(x + cos * rim)} ${at3(y + sin * rim)}`);
    inside.unshift(`${at3(x + cos * r)} ${at3(y + sin * r)}`);
  }
  return `M${[...outside, ...inside].join("L")}Z`;
}
// Where the pen is.
export const rimOf = ({ x, y }, sweep) => {
  const a = 1.06 * sweep * TAU - Math.PI / 2, r = RING - 0.4;
  return { x: x + Math.cos(a) * r, y: y + Math.sin(a) * r };
};
