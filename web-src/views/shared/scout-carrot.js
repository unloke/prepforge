import "./scout-carrot.css";
import { TAU, createSpring, lerp, out, stillMotion, svgEl } from "./stage.js";

// The opponent on Scout's first screen: a carrot. The visitor's knights are
// horses, so nobody has to be told what it is afraid of. Its dark glasses sit on
// its eyes while it feels safe, slip when a horse stirs and fly up when one
// comes. Every man a horse takes is a bite out of it. Its own units: 200 high,
// feet at 0 0, looking left at the board.

const BODY = "M-44-126C-47-150-26-161 0-161S47-150 44-126C41-90 27-46 14-21 8-8-8-8-14-21-27-46-41-90-44-126Z";
const FROND = "M0 6C-6-2-13-4-11-13-19-16-17-25-10-27-15-35-8-43-2-41 0-49 8-47 8-39 16-37 16-28 11-24 18-18 14-10 9-9 11-2 5 2 0 6Z";
// Where each bite is taken from its edge, and which way the crumbs fly.
const BITES = [
  { x: 35, y: -67, way: 1, bits: [[36, -76, 9], [32, -62, 10], [40, -68, 10]] },
  { x: -31, y: -45, way: -1, bits: [[-31, -52, 9], [-24, -38, 9], [-35, -44, 9]] },
  { x: 48, y: -108, way: 1, bits: [[50, -116, 9], [47, -101, 10], [55, -108, 9]] },
  { x: -43, y: -86, way: -1, bits: [[-44, -94, 8], [-39, -80, 9], [-49, -86, 9]] },
  { x: 24, y: -36, way: 1, bits: [[25, -42, 8], [19, -31, 7]] },
];
export const MOST = BITES.length;

// Lids 1 is open; brow is its worry (+) or its scowl (-); smile -1..1; glasses 1
// on its eyes, .5 down its nose, 0 up in its leaves.
const MOODS = {
  cool: { lids: 0.8, brow: -0.25, smile: 0.75, gape: 0, shades: 1, lean: 0, shake: 0, pupil: 1, hands: 0 },
  watch: { lids: 0.95, brow: 0.2, smile: 0.25, gape: 0, shades: 0.5, lean: -2, shake: 0, pupil: 1, hands: 0 },
  uneasy: { lids: 1.1, brow: 0.7, smile: -0.35, gape: 0, shades: 0.5, lean: 2, shake: 0.25, pupil: 0.8, hands: 0.5 },
  scared: { lids: 1.25, brow: 1.1, smile: -0.8, gape: 0.35, shades: 0, lean: 6, shake: 1, pupil: 0.5, hands: 1 },
  think: { lids: 0.85, brow: -0.8, smile: -0.5, gape: 0, shades: 0, lean: -3, shake: 0.3, pupil: 0.85, hands: 0.4 },
  oops: { lids: 1.35, brow: 1.2, smile: -0.2, gape: 1, shades: 0, lean: -5, shake: 0, pupil: 0.55, hands: 1 },
  hurt: { lids: 0.04, brow: -1, smile: -0.7, gape: 0.9, shades: 0, lean: 9, shake: 1, pupil: 1, hands: 1 },
  beaten: { lids: 0.55, brow: 1, smile: -0.7, gape: 0, shades: 0, lean: 0, shake: 0, pupil: 1, hands: 0 },
  proud: { lids: 0.7, brow: -0.3, smile: 1, gape: 0.4, shades: 1, lean: 0, shake: 0, pupil: 1, hands: 0 },
};

let made = 0;

export function createCarrot({ parent, clock }) {
  const id = `carrot-${++made}`, { tween, every } = clock;
  const el = svgEl("g", { class: "carrot" }, parent), ground = svgEl("ellipse", { class: "carrot-shade", cy: 1, rx: 34, ry: 5 }, el);
  const defs = svgEl("defs", {}, el), all = svgEl("g", {}, el);
  // A bite shows flesh at its rim: the paler body is cut a little less.
  const cut = (name, grow) => {
    const mask = svgEl("mask", { id: `${id}-${name}`, maskUnits: "userSpaceOnUse", x: -120, y: -240, width: 240, height: 260 }, defs);
    svgEl("rect", { x: -120, y: -240, width: 240, height: 260, fill: "#fff" }, mask);
    return { mask, grow };
  };
  const cuts = [cut("flesh", 0), cut("skin", 3.2)];
  const legs = svgEl("g", { class: "carrot-legs" }, all);
  for (const side of [-1, 1]) {
    svgEl("path", { d: `M${side * 7}-24L${side * 11}-6` }, legs);
    svgEl("path", { class: "carrot-shoe", d: `M${side * 11 + 5}-1H${side * 11 - 10}C${side * 11 - 10}-7 ${side * 11 - 4}-8 ${side * 11 + 5}-8Z` }, legs);
  }
  const top = svgEl("g", {}, all), fronds = [-34, 34, 0].map((tilt) => ({ tilt, el: svgEl("path", { class: "carrot-leaf", d: FROND }, top) }));
  svgEl("path", { class: "carrot-flesh", d: BODY, mask: `url(#${id}-flesh)` }, top);
  const skin = svgEl("g", { mask: `url(#${id}-skin)` }, top);
  svgEl("path", { class: "carrot-skin", d: BODY }, skin);
  svgEl("path", { class: "carrot-lines", d: "M-38-100l12 1M-33-84l7 0M37-88l-13 2M-26-60l10 1M27-58l-9 1M-14-34l8 0M20-138l10 2" }, skin);
  svgEl("path", { class: "carrot-edge", d: BODY, mask: `url(#${id}-flesh)` }, top);
  const stump = svgEl("path", { class: "carrot-stump" }, top);
  const face = svgEl("g", {}, top);
  const eyes = [-19, 13].map((x) => {
    const white = svgEl("ellipse", { class: "carrot-eye", cx: x, cy: -116, rx: 13 }, face), pupil = svgEl("circle", { class: "carrot-pupil" }, face), shut = svgEl("path", { class: "carrot-shut" }, face);
    return { x, white, pupil, shut };
  });
  const mouth = svgEl("path", { class: "carrot-mouth" }, face), tongue = svgEl("ellipse", { class: "carrot-tongue", cx: -4, rx: 6, ry: 3.5 }, face);
  const glasses = svgEl("g", { class: "carrot-glasses" }, top);
  svgEl("path", { d: "M-36-125H28L30-119H26C26-107 20-103 12-103S-1-107-2-117H-6C-6-107-12-103-20-103S-34-107-34-119H-38Z" }, glasses);
  svgEl("path", { class: "carrot-glint", d: "M-28-120l-4 9M-22-121l-6 13M6-120l-4 9M12-121l-6 13" }, glasses);
  const brows = [-1, 1].map((side) => ({ side, el: svgEl("path", { class: "carrot-brow" }, top) }));
  const sweat = [0, 1, 2].map((i) => ({ i, el: svgEl("path", { class: "carrot-sweat", d: "M0-7C3-2 4 0 4 2A4 4 0 0 1-4 2C-4 0-3-2 0-7Z" }, top) }));
  const crumbs = svgEl("g", { class: "carrot-crumbs" }, el);

  const springs = Object.fromEntries(Object.entries(MOODS.cool).map(([key, value]) => [key, createSpring(value, key === "shades" ? 210 : 260, key === "shades" ? 17 : 20)]));
  const squash = createSpring(0, 380, 13), sway = createSpring(0, 90, 6), gazeX = createSpring(-0.6, 300, 30), gazeY = createSpring(0.3, 300, 30);
  let mood = "cool", grown = 1, blinkAt = 1800, last = null, sunk = 0, eaten = 0;
  const now = (key) => springs[key].at;

  function paint(t) {
    const shake = stillMotion() ? 0 : now("shake"), jitter = Math.sin(t / 17) * shake * 1.5, breathe = stillMotion() ? 0 : Math.sin(t / 620) * 0.012;
    const s = squash.at, tall = (1 + breathe - s * 0.16) * grown, wide = (1 - breathe * 0.7 + s * 0.13) * Math.min(1, 0.4 + grown * 0.6);
    all.setAttribute("transform", `translate(${jitter} ${sunk}) scale(${wide} ${tall}) rotate(${now("lean")})`);
    ground.setAttribute("rx", 34 * wide);
    fronds.forEach(({ tilt, el: leaf }, i) => leaf.setAttribute("transform", `translate(${tilt * 0.22} -153) rotate(${tilt + sway.at * (1 + i * 0.25) + Math.sin(t / 700 + i) * 2}) scale(1.08 ${1.12 - s * 0.25})`));
    const blink = t > blinkAt ? Math.min(1, Math.abs((t - blinkAt) / 70 - 1)) : 1;
    if (t > blinkAt + 140) blinkAt = t + 1500 + ((t * 7) % 2600);
    const open = Math.max(0, now("lids") * (mood === "hurt" ? 1 : blink)), closed = open < 0.2;
    for (const { x, white, pupil, shut } of eyes) {
      white.setAttribute("ry", 13 * open);
      white.style.opacity = pupil.style.opacity = closed ? 0 : 1;
      pupil.setAttribute("cx", x + gazeX.at * 6.5);
      pupil.setAttribute("cy", -116 + gazeY.at * 6.5 * Math.min(1, open));
      pupil.setAttribute("r", Math.min(6.4 * now("pupil"), 12 * open));
      const tight = mood === "hurt", d = x < 0 ? 1 : -1;
      shut.setAttribute("d", closed ? (tight ? `M${x - 8 * d}-123L${x + 6 * d}-116 ${x - 8 * d}-109` : `M${x - 10}-114Q${x}-109 ${x + 10}-114`) : "");
    }
    const smile = now("smile"), gape = Math.max(0, now("gape")), y = -87, wobble = Math.sin(t / 45) * shake * 1.2, half = 13 - gape * 3;
    const lift = smile * 5, dip = smile * 8;
    mouth.setAttribute("d", gape > 0.06
      ? `M${-4 - half} ${y - lift * 0.5}Q-4 ${y - dip * 0.2 - gape * 4} ${-4 + half} ${y - lift * 0.5 + wobble}Q${-4 + half * 0.8} ${y + dip * 0.5 + gape * 19} -4 ${y + dip * 0.5 + gape * 19}T${-4 - half} ${y - lift * 0.5}Z`
      : `M${-4 - half} ${y - lift}Q-4 ${y + dip + wobble} ${-4 + half} ${y - lift - (mood === "cool" ? 3 : 0)}`);
    mouth.classList.toggle("is-open", gape > 0.06);
    tongue.setAttribute("cy", y + gape * 14);
    tongue.style.opacity = gape > 0.55 ? 1 : 0;
    for (const { side, el: brow } of brows) {
      const b = now("brow"), cx = -3 + side * 17, high = -136 - Math.max(0, b) * 5 - Math.max(0, open - 1) * 8, inner = -b * 5;
      brow.setAttribute("d", `M${cx - side * 9} ${high + inner}Q${cx} ${high - 3} ${cx + side * 9} ${high - inner}`);
    }
    const g = now("shades"), drop = g >= 0.5 ? lerp(17, 0, (g - 0.5) * 2) : lerp(-44, 17, g * 2);
    glasses.setAttribute("transform", `translate(${lerp(3, 0, g)} ${drop}) rotate(${g < 0.5 ? lerp(-7, -4, g * 2) : lerp(-4, 0, (g - 0.5) * 2)} -4 -116)`);
    for (const { i, el: bead } of sweat) {
      const k = (t / 1100 + i / 3) % 1, wet = Math.max(0, shake - 0.15) * Math.min(1, k * 6) * (1 - k ** 4);
      bead.style.opacity = wet;
      bead.setAttribute("transform", `translate(${[-41, 40, -36][i] + (i === 1 ? 4 : -4) * k} ${lerp(-142, [-104, -112, -88][i], k * k)})`);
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

  const feel = (next) => {
    if (mood === next) return;
    const worse = MOODS[next].shake > MOODS[mood].shake;
    mood = next;
    for (const [key, value] of Object.entries(MOODS[next])) springs[key].to = value;
    if (worse) sway.speed += 130;
  };
  const jolt = (force = 1) => { squash.speed += 9 * force; sway.speed -= 200 * force; };
  const hole = (bits, keep = "") => { for (const { mask, grow } of cuts) for (const [cx, cy, r] of bits) svgEl("circle", { cx, cy, r: r + grow, fill: "#000", class: keep }, mask); };
  const heal = (className) => cuts.forEach(({ mask }) => mask.querySelectorAll(`.${className}`).forEach((it) => it.remove()));

  function spray(x, y, way, many = 12) {
    if (stillMotion()) return;
    const bits = Array.from({ length: many }, (_, i) => ({
      el: svgEl("path", { d: `M-3-2L2-3 3 2-2 3Z`, class: i % 4 ? "" : "is-pale" }, crumbs),
      vx: (way * (18 + ((i * 29) % 46)) + (((i * 13) % 17) - 8)) * 1.2, vy: -(26 + ((i * 37) % 52)), size: 0.7 + ((i * 7) % 5) * 0.28, spin: ((i * 61) % 720) - 360,
    }));
    void tween(760, (_, k) => bits.forEach((bit) => {
      bit.el.setAttribute("transform", `translate(${x + bit.vx * out(k)} ${Math.min(0, y + bit.vy * k * 1.6 + 170 * k * k)}) rotate(${bit.spin * k}) scale(${bit.size})`);
      bit.el.style.opacity = Math.min(1, (1 - k) * 4);
    })).then(() => bits.forEach((bit) => bit.el.remove()));
  }

  let bites = 0;
  return {
    el, feel, jolt,
    get mood() { return mood; },
    look(x, y) { const long = Math.hypot(x, y) || 1, far = Math.min(1, long); gazeX.to = (x / long) * far; gazeY.to = (y / long) * far; },
    // As many bites as the game says; a new one is felt.
    bitten(count) {
      const next = Math.min(MOST, count);
      if (next < bites) { heal("is-bite"); bites = 0; }
      const fresh = next - bites;
      for (; bites < next; bites++) hole(BITES[bites].bits, "is-bite");
      if (fresh > 0) { const { x, y, way } = BITES[next - 1]; spray(x, y, way, 14 + fresh * 4); jolt(1.4); }
      return fresh;
    },
    // The horse helps itself from the bottom up; what is left drops to the ground.
    async eat(step) {
      eaten = step;
      const line = step === 1 ? -52 : -91;
      for (const { mask, grow } of cuts) {
        svgEl("rect", { x: -120, y: line - grow, width: 240, height: 300, fill: "#000", class: "is-eaten" }, mask);
        for (const cx of [-34, -17, 0, 17, 34]) svgEl("circle", { cx, cy: line + (cx % 2 ? 1 : -1), r: 10 + grow, fill: "#000", class: "is-eaten" }, mask);
      }
      const half = step === 1 ? 30 : 43;
      stump.setAttribute("d", `M${-half} ${line - 6}Q${-half * 0.75} ${line - 15} ${-half * 0.5} ${line - 6}T0 ${line - 6}T${half * 0.5} ${line - 6}T${half} ${line - 6}`);
      legs.style.opacity = 0;
      if (step > 1) mouth.style.opacity = tongue.style.opacity = 0;
      spray(20, line, 1, 18);
      spray(-10, line, -1, 10);
      const from = sunk;
      await tween(260, (_, k) => { sunk = lerp(from, -line - 8, k * k); });
      jolt(1.2);
    },
    whole() {
      heal("is-eaten"); heal("is-bite");
      stump.setAttribute("d", "");
      bites = eaten = sunk = 0;
      legs.style.opacity = mouth.style.opacity = "";
    },
    get eaten() { return eaten; },
    // Out of the ground, leaves first.
    async grow() {
      if (stillMotion()) return;
      grown = 0.02;
      await tween(520, (_, k) => { grown = 1 - (1 - k) ** 3; }, { ease: (k) => k });
      grown = 1;
      jolt(1.1);
    },
    hop: () => tween(420, (_, k) => { sunk = -Math.abs(Math.sin(k * TAU)) * 14 * (1 - k * 0.5); }).then(() => { sunk = 0; }),
  };
}

// A white glove. It holds a man from above; `grip` 0 is open, 1 is closed.
export function createGlove(parent, side) {
  const el = svgEl("g", { class: "glove" }, parent), flip = svgEl("g", { transform: `scale(${side} 1)` }, el);
  const shapes = ["glove-line", "glove-fill"].map((name) => {
    const g = svgEl("g", { class: name }, flip);
    svgEl("rect", { x: 8, y: -40, width: 24, height: 15, rx: 5, transform: "rotate(34 20 -30)" }, g);
    svgEl("ellipse", { cx: 5, cy: -14, rx: 18, ry: 16 }, g);
    return { fingers: [-15, -4, 7].map((x) => svgEl("rect", { x: x - 5.5, y: -12, width: 11, rx: 5.5 }, g)), thumb: svgEl("rect", { x: 15, y: -14, width: 10, height: 20, rx: 5 }, g) };
  });
  const creases = svgEl("path", { class: "glove-crease" }, flip);
  return {
    el, x: 0, y: 0, tilt: 0, grip: 0, busy: false,
    paint(scale) {
      el.setAttribute("transform", `translate(${this.x.toFixed(4)} ${this.y.toFixed(4)}) rotate(${this.tilt.toFixed(1)}) scale(${scale.toFixed(5)})`);
      for (const { fingers, thumb } of shapes) {
        fingers.forEach((finger, i) => finger.setAttribute("height", lerp([27, 31, 28][i], [16, 18, 17][i], this.grip)));
        thumb.setAttribute("transform", `rotate(${lerp(-28, 12, this.grip)} 20 -12)`);
      }
      creases.setAttribute("d", `M-9.5-8V${lerp(6, 1, this.grip)}M1.5-8V${lerp(8, 2, this.grip)}`);
    },
  };
}

// A small one, for the squares a horse has its nose on.
export function drawTreat(parent) {
  const el = svgEl("g", { class: "carrot is-treat", transform: "scale(0)" }, parent), tip = svgEl("g", { transform: "rotate(24)" }, el);
  for (const tilt of [-32, 32, 0]) svgEl("path", { class: "carrot-leaf", d: FROND, transform: `translate(${tilt * 0.22} -153) rotate(${tilt}) scale(1.2)` }, tip);
  svgEl("path", { class: "carrot-skin", d: BODY }, tip);
  svgEl("path", { class: "carrot-lines", d: "M-38-116l18 2M36-92l-16 2M-28-64l14 1" }, tip);
  svgEl("path", { class: "carrot-edge", d: BODY }, tip);
  return el;
}
