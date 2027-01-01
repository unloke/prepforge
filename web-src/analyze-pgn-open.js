// Opening a game reviews it: a paste or a file of one game loads and runs the
// review; a paste of several reviews them as a batch, with its game picker.
export async function openPgnInput({
  document = globalThis.document, invalidateAnalysisSource, currentOwnerId,
  sourceIsCurrent, loadPgnIntoAnalyze, orientAnalysisFromPgn, runAnalysis,
}) {
  const input = document.getElementById("pgn-input");
  const error = document.getElementById("pgn-error");
  error.hidden = true;
  input.removeAttribute("aria-invalid");
  let batch = false;
  const onInvalid = (message, parsed) => {
    if (parsed?.multiple) { batch = true; return; }
    error.textContent = message;
    error.hidden = false;
    input.setAttribute("aria-invalid", "true");
  };
  const text = input.value.trim();
  if (!text) {
    onInvalid("Paste a PGN first.");
    return;
  }
  const sourceSeq = invalidateAnalysisSource();
  const ownerId = currentOwnerId();
  const loaded = await loadPgnIntoAnalyze(text, { goToEnd: false, sourceSeq, onInvalid });
  if (!sourceIsCurrent(sourceSeq) || ownerId !== currentOwnerId()) return;
  if (!loaded && !batch) return;
  if (loaded) orientAnalysisFromPgn(text);
  document.querySelector("#analyze-open.is-open [data-sheet-close]")?.click();
  await runAnalysis(batch ? { mode: "multi" } : {});
}

const FIRST_MOVE = /(?:^|\s)1\.\s*[a-hKQRBNO]/;
const RESULT_AT_END = /(?:1-0|0-1|1\/2-1\/2)\s*$/;

// A paste, or text typed to its result, is a whole game: open and review it at
// once, with its errors shown and the sheet closed. A pasted game takes the place
// of the one in the box. Moves still being typed are left to the box's quiet live
// sync (analyze-entry), graded as they are played.
export function bindPgnInput(deps) {
  const input = (deps.document || globalThis.document).getElementById("pgn-input");
  const open = () => setTimeout(() => void openPgnInput(deps).catch((error) => deps.setStatusError(error.message)), 0);
  input.addEventListener("paste", (event) => {
    const game = event.clipboardData?.getData("text") || "";
    if (FIRST_MOVE.test(game)) {
      event.preventDefault();
      input.value = game;
    }
    open();
  });
  input.addEventListener("input", (event) => {
    if (event.inputType === "insertText" && input.selectionStart === input.value.length && RESULT_AT_END.test(input.value)) open();
  });
}
