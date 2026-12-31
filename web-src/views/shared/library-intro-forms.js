// The shapes of the Library's intro, and how one becomes another: a letter and a
// chessman are both closed outlines, so each corner of one is given a place on the
// other and travels there. Lengths are in ems, a baseline at 0.

export const MAN = 1.14; // a chessman's drawing is this many ems tall
export const TILE = 0.78; // a square laid into the text, in ems
const FOOT = 39; // where a chessman stands in its 45 unit drawing

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const smooth = (k) => { const v = clamp(k, 0, 1); return v * v * (3 - 2 * v); };

// Any SVG path as closed polylines.
export function flatten(d, map = (x, y) => [x, y]) {
  const words = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)/g), out = [];
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, line = null, op = "";
  const n = () => Number(words[i++]), add = (px, py) => line.push(map(px, py));
  const curve = (x1, y1, x2, y2, x3, y3) => {
    for (let s = 1; s <= 8; s++) {
      const t = s / 8, u = 1 - t;
      add(u ** 3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3, u ** 3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3);
    }
    [cx, cy, x, y] = [x2, y2, x3, y3];
  };
  while (i < words.length) {
    if (/[a-zA-Z]/.test(words[i])) op = words[i++];
    const rel = op > "Z", ox = rel ? x : 0, oy = rel ? y : 0, kind = op.toUpperCase();
    if (kind === "M") { x = sx = ox + n(); y = sy = oy + n(); out.push(line = []); add(x, y); op = rel ? "l" : "L"; }
    else if (kind === "Z") { x = sx; y = sy; }
    else if (kind === "L") { x = ox + n(); y = oy + n(); add(x, y); }
    else if (kind === "H") { x = ox + n(); add(x, y); }
    else if (kind === "V") { y = oy + n(); add(x, y); }
    else if (kind === "C") curve(ox + n(), oy + n(), ox + n(), oy + n(), ox + n(), oy + n());
    else if (kind === "S") curve(2 * x - cx, 2 * y - cy, ox + n(), oy + n(), ox + n(), oy + n());
    else if (kind === "Q") { const qx = ox + n(), qy = oy + n(), ex = ox + n(), ey = oy + n(); curve(x + (qx - x) * 2 / 3, y + (qy - y) * 2 / 3, ex + (qx - ex) * 2 / 3, ey + (qy - ey) * 2 / 3, ex, ey); }
    else if (kind === "A") {
      const r = n(); n(); n();
      const large = n(), sweep = n(), ex = ox + n(), ey = oy + n(), half = Math.hypot(ex - x, ey - y) / 2, R = Math.max(r, half);
      const tall = Math.sqrt(R * R - half * half) * (large === sweep ? 1 : -1), mx = (x + ex) / 2 + tall * (ey - y) / (2 * half), my = (y + ey) / 2 - tall * (ex - x) / (2 * half);
      const from = Math.atan2(y - my, x - mx);
      let turn = Math.atan2(ey - my, ex - mx) - from;
      if (sweep && turn < 0) turn += Math.PI * 2;
      if (!sweep && turn > 0) turn -= Math.PI * 2;
      for (let s = 1; s <= 14; s++) add(mx + R * Math.cos(from + turn * s / 14), my + R * Math.sin(from + turn * s / 14));
      [x, y] = [ex, ey];
    }
  }
  return out;
}
export const circle = (cx, cy, r, map = (x, y) => [x, y]) => Array.from({ length: 24 }, (_, i) => map(cx + r * Math.cos(i * Math.PI / 12), cy + r * Math.sin(i * Math.PI / 12)));

const area = (line) => line.reduce((sum, [x, y], i) => { const [a, b] = line[(i + 1) % line.length]; return sum + x * b - a * y; }, 0) / 2;
export const pathOf = (lines, closed = true) => {
  const path = new Path2D();
  for (const line of lines) {
    line.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    if (closed) path.closePath();
  }
  return path;
};

// A chessman, read from the piece set in use: outlines, the lines drawn on it, its eye.
export function readMan(svg) {
  const box = document.createElement("template"), map = (x, y) => [(x - 22.5) / 45 * MAN, (y - FOOT) / 45 * MAN];
  box.innerHTML = svg;
  const man = { body: [], lines: [], cuts: [] }, num = (el, name) => Number(el.getAttribute(name) || 0);
  for (const el of box.content.querySelectorAll("path, circle, rect")) {
    const x = num(el, "x"), y = num(el, "y"), w = num(el, "width"), h = num(el, "height");
    const lines = el.tagName === "circle" ? [circle(num(el, "cx"), num(el, "cy"), num(el, "r"), map)] : el.tagName === "rect" ? flatten(`M${x} ${y}h${w}v${h}h${-w}z`, map) : flatten(el.getAttribute("d"), map);
    man[el.classList.contains("piece-line") ? "lines" : el.classList.contains("piece-cut") ? "cuts" : "body"].push(...lines);
  }
  man.body.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  man.paths = { body: pathOf(man.body), lines: pathOf(man.lines, false), cuts: pathOf(man.cuts) };
  return man;
}

// ----- From one outline to another --------------------------------------------

function ruler(line) {
  const at = [0];
  line.forEach(([x, y], i) => { const [a, b] = line[(i + 1) % line.length]; at.push(at[i] + Math.hypot(a - x, b - y)); });
  const long = at.at(-1) || 1;
  return { marks: at.slice(0, -1).map((v) => v / long), spot(t) {
    const want = ((t % 1) + 1) % 1 * long;
    let lo = 0, hi = at.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (at[mid] <= want) lo = mid; else hi = mid; }
    const k = (want - at[lo]) / (at[lo + 1] - at[lo] || 1), [x, y] = line[lo], [a, b] = line[(lo + 1) % line.length];
    return [x + (a - x) * k, y + (b - y) * k];
  } };
}
// Both outlines measured along their edge from the two spots that lie most alike.
function pairUp(from, to) {
  if (area(from) * area(to) < 0) to = [...to].reverse();
  const a = ruler(from), b = ruler(to), COUNT = 60;
  const fit = (rule) => {
    const spots = Array.from({ length: COUNT }, (_, i) => rule.spot(i / COUNT)), xs = spots.map(([x]) => x), ys = spots.map(([, y]) => y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return spots.map(([x, y]) => [(x - x0) / (x1 - x0 || 1), (y - y0) / (y1 - y0 || 1)]);
  };
  const fa = fit(a), fb = fit(b);
  let best = Infinity, shift = 0;
  for (let s = 0; s < COUNT; s++) {
    let sum = 0;
    for (let i = 0; i < COUNT; i++) { const [x, y] = fa[i], [p, q] = fb[(i + s) % COUNT]; sum += (x - p) ** 2 + (y - q) ** 2; }
    if (sum < best) [best, shift] = [sum, s / COUNT];
  }
  const marks = [...new Set([...a.marks, ...b.marks.map((t) => (t - shift + 1) % 1)])].sort((p, q) => p - q);
  return { a: marks.map((t) => a.spot(t)), b: marks.map((t) => b.spot(t + shift)) };
}
const middle = (line) => line.reduce(([x, y], [a, b]) => [x + a / line.length, y + b / line.length], [0, 0]);

// Between a letter and another shape. A letter's holes and dots close into the body
// of the other, whose own small parts grow out of it.
export function morphOf(letter, other) {
  const outer = [...letter].sort((a, b) => Math.abs(area(b)) - Math.abs(area(a))), pairs = [pairUp(outer[0], other[0])];
  const [cx, cy] = middle(other[0]);
  for (const line of outer.slice(1)) { const [x, y] = middle(line); pairs.push({ a: line, b: line.map(() => [cx + (x - cx) * 0.2, y > -0.55 ? cy : cy - 0.12]), gone: true }); }
  for (const line of other.slice(1)) { const [x, y] = middle(line); pairs.push({ a: line.map(() => [x * 0.6 + cx * 0.4, y * 0.7 + cy * 0.3]), b: line, late: true }); }
  return pairs;
}
export function trace(ctx, pairs, k) {
  ctx.beginPath();
  for (const { a, b, gone, late } of pairs) {
    const m = gone ? Math.min(1, k * 1.8) : late ? Math.max(0, k * 1.8 - 0.8) : k;
    if ((gone && k > 0.55) || (late && m <= 0)) continue;
    for (let i = 0; i < a.length; i++) {
      const x = a[i][0] + (b[i][0] - a[i][0]) * m, y = a[i][1] + (b[i][1] - a[i][1]) * m;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.closePath();
  }
}
