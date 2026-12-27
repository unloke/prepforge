import "./scout-shadow.css";
import { Chess } from "chess.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { boardTranslate, createWalk } from "./men.js";
import { centerOf, nameOf } from "./position-marks.js";
import { createForesight, decide, eye, planFor } from "./scout-mind.js";
import { createSpring, inOut, lerp, out, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man over a square, the opponent's answer to that move runs out of its man as
// a stream of shadows, one for every time it has played it; another square,
// another answer. Let go and it plays just that. Where the answer is a mistake
// its shadow falls over, and the opponent comes to it against its will.
// Distances are in squares.

const COPIES = 11;
const RUN = 1150; // how long a shadow is on its way
const LOOK = 1250; // how long a move is tried out when nobody holds the man over a square
const OPENERS = ["e2e4", "g1f3", "d2d4", "b1c3", "c2c4"];
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mix = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });
const hop = (a, b, k) => Math.sin(Math.PI * k) * Math.min(0.42, 0.13 * gap(a, b));

export function mountShow({ host, board, clock, stack, line, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  const shades = document.createElement("div"), impact = svgEl("svg", { class: "impact", viewBox: "0 0 8 8", "aria-hidden": "true" });
  shades.className = "shades";
  stack.append(impact, shades);
  let chess = new Chess(), over = false, work = new AbortController(), rate = 1, under = null, touched = 0, tried = null, looks = null, turn = {};
  let now = 0;
  let seen = null; // the move being weighed: { uci, plan, ghost }
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };
  const manOn = (at) => board.squares.get(at)?.querySelector(".piece:not(.piece-caught)");

  // ----- The stream of shadows ------------------------------------------------

  const spring = (pull, drag) => ({ x: createSpring(4, pull, drag), y: createSpring(0.5, pull, drag) });
  const shade = (extra = "") => { const el = document.createElement("span"); el.className = `shade${extra}`; shades.append(el); return el; };
  // Each shadow follows a little more slowly than the one before, so the stream
  // swings round like a ribbon when the answer changes.
  const stream = Array.from({ length: COPIES }, (_, i) => ({ i, el: shade(), from: spring(420 - i * 18, 34), to: spring(360 - i * 20, 27), turn: (i * 0.618) % 1, a: i * 2.4 }));
  const landed = { el: shade(), to: spring(420, 26) }, visitor = { el: shade(" is-visitor"), at: spring(300, 28) };
  const glow = createSpring(0, 200, 28), ghostly = createSpring(0, 200, 28);
  let since = 0, homeOf = null, merge = null;

  const aim = (it, { x, y }, jump) => { it.x.to = x; it.y.to = y; if (jump) { it.x.at = x; it.y.at = y; it.x.speed = it.y.speed = 0; } };
  const put = (el, { x, y }, { size = 1, tilt = 0, opacity = 1 } = {}) => {
    el.style.transform = `${boardTranslate(x, y)} scale(${size}) rotate(${tilt}deg)`;
    el.style.opacity = opacity;
  };
  const pale = (at) => {
    if (homeOf === at) return;
    for (const [square, value] of [[homeOf, ""], [at, 0.38]]) { const man = square && manOn(square); if (man && !board.squares.get(square).classList.contains("is-carried")) man.style.opacity = value; }
    homeOf = at;
  };

  const isTorn = ({ slip, sure, instead }) => !slip && sure < 0.3 && !!instead && chess.get(instead.slice(0, 2))?.color === "b";

  // Shows the answer to a move of the visitor's; `ghost` shows that move too.
  function foresee(uci, { ghost = false } = {}) {
    if (seen?.uci === uci) return;
    seen = uci && { uci, ghost, plan: undefined };
    if (!uci) { glow.to = ghostly.to = 0; pale(null); calmMen(); return; }
    if (ghost) {
      const piece = chess.get(uci.slice(0, 2))?.type.toUpperCase(), fresh = visitor.piece !== uci.slice(0, 2);
      if (fresh) { visitor.el.innerHTML = pieceSvg(piece); visitor.piece = uci.slice(0, 2); aim(visitor.at, centerOf(uci.slice(0, 2)), true); }
      aim(visitor.at, centerOf(uci.slice(2, 4)));
    }
    ghostly.to = ghost ? 1 : 0;
    const mine = seen, fen = foresight.afterOf(chess, uci), known = planFor(fen);
    if (known !== undefined && !(known instanceof Promise)) return answer(known);
    glow.to = 0.25;
    foresight.first([fen]);
    void decide(fen).then((plan) => { if (seen === mine) answer(plan); });
  }
  function answer(plan) {
    seen.plan = plan;
    if (!plan) { glow.to = 0; pale(null); return; }
    const from = plan.uci.slice(0, 2), to = plan.uci.slice(2, 4), man = chess.get(from), jump = glow.at < 0.05;
    const a = centerOf(from), b = centerOf(to), other = isTorn(plan) && plan.instead, spread = plan.slip ? 0.05 : 0.2 * (1 - plan.sure);
    if (!man) return;
    for (const it of [...stream, landed]) {
      // Unsure of itself, it sends some of its shadows another way.
      it.stray = other && it.i % 5 > 2;
      const type = it.stray ? chess.get(other.slice(0, 2)).type : man.type;
      if (it.type !== type) { it.type = type; it.el.innerHTML = pieceSvg(type); }
    }
    for (const it of stream) {
      const start = it.stray ? centerOf(other.slice(0, 2)) : a, goal = it.stray ? centerOf(other.slice(2, 4)) : { x: b.x + Math.cos(it.a) * spread * ((it.i % 3) / 2), y: b.y + Math.sin(it.a) * spread * ((it.i % 3) / 2) };
      aim(it.from, start, jump);
      aim(it.to, goal, jump);
      if (jump) { it.to.x.at = start.x; it.to.y.at = start.y; }
    }
    aim(landed.to, b, jump);
    if (jump) { landed.to.x.at = a.x; landed.to.y.at = a.y; }
    glow.to = 1;
    since = 0;
    shades.classList.toggle("is-slip", plan.slip);
    pale(from);
    if (plan.slip) quake(to, 0.7); else calmMen();
  }

  // One shadow's fall: it lands, loses its footing, lies, and gets up again.
  const fallAt = (ms) => {
    const k = (ms % 1700) / 1700;
    if (k < 0.14) return 0;
    if (k < 0.2) return -9 * ((k - 0.14) / 0.06);
    if (k < 0.42) return lerp(-9, 88, ((k - 0.2) / 0.22) ** 2);
    if (k < 0.54) return 88 - 16 * Math.sin(Math.PI * (k - 0.42) / 0.12);
    if (k < 0.86) return 88;
    return lerp(88, 0, inOut((k - 0.86) / 0.14));
  };
  function paint(t, ms) {
    for (const it of stream) for (const part of [it.from.x, it.from.y, it.to.x, it.to.y]) part.step(ms);
    for (const part of [landed.to.x, landed.to.y, visitor.at.x, visitor.at.y, glow, ghostly]) part.step(ms);
    since += ms;
    const still = stillMotion(), light = Math.max(0, glow.at), slip = seen?.plan?.slip;
    for (const it of stream) {
      const { el, from, to, turn, i } = it;
      const k = still ? (i + 1) / (COPIES + 1) : (t / RUN + turn) % 1, a = { x: from.x.at, y: from.y.at }, b = !it.stray && merge?.at || { x: to.x.at, y: to.y.at }, on = inOut(k * 0.5 + k * k * 0.5), at = mix(a, b, on);
      const shown = light * 0.4 * Math.min(1, k * 5) * (0.35 + 0.65 * k) * Math.min(1, (1 - k) * 9) * (merge ? merge.left : 1);
      put(el, { x: at.x, y: at.y - hop(a, b, on) }, { tilt: slip ? 34 * k ** 4 * (i % 2 ? 1 : -0.6) : 0, opacity: shown });
    }
    const at = { x: landed.to.x.at, y: landed.to.y.at }, tilt = slip && !merge ? (still ? 80 : fallAt(since)) : 0, lie = Math.abs(tilt) / 88;
    put(landed.el, { x: at.x + 0.14 * lie, y: at.y + 0.2 * lie }, { tilt, opacity: light * (slip ? 0.72 : 0.6 + (still ? 0 : 0.06 * Math.sin(t / 260))) * (merge ? merge.left : 1) });
    put(visitor.el, { x: visitor.at.x.at, y: visitor.at.y.at }, { opacity: 0.6 * Math.max(0, ghostly.at) });
  }

  // ----- The men react --------------------------------------------------------

  const stir = (at, frames, options) => {
    const man = manOn(at);
    if (!man || stillMotion()) return null;
    const cell = board.squares.get(at);
    cell.classList.add("is-stirred");
    const run = man.animate(frames, options);
    run.finished.catch(() => {}).then(() => cell.classList.remove("is-stirred"));
    return run;
  };
  let quaking = [];
  const calmMen = () => { for (const run of quaking) run?.cancel(); quaking = []; };
  // A shudder runs through its men, out from a square.
  function quake(from, force) {
    calmMen();
    const center = centerOf(from);
    quaking = chess.board().flat().filter((man) => man?.color === "b").map(({ square, type }) => {
      const far = gap(center, centerOf(square)), n = force * (type === "k" ? 1.6 : 1) * Math.max(0.35, 1 - far / 9);
      return stir(square, { rotate: ["0deg", `${-5 * n}deg`, `${5 * n}deg`, `${-4 * n}deg`, `${3 * n}deg`, "0deg"], translate: ["0 0", `${-2 * n}% 0`, `${2 * n}% 0`, `${-2 * n}% 0`, "0 0", "0 0"] }, { duration: 520, delay: far * 45, easing: "ease-out" });
    });
  }
  // Its men stamp once, together: that was the plan.
  function stamp(from) {
    const center = centerOf(from);
    for (const man of chess.board().flat()) if (man?.color === "b" && man.square !== from) stir(man.square, { translate: ["0 0", "0 -9%", "0 0"], scale: ["1", "1", "1.04 .96", "1"] }, { duration: 230, delay: gap(center, centerOf(man.square)) * 26, easing: "ease-in" });
  }
  // The square rings where a man comes down, and those beside it sway.
  function strike(at, force) {
    const { x, y } = centerOf(at);
    if (stillMotion()) return;
    const ring = svgEl("circle", { cx: x, cy: y }, impact);
    void tween(360 + 160 * force, (_, k) => { ring.setAttribute("r", 0.42 + 0.75 * force * out(k)); ring.setAttribute("stroke-width", 0.2 * force * (1 - k)); ring.style.opacity = 0.7 * (1 - k); }).then(() => ring.remove());
    for (const man of chess.board().flat()) if (man && man.square !== at) {
      const spot = centerOf(man.square), dx = spot.x - x, dy = spot.y - y, far = Math.hypot(dx, dy);
      if (far < 1.6 + force) stir(man.square, [{ translate: "0 0", rotate: "0deg" }, { translate: `${(dx / far) * 16 * force / far}% ${(dy / far) * 16 * force / far}%`, rotate: `${Math.sign(dx || 1) * 9 * force / far}deg`, offset: 0.3 }, { translate: "0 0", rotate: "0deg" }], { duration: 380, delay: far * 30, easing: "ease-out" });
    }
  }
  // The board splits a little where a mistake lands.
  function crack(at) {
    const { x, y } = centerOf(at), rays = Array.from({ length: 7 }, (_, i) => {
      const a = i * 0.9 + 0.3, long = 0.42 + 0.17 * ((i * 5) % 3), points = [0.16, 0.45, 0.72, 1].map((k, j) => `${(x + Math.cos(a + (j % 2 ? 0.2 : -0.16)) * long * k).toFixed(3)} ${(y + Math.sin(a + (j % 2 ? 0.2 : -0.16)) * long * k).toFixed(3)}`);
      return svgEl("path", { d: `M${points.join("L")}`, "stroke-width": 0.045, pathLength: 1, "stroke-dasharray": 1 }, impact);
    });
    void tween(1600, (_, k) => rays.forEach((ray) => { ray.setAttribute("stroke-dashoffset", 1 - out(Math.min(1, k * 7))); ray.style.opacity = 0.75 * Math.min(1, (1 - k) * 2); })).then(() => rays.forEach((ray) => ray.remove()));
  }

  // ----- It moves -------------------------------------------------------------

  // Its man goes `upto` of the way along a move, by itself.
  function carry(uci, { signal, from = 0, upto = 1, ms, shaky = 0 }) {
    const cell = board.squares.get(uci.slice(0, 2)), man = manOn(uci.slice(0, 2)), a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), square = board.board.clientWidth / 8;
    cell.classList.add("is-carried");
    man.style.opacity = "";
    return tween(ms / rate, (k, raw) => {
      const on = lerp(from, upto, k), at = mix(a, b, on), lift = hop(a, b, on) + (upto < 1 || from ? 0.14 * Math.sin(Math.PI * Math.min(1, on * 2)) : 0), sway = shaky * Math.sin(raw * 46);
      man.style.transform = `translate(${(at.x - a.x + 0.025 * sway) * square}px, ${(at.y - a.y - lift) * square}px) scale(${1 + 0.3 * lift}) rotate(${4 * sway}deg)`;
      if (merge) { merge.at = at; merge.left = 1 - on ** 2; }
    }, { signal });
  }
  const letGo = (uci) => { const cell = board.squares.get(uci.slice(0, 2)), man = manOn(uci.slice(0, 2)); cell.classList.remove("is-carried"); if (man) man.style.transform = ""; };

  async function reply(plan, signal) {
    const { uci, slip, instead } = plan, to = uci.slice(2, 4), far = gap(centerOf(uci.slice(0, 2)), centerOf(to));
    signal.addEventListener("abort", () => { merge = null; for (const it of [uci, instead]) if (it) letGo(it); }, { once: true });
    if (slip) {
      // It knows it should not: it starts, goes back, tries another, and still.
      await carry(uci, { signal, upto: 0.45, ms: 420, shaky: 0.4 });
      await wait(150 / rate, signal);
      await carry(uci, { signal, from: 0.45, upto: 0, ms: 260 });
      letGo(uci);
      if (instead) {
        await wait(120 / rate, signal);
        await carry(instead, { signal, upto: 0.4, ms: 330, shaky: 0.4 });
        await wait(160 / rate, signal);
        await carry(instead, { signal, from: 0.4, upto: 0, ms: 240 });
        letGo(instead);
      }
      quake(uci.slice(0, 2), 1);
      await wait(260 / rate, signal);
    } else if (isTorn(plan)) {
      await carry(instead, { signal, upto: 0.4, ms: 260 });
      await wait(130 / rate, signal);
      await carry(instead, { signal, from: 0.4, upto: 0, ms: 200 });
      letGo(instead);
    }
    merge = { at: null, left: 1 };
    await carry(uci, { signal, ms: slip ? 520 + 60 * far : 200 + 34 * far, shaky: slip ? 1 : 0 });
    letGo(uci);
    chess.move({ from: uci.slice(0, 2), to, promotion: uci[4] });
    glow.at = glow.to = 0;
    merge = null;
    show({ lastMove: uci, carried: true });
    strike(to, slip ? 1.3 : 0.8);
    if (slip) {
      playSound("capture");
      crack(to);
      stir(to, [{ rotate: "0deg" }, { rotate: "38deg", offset: 0.25 }, { rotate: "-16deg", offset: 0.5 }, { rotate: "18deg", offset: 0.72 }, { rotate: "7deg" }], { duration: 760, easing: "ease-in-out" });
      board.squares.get(to).classList.add("is-shaken");
    } else {
      stir(to, { scale: ["1.12", "1.1 .86", "1"] }, { duration: 200 });
      stamp(to);
    }
  }

  // ----- The game -------------------------------------------------------------

  function show(options = {}) {
    const fen = chess.fen();
    over = chess.isGameOver();
    for (const cell of board.squares.values()) cell.classList.remove("is-shaken");
    pale(null);
    seen = tried = looks = null;
    turn = {};
    touched = now;
    ghostly.to = 0;
    if (chess.turn() === "w") glow.to = 0;
    board.setPosition({ fen, legalMoves: chess.turn() === "w" && !over ? localBoardInfo(fen).legal_moves : [], ...options });
    tell(chess);
    showTaken(chess);
    if (chess.turn() === "w") foresight.face(chess);
    if (chess.isCheckmate()) void finale.mate(chess, { won: chess.turn() === "b" }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  function calm() {
    work.abort();
    work = new AbortController();
    rate = 1;
    return work.signal;
  }
  async function play(uci) {
    const signal = calm(), known = seen?.uci === uci ? seen.plan : null;
    if (!known) foresee(uci);
    calmMen();
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    strike(uci.slice(2, 4), 0.45);
    try {
      const plan = await decide(chess.fen());
      if (signal.aborted || !plan) return;
      // Someone who did not see it coming sees it now.
      if (!known) { seen = { uci, plan }; answer(plan); await wait(plan.slip ? 700 : 420, signal); } else { seen = { uci, plan }; pale(plan.uci.slice(0, 2)); await wait(130, signal); }
      await reply(plan, signal);
    } catch (error) { stopped(error); }
  }
  function rewind(plies) {
    calm();
    glow.at = glow.to = 0;
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      show({ back: true, lastMove: last ? last.from + last.to : null });
    });
  }

  // ----- What the visitor is about to do --------------------------------------

  const squareUnder = (event) => {
    const box = board.board.getBoundingClientRect(), x = Math.floor(((event.clientX - box.left) / box.width) * 8), y = Math.floor(((event.clientY - box.top) / box.height) * 8);
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(x, y) : null;
  };
  host.addEventListener("pointermove", (event) => { const at = squareUnder(event); if (at !== under) { under = at; touched = now; } });
  host.addEventListener("pointerleave", () => { under = null; });
  board.board.addEventListener("pointerdown", (event) => {
    under = event.pointerType === "touch" ? null : squareUnder(event);
    touched = now;
    if (chess.turn() === "b") rate = 2.4; // on with it
  }, true);
  // Nobody is over a square: the man in hand tries its squares by itself, and at
  // rest the board tries moves.
  function tryNext(held) {
    const moves = board.legalMoves.filter((uci) => !uci[4] || uci[4] === "q");
    const pool = held ? moves.filter((uci) => uci.startsWith(held)) : toTry();
    turn = held === turn.held ? { held, i: turn.i + 1 } : { held, i: 0 };
    return pool[turn.i % pool.length] || null;
  }
  // The moves the board tries by itself: what comes to mind, and every other
  // time one that the opponent has no good feeling about.
  function toTry() {
    if (!chess.history().length) return OPENERS;
    looks ||= { easy: eye(chess).filter(({ lost }) => !lost).slice(0, 5).map(({ uci }) => uci), fens: board.legalMoves.map((uci) => [uci, foresight.afterOf(chess, uci)]) };
    const sore = looks.fens.filter(([, fen]) => planFor(fen)?.fair).map(([uci]) => uci).slice(0, 5);
    return looks.easy.flatMap((uci, i) => (sore.length ? [uci, sore[i % sore.length]] : [uci]));
  }
  let before = null, holding = null;
  every((t) => {
    const ms = Math.min(64, t - (before ?? t));
    before = now = t;
    if (chess.turn() === "w" && !over && !stack.classList.contains("is-walking")) {
      const held = board.dragFrom || board.selected || null;
      if (held !== holding) {
        holding = held;
        tried = null;
        touched = t;
        if (held) foresight.first(board.legalMoves.filter((uci) => uci.startsWith(held)).map((uci) => foresight.afterOf(chess, uci)));
        else foresee(null);
      }
      const direct = held && under && under !== held ? board.legalMoves.find((uci) => uci.startsWith(held + under)) : null;
      if (direct) { tried = null; foresee(direct); }
      else if (held && under && under !== held) { tried = null; foresee(null); }
      else if (tried === null ? t - touched > (held ? 130 : chess.history().length ? 1500 : 500) : t - tried > LOOK) { tried = t; foresee(tryNext(held), { ghost: true }); }
    }
    paint(t, ms);
    return true;
  });

  show();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
