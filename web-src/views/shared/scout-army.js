import "./scout-army.css";
import { Chess } from "chess.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, nameOf } from "./position-marks.js";
import { ACTS } from "./scout-acts.js";
import { createForesight, eye } from "./scout-mind.js";
import { mannerOf, pickPressure } from "./scout-pressure.js";
import { createSpring, curve, inOut, lerp, out, ribbon, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man over a square, its pressure runs across the board to the men it bears on,
// they act out what it does to them, and the very man that will answer steps out
// to where it will go. Let go, the pressure lands, and that is what it plays.
// Distances are in squares.

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const RUN = 105; // ms the pressure takes over a square
const FELT = 560; // and how long it is felt before the answer comes
const MULL = 1300; // how long a man put on a square with a tap waits there
const BIG = 0.72; // what shakes the whole army
const REST = 4000, AGAIN = 9000; // before a man is nudged for a visitor who sits still

export function mountShow({ host, board, clock, stack, line, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  const ground = svgEl("svg", { class: "ground", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const cord = svgEl("path", { class: "cord" }, ground), pit = svgEl("g", {}, ground), dim = svgEl("rect", { class: "dim", width: 0.96, height: 0.96, rx: 0.06 }, ground), gusts = [0, 1].map(() => svgEl("path", { class: "gust" }, ground));
  stack.append(ground);
  let chess = new Chess(), over = false, work = new AbortController(), nudge = new AbortController(), rate = 1;
  let now = 0, touched = 0, under = null, holding = null, worth = null;
  let seen = null; // the move being weighed: { uci, plan }
  let scene = null; // the pressure acted out: { kind, weight, by, on, ties, square, spots, since }
  let tapped = null; // a man put on a square with a tap: { uci, since }
  let feint = null; // a white man that the answer goes up to: { square, by, act, far }
  let recent = [], chosen = new Map(); // kinds of pressure shown, latest first; and by move, this turn's
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };
  const manOn = (at) => board.squares.get(at)?.querySelector(".piece:not(.piece-caught)");

  // ----- The army -------------------------------------------------------------

  // Each black man: how far from its square it is, how frightened, what part it
  // has in the scene and how far it is in it, and where it is off to, if it is:
  // { to, doubt, wrong, since, upto }.
  const army = new Map();
  function muster() {
    const men = chess.board().flat().filter((man) => man?.color === "b");
    for (const at of army.keys()) if (!men.some(({ square }) => square === at)) army.delete(at);
    for (const { square, type } of men) if (army.get(square)?.type !== type) army.set(square, { square, type, home: centerOf(square), x: createSpring(0, 480, 38), y: createSpring(0, 480, 38), fear: createSpring(0, 150, 20), squash: createSpring(0, 700, 22), phase: square.charCodeAt(0) * 1.7 + square.charCodeAt(1) * 2.3, act: null, part: null, mood: createSpring(0, 210, 25), pose: null });
  }
  const rookOf = (uci) => (army.get(uci.slice(0, 2))?.type === "k" && { e8g8: "h8f8", e8c8: "a8d8" }[uci]) || null;
  const acting = () => [...army.values()].find(({ act }) => act?.leads);
  function send(uci, options = {}) {
    for (const [i, one] of [uci, rookOf(uci)].entries()) {
      const man = one && army.get(one.slice(0, 2));
      if (man) man.act = { to: centerOf(one.slice(2, 4)), at: one.slice(2, 4), doubt: 0, wrong: false, since: now, upto: null, landed: false, leads: !i, ...options };
    }
  }
  const recall = () => { for (const man of army.values()) man.act = null; };

  // How far along its way a man goes by itself: straight there, or in fits and starts.
  function courage({ doubt, wrong, since, upto }) {
    if (upto !== null) return upto;
    const ms = now - since;
    if (ms < 0) return 0;
    if (stillMotion() || doubt < 0.25) return 1;
    if (ms < 240) return 0.5;
    if (ms < 240 + 380 * doubt) return 0.5 - 0.3 * doubt;
    return wrong ? 0.9 + 0.08 * Math.sin(ms / 310) : 1;
  }
  // A fright runs through all its men, out from a square; the king has most.
  function frighten(force, from) {
    const center = from && centerOf(from);
    for (const man of army.values()) {
      const far = center ? gap(man.home, center) : 0;
      man.fear.to = force && !man.part && !man.act?.leads ? force * (man.type === "k" ? 1.4 : Math.max(0.45, 1.15 - far / 9)) : 0;
      man.fear.pull = 260 - 22 * far;
      man.from = center || man.from;
    }
  }

  // ----- The scene ------------------------------------------------------------

  const press = createSpring(1, 120, 16), ease = createSpring(1, 60, 14); // how hard it lands, and what the answer takes off it
  function cast(pressure) {
    const same = pressure && scene && pressure.kind === scene.kind && pressure.on[0] === scene.on[0] && pressure.by === scene.by && pressure.square === scene.square;
    if (same) return;
    for (const man of army.values()) man.part = null;
    ease.to = ease.at = 1;
    ground.dataset.kind = pressure?.kind || ""; // review only
    scene = pressure && { ...pressure, since: now, spots: { by: centerOf(pressure.by), on: pressure.on.map(centerOf), ties: pressure.ties.map(centerOf), square: pressure.square && centerOf(pressure.square) } };
    if (!scene) return;
    for (const role of ["ties", "on"]) scene[role].forEach((at, i) => { const man = army.get(at); if (man && ACTS[scene.kind][role]) { man.part = { role, i }; man.mood.at *= 0.3; } });
  }
  const strength = () => Math.min(1.75, (0.88 + 0.5 * scene.weight) * press.at * ease.at);
  // Where a man of the scene is now, or null before the pressure has reached it.
  function poseOf({ role, i }, spot) {
    const ms = now - scene.since - RUN * gap(scene.spots.by, spot);
    return ms < 0 && !stillMotion() ? null : ACTS[scene.kind][role](spot, stillMotion() ? 330 : ms, strength(), scene.spots, i);
  }
  // The answer takes the pressure off: they straighten up.
  function relieve() {
    ease.to = 0;
    for (const at of scene?.on || []) { const man = army.get(at); if (man && !man.act) man.squash.speed = 5.5; }
  }
  const css = ({ x, y, turn, tall }, square) => `translate(${(x * square).toFixed(2)}px, ${(y * square).toFixed(2)}px) rotate(${turn.toFixed(2)}deg) scale(${(1 / Math.sqrt(1 + tall)).toFixed(3)}, ${(1 + tall).toFixed(3)})`;

  // White men take part too: one that pushes, or one that the answer frightens.
  const dressed = new Map();
  function dressWhite(square) {
    const worn = new Map();
    const dress = (el, pose) => { if (el) { worn.set(el, true); el.style.transform = css(pose, square); el.closest(".square")?.classList.add("is-out"); } };
    if (scene && ACTS[scene.kind].by) dress(chess.turn() === "w" && scene.by === seen?.uci.slice(2, 4) ? board.ghost?.querySelector(".piece") || (tapped && manOn(tapped.uci.slice(0, 2))) : manOn(scene.by), poseOf({ role: "by", i: 0 }, scene.spots.by) || { x: 0, y: 0, turn: 0, tall: 0 });
    if (feint && acting()?.act.landed) dress(manOn(feint.square), ACTS[feint.act].on(centerOf(feint.square), now, feint.far, { by: centerOf(feint.by) }));
    for (const el of dressed.keys()) if (!worn.has(el)) { el.style.transform = ""; el.closest(".square")?.classList.remove("is-out"); }
    dressed.clear();
    for (const el of worn.keys()) dressed.set(el, true);
  }

  // The pressure itself: a gust that shoots from the white man to those it bears on,
  // once as it arrives and once as it lands.
  function blow() {
    const goals = !scene || stillMotion() ? [] : /shut|spoil|king/.test(scene.kind) ? [scene.spots.square] : scene.spots.on;
    gusts.forEach((gust, i) => {
      const goal = goals[i], { by } = scene?.spots || {}, long = goal ? gap(by, goal) : 0, k = long > 0.3 ? (now - scene.since) / (RUN * long) : 9;
      if (k > 1.9) { gust.setAttribute("d", ""); return; }
      const at = (part) => ({ x: lerp(by.x, goal.x, part), y: lerp(by.y, goal.y, part) }), head = out(Math.min(1, k)), tail = Math.max(0, (k - 0.75) / 1.15);
      gust.setAttribute("d", ribbon(curve(at(tail), at(head * 0.94), 0, 14), (part) => (0.1 + 0.34 * part) * (1 - 0.6 * tail)));
    });
    const shut = scene?.kind === "shut" && now - scene.since > RUN * gap(scene.spots.by, scene.spots.square);
    if (shut) { dim.setAttribute("x", scene.spots.square.x - 0.48); dim.setAttribute("y", scene.spots.square.y - 0.48); }
    dim.classList.toggle("is-on", !!shut);
  }

  const swell = createSpring(0, 90, 19); // how far the board has given way under a mistake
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
    for (const spring of [press, ease, swell]) spring.step(ms);
    const strap = (from, to, tight, thin) => {
      const long = gap(from, to) || 1, points = curve(from, to, 0, 18);
      if (!still) points.forEach((point, i) => { const k = i / 18, wave = Math.sin(k * 11 + t / 60) * 0.1 * tight * Math.sin(Math.PI * k); point[0] += wave * (to.y - from.y) / long; point[1] -= wave * (to.x - from.x) / long; });
      tie += ribbon(points, thin);
    };
    for (const man of army.values()) {
      const el = manOn(man.square), { x, y, fear, squash, mood, act, home, phase } = man;
      if (!el) continue;
      const on = act ? courage(act) : 0, goal = act ? { x: (act.to.x - home.x) * on, y: (act.to.y - home.y) * on } : { x: 0, y: 0 }, slow = act ? Math.max(act.wrong ? 0.9 : 0, act.doubt) : 0;
      // It stops short of a man the visitor still holds there.
      if (act?.leads && act.at === seen?.uci?.slice(2, 4) && chess.turn() === "w") { const far = gap(home, act.to), k = Math.max(0.2, 1 - 0.7 / far); goal.x *= k; goal.y *= k; }
      [x.to, y.to] = [goal.x, goal.y];
      x.pull = y.pull = 480 - 300 * slow;
      x.drag = y.drag = 38 - 15 * slow;
      const part = man.part && scene ? poseOf(man.part, home) : null;
      if (part) man.pose = part;
      mood.to = part ? 1 : 0;
      for (const spring of [x, y, fear, squash, mood]) spring.step(ms);
      const left = Math.hypot(goal.x - x.at, goal.y - y.at), away = Math.hypot(x.at, y.at), f = Math.max(0, fear.at);
      // One thing at a time: as the answer sets out, the men under pressure quiet down.
      if (act?.leads && now > act.since) ease.to = Math.min(ease.to, 0.35);
      if (act?.leads && act.wrong && away > 0.6) { breakUp(act.at); swell.to = 0.5; }
      if (act && on > 0.9 && !act.landed && left < 0.08) { act.landed = true; squash.speed = -5; if (act.leads && act.solved) relieve(); }
      if (act?.landed && feint?.act === "clash") { const spot = centerOf(feint.square), push = ACTS.clash.by(act.to, now, 0.5, { on: [spot] }); man.push = push; } else man.push = null;
      const pose = { x: x.at + (man.push?.x || 0), y: y.at + (man.push?.y || 0), turn: man.push?.turn || 0, tall: squash.at }, shake = still ? 0 : Math.sin(t / 23 + phase);
      if (act) {
        pose.y -= Math.min(0.35, left * 0.3) + (away > 0.1 ? 0.05 : 0);
        if (act.wrong) { const w = Math.min(1, away * 2); pose.turn += shake * 4 * w + (still ? 12 : 12 * Math.sin(t / 190)) * w; pose.x += shake * 0.03 * w; pose.tall -= 0.08 * w; }
      }
      // What it is going through, less the farther it has gone from it.
      const deep = mood.at * Math.max(0, 1 - 1.6 * away);
      if (man.pose && deep > 0.01) for (const key of ["x", "y", "turn", "tall"]) pose[key] += man.pose[key] * deep;
      if (man.from && f > 0.01) {
        const far = gap(man.from, home) || 1;
        pose.x += ((home.x - man.from.x) / far) * 0.2 * f + shake * 0.02 * f;
        pose.y += ((home.y - man.from.y) / far) * 0.16 * f;
        pose.turn += 9 * f * Math.sign(home.x - man.from.x || 1) + shake * 4 * f;
        pose.tall -= 0.22 * Math.min(1.2, f);
      }
      const busy = away > 0.02 || f > 0.01 || deep > 0.01 || Math.abs(squash.at) > 0.004 || !!act, { classList } = board.squares.get(man.square);
      classList.toggle("is-out", busy);
      classList.toggle("is-carried", away > 0.05);
      classList.toggle("is-acting", deep > 0.05);
      el.style.transform = busy ? css(pose, square) : "";
      const end = { x: home.x + pose.x, y: home.y + pose.y + 0.12 };
      // What ties it to its square: taut while it is sure, slack and shaking when not.
      if (away > 0.12) strap(home, end, act?.wrong ? 0.8 : 0, (k) => lerp(0.32, act?.wrong ? 0.07 : 0.14, away > 0.5 ? k : k * 2 * away));
      // A pinned man and one that holds two are bound to the men they serve.
      if (man.part?.role === "on" && part && ACTS[scene.kind].bound) for (const spot of scene.spots.ties) strap({ x: spot.x, y: spot.y + 0.12 }, end, 0, (k) => (0.2 - 0.1 * Math.sin(Math.PI * k)) * mood.at);
    }
    cord.setAttribute("d", tie);
    dressWhite(square);
    blow();
    const open = Math.max(0, Math.min(1, swell.at));
    for (const crack of pit.children) crack.setAttribute("stroke-dashoffset", 1 - Math.min(1, open * 1.5));
    pit.style.opacity = open > 0.03 ? 0.3 + 0.7 * open : 0;
  }

  // ----- What it will do ------------------------------------------------------

  // Shows what a move does to the other side at once, and the answer when it is known.
  function foresee(uci) {
    if (seen?.uci === uci || (!uci && !seen)) return;
    seen = uci ? { uci, plan: undefined } : null;
    if (!uci) { cast(null); return answer(null); }
    if (!chosen.has(uci)) chosen.set(uci, pickPressure(foresight.pressures(uci), recent));
    seen.pressure = chosen.get(uci);
    cast(seen.pressure);
    const mine = seen, known = foresight.known(uci);
    if (known !== undefined) return answer(known);
    recall();
    feint = null;
    foresight.first([uci]);
    void foresight.ask(uci).then((plan) => { if (seen === mine) answer(plan); });
  }
  function answer(plan) {
    if (seen) seen.plan = plan;
    const at = plan?.uci.slice(2, 4), pressure = seen?.pressure, weight = pressure?.weight || 0;
    recall();
    feint = null;
    if (plan) {
      const { manner, other, solved } = mannerOf(new Chess(foresight.fenOf(seen.uci)), plan.uci, pressure);
      Object.assign(seen, { manner, other, solved });
      // First the pressure is felt, then the answer comes of it.
      const reach = pressure ? RUN * Math.min(4, gap(centerOf(pressure.by), centerOf(pressure.on[0]))) + FELT + 200 * weight : 0;
      send(plan.uci, { doubt: weight > 0.25 ? weight : 0, wrong: plan.wrong, since: Math.max(now, (scene?.since ?? now) + reach), solved: solved && !plan.wrong });
      if (/meet|aim/.test(manner) && other !== seen.uci.slice(0, 2) && (other !== seen.uci.slice(2, 4) || chess.turn() === "b")) feint = { square: other, by: at, act: manner === "meet" ? "clash" : "hit", far: manner === "meet" ? 0.55 : 0.75 };
    }
    frighten(weight >= BIG ? 0.8 * weight : 0, pressure?.by);
    swell.to = 0;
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

  async function reply({ uci, wrong, instead }, signal) {
    const to = uci.slice(2, 4), other = instead && instead.slice(0, 2) !== uci.slice(0, 2) ? instead : null, weight = seen.pressure?.weight || 0, { manner, solved } = seen;
    // Hard pressed, another nearly goes; mistaken, it looks back once more.
    if (other && (wrong || weight > 0.42)) {
      await go(uci, 0.06, 160, signal);
      send(other, { leads: false, upto: 0.45 });
      await wait(300 / rate, signal);
      await go(other, 0, 220, signal);
      army.get(other.slice(0, 2)).act = null;
    }
    if (wrong) {
      await go(uci, 0.6, 380, signal);
      await go(uci, 0.35, 190, signal);
    }
    const man = acting();
    await go(uci, 1, 100 + (wrong ? 230 : 60 * gap({ x: man.x.at + man.home.x, y: man.y.at + man.home.y }, man.act.to)), signal);
    man.squash.to = 0.16;
    await wait(80 / rate, signal);
    const struck = seen.other, eased = solved ? seen.pressure.on.filter((at) => at !== uci.slice(0, 2)) : [];
    chess.move({ from: uci.slice(0, 2), to, promotion: uci[4] });
    recall();
    feint = null;
    const last = scene;
    show({ lastMove: uci, carried: true });
    const landed = army.get(to);
    if (!landed) return;
    strike(to, wrong ? 1.3 : manner === "take" ? 1.15 : 0.85);
    landed.squash.speed = wrong ? -8 : -6;
    if (wrong) {
      // What it overlooked goes on, and it stands badly.
      playSound("capture");
      breakUp(to);
      swell.to = 1;
      board.squares.get(to).classList.add("is-shaken");
      if (last?.on.every((at) => army.has(at))) cast(last);
      frighten(0.7, to);
      landed.fear.to = 0;
      void wait(600, signal).then(() => { if (!seen) frighten(0); }).catch(stopped);
      return;
    }
    for (const at of eased) if (army.has(at)) army.get(at).squash.speed = 5.5;
    const flinch = (at, far) => manOn(at)?.animate({ translate: ["0 0", `0 ${16 * far}%`, "0 0"], rotate: ["0deg", `${-16 * far}deg`, `${10 * far}deg`, "0deg"] }, { duration: 420, easing: "ease-out" });
    if (manner === "aim") flinch(struck, 1);
    else if (manner === "meet") { flinch(struck, 0.6); manOn(to)?.animate({ translate: ["0 0", "0 16%", "0 0"] }, { duration: 220, easing: "ease-out" }); }
    // The door shuts: the men around the king close ranks.
    else if (manner === "castle") for (const man of army.values()) if (man !== landed && gap(man.home, landed.home) < 2.3) { man.squash.speed = -5; manOn(man.square)?.animate({ translate: ["0 0", `${Math.sign(landed.home.x - man.home.x) * 14}% 0`, "0 0"] }, { duration: 300, easing: "ease-out" }); }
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
      chosen = new Map();
      cast(null);
      frighten(0);
    }
    touched = now;
    board.setPosition({ fen, legalMoves: mine && !over ? localBoardInfo(fen).legal_moves : [], ...options });
    muster();
    tell(chess);
    showTaken(chess);
    if (mine) foresight.face(fen, worth);
    if (chess.isCheckmate()) void finale.mate(chess, { won: !mine }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  function calm() {
    work.abort();
    nudge.abort();
    putDown();
    press.to = 1;
    work = new AbortController();
    rate = 1;
    return work.signal;
  }
  async function play(uci, options = {}) {
    foresee(uci);
    const signal = calm(), { pressure } = seen, weight = pressure?.weight || 0, plan = foresight.ask(uci);
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    recent = [pressure?.kind || null, ...recent].slice(0, 2);
    show({ lastMove: uci, ...options });
    // The pressure lands: harder than it felt in the hand, and it takes them longer.
    strike(uci.slice(2, 4), 0.45 + 0.8 * weight);
    manOn(uci.slice(2, 4))?.animate({ scale: ["1.16", "1.12 .8", ".97 1.05", "1"] }, { duration: 200 + 260 * weight, easing: "ease-out" });
    try {
      if (pressure) {
        for (const man of army.values()) if (man.act) Object.assign(man.act, { upto: weight > 0.25 ? 0.05 : null, landed: false });
        scene.since = now;
        ease.to = ease.at = 1;
        press.to = 1.8;
        if (weight > 0.4) frighten(0.35 + 0.6 * weight, pressure.by);
        await wait((330 + 650 * weight + RUN * Math.min(4, gap(centerOf(pressure.by), centerOf(pressure.on[0])))) / rate, signal);
        press.to = 1;
        frighten(0);
      }
      const known = await plan;
      if (signal.aborted || !known) return;
      worth = known.score;
      if (!seen.plan) { answer(known); await wait(300, signal); }
      await reply(known, signal);
    } catch (error) { stopped(error); }
  }
  function rewind(plies) {
    calm();
    recall();
    cast(null);
    feint = null;
    frighten(0);
    worth = null;
    recent = [];
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      army.clear();
      for (const cell of board.squares.values()) cell.classList.remove("is-out", "is-carried", "is-acting");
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
  // and comes down by itself, or at once with a second tap.
  function putDown() {
    if (!tapped) return;
    const from = tapped.uci.slice(0, 2), man = manOn(from);
    tapped = null;
    if (man) man.style.translate = "";
    board.squares.get(from).classList.remove("is-lifted");
  }
  function hover() {
    const { uci, since } = tapped, a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), k = stillMotion() ? 1 : inOut(Math.min(1, (now - since) / 230)), square = board.board.clientWidth / 8;
    manOn(uci.slice(0, 2)).style.translate = `${lerp(0, b.x - a.x, k) * square}px ${(lerp(0, b.y - a.y, k) - 0.16 * Math.sin(Math.PI * k) - 0.1) * square}px`;
    if (now - since > MULL) void play(uci, { carried: true });
  }
  board.board.addEventListener("pointerdown", (event) => {
    under = squareUnder(event);
    nudge.abort();
    touched = now;
    if (chess.turn() === "b") rate = 2.4; // on with it
    const uci = event.pointerType === "touch" && board.selected && board.legalMoves.find((it) => it === board.selected + under);
    if (!uci) return putDown();
    event.stopPropagation();
    if (tapped?.uci === uci) return void play(uci, { carried: true });
    putDown();
    tapped = { uci, since: now };
    board.squares.get(uci.slice(0, 2)).classList.add("is-lifted");
  }, true);
  // The visitor takes a man in hand: the other side looks up.
  function lookUp(from) {
    if (stillMotion()) return;
    for (const { square, home } of army.values()) manOn(square)?.animate({ translate: ["0 0", "0 -7%", "0 0"], scale: ["1", ".97 1.06", "1"] }, { duration: 260, delay: gap(home, centerOf(from)) * 22, easing: "ease-out" });
  }
  // Someone who sits still sees one man picked at, until they touch the board.
  function rouse() {
    const at = !chess.history().length ? "e2" : (eye(chess)[1] || eye(chess)[0]).uci.slice(0, 2), man = manOn(at), cell = board.squares.get(at);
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
          foresight.first(board.legalMoves.filter((uci) => uci.startsWith(held)));
        }
      }
      if (tapped) { foresee(tapped.uci); hover(); } else foresee((held && under && under !== held && board.legalMoves.find((uci) => uci.startsWith(held + under))) || null);
      if (held) touched = t;
      else if (t - touched > REST && !stillMotion()) { touched = t + AGAIN - REST; rouse(); }
    }
    paint(ms);
    return true;
  });

  globalThis.scoutReview = (sans) => { chess = new Chess(); for (const san of sans.split(" ")) chess.move(san); show(); }; // review only
  show();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
