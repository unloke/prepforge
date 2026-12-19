export function readLayoutPref(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function writeLayoutPref(key, value) {
  try { localStorage.setItem(key, value); } catch { /* blocked storage: not remembered */ }
}
