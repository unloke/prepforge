import "./scout-replies.css";
import { Chess } from "chess.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf } from "./position-marks.js";
import { createForesight } from "./scout-mind.js";
import { inOut, lerp, stillMotion } from "./stage.js";

// Scout's first screen: know the answer before you move. While the visitor holds
// a man over a square, the black man that would answer goes to its own square and
// waits there. A move that presses one of Black's men makes it think: that man
// tries a square, comes back, and only then the answer is made. Nothing moves but
// one man at a time, by the rules of chess.

const STEADY = 90; // ms a man is held over a square before it is thought about
const PAUSE = 150; // how long a tried square is looked at
const BEAT = 170; // between one man and the next, and before an answer is final

export function mountShow({ board, clock, stack, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  const hand = document.createElement("div");
  hand.className = "scout-hand";
  stack.append(hand);
  let chess = new Chess(), over = false, worth = null;
  let held = null; // the black man off its square: { from, x, y, up }
  let thought = null; // the visitor's move being answered: { uci, work, done, plan, made }

  // ----- The black man in hand --------------------------------------------------

  function put({ x, y, up }) {
    Object.assign(held, { x, y, up });
    const square = board.board.clientWidth / 8;
    hand.style.transform = `translate(${(x - 0.5) * square}px, ${(y - 0.5) * square}px) scale(${1 + 0.14 * up})`;
  }
  function take(from) {
    if (held) return;
    held = { from };
    hand.innerHTML = pieceSvg(chess.get(from).type);
    board.squares.get(from).classList.add("dragging");
    put({ ...centerOf(from), up: 0 });
  }
  function letGo() {
    if (held) board.squares.get(held.from).classList.remove("dragging");
    held = null;
    hand.replaceChildren();
    cover(null);
  }
  function cover(at) {
    for (const [name, square] of board.squares) square.classList.toggle("is-covered", name === at);
  }
  async function carry(to, up, signal, hurry = 1) {
    const { x, y, up: was } = held, far = Math.hypot(to.x - x, to.y - y);
    await tween(hurry * (far ? Math.min(420, 190 + 50 * far) : 130), (k) => put({ x: lerp(x, to.x, k), y: lerp(y, to.y, k), up: lerp(was, up, k) }), { signal, ease: inOut });
  }
  async function goHome(signal, hurry) {
    if (!held) return;
    cover(null);
    await carry(centerOf(held.from), 0, signal, hurry);
    letGo();
  }

  // ----- What it will do --------------------------------------------------------

  // Where the answer waits: on its square, or just short of a man still in the
  // visitor's hand there.
  function waitsAt(uci, mine) {
    const a = centerOf(uci.slice(0, 2)), b = centerOf(uci.slice(2, 4)), k = uci.slice(2, 4) === mine.uci.slice(2, 4) && !mine.made ? 1 - 0.6 / Math.hypot(b.x - a.x, b.y - a.y) : 1;
    return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
  }
  async function think(mine) {
    const { uci, work: { signal } } = mine;
    if (!mine.made) await wait(STEADY, signal);
    const plan = await foresight.ask(uci);
    signal.throwIfAborted();
    mine.plan = plan;
    if (!plan) return goHome(signal);
    const doubt = stillMotion() ? null : plan.doubt, first = doubt?.at || plan.uci.slice(0, 2);
    if (held && held.from !== first) await goHome(signal, 0.6);
    if (doubt) {
      take(doubt.at);
      // One with nowhere to go is only picked up.
      if (!doubt.tries.length) { await carry(held, 1, signal); await wait(PAUSE, signal); }
      for (const at of doubt.tries) { await carry(centerOf(at), 1, signal); await wait(PAUSE, signal); await carry(centerOf(doubt.at), 1, signal); }
      await goHome(signal);
      await wait(BEAT, signal);
    }
    take(plan.uci.slice(0, 2));
    const to = plan.uci.slice(2, 4), spot = waitsAt(plan.uci, mine);
    if (to !== uci.slice(2, 4)) cover(to);
    await carry(spot, 0, signal);
  }
  function foresee(uci) {
    if ((thought?.uci || null) === uci) return;
    thought?.work.abort();
    const mine = thought = { uci, work: new AbortController(), plan: null, made: false };
    mine.done = (uci ? think(mine) : goHome(mine.work.signal, 0.7)).then(() => true, (error) => { if (error?.name !== "AbortError") throw error; return false; });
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
  async function play(uci) {
    foresee(uci);
    const mine = thought, { signal } = mine.work;
    mine.made = true;
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci });
    try {
      if (!(await mine.done) || !mine.plan) return;
      const { uci: answer, score } = mine.plan;
      await wait(BEAT, signal);
      await carry(centerOf(answer.slice(2, 4)), 0, signal);
      globalThis.scoutLog?.push({ fen: chess.fen(), white: uci, ...mine.plan }); // review only
      worth = score;
      chess.move({ from: answer.slice(0, 2), to: answer.slice(2, 4), promotion: answer[4] });
      letGo();
      thought = null;
      show({ lastMove: answer, carried: true });
    } catch (error) { if (error?.name !== "AbortError") throw error; }
  }
  function rewind(plies) {
    thought?.work.abort();
    thought = null;
    worth = null;
    void walk(chess, plies, () => {
      letGo();
      finale.clear();
      for (let i = 0; i < plies; i++) chess.undo();
      const last = chess.history({ verbose: true }).at(-1);
      show({ back: true, lastMove: last ? last.from + last.to : null });
    });
  }

  // ----- The visitor ------------------------------------------------------------

  let holding = null;
  every(() => {
    if (chess.turn() !== "w" || over || stack.classList.contains("is-walking")) return true;
    const from = board.dragFrom, to = board.board.querySelector(".drag-over")?.dataset.square;
    if (from !== holding && from) foresight.first(board.legalMoves.filter((uci) => uci.startsWith(from)));
    holding = from;
    foresee((from && to && board.legalMoves.find((uci) => uci.startsWith(from + to))) || null);
    return true;
  });

  globalThis.scoutReview = (sans) => { chess = new Chess(); for (const san of sans.split(" ")) chess.move(san); show(); }; // review only
  globalThis.scoutWeigh = (fen) => import("./sparring.js").then((it) => it.weigh(fen, 10)); // review only
  show();
  return { play: (uci) => void play(uci), undo: () => rewind(chess.turn() === "b" ? 1 : 2), again: () => rewind(chess.history().length) };
}
