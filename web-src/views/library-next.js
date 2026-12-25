import "./library-next.css";
import { html } from "../html.js";
import { openingBook, positionOf } from "../opening-start.js";
import { positionThumbnail } from "./shared/position-thumbnail.js";

// The positions the next round opens with, set out like a page of diagrams.
// Each one starts its repertoire's round.
export function createLibraryNext({ api, localDateString, openTrain, renderers }) {
  const host = () => document.getElementById("library-next");
  function paint(rows) {
    const el = host();
    if (!el) return;
    el.hidden = !rows.length;
    el.innerHTML = html`${rows.map((row) => {
      const name = openingBook().names.get(positionOf(row.fen)) || row.repertoire_name;
      return html`<button type="button" class="next-diagram" data-repertoire-id="${row.repertoire_id}" aria-label="Train ${name}">${positionThumbnail(row.fen, row.color, renderers, row.last_move || "")}<span>${name}</span></button>`;
    })}`;
    for (const button of el.querySelectorAll(".next-diagram")) {
      button.addEventListener("click", () => openTrain({ mode: "smart", repertoireId: button.dataset.repertoireId }));
    }
  }
  return {
    clear: () => paint([]),
    async load(isCurrent) {
      const summary = await api(`/api/train/smart/summary?mixed=true&preview=true&local_date=${encodeURIComponent(localDateString())}&utc_offset=${-new Date().getTimezoneOffset()}`);
      if (isCurrent()) paint((summary.next_session?.upcoming || []).filter((row) => row.fen));
    },
  };
}
