import { afterEach, describe, expect, it, vi } from "vitest";
import { inkArrow, inkRing } from "./ink.js";
import { createCoat } from "./ink-palette.js";

const pointsOf = (d) => d.slice(1, -1).split("L").map((pair) => pair.split(" ").map(Number));
// How many times the outline turns round a point: 0 is a hole or outside.
function winding(d, x, y) {
  const points = pointsOf(d);
  let turns = 0;
  points.forEach(([ax, ay], i) => {
    const [bx, by] = points[(i + 1) % points.length], side = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
    if (ay <= y && by > y && side > 0) turns += 1;
    if (ay > y && by <= y && side < 0) turns -= 1;
  });
  return turns;
}
const at = (file, rank) => ({ x: file * 12.5 + 6.25, y: rank * 12.5 + 6.25 });

describe("ink marks", () => {
  it("fill an arrow whole from tail to tip, straight or bent, at every length and angle", () => {
    for (let fx = 0; fx < 8; fx++) for (let fy = 0; fy < 8; fy++) for (const bow of [0, 0.16, -0.22]) {
      const from = at(3, 4), to = at(fx, fy);
      if (fx === 3 && fy === 4) continue;
      const d = inkArrow({ from, to, bow });
      for (let k = 0.02; k < 0.985; k += 0.0161) {
        const j = 1 - k, cx = (from.x + to.x) / 2 - (to.y - from.y) * bow, cy = (from.y + to.y) / 2 + (to.x - from.x) * bow;
        const x = j * j * from.x + 2 * j * k * cx + k * k * to.x, y = j * j * from.y + 2 * j * k * cy + k * k * to.y;
        expect(winding(d, x + 1e-5, y + 1e-5), `${fx},${fy} bow ${bow} at ${k.toFixed(2)}`).not.toBe(0);
      }
    }
  });

  it("fold a knight's arrow into a whole L", () => {
    for (const [dx, dy] of [[1, 2], [2, 1], [-1, 2], [-2, -1], [2, -1], [-1, -2]]) {
      const from = at(3, 3), to = at(3 + dx, 3 + dy), wide = Math.abs(dx) > Math.abs(dy);
      const d = inkArrow({ from, to, elbow: 1 });
      for (let k = 0.05; k < 0.8; k += 0.013) {
        const p = wide ? { x: from.x + (to.x - from.x) * k, y: from.y } : { x: from.x, y: from.y + (to.y - from.y) * k };
        expect(winding(d, p.x + 1e-5, p.y + 1e-5)).not.toBe(0);
      }
    }
  });

  it("cut an arrow short anywhere, and end it on its square", () => {
    const from = at(0, 0), to = at(5, 5);
    expect(winding(inkArrow({ from, to, upto: 0.5 }), at(4, 4).x, at(4, 4).y)).toBe(0);
    expect(winding(inkArrow({ from, to, upto: 0.5 }), at(1, 1).x, at(1, 1).y + 1e-5)).not.toBe(0);
    const [x, y] = pointsOf(inkArrow({ from, to })).reduce((a, b) => (a[0] + a[1] > b[0] + b[1] ? a : b));
    expect(Math.hypot(x - to.x, y - to.y)).toBeLessThan(0.05);
    expect(inkArrow({ from, to: from })).toBe("");
  });

  it("close a ring whole, flush all round on the outside, and leave its middle open", () => {
    const center = at(2, 6), d = inkRing(center), spot = (a, r) => [center.x + Math.sin(a) * r, center.y - Math.cos(a) * r];
    for (let a = 0.01; a < 6.28; a += 0.05) {
      for (const r of [5.88, 5.7, 5.55]) expect(winding(d, ...spot(a, r)), `${a.toFixed(2)} at ${r}`).not.toBe(0);
      expect(winding(d, ...spot(a, 6))).toBe(0);
      expect(winding(d, ...spot(a, 4.5))).toBe(0);
    }
    expect(inkRing(center, 0)).toBe("");
    expect(winding(inkRing(center, 0.5), ...spot(4.7, 5.7))).toBe(0);
  });
});

describe("a coat of ink", () => {
  // Just enough of a document to hold the shapes.
  const node = () => { const el = { attrs: {}, kids: [], style: {}, setAttribute: (k, v) => { el.attrs[k] = String(v); }, removeAttribute: (k) => { delete el.attrs[k]; }, append: (kid) => { el.kids.push(kid); kid.parent = el; }, remove: () => { el.parent.kids = el.parent.kids.filter((kid) => kid !== el); } }; return el; };
  const inks = (layer) => layer.kids[0].kids.filter(({ attrs }) => attrs.class).map(({ attrs }) => attrs.class.at(-1));
  const run = (coat, ms) => { let still; for (; ms > 0; ms -= 16) still = coat.paint(["M0 0Z"], 16); return still; };
  const begin = () => { vi.stubGlobal("document", { createElementNS: node, documentElement: { dataset: {} } }); const layer = node(); return [layer, createCoat(layer, "G")]; };
  afterEach(() => vi.unstubAllGlobals());

  it("runs in over a drop, back out when it is left, and on to the next", () => {
    const [layer, coat] = begin();
    coat.pour("R", { x: 0, y: 0 }, 30);
    run(coat, 160);
    expect([coat.ink, inks(layer)]).toEqual(["R", ["g", "r"]]);
    coat.drain();
    expect(coat.ink).toBe("G");
    run(coat, 200);
    expect(inks(layer)).toEqual(["g"]);
    coat.pour("B", { x: 0, y: 0 }, 30);
    expect(run(coat, 600)).toBe(true);
    expect([coat.ink, inks(layer)]).toEqual(["B", ["g", "b"]]);
  });

  it("stays for good once it is kept, even when let go halfway", () => {
    const [layer, coat] = begin();
    coat.pour("Y", { x: 0, y: 0 }, 30);
    run(coat, 60);
    coat.keep();
    coat.drain();
    run(coat, 600);
    expect([coat.ink, inks(layer)]).toEqual(["Y", ["y"]]);
  });
});
