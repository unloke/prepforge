import { html } from "../html.js";
import { openingBook, positionOf } from "../opening-draft.js";

// The Explorer without a Lichess account: the named openings a position leads to,
// from the app's own list. It has no game counts, so it offers the link for those.

// The next moves of every named line through `fen`, the best known first, each
// with the name it reaches. A start position leads to fourteen: six are a page.
const MOST = 6;
export function bookMoves(fen) {
  const { entries, names } = openingBook(), at = positionOf(fen), moves = new Map();
  for (const entry of entries) {
    const ply = entry.at.indexOf(at), uci = entry.ucis[ply];
    if (ply < 0 || !uci || moves.has(uci)) continue;
    moves.set(uci, { uci, san: entry.line[ply], name: names.get(entry.at[ply + 1]) || names.get(at) || "" });
  }
  return [...moves.values()].slice(0, MOST);
}

export function explorerBookHtml(fen, { has, canAdd, canLink = true }) {
  return html`${bookMoves(fen).map(({ uci, san, name }) => {
    const known = has(uci);
    return html`<div class="explorer-row is-book${known ? " is-in" : ""}" data-uci="${uci}"><button type="button" class="explorer-pick" data-explorer-pick aria-label="${known ? `Go to ${san}` : canAdd ? `Add ${san} to repertoire` : san}${name ? ` (${name})` : ""}"><span class="explorer-san">${san}${known ? html`<span class="explorer-inrep" title="In your repertoire">&#9679;</span>` : ""}</span></button><span class="explorer-eval">&hellip;</span><span class="explorer-name">${name}</span></div>`;
  })}${canLink ? html`<div class="muted hint"><button type="button" class="btn sm" data-explorer-link title="Masters and Players come from Lichess">Link Lichess for game counts</button></div>` : ""}`;
}
