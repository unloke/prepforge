import "../../opening-start.css";
import "./repertoire-show.css";
import { html } from "../../html.js";
import { localBoardInfo } from "../../chess-local.js";
import { pieceSvg } from "../../board/ui.js";
import { playSound } from "../../core/sound.js";
import { boardTranslate } from "./men.js";
import { centerOf, nameOf, repliesTo } from "./position-marks.js";
import { createBranch, everyBranch, movetext, pathTo, playOn, startPosition, usualReplies } from "./repertoire-tree.js";
import { createClock, createSpring, ribbon, stillMotion, svgEl } from "./stage.js";

// Repertoire's first screen. The other side's usual moves branch off, each waits
// for the visitor's answer, and the answer stays on its branch.
//
// One thing says what is on the screen: `at`, the position the men are in, and
// the tree. Men, branches and what flies between them are springs that head for
// it, so whatever interrupts them they go on from where they are. A running
// scene only changes `at`; `hurry` puts it at the scene's end.

const FIRST = 1100, AGAIN = 5200; // before the board shows a visitor who has not touched it what to do
const LANDS = 430; // an answer's way to its branch, before the board turns to the next
const SPREAD = 620; // how long the replies are all on the board at once
const STEP = 330; // a move that is already in the tree
const LEVEL = 56, ROW = 92; // between branches, along and across
const OPENERS = [["e2e4", ["e7e5", "g1f3"], ["c7c5", "g1f3"], ["e7e6", "d2d4"]], ["d2d4", ["d7d5", "c2c4"], ["g8f6", "c2c4"], ["f7f5", "g2g3"]]];
const PULL = 230, DRAG = 27;
const spring = (at, pull = PULL, drag = DRAG) => createSpring(at, pull, drag);

export function mountRepertoireShow(host, { board, actions, options = () => ({}), mode = "all" }) {
  const stack = board.board.parentElement, study = board.board.closest(".study"), clock = createClock(board.board);
  let start = startPosition(), at = start, root = null, here = null; // `here`: the branch whose answer the board waits for
  let work = new AbortController(), end = null; // `end`: what the running scene comes to
  let round = 0, showing = false, dropped = null, shownTree = null;
  const replies = new Map(); // by position, or the promise of them
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };

  // ----- On the screen --------------------------------------------------------

  const layer = document.createElement("div"), air = document.createElement("div"), dusk = svgEl("svg", { class: "rep-dusk", viewBox: "0 0 8 8", "aria-hidden": "true" });
  layer.className = "rep-men";
  air.className = "rep-air";
  const shades = new Map(Array.from({ length: 64 }, (_, i) => [nameOf(i % 8, i >> 3), svgEl("rect", { x: i % 8, y: i >> 3, width: 1.01, height: 1.01 }, dusk)]));
  const dim = (lit) => { for (const [name, shade] of shades) shade.classList.toggle("is-on", !!lit && !lit.includes(name)); };
  let men = [], flyers = [], pairs = new Map(), tree = null, links = null;
  const camera = { x: spring(0, 120, 21), y: spring(0, 120, 21), zoom: spring(1, 120, 21) };

  function muster() {
    layer.innerHTML = html`${start.men.map(({ piece }) => html`<span class="rep-man">${pieceSvg(piece)}</span>`)}`;
    men = start.men.map(({ square, piece }, i) => ({ el: layer.children[i], piece, x: spring(centerOf(square).x), y: spring(centerOf(square).y), alpha: spring(1, 300, 34), size: spring(1, 420, 30) }));
  }

  let lifted = null; // a man that shows it can be moved
  function paintMen(ms) {
    const carried = board.dragFrom;
    men.forEach((man, i) => {
      const { square, piece, gone } = at.men[i], to = centerOf(square), held = !showing && !gone && square === carried;
      if (man.piece !== piece) { man.piece = piece; man.el.innerHTML = pieceSvg(piece); }
      [man.x.to, man.y.to, man.alpha.to, man.size.to] = [to.x, to.y - (i === lifted ? 0.14 : 0), gone ? 0 : held ? 0.25 : 1, i === lifted ? 1.14 : 1];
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
  const squareBox = (name) => { const box = boxOf(board.board), size = box.w / 8, { x, y } = centerOf(name); return { x: box.x + (x - 0.5) * size, y: box.y + (y - 0.5) * size, size }; };
  const cellBox = (branch, which) => { const cell = pairs.get(branch)?.el.querySelector(which); if (!cell) return null; const { x, y, w } = boxOf(cell); return { x, y, size: w }; };

  const pose = ({ el, x, y, size, alpha }) => { el.style.transform = `translate(${x.at.toFixed(1)}px, ${y.at.toFixed(1)}px) scale(${(size.at / 100).toFixed(4)})`; el.style.opacity = alpha.at.toFixed(3); };
  // A copy of a man that goes to where `to` says, wherever that has moved to.
  function fly(piece, from, to, landed = () => {}) {
    const el = document.createElement("span");
    el.className = "rep-flyer";
    el.innerHTML = pieceSvg(piece);
    air.append(el);
    const flyer = { el, to, landed, x: spring(from.x, 150, 23), y: spring(from.y, 150, 23), size: spring(from.size, 150, 23), alpha: spring(1, 200, 28), left: false };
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
      if (flyer.landed && !flyer.waits && Math.hypot(flyer.x.to - flyer.x.at, flyer.y.to - flyer.y.at) < 5) { flyer.landed(); flyer.landed = null; flyer.done = true; }
      if (flyer.done || flyer.alpha.at < 0.02) { flyer.el.remove(); flyer.over = true; }
    }
    flyers = flyers.filter(({ over }) => !over);
  }
  // What is in the air fades there; what it carried is on its branch.
  function land() {
    for (const flyer of flyers) {
      flyer.landed?.();
      flyer.landed = null;
      flyer.to = () => null;
      flyer.alpha.to = 0;
    }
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
    pair = { el, x: spring(from?.x.at ?? 0, 170, 25), y: spring(from?.y.at ?? 0, 170, 25), alpha: spring(0, 200, 28), kept: spring(0, 90, 19), due: { reply: false, answer: false }, face: "" };
    pairs.set(branch, pair);
    return pair;
  }
  const cell = (kind, position, due) => html`<span class="rep-cell is-${kind}${position ? "" : " is-open"}${due ? " is-due" : ""}">${position ? pieceSvg(position.men.find(({ square, gone }) => square === position.uci.slice(2, 4) && !gone).piece) : ""}${position ? html`<b>${position.san}</b>` : ""}</span>`;

  // Where every branch goes: along the tree by depth, across it by its leaves.
  function plan(flat) {
    const places = new Map(), tile = flat ? 46 : 52, wide = flat ? tile * 2 + 26 : ROW, deep = flat ? tile + LEVEL - 8 : tile * 2 + LEVEL;
    let leaf = 0;
    const place = (branch) => {
      const spots = branch.kids.map(place), across = spots.length ? (spots[0] + spots.at(-1)) / 2 : leaf++ * wide, along = branch.depth ? (flat ? tile : tile + LEVEL) + (flat ? LEVEL - 14 : 0) + (branch.depth - 1) * deep : 0;
      places.set(branch, { across, along, long: flat ? tile : branch.depth ? tile * 2 : tile, broad: flat ? (branch.depth ? tile * 2 : tile) : tile });
      return across;
    };
    if (shown()?.answer) place(shown());
    return { places, tile, wide, deep };
  }

  function paintTree(ms) {
    const flat = down(), { places, wide, deep } = plan(flat), box = { w: tree.clientWidth, h: tree.clientHeight }, drawn = [];
    // The camera: the fork in play in the middle, and as much of the rest as there is room for.
    const focus = here?.up || shown(), group = (focus?.kids.length ? focus.kids : [focus]).map((it) => places.get(it)).filter(Boolean);
    if (group.length) {
      const all = [...places.values()], span = Math.max(...all.map((p) => p.across)) - Math.min(...all.map((p) => p.across)) + wide, need = Math.max(...group.map((p) => p.across)) - Math.min(...group.map((p) => p.across)) + wide;
      const room = flat ? box.w : box.h - 24, middle = (Math.min(...group.map((p) => p.across)) + Math.max(...group.map((p) => p.across))) / 2, length = flat ? box.h : box.w, floor = flat ? 0.85 : 1, far = group[0].along + deep;
      const zoom = Math.min(1.35, Math.max(room / span, floor), room / need, Math.max(floor, length / (far + LEVEL * 0.5)));
      camera.zoom.to = zoom;
      camera.x.to = Math.min(LEVEL * (flat ? 0.5 : 0.9), length - far * zoom + 14);
      camera.y.to = room / 2 + (flat ? 0 : 12) - (span * zoom <= room ? (Math.min(...all.map((p) => p.across)) + Math.max(...all.map((p) => p.across))) / 2 : middle) * zoom;
      if (!camera.set) for (const it of Object.values(camera)) if (it.to !== undefined) it.at = it.to;
      camera.set = true;
    }
    for (const it of [camera.x, camera.y, camera.zoom]) it.step(ms);
    const zoom = camera.zoom.at, screen = (along, across) => (flat ? [camera.y.at + across * zoom, camera.x.at + along * zoom] : [camera.x.at + along * zoom, camera.y.at + across * zoom]);
    for (const [branch, place] of places) pairOf(branch).place = place;
    for (const [branch, pair] of pairs) {
      const place = places.get(branch), { x, y, alpha, kept, el } = pair;
      alpha.to = place ? 1 : 0;
      if (place) [x.to, y.to] = [place.along, place.across];
      kept.to = branch.answer && !pair.due.answer ? 1 : 0;
      for (const it of [x, y, alpha, kept]) it.step(ms);
      if (!place && alpha.at < 0.02) { el.remove(); pairs.delete(branch); continue; }
      const face = `${branch.reply?.san} ${branch.answer?.san} ${pair.due.reply} ${pair.due.answer}`;
      if (face !== pair.face) { pair.face = face; el.innerHTML = html`${branch.reply ? cell("reply", branch.reply, pair.due.reply) : ""}${cell("answer", branch.answer, pair.due.answer)}`; }
      el.classList.toggle("is-here", branch === here && !pair.due.reply);
      const [left, top] = screen(x.at, y.at), { broad } = pair.place;
      el.style.transform = flat ? `translate(${(left - broad * zoom / 2).toFixed(1)}px, ${top.toFixed(1)}px) scale(${zoom.toFixed(3)})` : `translate(${left.toFixed(1)}px, ${(top - broad * zoom / 2).toFixed(1)}px) scale(${zoom.toFixed(3)})`;
      el.style.opacity = alpha.at.toFixed(3);
      const up = pairs.get(branch.up), [ax, ay] = up ? screen(up.x.at + up.place.long, up.y.at) : flat ? [box.w / 2, 0] : [0, box.h / 2];
      drawn.push({ from: [ax, ay], to: [left, top], alpha: alpha.at, kept: Math.max(0, Math.min(1, kept.at)), on: branch.answer ? 1 : 0 });
    }
    while (links.children.length > drawn.length * 2) links.lastChild.remove();
    while (links.children.length < drawn.length * 2) svgEl("path", { class: links.children.length % 2 ? "is-kept" : "" }, links);
    drawn.forEach(({ from: [ax, ay], to: [bx, by], alpha, kept }, i) => {
      const points = Array.from({ length: 15 }, (_, n) => { const t = n / 14, s = t * t * (3 - 2 * t); return flat ? [ax + (bx - ax) * s, ay + (by - ay) * t] : [ax + (bx - ax) * t, ay + (by - ay) * s]; });
      links.children[i * 2].setAttribute("d", ribbon(points, () => 2.4 * alpha));
      const upto = Math.round(kept * 14);
      links.children[i * 2 + 1].setAttribute("d", upto > 1 ? ribbon(points.slice(0, upto + 1), () => 4 * alpha) : "");
    });
  }

  // ----- The game -------------------------------------------------------------

  // The position the visitor plays on, and what they may do there.
  function face(position, { quiet = false, carried = false } = {}) {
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
    land();
  }

  // The replies come out together, then each goes to its branch; the first one
  // is played.
  async function spread(group, signal) {
    const copies = group.map((branch) => {
      const { uci, men: after } = branch.reply, [a, b] = [uci.slice(0, 2), uci.slice(2, 4)], piece = after.find(({ square, gone }) => square === b && !gone).piece;
      pairOf(branch).due.reply = true;
      const copy = fly(piece, squareBox(a), () => squareBox(b), () => { pairOf(branch).due.reply = false; });
      copy.waits = true;
      return copy;
    });
    dim(group.flatMap(({ reply: { uci } }) => [uci.slice(0, 2), uci.slice(2, 4)]));
    playSound("move");
    await clock.wait(SPREAD, signal);
    copies.forEach((copy, i) => { copy.waits = false; copy.to = () => cellBox(group[i], ".is-reply"); });
    dim(null);
  }

  const kid = (branch, uci) => { const it = createBranch(branch, playOn(branch.answer, uci)); branch.kids.push(it); return it; };
  const lands = (branch) => () => { const pair = pairs.get(branch); if (pair) pair.due.answer = false; };

  // A. All the usual replies at once; each answer goes to its branch, and the
  // board turns to the next reply that has none.
  const width = (branch) => (branch.depth ? 2 : 3);
  const open = (branch, list) => { for (const uci of list.slice(0, width(branch))) kid(branch, uci); };
  const ready = (branch) => branch.answer && !branch.answer.over && !branch.kids.length;
  function frontier(done) {
    const free = [...done.kids, ...everyBranch(root)].filter(ready);
    return free.find(({ depth }) => depth < 4) || free[0];
  }
  async function answerAll(branch, signal) {
    const next = branch.up?.kids.find(({ answer }) => !answer);
    if (next) {
      end = () => waitFor(next);
      await clock.wait(LANDS, signal);
      playSound("move");
      return waitFor(next);
    }
    const from = branch.up ? frontier(branch.up) : branch;
    if (!from) return;
    const known = replies.get(from.answer.fen), list = Array.isArray(known) ? known : await ask(from.answer);
    if (signal.aborted || !list.length) return;
    open(from, list);
    const group = from.kids;
    for (const it of group) pairOf(it).due.reply = true;
    end = () => { for (const it of group) pairOf(it).due.reply = false; waitFor(group[0]); };
    if (from !== branch) {
      // It plays one that has its answer already, and the answer comes by itself.
      await clock.wait(LANDS, signal);
      here = from;
      face(from.reply);
      board.legalMoves = [];
      await clock.wait(STEP + 170, signal);
      face(from.answer);
      if (!stillMotion()) pairs.get(from)?.el.querySelector(".is-answer .piece")?.animate({ scale: [1, 1.35, 1] }, { duration: 420, easing: "ease-out" });
      await clock.wait(STEP, signal);
    } else await clock.wait(180, signal);
    here = null;
    await spread(group, signal);
    waitFor(group[0]);
  }

  // B. One game after another. What is in the tree plays itself, up to the first
  // move that is not.
  const unused = (branch, list) => list.find((uci) => !branch.kids.some(({ reply }) => reply.uci === uci));
  async function playAgain(branch, signal) {
    round--;
    let from = branch, list = await ask(branch.answer);
    if (signal.aborted) return;
    if (round <= 0 || !list.length) {
      round = 2;
      const open = [];
      for (const it of everyBranch(root)) if (it !== branch && it.answer && !it.answer.over && it.kids.length < 3) { const more = await ask(it.answer); if (unused(it, more)) open.push(it); }
      if (signal.aborted) return;
      from = open.sort((a, b) => a.kids.length - b.kids.length || a.depth - b.depth)[0] || branch;
      list = await ask(from.answer);
    }
    const uci = unused(from, list);
    if (!uci) return;
    const next = kid(from, uci), pair = pairOf(next);
    pair.due.reply = true;
    end = () => { pair.due.reply = false; waitFor(next); };
    if (from !== branch) {
      await clock.wait(LANDS, signal);
      here = null;
      face(start);
      board.legalMoves = [];
      await clock.wait(420, signal);
      for (const it of pathTo(from)) for (const position of [it.reply, it.answer].filter(Boolean)) {
        here = it;
        face(position);
        if (position === it.reply) board.legalMoves = [];
        await clock.wait(STEP * 0.8, signal);
      }
    } else await clock.wait(LANDS * 0.7, signal);
    pair.due.reply = false;
    waitFor(next);
  }

  function answer(uci) {
    const from = at, branch = here || createBranch(null, null);
    const next = playOn(from, uci), box = squareBox(uci.slice(2, 4));
    if (!root) { root = branch; round = 2; }
    branch.answer = next;
    branch.kids = [];
    ahead++;
    const pair = pairOf(branch);
    pair.due.answer = true;
    face(next, { carried: !!dropped });
    if (branch.up) fly(next.men.find(({ square, gone }) => square === uci.slice(2, 4) && !gone).piece, box, () => cellBox(branch, ".is-answer"), lands(branch));
    else pair.due.answer = false;
    run((signal) => (mode === "again" ? playAgain : answerAll)(branch, signal), null);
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
    // B's branches come one by one: those after this one go with it.
    if (branch.up) { if (mode === "again") branch.up.kids.length = branch.up.kids.indexOf(branch) + 1; waitFor(branch); } else again();
  }
  function again() {
    work.abort();
    end = null;
    land();
    dim(null);
    root = here = null;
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
      const group = mode === "again" ? [] : lines.map(([uci]) => kid(trunk, uci));
      if (group.length) await spread(group, signal);
      for (const [i, [uci, mine]] of lines.slice(0, 2).entries()) {
        const branch = group[i] || kid(trunk, uci);
        if (mode === "again" && i) { at = start; await clock.wait(420, signal); at = trunk.answer; await clock.wait(STEP, signal); }
        here = branch;
        at = branch.reply;
        await clock.wait(480, signal);
        await step(mine);
        pairOf(branch).due.answer = true;
        branch.answer = at;
        fly(at.men[manAt(at, mine.slice(2, 4))].piece, squareBox(mine.slice(2, 4)), () => cellBox(branch, ".is-answer"), lands(branch));
        await clock.wait(LANDS + 150, signal);
      }
      await clock.wait(500, signal);
      rest();
      await clock.wait(AGAIN, signal);
    }
  };
  // As if nothing had been: the men go home from where they are.
  function rest() {
    showing = false;
    lifted = shownTree = here = null;
    at = start;
    dim(null);
    land();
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
    if (!tree?.isConnected) return true;
    paintMen(ms);
    paintTree(ms);
    paintFlyers(ms);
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
      camera.set = false;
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
