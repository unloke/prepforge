import "./taken.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { centerOf } from "./position-marks.js";
import { lerp } from "./stage.js";

// The men the visitor has won fly off the board and line up under it.
export function createTaken({ board, line, clock }) {
  const shelf = document.createElement("span");
  shelf.className = "taken";
  line.querySelector(".first-turns").before(shelf);
  // `spotOf(i)` says where the i-th man won is drawn, if not on its square.
  return (chess, spotOf = null) => {
    const won = chess.history({ verbose: true }).filter((move) => move.color === "w" && move.captured), stack = board.board.getBoundingClientRect(), square = stack.width / 8;
    while (shelf.children.length > won.length) shelf.lastChild.remove();
    for (const [i, move] of [...won.entries()].slice(shelf.children.length)) {
      shelf.insertAdjacentHTML("beforeend", html`<span>${pieceSvg(move.captured)}</span>`);
      const man = shelf.lastChild.querySelector(".piece"), slot = man.getBoundingClientRect(), from = spotOf?.(i) || centerOf(move.to), size = square / (slot.width || 1);
      const dx = stack.left + from.x * square - slot.left - slot.width / 2, dy = stack.top + from.y * square - slot.top - slot.height / 2;
      void clock.tween(620, (k, raw) => {
        const lift = Math.sin(Math.PI * raw) * square * 0.8;
        man.style.transform = k < 1 ? `translate(${dx * (1 - k)}px, ${dy * (1 - k) - lift}px) scale(${lerp(size, 1, k)}) rotate(${-40 * (1 - k) * Math.sin(Math.PI * raw)}deg)` : "";
      });
    }
  };
}
