import "./games-own.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { localBoardInfo } from "../../chess-local.js";
import { positionOf, openingBook } from "../../opening-start.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { pickReply, repliesTo } from "./position-marks.js";
import { answersTo } from "./sparring.js";
import { createTaken } from "./taken.js";

// Prototype (?demo=games-own): Games' first screen as the visitor's own game.
// They play, the other side answers, and every move lands on the reel under the
// board. The moves the opening book knows are grey; the first one it does not
// know gets a flag, and for a moment the board shows where the book went.
// Pointing at the reel shows the game as it stood then.

const SPAN = 30; // plies the reel holds before it grows

export function mountShow({ board, clock, line, tell }) {
  const finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  line.insertAdjacentHTML("beforebegin", html`<div class="own-reel" role="group" aria-label="Your game"><span class="own-hint">Your moves go here</span></div>`);
  line.insertAdjacentHTML("beforeend", html`<span class="reel-by own-by"></span>`);
  const reel = line.previousElementSibling, by = line.querySelector(".own-by");
  let chess = new Chess(), left = null, ticket = 0, looking = null; // left: the ply that left the book
  let known = null, shownBook = []; // the book's move where the game left it, shown until the next move
  const book = () => (known ||= new Set(openingBook().entries.flatMap(({ at }) => at)));

  function paintReel() {
    const plies = chess.history().length, span = Math.max(SPAN, plies + 4);
    reel.style.setProperty("--span", span);
    reel.innerHTML = plies ? html`${chess.history().map((san, i) => html`<button type="button" class="own-ply${left !== null && i >= left ? " is-off" : ""}${i === left ? " is-left" : ""}${i % 2 ? " is-black" : ""}${looking === i ? " is-looking" : ""}" style="--i:${i}" data-ply="${i}" aria-label="${(i >> 1) + 1}${i % 2 ? "…" : "."} ${san}"></button>`)}${left !== null ? html`<span class="own-flag" style="--i:${left}"></span>` : ""}` : html`<span class="own-hint">Your moves go here</span>`;
  }

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    paintReel();
    board.setBranchArrows(shownBook);
    by.textContent = left === null ? (chess.history().length ? "In the book" : "") : `Left the book at move ${(left >> 1) + 1}`;
    by.classList.toggle("is-yours", left !== null);
    if (chess.isCheckmate()) void finale.mate(chess, { won: chess.turn() === "b" }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }

  // A move joins the game; the first one off the book is marked.
  function apply(uci) {
    const before = chess.fen(), move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (left === null && !book().has(positionOf(chess.fen()))) {
      left = chess.history().length - 1;
      const went = repliesTo(before, 2).map(({ uci: it }) => it).filter((it) => it !== uci && book().has(positionOf(new Chess(before).move({ from: it.slice(0, 2), to: it.slice(2, 4), promotion: it[4] }).after)));
      shownBook = went.slice(0, 1);
    }
    return move;
  }

  async function play(uci) {
    if (looking !== null) return;
    const mine = ++ticket;
    shownBook = [];
    apply(uci);
    show(uci);
    if (chess.isGameOver()) return;
    await clock.wait(380);
    const replies = await answersTo(chess.fen());
    if (mine !== ticket || chess.turn() !== "b") return;
    const reply = pickReply(replies).uci;
    const leftBefore = left;
    apply(reply);
    if (leftBefore === null && left !== null) shownBook = [];
    show(reply, { carried: true });
  }

  // Pointing at a move on the reel shows the game as it stood after it.
  function look(ply) {
    if (ply === looking) return;
    looking = ply;
    if (ply === null) return show(chess.history({ verbose: true }).at(-1)?.lan?.slice(0, 4) || null);
    const then = new Chess(), moves = chess.history({ verbose: true });
    for (const move of moves.slice(0, ply + 1)) then.move(move.san);
    board.setPosition({ fen: then.fen(), lastMove: moves[ply].from + moves[ply].to, back: true, legalMoves: [] });
    tell(then);
    paintReel();
  }
  reel.addEventListener("pointerover", (event) => { const ply = event.target.closest("[data-ply]")?.dataset.ply; if (ply != null) look(Number(ply)); });
  reel.addEventListener("pointerleave", () => look(null));
  reel.addEventListener("click", (event) => { const ply = event.target.closest("[data-ply]")?.dataset.ply; if (ply != null) look(looking === Number(ply) ? null : Number(ply)); });
  board.board.addEventListener("pointerdown", () => { if (looking !== null) look(null); }, true);

  function rewind(plies) {
    ticket += 1;
    looking = null;
    board.setBranchArrows([]);
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      if (left !== null && chess.history().length <= left) left = null;
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
    });
  }

  show();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
