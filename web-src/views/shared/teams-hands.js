import { gap } from "./teams-plan.js";
import { TAU, lerp, svgEl, stillMotion } from "./stage.js";

// The five pointers and how they move. `scale` gives a square's width in pixels.
export const handScale = (square) => Math.max(1, Math.min(1.25, square / 72));
export const TEAM = ["Mia", "Kai", "Noor", "Leo", "Ana"];
const POINTER = "M0 0L5.6 17.2 8.7 10 15.9 6.9Z";

export function createTeam({ scene, defs, clock, scale }) {
  const { tween, wait } = clock;
  const team = TEAM.map((name, i) => {
    // Seat the outer group immediately. The entrance is local to the pointer,
    // so a resize or a move during the stagger never races a trip to its seat.
    const el = svgEl("g", {}, scene);
    const tip = svgEl("g", { class: `studio-hand who-${i}` }, el);
    if (!stillMotion()) {
      tip.style.opacity = 0;
      void wait(100 + i * 75).then(() => tween(360, (_, raw) => {
        const left = (1 - raw) ** 3;
        tip.style.opacity = Math.min(1, raw * 2);
        tip.setAttribute("transform", `translate(0 ${5 * left}) rotate(${(i % 2 ? 6 : -6) * left}) scale(${1 - 0.16 * left})`);
      }));
    }
    const clip = svgEl("clipPath", { id: `studio-tip-${i}` }, defs);
    svgEl("path", { d: POINTER }, clip);
    svgEl("path", { d: POINTER, class: "hand-body" }, tip);
    const ink = svgEl("path", { class: "hand-ink", "clip-path": `url(#studio-tip-${i})` }, tip);
    const flag = svgEl("g", { transform: "translate(13 17)" }, tip);
    svgEl("rect", { width: name.length * 7.2 + 14, height: 20, rx: 6 }, flag);
    svgEl("text", { x: 7, y: 14 }, flag).textContent = name;
    return { el, inkEl: ink, x: 14, y: 3, tilt: 0, press: 0, level: 0, busy: false, seat: i };
  });

  const paintHand = (hand) => {
    const now = performance.now(), { x, y, at } = hand.seen || { x: hand.x, y: hand.y, at: now }, passed = now - at;
    if (!hand.seen || passed > 3) {
      const pace = (d) => (passed > 60 ? 0 : Math.max(-0.02, Math.min(0.02, d / passed || 0)));
      hand.seen = { x: hand.x, y: hand.y, at: now, vx: pace(hand.x - x), vy: pace(hand.y - y) };
    }
    const square = scale();
    const size = handScale(square) / square * (1 - hand.press * 0.16);
    hand.el.setAttribute("transform", `translate(${hand.x.toFixed(3)} ${hand.y.toFixed(3)}) rotate(${hand.tilt.toFixed(1)}) scale(${size.toFixed(5)})`);
  };

  // The two edges of the meniscus rock out of phase as the ink drains.
  // Derive the surface from the level so an interrupted pour stays continuous.
  function fill(hand, level) {
    hand.level = level;
    const y = 17.5 - 18 * level, wave = Math.sin(Math.PI * level);
    const tilt = 3.6 * wave * Math.sin(TAU * level + hand.seat);
    const curl = 4 * wave * Math.cos(TAU * level + hand.seat);
    hand.inkEl.setAttribute("d", `M-1 ${y + tilt} C5 ${y - curl} 9 ${y + curl} 17 ${y - tilt} V19 H-1Z`);
    hand.inkEl.setAttribute("opacity", Math.min(1, level * 2));
  }

  function dip(hand, ink, signal) {
    hand.stopDrain?.();
    hand.stopDrain = null;
    hand.inkEl.setAttribute("class", `hand-ink ink-${ink}`);
    return tween(280, (k) => fill(hand, k), { signal });
  }

  // Runs independently of the trip home. A new errand can cut the hold short.
  const drain = (hand, hold = 0) => {
    if (!hand.level || (hold && hand.stopDrain)) return;
    hand.stopDrain?.();
    const from = hand.level;
    let start;
    hand.stopDrain = clock.every((at) => {
      start ??= at + hold;
      const still = stillMotion();
      if (at < start && !still) return true;
      const remaining = still ? 0 : Math.max(0, from - (at - start) / 960);
      fill(hand, remaining);
      return remaining > 0;
    });
  };

  // Hands travel on an arc and lean into it. Called elsewhere on the way, a hand
  // turns with the speed it has, and the errand it was on is over.
  async function go(hand, to, { signal, ms = 240 + 85 * gap(hand, to), arc = 0.14 } = {}) {
    const trip = hand.trip = (hand.trip || 0) + 1; // a newer errand takes the hand over
    const { x, y, tilt, seen } = hand, from = { x, y }, { vx, vy } = seen && performance.now() - seen.at < 60 ? seen : { vx: 0, vy: 0 }, side = hand.seat % 2 ? 1 : -1, bow = Math.min(0.9, gap(from, to) * arc) * side;
    const long = gap(from, to) || 1, nx = -(to.y - from.y) / long, ny = (to.x - from.x) / long;
    const span = Math.min(860, ms);
    await tween(span, (k, raw) => {
      if (hand.trip !== trip) return;
      const lift = Math.sin(Math.PI * k) * bow, slide = raw * span * (1 - raw) ** 2;
      hand.x = lerp(from.x, to.x, k) + nx * lift + vx * slide;
      hand.y = lerp(from.y, to.y, k) + ny * lift + vy * slide;
      hand.tilt = tilt * (1 - raw) ** 2 + Math.sin(Math.PI * raw) * Math.max(-14, Math.min(14, (to.x - from.x) * 4));
      paintHand(hand);
    }, { signal });
    if (hand.trip !== trip) throw new DOMException("Called elsewhere", "AbortError");
  }
  const press = (hand, on, signal) => {
    const { press: from } = hand;
    return tween(on ? 70 : 90, (k) => { hand.press = lerp(from, Number(on), k); paintHand(hand); }, { signal });
  };

  // The five start back from what they see.
  const flinch = (spot) => team.forEach((hand, i) => {
    if (hand.busy || stillMotion()) return;
    const { x, y, trip } = hand, long = gap(hand, spot) || 1;
    void wait(i * 45).then(() => tween(520, (_, raw) => {
      if (hand.trip !== trip || hand.busy) return;
      const k = Math.sin(Math.PI * Math.min(1, raw * 1.4) ** 0.5) * 0.45;
      Object.assign(hand, { x: x + ((x - spot.x) / long) * k, y: y + ((y - spot.y) / long) * k, tilt: 16 * k });
      paintHand(hand);
    }));
  });
  return { team, paintHand, dip, drain, go, press, flinch };
}
