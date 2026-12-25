import { html } from "./html.js";
import { maiaAnalysisEnabled, setPref } from "./core/prefs.js";
import { downloadState, formatMB, startDownload, subscribeDownloads } from "./engine/engine-downloads.js";
import "./engine-unlock.css";

// One compact row wherever a local engine would make a feature better and this
// browser does not have it yet: what it adds here, its size, one tap to fetch it
// with progress, and the feature takes it in place once it lands. Putting a row away
// puts that engine's offer away everywhere; a download already running still
// shows its progress where it was asked for.
// Slots are plain elements carrying data-unlock-place; paintUnlocks fills them.
export const UNLOCK_PLACES = {
  "engine-analyze": { engine: "stockfish", gain: "Deeper analysis" },
  "engine-build": { engine: "stockfish", gain: "Stronger evals" },
  "analyze-coach": { engine: "maia", gain: "Moves at your level", enable: true },
  "train-practice": { engine: "maia", gain: "A bot at your level" },
  "build-coverage": { engine: "maia", gain: "Replies at your level" },
};
export const ENGINE_NAMES = { stockfish: "Full Stockfish", maia: "Maia 3" };

const DISMISS_KEY = "prepforge.unlock-dismissed";
// Places where this page's user tapped Download: their progress and errors stay
// up there even if the row had been put away before.
const asked = new Set();

function dismissedEngines(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage.getItem(DISMISS_KEY) || "[]");
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

export function dismissUnlock(place, storage = globalThis.localStorage) {
  const engine = UNLOCK_PLACES[place]?.engine;
  if (!engine) return;
  const engines = dismissedEngines(storage);
  engines.add(engine);
  try { storage.setItem(DISMISS_KEY, JSON.stringify([...engines])); } catch { /* this page only */ }
  for (const [other, config] of Object.entries(UNLOCK_PLACES)) if (config.engine === engine) asked.delete(other);
  paintUnlocks();
}

// What a place shows now: null for nothing, else the row's mode and the engine state.
export function unlockView(place, { state = downloadState, enabled = maiaAnalysisEnabled, dismissed = dismissedEngines() } = {}) {
  const config = UNLOCK_PLACES[place];
  if (!config) return null;
  const s = state(config.engine);
  const away = dismissed.has(config.engine) && !asked.has(place);
  if (s.phase === "checking" || s.phase === "unsupported") return null;
  if (s.phase === "ready") return config.enable && !enabled() && !away ? { mode: "enable", state: s } : null;
  if (s.phase === "downloading") return away ? null : { mode: "progress", state: s };
  if (s.phase === "error") return away ? null : { mode: "error", state: s };
  return away ? null : { mode: "offer", state: s };
}

// The download's one mark: a line under its own numbers, as long as what has arrived.
function meterOf({ fraction, bytes }) {
  const pct = fraction == null ? null : Math.round(fraction * 100);
  const total = formatMB(bytes);
  return { pct, text: pct == null ? "Preparing…" : pct >= 100 ? "Starting…" : `${Math.round(parseFloat(total) * fraction)} of ${total}` };
}

export function meterHtml(name, state) {
  const { pct, text } = meterOf(state);
  return html`<span class="btn primary meter${pct == null ? " is-busy" : ""}" role="progressbar" aria-label="${name} download" aria-valuemin="0" aria-valuemax="100"${pct == null ? "" : html` aria-valuenow="${pct}"`} aria-valuetext="${text}" style="--fill:${pct ?? 30}%">${text}</span>`;
}

function paintMeter(meter, state) {
  const { pct, text } = meterOf(state);
  meter.classList.toggle("is-busy", pct == null);
  if (pct != null) meter.setAttribute("aria-valuenow", String(pct));
  meter.setAttribute("aria-valuetext", text);
  meter.style.setProperty("--fill", `${pct ?? 30}%`);
  if (meter.textContent !== text) meter.textContent = text;
}

export function combinedProgress(state = downloadState) {
  const m = state("maia"), s = state("stockfish");
  if (!m || !s || m.id === s.id || m.phase !== "downloading" || s.phase !== "downloading") return null;
  const bytes = (m.bytes || 0) + (s.bytes || 0);
  const loaded = (m.fraction || 0) * (m.bytes || 0) + (s.fraction || 0) * (s.bytes || 0);
  const fraction = m.fraction == null && s.fraction == null ? null : bytes ? loaded / bytes : 0;
  return { mode: "progress", name: "Maia 3 & Full Stockfish", engine: "both", state: { bytes, fraction } };
}

export function unlockHtml(place, view, { inline = false } = {}) {
  const { gain } = UNLOCK_PLACES[place];
  const engine = view.engine || UNLOCK_PLACES[place].engine;
  const { mode, state } = view;
  const cls = inline ? "unlock is-inline" : "unlock";
  const name = view.name || ENGINE_NAMES[engine];
  const size = formatMB(state.bytes);
  const close = html`<button type="button" class="unlock-x" data-unlock-act="dismiss" aria-label="Not now" title="Not now"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg></button>`;
  if (mode === "progress") {
    return html`<div class="${cls}" data-mode="progress" data-engine="${engine}"><span class="unlock-text"><b>${name}</b></span>${meterHtml(name, state)}</div>`;
  }
  if (mode === "error") {
    return html`<div class="${cls}" data-mode="error" data-engine="${engine}"><span class="unlock-text"><b>${name}</b><span class="unlock-line" role="alert">${state.error}</span></span><button type="button" class="btn sm" data-unlock-act="get">Retry</button>${close}</div>`;
  }
  const action = mode === "enable" ? "Turn on" : html`Download <span class="unlock-size">${size}</span>`;
  // What the engine adds is the row's tooltip, not a standing line beside the button.
  return html`<div class="${cls}" data-mode="${mode}" data-engine="${engine}" title="${gain}"><span class="unlock-text"><b>${name}</b></span><button type="button" class="btn sm primary" data-unlock-act="get" data-testid="unlock-get-${place}">${action}</button>${close}</div>`;
}

const MODE_RANK = { progress: 3, error: 2, offer: 1, enable: 1 };

// Fill every slot under `root`. Within one `.view`, at most one banner shows so
// Maia and Stockfish never stack on top of each other over the Review results.
export function paintUnlocks(root = globalThis.document, { state = downloadState, enabled = maiaAnalysisEnabled, dismissed = dismissedEngines() } = {}) {
  const scope = root?.closest?.(".view") || root;
  if (!scope?.querySelectorAll) return;
  const both = combinedProgress(state);
  const allSlots = [...scope.querySelectorAll("[data-unlock-place]")];
  const entries = allSlots.map((slot) => {
    const place = slot.dataset.unlockPlace;
    return { slot, place, host: slot.closest?.(".view") || scope, view: unlockView(place, { state, enabled, dismissed }) };
  });
  const winnerByHost = new Map();
  for (const entry of entries) {
    if (!entry.view) continue;
    const prev = winnerByHost.get(entry.host);
    if (!prev || (MODE_RANK[entry.view.mode] || 0) > (MODE_RANK[prev.view.mode] || 0)) {
      winnerByHost.set(entry.host, entry);
    }
  }
  for (const entry of entries) {
    const { slot, place, host } = entry;
    const view = winnerByHost.get(host) === entry ? (both || entry.view) : null;
    if (!view) {
      slot.hidden = true;
      if (slot.unlockMarkup) slot.innerHTML = slot.unlockMarkup = "";
      continue;
    }
    slot.hidden = false;
    const engine = view.engine || UNLOCK_PLACES[place].engine;
    const row = slot.firstElementChild;
    if (view.mode === "progress" && row?.dataset.mode === "progress" && row.dataset.engine === engine) {
      paintMeter(row.querySelector(".meter"), view.state);
      slot.unlockMarkup = null;
      continue;
    }
    const markup = String(unlockHtml(place, view, { inline: slot.dataset.unlockStyle === "inline" }));
    if (slot.unlockMarkup !== markup) slot.innerHTML = slot.unlockMarkup = markup;
  }
}

async function unlock(place) {
  const { engine, enable } = UNLOCK_PLACES[place];
  asked.add(place);
  const s = downloadState(engine);
  const result = s.phase === "ready" ? s : await startDownload(engine);
  // An analysis layer takes the model as soon as it is here: the pref change
  // repaints the views that read it (see hooks.prefApplied).
  if (result.phase === "ready" && enable && !maiaAnalysisEnabled()) setPref("maiaAnalysis", true);
  if (result.phase === "ready") asked.delete(place);
  paintUnlocks();
}

let bound = false;
export function bindUnlocks(doc = globalThis.document) {
  if (bound || !doc) return;
  bound = true;
  doc.addEventListener("click", (event) => {
    const act = event.target.closest?.("[data-unlock-act]");
    const slot = act?.closest("[data-unlock-place]");
    if (!slot) return;
    const place = slot.dataset.unlockPlace;
    if (act.dataset.unlockAct === "dismiss") dismissUnlock(place);
    else void unlock(place);
  });
  subscribeDownloads(() => paintUnlocks(doc));
  paintUnlocks(doc);
}
