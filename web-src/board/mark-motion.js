// Marks belong to a position, so they travel with it: when the board changes,
// a mark that is no longer drawn fades out while the pieces slide, and a new one
// draws in as they land. A mark that stays put is left alone. Every board gets
// this (Analyze key moves, Repertoire branches, Train hints, engine lines) from
// the one renderer, so no caller has to clear or time its own arrows.
const MARK_SELECTOR = ".annot-arrow, .annot-circle";
const markSig = (el) => `${el.getAttribute("class")}|${el.getAttribute("d") || `${el.getAttribute("cx")},${el.getAttribute("cy")}`}`;

export function snapshotOverlay(overlay) {
  const map = new Map();
  overlay.querySelectorAll?.(MARK_SELECTOR).forEach((el) => {
    if (!el.classList.contains("is-leaving")) map.set(markSig(el), el);
  });
  return map;
}

// `userLeaves`: a player's mark that is gone went with its position; otherwise
// the layer that moves their marks shows what became of it.
export function settleOverlay(overlay, before, { userLeaves = true } = {}) {
  if (!overlay.querySelectorAll || prefersReducedMarks()) return;
  const now = globalThis.performance?.now?.() ?? 0;
  const landing = Math.max(0, Number(overlay.dataset?.settleAt || 0) - now);
  const seen = new Set();
  overlay.querySelectorAll(MARK_SELECTOR).forEach((el) => {
    const sig = markSig(el);
    seen.add(sig);
    if (before.has(sig) || el.classList.contains("annot-user") || el.classList.contains("is-preview")) return;
    el.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160, delay: landing, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" });
  });
  before.forEach((el, sig) => {
    if (!userLeaves && el.classList.contains("annot-user")) return;
    if (seen.has(sig) || el.classList.contains("is-preview") || el.classList.contains("is-erasing")) return;
    el.classList.add("is-leaving");
    overlay.insertBefore(el, overlay.firstChild);
    const anim = el.animate?.([{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], { duration: Math.max(120, landing), easing: "ease-out", fill: "forwards" });
    if (anim) anim.onfinish = () => el.remove();
    else el.remove();
  });
}

function prefersReducedMarks() {
  const motionPref = globalThis.document?.documentElement?.dataset?.motion;
  if (motionPref === "reduce") return true;
  if (motionPref === "normal") return false;
  return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}
