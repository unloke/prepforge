import "./concept-stage.css";
import { svgEl } from "./stage.js";

// Prototype (review branch only): a page's idea drawn where its board stands.
// The board is under it; `away()` lets the board through, `back()` covers it again.
export function createConcept(stack, kind) {
  const el = document.createElement("div");
  el.className = `concept concept-${kind}`;
  const svg = svgEl("svg", { class: "concept-svg", viewBox: "0 0 100 100", role: "img" });
  el.append(svg);
  stack.append(el);
  return {
    el, svg,
    away() { el.classList.add("is-away"); },
    back() { el.classList.remove("is-away"); },
    get here() { return !el.classList.contains("is-away"); },
  };
}

// The same random numbers every visit, so the picture is always the same one.
export function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
