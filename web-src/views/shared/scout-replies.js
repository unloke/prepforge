import "./scout-replies.css";
import { Chess } from "chess.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, nameOf } from "./position-marks.js";
import { createForesight } from "./scout-mind.js";
import { lerp, stillMotion } from "./stage.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man over a square, or has tapped it there, the black man that would answer goes
// to its own square and waits. A sure answer is quick. A hard one takes time: the
// man in trouble tries a square of its own and comes back first. Nothing but men
// moves, one at a time, by the rules.

const STEADY = 90; // ms a man is held over a square before it is thought about
const LOOK = 130, WORRY = 260; // how long a tried square is looked at, and how much longer at worst
const BEAT = 110; // between one man and the next, and before an answer is final
const READ = 480; // how long an answer to a tap is there to see before the move is made

const ignore = (error) => { if (error?.name !== "AbortError") throw error; };

export function mountShow({ board, clock, stack, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  let chess = new Chess(), over = false, worth = null;
  let thought = null; // the visitor's move being weighed: { uci, fen, work, done, plan, made, cleared }
  let tapped = null; // the visitor's man that a tap has put over a square

  // ----- Men off their squares ----------------------------------------------------

  // Each is { from, x, y, up, el, undo }: the square it belongs on, where it is now,
  // and what brings back the man it has taken.
  const men = [];
  const cell = (square) => board.squares.get(square);

  function put(man, { x, y, up }) {
    Object.assign(man, { x, y, up });
    const square = board.board.clientWidth / 8;
    man.el.style.transform = `translate(${(x - 0.5) * square}px, ${(y - 0.5) * square}px) scale(${1 + 0.14 * up})`;
  }
  function lift(from) {
    const man = { from, el: document.createElement("div"), undo: [] };
    man.el.className = "scout-hand";
    man.el.innerHTML = pieceSvg(cell(from).dataset.piece);
    stack.append(man.el);
    cell(from).classList.add("dragging");
    men.push(man);
    put(man, { ...centerOf(from), up: 0 });
    return man;
  }
  function settle(man) {
    for (const undo of man.undo.splice(0)) undo();
    cell(man.from).classList.remove("dragging");
    man.el.remove();
    men.splice(men.indexOf(man), 1);
  }
  const settleAll = () => { for (const man of [...men]) settle(man); };
  async function carry(man, to, up, signal, hurry = 1) {
    const { x, y, up: was } = man, far = Math.hypot(to.x - x, to.y - y);
    await tween(hurry * (far ? Math.min(420, 190 + 50 * far) : 130), (k) => put(man, { x: lerp(x, to.x, k), y: lerp(y, to.y, k), up: lerp(was, up, k) }), { signal });
  }
  // Everyone goes back at once, but for the visitor's own man.
  async function goHome(signal) {
    const back = men.filter((man) => man !== tapped);
    for (const man of back) for (const undo of man.undo.splice(0)) undo();
    await Promise.all(back.map((man) => carry(man, centerOf(man.from), 0, signal, 0.6)));
    for (const man of back) settle(man);
  }
  // Takes whoever stands on a square. A man in the visitor's hand there is raised
  // clear, and what it would take itself is gone.
  function capture(man, at, mine) {
    const hide = (el, name) => { el?.classList.add(name); man.undo.push(() => el?.classList.remove(name)); };
    if (at === mine.uci.slice(2, 4) && !mine.made) {
      hide(tapped?.el || board.ghost, "is-clear");
      mine.cleared = true;
    }
    if (cell(at).dataset.piece) hide(cell(at), "is-covered");
  }
  // Shows the answer on the board, before it is played.
  async function answer(mine, signal) {
    const { uci, doubt } = mine.plan, move = new Chess(mine.fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }), rank = move.from[1], pace = doubt ? 1.15 : 0.75;
    const man = lift(move.from), rook = move.isKingsideCastle() ? [`h${rank}`, `f${rank}`] : move.isQueensideCastle() ? [`a${rank}`, `d${rank}`] : null;
    await carry(man, centerOf(move.to), 0, signal, pace);
    if (move.captured) capture(man, move.isEnPassant() ? move.to[0] + rank : move.to, mine);
    if (rook) await carry(lift(rook[0]), centerOf(rook[1]), 0, signal, pace);
  }

  // ----- What it will do --------------------------------------------------------

  async function think(mine) {
    const { uci, work: { signal } } = mine;
    await Promise.all([goHome(signal), tapped ? carry(tapped, centerOf(uci.slice(2, 4)), 1, signal, 0.7) : mine.made ? null : wait(STEADY, signal)]);
    const plan = await foresight.ask(uci);
    signal.throwIfAborted();
    mine.plan = plan;
    if (!plan) return;
    if (plan.doubt && !stillMotion()) {
      const { at, tries, weight } = plan.doubt, man = lift(at), home = centerOf(at), look = LOOK + WORRY * weight;
      // One with nowhere to go is only picked up.
      if (!tries.length) { await carry(man, home, 1, signal); await wait(look, signal); }
      for (const square of tries) { await carry(man, centerOf(square), 1, signal); await wait(look, signal); await carry(man, home, 1, signal); }
      await carry(man, home, 0, signal);
      settle(man);
      await wait(BEAT, signal);
    }
    await answer(mine, signal);
    if (tapped) void wait(READ, signal).then(() => { if (!mine.made) void play(uci, { carried: true }); }, ignore);
  }
  function foresee(uci) {
    if ((thought?.uci || null) === uci) return;
    thought?.work.abort();
    const work = new AbortController();
    if (!uci) {
      thought = { uci, work };
      return void goHome(work.signal).catch(ignore);
    }
    const mine = thought = { uci, work, plan: null, made: false, cleared: false };
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    mine.fen = chess.fen();
    chess.undo();
    mine.done = think(mine).then(() => true, (error) => { ignore(error); return false; });
  }

  // ----- The game ---------------------------------------------------------------

  function show(options = {}) {
    const fen = chess.fen(), mine = chess.turn() === "w";
    over = chess.isGameOver();
    board.setPosition({ fen, legalMoves: mine && !over ? localBoardInfo(fen).legal_moves : [], ...options });
    tell(chess);
    if (mine) foresight.face(fen, worth);
    if (chess.isCheckmate()) void finale.mate(chess, { won: !mine }).catch(() => {});
  }
  async function play(uci, options = {}) {
    foresee(uci);
    const mine = thought, { signal } = mine.work;
    mine.made = true;
    if (tapped) { const man = tapped; tapped = null; settle(man); }
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci, ...options });
    try {
      if (!(await mine.done) || !mine.plan) return;
      const { uci: reply, score } = mine.plan;
      // An answer that takes the man just moved lets it come down first.
      if (mine.cleared) { await goHome(signal); await wait(BEAT, signal); await answer(mine, signal); }
      await wait(BEAT, signal);
      globalThis.scoutLog?.push({ fen: chess.fen(), white: uci, ...mine.plan }); // review only
      worth = score;
      chess.move({ from: reply.slice(0, 2), to: reply.slice(2, 4), promotion: reply[4] });
      settleAll();
      thought = null;
      show({ lastMove: reply, carried: true });
    } catch (error) { ignore(error); }
  }
  function rewind(plies) {
    thought?.work.abort();
    thought = tapped = worth = null;
    void walk(chess, plies, () => {
      settleAll();
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      show({ back: true, lastMove: last ? last.from + last.to : null });
    });
  }

  // ----- The visitor ------------------------------------------------------------

  // A tap puts the chosen man over a square, where it waits as a held one would. It
  // comes down by itself, or at once with a second tap there.
  board.board.addEventListener("pointerdown", (event) => {
    const box = board.board.getBoundingClientRect(), under = nameOf(Math.floor(((event.clientX - box.left) / box.width) * 8), Math.floor(((event.clientY - box.top) / box.height) * 8));
    const uci = chess.turn() === "w" && board.selected && !event.button && board.legalMoves.find((it) => it.startsWith(board.selected + under));
    if (uci?.length === 4) {
      event.stopPropagation();
      if (thought?.uci === uci && tapped) return void play(uci, { carried: true });
      tapped ||= lift(uci.slice(0, 2));
      foresee(uci);
    } else if (tapped) {
      const man = tapped;
      tapped = null;
      settle(man);
      foresee(null);
    }
  }, true);

  let holding = null;
  every(() => {
    if (chess.turn() !== "w" || over || tapped || stack.classList.contains("is-walking")) return true;
    const from = board.dragFrom || board.selected, to = board.board.querySelector(".drag-over")?.dataset.square;
    if (from !== holding && from) foresight.first(board.legalMoves.filter((uci) => uci.startsWith(from)));
    holding = from;
    foresee((board.dragFrom && to && board.legalMoves.find((uci) => uci.startsWith(from + to))) || null);
    return true;
  });

  globalThis.scoutReview = (sans) => { chess = new Chess(); for (const san of sans.split(" ")) chess.move(san); show(); }; // review only
  globalThis.scoutWeigh = (fen) => import("./sparring.js").then((it) => it.weigh(fen, 10)); // review only
  show();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
