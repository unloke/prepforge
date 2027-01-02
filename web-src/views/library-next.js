import "./library-next.css";
import { html } from "../html.js";
import { roundWaits } from "../controllers/train-due.js";
import { openingBook, positionOf } from "../opening-draft.js";
import { positionThumbnail } from "./shared/position-thumbnail.js";

// "… 5.Nxc6 Qxe4+" → "5…Qxe4+": the move a diagram stands after.
function lastMove(line = "") {
  const [, number, white, black] = line.match(/(\d+)\.(\S+)(?: (\S+))?$/) || [];
  return black ? `${number}…${black}` : white ? `${number}.${white}` : "";
}

// The positions the next round opens with, set out like a page of diagrams.
// Each one opens its repertoire at that position.
export function createLibraryNext({ api, playerDayQuery, editRepertoire, renderers, leaving = () => false }) {
  const host = () => document.getElementById("library-next");
  function paint(rows) {
    const el = host();
    if (!el) return;
    el.hidden = !rows.length;
    el.innerHTML = html`<h2>Up next</h2>${rows.map((row) => {
      const name = openingBook().names.get(positionOf(row.fen)) || row.repertoire_name, move = lastMove(row.line);
      return html`<button type="button" class="next-diagram" data-repertoire-id="${row.repertoire_id}" data-node-id="${row.node_id}" aria-label="Open ${[name, move].filter(Boolean).join(" ")}">${positionThumbnail(row.fen, row.color, renderers, row.last_move || "")}<span><b>${name}</b><small>${move}</small></span></button>`;
    })}`;
    for (const button of el.querySelectorAll(".next-diagram")) {
      button.addEventListener("click", () => editRepertoire(button.dataset.repertoireId, button.dataset.nodeId));
    }
  }
  async function load(isCurrent, onLoaded) {
    try {
      const summary = await api(`/api/train/smart/summary?mixed=true&preview=true&${playerDayQuery()}`);
      if (!isCurrent()) return;
      // The start position asks nothing a diagram could show, and with nothing to ask there is no next round.
      const next = summary.next_session;
      paint(roundWaits(next) ? next.upcoming.filter((row) => row.fen && row.line && !leaving(row.repertoire_id)) : []);
    } catch {
      const el = host();
      if (!isCurrent() || !el) return;
      el.hidden = false;
      el.innerHTML = html`<div role="alert">Preview unavailable <button type="button" class="btn sm" data-reload>Retry</button></div>`;
      el.querySelector("button").onclick = (event) => {
        event.currentTarget.disabled = true;
        void load(isCurrent, onLoaded);
      };
      return;
    }
    onLoaded?.();
  }
  // Diagrams of a repertoire that just left go with its row; `load` fills the places.
  function keep(stays) {
    const el = host(), cards = [...(el?.querySelectorAll(".next-diagram") || [])];
    for (const card of cards) if (!stays(card.dataset.repertoireId)) card.remove();
    if (cards.length && !el.querySelector(".next-diagram")) el.hidden = true;
  }
  return { clear: () => paint([]), keep, load };
}
