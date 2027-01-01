// Generated moves fade into the tree once: the mark comes off when its animation
// ends, or at once under reduced motion, so no later paint replays it.
export function finishPreviewEntrance(container, preview) {
  const motionPref = globalThis.document?.documentElement?.dataset?.motion;
  const reduced = motionPref === "reduce" || (motionPref !== "normal" && Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
  for (const el of container.querySelectorAll(".is-preview-entering")) {
    const node = preview?.node(el.dataset.nodeId);
    if (node) node.previewEntering = false;
    if (reduced) el.classList.remove("is-preview-entering");
    else el.addEventListener("animationend", () => el.classList.remove("is-preview-entering"), { once: true });
  }
}
