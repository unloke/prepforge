import "./scout-horses.css";
import { Chess } from "chess.js";
import { squareCenter } from "../../board-arrows.js";
import { inkArrow } from "../../board/ink.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, nameOf, pickReply } from "./position-marks.js";
import { createCarrot, createGlove, drawTreat } from "./scout-carrot.js";
import { cocky, horsesOf, jumpsOf, leadOf, patience, preyFrom, rattledReply, scares, spares, storyOf } from "./scout-nerves.js";
import { answersTo } from "./sparring.js";
import { TAU, lerp, out, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: know what your opponent cannot stand, and bring it. The
// visitor plays a game against a carrot, and the visitor has two horses. It
// plays well until a horse comes; then its glove dithers over the board and it
// walks into a fork. Lift a horse and it smells what it can
// take. Distances are in squares.

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mix = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });

export function mountShow({ host, board, clock, line, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const seat = document.createElement("div");
  seat.className = "carrot-seat";
  line.after(seat);
  const layer = svgEl("svg", { class: "paddock", "aria-hidden": "true" });
  host.append(layer);
  const scene = svgEl("g", {}, layer), tracks = svgEl("g", {}, scene), reach = svgEl("g", { class: "horse-reach" }, scene), treats = svgEl("g", {}, scene), stand = svgEl("g", {}, scene), hands = svgEl("g", {}, scene);
  const carrot = createCarrot({ parent: stand, clock }), gloves = [createGlove(hands, 1), createGlove(hands, -1)], [glove, spare] = gloves;
  let chess = new Chess(), over = false, resting = "cool", square = 80, foot = { x: 9, y: 4 }, size = 0.01, work = new AbortController(), hint = null, rate = 1;
  let held = null, hover = null, smelt = [], leaper = null, shaken = false;
  const passes = new Map(), shivers = new Map(); // the horses that have scared it off once, by ply
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };
  const manOn = (at) => board.squares.get(at)?.querySelector(".piece:not(.piece-caught)");
  const lookAt = (at) => { const spot = typeof at === "string" ? centerOf(at) : at; carrot.look((spot.x - foot.x) / 3, (spot.y - foot.y + 116 * size) / 3); };
  const pause = (ms, signal) => wait(ms / rate, signal);

  // ----- Men and horses on the board ------------------------------------------

  const stir = (at, frames, options) => {
    const man = manOn(at);
    if (!man || stillMotion()) return null;
    const cell = board.squares.get(at);
    cell.classList.add("is-stirred");
    const run = man.animate(frames, options);
    run.finished.catch(() => {}).then(() => { if (!shivers.has(at)) cell.classList.remove("is-stirred"); });
    return run;
  };
  function shiver(squares) {
    for (const [at, run] of shivers) if (!squares.includes(at)) { run?.cancel(); shivers.delete(at); board.squares.get(at).classList.remove("is-stirred"); }
    for (const at of squares) if (!shivers.has(at)) shivers.set(at, stir(at, { translate: ["-2.5% 0", "2.5% -1%", "-2% 1%", "2.5% 0", "-2.5% 0"], rotate: ["-3deg", "3deg", "-2deg", "3deg", "-3deg"] }, { duration: 230, iterations: Infinity }));
  }
  const pawAt = (at) => {
    stir(at, [{ translate: "0 0", rotate: "0deg" }, { translate: "0 -26%", rotate: "-9deg", offset: 0.22 }, { translate: "0 0", rotate: "0deg", offset: 0.42 }, { translate: "0 -16%", rotate: "-6deg", offset: 0.62 }, { translate: "0 0", rotate: "0deg", offset: 0.8 }, { translate: "0 0", rotate: "0deg" }], { duration: 760, easing: "ease-out" });
    void wait(320).then(() => dust(at, 5));
  };
  function dust(at, many = 9) {
    if (stillMotion()) return;
    const { x, y } = centerOf(at), puffs = Array.from({ length: many }, (_, i) => ({ el: svgEl("circle", { class: "horse-dust", r: 0.05 + 0.025 * (i % 3) }, tracks), a: Math.PI * (i / (many - 1)), far: 0.5 + 0.12 * ((i * 5) % 4) }));
    void tween(480, (_, k) => puffs.forEach(({ el, a, far }) => {
      el.setAttribute("transform", `translate(${x - Math.cos(a) * far * out(k)} ${y + 0.36 - Math.sin(a) * 0.16 * out(k)}) scale(${1 + k})`);
      el.style.opacity = 0.75 * (1 - k);
    })).then(() => puffs.forEach(({ el }) => el.remove()));
  }
  // Hoofprints along the L it jumped.
  function printsOf(from, to) {
    const a = centerOf(from), b = centerOf(to), long = Math.abs(b.x - a.x) > Math.abs(b.y - a.y), bend = long ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
    const spots = [mix(a, bend, 0.1), mix(a, bend, 0.45), mix(a, bend, 0.8), mix(bend, b, 0.45)];
    spots.forEach((spot, i) => {
      const next = spots[i + 1] || b, turn = (Math.atan2(next.y - spot.y, next.x - spot.x) * 360) / TAU + 90, side = i % 2 ? 0.1 : -0.1, r = (turn * TAU) / 360;
      const el = svgEl("path", { class: "horse-print", d: "M-.075 .08C-.13-.02-.08-.12 0-.12S.13-.02 .075 .08", transform: `translate(${spot.x + Math.cos(r) * side} ${spot.y + Math.sin(r) * side}) rotate(${turn})` }, tracks);
      void tween(1500, (_, k) => { el.style.opacity = k < i * 0.05 ? 0 : Math.min(1, (1 - k) * 2.2); }, { ease: (k) => k }).then(() => el.remove());
    });
  }
  // What a horse attacks from a square, as the board's own knight arrows.
  function reachFrom(at, prey, { fast = false } = {}) {
    reach.innerHTML = "";
    if (!prey.length) return;
    const from = squareCenter(at, "white"), arrows = prey.map((it) => ({ el: svgEl("path", { transform: "scale(.08)" }, reach), to: squareCenter(it.at, "white") }));
    void tween(fast ? 170 : 300, (k) => { for (const { el, to } of arrows) el.setAttribute("d", inkArrow({ from, to, elbow: 1, short: 3, upto: Math.max(0.02, k), scale: 0.85 })); });
  }
  const crumbsAt = (at) => {
    if (stillMotion()) return;
    const { x, y } = centerOf(at), bits = Array.from({ length: 16 }, (_, i) => ({ el: svgEl("rect", { class: i % 4 ? "crumb" : "crumb is-pale", width: 0.09, height: 0.07, rx: 0.02 }, tracks), a: i * 2.4, far: 0.45 + 0.13 * ((i * 7) % 6) }));
    void tween(620, (_, k) => bits.forEach(({ el, a, far }) => {
      el.setAttribute("transform", `translate(${x + Math.cos(a) * far * out(k)} ${y + Math.sin(a) * far * out(k) * 0.8 + 0.7 * k * k}) rotate(${a * 200 * k})`);
      el.style.opacity = Math.min(1, (1 - k) * 3);
    })).then(() => bits.forEach(({ el }) => el.remove()));
  };

  // The horse comes down: the men beside it lean away, whoever it attacks shakes.
  async function land(move, signal) {
    const { from, to, captured } = move, at = centerOf(to);
    stir(to, [{ translate: "0 0", scale: "1" }, { translate: "0 -30%", scale: "1.1", offset: 0.4 }, { translate: "0 0", scale: "1.14 .84", offset: 0.62 }, { translate: "0 0", scale: "1" }], { duration: 330, easing: "ease-in-out" });
    printsOf(from, to);
    lookAt(to);
    await wait(190, signal);
    dust(to);
    for (const man of chess.board().flat()) if (man?.color === "b") {
      const spot = centerOf(man.square), dx = spot.x - at.x, dy = spot.y - at.y, far = Math.hypot(dx, dy);
      if (far < 2.3) stir(man.square, [{ translate: "0 0", rotate: "0deg" }, { translate: `${(dx / far) * 30 / far}% ${(dy / far) * 30 / far}%`, rotate: `${Math.sign(dx || 1) * 16 / far}deg`, offset: 0.3 }, { translate: "0 0", rotate: "0deg" }], { duration: 460, delay: far * 40, easing: "ease-out" });
    }
    if (captured) {
      crumbsAt(to);
      board.board.animate({ translate: ["0 0", "-3px 2px", "3px -1px", "-1px 0", "0 0"] }, { duration: 220 });
      carrot.feel("hurt");
      carrot.bitten(storyOf(chess.history({ verbose: true })).bites);
    } else {
      carrot.feel("scared");
      carrot.jolt(0.8);
    }
    const prey = preyFrom(chess, to);
    reachFrom(to, prey);
    shiver(prey.map((it) => it.at));
    await wait(captured ? 420 : 260, signal);
  }

  // ----- The visitor picks something up ---------------------------------------

  // A horse smells what it can take: each jump worth making has a carrot on it.
  function smell(at) {
    treats.innerHTML = "";
    smelt = at ? jumpsOf(chess, at).slice(0, 3) : [];
    smelt.forEach((jump, i) => {
      const { x, y } = centerOf(jump.to), el = drawTreat(treats), taken = !!jump.taken, big = taken ? 0.0029 : 0.0033;
      jump.el = el;
      void wait(i * 60).then(() => tween(300, (_, k) => el.setAttribute("transform", `translate(${x + (taken ? 0.3 : 0)} ${y + (taken ? -0.05 : 0.26)}) rotate(${18 * (1 - k)}) scale(${big * Math.max(0.01, 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2)})`)));
    });
  }
  function noticeHeld(at) {
    held = at;
    hover = null;
    hint?.abort();
    const horse = at && chess.get(at)?.type === "n";
    smell(horse ? at : null);
    reach.innerHTML = "";
    shiver([]);
    if (!at) return void carrot.feel(resting);
    if (horse) { carrot.feel(smelt.length ? "scared" : "uneasy"); carrot.jolt(0.35); } else if (resting === "cool") carrot.feel("watch");
    lookAt(at);
  }
  // Every square the horse is held over is an answer already.
  function noticeOver(at) {
    if (at === hover || !held) return;
    hover = at;
    if (chess.get(held)?.type !== "n") return;
    const lands = at && board.legalMoves.includes(held + at), jump = smelt.find(({ to }) => to === at);
    const prey = lands ? preyFrom(chess, at).filter((it) => it.at !== held) : [];
    reachFrom(at, prey, { fast: true });
    shiver([...prey.map((it) => it.at), ...(jump?.taken ? [at] : [])]);
    carrot.feel(jump ? "oops" : lands && (prey.length || at[1] > held[1]) ? "scared" : lands ? "watch" : smelt.length ? "scared" : "uneasy");
    if (jump) carrot.jolt(0.5);
  }
  const squareUnder = (event) => {
    const box = board.board.getBoundingClientRect(), x = Math.floor(((event.clientX - box.left) / box.width) * 8), y = Math.floor(((event.clientY - box.top) / box.height) * 8);
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(x, y) : null;
  };
  host.addEventListener("pointermove", (event) => {
    if (over) return;
    const box = board.board.getBoundingClientRect();
    if (chess.turn() === "w") lookAt({ x: (event.clientX - box.left) / square, y: (event.clientY - box.top) / square });
    if (held) noticeOver(squareUnder(event));
  });
  // A press while it dithers makes it hurry.
  board.board.addEventListener("pointerdown", () => {
    if (chess.turn() === "b" && !over) { rate = 2.6; carrot.jolt(0.6); }
    else rest(7000);
  });

  // ----- Its gloves -----------------------------------------------------------

  const gloveSize = () => Math.max(0.0074, 27 / square / 60 * 0.9);
  const idleSpot = (it) => {
    const side = it === glove ? -1 : 1, fear = { scared: 1, oops: 1, hurt: 1, uneasy: 0.55, think: 0.35 }[carrot.mood] || 0;
    return { x: foot.x + side * lerp(58, 40, fear) * size, y: foot.y + lerp(-52, -78, fear) * size };
  };
  async function go(it, to, { signal, ms = 170 + 55 * gap(it, to), shaky = 0 } = {}) {
    const from = { x: it.x, y: it.y }, bow = Math.min(0.7, gap(from, to) * 0.12), span = ms / rate;
    await tween(span, (k, raw) => {
      Object.assign(it, { x: lerp(from.x, to.x, k) + Math.sin(raw * 40) * 0.035 * shaky, y: lerp(from.y, to.y, k) - Math.sin(Math.PI * k) * bow, tilt: Math.sin(Math.PI * raw) * -12 });
    }, { signal });
  }
  const hold = (it, on, signal) => { const from = it.grip; return tween(80, (k) => { it.grip = lerp(from, on ? 1 : 0, k); }, { signal }); };
  const gripAt = ({ x, y }) => ({ x: x + 0.04, y: y - 0.2 });

  // Carries a man along a move as far as `upto`; resolves to a way of putting it.
  async function lift(uci, { signal, upto = 1, shaky = 0, slow = 1 }) {
    const from = centerOf(uci.slice(0, 2)), to = centerOf(uci.slice(2, 4)), cell = board.squares.get(uci.slice(0, 2)), man = manOn(uci.slice(0, 2));
    glove.busy = true;
    await go(glove, gripAt(from), { signal, shaky });
    await hold(glove, true, signal);
    cell.classList.add("is-carried");
    const at = { ...from };
    const put = (spot, up = 0) => {
      Object.assign(at, spot);
      man.style.transform = `translate(${(at.x - from.x) * square}px, ${(at.y - from.y - up) * square}px) scale(${1 + 0.4 * up})`;
      Object.assign(glove, gripAt({ x: at.x, y: at.y - up }));
      lookAt(at);
    };
    const drop = () => { cell.classList.remove("is-carried"); man.style.transform = ""; };
    signal.addEventListener("abort", drop, { once: true });
    const end = mix(from, to, upto);
    await tween(((230 + 60 * gap(from, end)) * slow) / rate, (k, raw) => put({ x: lerp(from.x, end.x, k) + Math.sin(raw * 34) * 0.03 * shaky, y: lerp(from.y, end.y, k) + Math.cos(raw * 27) * 0.02 * shaky }, 0.22 * Math.sin(Math.PI * Math.min(1, raw * (upto < 1 ? 0.5 : 1)))), { signal });
    return {
      at, drop,
      dither: (ms) => tween(ms / rate, (_, raw) => put({ x: end.x + Math.sin(raw * 22) * 0.06, y: end.y + Math.cos(raw * 15) * 0.03 }, 0.22), { signal }),
      back: async (ms) => { const here = { ...at }; await tween(ms / rate, (k) => put(mix(here, from, k), 0.22 * (1 - k)), { signal }); drop(); await hold(glove, false, signal); },
      // Dropped in fright: the man finds its own way home.
      flung: () => { const here = { ...at }; void tween(260, (k, raw) => { man.style.transform = `translate(${(lerp(here.x, from.x, k) - from.x) * square}px, ${(lerp(here.y, from.y, k) - from.y - Math.sin(Math.PI * raw) * 0.5) * square}px) rotate(${-360 * k}deg)`; }, { signal }).then(drop, drop); },
    };
  }
  async function playOut(uci, options) {
    const carried = await lift(uci, options);
    carried.drop();
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci, carried: true });
    if (!options.shaky) stir(move.to, { scale: ["1.12", ".94", "1"] }, { duration: 190 });
    void hold(glove, false).then(() => { glove.busy = false; });
    return move;
  }

  // It reaches for the horse, and the horse snaps.
  async function shy(uci, signal) {
    const at = uci.slice(2, 4), from = centerOf(uci.slice(0, 2)), to = centerOf(at), way = Math.sign(from.x - to.x || 1), far = gap(from, to);
    const carried = await lift(uci, { signal, upto: Math.max(0.35, 1 - 1.05 / far), shaky: 0.8, slow: 1.3 });
    await carried.dither(260);
    stir(at, [{ translate: "0 0", rotate: "0deg" }, { translate: `${way * 30}% ${from.y < to.y ? -26 : 10}%`, rotate: `${way * 14}deg`, scale: "1.16", offset: 0.28 }, { translate: "0 0", rotate: "0deg", scale: "1" }], { duration: 380, easing: "cubic-bezier(.3,1.4,.5,1)" });
    await wait(80, signal);
    playSound("capture");
    carried.flung();
    carrot.feel("hurt");
    carrot.jolt(1.2);
    glove.grip = 0;
    const here = { x: glove.x, y: glove.y };
    await tween(520, (_, k) => Object.assign(glove, { x: here.x + (0.9 * out(k)) + Math.sin(k * 50) * 0.09 * (1 - k), y: here.y - 0.8 * out(k), tilt: Math.sin(k * 44) * 26 * (1 - k) }), { signal });
    carrot.feel("scared");
  }

  // ----- The game -------------------------------------------------------------

  function show({ lastMove = null, carried = false, back = false, ending } = {}) {
    const fen = chess.fen();
    over = chess.isGameOver() || !!ending;
    noticeHeld(null);
    board.setPosition({ fen, lastMove, carried, back, legalMoves: chess.turn() === "w" && !over ? localBoardInfo(fen).legal_moves : [] });
    tell(chess, ending);
    showTaken(chess);
    if (chess.isCheck() && !chess.isCheckmate()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }

  function calm() {
    hint?.abort();
    work.abort();
    work = new AbortController();
    glove.busy = spare.busy = false;
    glove.grip = 0;
    rate = 1;
    return work.signal;
  }

  async function play(uci) {
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }), signal = calm();
    show({ lastMove: uci });
    try {
      const scared = scares(chess, move);
      if (move.piece === "n") await land(move, signal);
      else lookAt(move.to);
      if (chess.isGameOver()) return void await end(signal);
      if (leadOf(chess) >= patience(chess)) return void await resign(signal);
      if (scared) await answerScared(move, signal);
      else await answerCool(signal, shaken);
      shaken = scared;
      if (signal.aborted) return;
      if (chess.isGameOver()) return void await end(signal);
      if (leadOf(chess) >= patience(chess)) return void await resign(signal);
      rest(scared ? 5200 : 6500);
    } catch (error) {
      stopped(error);
    }
  }

  // A scare lasts one move longer than the horse does.
  async function answerCool(signal, dazed) {
    const careless = dazed || cocky(chess), asked = careless ? null : answersTo(chess.fen());
    resting = "cool";
    carrot.feel(dazed ? "uneasy" : careless ? "proud" : "cool");
    await wait(260, signal);
    const { uci } = careless ? rattledReply(chess) : pickReply(spares(chess, await asked));
    if (signal.aborted) return;
    await playOut(uci, { signal, slow: 0.8 });
    if (!held) carrot.feel("cool");
    carrot.jolt(0.4);
  }

  async function answerScared(move, signal) {
    const history = chess.history({ verbose: true }), ply = history.length, { homeOf, dry } = storyOf(history), home = homeOf(move.to);
    const plan = rattledReply(chess, { passed: /[nbrq]/.test(move.captured || "") || [...passes].some(([at, who]) => at < ply && who === home), dry });
    resting = "uneasy";
    if (plan.brave) {
      // Cornered, it shuts its eyes and does it.
      carrot.feel("think");
      await pause(420, signal);
      carrot.feel("hurt");
      await playOut(plan.uci, { signal, shaky: 1 });
      carrot.feel(resting = "cool");
      return;
    }
    carrot.feel("think");
    if (plan.shied) {
      passes.set(ply, home);
      await shy(plan.shied, signal);
    } else if (plan.doubt) {
      const doubt = await lift(plan.doubt, { signal, upto: 0.55, shaky: 0.5 });
      await doubt.dither(300);
      lookAt(move.to);
      carrot.feel("scared");
      await doubt.back(210);
    }
    reach.innerHTML = "";
    await playOut(plan.uci, { signal, shaky: 1, slow: 1.15 });
    shiver([]);
    // The moment it lets go, it sees it.
    const [best] = jumpsOf(chess);
    if (!best || chess.isGameOver()) return void carrot.feel(resting);
    await wait(170, signal);
    if (held) return;
    lookAt(best.to);
    carrot.feel("oops");
    carrot.jolt(0.9);
    await wait(800, signal);
    if (!held) carrot.feel(resting);
  }

  // Left alone, a horse gets restless: the one with somewhere to go, if any.
  function rest(ms) {
    hint?.abort();
    const { signal } = hint = new AbortController();
    void wait(ms, signal).then(async () => {
      if (over || chess.turn() !== "w" || held) return;
      const at = jumpsOf(chess)[0]?.from || horsesOf(chess).find((from) => chess.moves({ square: from }).length);
      if (!at) return;
      pawAt(at);
      lookAt(at);
      if (resting === "cool") carrot.feel("uneasy");
      carrot.jolt(0.5);
      await wait(1300, signal).finally(() => { if (!held && !over) carrot.feel(resting); });
      rest(5200);
    }).catch(stopped);
  }

  // ----- How it ends ----------------------------------------------------------

  // It lays its king down, as anyone would who is this far behind.
  async function resign(signal) {
    show({ lastMove: board.lastMove, carried: true, ending: `Won in ${Math.ceil(chess.history().length / 2)}` });
    const at = chess.board().flat().find((man) => man?.type === "k" && man.color === "b").square, man = manOn(at), spot = centerOf(at);
    carrot.feel("beaten");
    await wait(350, signal);
    glove.busy = true;
    await go(glove, { x: spot.x + 0.35, y: spot.y - 0.3 }, { signal });
    board.squares.get(at).classList.add("is-falling");
    void go(glove, { x: spot.x - 0.05, y: spot.y - 0.1 }, { ms: 200 }).catch(stopped).then(() => { glove.busy = false; });
    let hit = false;
    await tween(560, (_, k) => {
      man.style.transform = `rotate(${-84 * (k < 0.6 ? (k / 0.6) ** 2 : 1 - 0.14 * Math.sin(Math.PI * (k - 0.6) / 0.4))}deg)`;
      if (k >= 0.6 && !hit) { hit = true; playSound("capture"); }
    }, { signal });
    playSound("complete");
    await feast(signal);
  }

  async function end(signal) {
    resting = "beaten";
    reach.innerHTML = "";
    shiver([]);
    if (!chess.isCheckmate()) return void carrot.feel("watch");
    const won = chess.turn() === "b";
    carrot.feel(won ? "beaten" : "proud");
    await finale.mate(chess, { won });
    if (signal.aborted) return;
    if (won) await feast(signal);
    else for (let i = 0; i < 3; i++) await carrot.hop();
  }

  // The nearest horse leaves the board and has it for lunch.
  async function feast(signal) {
    reach.innerHTML = "";
    shiver([]);
    const from = horsesOf(chess).sort((a, b) => gap(centerOf(a), foot) - gap(centerOf(b), foot))[0];
    if (!from) return;
    const man = manOn(from), a = centerOf(from), big = Math.max(1, (118 * size)), b = { x: foot.x + 80 * size, y: foot.y - 0.42 * big };
    const ghost = leaper = document.createElement("div"), box = host.getBoundingClientRect(), stack = board.board.getBoundingClientRect();
    ghost.className = "horse-loose";
    ghost.style.width = ghost.style.height = `${square}px`;
    ghost.innerHTML = pieceSvg("N");
    const put = (x, y, s, tilt = 0) => { ghost.style.transform = `translate(${stack.left - box.left + (x - 0.5) * square}px, ${stack.top - box.top + (y - 0.5) * square}px) rotate(${tilt}deg) scale(${s})`; };
    put(a.x, a.y, 1);
    host.append(ghost);
    man.style.opacity = 0;
    carrot.feel("oops");
    lookAt(a);
    const hops = Math.max(1, Math.round(gap(a, b) / 4));
    await tween(300 + 90 * gap(a, b), (_, k) => {
      const leap = (k * hops) % 1 || (k ? 1 : 0), at = mix(a, b, k);
      put(at.x, at.y - Math.sin(Math.PI * leap) * 1.1, lerp(1, big, k), -14 * Math.cos(Math.PI * leap));
      lookAt(at);
    }, { signal, ease: (k) => k });
    carrot.feel("hurt");
    for (const step of [1, 2]) {
      await tween(300, (_, k) => put(b.x - 0.45 * big * Math.sin(Math.PI * k), b.y + 0.06 * Math.sin(Math.PI * k), big, -20 * Math.sin(Math.PI * k)), { signal });
      playSound("capture");
      await carrot.eat(step);
      await wait(180, signal);
    }
    carrot.feel("beaten");
    carrot.look(1, -0.2);
    // It chews.
    every((t) => {
      if (leaper !== ghost || signal.aborted) return false;
      if (!stillMotion()) put(b.x, b.y, big, Math.sin(t / 95) * 1.7 * (Math.sin(t / 900) > -0.3 ? 1 : 0));
      return true;
    });
  }

  function rewind(plies) {
    const eaten = carrot.eaten;
    calm();
    shaken = false;
    void walk(chess, plies, () => {
      leaper?.remove();
      leaper = null;
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const history = chess.history({ verbose: true }), last = history.at(-1);
      for (const at of passes.keys()) if (at > history.length) passes.delete(at);
      if (eaten) carrot.whole();
      carrot.bitten(storyOf(history).bites);
      resting = last && scares(chess, history.at(-2) || last) ? "uneasy" : "cool";
      reach.innerHTML = "";
      show({ back: true, lastMove: last ? last.from + last.to : null });
      if (eaten) void carrot.grow();
    });
    rest(plies === 0 ? 1200 : 5200);
  }

  // ----- The room -------------------------------------------------------------

  const ask = host.querySelector(".first-ask");
  const place = () => {
    const box = host.getBoundingClientRect(), stack = board.board.getBoundingClientRect();
    if (!stack.width) return;
    square = stack.width / 8;
    scene.setAttribute("transform", `translate(${stack.left - box.left} ${stack.top - box.top}) scale(${square})`);
    // Beside the board it stands over the question; under it, on a seat of its
    // own; where there is no room, on the far edge of the board.
    const own = seat.getBoundingClientRect(), words = ask.getBoundingClientRect(), title = ask.querySelector("h2").getBoundingClientRect(), rule = ask.querySelector(".written-line").getBoundingClientRect();
    let tall, spot;
    if (own.height) {
      tall = own.height - 2;
      spot = { x: own.left + own.width * 0.42, y: own.bottom - 5 };
    } else if (words.bottom < stack.top + 9) {
      tall = Math.min(96, stack.top - rule.bottom - 1);
      spot = { x: words.right - tall * 0.42, y: stack.top + 1 };
    } else if (title.top > stack.bottom) {
      const side = box.right - words.right;
      tall = side > 90 ? Math.min(220, side * 1.7, rule.bottom + 40 - stack.bottom - 44) : title.bottom - stack.bottom - 40;
      spot = side > 90 ? { x: words.right + side / 2, y: rule.bottom + 40 } : { x: words.right - tall * 0.42, y: title.bottom };
    } else {
      tall = Math.min(300, title.top - Math.max(0, box.top) - 46);
      spot = { x: title.left + tall * 0.42, y: title.top - 30 };
      if (tall < 120) { tall = Math.max(70, Math.min(150, title.bottom - box.top)); spot = { x: words.right - tall * 0.6, y: title.bottom }; }
    }
    foot = { x: (spot.x - stack.left) / square, y: (spot.y - stack.top) / square };
    size = tall / 215 / square;
    stand.setAttribute("transform", `translate(${foot.x} ${foot.y}) scale(${size})`);
    for (const it of gloves) if (!it.busy) Object.assign(it, idleSpot(it));
  };
  const layout = new ResizeObserver(place);
  for (const el of [board.board, ask, host, seat]) layout.observe(el);
  place();
  let before = null;
  every((t) => {
    const ms = Math.min(64, t - (before ?? t)), k = 1 - Math.exp(-ms / 70), shake = stillMotion() ? 0 : { scared: 1, hurt: 1, oops: 0.5, uneasy: 0.3 }[carrot.mood] || 0;
    before = t;
    const now = board.dragFrom || board.selected || null;
    if (now !== held && !over && chess.turn() === "w") noticeHeld(now);
    for (const it of gloves) {
      if (!it.busy) {
        const to = idleSpot(it);
        it.x = lerp(it.x, to.x + Math.sin(t / 19 + (it === glove ? 0 : 2)) * 1.6 * size * shake, k);
        it.y = lerp(it.y, to.y + (stillMotion() ? 0 : Math.sin(t / 620 + (it === glove ? 0 : 1)) * 2 * size), k);
        it.tilt = lerp(it.tilt, it === glove ? 14 : -14, k);
      }
      it.paint(Math.min(gloveSize(), it.busy ? 1 : 0.8 * size + 0.2 * gloveSize()));
    }
    smelt.forEach(({ el, to }, i) => { if (el && !stillMotion()) el.style.translate = `0 ${(Math.sin(t / 240 + i) * 0.03 - (to === hover ? 0.12 : 0)).toFixed(3)}px`; });
    return true;
  });
  // A poke is felt.
  carrot.el.addEventListener("pointerdown", () => { carrot.jolt(1.6); if (resting === "cool" && !over) { carrot.feel("think"); void wait(600).then(() => { if (!held && !over && carrot.mood === "think" && chess.turn() === "w") carrot.feel(resting); }); } });

  show();
  // It comes up looking sure of itself. Then the horses smell it.
  void (async () => {
    const { signal } = hint = new AbortController();
    hands.style.opacity = 0;
    await carrot.grow();
    hands.style.opacity = "";
    await wait(650, signal);
    lookAt("b1");
    pawAt("g1");
    await wait(170, signal);
    pawAt("b1");
    await wait(330, signal);
    carrot.feel("watch");
    await wait(520, signal);
    carrot.feel("scared");
    carrot.jolt(1);
    pawAt("g1");
    await wait(900, signal);
    if (!held) carrot.feel("cool");
    rest(3600);
  })().catch(stopped);
  return { play: (uci) => void play(uci), undo: () => rewind(over && chess.turn() === "w" ? 1 : chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
