import "./scout-opponent.css";
import { Chess } from "chess.js";
import { squareCenter } from "../../board-arrows.js";
import { inkArrow, inkRing } from "../../board/ink.js";
import { parseFenBoard, pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { html } from "../../html.js";
import { createFinale } from "./finale.js";
import { MOVE, boardTranslate, createWalk, menOf, spotAt } from "./men.js";
import { WORTH, centerOf, nameOf, pickReply } from "./position-marks.js";
import { positionThumbnail } from "./position-thumbnail.js";
import { OLD_GAMES, beaten, chased, chasesOf, habitReply, queenOf, soundOnes } from "./scout-habit.js";
import { createArm, createOctopus } from "./scout-octopus.js";
import { answersTo } from "./sparring.js";
import { TAU, curve, inOut, lerp, out, ribbon, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: read how an opponent plays, then meet it. An octopus
// holds the games it lost. Turn one over and it runs across the board, its queen
// leaving ink; after a few the ink says what it does every time. Then the visitor
// plays it, and it does. Distances are in squares.

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mix = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });
const HAND = 7;

const gameOf = (moves) => {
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
function createTrail(parent, lean) {
  const el = svgEl("g", { class: "queen-trail" }, parent), line = svgEl("path", {}, el), fell = svgEl("path", { class: "fell" }, el);
  return { el, draw(game, time) { const { d, end } = trailOf(game, time, lean); line.setAttribute("d", d); fell.setAttribute("d", end); } };
}

export function mountShow({ host, board, clock, line, tell, title }) {
  const { tween, wait, every } = clock, stack = board.board.parentElement, panel = line.parentElement;
  const finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const seat = document.createElement("div"), hand = document.createElement("div"), omen = document.createElement("div"), reel = document.createElement("div");
  seat.className = "octopus-seat";
  line.after(seat);
  hand.className = "old-games";
  omen.className = "omen";
  omen.innerHTML = `${pieceSvg("q")}<b></b>`;
  reel.className = "reel-men";
  const layer = svgEl("svg", { class: "ink-layer", "aria-hidden": "true" });
  host.append(omen, layer, hand);
  const scene = svgEl("g", {}, layer), trails = svgEl("g", { class: "trails" }, scene), drops = svgEl("g", {}, scene), aim = svgEl("g", { class: "chase-aim" }, scene), arm = createArm(scene), stand = svgEl("g", {}, scene);
  const octopus = createOctopus({ parent: stand, clock });
  let chess = new Chess(), over = false, resting = "cool", square = 80, foot = { x: 9, y: 4 }, size = 0.01, rate = 1, scares = [];
  let work = new AbortController(), hint = null, reading = null, walking = null, held = null, hover = null, aims = [], own = null;
  const shivers = new Map(), stopped = (error) => { if (error?.name !== "AbortError") throw error; };
  const manOn = (at) => board.squares.get(at)?.querySelector(".piece:not(.piece-caught)");
  const lookAt = (at) => { const spot = typeof at === "string" ? centerOf(at) : at; octopus.look((spot.x - foot.x) / 3, (spot.y - foot.y + 108 * size) / 3); };
  const fresh = () => !chess.history().length;

  // ----- Its old games --------------------------------------------------------

  const cards = [];
  function deal(moves) {
    const game = gameOf(moves), el = document.createElement("button");
    el.type = "button";
    el.className = "old-game";
    el.setAttribute("aria-label", `Old game: ${moves}`);
    el.innerHTML = html`<span class="old-face">${positionThumbnail(game.fen, "white", { parseFenBoard, pieceSvg })}<svg class="old-trail" viewBox="0 0 8 8" aria-hidden="true"></svg></span>`;
    createTrail(el.querySelector("svg.old-trail"), 0).draw(game);
    hand.append(el);
    const card = { ...game, el, read: false, trail: createTrail(trails, ((cards.length % 5) - 2) * 0.035) };
    cards.push(card);
    if (cards.length > HAND) { const [old] = cards.splice(0, 1); old.el.remove(); old.trail.el.remove(); }
    return card;
  }
  // How often its queen came to the square it likes best.
  function countOf(more = null) {
    const all = [...cards.filter(({ read }) => read), ...(more ? [more] : [])], came = all.filter((it) => it.came?.square === "f6");
    return { times: came.length, of: all.length, move: came.at(-1) ? Math.floor(came.at(-1).came.ply / 2) + 1 : 2 };
  }
  function count(more = null) {
    const { times, of, move } = countOf(more);
    omen.querySelector("b").textContent = `${times}×`;
    if (times) title(`${move}…Qf6 in ${times} of ${of} ${of === 1 ? "game" : "games"}`);
  }
  const pop = (el, by = 1.35) => stillMotion() || el.animate({ scale: ["1", String(by), "1"] }, { duration: 320, easing: "cubic-bezier(.3,1.5,.5,1)" });
  const showOmen = () => { const { times } = countOf(); omen.classList.toggle("is-on", times > 0 && !over && queenOf(chess) === "d8" && !chess.get("f6")); omen.classList.remove("is-true"); };
  const markNext = (on) => { const next = on && cards.find(({ read }) => !read); for (const card of cards) card.el.classList.toggle("is-next", card === next); };

  // Runs an old game over the board. Another card, or a hand on the board, ends
  // it at once; its ink stays.
  async function read(card, { mine = true } = {}) {
    if (reading?.card === card || (chess.turn() === "b" && !over)) return;
    reading?.stop();
    await walking;
    if (reading || (chess.turn() === "b" && !over)) return;
    const stop = new AbortController(), { signal } = stop, first = !card.read, whole = fresh();
    let counted = !first;
    const land = () => {
      if (counted) return;
      counted = card.read = true;
      card.el.classList.add("is-read");
      if (whole) { count(); if (card.came?.square === "f6") { omen.classList.add("is-on"); pop(omen.querySelector("b"), 1.6); } }
    };
    const close = () => { reel.remove(); stack.classList.remove("is-walking"); card.el.classList.remove("is-open"); card.trail.draw(card); land(); reading = null; if (!over) octopus.feel(resting); };
    reading = { card, stop: () => { stop.abort(); if (reading?.card === card) close(); } };
    markNext(false);
    card.el.classList.add("is-open");
    reel.innerHTML = html`${card.men.map(({ piece }) => html`<span class="reel-man">${pieceSvg(piece)}</span>`)}`;
    const pace = (time) => {
      card.men.forEach((man, i) => {
        const el = reel.children[i], { x, y, moving, fallen } = spotAt(man, time);
        el.style.transform = `${boardTranslate(x, y)} scale(${(1 + (moving ? 0.1 : 0)) * (1 - 0.4 * fallen)})`;
        el.style.zIndex = moving ? 2 : 1;
        el.style.opacity = 1 - fallen;
      });
      if (first) card.trail.draw(card, time);
    };
    pace(0);
    stack.append(reel);
    stack.classList.add("is-walking");
    if (first) octopus.feel("watch");
    lookAt({ x: foot.x + 2, y: foot.y - 60 * size });
    const plain = (k) => k, { ply } = card.came, seen = ply + 1;
    try {
      await tween(105 * seen, (_, k) => { pace(seen * k); if (k > 0.5) lookAt("f6"); }, { signal, ease: plain });
      land();
      if (mine) playSound("move");
      octopus.feel("caught");
      octopus.jolt(0.6);
      await wait(first ? 260 : 120, signal);
      await tween(Math.min(1150, 100 * (card.long - seen)), (_, k) => { const time = lerp(seen, card.long, k); pace(time); lookAt(spotAt(card.queen, time)); }, { signal, ease: plain });
      splash(centerOf(card.queen.stops.at(-1).square), 10);
      if (mine) playSound("capture");
      octopus.feel("oops");
      octopus.jolt(1);
      await wait(520, signal);
      if (whole) await tween(300, (k) => { pace(card.long * (1 - k)); card.trail.draw(card); }, { signal });
      close();
    } catch (error) { stopped(error); }
  }
  hand.addEventListener("click", (event) => { const card = cards.find(({ el }) => el === event.target.closest(".old-game")); if (card) { hint?.abort(); void read(card).then(() => rest(1200)); } });
  // Sweeping over them turns them over one after another.
  let swept = null;
  hand.addEventListener("pointermove", (event) => {
    if (!fresh() || (event.pointerType !== "mouse" && !event.buttons)) return;
    const el = document.elementFromPoint(event.clientX, event.clientY)?.closest(".old-game"), card = cards.find((it) => it.el === el);
    if (!card || card === swept) return;
    swept = card;
    hint?.abort();
    void read(card).then(() => rest(1200));
  });
  hand.addEventListener("pointerleave", () => { swept = null; });

  // ----- Men and ink on the board ---------------------------------------------

  const stir = (at, frames, options) => {
    const man = manOn(at);
    if (!man || stillMotion()) return null;
    const cell = board.squares.get(at);
    cell.classList.add("is-stirred");
    const run = man.animate(frames, options);
    run.finished.catch(() => {}).then(() => { if (!shivers.has(at)) cell.classList.remove("is-stirred"); });
    return run;
  };
  function shiver(at = null) {
    for (const [on, run] of shivers) if (on !== at) { run?.cancel(); shivers.delete(on); board.squares.get(on).classList.remove("is-stirred"); }
    if (at && !shivers.has(at)) shivers.set(at, stir(at, { translate: ["-3% 0", "3% -1%", "-2% 1%", "3% 0", "-3% 0"], rotate: ["-4deg", "4deg", "-2deg", "4deg", "-4deg"] }, { duration: 210, iterations: Infinity }));
  }
  const nudge = (at) => stir(at, [{ translate: "0 0", rotate: "0deg" }, { translate: "0 -22%", rotate: "-9deg", offset: 0.22 }, { translate: "0 0", rotate: "6deg", offset: 0.45 }, { translate: "0 -13%", rotate: "-5deg", offset: 0.65 }, { translate: "0 0", rotate: "0deg" }], { duration: 760, easing: "ease-out" });
  function splash({ x, y }, many = 12, far = 1) {
    if (stillMotion()) return;
    const bits = Array.from({ length: many }, (_, i) => ({ el: svgEl("circle", { class: "queen-ink", r: 0.05 + 0.035 * ((i * 5) % 4) }, drops), a: i * 2.4, far: far * (0.4 + 0.16 * ((i * 7) % 6)) }));
    void tween(620, (_, k) => bits.forEach(({ el, a, far: long }) => {
      el.setAttribute("transform", `translate(${x + Math.cos(a) * long * out(k)} ${y + Math.sin(a) * long * out(k) * 0.85 + 0.5 * k * k}) scale(${1 - 0.5 * k})`);
      el.style.opacity = Math.min(1, (1 - k) * 3);
    })).then(() => bits.forEach(({ el }) => el.remove()));
  }
  function inkOwn() {
    own ||= createTrail(scene, 0.02);
    scene.insertBefore(own.el, drops);
    own.draw(gameOf(chess.history().join(" ")));
  }
  // From where a man stands, or would, to the queen.
  function pointAt(from, to) {
    const old = aim.querySelector(".is-line");
    old?.remove();
    if (!from) return;
    const el = svgEl("path", { class: "is-line", transform: "scale(.08)" }, aim), hop = Math.abs((centerOf(from).x - centerOf(to).x) * (centerOf(from).y - centerOf(to).y)) === 2;
    void tween(150, (k) => el.setAttribute("d", inkArrow({ from: squareCenter(from, "white"), to: squareCenter(to, "white"), elbow: hop ? 1 : 0, short: 3, upto: Math.max(0.02, k), scale: 0.95 })));
  }

  // ----- The visitor picks something up ---------------------------------------

  function noticeHeld(at) {
    held = at;
    hover = null;
    hint?.abort();
    aim.innerHTML = "";
    aims = [];
    shiver();
    if (!at) return void octopus.feel(resting);
    const queen = queenOf(chess);
    if (!queen || queen === "d8") return void octopus.feel("watch");
    aims = [...new Set([...chasesOf(chess, queen).filter(({ from }) => from === at).map(({ to }) => to), ...(board.legalMoves.includes(at + queen) ? [queen] : [])])];
    for (const to of aims) {
      const el = svgEl("path", { transform: "scale(.08)" }, aim);
      void tween(240, (k) => el.setAttribute("d", inkRing(squareCenter(to, "white"), Math.max(0.02, k))));
    }
    octopus.feel(aims.length ? "uneasy" : resting === "cool" ? "watch" : resting);
    if (aims.length) octopus.jolt(0.35);
    lookAt(at);
  }
  // Every square a man is held over is an answer already.
  function noticeOver(at) {
    if (at === hover || !held) return;
    hover = at;
    const queen = queenOf(chess), hit = aims.includes(at);
    pointAt(hit && at !== queen ? at : null, queen);
    shiver(hit ? queen : null);
    octopus.feel(hit ? (at === queen ? "oops" : "scared") : aims.length ? "uneasy" : "watch");
    if (hit) octopus.jolt(0.5);
  }
  const squareUnder = (event) => {
    const box = board.board.getBoundingClientRect(), x = Math.floor(((event.clientX - box.left) / box.width) * 8), y = Math.floor(((event.clientY - box.top) / box.height) * 8);
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(x, y) : null;
  };
  host.addEventListener("pointermove", (event) => {
    if (over || reading) return;
    const box = board.board.getBoundingClientRect();
    if (chess.turn() === "w") lookAt({ x: (event.clientX - box.left) / square, y: (event.clientY - box.top) / square });
    if (held) noticeOver(squareUnder(event));
  });
  board.board.addEventListener("pointerdown", () => {
    reading?.stop();
    // A press while it dithers makes it hurry.
    if (chess.turn() === "b" && !over) { rate = 2.6; octopus.jolt(0.6); } else rest(6000);
  }, true);

  // ----- Its arm --------------------------------------------------------------

  const shoulder = () => ({ x: foot.x, y: foot.y - 80 * size });
  async function go(to, { signal, ms = 150 + 45 * gap(arm, to), shaky = 0 } = {}) {
    const from = { x: arm.x, y: arm.y }, bow = Math.min(0.7, gap(from, to) * 0.12);
    await tween(ms / rate, (k, raw) => Object.assign(arm, { x: lerp(from.x, to.x, k) + Math.sin(raw * 40) * 0.035 * shaky, y: lerp(from.y, to.y, k) - Math.sin(Math.PI * k) * bow }), { signal });
  }
  const close = (on, signal) => { const from = arm.grip; return tween(80, (k) => { arm.grip = lerp(from, on ? 1 : 0, k); }, { signal }); };
  // Carries a man along a move as far as `upto`; resolves to ways of putting it.
  async function lift(uci, { signal, upto = 1, shaky = 0, slow = 1 }) {
    const from = centerOf(uci.slice(0, 2)), to = centerOf(uci.slice(2, 4)), cell = board.squares.get(uci.slice(0, 2)), man = manOn(uci.slice(0, 2));
    arm.busy = true;
    await go(from, { signal, shaky });
    await close(true, signal);
    cell.classList.add("is-carried");
    const at = { ...from };
    const put = (spot, up = 0) => {
      Object.assign(at, spot);
      man.style.transform = `translate(${(at.x - from.x) * square}px, ${(at.y - from.y - up) * square}px) scale(${1 + 0.4 * up})`;
      Object.assign(arm, { x: at.x, y: at.y - up });
      lookAt(at);
    };
    const drop = () => { cell.classList.remove("is-carried"); man.style.transform = ""; };
    signal.addEventListener("abort", drop, { once: true });
    const end = mix(from, to, upto);
    await tween(((210 + 55 * gap(from, end)) * slow) / rate, (k, raw) => put({ x: lerp(from.x, end.x, k) + Math.sin(raw * 34) * 0.03 * shaky, y: lerp(from.y, end.y, k) + Math.cos(raw * 27) * 0.02 * shaky }, 0.22 * Math.sin(Math.PI * Math.min(1, raw * (upto < 1 ? 0.5 : 1)))), { signal });
    return {
      drop,
      dither: (ms) => tween(ms / rate, (_, raw) => put({ x: end.x + Math.sin(raw * 22) * 0.06, y: end.y + Math.cos(raw * 15) * 0.03 }, 0.22), { signal }),
      back: async (ms) => { const here = { ...at }; await tween(ms / rate, (k) => put(mix(here, from, k), 0.22 * (1 - k)), { signal }); drop(); },
    };
  }
  async function playOut(uci, options) {
    const carried = await lift(uci, options);
    carried.drop();
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci, carried: true });
    stir(move.to, { scale: ["1.12", ".94", "1"] }, { duration: 190 });
    void close(false).then(() => { arm.busy = false; });
    if (move.piece === "q") { inkOwn(); splash(centerOf(move.to), 7, 0.7); }
    return move;
  }

  // ----- The game -------------------------------------------------------------

  function show({ lastMove = null, carried = false, back = false, ending } = {}) {
    const fen = chess.fen();
    over = chess.isGameOver() || !!ending;
    panel.classList.toggle("is-playing", !fresh());
    layer.classList.toggle("is-playing", !fresh());
    noticeHeld(null);
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !over ? localBoardInfo(fen).legal_moves : [] });
    tell(chess, ending);
    showTaken(chess);
    if (!omen.classList.contains("is-true")) showOmen();
    if (chess.isCheck() && !chess.isCheckmate()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  function calm() {
    hint?.abort();
    reading?.stop();
    markNext(false);
    work.abort();
    work = new AbortController();
    arm.busy = false;
    arm.grip = 0;
    rate = 1;
    return work.signal;
  }

  async function play(uci) {
    const signal = calm(), move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    try {
      lookAt(move.to);
      if (move.captured === "q") await caught(move, signal);
      if (chess.isGameOver()) return void await end(signal);
      if (beaten(chess)) return void await resign(signal);
      if (chased(chess)) await answerChase(move, signal);
      else await answer(signal);
      if (signal.aborted) return;
      if (chess.isGameOver()) return void await end(signal);
      if (beaten(chess)) return void await resign(signal);
      rest(4200);
    } catch (error) { stopped(error); }
  }

  async function answer(signal, plan = habitReply(chess, scares.length)) {
    const asked = plan?.uci ? null : answersTo(chess.fen());
    resting = "cool";
    octopus.feel(plan?.out || plan?.meal ? "proud" : "cool");
    await wait(220, signal);
    const uci = plan?.uci || pickReply(soundOnes(chess, await asked)).uci;
    if (signal.aborted) return;
    const known = plan?.out && countOf().times;
    await playOut(uci, { signal, slow: plan?.out ? 1.1 : 0.8 });
    octopus.jolt(0.4);
    if (known && uci.endsWith("f6")) await comeTrue(signal);
    else if (!plan?.out) return;
    if (!held) octopus.feel("cool");
  }
  // The queen lands where the ink said it would.
  async function comeTrue(signal) {
    count(gameOf(chess.history().join(" ")));
    omen.classList.add("is-on", "is-true");
    pop(omen, 1.25);
    splash(centerOf("f6"), 16, 1.3);
    pop(manOn("f6"), 1.25);
    try { await wait(1900, signal); } finally { omen.classList.remove("is-on", "is-true"); }
  }

  async function answerChase(move, signal) {
    const queen = queenOf(chess), ply = chess.history().length;
    scares.push(ply);
    const plan = habitReply(chess, scares.length);
    resting = "uneasy";
    octopus.feel("scared");
    octopus.jolt(1);
    shiver(queen);
    pointAt(move.to, queen);
    lookAt(queen);
    await wait(420 / rate, signal);
    if (plan?.caught && !plan.uci) {
      octopus.feel("oops");
      await wait(500 / rate, signal);
      shiver();
      return void await answer(signal, null);
    }
    if (!plan?.uci) return void await answer(signal, null);
    if (plan.doubt && plan.doubt !== plan.uci) {
      octopus.feel("think");
      const doubt = await lift(plan.doubt, { signal, upto: 0.6, shaky: 0.5 });
      await doubt.dither(240);
      octopus.feel("scared");
      await doubt.back(190);
    }
    aim.innerHTML = "";
    shiver();
    await playOut(plan.uci, { signal, shaky: 1 });
    // The moment it lets go, it sees what it has done.
    const now = queenOf(chess);
    if (now && chess.isAttacked(now, "w")) {
      await wait(150, signal);
      if (held) return;
      resting = "scared";
      octopus.feel("oops");
      octopus.jolt(1);
      lookAt(now);
    } else if (!held) octopus.feel(resting);
  }

  async function caught(move, signal) {
    inkOwn();
    splash(centerOf(move.to), 26, 2);
    playSound("capture");
    board.board.animate({ translate: ["0 0", "-3px 2px", "3px -1px", "-1px 0", "0 0"] }, { duration: 220 });
    resting = "uneasy";
    octopus.feel("oops");
    octopus.jolt(1.6);
    await wait(650, signal);
  }

  // Left alone, the next card asks to be turned; later a man that can reach the
  // queen stirs, and the octopus sees it first.
  function rest(ms) {
    hint?.abort();
    const { signal } = hint = new AbortController();
    void wait(ms, signal).then(async () => {
      if (over || chess.turn() !== "w" || held || reading) return;
      if (fresh()) {
        markNext(true);
        if (countOf().of < 3) return;
        nudge("e2");
        return void rest(3800);
      }
      const queen = queenOf(chess);
      if (!queen || queen === "d8") return;
      const grab = chess.moves({ verbose: true }).find(({ to }) => to === queen), best = grab || chasesOf(chess, queen).sort((a, b) => WORTH[a.piece] - WORTH[b.piece])[0];
      if (!best) return;
      nudge(best.from);
      lookAt(best.from);
      octopus.feel("uneasy");
      octopus.jolt(0.5);
      await wait(1300, signal).finally(() => { if (!held && !over) octopus.feel(resting); });
      rest(3800);
    }).catch(stopped);
  }

  // ----- How it ends ----------------------------------------------------------

  // It lays its king down, and this game joins the ones it lost.
  async function resign(signal) {
    const moves = chess.history().join(" ");
    show({ lastMove: board.lastMove, carried: true, ending: `Won in ${Math.ceil(chess.history().length / 2)}` });
    const at = chess.board().flat().find((man) => man?.type === "k" && man.color === "b").square, man = manOn(at), spot = centerOf(at);
    octopus.feel(resting = "beaten");
    aim.innerHTML = "";
    await wait(250, signal);
    arm.busy = true;
    await go({ x: spot.x + 0.3, y: spot.y - 0.3 }, { signal });
    board.squares.get(at).classList.add("is-falling");
    void go({ x: spot.x - 0.05, y: spot.y - 0.1 }, { ms: 200 }).catch(stopped).then(() => { arm.busy = false; });
    let hit = false;
    await tween(560, (_, k) => {
      man.style.transform = `rotate(${-84 * (k < 0.6 ? (k / 0.6) ** 2 : 1 - 0.14 * Math.sin(Math.PI * (k - 0.6) / 0.4))}deg)`;
      if (k >= 0.6 && !hit) { hit = true; playSound("capture"); }
    }, { signal });
    playSound("complete");
    await keep(moves, signal);
  }
  async function keep(moves, signal) {
    if (!gameOf(moves).came) return;
    const card = deal(moves), box = stack.getBoundingClientRect();
    card.read = true;
    card.el.classList.add("is-read");
    card.trail.draw(card);
    own?.el.remove();
    own = null;
    place();
    const to = card.el.getBoundingClientRect(), big = box.width / (to.width || 1);
    if (stillMotion()) return;
    await card.el.animate([
      { translate: `${box.left - to.left + (box.width - to.width) / 2}px ${box.top - to.top + (box.height - to.height) / 2}px`, scale: String(big), opacity: 0, zIndex: 20 },
      { translate: `${box.left - to.left + (box.width - to.width) / 2}px ${box.top - to.top + (box.height - to.height) / 2}px`, scale: String(big * 0.8), opacity: 1, zIndex: 20, offset: 0.35 },
      { translate: "0 0", scale: "1", opacity: 1, zIndex: 20 },
    ], { duration: 1050, easing: "cubic-bezier(.5,0,.2,1)" }).finished.catch(() => {});
    if (!signal.aborted) octopus.jolt(1);
  }
  async function end(signal) {
    aim.innerHTML = "";
    shiver();
    resting = "watch";
    if (!chess.isCheckmate()) return void octopus.feel("watch");
    const won = chess.turn() === "b";
    octopus.feel(won ? "beaten" : "proud");
    await finale.mate(chess, { won });
    if (won && !signal.aborted) await keep(chess.history().join(" "), signal);
  }

  function rewind(plies) {
    calm();
    walking = walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const { length } = chess.history(), last = chess.history({ verbose: true }).at(-1);
      scares = scares.filter((ply) => ply <= length);
      resting = "cool";
      omen.classList.remove("is-true");
      show({ back: true, lastMove: last ? last.from + last.to : null });
      if (queenOf(chess) === "d8") { own?.el.remove(); own = null; } else inkOwn();
      if (!length) count();
    }).then(() => { walking = null; });
    rest(4200);
  }

  // ----- The room -------------------------------------------------------------

  const ask = host.querySelector(".first-ask");
  function place() {
    const box = host.getBoundingClientRect(), area = board.board.getBoundingClientRect();
    if (!area.width) return;
    square = area.width / 8;
    scene.setAttribute("transform", `translate(${area.left - box.left} ${area.top - box.top}) scale(${square})`);
    // Beside the board it stands over the question; under it, on a seat of its
    // own; where there is no room, on the far edge of the board. The games are
    // to its right, or to its left at the edge of the page.
    const its = seat.getBoundingClientRect(), words = ask.getBoundingClientRect(), title2 = ask.querySelector("h2").getBoundingClientRect(), rule = ask.querySelector(".written-line").getBoundingClientRect();
    const sides = Math.max(...[...ask.querySelectorAll(".seg-btn")].map((it) => it.getBoundingClientRect().right), words.left);
    let tall, spot, room;
    const right = (end, most) => { room = { left: spot.x + tall * 0.47, right: end, y: spot.y - tall * 0.44, most }; };
    if (its.height) {
      tall = its.height - 4;
      spot = { x: its.left + tall * 0.46, y: its.bottom - 4 };
      right(its.right - 6, its.height * 0.62);
    } else if (words.bottom < area.top + 9) {
      tall = Math.min(96, area.top - rule.bottom - 1);
      spot = { x: words.right - tall * 0.42, y: area.top + 1 };
      const right2 = spot.x - tall * 0.46, most = Math.min(tall * 0.74, 48);
      room = { left: Math.max(right2 - most * 2.7, sides + 10), right: right2, y: spot.y - most * 0.62, most };
    } else if (title2.top > area.bottom) {
      tall = Math.min(170, title2.bottom - area.bottom - 30, (rule.bottom - area.bottom) * 0.9);
      const side = box.right - words.right;
      if (side > 90) { tall = Math.min(170, side * 0.95); spot = { x: words.right + side / 2, y: rule.bottom + 40 }; } else spot = { x: words.right - tall * 0.42, y: title2.bottom };
      room = { left: spot.x - tall * 0.5 - 250, right: spot.x - tall * 0.5, y: title2.top + title2.height / 2 - 18, most: 84 };
    } else {
      tall = Math.min(270, title2.top - Math.max(0, box.top) - 60);
      spot = { x: title2.left + tall * 0.44, y: title2.top - 34 };
      if (tall < 120) { tall = Math.max(70, Math.min(140, title2.bottom - box.top)); spot = { x: words.right - tall * 0.6, y: title2.bottom }; const most = Math.min(tall * 0.5, title2.top - box.top - 12); room = { left: spot.x - tall * 0.5 - 170, right: spot.x - tall * 0.5, y: title2.top - 4 - most / 2, most }; } else right(Math.min(box.right - 24, words.right + 90), Math.min(124, tall * 0.48));
    }
    const wide = room.right - room.left, many = Math.max(1, cards.length - 1), card = Math.min(room.most, Math.max(wide * 0.36, Math.min(44, wide * 0.6))), step = Math.min(card * 1.04, (wide - card) / many);
    hand.style.setProperty("--card", `${card}px`);
    hand.style.setProperty("--step", `${step}px`);
    hand.style.width = `${card + step * many}px`;
    hand.style.transform = `translate(${room.left - box.left}px, ${room.y - box.top - card / 2}px)`;
    cards.forEach(({ el }, i) => { el.style.setProperty("--i", i); el.style.setProperty("--off", i - many / 2); });
    const f6 = centerOf("f6");
    omen.style.width = omen.style.height = `${square}px`;
    omen.style.transform = `translate(${area.left - box.left + (f6.x - 0.5) * square}px, ${area.top - box.top + (f6.y - 0.5) * square}px)`;
    foot = { x: (spot.x - area.left) / square, y: (spot.y - area.top) / square };
    size = tall / 205 / square;
    stand.setAttribute("transform", `translate(${foot.x} ${foot.y}) scale(${size})`);
    if (!arm.busy) Object.assign(arm, shoulder());
  }
  for (const moves of OLD_GAMES) deal(moves);
  const layout = new ResizeObserver(place);
  for (const el of [board.board, ask, host, seat]) layout.observe(el);
  place();
  let before = null;
  every((t) => {
    const ms = Math.min(64, t - (before ?? t)), k = 1 - Math.exp(-ms / 70);
    before = t;
    const now = board.dragFrom || board.selected || null;
    if (now !== held && !over && chess.turn() === "w") noticeHeld(now);
    const root = shoulder();
    if (!arm.busy) Object.assign(arm, { x: lerp(arm.x, root.x, k), y: lerp(arm.y, root.y, k) });
    arm.paint(root, size, t);
    return true;
  });
  // A poke is felt.
  octopus.el.addEventListener("pointerdown", () => { octopus.jolt(1.6); splash({ x: foot.x, y: foot.y - 40 * size }, 8, 0.8); });

  show();
  // It comes up sure of itself, holding its games. One turns over, then another.
  void (async () => {
    const { signal } = hint = new AbortController();
    if (!stillMotion()) cards.forEach(({ el }, i) => el.animate([{ opacity: 0, translate: "-90% 20%", scale: "0.4" }, { opacity: 1, translate: "0 0", scale: "1" }], { duration: 380, delay: 320 + i * 70, easing: "cubic-bezier(.3,1.3,.5,1)", fill: "backwards" }));
    await octopus.rise();
    await wait(700, signal);
    for (const card of cards.slice(0, 2)) {
      if (signal.aborted || !fresh()) return;
      if (!card.read) await read(card, { mine: false });
      await wait(450, signal);
    }
    rest(200);
  })().catch(stopped);
  return { play: (uci) => void play(uci), undo: () => rewind(over && chess.turn() === "w" ? 1 : chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
