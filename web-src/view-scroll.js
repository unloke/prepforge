// A page change starts with the page's first row, not wherever the last one
// was scrolled to. Views keep their scroll offset only while their page is in
// the layout; Settings is shorter than Games, so leaving Games at 1500px made
// the next page open at the browser's clamped offset with its header
// off-screen. A bar that fits the screen already sits at 0, so a top click
// keeps the page still.
const leftAt = new Map();
const scroller = (doc) => doc && (doc.scrollingElement || doc.documentElement);

// Back returns to a page as it was left: its offset is kept when it goes, and
// only the browser's own Back or Forward asks for it.
export function keepViewScroll(view, target = globalThis) {
  const top = scroller(target.document);
  if (top) leftAt.set(view, Number(top.scrollTop) || 0);
}
export function restoreViewScroll(view, isShown, target = globalThis) {
  // A frame later: the browser's own restore only knows the top we scrolled to on leaving.
  if (leftAt.get(view)) target.requestAnimationFrame(() => { if (isShown()) scroller(target.document).scrollTop = leftAt.get(view); });
}

export function resetViewScroll(target = globalThis) {
  const top = scroller(target.document);
  if (!top) return 0;
  const offset = Number(top.scrollTop) || 0;
  if (offset) top.scrollTop = 0;
  return offset;
}
