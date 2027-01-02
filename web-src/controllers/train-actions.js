import { appState, trainState } from "../core/state.js";

// The board bar's action slot: buttons exist only where they work.
export function paintActions(screen, mode, own) {
  const drill = screen === "session" && mode !== "play", game = screen === "session" && mode === "play";
  for (const id of ["train-hint", "train-skip"]) document.getElementById(id).hidden = !drill;
  for (const id of ["play-takeback", "play-resign"]) document.getElementById(id).hidden = !game;
  document.getElementById("play-analyze").hidden = !(screen === "result" && mode === "play" && trainState.play?.history?.length);
  const over = screen === "result", [next, more] = (over && trainState.trainResult?.next) || [];
  // The summary on its way may bring a round: its button has its place meanwhile.
  const waits = over && trainState.trainResult?.pending;
  const extend = over && !next && !waits && !!extendableRepertoire(mode, own);
  const onward = document.getElementById("train-summary-next"), again = document.getElementById("train-summary-again");
  for (const [button, step, place] of [[onward, next, waits], [again, more, waits && next]]) {
    button.hidden = !step && !place;
    button.toggleAttribute("data-wait", !step && !!place);
    button.textContent = step?.label || "Next round";
    button.title = step?.title || "";
  }
  // A round leads on by itself; a rehearsal or a game is worth another go.
  if (mode !== "smart") {
    again.hidden = !over;
    again.removeAttribute("data-wait");
    again.textContent = mode === "play" ? "Play again" : "Again";
  }
  document.getElementById("train-summary-extend").hidden = !extend;
  for (const [el, leads] of [[onward, true], [again, mode === "play"], [document.getElementById("train-summary-home"), !next && mode !== "play"]]) {
    el.classList.toggle("primary", leads);
  }
  document.getElementById("train-summary-keep").hidden = !over || mode === "play" || !appState.guest;
}

// A clean run of one own repertoire: what comes next is more of it.
export function extendableRepertoire(mode, own) {
  const id = mode === "smart" ? trainState.trainScope?.repertoireId : mode === "all_lines" ? trainState.trainingRepertoireId : null;
  return own.find((r) => String(r.id) === String(id))?.id;
}
