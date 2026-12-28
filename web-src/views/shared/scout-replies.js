import "./scout-replies.css";
import { Chess } from "chess.js";
import { pieceSvg } from "../../board/ui.js";
import { localBoardInfo } from "../../chess-local.js";
import { createFinale } from "./finale.js";
import { createWalk } from "./men.js";
import { centerOf, nameOf } from "./position-marks.js";
import { createForesight } from "./scout-mind.js";
import { lerp, stillMotion } from "./stage.js";

// Scout's first screen: see it coming. While the visitor holds a man over a
// square, the game runs on from there: the answer is made, then the visitor's
// likely next move, then the answer to that. Another square, another future. Let
// go, and only the move itself stays, and Black plays the answer that was shown.
// A move that presses one of Black's men makes it think: that man tries a square
// and comes back first. Nothing but men moves, one at a time, by the rules.

const STEADY = 90; // ms a man is held over a square before it is thought about
const PAUSE = 150; // how long a tried square is looked at
const BEAT = 170; // between one man and the next, and before an answer is final
const AHEAD = 330; // before each move of the future
const LAND = 450, LONGEST = 2600; // a tapped man comes down so long after the future ends, or this long after the answer

const ignore = (error) => { if (error?.name !== "AbortError") throw error; };

export function mountShow({ board, clock, stack, tell }) {
  const { tween, wait, every } = clock, finale = createFinale({ board, clock }), walk = createWalk({ board, clock }), foresight = createForesight();
  let chess = new Chess(), over = false, worth = null;
  let thought = null; // the visitor's move being weighed: { uci, fen, work, ahead, done, plan, man, made, cleared, shown }
  let tapped = null; // the visitor's man that a tap has put over a square

  // ----- Men off their squares ----------------------------------------------------

  // Each is { from, at, x, y, up, el, undo }: where it belongs, where it stands now,
  // and what brings back the men it has taken.
  const men = [];
  const cell = (square) => board.squares.get(square);

  function put(man, { x, y, up }) {
    Object.assign(man, { x, y, up });
    const square = board.board.clientWidth / 8;
    man.el.style.transform = `translate(${(x - 0.5) * square}px, ${(y - 0.5) * square}px) scale(${1 + 0.14 * up})`;
  }
  function lift(from) {
    const out = men.find((man) => man.at === from && !man.taken);
    if (out) return out;
    const man = { from, at: from, el: document.createElement("div"), undo: [], taken: false };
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
  // Everyone goes back at once; `stays` keeps its place and what it took.
  async function goHome(signal, stays = null) {
    const back = men.filter((man) => man !== stays && man !== tapped);
    for (const man of back) for (const undo of man.undo.splice(0)) undo();
    await Promise.all(back.map((man) => carry(man, centerOf(man.from), 0, signal, 0.6)));
    for (const man of back) settle(man);
  }
  // Takes whoever stands on a square: a man in the visitor's hand is raised clear.
  function capture(man, at, mine) {
    const hide = (list, name) => { list.add(name); man.undo.push(() => list.remove(name)); }, other = men.find((it) => it !== man && it !== tapped && it.at === at && !it.taken);
    if (other) {
      other.taken = true;
      hide(other.el.classList, "is-taken");
      man.undo.push(() => { other.taken = false; });
    } else if (at === mine.uci.slice(2, 4) && !mine.made) {
      const held = tapped?.el || board.ghost;
      if (held) hide(held.classList, "is-clear");
      if (cell(at).dataset.piece) hide(cell(at).classList, "is-covered"); // what it would take itself
      mine.cleared = true;
    } else if (cell(at).dataset.piece) hide(cell(at).classList, "is-covered");
  }
  // Makes a move that has not been played, on `ahead`, with the men on the board.
  async function make(ahead, uci, mine, signal) {
    const move = ahead.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }), man = lift(move.from), rank = move.from[1];
    const rook = move.isKingsideCastle() ? [`h${rank}`, `f${rank}`] : move.isQueensideCastle() ? [`a${rank}`, `d${rank}`] : null;
    await carry(man, centerOf(move.to), 0, signal);
    if (move.captured) capture(man, move.isEnPassant() ? move.to[0] + rank : move.to, mine);
    man.at = move.to;
    if (rook) { const tower = lift(rook[0]); await carry(tower, centerOf(rook[1]), 0, signal); tower.at = rook[1]; }
    return man;
  }

  // ----- What it will do --------------------------------------------------------

  async function think(mine) {
    const { uci, work: { signal } } = mine;
    if (men.some((man) => man !== tapped)) await goHome(signal);
    if (!mine.made) await wait(STEADY, signal);
    const plan = await foresight.ask(uci);
    signal.throwIfAborted();
    mine.plan = plan;
    if (!plan) return;
    if (plan.doubt && !stillMotion()) {
      const { at, tries } = plan.doubt, man = lift(at), home = centerOf(at);
      // One with nowhere to go is only picked up.
      if (!tries.length) { await carry(man, home, 1, signal); await wait(PAUSE, signal); }
      for (const square of tries) { await carry(man, centerOf(square), 1, signal); await wait(PAUSE, signal); await carry(man, home, 1, signal); }
      await carry(man, home, 0, signal);
      settle(man);
      await wait(BEAT, signal);
    }
    const ahead = new Chess(mine.fen);
    mine.man = await make(ahead, plan.uci, mine, signal);
    if (mine.made) return;
    const future = runOn(mine, ahead), late = mine.ahead.signal;
    if (tapped) void Promise.race([future.then(() => wait(LAND, late)), wait(LONGEST, late)]).then(() => play(uci, { carried: true })).catch(ignore);
    else void future.catch(ignore);
  }
  // The game after the answer, for as long as the visitor holds on.
  async function runOn(mine, ahead) {
    const { signal } = mine.ahead;
    for (const step of ["next", "reply"]) {
      const [found] = await Promise.all([foresight[step](ahead, mine.uci.slice(2, 4)), wait(AHEAD, signal)]);
      signal.throwIfAborted();
      if (!found) break;
      mine.shown.push(found);
      await make(ahead, found, mine, signal);
    }
  }
  function foresee(uci) {
    if ((thought?.uci || null) === uci) return;
    thought?.work.abort();
    thought?.ahead.abort();
    const work = new AbortController();
    if (!uci) {
      thought = { uci, work, ahead: work };
      return void goHome(work.signal).catch(ignore);
    }
    const mine = thought = { uci, work, ahead: new AbortController(), plan: null, man: null, made: false, cleared: false, shown: [] };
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
    mine.ahead.abort();
    if (tapped) { const man = tapped; tapped = null; settle(man); }
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    show({ lastMove: uci, ...options });
    try {
      if (!(await mine.done) || !mine.plan) return;
      const { uci: answer, score } = mine.plan;
      // The future goes back. An answer that had taken the man in hand waits for it
      // to come down first.
      await goHome(signal, mine.cleared ? null : mine.man);
      if (mine.cleared) await wait(BEAT, signal);
      if (mine.cleared) await make(new Chess(mine.fen), answer, mine, signal);
      else if (mine.man.at !== answer.slice(2, 4)) await carry(mine.man, centerOf(answer.slice(2, 4)), 0, signal, 0.6);
      await wait(BEAT, signal);
      globalThis.scoutLog?.push({ fen: chess.fen(), white: uci, ahead: mine.shown, ...mine.plan }); // review only
      worth = score;
      chess.move({ from: answer.slice(0, 2), to: answer.slice(2, 4), promotion: answer[4] });
      settleAll();
      thought = null;
      show({ lastMove: answer, carried: true });
    } catch (error) { ignore(error); }
  }
  function rewind(plies) {
    thought?.work.abort();
    thought?.ahead.abort();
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
      void carry(tapped, centerOf(under), 1, thought.work.signal).catch(ignore);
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
