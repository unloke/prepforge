import "../../opening-start.css";
import "./repertoire-cards.css";
import { Chess } from "chess.js";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { START_FEN } from "../../core/board-constants.js";
import { positionOf } from "../../opening-start.js";
import { centerOf } from "./position-marks.js";
import { OPENINGS, cardsAfter, learn, lineAfter } from "./repertoire-deck.js";
import { answer, ideas } from "./repertoire-mind.js";
import { createMen } from "./scout-men.js";
import { createClock, createSpring, stillMotion } from "./stage.js";

// Repertoire's first screen: the openings you have prepared are your hand of
// cards. Throw one on the board and the men run out into it; the other side
// replies, and the cards that answer it spring up. A card is a plan and not a
// move, so what lands is a few moves. The men can be moved as ever, and a move
// that begins a card plays the card. Off the prepared lines Stockfish answers and
// finds the ideas.
//
// `chess` is the game. Cards and men are springs that head for where they are to
// be now, so whatever interrupts them they go on from where they are.

const PACE = 185, FIRST = 110; // between the moves of a run, and before its first
const REPLY = 430; // the other side's thinking time, at least
const IDLE = 1100, SHOW = 5200, SHOWS = 5; // before the hand plays itself, how long that lasts and how often
const LARGE = 0.74; // of a card's drawn size, at rest in the full hand
const clamp = (v, a, z) => Math.max(a, Math.min(z, v));
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2);

// What a card shows: the board where its moves have led, near the men that made them.
function viewOf(fen, sans) {
  const chess = new Chess(fen), by = new Map();
  for (const san of sans) {
    const move = chess.move(san);
    by.delete(move.to);
    if (move.color !== "w") continue;
    by.set(move.to, by.get(move.from) || move.from);
    by.delete(move.from);
    if (move.isKingsideCastle()) by.set("f1", "h1");
    if (move.isQueensideCastle()) by.set("d1", "a1");
  }
  const ends = [...by].slice(sans.length > 5 ? -2 : -3), at = ends.flatMap((pair) => pair.map(centerOf)), xs = at.map(({ x }) => x), ys = at.map(({ y }) => y);
  const wide = clamp(Math.max(Math.max(...xs) - Math.min(...xs) + 1.7, Math.max(...ys) - Math.min(...ys) + 1.7), 4.3, 8);
  const left = clamp((Math.max(...xs) + Math.min(...xs)) / 2 - wide / 2, 0, 8 - wide), top = clamp((Math.max(...ys) + Math.min(...ys)) / 2 - wide / 2, 0, 8 - wide);
  const men = chess.board().flat().filter((man) => { const { x, y } = man ? centerOf(man.square) : {}; return man && x > left - 0.5 && x < left + wide + 0.5 && y > top - 0.5 && y < top + wide + 0.5; });
  return html`<div class="rep-view"><i style="left:${(-left / wide) * 100}%;top:${(-top / wide) * 100}%;width:${800 / wide}%;height:${800 / wide}%">${men.map(({ square, color, type }) => {
    const { x, y } = centerOf(square);
    return html`<span class="${ends.some(([to]) => to === square) ? "is-main" : "is-by"}" style="left:${(x - 0.5) * 12.5}%;top:${(y - 0.5) * 12.5}%">${pieceSvg(color === "w" ? type.toUpperCase() : type)}</span>`;
  })}<svg viewBox="0 0 8 8" aria-hidden="true">${ends.map(([to, from]) => { const a = centerOf(from), b = centerOf(to); return html`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`; })}</svg></i></div>`;
}

export function mountRepertoireCards(host, { board, actions }) {
  const stack = board.board.parentElement, study = board.board.closest(".study"), clock = createClock(board.board);
  const table = document.createElement("div"), tip = document.createElement("i");
  table.className = "rep-table";
  tip.className = "rep-tip";
  let men = null, title = null, slot = null, halt = null;
  let chess = new Chess(), stage = "off"; // off, start (the whole hand), run (men on their way), play, won
  let base = 0; // the ply from which the cards in hand are played
  let keep = 0; // how much of the game is preparation: what Start takes along
  let run = [], due = null, turn = 0, name = "", fallen = null, quiet = true;
  let hand = [], serial = 0, now = 0;
  let lie = { x: 0, y: 0, s: 400, hand: { x: 0, y: 0, w: 390, h: 200 }, cw: 96 };

  // ----- The game -------------------------------------------------------------

  const white = () => chess.turn() === "w";
  const free = () => (stage === "start" || stage === "play") && white() && !run.length;
  function show({ lastMove = null, back = false } = {}) {
    const fen = chess.fen();
    men.place(chess);
    board.setPosition({ fen, lastMove, back, carried: true, legalMoves: free() ? localBoardInfo(fen).legal_moves : [], cue: quiet ? false : undefined });
    men.paint(now, 0, direct);
  }
  function put(san) {
    const move = chess.move(san);
    turn++;
    show({ lastMove: move.lan });
    return move;
  }
  function call(text) {
    if (text === name) return;
    name = text;
    title.textContent = text;
  }

  // Plays a card's moves out, from `from` on.
  function commit(card, from = 0, { landed = false } = {}) {
    const { x, y, s } = lie, first = chess.moves({ verbose: true }).find(({ san }) => san === card.sans[from]), goal = card.opening ? { x: 4, y: 4.6 } : centerOf(landed ? chess.history({ verbose: true }).at(-1).to : first?.to || "e4");
    Object.assign(card, { state: "thrown", since: now, aim: { x: x + (goal.x * s) / 8, y: y + (goal.y * s) / 8 } });
    due = null;
    stage = "run";
    settle(card);
    run = card.sans.slice(from).map((san, i) => ({ san, at: now + FIRST + i * PACE, card }));
    call(card.name);
    if (card.opening) for (const other of hand) if (!other.opening) drop(other);
    if (!run.length) arrive(card);
  }
  // Nothing in hand can be played but what `kept` holds.
  function settle(...kept) {
    for (const card of hand) if (!kept.includes(card)) Object.assign(card, { up: false, rises: null });
  }
  function arrive(card) {
    stage = "play";
    if (!card.end) keep = chess.history().length;
    if (card.end) return win();
    void pass(card.plans);
  }
  // White has moved. The other side replies, and what is ready for it is drawn.
  async function pass(ready = null) {
    const mine = turn, since = now, fen = chess.fen();
    base = chess.history().length + 1;
    if (chess.isGameOver()) return chess.isCheckmate() ? win() : again();
    let plans = ready?.length ? ready : cardsAfter(fen);
    if (!plans) {
      const uci = await answer(fen);
      if (turn !== mine || stage !== "play") return;
      if (!uci) return again();
      const next = new Chess(fen), { san } = next.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      const known = lineAfter(next.fen()), cards = known || await ideas(next.fen());
      if (turn !== mine || stage !== "play") return;
      plans = [{ san, cards }];
    }
    const pick = plans[Math.random() < 0.6 ? 0 : Math.floor(Math.random() * plans.length)];
    draw(plans, pick, fen);
    due = { at: Math.max(now + 260, since + REPLY), san: pick.san, then: () => rise(mine) };
  }
  // The new cards come into the hand. Those not played stay in it, a few of them.
  function draw(plans, pick, fen) {
    const fresh = [], mine = turn;
    for (const plan of [pick, ...plans.filter((it) => it !== pick)]) {
      const next = new Chess(fen);
      next.move(plan.san);
      for (const it of plan.cards) if (!fresh.some((card) => card.name === it.name) && (plan === pick || fresh.length < 5)) fresh.push({ ...it, fen: next.fen(), dealt: mine, fits: plan === pick });
    }
    const old = hand.filter((card) => !card.opening && card.state === "hand");
    for (const [i, card] of old.reverse().entries()) if (i >= 5 - fresh.length || fresh.some((it) => it.name === card.name)) drop(card);
    fresh.forEach((it, i) => { add(it, { x: lie.hand.x + (lie.hand.w * (i + 1)) / (fresh.length + 1), y: lie.hand.y + lie.hand.h + lie.cw * (1 + 0.12 * i) }); });
  }
  function rise(deal) {
    if (chess.isGameOver()) return again();
    let i = 0;
    for (const card of hand) if (card.state === "hand" && card.fits && card.dealt === deal) card.rises = now + 80 * i++;
    show({ lastMove: chess.history({ verbose: true }).at(-1).lan });
  }
  // The other side gives up: its king lies down, then its whole army around it,
  // and the whole hand comes back.
  function win() {
    stage = "won";
    const king = men.all().find((man) => man.piece === "k");
    fallen = { king, at: now + 260, way: king.home.x < 4 ? -1 : 1, hit: false };
    for (const card of hand) if (!card.opening) drop(card);
    deal(1050);
  }
  function again() {
    const moved = chess.history().length;
    turn++;
    chess = new Chess();
    Object.assign(board, { selected: null });
    stage = "start";
    run = [];
    due = fallen = null;
    base = keep = 0;
    call("My openings");
    show({ back: true });
    if (moved) for (const man of men.all()) man.soft = true;
    for (const card of hand) if (!card.opening) drop(card);
    deal();
  }

  // ----- The cards ------------------------------------------------------------

  const spring = (at, pull, drag) => createSpring(at, pull, drag);
  function add(data, { x, y }) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "rep-card";
    el.innerHTML = html`<b>${data.name}</b>${viewOf(data.fen, data.sans)}`;
    table.append(el);
    const card = { ...data, el, id: ++serial, state: "hand", up: false, rises: null, x: spring(x, 230, 26), y: spring(y, 230, 26), r: spring(0, 260, 28), s: spring(LARGE, 300, 30), dim: spring(0, 160, 26), was: "" };
    el.addEventListener("pointerdown", (event) => grab(card, event));
    // A key press on a card throws it.
    el.addEventListener("click", (event) => { if (event.detail === 0) toss(card); });
    hand.push(card);
    return card;
  }
  function deal(late = 0) {
    const have = new Set(hand.filter((card) => card.opening && card.state !== "thrown").map((card) => card.name)), { x, w, y, h } = lie.hand;
    for (const [i, it] of OPENINGS.entries()) if (!have.has(it.name)) add({ ...it, fen: START_FEN, opening: true, order: i }, { x: x + w / 2, y: y + h + lie.cw });
    hand.filter((card) => card.opening && card.state !== "thrown").forEach((card, i) => { card.rises = now + late + 45 * i; });
  }
  function drop(card) {
    if (card.state === "thrown") return;
    if (card.state === "held") return void (card.leaves = true);
    Object.assign(card, { state: "gone", since: now });
  }
  // Whether a card can be played as things stand; one of the pile calls back the whole hand.
  const starts = (card) => { const sans = chess.history().slice(base); return card.sans.length > sans.length && sans.every((san, i) => san === card.sans[i]); };
  const ready = (card) => card.up && (stage === "won" ? card.opening : free() && !!card.opening === (stage === "start") && starts(card));
  const piled = (card) => card.opening && (stage === "run" || stage === "play");
  const over = ({ x, y }) => x > lie.x - 20 && x < lie.x + lie.s + 20 && y < lie.y + lie.s + 10;
  function toss(card) {
    if (card.state !== "hand") return;
    if (piled(card)) return again();
    if (!ready(card)) return;
    quiet = false;
    if (stage !== "won") return commit(card, chess.history().length - base);
    again();
    commit(card);
    for (const it of run) it.at += 420; // the men are still on their way home
  }

  // Those in hand lie in a fan, what cannot be played now lower and behind; once
  // one is played the other openings are a small pile at its side.
  function place() {
    const { x, y, w, h } = lie.hand, { cw } = lie, ch = cw * 1.42, whole = stage === "start" || stage === "won", mine = hand.filter((card) => card.state === "hand" || card.state === "held");
    const openings = mine.filter((card) => card.opening).sort((a, b) => a.order - b.order), others = mine.filter((card) => !card.opening);
    const fan = (list, { size, mid, floor, lean = 2.4, most = 1.05, low = 0 }) => {
      const room = w - cw * size - 14, gap = list.length > 1 ? Math.min(cw * size * most, room / (list.length - 1)) : 0;
      list.forEach((card, i) => { const k = i - (list.length - 1) / 2; card.to = { x: mid + k * gap, y: floor + Math.abs(k) ** 1.7 * cw * 0.028 + low, r: k * lean, s: size, z: i }; });
    };
    if (whole) {
      const size = clamp((w - 14) / 4.4 / cw, LARGE * 0.7, 1);
      fan(openings, { size, mid: x + w / 2, floor: y + h / 2 });
      for (const card of openings) if (!card.up) card.to.y += cw * 0.45;
      for (const card of others) card.to ||= { x: x + w / 2, y: y + h + ch, r: 0, s: LARGE, z: 0 };
      return;
    }
    openings.forEach((card, i) => { card.to = { x: x + cw * 0.24 + i * cw * 0.055, y: y + h - cw * 0.36, r: -10 + i * 5, s: 0.46, z: i, pile: true }; });
    const ups = others.filter((card) => card.up), downs = others.filter((card) => !card.up);
    const deep = h / 2 - (ch * LARGE) / 2 - 10; // as far down as the hand has room, or else behind the buttons
    fan(others, { size: LARGE, mid: x + w / 2 + cw * 0.18, floor: y + h / 2, most: 0.9, low: Math.min(ch * (ups.length ? 0.5 : 0.32), deep > ch * 0.3 ? deep : Infinity) });
    const kept = downs.map((card) => card.to);
    if (ups.length) fan(ups, { size: Math.min(1, (w - 16) / (ups.length * cw * 1.1)), mid: x + w / 2, floor: y + h / 2 - ch * 0.04, lean: 1.8, most: 1.07 });
    downs.forEach((card, i) => { card.to = kept[i]; });
    ups.forEach((card) => { card.to.z += 20; });
  }

  function paintCards(ms) {
    for (const card of hand) if (card.rises !== null && now >= card.rises && card.state === "hand") { if (!card.up && !stillMotion()) card.y.speed -= lie.cw * 2.4; card.up = true; card.rises = null; }
    place();
    for (const card of [...hand]) {
      const { state, el } = card, age = now - card.since;
      let to = card.to || { x: card.x.at, y: card.y.at, r: 0, s: LARGE, z: 0 }, pull = 230, drag = 26, alpha = 1, shade = 0;
      if (state === "held") {
        const x = card.finger.x + card.off.x, y = card.finger.y + card.off.y;
        to = { x, y, r: clamp((x - card.x.at) * 0.5, -16, 16), s: over({ x, y }) ? 0.74 : 1.04, z: 80 };
        [pull, drag] = [1500, 74];
      } else if (state === "thrown") {
        to = { ...card.aim, r: 0, s: card.opening ? 0.9 : 0.36, z: 70 };
        [pull, drag] = [620, 46];
        alpha = 1 - clamp((age - 110) / 170, 0, 1);
      } else if (state === "gone") {
        to = { x: card.x.at, y: lie.hand.y + lie.hand.h + lie.cw * 1.6, r: card.r.at, s: card.s.at, z: 0 };
        [pull, drag] = [150, 22];
        alpha = 1 - clamp((age - 220) / 200, 0, 1);
      } else shade = card.up || to.pile ? 0 : 0.36;
      if (alpha <= 0) { el.remove(); hand.splice(hand.indexOf(card), 1); continue; }
      for (const at of ["x", "y"]) Object.assign(card[at], { pull, drag, to: to[at] });
      Object.assign(card.r, { to: to.r });
      Object.assign(card.s, { to: to.s });
      card.dim.to = shade;
      for (const at of ["x", "y", "r", "s", "dim"]) card[at].step(ms);
      const cw = lie.cw, css = [`translate(${(card.x.at - cw / 2).toFixed(1)}px, ${(card.y.at - cw * 0.71).toFixed(1)}px) rotate(${card.r.at.toFixed(2)}deg) scale(${card.s.at.toFixed(3)})`, alpha.toFixed(2), clamp(card.dim.at, 0, 1).toFixed(2), String(to.z)].join("|");
      if (css !== card.was) {
        card.was = css;
        [el.style.transform, el.style.opacity, , el.style.zIndex] = css.split("|");
        el.style.setProperty("--shade", css.split("|")[2]);
      }
      el.classList.toggle("is-held", state === "held");
      el.classList.toggle("is-ready", !card.opening && card.up && state === "hand");
      const label = piled(card) ? "All openings" : card.name;
      if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
      el.disabled = state === "thrown" || state === "gone" || !(card.up || piled(card));
    }
  }

  // ----- The hand -------------------------------------------------------------

  let finger = null; // { id, card, x, y, far, speed, at }
  const spot = (event) => { const box = study.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; };
  function grab(card, event) {
    if (finger || event.button || card.state !== "hand") return;
    event.preventDefault();
    if (run.length) hurry();
    const at = spot(event);
    finger = { id: event.pointerId, card, ...at, far: 0, speed: 0, when: now };
    if (card.state !== "hand" || piled(card)) return;
    Object.assign(card, { state: "held", finger: at, off: { x: card.x.at - at.x, y: card.y.at - at.y } });
  }
  function follow(event) {
    if (event.pointerId !== finger?.id) return;
    const at = spot(event), { card } = finger, ms = Math.max(1, event.timeStamp - (finger.stamp ?? event.timeStamp - 16));
    finger.far = Math.max(finger.far, Math.hypot(at.x - finger.x, at.y - finger.y));
    finger.speed = finger.speed * 0.6 + ((at.y - (card.finger?.y ?? at.y)) / ms) * 0.4;
    finger.stamp = event.timeStamp;
    if (card.state === "held") card.finger = at;
  }
  // Let go over the board, flicked at it or only tapped, a card is played.
  function release(event) {
    if (event.pointerId !== finger?.id) return;
    const { card, far, speed } = finger, tapped = far < 8, lost = event.type === "pointercancel";
    finger = null;
    if (card.state !== "held") { if (!lost && tapped) toss(card); return; }
    card.state = "hand";
    if (card.leaves) return drop(card);
    if (!lost && (tapped || (speed < -0.45 && far > 24) || over({ x: card.finger.x + card.off.x, y: card.finger.y + card.off.y }))) toss(card);
  }
  // Someone who is ahead of the men gets them there at once.
  function hurry() {
    while (run.length) step();
    if (due) due.at = now;
  }
  function step() {
    const { san, card } = run.shift();
    put(san);
    if (!run.length) arrive(card);
  }

  // A man moved by hand.
  function play(uci) {
    if (!free()) return;
    quiet = false;
    const could = hand.filter((card) => card.state !== "thrown" && ready(card)), move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    turn++;
    show({ lastMove: move.lan });
    const sans = chess.history().slice(base), fit = could.filter((card) => sans.every((san, i) => san === card.sans[i]));
    if (fit.length === 1 || fit.some((card) => card.sans.length === sans.length)) {
      const card = fit.find((it) => it.sans.length === sans.length) || fit[0];
      if (card.state === "held") card.state = "hand";
      return commit(card, sans.length, { landed: true });
    }
    settle(...fit);
    if (fit.length) {
      const { sans: line } = fit[Math.floor(Math.random() * fit.length)];
      due = { at: now + REPLY, san: line[sans.length], then: () => { for (const card of fit) card.up = card.sans[sans.length] === chess.history().at(-1); show({ lastMove: chess.history({ verbose: true }).at(-1).lan }); } };
      return;
    }
    stage = "play";
    keep = chess.history().length;
    void pass();
  }

  // ----- Nobody has touched it yet: a card is thrown, and all goes back -------

  let demo = null, waited = 0, shows = 0, touched = false;
  function lead(ms) {
    if (touched || stillMotion() || shows > SHOWS) return;
    waited += ms;
    if (!demo) {
      const card = hand.find((it) => it.name === OPENINGS[shows % OPENINGS.length].name && it.state === "hand" && it.up);
      if (waited < IDLE || !card || shows === SHOWS) return;
      shows++;
      demo = { card, at: 0, from: { x: card.x.at, y: card.y.at + lie.cw * 0.1 } };
    }
    demo.at += ms;
    const { card, at, from } = demo, k = ease(clamp((at - 300) / 640, 0, 1)), x = from.x + (lie.x + lie.s / 2 - from.x) * k, y = from.y + (lie.y + lie.s * 0.6 - from.y) * k;
    if (at < 980) {
      tip.style.opacity = Math.min(1, at / 200);
      tip.style.transform = `translate(${x}px, ${y}px)`;
      if (at > 220) Object.assign(card, { state: "held", finger: { x, y }, off: { x: 0, y: -lie.cw * 0.1 } });
    } else if (!demo.thrown) {
      demo.thrown = true;
      tip.style.opacity = 0;
      card.state = "hand";
      commit(card);
    }
    if (at > SHOW) { demo = null; waited = 0; again(); }
  }
  // Whoever touches it takes it over from where it stands.
  function touch() {
    if (touched || stage === "off") return;
    touched = true;
    quiet = false;
    tip.style.opacity = 0;
    if (demo?.card.state === "held") demo.card.state = "hand";
    demo = null;
  }

  // ----- Every frame ----------------------------------------------------------

  let stirs = null; // the man that a card held over the board would move
  function aim() {
    const card = finger?.card || demo?.card;
    if (card?.state !== "held" || !ready(card) || !over({ x: card.finger.x + card.off.x, y: card.finger.y + card.off.y }) || stage === "won") return void (stirs = null);
    const san = card.sans[chess.history().length - base];
    if (stirs?.san !== san) stirs = { san, from: chess.moves({ verbose: true }).find((it) => it.san === san)?.from };
  }
  const reach = (man) => 60 + 70 * Math.hypot(man.home.x - fallen.king.home.x, man.home.y - fallen.king.home.y);
  function direct(man) {
    if (fallen?.king === man && now >= fallen.at) {
      if (!fallen.hit && man.turn.at * fallen.way > 60) { fallen.hit = now; if (!quiet) playSound("capture"); for (const it of men.all()) if (!it.black) it.hop = now + reach(it); }
      return { turn: 86 * fallen.way, x: 0.1 * fallen.way, slow: true };
    }
    if (fallen?.hit && man.black && now >= fallen.hit + reach(man)) {
      const { x } = man.home, way = x < 1 ? 1 : x > 7 ? -1 : Math.sign(x - fallen.king.home.x) || fallen.way;
      return { turn: 86 * way, x: 0.1 * way };
    }
    if (stirs?.from === man.square) return { lift: 0.24 };
    return {};
  }
  function measure() {
    const all = study.getBoundingClientRect(), a = board.board.getBoundingClientRect(), b = slot.getBoundingClientRect();
    if (!a.width || !b.width) return;
    const cw = Math.round(clamp(Math.min(b.width / 3.3, b.height / 1.5), 78, 172));
    lie = { x: a.left - all.left, y: a.top - all.top, s: a.width, hand: { x: b.left - all.left, y: b.top - all.top, w: b.width, h: b.height }, cw };
    table.style.setProperty("--cw", `${cw}px`);
  }
  let before = null;
  function frame(t) {
    const ms = Math.min(64, t - (before ?? t));
    before = now = t;
    measure();
    if (!hand.length && stage === "start") deal();
    lead(ms);
    while (run.length && now >= run[0].at) step();
    if (due && now >= due.at) {
      const { san, then } = due;
      due = null;
      put(san);
      then();
    }
    paintCards(ms);
    aim();
    men.paint(now, ms, direct);
    learn();
  }

  const doc = new AbortController();
  function listen() {
    const { signal } = doc, on = (kind, fn) => document.addEventListener(kind, fn, { signal });
    on("pointermove", follow);
    on("pointerup", release);
    on("pointercancel", release);
    study.addEventListener("pointerdown", () => { touch(); if (run.length || due) hurry(); }, { capture: true, signal });
    study.addEventListener("keydown", touch, { capture: true, signal });
    host.addEventListener("click", (event) => {
      if (stage === "off") return;
      const act = event.target.closest("[data-start]")?.dataset.start, sans = chess.history().slice(0, keep);
      if (act === "go") void actions.go({ name: sans.length ? OPENINGS.find((it) => it.sans.every((san, i) => san === sans[i]))?.name || "" : "", color: "white", sans });
      else if (act) actions[act]?.();
    }, { signal });
  }

  return {
    open() {
      if (!men) { men = createMen({ board, stack, shelf: false }); listen(); }
      host.classList.add("rep-start");
      host.innerHTML = html`<header class="start-head"><h2 class="start-title" aria-live="polite"></h2></header><div class="rep-hand"></div><footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button></footer>`;
      title = host.querySelector(".start-title");
      slot = host.querySelector(".rep-hand");
      study.append(table);
      table.replaceChildren(tip);
      hand = [];
      board.setOrientation("white");
      board.board.classList.add("is-dealt");
      measure();
      quiet = true;
      name = "";
      again();
      quiet = !touched;
      halt?.();
      halt = clock.every((t) => { frame(t); return true; });
    },
    play,
    stop() {
      halt?.();
      halt = null;
      stage = "off";
      turn++;
      run = [];
      due = finger = demo = null;
      table.remove();
      host.classList.remove("rep-start");
      board.board.classList.remove("is-dealt");
    },
    // For checking.
    peek: () => ({ stage, chess, hand, lie, run, due, men, name, ready, positionOf }),
  };
}
