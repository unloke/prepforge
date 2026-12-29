import "./library-next.css";
import { html } from "../html.js";
import { openingBook, positionOf } from "../opening-start.js";
import { positionThumbnail } from "./shared/position-thumbnail.js";

// "… 5.Nxc6 Qxe4+" → "5…Qxe4+": the move a diagram stands after.
function lastMove(line = "") {
  const [, number, white, black] = line.match(/(\d+)\.(\S+)(?: (\S+))?$/) || [];
  return black ? `${number}…${black}` : white ? `${number}.${white}` : "";
}

// The positions the next round opens with, set out like a page of diagrams.
// Each one opens its repertoire at that position.
export function createLibraryNext({ api, localDateString, editRepertoire, renderers }) {
  const host = () => document.getElementById("library-next");
  function paint(rows) {
    const el = host();
    if (!el) return;
    el.hidden = !rows.length;
    el.innerHTML = html`${rows.map((row) => {
      const name = openingBook().names.get(positionOf(row.fen)) || row.repertoire_name, move = lastMove(row.line);
      return html`<button type="button" class="next-diagram" data-repertoire-id="${row.repertoire_id}" data-node-id="${row.node_id}" aria-label="Open ${[name, move].filter(Boolean).join(" ")}">${positionThumbnail(row.fen, row.color, renderers, row.last_move || "")}<span>${name} <small>${move}</small></span></button>`;
    })}`;
    for (const button of el.querySelectorAll(".next-diagram")) {
      button.addEventListener("click", () => editRepertoire(button.dataset.repertoireId, button.dataset.nodeId));
    }
  }
  async function load(isCurrent, onLoaded) {
    try {
      const summary = await api(`/api/train/smart/summary?mixed=true&preview=true&local_date=${encodeURIComponent(localDateString())}&utc_offset=${-new Date().getTimezoneOffset()}`);
      if (!isCurrent()) return;
      paint((summary.next_session?.upcoming || []).filter((row) => row.fen));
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
  return { clear: () => paint([]), load };
}
