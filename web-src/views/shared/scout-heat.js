import "./scout-concepts.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { seeded } from "./concept-stage.js";
import { centerOf } from "./position-marks.js";
import { PLAYERS } from "./scout-piles.js";
import { inOut, lerp, stillMotion, svgEl } from "./stage.js";

// Prototype (?demo=scout-heat): Scout's idea as a player's fingerprint on the
// board. Each of a sample player's games drops its Black moves onto the squares
// they went to; the squares warm as the games pile up, until the setup they
// always aim for stands out. The names under the board switch player.

const LINES = [
  [["e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6", 5], ["e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6", 3], ["e4 e6 d4 d5 Nc3 Nf6", 2]],
  [["e4 e5 Nf3 Nc6 Bc4 Bc5", 5], ["e4 e5 Nf3 Nc6 Bb5 a6", 3], ["e4 c6 d4 d5 Nc3 dxe4", 2]],
  [["e4 d6 d4 Nf6 Nc3 g6 f4 Bg7", 4], ["e4 e6 d4 d5 e5 c5", 3], ["e4 g6 d4 Bg7 Nc3 d6", 2]],
];
const GAMES = 36;

export function mountShow({ board, clock, stack, line, title }) {
  const heat = document.createElement("div"), dots = svgEl("svg", { class: "heat-dots", viewBox: "0 0 8 8", "aria-hidden": "true" });
  heat.className = "heat";
  heat.innerHTML = html`${Array.from({ length: 64 }, (_, i) => html`<span class="heat-cell" style="--x:${i % 8};--y:${Math.floor(i / 8)}"></span>`)}`;
  stack.append(heat, dots);
  line.querySelector(".first-turns").insertAdjacentHTML("beforebegin", html`<span class="heat-who" role="group" aria-label="Sample player">${PLAYERS.map((player, i) => html`<button type="button" class="heat-tag" data-who="${i}" aria-pressed="${i === 0}">${player.name}</button>`)}</span>`);
  let who = 0, run = 0;
  line.querySelector(".heat-who").addEventListener("click", (event) => {
    const i = event.target.closest("[data-who]")?.dataset.who;
    if (i != null && Number(i) !== who) { who = Number(i); void fill(); }
  });

  const cellAt = (square) => heat.children[(8 - Number(square[1])) * 8 + "abcdefgh".indexOf(square[0])];

  async function fill() {
    const mine = ++run, rand = seeded(17 + who), lines = LINES[who], total = lines.reduce((a, [, w]) => a + w, 0);
    for (const tag of line.querySelectorAll(".heat-tag")) tag.setAttribute("aria-pressed", String(Number(tag.dataset.who) === who));
    const counts = new Map(), cells = [...heat.children];
    for (const cell of cells) cell.style.setProperty("--heat", 0);
    dots.innerHTML = "";
    // An empty board: the squares fill as the games come in.
    board.setPosition({ fen: "8/8/8/8/8/8/8/8 w - - 0 1", back: true });
    board.setBranchArrows([]);
    title(`${PLAYERS[who].name}: where their pieces go`);
    let most = 1;
    for (let g = 0; g < GAMES; g++) {
      if (mine !== run) return;
      let r = rand() * total, k = 0;
      while ((r -= lines[k][1]) > 0) k++;
      const chess = new Chess(), squares = [];
      for (const san of lines[k][0].split(" ")) { const move = chess.move(san); if (move.color === "b") squares.push(move.to); }
      for (const square of squares) { counts.set(square, (counts.get(square) || 0) + 1); most = Math.max(most, counts.get(square)); }
      if (stillMotion()) continue;
      // Each move falls onto its square.
      const falling = squares.map((square) => ({ el: svgEl("circle", { r: 0.09, class: "heat-dot" }, dots), to: centerOf(square), from: { x: centerOf(square).x + (rand() - 0.5) * 1.5, y: -0.6 } }));
      void clock.tween(520, (k2) => falling.forEach(({ el, to, from }, i) => {
        const t = Math.max(0, Math.min(1, k2 * 1.3 - i * 0.05)), e = inOut(t);
        el.setAttribute("cx", lerp(from.x, to.x, e));
        el.setAttribute("cy", lerp(from.y, to.y, e));
        el.setAttribute("opacity", t < 1 ? 1 : 0);
      })).then(() => { for (const { el } of falling) el.remove(); for (const [square, n] of counts) cellAt(square).style.setProperty("--heat", n / most); });
      await clock.wait(g < 6 ? 260 : 110);
    }
    for (const [square, n] of counts) cellAt(square).style.setProperty("--heat", n / most);
    await clock.wait(700);
    if (mine !== run) return;
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([square]) => square);
    title(`${PLAYERS[who].name} aims for ${top.join(", ")}`);
    // Their usual setup stands on the warm squares: Black's men after their likeliest line.
    const setup = new Chess();
    for (const san of [...lines].sort((a, b) => b[1] - a[1])[0][0].split(" ")) setup.move(san);
    const rows = setup.fen().split(" ")[0].split("/").map((row) => row.replace(/\d/g, (d) => ".".repeat(Number(d))).replace(/[PNBRQK]/g, ".").replace(/\.+/g, (dots) => String(dots.length)));
    board.setPosition({ fen: `${rows.join("/")} w - - 0 1` });
    for (const square of top) cellAt(square).classList.add("is-top");
    void clock.wait(4000).then(() => { if (mine === run) for (const square of top) cellAt(square).classList.remove("is-top"); });
  }

  void fill();
  return { play() {}, undo() {}, again() {} };
}
