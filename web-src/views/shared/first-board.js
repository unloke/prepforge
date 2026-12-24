import { Chess } from "chess.js";
import { html } from "../../html.js";
import { START_FEN } from "../../core/board-constants.js";
import { hooks } from "../../core/hooks.js";
import { localBoardInfo } from "../../chess-local.js";
import { openingBook, positionOf } from "../../opening-start.js";

// The live board beside a page's first question. A short line plays, then the
// board is the visitor's: they move White, the book answers, and a move the book
// does not have is marked and taken back, with the book's own moves drawn.

const STEP_MS = 520;
const HOLD_MS = 1500;
// Games opens on what it finds: a game that leaves the book.
const LINES = {
  games: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "h3"],
  scout: ["e4", "c5", "Nf3", "d6"],
  teams: ["d4", "d5", "c4", "e6"],
};

export function bookMoves(position) {
  const moves = new Set();
  for (const { at, ucis } of openingBook().entries) {
    const from = at.indexOf(position);
    if (from >= 0 && ucis[from]) moves.add(ucis[from]);
  }
  return [...moves];
}

export function createFirstGame({ line, draw, random = Math.random }) {
  let game = new Chess();
  let intro = [...line];
  let timer = 0;
  let next = null; // what the board does by itself when the wait is over
  let running = false;
  const wait = (ms, step) => {
    clearTimeout(timer);
    next = [ms, step];
    if (running) timer = setTimeout(() => { next = null; step(); }, ms);
  };
  const name = () => {
    const replay = new Chess();
    let title = "";
    for (const san of game.history()) {
      replay.move(san);
      title = openingBook().names.get(positionOf(replay.fen())) || title;
    }
    return title;
  };
  const paint = (extra = {}) => {
    const last = game.history({ verbose: true }).at(-1);
    const position = positionOf(game.fen());
    const mine = game.turn() === "w" && !intro.length && !extra.off;
    draw({ fen: game.fen(), lastMove: last ? last.from + last.to : null, name: name(),
      legalMoves: mine ? localBoardInfo(game.fen()).legal_moves : [], arrows: mine ? bookMoves(position) : [], ...extra });
  };

  function played(move, quiet) {
    const known = openingBook().entries.some(({ at }) => at.includes(positionOf(game.fen())));
    if (!known) {
      intro = [];
      paint({ off: move, quiet });
      return wait(HOLD_MS, () => { game.undo(); paint({ back: true }); });
    }
    paint({ quiet });
    if (intro.length) return wait(STEP_MS, () => played(game.move(intro.shift()), true));
    const replies = bookMoves(positionOf(game.fen()));
    if (!replies.length) return wait(HOLD_MS, () => { game = new Chess(); paint({ back: true }); });
    if (game.turn() === "b") wait(STEP_MS, () => played(game.move(replies[Math.floor(random() * replies.length)]), false));
  }

  paint();
  wait(STEP_MS, () => played(game.move(intro.shift()), true));
  return {
    play(uci) {
      if (game.turn() !== "w") return;
      played(game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }), false);
    },
    run(on) {
      if (on === running) return;
      running = on;
      clearTimeout(timer);
      if (on && next) wait(...next);
    },
  };
}

export function mountFirstBoard(host, page) {
  if (!host || host.querySelector(".first-board")) return;
  const id = `first-board-${page}`;
  host.insertAdjacentHTML("afterbegin", html`<div class="first-board"><div class="board-stack"><div class="chessboard" id="${id}"></div><svg class="annotations" id="${id}-marks"></svg></div><p class="first-line"><span class="start-name"></span><span class="first-off" hidden>Off book</span></p></div>`);
  const title = host.querySelector(".first-line .start-name");
  const offBook = host.querySelector(".first-off");
  let game;
  const board = hooks.createBoard({ boardId: id, overlayId: `${id}-marks`, onMove: (uci) => game.play(uci) });
  game = createFirstGame({
    line: LINES[page],
    draw({ fen, lastMove, legalMoves, arrows, name, off, back, quiet }) {
      board.setPosition({ fen, lastMove, legalMoves, back, ...(quiet ? { cue: false } : {}) });
      board.setBranchArrows(arrows);
      board.setMoveBadge(off ? off.to : null, "inaccuracy", "?");
      offBook.hidden = !off;
      if (title.textContent !== name) {
        title.textContent = name;
        title.classList.remove("is-new");
        requestAnimationFrame(() => title.classList.add("is-new"));
      }
    },
  });
  // It plays only while someone can see it.
  new IntersectionObserver(([entry]) => game.run(entry.isIntersecting)).observe(host);
}
