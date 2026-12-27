import "./scout-army.css";
import { Chess } from "chess.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, nameOf } from "./position-marks.js";
import { createForesight, eye, planFor } from "./scout-mind.js";
import { createSpring, curve, inOut, lerp, out, ribbon, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man over a square, the very man that will answer steps out to where it will
// go. Sure of itself, it marches there and stands; in doubt, it hesitates. Where
// the answer loses a man it creeps, looks back and slides, its whole army shrinks
// from the square, and the man that it costs shakes until the visitor has moved.
// Let go, and that is what it plays. Distances are in squares.

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const REST = 4000, AGAIN = 9000; // before a man is nudged for a visitor who sits still

export function mountShow({ host, board, clock, stack, line, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  const ground = svgEl("svg", { class: "ground", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const cord = svgEl("path", { class: "cord" }, ground), pit = svgEl("g", {}, ground);
  stack.append(ground);
  let chess = new Chess(), over = false, work = new AbortController(), nudge = new AbortController(), rate = 1;
  let now = 0, touched = 0, under = null, holding = null, worth = null;
  let seen = null; // the move being weighed: { uci, plan }
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };
  const manOn = (at) => board.squares.get(at)?.querySelector(".piece:not(.piece-caught)");

  // ----- The army -------------------------------------------------------------

  // Each black man: how far from its square it is, how frightened, and where it
  // is off to, if it is: { to, worry, since, upto }.
  const army = new Map();
  function muster() {
    const men = chess.board().flat().filter((man) => man?.color === "b");
    for (const at of army.keys()) if (!men.some(({ square }) => square === at)) army.delete(at);
    for (const { square, type } of men) if (army.get(square)?.type !== type) army.set(square, { square, type, home: centerOf(square), x: createSpring(0, 480, 38), y: createSpring(0, 480, 38), fear: createSpring(0, 150, 20), squash: createSpring(0, 700, 22), phase: square.charCodeAt(0) * 1.7 + square.charCodeAt(1) * 2.3, act: null });
  }
  const rookOf = (uci) => (army.get(uci.slice(0, 2))?.type === "k" && { e8g8: "h8f8", e8c8: "a8d8" }[uci]) || null;
  const acting = () => [...army.values()].find(({ act }) => act?.leads);
  function send(uci, worry, options = {}) {
    for (const [i, one] of [uci, rookOf(uci)].entries()) {
      const man = one && army.get(one.slice(0, 2));
      if (man) man.act = { to: centerOf(one.slice(2, 4)), at: one.slice(2, 4), worry, since: now, upto: null, landed: false, leads: !i, ...options };
    }
  }
  const recall = () => { for (const man of army.values()) man.act = null; };

  // How far along its way a man goes by itself: straight there, or in fits and starts.
  function courage({ worry, since, upto }) {
    if (upto !== null) return upto;
    const ms = now - since;
    if (!worry) return 1;
    if (stillMotion()) return 0.8;
    if (ms < 280) return 0.55;
    if (ms < 280 + 260 * worry) return 0.55 - 0.35 * worry;
    return 0.92 + 0.08 * Math.sin(ms / 310) - 0.12 * worry * Math.max(0, Math.sin(ms / 620)) ** 3;
  }
  // The fear spreads from the square that the mistake is about; the king has most,
  // but for the man that will be `lost`.
  function frighten(worry, from, lost = null) {
    const center = from && centerOf(from);
    for (const man of army.values()) {
      const far = center ? gap(man.home, center) : 0;
      man.fear.to = worry && !man.act?.leads ? man.square === lost ? 1.7 : (0.45 + 0.65 * worry) * (man.type === "k" ? 1.5 : Math.max(0.45, 1.15 - far / 9)) : 0;
      man.fear.pull = 260 - 22 * far;
      man.from = center || man.from;
    }
  }

  const swell = createSpring(0, 90, 19); // how far the board has given way under a worried man
  let split = null, shoved = null;
  function breakUp(at) {
    if (split === at) return;
    split = at;
    pit.replaceChildren();
    swell.at = 0;
    const { x, y } = centerOf(at), rim = (a) => 0.49 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    svgEl("rect", { x: x - 0.5, y: y - 0.5, width: 1, height: 1 }, pit);
    // Each crack runs from the middle to the square's edge, and forks once.
    for (let i = 0; i < 6; i++) {
      const a = i * 1.05 + 0.35 + 0.3 * Math.sin(i * 2.3), long = rim(a), point = (k, off) => `${(x + Math.cos(a + off) * long * k).toFixed(3)} ${(y + Math.sin(a + off) * long * k).toFixed(3)}`;
      svgEl("path", { d: `M${x} ${y}L${point(0.38, 0.22)}L${point(0.62, -0.1)}L${point(1, 0)}M${point(0.62, -0.1)}L${point(0.86, -0.42)}`, pathLength: 1, "stroke-dasharray": 1 }, pit);
    }
  }
  // A white man in the way is shouldered aside.
  function shove(at) {
    if (shoved === at) return;
    for (const [square, on] of [[shoved, false], [at, true]]) if (square) board.squares.get(square).classList.toggle("is-shoved", on);
    shoved = at;
  }

  function paint(ms) {
    const still = stillMotion(), square = board.board.clientWidth / 8, t = now;
    let tie = "";
    for (const man of army.values()) {
      const el = manOn(man.square), { x, y, fear, squash, act, home, phase } = man;
      if (!el) continue;
      const on = act ? courage(act) : 0, goal = act ? { x: (act.to.x - home.x) * on, y: (act.to.y - home.y) * on } : { x: 0, y: 0 };
      // It stops short of a man the visitor still holds there.
      if (act?.leads && act.at === seen?.uci?.slice(2, 4) && chess.turn() === "w") { const far = gap(home, act.to), k = Math.max(0.2, 1 - 0.7 / far); goal.x *= k; goal.y *= k; }
      [x.to, y.to] = [goal.x, goal.y];
      x.pull = y.pull = act?.worry ? 170 : 480;
      x.drag = y.drag = act?.worry ? 21 : 38;
      for (const spring of [x, y, fear, squash]) spring.step(ms);
      const left = Math.hypot(goal.x - x.at, goal.y - y.at), out = Math.hypot(x.at, y.at);
      if (act && !act.landed && left < 0.08 && !act.worry) { act.landed = true; squash.speed = -5; }
      const f = Math.max(0, act?.leads ? act.worry * Math.min(1, out * 2) : fear.at), shake = still ? 0 : Math.sin(t / 23 + phase) * f;
      // Those who watch lean away and duck.
      let dx = x.at, dy = y.at, turn = shake * 4.5, tall = 1 + squash.at;
      if (act) {
        dy -= Math.min(0.35, left * 0.3) + (out > 0.1 ? 0.05 : 0);
        turn += act.worry * (still ? 14 : 13 * Math.sin(t / 190) + (on < 0.5 ? 10 * Math.sign(x.at || 1) : 0));
        dx += shake * 0.035;
        tall -= 0.1 * f;
      } else if (man.from && f > 0.01) {
        const far = gap(man.from, home) || 1;
        dx += ((home.x - man.from.x) / far) * 0.2 * f + shake * 0.02;
        dy += ((home.y - man.from.y) / far) * 0.16 * f;
        turn += 9 * f * Math.sign(home.x - man.from.x || 1);
        tall -= 0.24 * Math.min(1.2, f);
      }
      const busy = out > 0.02 || f > 0.01 || Math.abs(squash.at) > 0.004 || !!act;
      board.squares.get(man.square).classList.toggle("is-out", busy);
      board.squares.get(man.square).classList.toggle("is-carried", out > 0.05);
      el.style.transform = busy ? `translate(${(dx * square).toFixed(2)}px, ${(dy * square).toFixed(2)}px) rotate(${turn.toFixed(2)}deg) scale(${(1 / Math.sqrt(tall)).toFixed(3)}, ${tall.toFixed(3)})` : "";
      // What ties it to its square: taut while it is sure, slack and shaking when not.
      if (out > 0.12) {
        const end = { x: home.x + dx, y: home.y + dy + 0.12 }, points = curve(home, end, man.type === "n" ? 0.12 : 0, 18);
        if (!still) points.forEach((point, i) => { const k = i / 18, wave = Math.sin(k * 11 + t / 60) * 0.11 * f * Math.sin(Math.PI * k); point[0] += wave * (end.y - home.y) / out; point[1] -= wave * (end.x - home.x) / out; });
        tie += ribbon(points, (k) => lerp(0.42, act?.worry ? 0.07 : 0.2, out > 0.5 ? k : k * 2 * out));
      }
    }
    cord.setAttribute("d", tie);
    swell.step(ms);
    const open = Math.max(0, Math.min(1, swell.at));
    for (const crack of pit.children) crack.setAttribute("stroke-dashoffset", 1 - Math.min(1, open * 1.5));
    pit.style.opacity = open > 0.03 ? 0.3 + 0.7 * open : 0;
  }

  // ----- What it will do ------------------------------------------------------

  function foresee(uci) {
    if (seen?.uci === uci) return;
    if (!uci && !seen) return;
    seen = uci ? { uci, plan: undefined } : null;
    if (!uci) return answer(null);
    const mine = seen, fen = foresight.afterOf(chess, uci), known = planFor(fen);
    if (known !== undefined) return answer(known);
    foresight.first([fen]);
    void foresight.decide(fen).then((plan) => { if (seen === mine) answer(plan); });
  }
  function answer(plan) {
    if (seen) seen.plan = plan;
    const at = plan?.uci.slice(2, 4), old = acting();
    // The same man on the same errand goes on with it.
    if (!(plan && old?.square === plan.uci.slice(0, 2) && old.act.at === at && old.act.worry === plan.worry)) {
      recall();
      if (plan) send(plan.uci, plan.worry);
    }
    const wrong = plan?.loses ? plan.worry : 0;
    frighten(wrong, at, plan?.loses);
    if (wrong) breakUp(at);
    swell.to = 0.75 * wrong;
    if (chess.turn() === "w") shove(at && at !== seen?.uci.slice(2, 4) && chess.get(at)?.color === "w" ? at : null);
  }

  // ----- It moves -------------------------------------------------------------

  // The square rings where a man comes down, and white men beside it sway.
  function strike(at, force) {
    const { x, y } = centerOf(at);
    if (stillMotion()) return;
    const ring = svgEl("circle", { cx: x, cy: y }, ground);
    void tween(360 + 160 * force, (_, k) => { ring.setAttribute("r", 0.42 + 0.75 * force * out(k)); ring.setAttribute("stroke-width", 0.2 * force * (1 - k)); ring.style.opacity = 0.7 * (1 - k); }).then(() => ring.remove());
    for (const man of chess.board().flat()) if (man?.color === "w" && man.square !== at) {
      const spot = centerOf(man.square), dx = spot.x - x, dy = spot.y - y, far = Math.hypot(dx, dy);
      if (far < 1.6 + force) manOn(man.square)?.animate({ translate: ["0 0", `${(dx / far) * 14 * force / far}% ${(dy / far) * 14 * force / far}%`, "0 0"], rotate: ["0deg", `${Math.sign(dx || 1) * 8 * force / far}deg`, "0deg"] }, { duration: 380, delay: far * 30, easing: "ease-out" });
    }
  }
  const go = (uci, upto, ms, signal) => { for (const one of [uci, rookOf(uci)]) { const act = one && army.get(one.slice(0, 2))?.act; if (act) act.upto = upto; } return wait(ms / rate, signal); };

  async function reply({ uci, worry, loses, instead }, signal) {
    const to = uci.slice(2, 4), other = instead && instead.slice(0, 2) !== uci.slice(0, 2) ? instead : null;
    if (loses) {
      // It knows better: it goes back, another nearly goes, and still it goes.
      await go(uci, 0.06, 300 + 200 * worry, signal);
      if (other) {
        send(other, worry * 0.6, { leads: false, upto: 0.5 });
        await wait(340 / rate, signal);
        await go(other, 0, 260, signal);
        army.get(other.slice(0, 2)).act = null;
      }
      frighten(worry * 1.2, to, loses);
      await go(uci, 0.6, 240 + 160 * worry, signal);
      await go(uci, 0.4, 170 * worry, signal);
      await go(uci, 1, 330, signal);
    } else {
      const man = acting();
      if (worry) await go(uci, 0.6, 300, signal);
      await go(uci, 1, 90 + 60 * Math.hypot(man.x.to - man.x.at, man.y.to - man.y.at), signal);
      man.squash.to = 0.16;
      await wait(90 / rate, signal);
    }
    chess.move({ from: uci.slice(0, 2), to, promotion: uci[4] });
    recall();
    show({ lastMove: uci, carried: true });
    const man = army.get(to);
    if (!man) return;
    strike(to, loses ? 0.7 + 0.7 * worry : 0.9);
    man.squash.speed = loses ? -8 : -6;
    if (!loses) return;
    playSound("capture");
    breakUp(to);
    swell.to = 0.6 + 0.4 * worry;
    board.squares.get(to).classList.add("is-shaken");
    // The army calms down, all but the man that it costs.
    frighten(worry * 1.3, to, loses);
    if (loses !== to) man.fear.to = 0;
    const cost = army.get(loses);
    void wait(650, signal).then(() => { if (seen || !cost) return; frighten(0); cost.fear.to = 1.5; }).catch(stopped);
  }

  // ----- The game -------------------------------------------------------------

  function show(options = {}) {
    const fen = chess.fen(), mine = chess.turn() === "w";
    over = chess.isGameOver();
    shove(null);
    if (mine) {
      for (const cell of board.squares.values()) cell.classList.remove("is-shaken");
      seen = null;
      split = null;
      swell.to = 0;
    }
    touched = now;
    board.setPosition({ fen, legalMoves: mine && !over ? localBoardInfo(fen).legal_moves : [], ...options });
    muster();
    tell(chess);
    showTaken(chess);
    if (mine) foresight.face(chess, worth);
    if (chess.isCheckmate()) void finale.mate(chess, { won: !mine }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  function calm() {
    work.abort();
    nudge.abort();
    work = new AbortController();
    rate = 1;
    return work.signal;
  }
  async function play(uci) {
    const signal = calm(), known = seen?.uci === uci ? seen.plan : null, fen = foresight.afterOf(chess, uci);
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    strike(uci.slice(2, 4), 0.45);
    try {
      const plan = await foresight.decide(fen);
      if (signal.aborted || !plan) return;
      worth = plan.score;
      if (!known) {
        seen = { uci, plan };
        answer(plan);
        await wait(plan.loses ? 850 : 260, signal);
      }
      await reply(plan, signal);
    } catch (error) { stopped(error); }
  }
  function rewind(plies) {
    calm();
    recall();
    frighten(0);
    worth = null;
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      army.clear();
      for (const cell of board.squares.values()) cell.classList.remove("is-out", "is-carried");
      for (const man of board.board.querySelectorAll(".piece")) man.style.transform = "";
      show({ back: true, lastMove: last ? last.from + last.to : null });
    });
  }

  // ----- The visitor ----------------------------------------------------------

  const squareUnder = (event) => {
    const box = board.board.getBoundingClientRect(), x = Math.floor(((event.clientX - box.left) / box.width) * 8), y = Math.floor(((event.clientY - box.top) / box.height) * 8);
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(x, y) : null;
  };
  host.addEventListener("pointermove", (event) => { under = squareUnder(event); });
  host.addEventListener("pointerleave", () => { under = null; });
  host.addEventListener("pointerup", (event) => { if (event.pointerType === "touch") under = null; });
  board.board.addEventListener("pointerdown", (event) => {
    under = squareUnder(event);
    nudge.abort();
    touched = now;
    if (chess.turn() === "b") rate = 2.4; // on with it
  }, true);
  // The visitor takes a man in hand: the other side looks up.
  function lookUp(from) {
    if (stillMotion()) return;
    for (const { square, home } of army.values()) manOn(square)?.animate({ translate: ["0 0", "0 -7%", "0 0"], scale: ["1", ".97 1.06", "1"] }, { duration: 260, delay: gap(home, centerOf(from)) * 22, easing: "ease-out" });
  }
  // Someone who sits still sees one man picked at, until they touch the board.
  function rouse() {
    const moves = board.legalMoves, uneasy = moves.find((uci) => planFor(foresight.afterOf(chess, uci))?.loses);
    const at = !chess.history().length ? "e2" : (uneasy || eye(chess)[0].uci).slice(0, 2), man = manOn(at), cell = board.squares.get(at);
    nudge = new AbortController();
    const settle = () => { man.style.transform = ""; cell.classList.remove("is-out"); };
    nudge.signal.addEventListener("abort", settle, { once: true });
    cell.classList.add("is-out");
    void tween(1100, (_, k) => { man.style.transform = `translateY(${-50 * (k < 0.3 ? out(k / 0.3) : k < 0.55 ? 1 : 1 - inOut((k - 0.55) / 0.45))}%)`; }, { signal: nudge.signal }).then(settle).catch(stopped);
  }
  let before = null;
  every((t) => {
    const ms = Math.min(64, t - (before ?? t));
    before = now = t;
    if (stack.classList.contains("is-walking")) return true;
    if (chess.turn() === "w" && !over) {
      const held = board.dragFrom || board.selected || null;
      if (held !== holding) {
        holding = held;
        touched = t;
        if (held) {
          lookUp(held);
          foresight.first(board.legalMoves.filter((uci) => uci.startsWith(held)).map((uci) => foresight.afterOf(chess, uci)));
        }
      }
      foresee((held && under && under !== held && board.legalMoves.find((uci) => uci.startsWith(held + under))) || null);
      if (held) touched = t;
      else if (t - touched > REST && !stillMotion()) { touched = t + AGAIN - REST; rouse(); }
    }
    paint(ms);
    return true;
  });

  show();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
