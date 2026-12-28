import "./scout-army.css";
import { Chess } from "chess.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, nameOf } from "./position-marks.js";
import { createForesight, decide } from "./scout-mind.js";
import { createSpring, inOut, lerp, out, ribbon, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man the present stands still, in the dark, and the very man that will answer
// steps out to where it will go. Where that gives something up the board cracks
// under it, the more the wider. Let go, time goes on, and that is what it plays.
// Distances are in squares.

const FIRST = 1000, AGAIN = 5000; // before a man shows a visitor who has not touched anything that it can be moved
const OPENERS = ["e2e4", "g1f3", "d2d4", "b1c3", "c2c4", "g2g3", "b2b3"];
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const WIDE = 0.5, BROKEN = 0.75; // the worry that splits a square, and that shakes the whole army
const READ = 480, LONGEST = 1900; // how long an answer to a tap is there to see before the move is made, and how long it is waited for

export function mountShow({ host, board, clock, stack, line, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  const ground = svgEl("svg", { class: "ground", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const dusk = new Map(Array.from({ length: 64 }, (_, i) => [nameOf(i % 8, i >> 3), svgEl("rect", { class: "dusk", x: i % 8, y: i >> 3, width: 1.01, height: 1.01 }, ground)])), pit = svgEl("g", {}, ground);
  stack.append(ground);
  let chess = new Chess(), over = false, work = new AbortController(), rate = 1;
  let now = 0, under = null, holding = null, worth = null, firm = 0; // `firm`: answers in a row without a mistake
  let seen = null; // the move being weighed: { uci, plan }
  let tapped = null; // a man put on a square with a tap: { uci, since, from, at, read }, `shown` where nobody tapped
  let showing = null; // the square of a man that shows it can be moved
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
  function send(uci, worry) {
    for (const [i, one] of [uci, rookOf(uci)].entries()) {
      const man = one && army.get(one.slice(0, 2));
      if (man) man.act = { to: centerOf(one.slice(2, 4)), at: one.slice(2, 4), worry, since: now, upto: null, landed: false, leads: !i };
    }
  }
  const recall = () => { for (const man of army.values()) man.act = null; };

  // How far along its way a man goes by itself: straight there, or in fits and starts.
  function courage({ worry, since, upto }) {
    if (upto !== null) return upto;
    const ms = now - since;
    if (ms < 0) return 0;
    if (worry < BROKEN) return 1;
    if (stillMotion()) return 0.8;
    if (ms < 280) return 0.55;
    if (ms < 280 + 260 * worry) return 0.55 - 0.35 * worry;
    return 0.92 + 0.08 * Math.sin(ms / 310) - 0.12 * worry * Math.max(0, Math.sin(ms / 620)) ** 3;
  }
  // The fear spreads from the square that the mistake is about; the king has most.
  function frighten(worry, from) {
    const center = from && centerOf(from);
    for (const man of army.values()) {
      const far = center ? gap(man.home, center) : 0;
      man.fear.to = worry && !man.act?.leads ? (0.45 + 0.65 * worry) * (man.type === "k" ? 1.5 : Math.max(0.45, 1.15 - far / 9)) : 0;
      man.fear.pull = 260 - 22 * far;
      man.from = center || man.from;
    }
  }

  const swell = createSpring(0, 90, 19); // how far the board has given way under a worried man
  let split = null, shoved = null;
  let cracks = [];
  function breakUp(at, worry) {
    if (split === at) return;
    split = at;
    pit.replaceChildren();
    swell.at = 0;
    // Faults run right across the square under the man's feet, in jags, thinner and
    // thinner far over its edge: one for a little given up, up to four for a lot.
    const { x, y } = centerOf(at), foot = { x, y: y + 0.2 }, faults = worry < WIDE ? 1 : worry < BROKEN ? 2 : 4, reach = lerp(1, 1.5, worry), thick = Math.max(1, 80 / (board.board.clientWidth / 8) * 0.9), odd = (n) => Math.sin(n * 12.9 + x * 7.1 + y * 3.7), lean = 0.45 * (Math.sign(odd(1)) || 1);
    cracks = [];
    const crack = (from, angle, long, broad, late = 0) => {
      const points = [[from.x, from.y]], steps = 5;
      for (let i = 1, side = Math.sign(odd(angle)) || 1; i <= steps; i++, side = -side) {
        const a = angle + side * (0.45 + 0.35 * odd(angle + i * 1.7)), [px, py] = points.at(-1);
        points.push([px + Math.cos(a) * long / steps, py + Math.sin(a) * long / steps]);
      }
      cracks.push({ points, broad, late, glint: svgEl("path", { class: "glint" }, pit), el: svgEl("path", { class: "crack" }, pit) });
      return points;
    };
    for (let i = 0; i < 2 * faults; i++) {
      const angle = lean + Math.floor(i / 2) * Math.PI / faults + i * Math.PI + 0.2 * odd(i), long = reach * (1 + 0.2 * odd(i + 9)), points = crack(foot, angle, long, thick * lerp(0.055, 0.09, worry));
      crack({ x: points[2 + i % 2][0], y: points[2 + i % 2][1] }, angle + (i % 4 < 2 ? 0.95 : -0.95), long * 0.3, thick * lerp(0.03, 0.045, worry), 0.4);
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
    for (const man of army.values()) {
      const el = manOn(man.square), { x, y, fear, squash, act, home, phase } = man;
      if (!el) continue;
      const on = act ? courage(act) : 0, goal = act ? { x: (act.to.x - home.x) * on, y: (act.to.y - home.y) * on } : { x: 0, y: 0 };
      [x.to, y.to] = [goal.x, goal.y];
      const broken = act?.worry >= BROKEN;
      x.pull = y.pull = broken ? 170 : 480;
      x.drag = y.drag = broken ? 21 : 38;
      for (const spring of [x, y, fear, squash]) spring.step(ms);
      const left = Math.hypot(goal.x - x.at, goal.y - y.at), out = Math.hypot(x.at, y.at);
      if (act && on && !act.landed && left < 0.08 && !broken) { act.landed = true; squash.speed = -5; }
      if (act?.leads && act.at === seen?.uci.slice(2, 4) && chess.turn() === "w" && on && left < 0.5) clear(act.at);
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
    }
    swell.step(ms);
    const open = Math.max(0, Math.min(1, swell.at));
    for (const { points, broad, late, el, glint } of cracks) {
      const grown = (open - late) / (1 - late), d = grown > 0.02 ? ribbon(points, (k) => Math.max(0, broad * grown * (1 - k / Math.min(1, grown * 1.3)))) : "";
      for (const path of [el, glint]) path.setAttribute("d", d);
    }
  }

  // The visitor's man is raised clear of the one that would take it, and what it
  // would take itself is gone.
  let cleared = null;
  function clear(at) {
    if (cleared?.at === at) return;
    cleared?.undo();
    const worn = at ? [[tapped ? manOn(tapped.uci.slice(0, 2)) : board.ghost, "is-clear"], [board.squares.get(at).dataset.piece ? board.squares.get(at) : null, "is-covered"]].filter(([el]) => el) : [];
    for (const [el, name] of worn) el.classList.add(name);
    cleared = at && { at, undo: () => { for (const [el, name] of worn) el.classList.remove(name); } };
  }

  // ----- What it will do ------------------------------------------------------

  function foresee(uci) {
    if (seen?.uci === uci) return;
    if (!uci && !seen) return;
    seen = uci ? { uci, plan: undefined } : null;
    if (!uci) return answer(null);
    const mine = seen, known = foresight.known(uci);
    if (known !== undefined) return answer(known);
    foresight.first([uci]);
    void foresight.ask(uci).then((plan) => { if (seen === mine) answer(plan); });
  }
  function answer(plan) {
    if (seen) seen.plan = plan;
    if (tapped && plan) tapped.known ??= now; // review only
    const at = plan?.uci.slice(2, 4), old = acting();
    clear(null);
    // The same man on the same errand goes on with it.
    if (!(plan && old?.square === plan.uci.slice(0, 2) && old.act.at === at && old.act.worry === plan.worry)) {
      recall();
      if (plan) send(plan.uci, plan.worry);
    }
    lightUp();
    frighten(plan?.worry >= BROKEN ? plan.worry : 0, at);
    if (plan?.worry) breakUp(at, plan.worry);
    swell.to = plan?.worry ? 0.7 : 0;
    if (chess.turn() === "w") shove(at && at !== seen?.uci.slice(2, 4) && chess.get(at)?.color === "w" ? at : null);
  }

  // The present stands still while a man is off the board: it lies in the dark but
  // for the move in the visitor's hand and its answer. It comes back from the
  // square where the man comes down.
  let still = false;
  function lightUp(from = null) {
    const held = chess.turn() === "w" && !over ? holding || showing || tapped?.uci.slice(0, 2) : null, ways = seen ? [seen.uci, seen.plan?.uci] : [], lit = new Set([held, ...ways.flatMap((uci) => (uci ? [uci.slice(0, 2), uci.slice(2, 4)] : []))]);
    if (from || !!held !== still) for (const [name, shade] of dusk) shade.style.setProperty("--late", `${Math.round((held ? 60 : 0) + gap(centerOf(name), centerOf(from || held || "e4")) * (held ? 16 : 45))}ms`);
    still = !!held;
    for (const [name, shade] of dusk) shade.classList.toggle("is-on", still && !lit.has(name));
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

  async function reply({ uci, worry }, signal) {
    const to = uci.slice(2, 4), took = to === seen.uci.slice(2, 4);
    if (worry >= BROKEN) {
      // It knows better, and still it goes.
      await go(uci, 0.35, 200 + 120 * worry, signal);
      await go(uci, 1, 330, signal);
    } else {
      const man = acting();
      if (took) await go(uci, 0.4, 230, signal); // the man just moved comes down first
      await go(uci, 1, 90 + 60 * Math.hypot(man.x.to - man.x.at, man.y.to - man.y.at), signal);
      man.squash.to = 0.16;
      await wait(90 / rate, signal);
    }
    chess.move({ from: uci.slice(0, 2), to, promotion: uci[4] });
    recall();
    show({ lastMove: uci, carried: true });
    const man = army.get(to);
    if (!man) return;
    strike(to, worry ? 0.7 + 0.7 * worry : 0.9);
    man.squash.speed = worry ? -8 : -6;
    if (!worry) return;
    // The crack that was seen coming runs on.
    board.squares.get(to).classList.add("is-cracked");
    split = null;
    breakUp(to, worry);
    swell.at = 0.7;
    swell.to = 1;
    if (worry < BROKEN) return;
    playSound("capture");
    board.squares.get(to).classList.add("is-shaken");
    frighten(worry * 1.3, to);
    man.fear.to = 0;
    void wait(650, signal).then(() => { if (!seen) frighten(0); }).catch(stopped);
  }

  // ----- The game -------------------------------------------------------------

  function show(options = {}) {
    const fen = chess.fen(), mine = chess.turn() === "w";
    over = chess.isGameOver();
    shove(null);
    if (mine) {
      for (const cell of board.squares.values()) cell.classList.remove("is-shaken", "is-cracked");
      seen = null;
      clear(null);
      split = null;
      swell.to = 0;
    }
    board.setPosition({ fen, legalMoves: mine && !over ? localBoardInfo(fen).legal_moves : [], ...options });
    muster();
    tell(chess);
    showTaken(chess);
    if (mine) foresight.face(fen, worth, firm > 1);
    if (chess.isCheckmate()) void finale.mate(chess, { won: !mine }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  function calm() {
    work.abort();
    putDown();
    work = new AbortController();
    rate = 1;
    return work.signal;
  }
  async function play(uci, options = {}) {
    const when = tapped && { known: Math.round(tapped.known - tapped.since), read: Math.round(tapped.read - tapped.since), played: Math.round(now - tapped.since) }, begun = now; // review only
    foresee(uci);
    clear(null);
    const known = seen.plan, plan = foresight.ask(uci), signal = calm();
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci, ...options });
    lightUp(uci.slice(2, 4));
    strike(uci.slice(2, 4), 0.45);
    try {
      const found = await plan;
      if (signal.aborted || !found) return;
      worth = found.score;
      firm = found.worry ? 0 : firm + 1;
      // While it answers, what may come next is thought about already.
      chess.move({ from: found.uci.slice(0, 2), to: found.uci.slice(2, 4), promotion: found.uci[4] });
      foresight.face(chess.fen(), worth, firm > 1);
      chess.undo();
      if (!known) { if (!seen.plan) answer(found); await wait(found.worry >= BROKEN ? 850 : 260, signal); }
      await wait(170, signal);
      globalThis.scoutLog?.push({ fen: chess.fen(), white: uci, uci: found.uci, worry: found.worry, when: when && { ...when, answer: Math.round(now - begun) }, score: found.score, doubt: null }); // review only
      await reply(found, signal);
    } catch (error) { stopped(error); }
  }
  function rewind(plies) {
    calm();
    recall();
    frighten(0);
    clear(null);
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
  // A tap puts the man in hand over a square. It waits there, as a held one would,
  // and comes down once the answer is seen, or at once with a second tap.
  function putDown() {
    if (!tapped) return;
    const from = tapped.uci.slice(0, 2), man = manOn(from);
    tapped = null;
    if (man) man.style.translate = "";
    board.squares.get(from).classList.remove("is-lifted");
  }
  function hover() {
    const { uci, since, from } = tapped, a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), k = stillMotion() ? 1 : inOut(Math.min(1, (now - since) / 200)), square = board.board.clientWidth / 8, act = acting()?.act;
    tapped.at = { x: lerp(from.x, b.x - a.x, k), y: lerp(from.y, b.y - a.y, k) };
    manOn(uci.slice(0, 2)).style.translate = `${tapped.at.x * square}px ${(tapped.at.y - 0.16 * Math.sin(Math.PI * k) - 0.1 - (cleared ? 0.75 : 0)) * square}px`;
    if (act && (act.landed || act.worry >= BROKEN)) tapped.read ??= now + (act.worry >= BROKEN ? 700 : 0);
    if (!tapped.shown && (now > (tapped.read ?? Infinity) + READ || now - since > LONGEST)) void play(uci, { carried: true });
  }
  board.board.addEventListener("pointerdown", (event) => {
    under = squareUnder(event);
    if (chess.turn() === "b") rate = 2.4; // on with it
    const uci = chess.turn() === "w" && !event.button && board.selected && board.legalMoves.find((it) => it.startsWith(board.selected + under));
    if (uci?.length !== 4) return putDown();
    event.stopPropagation();
    if (tapped?.uci === uci) return void play(uci, { carried: true });
    tapped = { uci, since: now, from: tapped?.at || { x: 0, y: 0 }, read: null };
    board.squares.get(uci.slice(0, 2)).classList.add("is-lifted");
  }, true);
  // Until the visitor first touches anything, a man of theirs shows what they can
  // do: it is picked up, held over a square until the answer is seen, and put back
  // as if nothing had been.
  const invites = new AbortController();
  let endShow = null;
  async function lead(uci, signal) {
    const from = uci.slice(0, 2), man = manOn(from), worn = [[from, "selected"], [from, "is-lifted"], ...board.legalMoves.filter((it) => it.startsWith(from)).map((it) => [it.slice(2, 4), "legal"])];
    const lift = (x, y) => { man.style.translate = `${x * board.board.clientWidth / 8}px ${y * board.board.clientWidth / 8}px`; };
    const hop = () => man.animate({ translate: ["0 0", "0 -16%", "0 0", "0 -9%", "0 0"] }, { duration: 620, easing: "ease-in-out" });
    if (stillMotion()) return void hop();
    endShow = () => {
      endShow = showing = null;
      if (tapped?.shown) tapped = null;
      for (const [at, name] of worn) board.squares.get(at).classList.remove(name);
      man.style.translate = "";
      foresee(null);
      lightUp();
    };
    for (const [at, name] of worn) board.squares.get(at).classList.add(name);
    showing = from;
    lightUp();
    await tween(260, (k) => lift(0, -0.16 * k), { signal });
    tapped = { uci, since: now, from: { x: 0, y: 0 }, read: null, shown: true };
    await wait(1050, signal);
    const { at } = tapped;
    tapped = null;
    await tween(300, (k) => lift(at.x * (1 - k), (at.y - 0.1) * (1 - k)), { signal });
    endShow();
    hop();
  }
  async function invite({ signal }) {
    await wait(FIRST, signal);
    // Another man each time, sooner one whose move is answered badly.
    for (let last = null, tries = 0; ; tries++) {
      const known = OPENERS.filter((uci) => foresight.known(uci) && uci.slice(0, 2) !== last), bad = known.find((uci) => foresight.known(uci).worry), best = bad || known[0], ready = bad || (best && tries > 6);
      if (ready) await lead(best, signal);
      if (ready) last = best.slice(0, 2);
      await wait(ready ? AGAIN : 200, signal);
    }
  }
  for (const kind of ["pointerdown", "keydown"]) document.addEventListener(kind, () => { invites.abort(); endShow?.(); }, { capture: true, once: true });

  let before = null;
  every((t) => {
    const ms = Math.min(64, t - (before ?? t));
    before = now = t;
    if (stack.classList.contains("is-walking")) return true;
    if (chess.turn() === "w" && !over) {
      const held = board.dragFrom || board.selected || null;
      if (held !== holding) {
        holding = held;
        lightUp();
        if (held) foresight.first(board.legalMoves.filter((uci) => uci.startsWith(held)));
      }
      if (tapped) { foresee(tapped.uci); hover(); } else foresee((held && under && under !== held && board.legalMoves.find((uci) => uci.startsWith(held + under))) || null);
    }
    paint(ms);
    return true;
  });

  globalThis.scoutDecide = decide; // review only
  globalThis.scoutChess = async () => ({ Chess }); // review only
  globalThis.scoutDeep = (fen) => import("./sparring.js").then((it) => it.weigh(fen, 8, 16)); // review only
  globalThis.scoutReview = (sans) => { invites.abort(); endShow?.(); chess = new Chess(); for (const san of sans.split(" ")) chess.move(san); show(); }; // review only
  globalThis.scoutWeigh = (fen, lines = 10) => import("./sparring.js").then((it) => it.weigh(fen, lines)); // review only
  show();
  foresight.first(OPENERS);
  void invite(invites).catch(stopped);
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
