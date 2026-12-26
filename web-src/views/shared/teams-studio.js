import "./teams-studio.css";
import { Chess } from "chess.js";
import { localBoardInfo } from "../../chess-local.js";
import { parseArrowToken, parseCircleToken } from "../../board-arrows.js";
import { createCoat, createPalette, reachOf } from "../../board/ink-palette.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, marksFor, nameOf, pickReply, repliesTo } from "./position-marks.js";
import { answersTo, soon, weigh } from "./sparring.js";
import { TAU, back, inOut, lerp, out, stillMotion, svgEl } from "./stage.js";
import { createTaken } from "./taken.js";
import { TEAM, createTeam, handScale } from "./teams-hands.js";
import { alike, gap, knights, mid, north, planWork, rim, shapeOf, toLive, units } from "./teams-plan.js";

// Teams' first screen: five people at one board. The visitor moves; one of the
// five answers, and together they redraw the board for the new position. Marks
// that can serve again are carried to their new squares, spare ones are framed,
// crumpled and thrown away, and the rest is drawn, then colored. A finished mark
// is the board's own, the same as the ones the visitor draws. The answers are the
// named openings' moves, then Stockfish's. Distances are in squares.

export function mountShow({ host, board, clock, line, tell }) {
  const { tween, wait } = clock, finale = createFinale({ board, clock }), showTaken = createTaken({ board, line, clock }), walk = createWalk({ board, clock });
  const layer = svgEl("svg", { class: "studio", "aria-hidden": "true" });
  host.append(layer);
  const scene = svgEl("g", {}, layer), markLayer = svgEl("g", { class: "studio-marks", transform: "scale(.08)" }, scene), desk = svgEl("g", {}, scene), bench = svgEl("g", { transform: "scale(.08)" }, scene);
  const defs = svgEl("defs", {}, layer);
  let square = 80, seats = [], marks = [], work = new AbortController();
  let chess = new Chess(), hint = null; // the errand to a piece the visitor has forgotten
  const palettes = new Set();
  const { team, paintHand, go, press, flinch } = createTeam({ scene, defs, clock, scale: () => square });

  const paintMark = (mark) => {
    if (mark.done || mark.wet) return;
    mark.el ||= svgEl("path", {}, markLayer);
    mark.el.setAttribute("class", `ink-${mark.ink}${mark.held ? " is-held" : ""}`);
    mark.el.setAttribute("d", shapeOf(mark));
  };

  // A mark is the board's own while nobody has hold of it.
  const squareAt = ({ x, y }) => nameOf(x - 0.5, y - 0.5);
  const tokenOf = (mark) => mark.ink.toUpperCase() + (mark.from ? squareAt(mark.from) : "") + squareAt(mark.to);
  function pin() {
    const tokens = marks.filter((mark) => mark.done).map(tokenOf);
    board.setAnnotations(tokens.filter((token) => token.length === 5), tokens.filter((token) => token.length === 3));
    for (const el of board.overlay.querySelectorAll(".is-leaving")) el.remove();
  }
  function finish(mark) {
    mark.el?.remove();
    Object.assign(mark, { done: true, held: false, wet: false, bow: 0, sweep: 1, el: null });
    marks = marks.filter((other) => other === mark || !other.done || !alike(other, mark));
    pin();
  }
  function take(mark) {
    if (!marks.includes(mark)) throw new DOMException("The visitor took it back", "AbortError");
    if (!mark.done) return;
    Object.assign(mark, { done: false, elbow: knights(mark) ? 1 : 0 });
    paintMark(mark);
    pin();
  }
  // ----- The visitor's own marks ----------------------------------------------

  board.onAnnotate = (arrows, circles, { wiped }) => {
    const wanted = [...arrows, ...circles].map((token) => {
      const { from, to, square: at, brush } = parseArrowToken(token) || parseCircleToken(token);
      return { ...toLive({ kind: from ? "arrow" : "circle", ink: brush.toLowerCase(), from, to: to || at }), done: true };
    });
    // A wiped board stays wiped; an answer on its way still comes.
    if (wiped) {
      if (chess.turn() === "w") calm();
      marks = [];
      return;
    }
    marks = [
      ...marks.filter((mark) => !mark.done || wanted.some((goal) => alike(goal, mark))),
      ...wanted.filter((goal) => !marks.some((mark) => mark.done && alike(goal, mark))),
    ];
    for (const mark of marks) mark.ink = wanted.find((goal) => mark.done && alike(goal, mark))?.ink || mark.ink;
  };
  const fadeOut = (el) => {
    if (!el) return;
    if (stillMotion()) return el.remove();
    el.animate({ opacity: 0 }, { duration: 180, fill: "forwards" }).onfinish = () => el.remove();
  };
  // Everyone stops, whatever they were doing: what is not finished fades where
  // it is, and the hands turn for home.
  function calm() {
    hint?.abort();
    work.abort();
    work = new AbortController();
    for (const mark of marks) if (!mark.done) fadeOut(mark.el);
    marks = marks.filter(({ done }) => done);
    for (const hand of team) {
      hand.busy = false;
      hand.level = 0;
      paintHand(hand);
      letLoose(hand);
    }
    goHome(team, work.signal).catch(stopped);
  }
  const letLoose = (hand) => {
    if (hand.press) void press(hand, false).catch(stopped);
  };

  // ----- What a hand can do ---------------------------------------------------

  // Let go, the wire swings straight, or snaps into a knight's L.
  const settle = (mark, bow, signal) => tween(420, (_, raw) => {
    mark.bow = bow * Math.cos(raw * TAU * 1.5) * (1 - raw) ** 2;
    mark.elbow = knights(mark) ? back(Math.min(1, raw * 1.6)) : 0;
    paintMark(mark);
  }, { signal }).then(() => finish(mark));

  async function drawArrow([hand], mark, signal) {
    await go(hand, mark.from, { signal });
    if (marks.some((other) => alike(other, mark))) return;
    await press(hand, true, signal);
    const live = { ...mark, ink: "g", to: { ...mark.from }, held: true };
    marks.push(live);
    const swing = (hand.seat % 2 ? 1 : -1) * 0.16, long = gap(mark.from, mark.to);
    await tween(260 + 70 * long, (k, raw) => {
      // The far end runs a little past the square, then comes back to it.
      const reach = raw < 0.8 ? out(raw / 0.8) * (1 + 0.16 / long) : lerp(1 + 0.16 / long, 1, (raw - 0.8) / 0.2);
      live.to = { x: lerp(mark.from.x, mark.to.x, reach), y: lerp(mark.from.y, mark.to.y, reach) };
      live.bow = swing * Math.sin(Math.PI * raw);
      paintMark(live);
      Object.assign(hand, live.to);
      paintHand(hand);
    }, { signal, ease: (k) => k });
    live.held = false;
    const settled = settle(live, -swing * 0.4, signal);
    settled.catch(() => {});
    await press(hand, false, signal);
    await recolor(hand, live, mark.ink, signal, settled);
  }

  async function drawRing([hand], mark, signal) {
    await go(hand, north(mark.to), { signal });
    if (marks.some((other) => alike(other, mark))) return;
    const live = { ...mark, ink: "g", sweep: 0 };
    marks.push(live);
    await press(hand, true, signal);
    await tween(780, (k) => {
      live.sweep = k;
      Object.assign(hand, rim(live));
      hand.tilt = Math.sin(Math.PI * k) * 10;
      paintHand(hand);
      paintMark(live);
    }, { signal, ease: (k) => (1 - Math.cos(Math.PI * k)) / 2 });
    finish(live);
    await press(hand, false, signal);
    await recolor(hand, live, mark.ink, signal);
  }

  // The palette opens where the hand is; it goes to a drop, the drop swells and
  // its ink runs into the mark.
  async function recolor(hand, mark, ink, signal, settled = null) {
    if (mark.ink === ink) return;
    const tip = mark.from ? { ...mark.to } : rim({ to: mark.to, sweep: 1 }), at = units(tip);
    if (gap(hand, tip) > 0.03) await go(hand, tip, { signal });
    while ([...palettes].some((spot) => Math.abs(spot.x - tip.x) < 2.1 && Math.abs(spot.y - tip.y) < 1.3)) await wait(60, signal);
    const palette = createPalette(clock, bench, at), drop = palette.drop(ink);
    palettes.add(tip);
    try {
      await wait(150, signal);
      const reached = go(hand, { x: drop.x / 12.5, y: drop.y / 12.5 }, { signal, ms: 300 });
      reached.catch(() => {}); // told below
      await Promise.all([wait(200, signal), settled]);
      take(mark);
      const coat = createCoat(markLayer, mark.ink);
      mark.el.remove();
      Object.assign(mark, { el: coat.el, wet: true, ink });
      palette.over(ink);
      coat.pour(ink, at, reachOf(at, units(mark.from || mark.to)));
      hand.ink = ink;
      const shapes = [shapeOf(mark)];
      let last = null;
      await Promise.all([reached, tween(280, (k) => { hand.level = k; paintHand(hand); }, { signal }), new Promise((resolve, reject) => {
        clock.every((now) => {
          if (signal.aborted) { reject(signal.reason); return false; }
          if (!coat.paint(shapes, now - (last ?? now))) { last = now; return true; }
          resolve();
          return false;
        });
      })]);
      finish(mark);
    } finally {
      palettes.delete(tip);
      palette.close();
    }
  }

  // Two hands take an arrow by its ends and carry it over; the head leads and
  // the wire bends between them. One hand is enough when one end stays.
  async function carryArrow(hands, { mark, goal }, signal) {
    const ends = ["to", "from"].filter((end) => gap(mark[end], goal[end]) > 0.01);
    const holds = ends.map((end, i) => ({ end, hand: hands[i], from: { ...mark[end] }, to: goal[end] }));
    if (!holds.length) return recolor(hands[0], mark, goal.ink, signal);
    await Promise.all(holds.map(async ({ hand, from }) => { await go(hand, from, { signal }); await press(hand, true, signal); }));
    take(mark);
    mark.held = true;
    const far = Math.max(...holds.map(({ from, to }) => gap(from, to))), folded = mark.elbow || 0;
    const side = goal.to.x - mark.to.x + goal.to.y - mark.to.y > 0 ? 1 : -1;
    await tween(420 + 80 * far, (_, raw) => {
      holds.forEach(({ end, hand, from, to }, i) => {
        const k = inOut(Math.max(0, Math.min(1, raw * 1.18 - i * 0.18))), lift = Math.sin(Math.PI * k) * Math.min(0.7, gap(from, to) * 0.16);
        mark[end] = { x: lerp(from.x, to.x, k), y: lerp(from.y, to.y, k) - lift };
        Object.assign(hand, mark[end]);
        paintHand(hand);
      });
      mark.bow = side * 0.2 * Math.sin(Math.PI * raw);
      mark.elbow = folded * Math.max(0, 1 - raw * 4);
      paintMark(mark);
    }, { signal });
    Object.assign(mark, { from: { ...goal.from }, to: { ...goal.to }, held: false });
    await Promise.all([settle(mark, side * -0.09, signal), ...holds.map(({ hand }) => press(hand, false, signal))]);
    await recolor(hands[0], mark, goal.ink, signal);
  }

  async function carryRing([hand], { mark, goal }, signal) {
    const from = { ...mark.to };
    if (gap(from, goal.to) > 0.01) {
      await go(hand, north(from), { signal });
      await press(hand, true, signal);
      take(mark);
      const angle = Math.atan2(goal.to.y - from.y, goal.to.x - from.x) * 360 / TAU;
      await tween(320 + 80 * gap(from, goal.to), (k, raw) => {
        mark.to = { x: lerp(from.x, goal.to.x, k), y: lerp(from.y, goal.to.y, k) };
        paintMark(mark);
        // It stretches along the way it is pulled.
        const pull = Math.sin(Math.PI * raw) * 0.22, { x, y } = units(mark.to);
        mark.el.setAttribute("transform", `translate(${x} ${y}) rotate(${angle}) scale(${1 + pull} ${1 - pull * 0.7}) rotate(${-angle}) translate(${-x} ${-y})`);
        Object.assign(hand, north(mark.to));
        paintHand(hand);
      }, { signal });
      finish(mark);
      await press(hand, false, signal);
    }
    await recolor(hand, mark, goal.ink, signal);
  }

  // Framed like a selection, crumpled like paper, thrown over the side.
  async function clearAway([hand], spare, signal) {
    let doomed = spare.filter((mark) => marks.includes(mark));
    if (!doomed.length) return;
    const xs = doomed.flatMap(({ from, to }) => [from?.x ?? to.x - 0.2, to.x, from ? to.x : to.x + 0.2]);
    const ys = doomed.flatMap(({ from, to }) => [from?.y ?? to.y - 0.2, to.y, from ? to.y : to.y + 0.2]);
    const box = { x: Math.min(...xs) - 0.42, y: Math.min(...ys) - 0.42 };
    const end = { x: Math.max(...xs) + 0.42, y: Math.max(...ys) + 0.42 }, center = mid(box, end);
    const frame = svgEl("rect", { class: "studio-frame", rx: 0.05 }, desk);
    try {
      await go(hand, box, { signal });
      await press(hand, true, signal);
      await tween(300 + 45 * gap(box, end), (k) => {
        Object.assign(hand, { x: lerp(box.x, end.x, k), y: lerp(box.y, end.y, k) });
        paintHand(hand);
        for (const [key, value] of Object.entries({ x: box.x, y: box.y, width: hand.x - box.x, height: hand.y - box.y })) frame.setAttribute(key, value);
      }, { signal });
      await press(hand, false, signal);
      await wait(120, signal);
      await go(hand, { x: center.x + 0.1, y: center.y + 0.1 }, { signal, ms: 240 });
    } finally {
      fadeOut(frame);
    }
    doomed = doomed.filter((mark) => marks.includes(mark));
    if (!doomed.length) return;
    doomed.forEach(take);
    marks = marks.filter((mark) => !doomed.includes(mark));
    const sheet = svgEl("g", {}, desk), paper = svgEl("path", { class: "studio-paper" }, sheet), folds = svgEl("path", { class: "studio-folds" }, sheet);
    const pinned = svgEl("g", { class: "studio-marks" }, sheet);
    for (const { el } of doomed) pinned.append(el);
    const w = (end.x - box.x) / 2, h = (end.y - box.y) / 2, turns = 20;
    const rim = Array.from({ length: turns }, (_, i) => {
      const a = (i / turns) * TAU, reach = 1 / Math.max(Math.abs(Math.cos(a)) / w, Math.abs(Math.sin(a)) / h);
      return { a, reach, ball: 0.27 + 0.05 * Math.sin(i * 2.7) + 0.03 * Math.cos(i * 5.1) };
    });
    const point = ({ a, reach, ball }, i, k) => {
      const r = lerp(reach, ball, k) * (1 + 0.28 * Math.sin(Math.PI * k) * Math.sin(i * 12.9)), turn = a + k * 0.9 + 0.16 * Math.sin(Math.PI * k) * Math.cos(i * 7.3);
      return `${(Math.cos(turn) * r).toFixed(3)} ${(Math.sin(turn) * r).toFixed(3)}`;
    };
    const place = (x, y, spin = 0, size = 1) => sheet.setAttribute("transform", `translate(${x} ${y}) rotate(${spin}) scale(${size})`);
    place(center.x, center.y);
    signal.addEventListener("abort", () => fadeOut(sheet), { once: true });
    await tween(430, (k, raw) => {
      const dots = rim.map((spoke, i) => point(spoke, i, k));
      paper.setAttribute("d", `M${dots.join("L")}Z`);
      paper.style.opacity = Math.min(1, raw * 3);
      folds.setAttribute("d", [[0, 7, 12], [4, 13, 18], [9, 2, 16]].map(([a, b, c]) => `M${dots[a]}L${dots[b].split(" ").map((n) => n * 0.3).join(" ")}L${dots[c]}`).join(""));
      folds.style.opacity = k;
      pinned.setAttribute("transform", `rotate(${k * 50}) scale(${1 - k * 0.94}) translate(${-center.x} ${-center.y}) scale(.08)`);
      pinned.style.opacity = 1 - k * 0.6;
      hand.press = Math.min(1, raw * 3);
      paintHand(hand);
    }, { signal });
    pinned.remove();
    // A short pull back, then the throw.
    const way = center.x < 4 ? -1 : 1, held = { x: center.x - way * 0.45, y: center.y + 0.3 };
    const offset = { x: hand.x - center.x, y: hand.y - center.y };
    await tween(190, (k) => {
      const spot = { x: lerp(center.x, held.x, k), y: lerp(center.y, held.y, k) };
      place(spot.x, spot.y, -way * 30 * k);
      Object.assign(hand, { x: spot.x + offset.x, y: spot.y + offset.y });
      paintHand(hand);
    }, { signal });
    letLoose(hand);
    const reach = way < 0 ? held.x + 0.7 : 8.7 - held.x;
    void tween(620 + 45 * reach, (_, k) => {
      place(held.x + way * reach * k, held.y - 5.2 * k * (1 - k) * 1.1 + 1.3 * k * k, way * (560 * k - 30), 1 - 0.35 * k);
      sheet.style.opacity = Math.min(1, (1 - k) * 5);
    }).then(() => sheet.remove());
    await go(hand, { x: hand.x + way * 0.9, y: hand.y - 0.5 }, { signal, ms: 170, arc: 0 });
  }

  // ----- Who does what --------------------------------------------------------

  const seatOf = (hand) => seats[hand.seat] || hand;
  const stopped = (error) => { if (error?.name !== "AbortError") throw error; };

  const goHome = (hands, signal) => Promise.all(hands.filter((hand) => !hand.busy).map(async (hand) => {
    if (gap(hand, seatOf(hand)) > 0.05) await go(hand, seatOf(hand), { signal });
    // Carry the color home. A new job takes the hand and its ink back.
    if (!hand.level) return;
    await wait(500, signal);
    await tween(360, (k) => {
      if (hand.busy) return;
      hand.level = 1 - k;
      paintHand(hand);
    }, { signal });
  }));

  async function redraw(wanted) {
    calm();
    const { signal } = work;
    const plan = planWork(marks, wanted);
    const jobs = [
      ...(plan.spare.length ? [{ at: plan.spare[0].to, hands: 1, run: (hands) => clearAway(hands, plan.spare, signal) }] : []),
      ...plan.carry.map((job) => ({
        at: job.mark.to, tail: job.mark.from,
        hands: job.mark.from && gap(job.mark.to, job.goal.to) > 0.01 && gap(job.mark.from, job.goal.from) > 0.01 ? 2 : 1,
        run: (hands) => (job.mark.kind === "arrow" ? carryArrow : carryRing)(hands, job, signal),
      })),
      ...plan.draw.map((mark) => ({ at: mark.from || mark.to, hands: 1, run: (hands) => (mark.kind === "arrow" ? drawArrow : drawRing)(hands, mark, signal) })),
    ];
    const pick = (spot) => {
      const near = team.filter((hand) => !hand.busy).sort((a, b) => gap(a, spot) - gap(b, spot))[0];
      near.busy = true;
      near.level = 0;
      paintHand(near);
      return near;
    };
    let turn = 0;
    const next = () => {
      while (jobs.length && !signal.aborted) {
        if (team.filter((hand) => !hand.busy).length < jobs[0].hands) return;
        const job = jobs.shift(), hands = [pick(job.at), ...(job.hands > 1 ? [pick(job.tail)] : [])];
        wait(turn++ * 130, signal).then(() => job.run(hands)).catch(stopped).then(async () => {
          if (signal.aborted) return;
          for (const hand of hands) { hand.busy = false; letLoose(hand); }
          next();
          await wait(80, signal);
          await goHome(hands, signal);
        }).catch(stopped);
      }
    };
    next();
  }

  // The visitor has sat still: one of them picks at the piece to move. The
  // moment the visitor touches the board, it lets go.
  function rest(ms) {
    hint?.abort();
    const { signal } = hint = new AbortController();
    void wait(ms, signal).then(async () => {
      if (stillMotion() || chess.turn() !== "w" || chess.isGameOver()) return;
      const best = chess.history().length ? (await soon(weighed, 1))?.[0]?.from || repliesTo(chess.fen())[0].uci.slice(0, 2) : "e2";
      const spot = centerOf(best), hand = team.filter(({ busy }) => !busy).sort((a, b) => gap(a, spot) - gap(b, spot))[0];
      if (signal.aborted) return;
      if (!hand || board.selected) return rest(4000);
      const grip = { x: spot.x + 0.12, y: spot.y + 0.16 }, cell = board.squares.get(best), man = cell.querySelector(".piece");
      const letGo = () => {
        hand.busy = false;
        letLoose(hand);
        // From wherever it was lifted to, it settles back.
        if (man.style.transform) man.animate([{ transform: man.style.transform }, { transform: "none" }], { duration: 170, easing: "cubic-bezier(.2,.7,.2,1)" });
        man.style.transform = "";
        cell.classList.remove("is-nudged");
        goHome([hand], work.signal).catch(stopped);
      };
      hand.busy = true;
      signal.addEventListener("abort", letGo, { once: true });
      await go(hand, grip, { signal });
      await press(hand, true, signal);
      cell.classList.add("is-nudged");
      await tween(1150, (_, raw) => {
        const lift = raw < 0.3 ? out(raw / 0.3) : raw < 0.55 ? 1 : 1 - inOut((raw - 0.55) / 0.45);
        man.style.transform = `translateY(${-lift * 0.5 * square}px) scale(${1 + 0.06 * lift})`;
        Object.assign(hand, { y: grip.y - lift * 0.5, tilt: -5 * lift });
        paintHand(hand);
      }, { signal });
      signal.removeEventListener("abort", letGo);
      letGo();
      rest(11000);
    }).catch(stopped);
  }

  // One of the five picks the piece up and puts it down.
  async function answer(uci) {
    const { signal } = work, from = centerOf(uci.slice(0, 2)), to = centerOf(uci.slice(2, 4));
    const hand = team.reduce((a, b) => (gap(b, from) < gap(a, from) ? b : a));
    hand.busy = true;
    const grip = ({ x, y }) => ({ x: x + 0.12, y: y + 0.16 });
    await go(hand, grip(from), { signal });
    await press(hand, true, signal);
    const cell = board.squares.get(uci.slice(0, 2)), man = cell.querySelector(".piece");
    cell.classList.add("is-carried");
    try {
      await tween(300 + 45 * gap(from, to), (k) => {
        const x = lerp(from.x, to.x, k), y = lerp(from.y, to.y, k) - Math.sin(Math.PI * k) * 0.22;
        man.style.transform = `translate(${(x - from.x) * square}px, ${(y - from.y) * square}px) scale(${1 + 0.1 * Math.sin(Math.PI * k)})`;
        Object.assign(hand, grip({ x, y }));
        paintHand(hand);
      }, { signal });
    } finally {
      cell.classList.remove("is-carried");
      man.style.transform = "";
    }
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci, carried: true });
    hand.busy = false;
    letLoose(hand);
    goHome([hand], signal).catch(stopped);
  }

  function show({ lastMove = null, carried = false, back: undone = false } = {}) {
    const fen = chess.fen();
    board.setPosition({ fen, lastMove, carried, back: undone, legalMoves: chess.turn() === "w" && !chess.isGameOver() ? localBoardInfo(fen).legal_moves : [] });
    pin(); // a new position wipes the board's marks
    tell(chess);
    showTaken(chess);
    if (chess.isCheck() && !chess.isCheckmate()) void finale.check(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
  }

  // ----- The game -------------------------------------------------------------

  let weighed = null; // what Stockfish makes of the visitor's position
  const mine = () => { weighed = weigh(chess.fen()); return soon(weighed, 900); };

  async function play(uci) {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    calm();
    const { signal } = work, fen = chess.fen();
    try {
      if (chess.isGameOver()) return void await end(signal);
      await wait(160, signal);
      await answer(pickReply(await answersTo(fen)).uci);
      if (chess.isGameOver()) return void await end(signal);
      const best = await mine();
      if (signal.aborted) return;
      void redraw(marksFor(chess.fen(), best?.length ? best : null));
      rest(11000);
    } catch (error) {
      stopped(error);
    }
  }

  // The marks come off, the king falls, and after a win the five gather to cheer.
  async function end(signal) {
    marks = [];
    pin();
    if (!chess.isCheckmate()) return;
    const won = chess.turn() === "b", king = centerOf(chess.board().flat().find((man) => man?.type === "k" && man.color === chess.turn()).square);
    await finale.mate(chess, { won });
    if (signal.aborted) return;
    if (!won) return flinch(king);
    for (const hand of team) hand.busy = true;
    await Promise.all(team.map(async (hand, i) => {
      const a = (i / team.length) * TAU - Math.PI / 2 + 0.3, spot = { x: king.x + Math.cos(a) * 1.7, y: king.y + Math.sin(a) * 1.45 };
      await wait(i * 60, signal);
      await go(hand, spot, { signal });
      await tween(900, (_, raw) => {
        hand.y = spot.y - Math.abs(Math.sin(raw * Math.PI * 3)) * 0.42 * (1 - raw * 0.55);
        hand.tilt = Math.sin(raw * Math.PI * 6) * 10 * (1 - raw);
        paintHand(hand);
      }, { signal, ease: (k) => k });
      await wait(500, signal);
      hand.busy = false;
      await go(hand, seatOf(hand), { signal });
    }));
  }

  // Back to the visitor's last choice, or to the start.
  function rewind(plies) {
    calm();
    void walk(chess, plies, () => {
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      show({ back: true, lastMove: last ? last.from + last.to : null });
    });
    rest(11000);
    const { signal } = work;
    void mine().then((best) => { if (!signal.aborted) return redraw(chess.history().length ? marksFor(chess.fen(), best?.length ? best : null) : []); });
  }

  // ----- The room -------------------------------------------------------------

  const place = () => {
    const box = host.getBoundingClientRect(), stack = board.board.getBoundingClientRect();
    if (!stack.width) return;
    square = stack.width / 8;
    scene.setAttribute("transform", `translate(${stack.left - box.left} ${stack.top - box.top}) scale(${square})`);
    const row = ask.getBoundingClientRect();
    const size = handScale(square), inset = parseFloat(getComputedStyle(ask).paddingLeft);
    const spread = row.width - 2 * inset - 50 * size;
    // Keep each destination live if the phone rotates on the way home.
    TEAM.forEach((_, i) => {
      const seat = seats[i] ??= {};
      seat.x = (row.left + inset + spread * i / (TEAM.length - 1) - stack.left) / square;
      seat.y = (row.bottom - stack.top - (i % 2 ? 44 : 58) * size) / square;
    });
    for (const hand of team) if (!hand.busy) paintHand(Object.assign(hand, arrived ? seatOf(hand) : {}));
    marks.forEach(paintMark);
  };
  let arrived = false;
  const ask = host.querySelector(".first-ask"), layout = new ResizeObserver(place);
  for (const el of [board.board, ask, host]) layout.observe(el);
  show();
  place();
  void Promise.all(team.map(async (hand, i) => {
    Object.assign(hand, { x: seatOf(hand).x + 3 + i * 0.4, y: seatOf(hand).y + 1.5 });
    await wait(200 + i * 120);
    await go(hand, seatOf(hand), { ms: 760 });
  })).catch(stopped).then(() => { arrived = true; place(); });

  // Everyone leans in when the visitor takes a piece.
  board.board.addEventListener("pointerdown", (event) => {
    rest(11000);
    const box = board.board.getBoundingClientRect(), spot = { x: (event.clientX - box.left) / square, y: (event.clientY - box.top) / square };
    for (const hand of team) if (!hand.busy && gap(hand, seatOf(hand)) < 0.6) void go(hand, { x: lerp(seatOf(hand).x, spot.x, 0.07), y: lerp(seatOf(hand).y, spot.y, 0.07) }, { ms: 260 }).catch(stopped);
  });
  rest(4200);

  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
