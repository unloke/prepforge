import { createSpring, stillMotion, svgEl } from "../views/shared/stage.js";

// Choosing a color, the same for the player and for the five on Teams' first
// screen. Four drops fan out around the tip. The one under the pointer swells
// and its ink runs into the mark; away from it, the ink runs back out. In the
// overlay's 0..100 units.

const INKS = ["g", "r", "b", "y"];
const DROP = "M0 2.5C-1.9 2.5-2.5 1-2.5 0-2.5-1.5-.75-2.5 0-4.25.75-2.5 2.5-1.5 2.5 0 2.5 1 1.9 2.5 0 2.5Z";
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function createPalette({ every }, layer, at) {
  // Kept whole beside the board's edges, which would cut it off.
  const home = { x: Math.max(15, Math.min(85, at.x)), y: at.y }, up = at.y < 18.5 ? 1 : -1;
  const drops = INKS.map((ink, i) => {
    const angle = Math.PI * (0.14 + 0.24 * i);
    return {
      ink, el: svgEl("path", { class: `ink-drop brush-${ink}`, d: DROP }, layer), way: createSpring(0, 360, 25), size: createSpring(0, 520, 27),
      x: home.x - Math.cos(angle) * 11.5, y: home.y + up * Math.sin(angle) * 11.5,
    };
  });
  let last = null, age = 0, over = null, open = true;
  every((now) => {
    const passed = now - (last ?? now);
    last = now;
    age += passed;
    const resting = drops.map((drop, i) => {
      const out = open && (stillMotion() || age > i * 28);
      drop.way.to = out ? 1 : 0;
      drop.size.to = !out ? 0 : drop.ink === over ? 1.55 : over ? 0.8 : 1;
      const still = [drop.way.step(passed), drop.size.step(passed)].every(Boolean), k = drop.way.at;
      drop.el.setAttribute("transform", `translate(${at.x + (drop.x - at.x) * k} ${at.y + (drop.y - at.y) * k}) rotate(${(up < 0 ? 0 : 180) + (1 - k) * 60}) scale(${Math.max(0, drop.size.at)})`);
      return still;
    });
    if (open || !resting.every(Boolean)) return true;
    for (const { el } of drops) el.remove();
    return false;
  });
  return {
    at,
    drop: (ink) => drops.find((drop) => drop.ink === ink),
    // The drop within reach; the one already swollen holds on a little longer.
    under: (spot) => drops.filter((drop) => open && drop.way.at > 0.5 && gap(drop, spot) < (drop.ink === over ? 5.8 : 4.6)).sort((a, b) => gap(a, spot) - gap(b, spot))[0] || null,
    over: (ink) => {
      if (ink && ink !== over) layer.append(drops.find((drop) => drop.ink === ink).el); // in front of its neighbors
      over = ink;
    },
    close: () => { open = false; },
  };
}

let sheets = 0;
// A mark's color. New ink runs over it from where it is poured and, until
// `keep`, can run back; the mark may move and change shape all the while.
export function createCoat(layer, ink) {
  const group = svgEl("g", {}, layer);
  let pours = [];
  const sheet = (color, clip) => {
    const el = svgEl("g", { class: `annot-ink annot-user brush-${color.toLowerCase()}`, ...(clip && { "clip-path": `url(#${clip})` }) }, group), paths = [];
    return { el, draw: (shapes) => shapes.forEach((d, i) => (paths[i] ||= svgEl("path", {}, el)).setAttribute("d", d)) };
  };
  let base = { ink, ...sheet(ink) };
  const coat = {
    el: group,
    get ink() { return pours.findLast(({ on }) => on)?.ink || base.ink; },
    // `reach` is how far the ink has to run to cover the whole mark.
    pour(color, { x, y }, reach) {
      coat.drain();
      if (color === base.ink) return;
      const same = pours.find((pour) => pour.ink === color);
      if (same) { same.on = true; return; }
      const id = `ink-sheet-${++sheets}`, clip = svgEl("clipPath", { id }, group);
      pours.push({ ink: color, on: true, k: 0, ms: 230 + 2.6 * reach, reach, clip, round: svgEl("circle", { cx: x, cy: y, r: 0 }, clip), ...sheet(color, id) });
    },
    drain: () => { for (const pour of pours) if (!pour.kept) pour.on = false; },
    keep: () => { for (const pour of pours) pour.kept = pour.on; },
    // Draws the mark's shapes and lets the ink run on; true once it has settled.
    paint(shapes, passed) {
      base.draw(shapes);
      for (const pour of pours) {
        pour.k = stillMotion() ? Number(pour.on) : Math.max(0, Math.min(1, pour.k + (pour.on ? 1 : -1.7) * passed / pour.ms));
        pour.round.setAttribute("r", pour.reach * (1 - (1 - pour.k) ** 1.7));
        pour.draw(shapes);
        if (pour.kept && pour.k === 1) {
          base.el.remove();
          pour.el.removeAttribute("clip-path");
          pour.clip.remove();
          base = pour;
        } else if (!pour.on && !pour.k) {
          pour.el.remove();
          pour.clip.remove();
        }
      }
      pours = pours.filter((pour) => pour !== base && (pour.on || pour.k));
      return pours.every((pour) => pour.k === 1);
    },
    fade: (to) => { group.style.opacity = to; },
    remove: () => group.remove(),
  };
  return coat;
}
export const reachOf = (at, ...ends) => Math.max(...ends.map((end) => gap(at, end))) + 8;
