import "./position-thumbnail.css";
import { html } from "../../html.js";

export function positionThumbnail(fen, orientation, renderers, lastMove = "") {
  if (!renderers) return "";
  const pieces = renderers.parseFenBoard(fen), squares = [];
  const ranks = orientation === "black" ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const files = orientation === "black" ? "hgfedcba" : "abcdefgh";
  for (const rank of ranks) for (const file of files) {
    const square = `${file}${rank}`, piece = pieces[square];
    squares.push(html`<span class="${(rank + "abcdefgh".indexOf(file)) % 2 === 1 ? "dark" : "light"}${lastMove && (lastMove.slice(0, 2) === square || lastMove.slice(2, 4) === square) ? " last" : ""}">${piece ? renderers.pieceSvg(piece) : ""}</span>`);
  }
  return html`<div class="position-thumbnail" aria-hidden="true">${squares}</div>`;
}
