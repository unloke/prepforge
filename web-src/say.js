// For a screen reader: what the page shows by moving something, or by putting a
// card away. One polite line at the end of the page (index.html #spoken).
export function say(text) {
  const el = globalThis.document?.getElementById?.("spoken");
  if (el) el.textContent = text || "";
}
