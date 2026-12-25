import { svgEl } from "../views/shared/stage.js";
import { follow } from "./follow.js";

// Holding the left button on the board charges a ring beside the pointer, and
// the marks fade as it fills. Full, it bursts and they are cleared; let go or
// moved away before that, it runs empty and they come back.

const WAIT_MS = 150, FILL_MS = 650, EMPTY_MS = 180, SLIP = 10;

export function holdToClear(event, overlay, clear) {
  let dial = null, line = null, held = true, waited = 0, full = 0, last = null;
  const letGo = () => { held = false; off(); };
  const off = follow({
    pointerup: letGo, pointercancel: letGo, blur: letGo, wheel: letGo, keydown: letGo,
    pointermove: (e) => { if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > SLIP) letGo(); },
  });
  const frame = (now) => {
    const passed = now - (last ?? now);
    last = now;
    waited += passed;
    if (waited < WAIT_MS) { if (held) requestAnimationFrame(frame); return; } // a click is not a hold
    if (!dial) {
      dial = svgEl("svg", { class: `hold-dial${event.pointerType === "touch" ? " is-touch" : ""}`, viewBox: "0 0 28 28", "aria-hidden": "true" }, document.body);
      dial.style.left = `${event.clientX}px`;
      dial.style.top = `${event.clientY}px`;
      line = svgEl("circle", { cx: 14, cy: 14, r: 11, pathLength: 1 }, dial);
    }
    full = Math.max(0, Math.min(1, full + passed / (held ? FILL_MS : -EMPTY_MS)));
    line.setAttribute("stroke-dasharray", `${full} 2`);
    overlay.style.opacity = full ? `calc(var(--board-arrow-opacity) * ${1 - 0.6 * full})` : "";
    if (full < 1 && (held || full > 0)) { requestAnimationFrame(frame); return; }
    off();
    if (full < 1) { dial.remove(); return; }
    dial.classList.add("is-full");
    setTimeout(() => dial.remove(), 260);
    const dim = getComputedStyle(overlay).opacity;
    clear();
    overlay.style.opacity = "";
    overlay.animate([{ opacity: dim }, {}], { duration: 260, easing: "ease-in" });
  };
  requestAnimationFrame(frame);
}
