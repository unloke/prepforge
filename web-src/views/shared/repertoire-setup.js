import "../../opening-start.css";
import "./repertoire-setup.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { centerOf, nameOf } from "./position-marks.js";
import { think } from "./repertoire-plan.js";
import { createMen } from "./scout-men.js";
import { decide } from "./scout-mind.js";
import { createClock, createSpring, stillMotion } from "./stage.js";

// Repertoire's first screen: whatever you play, the rest is already thought out. It
// is a game of chess with nothing in it but this: while a man is in the hand, the
// others show where they are headed, as faint men that run out of them. Over another
// square they run to other places. Let go and it is played, the other side replies,
// and they fall in with that. The man in the hand never shows where it should go.
//
// `chess` is the game. Men and shadows are springs that head for where they are to
// be now, so whatever interrupts them they go on from where they are.

const REPLY = 420, LINGER = 1100; // the other side's thinking time, at least, and how long the setup stays when nothing is held
const FAINT = 0.66, MOST = 7, PALE = 0.26; // how strong a shadow is, how many there are, and what is left of a man that casts one
const IDLE = 900, SHOWS = 6; // before a man shows that it can be moved, and how often
const DEMO = ["e2e4", "d2d4", "g2g3", "b2b3", "f2f4", "c2c4"];
const TITLE = "Repertoire";

export function mountRepertoireSetup(host, { board, actions, faint = FAINT, most = MOST, pale = PALE }) {
  const stack = board.board.parentElement, study = board.board.closest(".study"), clock = createClock(board.board);
  const layer = document.createElement("div"), tip = document.createElement("i");
  layer.className = "setup";
  layer.setAttribute("aria-hidden", "true");
  tip.className = "rep-tip";
  let men = null, title = null, halt = null, chess = new Chess(), on = false, now = 0, turn = 0, name = "", quiet = true;
  let under = null, due = null; // the square under the pointer; the other side's answer: { at, uci }
  let setup = [], until = -Infinity; // where the men are headed: [{ man, to }], and till when that shows without a man in the hand

  const free = () => chess.turn() === "w" && !chess.isGameOver();
  const ucis = () => board.legalMoves;

  // ----- The setups -----------------------------------------------------------

  // Thought out in the gaps between frames, what is asked for first.
  const known = new Map(); // by position: the setup
  let work = [], kept = []; // [{ fen, was, thought }]; the last setup that was played into
  function ask(fen, soon = true) {
    if (known.has(fen)) return known.get(fen);
    const job = work.find((it) => it.fen === fen) || { fen, was: kept, thought: null };
    work = work.filter((it) => it !== job);
    if (soon) work.unshift(job); else work.push(job);
    return null;
  }
  function ponder(ms) {
    for (const end = performance.now() + ms; work.length && performance.now() < end;) {
      const [job] = work, { done, value } = (job.thought ||= think(job.fen, job.was)).next();
      if (done) { known.set(job.fen, value); work = work.filter((it) => it !== job); }
    }
  }
  const after = (uci) => { chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); const fen = chess.fen(); chess.undo(); return fen; };
  // The setup in mind: that of the move in the hand, or of the position as it is.
  function mind() {
    const held = board.dragFrom || board.selected || lead?.from, over = lead ? lead.over : under, uci = (held && over && ucis().find((it) => it.startsWith(held + over))) || null;
    const fen = uci ? after(uci) : chess.fen(), found = ask(fen);
    if (!found) return;
    const rook = uci && men.on(held)?.piece === "K" && { e1g1: ["f1", "h1"], e1c1: ["d1", "a1"] }[uci];
    setup = found.slice(0, most).map(({ from, to }) => ({ man: from === uci?.slice(2, 4) || from === held ? null : men.on(rook && rook[0] === from ? rook[1] : from), to })).filter(({ man, to }) => man && to !== man.square);
    call(openingBook().names.get(positionOf(fen)) || (uci ? null : name));
  }

  // A shadow runs out of its man, and back into it when that has nowhere to go.
  const shadows = new Map(); // by man
  function paint(ms) {
    const shows = holding() || now < until, square = board.board.clientWidth / 8;
    for (const [i, { man, to }] of setup.entries()) {
      const it = shadows.get(man) || shadows.set(man, { x: createSpring(0, 150, 22), y: createSpring(0, 150, 22), show: createSpring(0, 130, 23), to: null, from: 0, el: null }).get(man);
      if (it.to !== to) { it.to = to; it.from = now + (stillMotion() ? 0 : 28 * i); }
    }
    for (const [man, it] of shadows) {
      const goal = shows && !man.gone && setup.find((one) => one.man === man), spot = men.spotOf(man);
      if (it.show.at < 0.02 && !goal) { if (it.el) { it.el.remove(); it.el = null; } it.to = null; continue; }
      if (!it.el) {
        layer.insertAdjacentHTML("beforeend", html`<span>${pieceSvg(man.piece)}</span>`);
        it.el = layer.lastChild;
        Object.assign(it.x, { at: spot.x, speed: 0 }); Object.assign(it.y, { at: spot.y, speed: 0 });
      }
      const at = goal ? centerOf(goal.to) : spot;
      if (!goal || now >= it.from) Object.assign(it.x, { to: at.x }), Object.assign(it.y, { to: at.y }), it.show.to = goal ? 1 : 0;
      for (const spring of [it.x, it.y, it.show]) spring.step(ms);
      it.el.style.transform = `translate(${((it.x.at - 0.5) * square).toFixed(1)}px, ${((it.y.at - 0.5) * square).toFixed(1)}px)`;
      it.el.style.opacity = (Math.max(0, Math.min(1, it.show.at)) * faint).toFixed(3);
    }
  }

  // ----- The game -------------------------------------------------------------

  const holding = () => free() && !!(board.dragFrom || board.selected || lead);
  function call(text) {
    if (!text || text === title.textContent) return;
    title.textContent = text;
  }
  function show({ lastMove = null, back = false } = {}) {
    const fen = chess.fen();
    men.place(chess);
    board.setPosition({ fen, lastMove, back, carried: true, legalMoves: free() ? localBoardInfo(fen).legal_moves : [], cue: quiet ? false : undefined });
    men.paint(now, 0, direct);
    name = openingBook().names.get(positionOf(fen)) || name;
    // While nobody asks, it thinks about what may come.
    if (free()) for (const uci of ucis()) ask(after(uci), false);
  }
  function put(uci) {
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    turn++;
    work = [];
    show({ lastMove: move.lan });
  }
  async function play(uci) {
    if (!free()) return;
    quiet = false;
    put(uci);
    kept = known.get(chess.fen()) || kept;
    until = Infinity;
    if (chess.isGameOver()) return void setTimeout(again, 1600);
    const mine = turn, since = now, fen = chess.fen(), found = await decide(fen);
    if (turn !== mine || !on || !found) return;
    due = { at: Math.max(now + 60, since + REPLY), uci: found.uci };
  }
  function answer() {
    const { uci } = due;
    due = null;
    put(uci);
    until = now + LINGER;
    if (chess.isGameOver()) setTimeout(again, 1600);
  }
  function again() {
    if (!on) return;
    chess = new Chess();
    turn++;
    due = null;
    kept = setup = [];
    until = -Infinity;
    name = "";
    title.textContent = TITLE;
    show({ back: true });
    for (const man of men.all()) man.soft = true;
  }

  // ----- Nobody has touched it yet: a man is lifted, held over squares and put back

  let lead = null, waited = 0, shown = 0, touched = false;
  function invite(ms) {
    if (touched || stillMotion() || shown >= SHOWS) return;
    waited += ms;
    if (!lead) {
      if (waited < IDLE) return;
      const uci = DEMO[shown++ % DEMO.length];
      lead = { from: uci.slice(0, 2), to: uci.slice(2, 4), over: null, at: 0 };
    }
    lead.at += ms;
    const a = centerOf(lead.from), b = centerOf(lead.to), k = Math.max(0, Math.min(1, (lead.at - 260) / 420)) - Math.max(0, Math.min(1, (lead.at - 2300) / 380)), far = k * k * (3 - 2 * k), square = board.board.clientWidth / 8;
    lead.x = (b.x - a.x) * far;
    lead.y = (b.y - a.y) * far;
    lead.over = lead.at > 560 && lead.at < 2360 ? lead.to : null;
    tip.style.opacity = lead.at < 2800 ? Math.min(1, lead.at / 180) : 0;
    tip.style.transform = `translate(${(a.x + lead.x) * square}px, ${(a.y + lead.y + 0.1) * square}px)`;
    if (lead.at > 2820) { lead = null; waited = 0; tip.style.opacity = 0; }
  }
  function touch() {
    if (touched) return;
    touched = true;
    lead = null;
    tip.style.opacity = 0;
  }
  function direct(man) {
    if (lead?.from === man.square) return { x: lead.x, y: lead.y, lift: 0.14 };
    // It goes pale where it stands, and makes room for a shadow that comes there.
    return (holding() || now < until) && setup.some((it) => it.man === man) ? { fade: setup.some((it) => it.to === man.square) ? 0.04 : pale } : {};
  }

  let before = null;
  function frame(t) {
    const ms = Math.min(64, t - (before ?? t));
    before = now = t;
    if (due && now >= due.at) answer();
    invite(ms);
    if (holding() || now < until) mind();
    ponder(holding() ? 7 : 4);
    men.paint(now, ms, direct);
    paint(ms);
  }

  const doc = new AbortController();
  function listen() {
    const { signal } = doc;
    const spy = (event) => {
      if (!on || !event.isPrimary) return;
      const box = board.board.getBoundingClientRect(), x = Math.floor(((event.clientX - box.left) / box.width) * 8), y = Math.floor(((event.clientY - box.top) / box.height) * 8);
      under = x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(x, y) : null;
    };
    document.addEventListener("pointermove", spy, { signal });
    document.addEventListener("pointerdown", spy, { signal, capture: true });
    document.addEventListener("pointerup", (event) => { if (event.pointerType === "touch") under = null; }, { signal });
    study.addEventListener("pointerdown", () => { touch(); if (due) due.at = now; }, { capture: true, signal });
    study.addEventListener("keydown", touch, { capture: true, signal });
    host.addEventListener("click", (event) => {
      if (!on) return;
      const act = event.target.closest("[data-start]")?.dataset.start;
      if (act === "go") void actions.go({ name, color: "white", sans: chess.history() });
      else if (act) actions[act]?.();
    }, { signal });
  }

  return {
    open() {
      if (!men) { men = createMen({ board, stack, shelf: false }); listen(); }
      host.classList.add("rep-start");
      host.innerHTML = html`<header class="start-head"><h2 class="start-title" aria-live="polite"></h2></header><footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button></footer>`;
      title = host.querySelector(".start-title");
      stack.append(layer, tip);
      board.setOrientation("white");
      board.board.classList.add("is-army");
      on = quiet = true;
      again();
      halt?.();
      halt = clock.every((t) => { frame(t); return true; });
    },
    play: (uci) => void play(uci),
    stop() {
      on = false;
      halt?.();
      halt = lead = due = null;
      layer.replaceChildren();
      shadows.clear();
      layer.remove();
      tip.remove();
      host.classList.remove("rep-start");
      board.board.classList.remove("is-army");
    },
    // For checking.
    peek: () => ({ chess, setup, shadows, men, known, work, under }),
  };
}
