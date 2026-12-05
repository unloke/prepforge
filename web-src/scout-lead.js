import { html } from "./html.js";

// Each colour of a Scout report opens on one decision: the summary's headline,
// said as the app's voice, with the action that acts on its line. The action
// only shows when the headline is about the plan's top row (the summary names
// that row once it has five games behind it).

// A run of moves ("1. e4 c5 2. Nf3", "1…c6") reads in the UI face, as numbers do.
const SAN = String.raw`(?:\d+(?:\.\.\.|\.|…)\s?)?(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?`;
const MOVES = new RegExp(String.raw`${SAN}(?:\s+${SAN})*`, "g");

function voiceHtml(text) {
  const parts = [];
  let at = 0;
  for (const m of text.matchAll(MOVES)) {
    parts.push(text.slice(at, m.index), html`<b class="lead-move">${m[0]}</b>`);
    at = m.index + m[0].length;
  }
  parts.push(text.slice(at));
  return parts;
}

const topIsHeadline = (top) => Boolean(top) && (top.routeSupportGames ?? top.games ?? 0) >= 5;

export function scoutLeadHtml(summary, prepTargets, oppColor) {
  const headline = summary?.headline;
  if (!headline) return "";
  const notes = (summary.notes || []).filter(Boolean).join("\n");
  const top = prepTargets?.[0];
  const actions = topIsHeadline(top)
    ? html`<div class="lead-actions">
        <button type="button" class="btn primary scout-action-add-prep" data-row-kind="prep" data-row-idx="0" data-color="${oppColor}">Add to prep</button>
        <button type="button" class="btn ghost" data-lead-line="${oppColor}">Show line</button>
      </div>`
    : "";
  return html`<section class="lead scout-lead" aria-label="Next step"><p class="lead-text"${notes ? html` title="${notes}"` : ""}>${voiceHtml(headline)}</p>${actions}</section>`;
}

// "Show line" opens the plan's top row, as a click on that row would.
export function scoutLeadLine(target) {
  const color = target.closest?.("[data-lead-line]")?.dataset.leadLine;
  if (!color) return null;
  const row = target.closest(".scout-section")?.querySelector(`.scout-line[data-row-kind="prep"][data-row-idx="0"][data-color="${color}"]`);
  row?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  return row || null;
}
