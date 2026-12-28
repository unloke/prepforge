import "../../opening-start.css";
import "./repertoire-show.css";
import { html } from "../../html.js";
import { localBoardInfo } from "../../chess-local.js";
import { pieceSvg } from "../../board/ui.js";
import { playSound } from "../../core/sound.js";
import { boardTranslate } from "./men.js";
import { centerOf, nameOf, repliesTo } from "./position-marks.js";
import { createBranch, everyBranch, movetext, pathTo, playOn, startPosition, usualReplies } from "./repertoire-tree.js";
import { createClock, createSpring, ribbon, svgEl } from "./stage.js";

// Repertoire's first screen. The other side's usual moves branch off, each waits
// for the visitor's answer, and the answer stays on its branch.
//
// One thing says what is on the screen: `at`, the position the men are in, and
// the tree. Men, branches and what flies between them are springs that head for
// it, so whatever interrupts them they go on from where they are. A running
// scene only changes `at`; `hurry` puts it at the scene's end.

const FIRST = 1100, AGAIN = 5200; // before the board shows a visitor who has not touched it what to do
const TURNS = 200; // an answer stands on the board, before it goes to its branch and the board turns to the next
const SPREAD = 440; // how long the replies are all on the board at once
const STEP = 270; // a move that is already in the tree
const TILE = 52, CAPTION = 20; // a branch as it is drawn, before it is scaled
const OPENERS = [["e2e4", ["e7e5", "g1f3"], ["c7c5", "g1f3"], ["e7e6", "d2d4"]], ["d2d4", ["d7d5", "c2c4"], ["g8f6", "c2c4"], ["f7f5", "g2g3"]]];
const PULL = 230, DRAG = 29;
const spring = (at, pull = PULL, drag = DRAG) => createSpring(at, pull, drag);

export function mountRepertoireShow(host, { board, actions, options = () => ({}) }) {
  const stack = board.board.parentElement, study = board.board.closest(".study"), clock = createClock(board.board);
  let start = startPosition(), at = start, root = null, here = null; // `here`: the branch whose answer the board waits for
  let work = new AbortController(), end = null; // `end`: what the running scene comes to
  let showing = false, dropped = null, shownTree = null, opening = null; // `opening`: the branch whose replies are coming out
  const replies = new Map(); // by position, or the promise of them
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };

  // ----- On the screen --------------------------------------------------------

  const layer = document.createElement("div"), air = document.createElement("div"), dusk = svgEl("svg", { class: "rep-dusk", viewBox: "0 0 8 8", "aria-hidden": "true" });
  layer.className = "rep-men";
  air.className = "rep-air";
  const shades = new Map(Array.from({ length: 64 }, (_, i) => [nameOf(i % 8, i >> 3), svgEl("rect", { x: i % 8, y: i >> 3, width: 1.01, height: 1.01 }, dusk)]));
  const dim = (lit) => { for (const [name, shade] of shades) shade.classList.toggle("is-on", !!lit && !lit.includes(name)); };
  let men = [], flyers = [], pairs = new Map(), tree = null, links = null;

  function muster() {
    layer.innerHTML = html`${start.men.map(({ piece }) => html`<span class="rep-man">${pieceSvg(piece)}</span>`)}`;
    men = start.men.map(({ square, piece }, i) => ({ el: layer.children[i], piece, x: spring(centerOf(square).x), y: spring(centerOf(square).y), alpha: spring(1, 300, 34), size: spring(1, 420, 30), away: null })); // `away`: the copy that is on its way to be this man
  }

  let lifted = null; // a man that shows it can be moved
  function paintMen(ms) {
    const carried = board.dragFrom;
    men.forEach((man, i) => {
      const { square, piece, gone } = at.men[i], to = centerOf(square), held = !showing && !gone && square === carried;
      if (held && man.away) claim(man);
      if (man.piece !== piece) { man.piece = piece; man.el.innerHTML = pieceSvg(piece); }
      [man.x.to, man.y.to, man.alpha.to, man.size.to] = [to.x, to.y - (i === lifted ? 0.14 : 0), gone || man.away ? 0 : held ? 0.25 : 1, i === lifted ? 1.14 : 1];
      if (dropped?.square === square && !gone) {
        Object.assign(man.x, { at: dropped.x, speed: 0 });
        Object.assign(man.y, { at: dropped.y, speed: 0 });
        man.alpha.at = 1;
        man.rested = false;
        dropped = null;
      }
      const rest = [man.x, man.y, man.alpha, man.size].map((it) => it.step(ms)).every(Boolean);
      if (rest && man.rested) return;
      man.rested = rest;
      const far = Math.hypot(man.x.at - to.x, man.y.at - to.y);
      man.el.style.transform = `${boardTranslate(man.x.at, man.y.at)} scale(${man.size.at.toFixed(3)})`;
      man.el.style.opacity = Math.max(0, Math.min(1, man.alpha.at)).toFixed(3);
      man.el.style.zIndex = i === lifted ? 4 : far > 0.05 ? 3 : 1;
    });
  }

  const boxOf = (el) => { const a = el.getBoundingClientRect(), b = study.getBoundingClientRect(); return { x: a.left - b.left, y: a.top - b.top, w: a.width }; };
  const spotBox = ({ x, y }) => { const box = boxOf(board.board), size = box.w / 8; return { x: box.x + (x - 0.5) * size, y: box.y + (y - 0.5) * size, size }; };
  const squareBox = (name) => spotBox(centerOf(name));
  const cellBox = (branch, side) => {
    const pair = pairs.get(branch);
    if (!pair) return null;
    const box = boxOf(tree), size = TILE * pair.size.at;
    return { x: box.x + pair.x.at + (branch.reply ? side : -0.5) * size, y: box.y + pair.y.at - size / 2, size };
  };
  const REPLY = -1, ANSWER = 0; // which half of a branch

  const pose = ({ el, x, y, size, alpha }) => { el.style.transform = `translate(${x.at.toFixed(1)}px, ${y.at.toFixed(1)}px) scale(${(size.at / 100).toFixed(4)})`; el.style.opacity = alpha.at.toFixed(3); };
  // A copy of a man that goes to where `to` says, wherever that has moved to.
  function fly(piece, from, to, landed = () => {}) {
    const el = document.createElement("span");
    el.className = "rep-flyer";
    el.innerHTML = pieceSvg(piece);
    air.append(el);
    const flyer = { el, to, landed, x: spring(from.x, 170, 25), y: spring(from.y, 170, 25), size: spring(from.size, 420, 41), alpha: spring(1, 200, 28), left: false };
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
      if (flyer.landed && !flyer.waits && Math.hypot(flyer.x.to - flyer.x.at, flyer.y.to - flyer.y.at) < 5) { flyer.landed(); flyer.landed = null; flyer.done = true; }
      if (flyer.done || flyer.alpha.at < 0.02) { flyer.el.remove(); flyer.over = true; }
    }
    flyers = flyers.filter(({ over }) => !over);
  }
  // What is in the air fades there; what it carried is on its branch.
  function land() {
    for (const man of men) if (man.away) claim(man);
    for (const flyer of flyers) {
      flyer.landed?.();
      flyer.landed = null;
      flyer.to = () => null;
      flyer.alpha.to = 0;
    }
    for (const { due } of pairs.values()) due.reply = due.answer = false;
  }
  // The man goes on from where its copy is.
  function claim(man) {
    const { away } = man;
    man.away = away.landed = null;
    away.done = true;
    man.rested = false;
    if (!away.seen) { // nobody has seen it leave
      away.leaving.done = true;
      for (const axis of ["x", "y"]) Object.assign(man[axis], away.from[axis]);
      man.alpha.at = away.from.alpha;
      return;
    }
    const box = boxOf(board.board), size = box.w / 8;
    Object.assign(man.x, { at: (away.x.at + away.size.at / 2 - box.x) / size, speed: away.x.speed / size });
    Object.assign(man.y, { at: (away.y.at + away.size.at / 2 - box.y) / size, speed: away.y.speed / size });
    man.alpha.at = away.alpha.at;
  }
  const appear = (man, square, alpha) => {
    const { x, y } = centerOf(square);
    Object.assign(man.x, { at: x, speed: 0 });
    Object.assign(man.y, { at: y, speed: 0 });
    Object.assign(man.alpha, { at: alpha, speed: 0 });
    man.rested = false;
  };
  const moverOf = (position) => position.men.findIndex(({ square, gone }) => square === position.uci.slice(2, 4) && !gone);
  // The man just moved goes to its branch, and stands at home again for `next`.
  function send(branch, next) {
    const i = moverOf(branch.answer), man = men[i], home = next.men[i];
    fly(man.piece, spotBox({ x: man.x.at, y: man.y.at }), () => cellBox(branch, ANSWER), () => { const pair = pairs.get(branch); if (pair) pair.due.answer = false; });
    if (home.square !== at.men[i].square && !home.gone) appear(man, home.square, 0);
  }
  // An answer that is in the tree comes out of it.
  function recall(branch) {
    const i = moverOf(branch.answer), man = men[i], { square } = branch.answer.men[i], leaving = fly(man.piece, spotBox({ x: man.x.at, y: man.y.at }), () => null, null);
    leaving.alpha.to = 0;
    const from = { x: { at: man.x.at, speed: man.x.speed }, y: { at: man.y.at, speed: man.y.speed }, alpha: man.alpha.at };
    appear(man, square, 0);
    man.away = fly(man.piece, cellBox(branch, ANSWER), () => squareBox(square), () => claim(man));
    Object.assign(man.away, { square, from, leaving });
  }

  // ----- The tree -------------------------------------------------------------

  const down = () => getComputedStyle(study).display === "flex"; // a phone's tree hangs under the board
  const shown = () => shownTree || root;
  function pairOf(branch) {
    let pair = pairs.get(branch);
    if (pair) return pair;
    const from = pairs.get(branch.up), el = document.createElement("div");
    el.className = "rep-pair";
    tree.append(el);
    pair = { el, x: spring(from?.x.at ?? 0, 190, 26), y: spring(from?.y.at ?? 0, 190, 26), size: spring(from ? from.size.at * 0.5 : 0.4, 190, 26), alpha: spring(0, 260, 32), kept: spring(0, 90, 19), due: { reply: false, answer: false }, face: "" };
    pairs.set(branch, pair);
    return pair;
  }
  const cell = (kind, position, due) => html`<span class="rep-cell is-${kind}${position ? "" : " is-open"}${due ? " is-due" : ""}">${position ? pieceSvg(position.men.find(({ square, gone }) => square === position.uci.slice(2, 4) && !gone).piece) : ""}${position ? html`<b>${position.san}</b>` : ""}</span>`;

  // What there is room for, the fork in play largest: its replies, the fork it
  // came from, and the one before that. Everything shown is shown whole; the rest
  // of the tree is folded into the board or into the branch it grows from.
  function plan(flat, w, h) {
    const places = new Map(), focus = opening || here?.up || shown();
    if (!focus?.answer) return places;
    const forks = [focus.kids, ...pathTo(focus).reverse().map((it) => (it.up ? it.up.kids : [it]))].filter(({ length }) => length);
    const tile = flat ? Math.min(72, (w - 56) / 6) : Math.min(88, (h / 3 - 12) / 1.4, (w - 170) / 4.3), shares = forks[0] === focus.kids ? [1, flat ? 0.74 : 0.64, flat ? 0.58 : 0.5] : [flat ? 0.9 : 0.8, 0.6, 0.5];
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
    const flat = down(), w = tree.clientWidth, h = tree.clientHeight, trunk = flat ? { x: w / 2, y: 0 } : { x: 0, y: h / 2 }, places = plan(flat, w, h), alive = new Set(shown() ? everyBranch(shown()) : []), drawn = [];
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
      kept.to = branch.answer && !pair.due.answer ? 1 : 0;
      for (const it of [x, y, size, alpha, kept]) it.step(ms);
      if (!alive.has(branch) && alpha.at < 0.02) { el.remove(); pairs.delete(branch); continue; }
      const face = `${branch.reply?.san} ${branch.answer?.san} ${pair.due.reply} ${pair.due.answer}`;
      if (face !== pair.face) { pair.face = face; el.innerHTML = html`${branch.reply ? cell("reply", branch.reply, pair.due.reply) : ""}${cell("answer", branch.answer, pair.due.answer)}`; }
      el.classList.toggle("is-here", branch === here && !pair.due.reply);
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

  // The position the visitor plays on, and what they may do there.
  function face(position, { quiet = false, carried = false } = {}) {
    for (const [i, man] of men.entries()) if (man.away && (position.men[i].gone || position.men[i].square !== man.away.square)) claim(man);
    at = position;
    const mine = position.fen.split(" ")[1] === "w" && !position.over;
    board.setPosition({ fen: position.fen, lastMove: position.uci, legalMoves: mine ? localBoardInfo(position.fen).legal_moves : [], back: quiet, carried });
    host.querySelector(".rep-turns").classList.toggle("is-on", !!root);
  }
  const ask = (position) => {
    if (!replies.has(position.fen)) replies.set(position.fen, usualReplies(position.fen).then((list) => { replies.set(position.fen, list); return list; }));
    return replies.get(position.fen);
  };
  // What may come next is looked at while the visitor thinks.
  let ahead = 0, pressed = { x: 0, y: 0 };
  async function think(position) {
    const mine = ++ahead;
    for (const { uci } of repliesTo(position.fen, 6)) {
      if (mine !== ahead) return;
      const next = playOn(position, uci);
      if (!next.over) await ask(next);
    }
  }
  function waitFor(branch) {
    here = branch;
    opening = null;
    face(branch.reply);
    void think(branch.reply);
  }

  // A scene runs until it is done or the visitor cuts in; `last` is where it leads.
  function run(scene, last) {
    work.abort();
    work = new AbortController();
    const { signal } = work;
    end = last;
    void scene(signal).then(() => { if (work.signal === signal) end = null; }).catch(stopped);
  }
  function hurry() {
    if (!end) return;
    const last = end;
    end = null;
    work.abort();
    dim(null);
    last();
    release();
  }
  const release = () => { for (const flyer of flyers) if (flyer.waits) { flyer.waits = false; flyer.to = () => cellBox(flyer.branch, REPLY); } };

  // The replies come out together, then each goes to its branch; the first one
  // is played.
  async function spread(group, signal) {
    for (const branch of group) {
      const { uci, men: after } = branch.reply, [a, b] = [uci.slice(0, 2), uci.slice(2, 4)], piece = after.find(({ square, gone }) => square === b && !gone).piece;
      pairOf(branch).due.reply = true;
      const copy = fly(piece, squareBox(a), () => squareBox(b), () => { pairOf(branch).due.reply = false; });
      copy.waits = true;
      copy.branch = branch;
    }
    dim(group.flatMap(({ reply: { uci } }) => [uci.slice(0, 2), uci.slice(2, 4)]));
    playSound("move");
    await clock.wait(SPREAD, signal);
    release();
    dim(null);
  }

  const kid = (branch, uci) => { const it = createBranch(branch, playOn(branch.answer, uci)); branch.kids.push(it); return it; };
  // All the usual replies at once; each answer goes to its branch, and the
  // board turns to the next reply that has none.
  const width = (branch) => (branch.depth ? 2 : 3);
  const ready = (branch) => branch.answer && !branch.answer.over && !branch.kids.length;
  function frontier(done) {
    const free = [...done.kids, ...everyBranch(root)].filter(ready);
    return free.find(({ depth }) => depth < 4) || free[0];
  }
  async function carryOn(branch, signal) {
    const next = branch.up?.kids.find(({ answer }) => !answer);
    if (next) {
      const turn = () => { send(branch, next.reply); waitFor(next); };
      end = turn;
      await clock.wait(TURNS, signal);
      playSound("move");
      return turn();
    }
    const from = branch.up ? frontier(branch.up) : branch, known = from && replies.get(from.answer.fen), list = !from ? [] : Array.isArray(known) ? known : await ask(from.answer);
    if (signal.aborted) return;
    if (!list.length) return branch.up && send(branch, at);
    const group = list.slice(0, width(from)).map((uci) => kid(from, uci));
    for (const it of group) pairOf(it).due.reply = true;
    let sent = !branch.up;
    const leave = (position) => { if (!sent) send(branch, position); sent = true; };
    end = () => {
      leave(group[0].reply);
      for (const it of group) if (!flyers.some((flyer) => flyer.branch === it)) pairOf(it).due.reply = false;
      waitFor(group[0]);
    };
    await clock.wait(from.up ? TURNS : 110, signal);
    if (from !== branch) {
      // It plays one that has its answer already, and the answer comes by itself.
      leave(from.reply);
      opening = here = from;
      face(from.reply);
      board.legalMoves = [];
      await clock.wait(STEP, signal);
      recall(from);
      face(from.answer);
      await clock.wait(STEP, signal);
    } else leave(from.answer);
    opening = from;
    here = null;
    await spread(group, signal);
    waitFor(group[0]);
  }

  function answer(uci) {
    const branch = here || createBranch(null, null), next = playOn(at, uci);
    root ||= branch;
    branch.answer = next;
    branch.kids = [];
    ahead++;
    pairOf(branch).due.answer = !!branch.up;
    face(next, { carried: !!dropped });
    run((signal) => carryOn(branch, signal), null);
  }

  const answered = [];
  function play(uci) {
    const branch = here;
    if (root && !branch) return;
    answer(uci);
    answered.push(branch || root);
  }
  function undo() {
    const branch = answered.pop();
    if (!branch) return;
    work.abort();
    end = null;
    dim(null);
    land();
    branch.answer = null;
    branch.kids = [];
    if (branch.up) waitFor(branch); else again();
  }
  function again() {
    work.abort();
    end = null;
    land();
    dim(null);
    root = here = opening = null;
    answered.length = 0;
    face(start, { quiet: true });
    void think(start);
  }

  // ----- The visitor ----------------------------------------------------------

  const invite = async (signal) => {
    await clock.wait(FIRST, signal);
    for (let turn = 0; ; turn++) {
      const [first, ...lines] = OPENERS[turn % 2], manAt = (position, square) => position.men.findIndex((man) => man.square === square && !man.gone);
      showing = true;
      const step = async (uci) => { lifted = manAt(at, uci.slice(0, 2)); await clock.wait(260, signal); at = playOn(at, uci); await clock.wait(230, signal); lifted = null; };
      await step(first);
      const trunk = shownTree = createBranch(null, null);
      trunk.answer = at;
      const group = lines.map(([uci]) => kid(trunk, uci));
      await spread(group, signal);
      for (const [i, [, mine]] of lines.slice(0, 2).entries()) {
        const branch = here = group[i];
        at = branch.reply;
        await clock.wait(400, signal);
        await step(mine);
        pairOf(branch).due.answer = true;
        branch.answer = at;
        await clock.wait(TURNS, signal);
        send(branch, group[i + 1].reply);
        at = group[i + 1].reply;
      }
      here = group[2];
      await clock.wait(650, signal);
      rest();
      await clock.wait(AGAIN, signal);
    }
  };
  // As if nothing had been: the men go home from where they are.
  function rest() {
    showing = false;
    land();
    lifted = shownTree = here = opening = null;
    at = start;
    dim(null);
  }
  let invites = null;
  function touched(event) {
    if (event.type === "pointerdown") pressed = { x: event.clientX, y: event.clientY };
    if (invites) {
      invites.abort();
      invites = null;
      if (showing) rest();
    }
    if (event.type === "pointerdown" && board.board.contains(event.target)) hurry();
  }
  // Let go, a man goes on from under the finger.
  function released(event) {
    if (!board.dragFrom || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 8) return; // a tap leaves it where it is
    const box = board.board.getBoundingClientRect(), x = ((event.clientX - box.left) / box.width) * 8, y = ((event.clientY - box.top - (event.pointerType === "touch" ? 40 : 0)) / box.height) * 8;
    const over = { x: Math.floor(x), y: Math.floor(((event.clientY - box.top) / box.height) * 8) }, square = nameOf(over.x, over.y), legal = board.legalMoves.some((uci) => uci.startsWith(board.dragFrom + square));
    dropped = { square: legal ? square : board.dragFrom, x, y };
  }

  host.addEventListener("click", (event) => {
    const act = event.target.closest("[data-start]")?.dataset.start;
    if (act === "undo") undo();
    else if (act === "again") again();
    else if (act === "go") actions.go({ name: "", color: "white", sans: root ? movetext(root) : [] });
    else if (act) actions[act]?.();
  });

  let before = null, stop = null;
  const frame = (t) => {
    const ms = Math.min(64, t - (before ?? t));
    before = t;
    globalThis.repNow = t; // review only
    if (!tree?.isConnected) return true;
    paintTree(ms);
    paintFlyers(ms); // before the men: one that lands is a man in the same frame
    paintMen(ms);
    return true;
  };

  return {
    open() {
      const { library } = options();
      host.classList.add("rep-start");
      host.innerHTML = html`<header class="rep-head"><h2 class="start-title">Ready for anything</h2><span class="rep-turns"><button type="button" class="btn icon" data-start="undo" aria-label="Take back" title="Take back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4 3 9l5 5M3 9h12a5.5 5.5 0 0 1 0 11h-4"/></svg></button><button type="button" class="btn icon" data-start="again" aria-label="Start over" title="Start over"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 8a9 9 0 1 0 1 6M20 3v5h-5"/></svg></button></span></header><div class="rep-tree"><svg class="rep-links" aria-hidden="true"></svg></div><footer class="start-foot"><button type="button" class="btn primary onward lg" data-start="go" data-testid="start-go">Start</button><button type="button" class="btn lg" data-start="import">Import PGN</button>${library ? html`<button type="button" class="btn lg" data-start="library">Library</button>` : ""}</footer>`;
      tree = host.querySelector(".rep-tree");
      links = host.querySelector(".rep-links");
      pairs = new Map();
      board.setOrientation("white");
      stack.classList.add("is-tree");
      stack.append(dusk, layer);
      study.append(air);
      muster();
      again();
      for (const kind of ["pointerdown", "keydown"]) document.addEventListener(kind, touched, true);
      window.addEventListener("pointerup", released, true);
      stop = clock.every(frame);
      invites = new AbortController();
      void invite(invites.signal).catch(stopped);
    },
    play,
    stop() {
      stop?.();
      invites?.abort();
      work.abort();
      ahead++;
      for (const el of [dusk, layer, air]) el.remove();
      stack.classList.remove("is-tree");
      for (const kind of ["pointerdown", "keydown"]) document.removeEventListener(kind, touched, true);
      window.removeEventListener("pointerup", released, true);
    },
  };
}
