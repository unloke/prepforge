// Listens on the window until the returned function is called.
export function follow(handlers) {
  const pairs = Object.entries(handlers);
  pairs.forEach(([type, fn]) => window.addEventListener(type, fn));
  return () => pairs.forEach(([type, fn]) => window.removeEventListener(type, fn));
}

// No browser menu for this press of the right button, wherever it is let go.
export function withoutMenu() {
  const press = new AbortController(), once = { once: true, capture: true, signal: press.signal };
  window.addEventListener("contextmenu", (event) => event.preventDefault(), once);
  window.addEventListener("pointerdown", () => press.abort(), once); // the next press has its own
}
