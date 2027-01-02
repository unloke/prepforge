import { lichessGames } from "./lichess-games.js";

const GAME_LINK = /^(?:https?:\/\/)?(?:www\.)?lichess\.org\/([A-Za-z0-9]{8})(?:[A-Za-z0-9]{4})?(?:\/(?:white|black))?(?:[?#].*)?$/;
const FEN = /^(?:[pnbrqk1-8]+\/){7}[pnbrqk1-8]+(?: [wb](?: (?:[KQkqA-Ha-h]+|-)(?: (?:[a-h][36]|-)(?: \d+(?: \d+)?)?)?)?)?$/i;

// Opening a game reviews it: a paste or a file of one game loads and runs the
// review; a paste of several reviews them as a batch, with its game picker. A
// link to a Lichess game is that game, and a position stands on the board.
export async function openPgnInput({
  document = globalThis.document, invalidateAnalysisSource, currentOwnerId,
  sourceIsCurrent, loadPgnIntoAnalyze, orientAnalysisFromPgn, runAnalysis, hasMoves, gameById = lichessGames.byId,
}) {
  const input = document.getElementById("pgn-input");
  const error = document.getElementById("pgn-error");
  error.hidden = true;
  input.removeAttribute("aria-invalid");
  let batch = false, partial = false;
  const onInvalid = (message, parsed) => {
    if (parsed?.multiple) { batch = true; return; }
    partial = Boolean(parsed?.root?.children.length);
    error.textContent = message;
    error.hidden = false;
    input.setAttribute("aria-invalid", "true");
  };
  let text = input.value.trim();
  if (!text) {
    onInvalid("Paste a PGN first.");
    return;
  }
  const sourceSeq = invalidateAnalysisSource();
  const ownerId = currentOwnerId();
  const isCurrent = () => sourceIsCurrent(sourceSeq) && ownerId === currentOwnerId();
  const link = GAME_LINK.exec(text);
  if (link) {
    try { text = await gameById(link[1]); } catch (failure) { if (isCurrent()) onInvalid(failure.message); return; }
    if (!isCurrent()) return;
    input.value = text;
  } else if (FEN.test(text)) {
    text = input.value = `[FEN "${text}"]\n\n*`;
  }
  const loaded = await loadPgnIntoAnalyze(text, { goToEnd: false, sourceSeq, onInvalid });
  if (!isCurrent()) return;
  if (loaded || partial) orientAnalysisFromPgn(text, { opened: true });
  if (!loaded && !batch) return;
  // The box has done its job: the arrow keys step through the game now.
  input.blur?.();
  document.querySelector("#analyze-open.is-open [data-sheet-close]")?.click();
  if (loaded && !hasMoves()) return;
  await runAnalysis(batch ? { mode: "multi" } : {});
}

const FIRST_MOVE = /(?:^|\s)1\.\s*[a-hKQRBNO]/;
const RESULT_AT_END = /(?:1-0|0-1|1\/2-1\/2)\s*$/;

// A paste, or text typed to its result, is a whole game: open and review it at
// once, with its errors shown and the sheet closed. A pasted game takes the place
// of the one in the box, and so does a link or a position. Moves still being typed are left to the box's quiet live
// sync (analyze-entry), graded as they are played.
export function bindPgnInput(deps) {
  const input = (deps.document || globalThis.document).getElementById("pgn-input");
  const open = () => setTimeout(() => void openPgnInput(deps).catch((error) => deps.setStatusError(error.message)), 0);
  input.addEventListener("paste", (event) => {
    const game = (event.clipboardData?.getData("text") || "").trim();
    if (FIRST_MOVE.test(game) || GAME_LINK.test(game) || FEN.test(game)) {
      event.preventDefault();
      input.value = game;
    }
    open();
  });
  input.addEventListener("input", (event) => {
    if (event.inputType === "insertText" && input.selectionStart === input.value.length && RESULT_AT_END.test(input.value)) open();
  });
}
