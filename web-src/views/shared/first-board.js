import { html } from "../../html.js";
import { hooks } from "../../core/hooks.js";
import { endingOf } from "./finale.js";
import { START_FEN } from "../../core/board-constants.js";
import { Chess } from "chess.js";
import { openingBook, positionOf } from "../../opening-start.js";
import { createClock } from "./stage.js";
import { demoVariant } from "./demo-variant.js";

// The live board beside a page's first question. Each page has its own piece on
// it: five people marking up a position (Teams), a game to run back and forth
// (Games), an opponent's answers all at once (Scout).
const SHOWS = {
  teams: () => import("./teams-studio.js"),
  games: () => import("./games-reel.js"),
  scout: () => import("./scout-futures.js"),
  // Prototypes (?demo=…), review branch only.
  "games-takeover": () => import("./games-takeover.js"),
  "games-own": () => import("./games-own.js"),
  "scout-persona": () => import("./scout-persona.js"),
  "scout-cast": () => import("./scout-persona.js"),
  "games-threads": () => import("./games-threads.js"),
  "games-sheets": () => import("./games-sheets.js"),
  "scout-piles": () => import("./scout-piles.js"),
  "scout-heat": () => import("./scout-heat.js"),
  "scout-rival": () => import("./scout-rival.js"),
  "games-ghost": () => import("./games-ghost.js"),
  "scout-bot": () => import("./scout-rival.js"),
  "scout-zone": () => import("./scout-trait.js"),
  "scout-map": () => import("./scout-trait.js"),
  "scout-nerve": () => import("./scout-trait.js"),
  "scout-shell": () => import("./scout-mini.js"),
  "scout-trail": () => import("./scout-mini.js"),
  "scout-tell": () => import("./scout-mini.js"),
  "scout-target": () => import("./scout-target.js"),
};

// The last name the moves passed through.
export function nameAt(chess) {
  const replay = new Chess();
  let name = "";
  for (const san of chess.history()) {
    replay.move(san);
    name = openingBook().names.get(positionOf(replay.fen())) || name;
  }
  return name;
}

export async function mountFirstBoard(host, page) {
  if (!host || host.querySelector(".first-board")) return;
  const id = `first-board-${page}`;
  host.insertAdjacentHTML("afterbegin", html`<div class="board-area first-board"><div class="board-stack"><div class="chessboard" id="${id}"></div><svg class="annotations" id="${id}-marks"></svg></div><div class="first-line"><span class="start-name" aria-live="polite"></span><span class="first-turns" hidden><button type="button" class="btn icon" data-turn="undo" aria-label="Take back" title="Take back"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 5 3.5 9l4 4M4 9h8a4 4 0 0 1 0 8h-2"/></svg></button><button type="button" class="btn icon" data-turn="again" aria-label="Start over" title="Start over"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M15.7 7A6.5 6.5 0 1 0 16.5 11M16 3.5V7h-3.5"/></svg></button><button type="button" class="btn onward" data-turn="again">Play again</button></span></div></div>`);
  const name = host.querySelector(".first-line .start-name"), turns = host.querySelector(".first-turns");
  let show = null;
  const board = hooks.createBoard({ boardId: id, overlayId: `${id}-marks`, onMove: (uci) => show?.play(uci) });
  board.setPosition({ fen: START_FEN });
  const variant = demoVariant(), shown = variant.startsWith(`${page}-`) && SHOWS[variant] ? variant : page;
  const { mountShow } = await SHOWS[shown]();
  if (!host.contains(board.board)) return;
  turns.addEventListener("click", (event) => {
    const button = event.target.closest("[data-turn]");
    if (button) show[button.dataset.turn]();
  });
  const title = (text) => {
    if (name.textContent === text) return;
    name.textContent = text;
    name.classList.remove("is-new");
    requestAnimationFrame(() => name.classList.add("is-new"));
  };
  show = mountShow({
    host, board, title, variant: shown, clock: createClock(board.board), stack: board.board.parentElement, line: name.parentElement,
    // Names the position, or how the game ended, and offers the way back.
    tell(chess) {
      title(endingOf(chess) || nameAt(chess));
      turns.hidden = !chess.history().length;
      turns.classList.toggle("is-over", chess.isGameOver());
    },
  });
}
