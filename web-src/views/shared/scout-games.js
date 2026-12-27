import "./games-reel.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { MOVE, boardTranslate, menOf, spotAt } from "./men.js";
import { centerOf } from "./position-marks.js";
import { curve, inOut, ribbon, svgEl } from "./stage.js";

// An old game as Scout's opponent left it: its men, and the way its queen went.
export const gameOf = (moves) => {
  const { men, fens } = menOf(moves), queen = men.find(({ start }) => start === "d8");
  return { moves, men, queen, fen: fens.at(-1), long: fens.length - 1, came: queen.stops[0] };
};
// The ink its queen has left by a time in the game, and a cross where it fell.
function trailOf({ queen }, time = Infinity, lean = 0) {
  let from = centerOf(queen.start), d = "";
  queen.stops.forEach(({ ply, square }, i) => {
    const to = centerOf(square), k = inOut(Math.max(0, Math.min(1, (time - ply) / MOVE)));
    if (k > 0.02) d += ribbon(curve(from, to, lean + (i % 2 ? 0.05 : -0.05) * (i > 0), 14, k), (at) => 0.15 + 0.05 * Math.sin(at * 9 + i) - 0.05 * at);
    if (k > 0.98) d += `M${to.x - 0.13} ${to.y}a.13 .13 0 1 0 .26 0a.13 .13 0 1 0-.26 0Z`;
    from = to;
  });
  const fell = queen.fell !== null && time > queen.fell + MOVE * 0.7;
  return { d, end: fell ? [[-1, -1], [1, -1]].map(([x, y]) => ribbon(curve({ x: from.x + x * 0.3, y: from.y + y * 0.3 }, { x: from.x - x * 0.3, y: from.y - y * 0.3 }, 0.06, 8), () => 0.15)).join("") : "", at: from };
}
export function createTrail(parent, lean) {
  const el = svgEl("g", { class: "queen-trail" }, parent), line = svgEl("path", {}, el), fell = svgEl("path", { class: "fell" }, el);
  return { el, draw(game, time) { const { d, end } = trailOf(game, time, lean); line.setAttribute("d", d); fell.setAttribute("d", end); } };
}

// Runs a game over the board, in place of the men on it.
export function createReel(stack) {
  const el = document.createElement("div");
  el.className = "reel-men";
  return {
    lay({ men }) {
      el.innerHTML = html`${men.map(({ piece }) => html`<span class="reel-man">${pieceSvg(piece)}</span>`)}`;
      stack.append(el);
      stack.classList.add("is-walking");
    },
    at({ men }, time) {
      men.forEach((man, i) => {
        const { x, y, moving, fallen } = spotAt(man, time), { style } = el.children[i];
        style.transform = `${boardTranslate(x, y)} scale(${(1 + (moving ? 0.1 : 0)) * (1 - 0.4 * fallen)})`;
        style.zIndex = moving ? 2 : 1;
        style.opacity = 1 - fallen;
      });
    },
    lift() { el.remove(); stack.classList.remove("is-walking"); },
  };
}
