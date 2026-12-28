import "./scout-army.css";
import { Chess } from "chess.js";
import { localBoardInfo } from "../../chess-local.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { centerOf, nameOf } from "./position-marks.js";
import { BROKEN, createCracks } from "./scout-cracks.js";
import { createMen } from "./scout-men.js";
import { createForesight, decide } from "./scout-mind.js";
import { out, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man the present stands still, in the dark, and the very man that will answer
// steps out to where it will go. Where that gives something up the board cracks
// under it, the more the wider. Let go, time goes on, and that is what it plays.
// Nothing here plays to its end: every frame sends the men, the light and the
// cracks on from where they are to where they are now to be. Distances are in squares.

const FIRST = 1000, AGAIN = 5000; // before a man shows a visitor who has not touched anything that it can be moved
const OPENERS = ["e2e4", "g1f3", "d2d4", "b1c3", "c2c4", "g2g3", "b2b3"];
const READ = 700, GLANCE = 240, GASP = 450; // how long a move made with a tap waits to be made: in all, once its answer stands there, and longer where that is a blunder
const PATIENCE = 900; // how long it waits for an answer
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function mountShow({ host, board, clock, stack, line, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), foresight = createForesight();
  board.board.classList.add("is-scout");
  const ground = svgEl("svg", { class: "ground", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const dusk = new Map(Array.from({ length: 64 }, (_, i) => [nameOf(i % 8, i >> 3), svgEl("rect", { class: "dusk", x: i % 8, y: i >> 3, width: 1.01, height: 1.01 }, ground)]));
  stack.append(ground);
  const cracks = createCracks({ board, ground }), men = createMen({ board, stack });
  let chess = new Chess(), over = false, work = new AbortController(), rate = 1;
  let now = 0, under = null, holding = null, worth = null, firm = 0; // `firm`: answers in a row without a mistake
  let seen = null; // the move being weighed: { uci, plan }
  let tapped = null; // a man put on a square with a tap: { uci, since, read }, `shown` where nobody tapped
  let showing = null; // the square of a man that shows it can be moved
  let waiting = null; // a move made before its answer was known: time stands still until it is
  let coming = null; // the answer on its way
  let cleared = null, shoved = null; // where the visitor's man makes room for the one that takes it, and a man that is shouldered aside
  let scare = { worry: 0, from: null }; // what the black army shrinks from
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };
  const mine = () => chess.turn() === "w" && !over;

  // ----- Where every man is to be ---------------------------------------------

  const rookOf = (uci) => (men.on(uci.slice(0, 2))?.piece === "k" && { e8g8: "h8f8", e8c8: "a8d8" }[uci]) || null;
  const acting = () => men.all().find(({ act }) => act?.leads);
  const recall = () => { for (const man of men.all()) man.act = null; };
  // Sends a black man, and its rook, off to answer: { to, worry, since, upto }.
  function send(uci, worry) {
    recall();
    for (const [i, one] of [uci, rookOf(uci)].entries()) {
      const man = one && men.on(one.slice(0, 2));
      if (man) Object.assign(man, { act: { to: centerOf(one.slice(2, 4)), at: one.slice(2, 4), worry, since: now, upto: null, landed: false, leads: !i }, soft: false, due: null, sunk: false });
    }
  }
  // How far along its way a man goes by itself: straight there, or in fits and starts.
  function courage({ worry, since, upto }) {
    if (upto !== null) return upto;
    const ms = now - since;
    if (worry < BROKEN) return 1;
    if (stillMotion()) return 0.8;
    if (ms < 280) return 0.55;
    if (ms < 280 + 260 * worry) return 0.55 - 0.35 * worry;
    return 0.92 + 0.08 * Math.sin(ms / 310) - 0.12 * worry * Math.max(0, Math.sin(ms / 620)) ** 3;
  }

  function direct(man) {
    const goal = {}, { act, home } = man;
    if (man.due && Math.hypot(man.x.at, man.y.at) < 0.12) land(man);
    if (man.shade && now >= man.shade.when) goal.dim = man.shade.to;
    if (!goal.dim) delete goal.dim;
    if (cleared === man.square) goal.fade = 0;
    if (!man.black) {
      if (man === men.held()) { if (cleared) goal.lift = 0.72; }
      else if (tapped?.uci.startsWith(man.square)) {
        const to = centerOf(tapped.uci.slice(2, 4)), idle = seen?.plan ? 0 : 0.03 * Math.sin((now - tapped.since) / 160);
        Object.assign(goal, { x: to.x - home.x, y: to.y - home.y, lift: (cleared ? 0.85 : 0.1) + idle });
      } else if (showing === man.square) goal.lift = 0.16;
      else if (shoved === man.square) Object.assign(goal, { x: 0.22, y: 0.1, turn: 24 });
      return goal;
    }
    if (act) {
      const on = courage(act), broken = act.worry >= BROKEN, x = (act.to.x - home.x) * on, y = (act.to.y - home.y) * on, left = Math.hypot(x - man.x.at, y - man.y.at), away = Math.hypot(man.x.at, man.y.at);
      if (!act.landed && left < 0.08 && !broken) { act.landed = true; man.squash.speed = -5; }
      if (act.leads && act.at === seen?.uci.slice(2, 4) && mine() && left < 0.5) cleared = act.at;
      Object.assign(goal, { x, y, slow: broken, lift: Math.min(0.35, left * 0.3) + (away > 0.1 ? 0.05 : 0), fear: act.worry * Math.min(1, away * 2), duck: 0.1 * man.fear.at });
      goal.turn = act.worry * (stillMotion() ? 14 : 13 * Math.sin(now / 190) + (on < 0.5 ? 10 * Math.sign(x || 1) : 0));
    } else if (man.sunk) {
      Object.assign(goal, { y: 0.05, turn: stillMotion() ? 9 : 9 + 4 * Math.sin(now / 210) });
    } else if (scare.worry) {
      // Those who watch lean away and duck; the king most, and those nearest.
      const far = gap(home, scare.from), f = (0.45 + 0.65 * scare.worry) * (man.piece === "k" ? 1.5 : Math.max(0.45, 1.15 - far / 9));
      goal.fear = f;
      Object.assign(goal, { x: ((home.x - scare.from.x) / (far || 1)) * 0.2 * f, y: ((home.y - scare.from.y) / (far || 1)) * 0.16 * f, turn: 9 * f * Math.sign(home.x - scare.from.x || 1), duck: 0.24 * Math.min(1.2, f) });
    }
    if (!stillMotion() && man.fear.at > 0.01) goal.shake = Math.sin(now / 23 + man.id * 1.7) * man.fear.at;
    return goal;
  }

  // ----- What it will do ------------------------------------------------------

  function foresee(uci) {
    if (seen?.uci === uci || (!uci && !seen)) return;
    seen = uci ? { uci, plan: undefined } : null;
    if (!uci) return answer(null);
    const mind = seen, known = foresight.known(uci);
    answer(known);
    if (known !== undefined) return;
    foresight.first([uci]);
    void foresight.ask(uci).then((plan) => { if (seen === mind) answer(plan); });
  }
  function answer(plan) {
    if (seen) seen.plan = plan;
    const at = plan?.uci.slice(2, 4), old = acting();
    cleared = null;
    // The same man on the same errand goes on with it.
    if (!plan) recall();
    else if (old?.square !== plan.uci.slice(0, 2) || old.act.at !== at || old.act.worry !== plan.worry) send(plan.uci, plan.worry);
    lightUp();
    scare = plan?.worry >= BROKEN ? { worry: plan.worry, from: centerOf(at) } : { ...scare, worry: 0 };
    cracks.open(at, plan?.worry || 0, 0.7);
    if (mine()) shoved = at && at !== seen?.uci.slice(2, 4) && chess.get(at)?.color === "w" ? at : null;
  }

  // The present stands still while a man is off the board: it lies in the dark but
  // for the move in the visitor's hand and its answer. It comes back from the
  // square where the man comes down.
  let still = false;
  function lightUp(from = null) {
    const held = mine() ? holding || showing || tapped?.uci.slice(0, 2) : waiting, ways = seen ? [seen.uci, seen.plan?.uci] : [], lit = new Set([held, ...ways.flatMap((uci) => (uci ? [uci.slice(0, 2), uci.slice(2, 4)] : []))]);
    const turns = from || !!held !== still, late = (name) => (stillMotion() ? 0 : 1) * Math.round((held ? 60 : 0) + gap(centerOf(name), centerOf(from || held || "e4")) * (held ? 16 : 45));
    still = !!held;
    for (const [name, shade] of dusk) {
      if (turns) shade.style.setProperty("--late", `${late(name)}ms`);
      shade.classList.toggle("is-on", still && !lit.has(name));
    }
    for (const man of men.all()) {
      const to = still && !lit.has(man.square) ? 1 : 0;
      if (to !== (man.shade?.to || 0)) man.shade = { to, when: now + (turns ? late(man.square) : 0) };
    }
  }

  // ----- It moves -------------------------------------------------------------

  // A man comes down: the square rings, white men beside it sway, and where it
  // was a mistake the crack that was seen coming runs on.
  function land(man) {
    const { force, worry } = man.due, { x, y } = man.home;
    man.due = null;
    man.squash.speed = man.black ? (worry ? -8 : -6) : -4;
    if (worry) cracks.open(man.square, worry, 1);
    if (worry >= BROKEN) {
      playSound("capture");
      man.sunk = true;
      scare = { worry: worry * 1.3, from: man.home };
      const { signal } = work;
      void wait(650, signal).then(() => { if (!seen) scare.worry = 0; }).catch(stopped);
    }
    if (stillMotion()) return;
    const ring = svgEl("circle", { cx: x, cy: y }, ground);
    void tween(360 + 160 * force, (_, k) => { ring.setAttribute("r", 0.42 + 0.75 * force * out(k)); ring.setAttribute("stroke-width", 0.2 * force * (1 - k)); ring.style.opacity = 0.7 * (1 - k); }).then(() => ring.remove());
    for (const other of men.all()) if (!other.black && other !== man) {
      const dx = other.home.x - x, dy = other.home.y - y, far = Math.hypot(dx, dy);
      if (far > 1.6 + force) continue;
      other.x.speed += (dx / far / far) * 6 * force;
      other.y.speed += (dy / far / far) * 6 * force;
      other.turn.speed += (Math.sign(dx || 1) / far) * 420 * force;
      other.still = false;
    }
  }
  const go = (uci, upto, ms, signal) => { for (const one of [uci, rookOf(uci)]) { const act = one && men.on(one.slice(0, 2))?.act; if (act) act.upto = upto; } return wait(ms / rate, signal); };
  async function reply(plan, signal) {
    const { uci, worry } = plan, man = acting();
    // It knows better, and still it goes. Else it waits for the man just moved to come down.
    if (worry >= BROKEN) await go(uci, 0.35, 200 + 120 * worry, signal);
    else if (uci.slice(2, 4) === seen.uci.slice(2, 4)) await go(uci, 0.4, 200, signal);
    await go(uci, 1, 60 + 60 * gap({ x: man.x.at, y: man.y.at }, { x: man.act.to.x - man.home.x, y: man.act.to.y - man.home.y }), signal);
    settle(plan);
  }
  // Makes the answer the position. The man itself may still be on its way.
  function settle({ uci, worry }) {
    coming = waiting = null;
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    const man = men.on(uci.slice(2, 4));
    if (man) man.due = { force: worry ? 0.7 + 0.7 * worry : 0.9, worry };
    if (worry) cracks.open(man.square, worry, 0.7);
  }

  // ----- The game -------------------------------------------------------------

  function show(options = {}) {
    const fen = chess.fen(), white = chess.turn() === "w";
    over = chess.isGameOver();
    shoved = cleared = null;
    men.place(chess);
    if (white) {
      seen = null;
      scare = { ...scare, worry: 0 };
      cracks.open(null, 0, 0);
      for (const man of men.all()) man.sunk = false;
    }
    board.setPosition({ fen, legalMoves: white && !over ? localBoardInfo(fen).legal_moves : [], carried: true, ...options });
    men.paint(now, 0, direct); // the men that it draws anew, where they were
    tell(chess);
    showTaken(chess, (i) => men.spotOf(men.prize(i)));
    if (white) foresight.face(fen, worth, firm > 1);
    if (chess.isCheckmate()) void finale.mate(chess, { won: !white }).catch(() => {});
    else if (chess.isCheck()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }
  function calm() {
    work.abort();
    tapped = coming = waiting = null;
    work = new AbortController();
    rate = 1;
    return work.signal;
  }
  async function play(uci) {
    foresee(uci);
    const known = seen.plan, plan = foresight.ask(uci), signal = calm(), to = uci.slice(2, 4);
    chess.move({ from: uci.slice(0, 2), to, promotion: uci[4] });
    show({ lastMove: uci });
    men.on(to).due = { force: 0.45, worry: 0 };
    if (!known) waiting = to;
    lightUp(to);
    try {
      const found = await plan;
      if (signal.aborted || !found) { if (!signal.aborted) { waiting = null; lightUp(to); } return; }
      coming = found;
      worth = found.score;
      firm = found.worry ? 0 : firm + 1;
      // While it answers, what may come next is thought about already.
      chess.move({ from: found.uci.slice(0, 2), to: found.uci.slice(2, 4), promotion: found.uci[4] });
      foresight.face(chess.fen(), worth, firm > 1);
      chess.undo();
      if (waiting) {
        if (!seen.plan) answer(found);
        await wait(found.worry >= BROKEN ? 850 : 260, signal);
        waiting = null;
        lightUp(to);
      }
      await wait(120 / rate, signal);
      await reply(found, signal);
    } catch (error) { stopped(error); }
  }
  function rewind(plies) {
    calm();
    board.selectSquare(null);
    worth = null;
    scare = { ...scare, worry: 0 };
    men.rouse();
    finale.clear();
    for (let i = 0; i < plies; i++) chess.undo();
    const last = chess.history({ verbose: true }).at(-1);
    show({ back: true, lastMove: last ? last.from + last.to : null });
    for (const man of men.all()) Object.assign(man, { due: null, soft: true });
    lightUp();
  }

  // ----- The visitor ----------------------------------------------------------

  const spotUnder = (event) => {
    const box = board.board.getBoundingClientRect();
    return { x: ((event.clientX - box.left) / box.width) * 8, y: ((event.clientY - box.top) / box.height) * 8 };
  };
  const squareUnder = (event) => {
    const { x, y } = spotUnder(event);
    return x >= 0 && x < 8 && y >= 0 && y < 8 ? nameOf(Math.floor(x), Math.floor(y)) : null;
  };
  let outside = false, carried = null; // a man carried off the board and let go there is no longer in hand
  host.addEventListener("pointermove", (event) => { if (event.isPrimary) outside = !(under = squareUnder(event)); });
  host.addEventListener("pointerleave", () => { under = null; outside = true; });
  host.addEventListener("pointerup", (event) => { if (event.pointerType === "touch") under = null; });
  // A tap puts the man in hand over a square. It waits there, as a held one would,
  // and comes down once the answer is seen, or at once with a second tap.
  function hover() {
    const { uci, since } = tapped, act = acting()?.act, broken = act?.worry >= BROKEN;
    if (act && (act.landed || broken)) tapped.read ??= now + (broken ? GASP : 0);
    if (!tapped.shown && (tapped.read ? now > Math.max(tapped.read + GLANCE, since + READ) : now > since + PATIENCE)) void play(uci);
  }
  board.board.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary) return event.stopPropagation();
    under = squareUnder(event);
    outside = false;
    // A visitor who is ahead of the answer gets it at once.
    if (chess.turn() === "b" && !over) {
      if (coming) { const plan = coming; calm(); settle(plan); lightUp(); } else rate = 2.4;
    }
    if (!mine() || event.button) return;
    const uci = board.selected && board.legalMoves.find((it) => it.startsWith(board.selected + under));
    if (uci?.length === 4) {
      event.stopPropagation();
      if (tapped?.uci === uci) return void play(uci);
      tapped = { uci, since: now, read: null };
      return;
    }
    tapped = null;
    // A man that is not on its square is taken where it is seen.
    const stray = men.strayAt(spotUnder(event));
    if (!stray || stray.square === under || !board.hasLegalFrom(stray.square)) return;
    event.stopPropagation();
    board.pickUp(stray.square, event);
  }, true);

  // Until the visitor first touches anything, a man of theirs shows what they can
  // do: it is picked up, held over a square until the answer is seen, and put back
  // as if nothing had been.
  const invites = new AbortController();
  let endShow = null;
  async function lead(uci, signal) {
    const from = uci.slice(0, 2), man = men.on(from), worn = [[from, "selected"], ...board.legalMoves.filter((it) => it.startsWith(from)).map((it) => [it.slice(2, 4), "legal"])];
    if (stillMotion()) return void (man.hop = now);
    endShow = () => {
      endShow = showing = tapped = null;
      for (const [at, name] of worn) board.squares.get(at).classList.remove(name);
      foresee(null);
      lightUp();
    };
    for (const [at, name] of worn) board.squares.get(at).classList.add(name);
    showing = from;
    lightUp();
    await wait(260, signal);
    tapped = { uci, since: now, read: null, shown: true };
    await wait(1050, signal);
    tapped = null;
    await wait(320, signal);
    endShow();
    man.hop = now;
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
    if (carried && !board.dragFrom && outside && board.selected === carried) board.selectSquare(null);
    carried = board.dragFrom;
    if (mine()) {
      const held = board.dragFrom || board.selected || null;
      if (held !== holding) {
        holding = held;
        lightUp();
        if (held) foresight.first(board.legalMoves.filter((uci) => uci.startsWith(held)));
      }
      foresee(tapped?.uci || (held && under && under !== held && board.legalMoves.find((uci) => uci.startsWith(held + under))) || null);
      if (tapped) hover();
    }
    men.paint(now, ms, direct);
    cracks.paint(ms);
    return true;
  });

  /* review:start */
  globalThis.scoutDecide = decide;
  globalThis.scoutChess = async () => ({ Chess });
  globalThis.scoutDeep = (fen) => import("./sparring.js").then((it) => it.weigh(fen, 8, 16));
  globalThis.scoutReview = (sans) => { invites.abort(); endShow?.(); calm(); chess = new Chess(); for (const san of sans.split(" ")) chess.move(san); show(); };
  globalThis.scoutWeigh = (fen, lines = 10) => import("./sparring.js").then((it) => it.weigh(fen, lines));
  globalThis.scoutState = () => ({ fen: chess.fen(), over, still, seen: seen?.uci, tapped: tapped?.uci, men: men.all().map((man) => ({ id: man.id, square: man.square, piece: man.piece, ...men.spotOf(man), fade: man.fade.at, dim: man.dim.at, size: man.size.at, turn: man.turn.at, held: men.held() === man, rest: man.still })) });
  /* review:end */
  show();
  foresight.first(OPENERS);
  void invite(invites).catch(stopped);
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
