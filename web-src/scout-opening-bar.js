// The visual opening bar: one proportional segment per first move, tinted for you
// (green: they do badly there) once the games prove it against their overall score. Hovering a segment reads out its numbers
// (the way Analyze's chart does), clicking one filters the game-plan rows to
// the lines that start with it. Pure rendering plus one binder.

import { html } from "./html.js";
import { scoreStandsOut } from "./scout-report-metrics.js";

function sharePctText(share) {
  const pct = (share || 0) * 100;
  if (pct > 0 && pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

function readoutText(seg) {
  const prefix = seg.dataset.prefix ? `${seg.dataset.prefix} ` : "1. ";
  return `${prefix}${seg.dataset.san} · ${seg.dataset.games} games · ${seg.dataset.score}%`;
}

export function renderOpeningBarHtml(moves, { label = "", baseline = null, activeUci = null, prefixUci = null, prefixLabel = "" } = {}) {
  if (!moves?.length) return "";
  const segments = moves.map((m) => {
    const heat = ["", " is-down", " is-up"].at(scoreStandsOut(m, baseline));
    const filterKey = prefixUci ? `${prefixUci}>${m.uci}` : m.uci;
    const active = activeUci === filterKey;
    const sharePct = sharePctText(m.share);
    const games = m.gameCount ?? m.count ?? 0;
    return html`<button type="button" class="sob-seg${heat}${active ? " is-active" : ""}" style="flex-grow:${Math.max(8, Math.round(m.share * 100))}" data-first-filter="${filterKey}" data-prefix="${prefixLabel}" data-san="${m.san}" data-share="${sharePct}" data-score="${m.scorePct}" data-games="${games}" aria-pressed="${active ? "true" : "false"}" aria-label="${m.san} ${sharePct}, ${games} games"><b>${m.san}</b> <small>${sharePct}</small></button>`;
  });
  // Moves too rare for a segment of their own still add up to the whole.
  const rest = 1 - moves.reduce((sum, m) => sum + (m.share || 0), 0);
  const other = rest >= 0.005
    ? html`<span class="sob-other" style="flex-grow:${Math.max(8, Math.round(rest * 100))}"><b>Other</b> <small>${sharePctText(rest)}</small></span>`
    : "";
  return html`<div class="scout-first-moves">
    <div class="scout-opening-bar">
      <div class="sob-head"><span class="scout-sub-label">${label}</span><output class="scout-opening-readout"></output><button type="button" class="scout-filter-clear" data-opening-clear hidden>All</button></div>
      <div class="sob-track" role="group" aria-label="${label}">${segments}${other}</div>
    </div>
  </div>`;
}

function paintReadout(sectionEl, text) {
  const readout = sectionEl.querySelector?.(".scout-opening-readout");
  if (readout) readout.textContent = text || "";
}

function activeSeg(sectionEl) {
  return sectionEl.querySelector?.(".sob-seg.is-active") || null;
}

export function matchesOpening(key, prefix) {
  return !prefix || key === prefix || key.startsWith(`${prefix}>`);
}

export function applyOpeningFilter(sectionEl, uci) {
  const seg = uci ? sectionEl.querySelector?.(`.sob-seg[data-first-filter="${uci}"]`) : null;
  const activeUci = seg ? uci : null;
  sectionEl.querySelectorAll?.(".scout-line[data-line-key]").forEach?.((row) => {
    const key = row.dataset.lineKey || "";
    row.hidden = !matchesOpening(key, activeUci);
  });
  sectionEl.querySelectorAll?.(".sob-seg").forEach?.((el) => {
    const on = Boolean(activeUci) && el.dataset.firstFilter === activeUci;
    el.classList.toggle("is-active", on);
    el.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const addAll = sectionEl.querySelector?.(".scout-prepare-all");
  if (addAll) addAll.disabled = !sectionEl.querySelector(".scout-line[data-line-key]:not([hidden], .is-prepared)");
  const clear = sectionEl.querySelector?.("[data-opening-clear]");
  if (clear) clear.hidden = !activeUci;
  paintReadout(sectionEl, seg ? readoutText(seg) : "");
}

export function bindOpeningBar(sectionEl) {
  if (!sectionEl?.querySelector?.(".sob-track")) return;
  if (sectionEl.dataset?.openingBarBound) return;
  if (sectionEl.dataset) sectionEl.dataset.openingBarBound = "1";
  sectionEl.addEventListener?.("pointerover", (event) => {
    const seg = event.target?.closest?.(".sob-seg");
    if (!seg) return;
    paintReadout(sectionEl, readoutText(seg));
  });
  sectionEl.addEventListener?.("pointerout", (event) => {
    if (!event.target?.closest?.(".sob-seg")) return;
    const active = activeSeg(sectionEl);
    paintReadout(sectionEl, active ? readoutText(active) : "");
  });
  sectionEl.addEventListener?.("click", (event) => {
    if (event.target?.closest?.("[data-opening-clear]")) {
      applyOpeningFilter(sectionEl, null);
      return;
    }
    const seg = event.target?.closest?.(".sob-seg");
    if (!seg) return;
    const uci = seg.dataset.firstFilter;
    applyOpeningFilter(sectionEl, seg.classList.contains("is-active") ? null : uci);
  });
}
