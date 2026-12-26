import "./library-concepts.css";
import { createConcept } from "./concept-stage.js";
import { createClock, out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=library-tree): the Library as a tree that has to be kept
// green. Each named opening is a bough, each of its lines a leaf. Days pass on
// their own; a leaf nobody looks at fades from mastered to due, and the bough
// reviewed that day comes back green while the streak goes up by one. A bough
// pressed opens its opening on the board.

const DAY_MS = 1250, DAYS = 14;
const STATES = ["due", "learning", "mastered"]; // the Library's own colors (--k-*)

export function mountTree({ stack, openings, onPick }) {
  const stage = createConcept(stack, "tree"), clock = createClock(stack);
  const { svg } = stage;
  let run = 0;

  function paint() {
    const mine = ++run;
    svg.innerHTML = "";
    const trunk = svgEl("path", { class: "tree-wood", d: "M50 99 C50 88 49 80 50 66" }, svg);
    const head = svgEl("g", { class: "tree-head" }, svg);
    const day = svgEl("text", { x: 5, y: 8, class: "tree-day serif" }, head);
    const streak = svgEl("g", { class: "tree-streak", transform: "translate(95 8)" }, head);
    svgEl("path", { class: "tree-flame", d: "M-9 -1.2c0-2.6 2-3.4 1.6-6.2 2.6 1.6 4 4 3.3 6.4.8-.5 1.1-1.3 1.2-2.2 1.2 1.2 1.6 2.6 1.2 4-.5 1.7-2 2.8-3.7 2.8s-3.6-1.4-3.6-4.8Z" }, streak);
    const count = svgEl("text", { x: -1.5, y: 0.8, "text-anchor": "end", class: "tree-count" }, streak);
    // Boughs fan out over the top of the trunk; leaves cluster at their ends.
    const n = openings.length, boughs = openings.map((opening, i) => {
      const a = (-160 + (140 * (i + 0.5)) / n) * Math.PI / 180, r = 36 + (i % 2) * 5;
      const tip = { x: 50 + Math.cos(a) * r, y: 64 + Math.sin(a) * r * 1.05 };
      const g = svgEl("g", { class: "bough hit", "data-bough": i, tabindex: 0, role: "button", "aria-label": opening.name }, svg);
      const mid = { x: 50 + Math.cos(a) * r * 0.45, y: 66 + Math.sin(a) * r * 0.2 };
      const wood = svgEl("path", { class: "tree-wood twig", d: `M50 ${66 + i * 0.2} Q${mid.x} ${mid.y} ${tip.x} ${tip.y}` }, g);
      const length = wood.getTotalLength?.() || 40;
      wood.style.strokeDasharray = `${length}`;
      wood.style.strokeDashoffset = `${length}`;
      wood.style.strokeWidth = `${1 + Math.min(2.2, opening.lines * 0.12)}`;
      const leaves = Array.from({ length: Math.max(3, Math.min(9, opening.lines)) }, (_, k) => {
        const t = k * 2.39996, d = 1.6 + Math.sqrt(k) * 2.2;
        const el = svgEl("circle", { cx: tip.x + Math.cos(t) * d, cy: tip.y + Math.sin(t) * d * 0.85, r: 2.1, class: "leaf is-mastered" }, g);
        el.style.transform = stillMotion() ? "" : "scale(0)";
        return { el, fresh: 1, k };
      });
      const above = tip.y < 30, left = tip.x < 50;
      const label = svgEl("text", { x: tip.x + (left ? -2 : 2), y: tip.y + (above ? -9 : 9), "text-anchor": Math.abs(tip.x - 50) < 8 ? "middle" : left ? "end" : "start", class: "bough-name serif" }, g);
      label.textContent = opening.name;
      g.addEventListener("click", () => onPick(i));
      g.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(i); } });
      return { g, wood, length, leaves, label };
    });
    const showDay = (d) => { day.textContent = d ? `Day ${d}` : ""; count.textContent = d ? String(d) : ""; streak.style.opacity = d ? 1 : 0; };
    const tint = (leaf) => {
      const state = STATES[Math.min(2, Math.floor(leaf.fresh * 3))];
      leaf.el.setAttribute("class", `leaf is-${state}`);
    };
    showDay(0);
    trunk.style.strokeDasharray = trunk.style.strokeDashoffset = "40";

    (async () => {
      if (stillMotion()) {
        trunk.style.strokeDashoffset = "0";
        for (const b of boughs) b.wood.style.strokeDashoffset = "0";
        return showDay(DAYS);
      }
      // The tree grows: trunk, then boughs, then leaves.
      await clock.tween(600, (k) => { trunk.style.strokeDashoffset = String(40 * (1 - k)); });
      await Promise.all(boughs.map(async (b, i) => {
        await clock.wait(i * 90);
        await clock.tween(620, (k) => { b.wood.style.strokeDashoffset = String(b.length * (1 - k)); });
        for (const leaf of b.leaves) {
          leaf.el.style.transformOrigin = `${leaf.el.getAttribute("cx")}px ${leaf.el.getAttribute("cy")}px`;
          void clock.wait(leaf.k * 40).then(() => clock.tween(380, (k) => { leaf.el.style.transform = `scale(${out(k) * (1 + 0.25 * Math.sin(Math.PI * k))})`; }));
        }
      }));
      await clock.wait(900);
      // Days go by. Every leaf fades a little; one bough is reviewed and comes back.
      for (let d = 1; d <= DAYS; d++) {
        if (mine !== run) return;
        showDay(d);
        count.parentElement.animate?.([{ transform: "translate(95px, 8px) scale(1.35)" }, { transform: "translate(95px, 8px) scale(1)" }], { duration: 380, easing: "cubic-bezier(.2,1.4,.4,1)" });
        for (const b of boughs) for (const leaf of b.leaves) { leaf.fresh = Math.max(0.05, leaf.fresh - 0.09 - ((leaf.k * 7 + d) % 5) * 0.025); tint(leaf); }
        const b = boughs[(d * 4) % boughs.length];
        b.g.classList.add("is-review");
        for (const leaf of b.leaves) {
          void clock.wait(120 + leaf.k * 45).then(() => { leaf.fresh = 1; tint(leaf); leaf.el.animate?.([{ transform: "scale(1.6)" }, { transform: "scale(1)" }], { duration: 420, easing: "cubic-bezier(.2,1.4,.4,1)" }); });
        }
        await clock.wait(DAY_MS);
        b.g.classList.remove("is-review");
      }
      await clock.wait(2600);
      if (mine === run && stage.here) paint();
    })();
  }

  paint();
  return {
    stage,
    setOpenings(next) { openings = next; paint(); },
  };
}
