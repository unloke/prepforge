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

// A paste is a whole game: open and review it at once, with its errors shown
// and the sheet closed. Typing is left to the box's quiet live sync
// (analyze-entry), whose moves are graded as they are played.
export function bindPgnInput(deps) {
  (deps.document || globalThis.document).getElementById("pgn-input").addEventListener("paste", () => {
    setTimeout(() => void openPgnInput(deps).catch((error) => deps.setStatusError(error.message)), 0);
  });
}
