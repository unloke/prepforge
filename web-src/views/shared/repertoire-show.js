import { Chess } from "chess.js";
import "../../opening-start.css";
import "./repertoire-show.css";
import { html } from "../../html.js";
import { localBoardInfo } from "../../chess-local.js";
import { pieceSvg } from "../../board/ui.js";
import { boardTranslate } from "./men.js";
import { centerOf, inBook, nameOf, pickReply, repliesTo } from "./position-marks.js";
import { createBranch, everyBranch, movetext, pathTo, playOn, prepared, startPosition, usualReplies } from "./repertoire-tree.js";
import { decide, eye } from "./scout-mind.js";
import { weigh } from "./sparring.js";
import { createClock, createSpring, ribbon, stillMotion, svgEl } from "./stage.js";

// Repertoire's first screen: a repertoire that is ready, put to use. Whatever the
// other side plays, the answer comes out of the tree and waits over its square;
// one touch puts it down. The visitor may as well play anything else. While the
// other side thinks, its time flies: the men's shadows go round like a sundial's
// and its clock runs down.
//
// One thing says what is on the screen: `at`, the position the men are in,
// `ready`, the answer that waits, and the tree. Men, branches and what flies
// between them are springs that head for it, so whatever interrupts them they go
// on from where they are.

const PREPARED = 9; // the visitor's moves that the repertoire knows
const TIME = 600; // seconds on each clock
const LIFT = 0.17, GROW = 0.2; // squares that a waiting man is held up, and how much larger it looks
const IDLE = 2600; // before a man that waits shows that it can be put down
const SOUND = 1; // pawns: a visitor's move that gives away more leaves the repertoire, and the other side makes none that does
const CLOSE = 0.6; // pawns below the best: what else the other side might play
const TILE = 52, CAPTION = 20; // a branch as it is drawn, before it is scaled
const PULL = 230, DRAG = 29;
const spring = (at, pull = PULL, drag = DRAG) => createSpring(at, pull, drag);

export function mountRepertoireShow(host, { board, actions, options = () => ({}) }) {
  const stack = board.board.parentElement, study = board.board.closest(".study"), clock = createClock(board.board);
  // Review only: which of the two trials. "stump": the visitor plays the other side.
  const stump = (() => { try { return localStorage.getItem("rep-look") === "stump"; } catch { return false; } })(), side = stump ? "b" : "w";
  const start = startPosition();
  let at = start, root = null, focus = null, here = null; // `focus`: the branch played last; `here`: the one the other side has just chosen
  let ready = null; // the answer that waits over its square: { i, uci }
  let past = [], work = new AbortController(), rush = false, nudge = null, touchedAt = 0, pressed = null;
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };

  // ----- The men --------------------------------------------------------------

  const layer = document.createElement("div"), air = document.createElement("div"), mark = document.createElement("span"), bars = document.createElement("div");
  layer.className = "rep-men";
  air.className = "rep-air";
  mark.className = "rep-mark";
  bars.className = "rep-bars";
  let men = [], flyers = [], pairs = new Map(), tree = null, links = null, dropped = null, now = 0;
  const flip = (v) => (stump ? 8 - v : v), way = stump ? -1 : 1; // the board from Black's side

  function muster() {
    layer.innerHTML = html`${start.men.map(({ piece }) => html`<span class="rep-man"><i></i>${pieceSvg(piece)}</span>`)}`;
    men = start.men.map(({ square, piece }, i) => ({ el: layer.children[i], piece, x: spring(centerOf(square).x), y: spring(centerOf(square).y), alpha: spring(1, 300, 34), lift: spring(0, 260, 24), away: null })); // `away`: the copy that is on its way to be this man
    layer.append(mark);
  }
  const free = () => !board.dragFrom && !board.selected; // nothing else in hand
  const waiting = () => ready && (stump || free());
  // A man that waits breathes, and after a while shows how it is put down.
  const height = (lift) => {
    if (stillMotion() || stump) return lift;
    const idle = now - touchedAt - IDLE, dip = idle > 0 ? Math.max(0, Math.sin((idle / 2100) * Math.PI * 2 - 1.2)) ** 6 : 0;
    return lift * (1 - 0.12 * (1 + Math.sin(now / 340)) - 0.7 * dip);
  };
  const over = (square) => at.men.some((man) => man.square === square && !man.gone);
  const goalOf = ({ uci }) => { const { x, y } = centerOf(uci.slice(2, 4)); return { x, y: y - (over(uci.slice(2, 4)) ? 0.36 * way : 0) }; };
  const raised = (lift) => LIFT * height(lift) * way;

  function paintMen(ms) {
    const waits = waiting() ? ready : null;
    men.forEach((man, i) => {
      const { square, piece, gone } = at.men[i], held = !gone && square === board.dragFrom, up = waits?.i === i, hint = nudge?.i === i;
      if (held && man.away) claim(man);
      if (man.piece !== piece) { man.piece = piece; man.el.innerHTML = html`<i></i>${pieceSvg(piece)}`; }
      const home = centerOf(square), to = up ? goalOf(waits) : hint ? nudge.to : home;
      [man.x.to, man.y.to, man.alpha.to, man.lift.to] = [to.x, to.y, gone || man.away ? 0 : held ? 0.25 : 1, up ? (pressed?.on ? 0.35 : 1) : hint ? 1 : 0];
      if (dropped?.square === square && !gone) {
        Object.assign(man.x, { at: dropped.x, speed: 0 });
        Object.assign(man.y, { at: dropped.y, speed: 0 });
        man.alpha.at = 1;
        man.rested = false;
        dropped = null;
      }
      const rest = [man.x, man.y, man.alpha, man.lift].map((it) => it.step(ms)).every(Boolean) && !up;
      if (rest && man.rested) return;
      man.rested = rest;
      const far = Math.hypot(man.x.at - home.x, man.y.at - home.y), lift = man.lift.at;
      man.el.style.transform = `${boardTranslate(flip(man.x.at), flip(man.y.at - raised(lift)))} scale(${(1 + GROW * height(lift)).toFixed(3)})`;
      man.el.style.opacity = Math.max(0, Math.min(1, man.alpha.at)).toFixed(3);
      man.el.style.zIndex = up || lift > 0.1 ? 4 : far > 0.05 ? 3 : 1;
      man.el.classList.toggle("is-up", lift > 0.4);
    });
    mark.classList.toggle("is-on", !!waits && !stump);
    if (waits && !stump) { const { x, y } = centerOf(waits.uci.slice(2, 4)); mark.style.transform = boardTranslate(flip(x), flip(y)); }
  }

  const boxOf = (el) => { const a = el.getBoundingClientRect(), b = study.getBoundingClientRect(); return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height }; };
  const spotBox = ({ x, y }, scale = 1) => { const box = boxOf(board.board), size = box.w / 8; return { x: box.x + (flip(x) - scale / 2) * size, y: box.y + (flip(y) - scale / 2) * size, size: size * scale }; };
  const cellBox = (branch) => { // its answer
    const pair = pairs.get(branch);
    if (!pair || pair.alpha.at < 0.4) return null;
    const box = boxOf(tree), size = TILE * pair.size.at;
    return { x: box.x + pair.x.at + (branch.reply ? 0 : -0.5) * size, y: box.y + pair.y.at - size / 2, size };
  };

  const pose = ({ el, x, y, size, alpha }) => { el.style.transform = `translate(${x.at.toFixed(1)}px, ${y.at.toFixed(1)}px) scale(${(size.at / 100).toFixed(4)})`; el.style.opacity = alpha.at.toFixed(3); };
  // A copy of a man that goes to where `to` says, wherever that has moved to.
  function fly(piece, from, to, landed = null) {
    const el = document.createElement("span");
    el.className = "rep-flyer";
    el.innerHTML = pieceSvg(piece);
    air.append(el);
    const flyer = { el, to, landed, x: spring(from.x, 170, 25), y: spring(from.y, 170, 25), size: spring(from.size, 420, 41), alpha: spring(1, 200, 28) };
    pose(flyer); // before its first frame it would lie in the corner
    flyers.push(flyer);
    return flyer;
  }
  function paintFlyers(ms) {
    for (const flyer of flyers) {
      const goal = flyer.to();
      if (goal) [flyer.x.to, flyer.y.to, flyer.size.to] = [goal.x, goal.y, goal.size];
      for (const it of [flyer.x, flyer.y, flyer.size, flyer.alpha]) it.step(ms);
      pose(flyer);
      flyer.seen = true;
      if (flyer.landed && Math.hypot(flyer.x.to - flyer.x.at, flyer.y.to - flyer.y.at) < 5) { flyer.landed(); flyer.landed = null; flyer.done = true; }
      if (flyer.done || flyer.alpha.at < 0.02) { flyer.el.remove(); flyer.over = true; }
    }
    flyers = flyers.filter((flyer) => !flyer.over);
  }
  // The man goes on from where its copy is.
  function claim(man) {
    const { away } = man;
    man.away = away.landed = null;
    away.done = true;
    man.rested = false;
    if (!away.seen) { // nobody has seen it leave
      away.leaving.done = true;
      for (const axis of ["x", "y", "lift"]) Object.assign(man[axis], away.from[axis]);
      man.alpha.at = away.from.alpha;
      return;
    }
    const box = boxOf(board.board), size = box.w / 8;
    Object.assign(man.lift, { at: 1, speed: 0 });
    Object.assign(man.x, { at: flip((away.x.at + away.size.at / 2 - box.x) / size), speed: away.x.speed / size * way });
    Object.assign(man.y, { at: flip((away.y.at + away.size.at / 2 - box.y) / size) + raised(1), speed: away.y.speed / size * way });
    man.alpha.at = away.alpha.at;
  }
  const appear = (man, { x, y }, alpha) => {
    for (const [it, value] of [[man.x, x], [man.y, y], [man.alpha, alpha]]) Object.assign(it, { at: value, speed: 0 });
    man.rested = false;
  };
  const land = () => { for (const man of men) if (man.away) claim(man); };

  // The answer to `branch` comes out of the tree and waits over its square.
  function rise(branch) {
    const { uci } = branch.answer, i = at.men.findIndex(({ square, gone }) => square === uci.slice(0, 2) && !gone), man = men[i], from = cellBox(branch);
    ready = { i, uci };
    if (!from || !waiting() || stillMotion()) return;
    const spot = { x: man.x.at, y: man.y.at - raised(man.lift.at) }, leaving = fly(man.piece, spotBox(spot), () => null);
    leaving.alpha.to = 0;
    const was = Object.fromEntries(["x", "y", "lift"].map((axis) => [axis, { at: man[axis].at, speed: man[axis].speed }])), goal = goalOf(ready);
    was.alpha = man.alpha.at;
    appear(man, goal, 0);
    man.away = fly(man.piece, from, () => spotBox(ready?.i === i ? { x: goal.x, y: goal.y - raised(1) } : centerOf(at.men[i].square), 1 + GROW), () => claim(man));
    Object.assign(man.away, { from: was, leaving });
  }

  // ----- Time -----------------------------------------------------------------

  const left = { me: TIME, them: TIME };
  let running = null, pace = 0; // whose clock runs; how much faster than ours their time goes
  const sun = { angle: 200, speed: spring(0, 60, 15), long: spring(0, 90, 18) };
  const shown = {};
  function paintTime(ms) {
    if (running) left[running] = Math.max(running === "them" ? 4 : 1, left[running] - ms / 1000 * (running === "them" ? pace : 1));
    const flies = running === "them" && pace > 1;
    [sun.speed.to, sun.long.to] = flies ? [330, 1] : [0, 0];
    const rest = sun.speed.step(ms), short = sun.long.step(ms);
    if (!(rest && short && shown.still) && !stillMotion()) {
      sun.angle = (sun.angle + sun.speed.at * ms / 1000) % 360;
      layer.style.setProperty("--sun", `${sun.angle.toFixed(1)}deg`);
      layer.style.setProperty("--long", Math.max(0, sun.long.at).toFixed(3));
      shown.still = rest && short;
    }
    for (const who of ["me", "them"]) {
      const el = bars.querySelector(`.is-${who}`), secs = Math.ceil(left[who]), text = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      if (shown[who] !== text) el.textContent = shown[who] = text;
      el.classList.toggle("is-on", running === who);
    }
    const { x, y, w, h } = boxOf(board.board), key = `${x} ${y} ${w}`;
    if (shown.box !== key) { shown.box = key; Object.assign(bars.style, { transform: `translate(${x}px, ${y}px)`, width: `${w}px`, height: `${h}px` }); }
  }

  // ----- The tree -------------------------------------------------------------

  const down = () => getComputedStyle(study).display === "flex"; // a phone's tree hangs under the board
  function pairOf(branch) {
    let pair = pairs.get(branch);
    if (pair) return pair;
    const from = pairs.get(branch.up), el = document.createElement("div");
    el.className = "rep-pair";
    tree.append(el);
    pair = { el, x: spring(from?.x.at ?? 0, 190, 26), y: spring(from?.y.at ?? 0, 190, 26), size: spring(from ? from.size.at * 0.5 : 0.4, 190, 26), alpha: spring(0, 260, 32), kept: spring(0, 90, 19), face: "" };
    pairs.set(branch, pair);
    return pair;
  }
  const cell = (kind, position) => html`<span class="rep-cell is-${kind}">${position ? pieceSvg(position.men.find(({ square, gone }) => square === position.uci.slice(2, 4) && !gone).piece) : ""}${position ? html`<b>${position.san}</b>` : ""}</span>`;

  // What there is room for, the fork in play largest: its replies, the fork it
  // came from, and the one before that. Everything shown is shown whole; the rest
  // of the tree is folded into the board or into the branch it grows from.
  function plan(flat, w, h) {
    const places = new Map(), last = focus || root;
    if (!last) return places;
    const forks = [last.kids, ...pathTo(last).reverse().map((it) => (it.up ? it.up.kids : [it]))].filter(({ length }) => length);
    const tile = flat ? Math.min(72, (w - 56) / 6) : Math.min(88, (h / 3 - 12) / 1.4, (w - 170) / 4.3), shares = forks[0] === last.kids ? [1, flat ? 0.74 : 0.64, flat ? 0.58 : 0.5] : [flat ? 0.9 : 0.8, 0.6, 0.5];
    const deep = (share) => tile * share * (flat ? 1 + CAPTION / TILE : 2), long = flat ? h : w - 24, least = flat ? 18 : 40, show = [];
    let taken = 0; // by the branches themselves; the rest is the room between them
    for (let i = 0; i < Math.min(3, forks.length); i++) {
      if (i && taken + deep(shares[i]) + (i + 1) * least > long) break;
      taken += deep(shares[i]);
      show.unshift({ fork: forks[i], share: shares[i] });
    }
    const gap = Math.min(flat ? 40 : 76, (long - taken) / show.length);
    let along = 0;
    for (const { fork, share } of show) {
      const size = tile * share, across = flat ? Math.min((w - 20) / fork.length, size * 2 + 24) : Math.min((h - 8) / fork.length, size * 1.4 + 18);
      along += gap;
      fork.forEach((branch, i) => {
        const side = (i - (fork.length - 1) / 2) * across;
        places.set(branch, flat ? { x: w / 2 + side, y: along + size / 2, size: size / TILE } : { x: along + size * (branch.reply ? 1 : 0.5), y: h / 2 + side - size * 0.16, size: size / TILE });
      });
      along += flat ? deep(share) : size * (fork[0].reply ? 2 : 1);
    }
    return places;
  }

  function paintTree(ms) {
    const flat = down(), w = tree.clientWidth, h = tree.clientHeight, trunk = flat ? { x: w / 2, y: 0 } : { x: 0, y: h / 2 }, places = plan(flat, w, h), alive = new Set(root ? everyBranch(root) : []), inked = new Set(at === start ? [] : pathTo(here || focus)), drawn = [];
    for (const branch of alive) pairOf(branch);
    for (const [branch, pair] of pairs) {
      const { x, y, size, alpha, kept, el } = pair, place = places.get(branch);
      let near = branch;
      while (near && !places.has(near)) near = near.up;
      const goal = place || (near ? { ...places.get(near), size: 0.3 } : { ...trunk, size: 0.3 });
      if (alive.has(branch)) [x.to, y.to, size.to] = [goal.x, goal.y, goal.size];
      if (!pair.set && !branch.up) for (const it of [x, y, size]) it.at = it.to;
      pair.set = true;
      alpha.to = place ? 1 : 0;
      kept.to = inked.has(branch) || (branch.leaf && inked.has(branch.up)) ? 1 : 0;
      for (const it of [x, y, size, alpha, kept]) it.step(ms);
      if (!alive.has(branch) && alpha.at < 0.02) { el.remove(); pairs.delete(branch); continue; }
      const face = `${branch.leaf} ${branch.reply?.san} ${branch.answer?.san}`;
      if (face !== pair.face) { pair.face = face; el.innerHTML = branch.leaf ? html`<span class="rep-leaf${branch.leaf[0] === "−" ? " is-worse" : ""}">${branch.leaf}</span>` : html`${branch.reply ? cell("reply", branch.reply) : ""}${cell("answer", branch.answer)}`; }
      el.classList.toggle("is-here", branch === here);
      el.classList.toggle("is-small", size.to < 0.7);
      const half = (branch.reply ? TILE : TILE / 2) * size.at;
      el.style.visibility = alpha.at < 0.02 ? "hidden" : "";
      el.style.transform = `translate(${(x.at - half).toFixed(1)}px, ${(y.at - TILE / 2 * size.at).toFixed(1)}px) scale(${size.at.toFixed(3)})`;
      el.style.opacity = Math.min(1, alpha.at).toFixed(3);
    }
    for (const [branch, { x, y, size, alpha, kept }] of pairs) {
      if (alpha.at < 0.02) continue;
      const up = pairs.get(branch.up), wide = (branch.reply ? TILE : TILE / 2) * size.at, from = !up || up.alpha.at < 0.02 ? trunk : flat ? { x: up.x.at, y: up.y.at + (TILE / 2 + CAPTION) * up.size.at } : { x: up.x.at + (branch.up.reply ? TILE : TILE / 2) * up.size.at, y: up.y.at };
      drawn.push({ from, to: flat ? { x: x.at, y: y.at - TILE / 2 * size.at } : { x: x.at - wide, y: y.at }, alpha: alpha.at, kept: Math.max(0, Math.min(1, kept.at)) });
    }
    while (links.children.length > drawn.length * 2) links.lastChild.remove();
    while (links.children.length < drawn.length * 2) svgEl("path", { class: links.children.length % 2 ? "is-kept" : "" }, links);
    drawn.forEach(({ from: a, to: b, alpha, kept }, i) => {
      const along = Math.max(0, flat ? b.y - a.y : b.x - a.x), points = Array.from({ length: 15 }, (_, n) => { const t = n / 14, s = t * t * (3 - 2 * t); return flat ? [a.x + (b.x - a.x) * s, a.y + along * t] : [a.x + along * t, a.y + (b.y - a.y) * s]; });
      links.children[i * 2].setAttribute("d", along > 1 ? ribbon(points, () => 2.4 * alpha) : "");
      const upto = Math.round(kept * 14);
      links.children[i * 2 + 1].setAttribute("d", upto > 1 && along > 1 ? ribbon(points.slice(0, upto + 1), () => 4 * alpha) : "");
    });
  }

  // ----- The game -------------------------------------------------------------

  // The position that is played on, and what the visitor may do there.
  function face(position, { quiet = false, carried = false } = {}) {
    land();
    at = position;
    ready = nudge = null;
    if (pressed) pressed.on = false;
    const mine = position.fen.split(" ")[1] === side && !position.over;
    running = position.over || (position === start && !stump) ? null : mine ? "me" : "them";
    pace = 1;
    board.setPosition({ fen: position.fen, lastMove: position.uci, legalMoves: mine ? localBoardInfo(position.fen).legal_moves : [], back: quiet, carried });
    bars.querySelector(".rep-turns").classList.toggle("is-on", past.length > 0);
  }
  const until = (done, signal) => new Promise((resolve, reject) => {
    clock.every(() => {
      if (signal.aborted) { reject(signal.reason); return false; }
      if (!done()) return true;
      resolve();
      return false;
    });
  });
  const pause = (ms, signal) => { const from = now; return until(() => rush || now - from >= ms, signal); };

  // What the other side plays: a usual move in the opening, a different one each
  // time, then what a club player would, who gives a little up now and then. At a
  // second look it leaves out what gives up more, or gets it cornered.
  async function choice(position, { list = [], usual = false, due = false } = {}) {
    const { fen } = position, known = usual && inBook(fen) ? repliesTo(fen, 8).filter(({ uci }) => list.includes(uci)) .map(({ uci, share }) => ({ uci, share: share ** 2 })) : [], sum = known.reduce((all, { share }) => all + share, 0);
    const uci = known.length ? pickReply(known.map(({ uci, share }) => ({ uci, share: share / sum }))).uci : (await decide(fen, null, due))?.uci;
    if (!uci) return null;
    const lines = await weigh(fen, 8, 11) || [], close = lines.filter(({ score }) => lines[0].score - score <= CLOSE).map((line) => line.uci);
    const others = eye(new Chess(fen), new Set(close)).map((it) => it.uci).filter((it) => it !== uci && close.includes(it)), [best] = await weigh(fen, 1, 13) || [];
    for (const it of best ? [uci, ...others.slice(0, 3)] : []) {
      const next = playOn(position, it), [foe] = next.over ? [] : await weigh(next.fen, 1, 13) || [];
      if (foe && best.score + foe.score <= SOUND && !(await cornered(next))) return it;
    }
    return best?.uci || uci;
  }
  // After the best answer only one quiet move would hold, or the king would have
  // to walk: nobody gets there on purpose, and what follows looks odd.
  async function cornered(position) {
    const next = playOn(position, await prepared(position.fen)), [first, second] = next.over ? [] : await weigh(next.fen, 8, 11) || [];
    if (!first || !second) return false;
    const chess = new Chess(next.fen), { piece, captured, color, flags } = chess.move(first.uci), home = /[kq]/.test(next.fen.split(" ")[2]);
    return !captured && (first.score - second.score > 1.5 || (color === "b" && piece === "k" && home && !/[kq]/.test(flags)));
  }
  // The usual replies to a branch, each with its answer, and the one to come:
  // { kids, next }. The branch may have changed its mind meanwhile.
  function prepare(branch) {
    const { answer } = branch;
    return branch.work ||= (async () => {
      if (answer.over || (!stump && branch.depth >= PREPARED - 1)) return { kids: [] };
      const list = await usualReplies(answer.fen), uci = stump ? null : await choice(answer, { list, usual: branch.depth < 3, due: branch.depth % 2 === 0 }), some = list.slice(0, 3);
      if (uci && !some.includes(uci)) some[Math.min(some.length, 2)] = uci;
      const kids = await Promise.all(some.map((it) => answered(createBranch(branch, playOn(answer, it)))));
      return { kids, next: kids.find(({ reply }) => reply.uci === uci) };
    })();
  }
  async function answered(branch) {
    const uci = branch.reply.over ? null : await prepared(branch.reply.fen);
    branch.answer = branch.known = uci && playOn(branch.reply, uci);
    return branch;
  }
  const worth = async (position) => { const [best] = await weigh(position.fen, 1, 13) || []; return best ? (position.fen.split(" ")[1] === "w" ? 1 : -1) * best.score : null; };

  // The other side thinks, plays, and the answer is there.
  async function turn(branch, signal) {
    const from = now, thinks = 700 + 450 * Math.random(), spends = left.them * (0.05 + 0.07 * Math.random());
    pace = spends / thinks * 1000;
    if (!branch) { // the repertoire has ended, or the visitor has left it
      const uci = await choice(at);
      if (signal.aborted || !uci) return;
      await pause(thinks - (now - from), signal);
      return face(playOn(at, uci));
    }
    const { kids, next } = await prepare(branch);
    if (signal.aborted) return;
    if (!kids.length) {
      if (at.over) return;
      const score = await worth(at), uci = await choice(at);
      if (signal.aborted) return;
      if (score !== null) branch.kids = [{ ...createBranch(branch, null), leaf: Math.abs(score) < 0.25 ? "=" : `${score > 0 ? "+" : "−"}${Math.abs(score).toFixed(1)}` }];
      pace = left.them * 0.55 / 2.6;
      await pause(2600, signal); // nothing usual is left to play
      return face(playOn(at, uci));
    }
    const shownAt = branch.kids.length ? -Infinity : now;
    branch.kids = kids;
    await until(() => rush || (now - from >= thinks && now - shownAt >= 420), signal);
    here = next;
    face(here.reply);
    if (!here.answer) return;
    void prepare(here);
    await pause(130, signal);
    rise(here);
  }
  // A move that gives too much away was in nobody's repertoire: the visitor is on
  // their own for a move.
  async function strayed(branch, signal) {
    const { answer } = branch, lines = await weigh((branch.reply || start).fen, 8), gave = (score) => (lines?.length ? lines[0].score - score : 0);
    const line = lines?.find(({ uci }) => uci === answer.uci), lost = gave(line ? line.score : await worth(answer) ?? 0);
    if (signal.aborted || lost <= SOUND) return false;
    branch.work = (async () => {
      const uci = await choice(answer), next = uci && createBranch(branch, playOn(answer, uci));
      return { kids: next ? [next] : [], next };
    })();
    return true;
  }

  function run(scene) {
    work.abort();
    work = new AbortController();
    rush = false;
    void scene(work.signal).catch(stopped);
  }
  function play(uci) {
    if (at.fen.split(" ")[1] !== side) return;
    past.push({ at, here, focus, me: left.me, them: left.them });
    const next = playOn(at, uci);
    if (stump) return tried(next);
    const branch = at === start ? root : here;
    if (branch) {
      if (branch.answer?.uci !== uci) Object.assign(branch, { answer: next, kids: [], work: null });
      focus = branch;
      here = null;
    }
    face(next, { carried: !!dropped });
    run(async (signal) => {
      if (branch && branch.answer.uci !== branch.known?.uci) await strayed(branch, signal);
      await turn(branch, signal);
    });
  }
  // The visitor plays the other side: whatever it was, there is an answer to it.
  function tried(next) {
    const up = focus;
    let branch = up.kids.find(({ reply }) => reply.uci === next.uci);
    if (!branch) {
      branch = createBranch(up, next);
      up.kids = [...up.kids.slice(0, 2), branch];
    }
    here = branch;
    face(next, { carried: !!dropped });
    run(async (signal) => {
      if (!branch.answer) await answered(branch);
      if (signal.aborted || !branch.answer) return;
      await pause(150, signal);
      rise(branch);
      await until(() => rush || (now && !men[ready.i].away && Math.hypot(men[ready.i].x.to - men[ready.i].x.at, men[ready.i].y.to - men[ready.i].y.at) < 0.2), signal);
      focus = branch;
      here = null;
      face(branch.answer);
      const { kids } = await prepare(branch);
      if (!signal.aborted) branch.kids = kids;
    });
  }

  function undo() {
    const last = past.pop();
    if (!last) return;
    work.abort();
    const branch = last.at === start ? root : last.here;
    ({ here, focus } = last);
    Object.assign(left, { me: last.me, them: last.them });
    if (!stump && branch && branch.answer !== branch.known) Object.assign(branch, { answer: branch.known, kids: [], work: null });
    face(last.at, { quiet: true });
    if (stump) return;
    if (branch?.answer) run(async (signal) => { void prepare(branch).then(({ kids }) => { if (branch === root && !signal.aborted) root.kids = kids; }); await pause(200, signal); rise(branch); });
  }
  function again() {
    past = [];
    here = focus = null;
    Object.assign(left, { me: TIME, them: TIME });
    root = createBranch(null, null);
    root.answer = root.known = playOn(start, "e2e4");
    const mine = root;
    if (stump) focus = root;
    face(stump ? root.answer : start, { quiet: true });
    if (stump) running = null;
    touchedAt = now;
    run(async (signal) => {
      void prepare(mine).then(({ kids }) => { if (root === mine && !mine.kids.length) mine.kids = kids; });
      if (stump) return invite(signal);
      await pause(650, signal);
      rise(mine);
    });
  }
  // Nobody has moved yet: one of the other side's men shows what it might do.
  async function invite(signal) {
    for (let turn = 0; ; turn++) {
      await until(() => root.kids.length && now - touchedAt > 1500, signal);
      const { uci } = root.kids[turn % root.kids.length].reply, a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4));
      nudge = { i: at.men.findIndex(({ square, gone }) => square === uci.slice(0, 2) && !gone), to: { x: a.x + (b.x - a.x) * 0.55, y: a.y + (b.y - a.y) * 0.55 } };
      await until(() => !nudge || now - touchedAt > 2150, signal);
      nudge = null;
      touchedAt = Math.max(touchedAt, now - 300);
    }
  }

  // ----- The visitor ----------------------------------------------------------

  function touched(event) {
    touchedAt = now;
    nudge = null;
    if (event.type !== "pointerdown") return;
    pressed = { x: event.clientX, y: event.clientY, on: false };
    if (!stack.contains(event.target)) return;
    rush = true;
    if (event.button !== 0 || stump || !waiting() || event.target.closest(".square")?.dataset.square !== ready.uci.slice(2, 4)) return;
    event.stopPropagation(); // the man that waits goes down under the finger
    pressed.on = true;
  }
  const strays = (event) => !pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >= 8;
  // Drawn away instead, it is taken in hand like any other.
  function drawn(event) {
    if (!pressed?.on || !ready || !strays(event)) return;
    pressed.on = false;
    const from = ready.uci.slice(0, 2), man = men[ready.i];
    if (man.away) claim(man);
    Object.assign(man.lift, { at: 0, speed: 0 });
    appear(man, centerOf(from), 0);
    board.pickUp(from, event);
  }
  // Let go, a man goes on from under the finger.
  function released(event) {
    if (pressed?.on) {
      pressed.on = false;
      if (ready && event.type === "pointerup") board.play(ready.uci);
      return;
    }
    if (event.type !== "pointerup" || !board.dragFrom || !strays(event)) return; // a tap leaves it where it is
    const box = board.board.getBoundingClientRect(), x = ((event.clientX - box.left) / box.width) * 8, y = ((event.clientY - box.top) / box.height) * 8, high = event.pointerType === "touch" ? 40 / box.height * 8 : 0;
    const square = nameOf(Math.floor(flip(x)), Math.floor(flip(y))), legal = board.legalMoves.some((uci) => uci.startsWith(board.dragFrom + square));
    dropped = { square: legal ? square : board.dragFrom, x: flip(x), y: flip(y - high) };
  }
  const hands = [["pointermove", drawn], ["pointerup", released], ["pointercancel", released]];
  const act = (event) => {
    const what = event.target.closest("[data-start]")?.dataset.start;
    if (what === "undo") undo();
    else if (what === "again") again();
    else if (what === "go") actions.go({ name: "", color: "white", sans: movetext(root) });
    else if (what) actions[what]?.();
  };
  host.addEventListener("click", act);
  bars.addEventListener("click", act);

  let before = null, stop = null;
  const frame = (t) => {
    const ms = Math.min(64, t - (before ?? t));
    before = t;
    now += ms;
    globalThis.repNow = t; // review only
    if (!tree?.isConnected) return true;
    paintTime(ms);
    paintTree(ms);
    paintFlyers(ms); // before the men: one that lands is a man in the same frame
    paintMen(ms);
    return true;
  };

  return {
    open() {
      const { library } = options();
      host.classList.add("rep-start");
      host.innerHTML = html`<h2 class="start-title">Ready for anything</h2><div class="rep-tree"><svg class="rep-links" aria-hidden="true"></svg></div><footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button>${library ? html`<button type="button" class="btn lg" data-start="library">Library</button>` : ""}</footer>`;
      bars.innerHTML = html`<span class="rep-clock is-them" aria-label="Their clock"></span><span class="rep-turns"><button type="button" class="btn icon" data-start="undo" aria-label="Take back" title="Take back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4 3 9l5 5M3 9h12a5.5 5.5 0 0 1 0 11h-4"/></svg></button><button type="button" class="btn icon" data-start="again" aria-label="Start over" title="Start over"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 8a9 9 0 1 0 1 6M20 3v5h-5"/></svg></button></span><span class="rep-clock is-me" aria-label="Your clock"></span>`;
      for (const key of Object.keys(shown)) delete shown[key];
      tree = host.querySelector(".rep-tree");
      links = host.querySelector(".rep-links");
      pairs = new Map();
      board.setOrientation(stump ? "black" : "white");
      stack.classList.add("is-tree");
      stack.append(layer);
      study.append(bars, air);
      muster();
      again();
      for (const kind of ["pointerdown", "keydown"]) document.addEventListener(kind, touched, true);
      for (const [kind, then] of hands) window.addEventListener(kind, then, true);
      stop = clock.every(frame);
    },
    play,
    stop() {
      stop?.();
      work.abort();
      for (const el of [layer, bars, air]) el.remove();
      flyers = [];
      air.replaceChildren();
      stack.classList.remove("is-tree");
      for (const kind of ["pointerdown", "keydown"]) document.removeEventListener(kind, touched, true);
      for (const [kind, then] of hands) window.removeEventListener(kind, then, true);
    },
  };
}
