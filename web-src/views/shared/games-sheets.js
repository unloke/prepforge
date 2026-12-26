import "./games-concepts.css";
import { Chess } from "chess.js";
import { createConcept } from "./concept-stage.js";
import { PREP, sampleGames } from "./games-threads.js";
import { out, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=games-sheets): Games' idea as a pile of scoresheets. The prep
// is the top row; sample games come in under it, each with the move where it
// left marked by a highlighter. Lined up, the marks gather in one column, and
// that column lights up. Pressing a column shows its position on the board.

const ROWS = 10, PLIES = 10;

export function mountShow({ board, clock, stack, title }) {
  const stage = createConcept(stack, "sheets"), { svg } = stage;
  const games = sampleGames(ROWS, 11).map((game) => ({ ...game, ply: Math.min(PLIES - 1, game.ply) }));
  const left = 15, cell = (100 - left - 3) / PLIES, top = 12, rowH = 7.4, x = (ply) => left + ply * cell;
  title("Ten games, one prep");
  const band = svgEl("rect", { class: "sheet-band", x: 0, y: top - 6, width: cell, height: rowH * (ROWS + 1) + 4, rx: 1, opacity: 0 }, svg);
  const head = svgEl("g", { class: "sheet sheet-prep" }, svg);
  svgEl("text", { x: 3, y: top, class: "sheet-who serif" }, head).textContent = "Prep";
  PREP.slice(0, PLIES).forEach((san, ply) => {
    const g = svgEl("g", { class: "sheet-col hit", tabindex: 0, role: "button", "aria-label": san }, head);
    svgEl("rect", { x: x(ply) + 0.3, y: top - 4.6, width: cell - 0.6, height: 6.4, rx: 0.8, class: "sheet-cell is-prep" }, g);
    svgEl("text", { x: x(ply) + cell / 2, y: top, "text-anchor": "middle", class: "sheet-san" }, g).textContent = san;
    g.addEventListener("click", () => openAt(ply));
  });
  const counts = Array(PLIES).fill(0);
  const sheets = games.map((game, j) => {
    const y = top + rowH * (j + 1), g = svgEl("g", { class: "sheet", opacity: 0 }, svg);
    svgEl("rect", { x: 1.5, y: y - 5, width: 97, height: rowH - 0.8, rx: 1, class: "sheet-paper" }, g);
    svgEl("text", { x: 3, y, class: "sheet-who" }, g).textContent = `Game ${j + 1}`;
    const mark = svgEl("rect", { x: x(game.ply) + 0.5, y: y - 3.9, width: 0, height: 5, rx: 0.6, class: "sheet-mark" }, g);
    for (let ply = 0; ply < PLIES; ply++) {
      const san = ply < game.ply ? PREP[ply] : ply === game.ply ? game.played : "…";
      svgEl("text", { x: x(ply) + cell / 2, y, "text-anchor": "middle", class: `sheet-san${ply > game.ply ? " is-after" : ""}${ply === game.ply ? " is-left" : ""}` }, g).textContent = san;
    }
    return { g, mark, game };
  });
  const note = svgEl("text", { x: 50, y: top + rowH * (ROWS + 1) + 4.5, "text-anchor": "middle", class: "sheet-note serif", opacity: 0 }, svg);

  function openAt(ply) {
    const chess = new Chess();
    for (const san of PREP.slice(0, ply)) chess.move(san);
    const prep = chess.move(PREP[ply]);
    chess.undo();
    stage.away();
    board.setPosition({ fen: chess.fen(), back: true });
    board.setBranchArrows([prep.from + prep.to], prep.from + prep.to);
    title(`Move ${(ply >> 1) + 1}: the prep plays ${PREP[ply]}`);
  }
  board.board.addEventListener("pointerdown", () => { if (!stage.here) { board.setBranchArrows([]); stage.back(); title("Ten games, one prep"); } });

  (async () => {
    for (const [j, sheet] of sheets.entries()) {
      if (!stillMotion()) await clock.wait(j ? 260 : 500);
      sheet.g.setAttribute("opacity", 1);
      if (!stillMotion()) await clock.tween(320, (k) => { sheet.g.setAttribute("transform", `translate(${(1 - out(k)) * 30} 0)`); sheet.g.setAttribute("opacity", k); });
      counts[sheet.game.ply] += 1;
      // The highlighter goes over the move where this game left.
      if (stillMotion()) sheet.mark.setAttribute("width", cell - 1);
      else void clock.tween(260, (k) => sheet.mark.setAttribute("width", (cell - 1) * out(k)));
    }
    if (!stillMotion()) await clock.wait(700);
    const most = counts.indexOf(Math.max(...counts));
    band.setAttribute("x", x(most));
    note.textContent = `${counts[most]} of ${ROWS} left at move ${(most >> 1) + 1}`;
    if (stillMotion()) { band.setAttribute("opacity", 1); note.setAttribute("opacity", 1); return; }
    await clock.tween(500, (k) => { band.setAttribute("opacity", k); note.setAttribute("opacity", k); });
  })();
  return { play() {}, undo() {}, again() {} };
}
