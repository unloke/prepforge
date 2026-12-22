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
// (analyze-entry) until the box is left; a game typed in then reviews the same
// way. A paste the box is then left with is the game already opened.
export function bindPgnInput(deps) {
  const input = (deps.document || globalThis.document).getElementById("pgn-input");
  let pasted = null;
  const open = () => void openPgnInput(deps).catch((error) => deps.setStatusError(error.message));
  input.addEventListener("paste", () => setTimeout(() => {
    pasted = input.value.trim();
    open();
  }, 0));
  input.addEventListener("change", () => {
    const text = input.value.trim();
    const already = text === pasted;
    pasted = null;
    if (text && !already) open();
  });
}
