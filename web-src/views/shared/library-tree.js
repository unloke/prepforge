import "./library-concepts.css";
import { createConcept } from "./concept-stage.js";
import { createClock, out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=library-tree): the Library as a tree that has to be kept
// green. Each named opening is a bough, each of its lines a leaf. Days pass on
// their own; a leaf nobody looks at fades from mastered to due, and the bough
// reviewed that day comes back green while the streak goes up by one. A bough
// pressed opens its opening on the board.

const DAY_MS = 1250, DAYS = 14;
const STATES = ["new", "learning", "mastered"]; // the Library's own colors (--k-*)

export function mountTree({ stack, openings, onPick }) {
  const stage = createConcept(stack, "tree"), clock = createClock(stack);
  const { svg } = stage;
  let run = 0;

  function paint() {
    const mine = ++run;
    svg.innerHTML = "";
    const trunk = svgEl("path", { class: "tree-wood", d: "M50 99 C50 90 49.4 80 50 68" }, svg);
    const head = svgEl("g", { class: "tree-head" }, svg);
    const day = svgEl("text", { x: 5, y: 8, class: "tree-day serif" }, head);
    // Only the bough being looked at, or reviewed that day, says its name.
    const caption = svgEl("text", { x: 5, y: 14, class: "tree-caption" }, head);
    const streak = svgEl("g", { class: "tree-streak", transform: "translate(86 8)" }, head);
    svgEl("path", { class: "tree-flame", d: "M-1.6 0.8c0-2.6 2-3.4 1.6-6.2 2.6 1.6 4 4 3.3 6.4.8-.5 1.1-1.3 1.2-2.2 1.2 1.2 1.6 2.6 1.2 4-.5 1.7-2 2.8-3.7 2.8s-3.6-1.4-3.6-4.8Z" }, streak);
    const count = svgEl("text", { x: 7, y: 0.8, class: "tree-count" }, streak);
    // Boughs fan out over the top of the trunk; leaves cluster at their ends.
    const n = openings.length, boughs = openings.map((opening, i) => {
      const a = (-165 + (150 * (i + 0.5)) / n) * Math.PI / 180, r = 30 + (i % 2) * 7;
      const tip = { x: 50 + Math.cos(a) * r * 1.12, y: 68 + Math.sin(a) * r * 1.05 };
      const g = svgEl("g", { class: "bough hit", "data-bough": i, tabindex: 0, role: "button", "aria-label": opening.name }, svg);
      const mid = { x: 50 + Math.cos(a) * r * 0.45, y: 66 + Math.sin(a) * r * 0.2 };
      const wood = svgEl("path", { class: "tree-wood twig", d: `M50 ${68 + i * 0.2} Q${mid.x} ${mid.y} ${tip.x} ${tip.y}` }, g);
      const length = wood.getTotalLength?.() || 40;
      wood.style.strokeDasharray = `${length}`;
      wood.style.strokeDashoffset = `${length}`;
      wood.style.strokeWidth = `${1 + Math.min(2.2, opening.lines * 0.12)}`;
      const leaves = Array.from({ length: Math.max(3, Math.min(9, opening.lines)) }, (_, k) => {
        const t = k * 2.39996, d = 1.2 + Math.sqrt(k) * 1.9;
        const el = svgEl("circle", { cx: tip.x + Math.cos(t) * d, cy: tip.y + Math.sin(t) * d * 0.85, r: 1.7, class: "leaf is-new" }, g);
        el.style.transform = stillMotion() ? "" : "scale(0)";
        return { el, fresh: 0.1, k };
      });
      // The name stands beyond the leaves, away from the trunk, never off the picture.
      const out_ = { x: Math.cos(a), y: Math.sin(a) }, at = { x: tip.x + out_.x * 12.5, y: tip.y + out_.y * 11 + 1.2 };
      svgEl("circle", { cx: tip.x, cy: tip.y, r: 7.5, class: "bough-hit" }, g);
      const label = svgEl("text", { x: Math.max(3, Math.min(97, at.x)), y: Math.max(14, at.y), "text-anchor": Math.abs(out_.x) < 0.35 ? "middle" : out_.x < 0 ? "start" : "end", class: "bough-name serif" }, g);
      if (out_.x < -0.35) label.setAttribute("x", Math.max(2, at.x - 3));
      if (out_.x > 0.35) label.setAttribute("x", Math.min(98, at.x + 3));
      label.textContent = opening.name;
      g.addEventListener("click", () => onPick(i));
      g.addEventListener("pointerenter", () => { caption.textContent = opening.name; });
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
          void clock.wait(leaf.k * 40).then(() => clock.tween(380, (k) => { leaf.el.style.transform = `scale(${out(k) * (1 + 0.25 * Math.sin(Math.PI * k))})`; }));
        }
      }));
      await clock.wait(900);
      // Days go by. Every leaf fades a little; one bough is reviewed and comes back.
      for (let d = 1; d <= DAYS; d++) {
        if (mine !== run) return;
        showDay(d);
        count.animate?.([{ opacity: 0.2 }, { opacity: 1 }], { duration: 380 });
        for (const b of boughs) for (const leaf of b.leaves) if (leaf.fresh > 0.34) { leaf.fresh = Math.max(0.36, leaf.fresh - 0.05 - ((leaf.k * 7 + d) % 5) * 0.012); tint(leaf); }
        const b = boughs[(d * 5) % boughs.length];
        b.g.classList.add("is-review");
        caption.textContent = `Reviewed ${b.label.textContent}`;
        for (const leaf of b.leaves) {
          void clock.wait(120 + leaf.k * 45).then(() => { leaf.fresh = Math.min(1, leaf.fresh < 0.34 ? 0.6 : 1); tint(leaf); leaf.el.animate?.([{ transform: "scale(1.6)" }, { transform: "scale(1)" }], { duration: 420, easing: "cubic-bezier(.2,1.4,.4,1)" }); });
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
