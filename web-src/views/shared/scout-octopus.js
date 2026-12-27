import "./scout-octopus.css";
import { TAU, createSpring, curve, lerp, ribbon, stillMotion, svgEl } from "./stage.js";

// The opponent on Scout's first screen: an octopus, because whatever it plays
// leaves ink behind. It is as sure of itself as its color: it pales when its
// queen is in trouble and blushes when an old loss is dug up. Its own units: 200
// high, resting on 0 0, the board to its left.

const HEAD = "M-56-74C-70-150-38-190 0-190S70-150 56-74C54-52 38-42 0-42S-54-52-56-74Z";
const LEGS = [
  { x: -44, tip: [-88, -6], bow: 0.32, late: 0 }, { x: -26, tip: [-50, -2], bow: 0.2, late: 1 }, { x: -8, tip: [-16, 0], bow: -0.12, late: 2 },
  { x: 10, tip: [18, 0], bow: 0.12, late: 3 }, { x: 28, tip: [54, -2], bow: -0.2, late: 4 }, { x: 45, tip: [90, -8], bow: -0.32, late: 5 },
];

// Lids 1 is open; brow is its worry (+) or its scowl (-); smile -1..1; pale is how
// far its color has left it, blush how red its cheeks are; tuck pulls the legs in.
const MOODS = {
  cool: { lids: 0.62, brow: -0.35, smile: 0.8, gape: 0, pale: 0, blush: 0, tuck: 0, shake: 0, pupil: 1 },
  watch: { lids: 0.95, brow: 0.1, smile: 0.2, gape: 0, pale: 0, blush: 0, tuck: 0, shake: 0, pupil: 1 },
  caught: { lids: 0.8, brow: 0.8, smile: -0.35, gape: 0, pale: 0, blush: 1, tuck: 0.3, shake: 0, pupil: 0.9 },
  uneasy: { lids: 1.08, brow: 0.7, smile: -0.4, gape: 0, pale: 0.35, blush: 0, tuck: 0.35, shake: 0.25, pupil: 0.8 },
  scared: { lids: 1.25, brow: 1.1, smile: -0.8, gape: 0.4, pale: 0.8, blush: 0, tuck: 0.8, shake: 1, pupil: 0.5 },
  think: { lids: 0.8, brow: -0.7, smile: -0.5, gape: 0, pale: 0.35, blush: 0, tuck: 0.2, shake: 0.25, pupil: 0.85 },
  oops: { lids: 1.35, brow: 1.2, smile: -0.2, gape: 1, pale: 0.9, blush: 0, tuck: 0.5, shake: 0, pupil: 0.5 },
  beaten: { lids: 0.5, brow: 1, smile: -0.8, gape: 0, pale: 1, blush: 0, tuck: -0.25, shake: 0, pupil: 1 },
  proud: { lids: 0.45, brow: -0.4, smile: 1, gape: 0.35, pale: 0, blush: 0, tuck: -0.1, shake: 0, pupil: 1 },
};

// Goes on from the end of a line, turning a little at every step.
function curl(points, steps, long, turn) {
  const [[ax, ay], [bx, by]] = points.slice(-2);
  let heading = Math.atan2(by - ay, bx - ax), [x, y] = [bx, by];
  for (let i = 0; i < steps; i++) {
    heading += turn;
    points.push([x += Math.cos(heading) * long, y += Math.sin(heading) * long]);
  }
}

let made = 0;

export function createOctopus({ parent, clock }) {
  const { every, tween } = clock, id = `octopus-${++made}`;
  const el = svgEl("g", { class: "octopus" }, parent);
  svgEl("ellipse", { class: "octopus-shade", cy: 2, rx: 76, ry: 6 }, el);
  const all = svgEl("g", {}, el), legs = LEGS.map((leg) => ({ ...leg, el: svgEl("path", { class: "octopus-skin" }, all) }));
  const top = svgEl("g", {}, all), clip = svgEl("clipPath", { id }, svgEl("defs", {}, el));
  svgEl("path", { d: HEAD }, clip);
  svgEl("path", { class: "octopus-skin", d: HEAD }, top);
  const marks = svgEl("g", { "clip-path": `url(#${id})` }, top);
  svgEl("path", { class: "octopus-dark", d: "M64-190C70-150 66-60 36-38L80-30 90-190Z" }, marks);
  for (const [cx, cy, r] of [[-28, -168, 6], [-12, -176, 3.6], [30, -160, 4.6]]) svgEl("circle", { class: "octopus-spot", cx, cy, r }, marks);
  const cheeks = [-38, 24].map((cx) => svgEl("ellipse", { class: "octopus-cheek", cx, cy: -82, rx: 10, ry: 6 }, top));
  const eyes = [-28, 14].map((x) => ({ x, white: svgEl("ellipse", { class: "octopus-eye", cx: x, cy: -108, rx: 16 }, top), pupil: svgEl("circle", { class: "octopus-pupil" }, top), glint: svgEl("circle", { class: "octopus-glint", r: 2.4 }, top) }));
  const mouth = svgEl("path", { class: "octopus-mouth" }, top);
  const brows = [-1, 1].map((side) => ({ side, el: svgEl("path", { class: "octopus-brow" }, top) }));
  const sweat = [0, 1].map((i) => ({ i, el: svgEl("path", { class: "octopus-sweat", d: "M0-8C3.4-2 5 0 5 2.4A5 5 0 0 1-5 2.4C-5 0-3.4-2 0-8Z" }, top) }));

  const springs = Object.fromEntries(Object.entries(MOODS.cool).map(([key, value]) => [key, createSpring(value, 240, 21)]));
  const squash = createSpring(0, 340, 12), sway = createSpring(0, 80, 7), gazeX = createSpring(-0.6, 300, 30), gazeY = createSpring(0.3, 300, 30);
  let mood = "cool", grown = 1, blinkAt = 1600, last = null;
  const now = (key) => springs[key].at;

  function paint(t) {
    const calm = stillMotion(), shake = calm ? 0 : now("shake"), wave = calm ? 0 : t, s = squash.at, breathe = Math.sin(wave / 640) * 0.014;
    all.setAttribute("transform", `translate(${Math.sin(wave / 16) * shake * 1.5} 0) scale(${(1 + s * 0.14) * Math.min(1, 0.5 + grown / 2)} ${(1 + breathe - s * 0.17) * grown})`);
    top.setAttribute("transform", `rotate(${sway.at * 0.4 + Math.sin(wave / 900) * 0.8} 0 -40)`);
    el.style.setProperty("--pale", `${Math.round(Math.max(0, Math.min(1, now("pale"))) * 62)}%`);
    legs.forEach(({ x, tip: [tx, ty], bow, late, el: leg }) => {
      const pull = now("tuck"), drift = Math.sin(wave / 520 + late * 0.9) * (4 + 5 * shake), a = { x, y: -62 };
      const b = { x: lerp(tx, x * 0.8, Math.max(-0.4, pull) * 0.75) + drift, y: ty - Math.abs(drift) * 0.35 };
      const points = curve(a, b, bow + Math.sin(wave / 610 + late) * 0.06, 14);
      curl(points, 6, 3.4, (Math.sign(tx) || 1) * -0.42);
      leg.setAttribute("d", ribbon(points, (k) => lerp(25, 6, k ** 0.8)));
    });
    const blink = t > blinkAt ? Math.min(1, Math.abs((t - blinkAt) / 70 - 1)) : 1;
    if (t > blinkAt + 140) blinkAt = t + 1500 + ((t * 7) % 2800);
    const open = Math.max(0.06, now("lids") * blink);
    for (const { x, white, pupil, glint } of eyes) {
      const px = x + gazeX.at * 7.5, py = -108 + gazeY.at * 7.5 * Math.min(1, open), r = Math.min(8.4 * now("pupil"), 15 * open);
      white.setAttribute("ry", 16.5 * open);
      pupil.setAttribute("cx", px); pupil.setAttribute("cy", py); pupil.setAttribute("r", r);
      glint.setAttribute("cx", px + 2.6); glint.setAttribute("cy", py - 2.8);
      glint.style.opacity = r > 4 ? 0.95 : 0;
    }
    const smile = now("smile"), gape = Math.max(0, now("gape")), y = -72, half = 11 - gape * 2, wobble = Math.sin(wave / 45) * shake * 1.3, lift = smile * 4.5, dip = smile * 7;
    mouth.setAttribute("d", gape > 0.06
      ? `M${-7 - half} ${y - lift * 0.5}Q-7 ${y - dip * 0.2 - gape * 4} ${-7 + half} ${y - lift * 0.5 + wobble}Q${-7 + half} ${y + gape * 17} -7 ${y + gape * 17}T${-7 - half} ${y - lift * 0.5}Z`
      : `M${-7 - half} ${y - lift}Q-7 ${y + dip + wobble} ${-7 + half} ${y - lift - (mood === "cool" ? 2.5 : 0)}`);
    mouth.classList.toggle("is-open", gape > 0.06);
    for (const { side, el: brow } of brows) {
      const b = now("brow"), cx = -7 + side * 22, high = -133 - Math.max(0, b) * 5 - Math.max(0, open - 1) * 9, inner = -b * 5.5;
      brow.setAttribute("d", `M${cx - side * 10} ${high + inner}Q${cx} ${high - 3} ${cx + side * 10} ${high - inner}`);
    }
    cheeks.forEach((cheek) => { cheek.style.opacity = Math.max(0, now("blush")); });
    for (const { i, el: bead } of sweat) {
      const k = (wave / 1200 + i / 2) % 1;
      bead.style.opacity = Math.max(0, shake - 0.15) * Math.min(1, k * 6) * (1 - k ** 4);
      bead.setAttribute("transform", `translate(${i ? 60 + 5 * k : -62 - 5 * k} ${lerp(-150, -100, k * k)})`);
    }
  }
  every((t) => {
    const ms = last === null ? 16 : t - last;
    last = t;
    for (const spring of [...Object.values(springs), squash, sway, gazeX, gazeY]) spring.step(ms);
    paint(t);
    return true;
  });
  paint(0);

  return {
    el,
    get mood() { return mood; },
    feel(next) {
      if (mood === next) return;
      mood = next;
      for (const [key, value] of Object.entries(MOODS[next])) springs[key].to = value;
    },
    jolt(force = 1) { squash.speed += 9 * force; sway.speed -= 90 * force; },
    look(x, y) { const long = Math.hypot(x, y) || 1, far = Math.min(1, long); gazeX.to = (x / long) * far; gazeY.to = (y / long) * far; },
    async rise() {
      if (stillMotion()) return;
      await tween(460, (_, k) => { grown = 0.02 + 0.98 * (1 - (1 - k) ** 3); }, { ease: (k) => k });
      squash.speed += 9;
    },
  };
}

// One long arm that reaches over the board and closes on a man from above. In
// the board's squares, from its shoulder to the tip.
export function createArm(parent) {
  const el = svgEl("g", { class: "octopus-arm" }, parent), skin = svgEl("path", { class: "octopus-skin" }, el), cups = svgEl("g", { class: "octopus-cups" }, el);
  const dots = Array.from({ length: 9 }, () => svgEl("circle", {}, cups));
  return {
    el, x: 0, y: 0, grip: 0, busy: false,
    paint(shoulder, unit, t) {
      const away = Math.hypot(this.x - shoulder.x, this.y - shoulder.y), wave = stillMotion() ? 0 : Math.sin(t / 260) * 0.03;
      el.style.display = away < 0.25 ? "none" : "";
      if (away < 0.25) return;
      const side = this.x < shoulder.x ? 1 : -1, tip = { x: this.x, y: this.y - 0.16 }, points = curve(shoulder, tip, side * (0.16 + wave), 26);
      const r = 0.15 + 0.05 * (1 - this.grip);
      curl(points, 14, r * 0.36, -side * 0.3);
      const wide = Math.min(0.3, 26 * unit);
      skin.setAttribute("d", ribbon(points, (k) => lerp(wide, 0.09, k ** 0.7)));
      dots.forEach((dot, i) => {
        const at = Math.round(6 + i * 2.1), [ax, ay] = points[at], [bx, by] = points[at + 1], long = Math.hypot(bx - ax, by - ay) || 1, off = side * lerp(wide, 0.1, (at / points.length) ** 0.7) * 0.22;
        dot.setAttribute("cx", ax + ((by - ay) / long) * off);
        dot.setAttribute("cy", ay - ((bx - ax) / long) * off);
        dot.setAttribute("r", lerp(wide * 0.15, 0.018, i / 8));
      });
    },
  };
}
