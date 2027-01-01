import "../../opening-start.css";
import "./repertoire-setup.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { openingBook, positionOf } from "../../opening-draft.js";
import { START_FEN } from "../../core/board-constants.js";
import { centerOf, nameOf } from "./position-marks.js";
import { FIRST, FIRST_BASE } from "./repertoire-first.js";
import { planFor } from "./repertoire-plan.js";
import PlanWorker from "./repertoire-plan-worker.js?worker&inline";
import { createMen } from "./scout-men.js";
import { decide } from "./scout-mind.js";
import { createClock, stillMotion } from "./stage.js";

// Repertoire's first screen: whatever you play, the rest is already thought out. It
// is a game of chess with nothing in it but this: with a man held over a square, the
// few others whose place hangs on that choice stand where they would go. Over another
// square, those that would go elsewhere do. Let go and they are home.
//
// All of it is known before a man can be lifted: a worker finds the setups for every
// move while the other side replies. Entering a square only names other places, and
// the browser glides the men there without the page's help.

const REPLY = 420, PATIENCE = 260; // the other side's thinking time, at least, and how long its move waits for the setups
const HOME = 190, ASTRAY = 220; // ms until a man that goes home is there, and that a square of no use is passed over
const IDLE = 900, SHOWS = 6, DWELL = 1050; // before a man shows that it can be moved, how often, and how long it stays over a square
const DEMO = [["e2", "e3", "e4"], ["g2", "g3"], ["d2", "d3", "d4"], ["f2", "f3"], ["c2", "c4"], ["b2", "b3"]];
const TITLE = "Repertoire";

export function mountRepertoireSetup(host, { board, actions }) {
  const stack = board.board.parentElement, study = board.board.closest(".study"), clock = createClock(board.board);
  const layer = document.createElement("div"), tip = document.createElement("i");
  layer.className = "setup";
  layer.setAttribute("aria-hidden", "true");
  tip.className = "rep-tip";
  let men = null, title = null, halt = null, chess = new Chess(), on = false, now = 0, turn = 0, name = "", quiet = true;
  let restartAt = 0;
  let due = null; // the other side's answer: { at, uci, wait }

  const free = () => chess.turn() === "w" && !chess.isGameOver();

  // ----- The setups -----------------------------------------------------------

  const first = Object.fromEntries(Object.entries(FIRST).map(([from, setups]) => [from, Object.fromEntries(Object.entries(setups).map(([square, text]) => [square, text.split(" ").map((it) => ({ piece: it[0], from: it.slice(1, 3), to: it.slice(3) }))]))]));
  let plan = null; // for the position to be moved in: { fen, id, by: { man: { square: setup } }, base, done }
  let worker = null, serial = 0, slow = null;
  const take = ({ id, from, setups, base, done }) => {
    if (plan?.id !== id) return;
    if (done) plan.done = true;
    else { plan.by[from] = setups; plan.base = base; }
    if (hold) aim(hold.square);
  };
  function prepare(fen, was = plan?.base || []) {
    if (plan?.fen === fen) return;
    slow = null;
    plan = { fen, id: ++serial, by: {}, base: [], done: false };
    if (fen === START_FEN) return void Object.assign(plan, { by: first, base: FIRST_BASE, done: true });
    const ucis = localBoardInfo(fen).legal_moves;
    try {
      worker ||= Object.assign(new PlanWorker(), { onmessage: ({ data }) => take(data) });
      worker.onerror = () => {
        worker?.terminate();
        worker = null;
        if (plan?.fen === fen) slow = planFor(fen, ucis, was);
      };
      worker.postMessage({ id: serial, fen, ucis, was });
    } catch { slow = planFor(fen, ucis, was); }
  }
  // Where a page may have no worker, a man at a time and never while one is held.
  function ponder() {
    if (!slow || hold) return;
    const { value, done } = slow.next();
    take(done ? { id: plan.id, done: true } : { id: plan.id, ...value });
    if (done) slow = null;
  }

  // ----- The men that show where they go --------------------------------------

  const shadows = new Map(); // by the square it stands on: { el, to, back }
  const place = (el, square) => { const { x, y } = centerOf(square); el.style.transform = `translate(${(x - 0.5) * 100}%, ${(y - 0.5) * 100}%)`; };
  function shadowOf(from, piece) {
    if (shadows.get(from)?.piece === piece) return shadows.get(from);
    forget(from);
    layer.insertAdjacentHTML("beforeend", html`<span>${pieceSvg(piece)}</span>`);
    const it = { el: layer.lastChild, piece, to: from, back: 0 };
    place(it.el, from);
    shadows.set(from, it);
    return it;
  }
  function send(from, it, to) {
    if (it.to === to) return;
    it.to = to;
    clearTimeout(it.back);
    if (to === from) it.back = setTimeout(() => { it.el.classList.remove("is-out"); board.squares.get(from).classList.remove("is-away"); }, stillMotion() ? 0 : HOME);
    else { it.el.classList.add("is-out"); board.squares.get(from).classList.add("is-away"); }
    it.el.classList.toggle("is-far", to !== from);
    place(it.el, to);
  }
  function forget(from) {
    const it = shadows.get(from);
    if (!it) return;
    clearTimeout(it.back);
    it.el.remove();
    board.squares.get(from).classList.remove("is-away");
    shadows.delete(from);
  }
  // Everybody goes home, but for one whose home is no longer there.
  function home() {
    for (const [from, it] of shadows) {
      const man = chess.get(from);
      if (man?.color === "w" && man.type === it.piece.toLowerCase()) send(from, it, from);
      else forget(from);
    }
  }

  let astray = 0; // when the setups give up on a man held over a square it cannot go to
  let hold = null; // the man in the hand and the square it is over: { from, square }
  // Those that will be needed are drawn as the man is lifted, unseen, so that nothing is left to do later.
  function lift(from) {
    hold = { from, square: null };
    for (const setup of Object.values(plan?.by[from] || {})) for (const it of setup) shadowOf(it.from, it.piece);
  }
  function aim(square) {
    if (!hold) return;
    hold.square = square;
    const known = plan?.by[hold.from], setup = square === hold.from || !square ? [] : known?.[square];
    astray = setup ? 0 : astray || now + ASTRAY;
    if (!setup) return;
    const goes = new Map(setup.map((it) => [it.from, it]));
    for (const it of setup) shadowOf(it.from, it.piece);
    for (const [from, it] of shadows) send(from, it, goes.get(from)?.to || from);
    call(setup.length ? nameAfter(hold.from + square) || name : name);
  }
  function drop() {
    hold = null;
    home();
    call(name);
  }

  // ----- The game -------------------------------------------------------------

  const names = new Map();
  function nameAfter(uci) {
    const key = chess.fen() + uci;
    if (names.has(key)) return names.get(key);
    let found = "";
    try { chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: "q" }); found = openingBook().names.get(positionOf(chess.fen())) || ""; chess.undo(); } catch { /* not a move */ }
    names.set(key, found);
    return found;
  }
  function call(text) {
    if (title && (text || TITLE) !== title.textContent) title.textContent = text || TITLE;
  }
  function show({ lastMove = null, back = false } = {}) {
    const fen = chess.fen();
    home();
    men.place(chess);
    board.setPosition({ fen, lastMove, back, carried: true, legalMoves: free() ? localBoardInfo(fen).legal_moves : [], cue: quiet ? false : undefined });
    men.paint(now, 0, direct);
    stirring = true;
    name = openingBook().names.get(positionOf(fen)) || name;
    call(name);
  }
  function put(uci) {
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    turn++;
    show({ lastMove: move.lan });
    if (chess.isGameOver()) restartAt = now + 1600;
  }
  async function play(uci) {
    if (!free()) return;
    quiet = false;
    hold = null;
    put(uci);
    if (restartAt) return;
    const mine = turn, since = now, fen = chess.fen(), found = await decide(fen);
    if (turn !== mine || !on || !found) return;
    // What comes after its move is worked out before it is made.
    chess.move({ from: found.uci.slice(0, 2), to: found.uci.slice(2, 4), promotion: found.uci[4] });
    if (!chess.isGameOver()) prepare(chess.fen());
    chess.undo();
    due = { at: Math.max(now + 40, since + REPLY), wait: now + REPLY + PATIENCE, uci: found.uci };
  }
  function answer() {
    const { uci } = due;
    due = null;
    put(uci);
    if (!restartAt) prepare(chess.fen());
    if (board.dragFrom) lift(board.dragFrom);
  }
  function again() {
    restartAt = 0;
    chess = new Chess();
    turn++;
    due = null;
    name = "";
    hold = null;
    show({ back: true });
    prepare(START_FEN, []);
    for (const man of men.all()) man.soft = true;
  }

  // ----- Nobody has touched it yet: a man is lifted, held over squares and put back

  let lead = null, waited = 0, shown = 0, touched = false;
  function invite(ms) {
    if (touched || stillMotion() || shown >= SHOWS) return;
    waited += ms;
    if (!lead) {
      if (waited < IDLE) return;
      lead = { path: DEMO[shown++ % DEMO.length], at: 0, x: 0, y: 0 };
      lift(lead.path[0]);
    }
    lead.at += ms;
    const { path, at } = lead, home = centerOf(path[0]), leg = Math.floor(Math.max(0, at - 240) / DWELL), k = Math.min(1, (Math.max(0, at - 240) % DWELL) / 300), over = leg >= path.length - 1;
    const a = centerOf(over ? path.at(-1) : path[leg]), b = centerOf(over ? path[0] : path[leg + 1]), far = k * k * (3 - 2 * k), square = board.board.clientWidth / 8;
    if (leg >= path.length || (over && k === 1)) { lead = null; waited = 0; tip.style.opacity = 0; drop(); return; }
    lead.x = a.x + (b.x - a.x) * far - home.x;
    lead.y = a.y + (b.y - a.y) * far - home.y;
    const under = nameOf(Math.floor(home.x + lead.x), Math.floor(home.y + lead.y));
    if (under !== hold?.square) aim(under);
    tip.style.opacity = Math.min(1, at / 180);
    tip.style.transform = `translate(${(home.x + lead.x) * square}px, ${(home.y + lead.y + 0.1) * square}px)`;
  }
  function touch() {
    if (touched) return;
    touched = true;
    if (lead) { lead = null; drop(); }
    tip.style.opacity = 0;
  }
  const direct = (man) => (lead?.path[0] === man.square ? { x: lead.x, y: lead.y, lift: 0.14 } : {});

  // ----- Every frame ----------------------------------------------------------

  let before = null, ghost = null, stirring = true;
  function frame(t) {
    const ms = Math.min(64, t - (before ?? t));
    before = now = t;
    if (restartAt && now >= restartAt) again();
    if (due && now >= due.at && (plan.done || now >= due.wait)) answer();
    invite(ms);
    if (astray && now > astray) { astray = 0; if (hold) { home(); call(name); } }
    // The bodies of the men need the page only while one of them is on its way.
    if (stirring || lead || ghost || board.ghost) {
      ghost = board.ghost;
      men.paint(now, ms, direct);
      stirring = !!lead || men.all().some((man) => !man.still);
    }
    ponder();
  }

  const doc = new AbortController();
  function listen() {
    const { signal } = doc;
    let box = null;
    const under = (event) => { box ||= board.board.getBoundingClientRect(); const x = Math.floor(((event.clientX - box.left) / box.width) * 8), y = Math.floor(((event.clientY - box.top) / box.height) * 8); return x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(x, y) : null; };
    // The board has dealt with the event by the time these hear of it.
    const spy = (event) => {
      if (!on || !event.isPrimary || !free()) return;
      const held = board.dragFrom || board.selected || null;
      if (!held) { if (hold) drop(); return; }
      if (hold?.from !== held) { if (hold) drop(); lift(held); }
      const square = under(event);
      if (square !== hold.square) aim(square);
    };
    document.addEventListener("pointerdown", (event) => { box = null; spy(event); }, { signal });
    document.addEventListener("pointermove", spy, { signal, passive: true });
    for (const kind of ["pointerup", "pointercancel"]) document.addEventListener(kind, (event) => { if (on && event.isPrimary && hold && !lead && (event.pointerType === "touch" || under(event) !== hold.from)) drop(); }, { signal });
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
      host.innerHTML = html`<header class="start-head"><h2 class="start-title" aria-level="1"></h2></header><footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Create</button><button type="button" class="btn lg" data-start="import">Import PGN</button></footer>`;
      title = host.querySelector(".start-title");
      stack.append(layer, tip);
      board.setOrientation("white");
      board.board.classList.add("is-army");
      openingBook();
      on = quiet = true;
      again();
      halt?.();
      halt = clock.every((t) => { frame(t); return true; });
    },
    play: (uci) => void play(uci),
    stop() {
      on = false;
      halt?.();
      halt = lead = due = hold = slow = plan = null;
      worker?.terminate();
      worker = null;
      for (let k = 0; k < 60; k++) men?.paint(now, 64, () => ({})); // whoever was on its way is there: the board may show something else next
      for (const from of [...shadows.keys()]) forget(from);
      layer.remove();
      tip.style.opacity = 0;
      waited = astray = 0;
      tip.remove();
      host.classList.remove("rep-start");
      board.board.classList.remove("is-army");
    },
  };
}
