export const LAST_BUILD_KEY = "prepforge.build_rep"; // the repertoire Build last opened
export const LAST_BUILD_SIDE_KEY = "prepforge.build_side";

export function readLayoutPref(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function writeLayoutPref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* blocked storage: not remembered */ }
}

// Where the player last stood in each repertoire, as the moves that lead there
// (build-path.js), newest first.
const PLACES_KEY = "prepforge.build_places";
const PLACES_KEPT = 12;
function places() {
  try { return new Map(JSON.parse(readLayoutPref(PLACES_KEY)) || []); } catch { return new Map(); }
}
export const buildPlace = (repertoireId) => places().get(String(repertoireId)) || null;
export function rememberBuildPlace(repertoireId, path) {
  const id = String(repertoireId), kept = places();
  kept.delete(id);
  writeLayoutPref(PLACES_KEY, JSON.stringify([[id, path || ""], ...kept].slice(0, PLACES_KEPT)));
}

// The repertoire being started on the New screen: kept while this tab is open.
const START_DRAFT_KEY = "prepforge.start_draft";
export function startDraft() {
  try { return JSON.parse(sessionStorage.getItem(START_DRAFT_KEY)); } catch { return null; }
}
export function keepStartDraft(draft) {
  try {
    if (draft) sessionStorage.setItem(START_DRAFT_KEY, JSON.stringify(draft));
    else sessionStorage.removeItem(START_DRAFT_KEY);
  } catch { /* blocked storage: not remembered */ }
}
