export const LAST_BUILD_KEY = "prepforge.build_rep"; // the repertoire Build last opened
export const LAST_BUILD_SIDE_KEY = "prepforge.build_side";

export function readLayoutPref(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function writeLayoutPref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* blocked storage: not remembered */ }
}
