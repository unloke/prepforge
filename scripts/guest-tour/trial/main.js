import "../../../web-src/styles/fonts.css";
import "../../../web-src/styles.css";
import "../../../web-src/phone.css";
import "../../../web-src/touch.css";
import "../../../web-src/phone-kit.css";
import "./trial.css";
import { createBoardController } from "../../../web-src/board/board-controller.js";
import * as ui from "../../../web-src/board/ui.js";
import { pref } from "../../../web-src/core/prefs.js";
import { installSoundUnlock, moveCue, playSound } from "../../../web-src/core/sound.js";
import { mountRepertoireSetup } from "../../../web-src/views/shared/repertoire-setup.js";
import "../../../web-src/views/build.css";
import { files, START_FEN } from "../../../web-src/core/state.js";
import { localBoardInfo } from "../../../web-src/chess-local.js";

const { renderAnnotations, isPromotionMove, resolveBoardMove, legalMoveFor, pieceSvg, parseFenBoard, pieceLabel, legalTargetsFrom } = ui;
const Board = createBoardController({ pref, renderAnnotations, files, isPromotionMove, resolveBoardMove, legalMoveFor, pieceSvg, parseFenBoard, playSound, moveCue, pieceLabel, legalTargetsFrom });
installSoundUnlock();
let show = null;
const board = new Board({ boardId: "build-board", overlayId: "build-annotations", onMove: (uci) => show.play(uci) });
board.setPosition({ fen: START_FEN, legalMoves: localBoardInfo(START_FEN).legal_moves });
const note = document.body.appendChild(document.createElement("p"));
note.className = "trial-note";
const later = () => { note.textContent = "This button works in the app"; note.classList.add("is-on"); clearTimeout(later.timer); later.timer = setTimeout(() => note.classList.remove("is-on"), 1600); };
show = mountRepertoireSetup(document.getElementById("build-empty"), { board, actions: { go: later, import: later }, ...Object.fromEntries([...new URLSearchParams(location.search)].map(([k, v]) => [k, Number(v)])) });
show.open();
document.addEventListener("contextmenu", (event) => event.preventDefault());
globalThis.repertoire = show; // for checking
