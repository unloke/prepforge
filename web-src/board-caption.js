import { say } from "./say.js";

// The Analyze board bar's caption (the one line under the board) and the
// position text a phone reads in its eval row. Two different facts, two
// different places: the bar names the game on the board; the eval row says
// which position of it is showing, because a phone has no room under the board
// and its thumb bar carries the Analyze action instead.
//
// The bar truncates with an ellipsis, so the full name is also the tooltip: a
// long game stays readable without widening the bar or growing it a line.
export function setBoardCaption(text) {
  const el = document.getElementById("analysis-board-caption");
  if (!el) return;
  el.textContent = text || "";
  el.title = text || "";
  // The page's heading still has a name while no game does.
  if (text) el.removeAttribute("aria-label");
  else el.setAttribute("aria-label", "Analyze");
}

export function setPositionCaption(text) {
  const el = document.getElementById("analysis-ev-move");
  if (el) el.textContent = text || "";
  say(text); // the board and the marked move show it to everyone else
}
