import "../../web-src/styles/fonts.css";
import "../../web-src/styles.css";
import "../../web-src/phone.css";
import "../../web-src/touch.css";
import "../../web-src/phone-kit.css";
import "./trial.css";
import { createBoardController } from "../../web-src/board/board-controller.js";
import * as ui from "../../web-src/board/ui.js";
import { localBoardInfo } from "../../web-src/chess-local.js";
import { mountOpeningStart } from "../../web-src/opening-start.js";
import { pref } from "../../web-src/core/prefs.js";
import { playSound } from "../../web-src/core/sound.js";
import { mountLibraryIntro } from "../../web-src/views/shared/library-intro.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const root = document.documentElement;
if (matchMedia("(prefers-color-scheme: dark)").matches) root.dataset.theme = "dark";
const Board = createBoardController({ ...ui, pref, playSound, files: [..."abcdefgh"] });
const view = document.getElementById("view-dashboard"), panel = view.querySelector(".opening-start");
let start = null;
const board = new Board({ boardId: "start-board", overlayId: "start-annotations", onMove: (uci) => start?.play(uci) });
board.setPosition({ fen: START, legalMoves: [], cue: false });
start = mountOpeningStart(panel, {
  show({ fen, lastMove, side, back, heard }) { board.setOrientation(side); board.setPosition({ fen, lastMove, legalMoves: localBoardInfo(fen).legal_moves, back, cue: heard ? undefined : false }); },
  point: (ucis, pick) => board.setBranchArrows(ucis, pick),
  actions: { go() {}, import() {}, library() {} },
  active: () => !root.classList.contains("is-intro"),
});
document.getElementById("start-board").addEventListener("pointerdown", start.stop);
root.classList.add("is-intro");
start.open();
const call = (name) => {
  for (const it of document.querySelectorAll(".is-called")) it.classList.remove("is-called");
  if (!name) return;
  const pick = (nav) => nav.querySelector(name === "games" || name === "scout" ? `[data-replay-section="${name}"]` : `[data-view="${name}"]`);
  pick(document.getElementById("app-rail"))?.classList.add("is-called");
  (pick(document.getElementById("app-tabbar")) || document.getElementById("more-nav-btn")).classList.add("is-called");
};
const intro = mountLibraryIntro(view, {
  seed: Number(new URLSearchParams(location.search).get("seed")) || undefined,
  board: document.getElementById("start-board"), title: "Play your opening", titleAt: () => panel.querySelector(".start-title"), onCall: call,
  onBoard() { root.classList.remove("is-intro"); start.resume(); },
  onLeave() { root.classList.add("is-intro"); start.stop(); start.open(); },
});
globalThis.intro = intro;
for (const it of document.querySelectorAll('[data-view="dashboard"]')) it.addEventListener("click", (event) => { event.preventDefault(); intro.back(); });
for (const it of document.querySelectorAll(".tab:not([data-view=dashboard])")) it.addEventListener("click", (event) => event.preventDefault());
document.getElementById("theme-toggle").addEventListener("click", () => { root.dataset.theme = root.dataset.theme === "dark" ? "" : "dark"; intro.repaint(); });
