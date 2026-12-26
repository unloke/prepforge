import "./games-ghost.css";
import { Chess } from "chess.js";
import { html, raw } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, pickReply } from "./position-marks.js";
import { answersTo } from "./sparring.js";
import { inOut, lerp, out, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Prototype (?demo=games-ghost): Games' idea while you play. A sample prep
// walks beside the game as a ghost: its next move waits, faint, on the board,
// and each move that keeps to it lights the prep's line under the board. The
// move that leaves it, whoever plays it, tears the ghost away, forks the line
// and plants a flag: that is the moment Games finds in every game.

const PREP = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5", "c2c3", "g8f6", "d2d4", "e5d4", "c3d4", "c5b4", "c1d2"];

export function mountShow({ board, clock, stack, line, tell }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const fx = svgEl("svg", { class: "ghost-fx", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const ghosts = document.createElement("div");
  ghosts.className = "ghosts";
  stack.append(fx, ghosts);
  stack.insertAdjacentHTML("beforeend", html`<div class="ghost-note" hidden></div>`);
  const note = stack.querySelector(".ghost-note");
  // The prep's line, one bead a move; the game's own moves fork off it.
  line.insertAdjacentHTML("beforebegin", html`<div class="prep-line" aria-label="Sample prep"><span class="prep-tag">Sample prep</span><div class="prep-track" aria-hidden="true"></div></div>`);
  const strip = line.previousElementSibling.querySelector(".prep-track");
  let chess = new Chess(), left = null, ticket = 0, ghost = null;
  const bx = (ply) => 3 + ply * (94 / (PREP.length + 4));

  function paintStrip() {
    const plies = chess.history().length, pct = (ply) => `${bx(ply)}%`;
    strip.innerHTML = html`<span class="prep-wire" style="left:${pct(0)};width:calc(${pct(PREP.length - 1)} - ${pct(0)})"></span>${PREP.map((_, ply) => html`<span class="prep-bead${ply < plies && (left === null || ply < left) ? " is-kept" : ""}" style="left:${pct(ply)}"></span>`)}${left === null ? "" : html`<span class="game-wire" style="left:${pct(left - 1)};width:calc(${pct(Math.max(left, plies - 1))} - ${pct(left - 1)})"></span>${Array.from({ length: Math.max(0, plies - left) }, (_, i) => html`<span class="game-bead" style="left:${pct(left + i)}"></span>`)}<span class="prep-flag" style="left:${pct(left)}"></span>`}`;
  }

  function show(lastMove = null, { carried = false, back = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !chess.isGameOver() ? localBoardInfo(fen).legal_moves : [] });
    tell(chess);
    showTaken(chess);
    paintStrip();
    if (chess.isCheckmate()) void finale.mate(chess, { won: chess.turn() === "b" }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  const say = (text, ms = 3600) => {
    note.textContent = text;
    note.hidden = !text;
    note.classList.remove("is-in");
    void note.offsetWidth;
    note.classList.add("is-in");
    const mine = ticket;
    if (text && ms) void wait(ms).then(() => { if (mine === ticket && note.textContent === text) note.hidden = true; });
  };

  // The prep's next move, faint, waiting where it would go.
  function haunt() {
    ghosts.innerHTML = "";
    fx.querySelectorAll(".ghost-trail").forEach((el) => el.remove());
    ghost = null;
    const ply = chess.history().length, uci = PREP[ply];
    if (left !== null || !uci || chess.isGameOver()) return;
    const piece = chess.get(uci.slice(0, 2));
    if (!piece) return;
    const to = centerOf(uci.slice(2, 4)), from = centerOf(uci.slice(0, 2));
    // eslint-disable-next-line local/trusted-raw -- the piece art is our own pieceSvg output
    ghosts.innerHTML = html`<span class="ghost-man${piece.color === "b" ? " is-theirs" : ""}" style="left:${(to.x - 0.5) * 12.5}%;top:${(to.y - 0.5) * 12.5}%">${raw(pieceSvg(piece.color === "w" ? piece.type.toUpperCase() : piece.type))}</span>`;
    svgEl("path", { class: `ghost-trail${piece.color === "b" ? " is-theirs" : ""}`, d: `M${from.x} ${from.y} Q${(from.x + to.x) / 2 + 0.3} ${(from.y + to.y) / 2 - 0.3} ${to.x} ${to.y}` }, fx);
    ghost = { uci, el: ghosts.firstChild, to };
  }

  // A move that keeps to the prep: the ghost and the piece become one.
  async function merge() {
    const el = ghost?.el;
    if (!el) return;
    const ring = svgEl("circle", { class: "merge-ring", cx: ghost.to.x, cy: ghost.to.y, r: 0.3 }, fx);
    ghosts.innerHTML = "";
    fx.querySelectorAll(".ghost-trail").forEach((it) => it.remove());
    if (!stillMotion()) await tween(520, (k) => { ring.setAttribute("r", lerp(0.3, 0.8, out(k))); ring.style.opacity = String(1 - k); });
    ring.remove();
  }

  // The move that leaves it: the ghost tears in two and drifts off.
  async function tear(ply, played) {
    const el = ghost?.el;
    left = ply;
    const prepSan = (() => { const c = new Chess(); for (const u of PREP.slice(0, ply)) c.move({ from: u.slice(0, 2), to: u.slice(2, 4) }); return c.move({ from: PREP[ply].slice(0, 2), to: PREP[ply].slice(2, 4) }).san; })();
    const whose = ply % 2 ? "They" : "You";
    say(`${whose} left the prep at move ${(ply >> 1) + 1}: the prep says ${prepSan}, the game went ${played}.`, 4200);
    if (!el || stillMotion()) { ghosts.innerHTML = ""; return; }
    // eslint-disable-next-line local/trusted-raw -- the piece art is our own pieceSvg output
    el.innerHTML = html`<span class="ghost-half is-l">${raw(el.innerHTML)}</span><span class="ghost-half is-r">${raw(el.innerHTML)}</span>`;
    await tween(900, (k) => {
      const [a, b] = el.children, e = inOut(k);
      a.style.transform = `translate(${-30 * e}%, ${-20 * e}%) rotate(${-25 * e}deg)`;
      b.style.transform = `translate(${30 * e}%, ${25 * e}%) rotate(${20 * e}deg)`;
      el.style.opacity = String(0.6 * (1 - k));
    });
    ghosts.innerHTML = "";
    fx.querySelectorAll(".ghost-trail").forEach((it) => it.remove());
  }

  async function step(uci) {
    const ply = chess.history().length, kept = left === null && PREP[ply] === uci.slice(0, 4);
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (kept) void merge();
    else if (left === null && PREP[ply]) await tear(ply, move.san);
    return move;
  }

  async function play(uci) {
    // Only on its own turn, and only a legal move.
    if (chess.turn() !== "w" || !new Chess(chess.fen()).moves({ verbose: true }).some((move) => move.lan === uci)) return;
    const mine = ++ticket;
    const lefty = left;
    await step(uci);
    show(uci);
    if (left === null) haunt();
    if (chess.isGameOver() || mine !== ticket) return;
    await wait(lefty === null && left !== null ? 900 : 420);
    // The other side keeps to the prep for as long as the game does.
    const ply = chess.history().length, replies = await answersTo(chess.fen());
    if (mine !== ticket || chess.turn() !== "b") return;
    const reply = left === null && PREP[ply] ? PREP[ply] : pickReply(replies).uci;
    await step(reply);
    show(reply, { carried: true });
    haunt();
  }

  function rewind(plies) {
    ticket += 1;
    note.hidden = true;
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      if (left !== null && chess.history().length <= left) left = null;
      const last = chess.history({ verbose: true }).at(-1);
      show(last ? last.from + last.to : null, { back: true });
      haunt();
    });
  }

  show();
  void wait(500).then(() => { haunt(); if (!chess.history().length) say("A sample prep walks with your game. Its next move waits on the board.", 3800); });
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
