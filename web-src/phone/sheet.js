// The sheet under a phone board: its tab row is a handle. Dragged up (or the grab
// bar tapped) the sheet rises over the board for the whole list; dragged down
// it settles back under the board. The page itself never scrolls.
const PULL = 24;

export function bindSheet(view, row, grab) {
  if (!view || !row) return;
  const set = (raised) => view.classList.toggle("is-raised", raised);
  // The finger ends over the board, not the row, so the release is read on the window.
  row.addEventListener("pointerdown", (down) => {
    if (!down.isPrimary) return;
    const end = (up) => {
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
      if (up.type !== "pointerup") return;
      const dy = up.clientY - down.clientY;
      if (dy < -PULL) set(true);
      else if (dy > PULL) set(false);
    };
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  });
  grab?.addEventListener("click", () => set(!view.classList.contains("is-raised")));
}

const HOLD_MS = 450;

// A held finger opens a row's menu, as on iOS lists: Safari never fires
// `contextmenu` on touch, and where Android does, the first of the two wins.
// The tap that ends the hold picks nothing, wherever it lands: the menu is under the
// finger by then, and letting go used to press its first item.
function swallowRelease() {
  const stop = (event) => {
    if (!event.detail) return; // a key's click, not the finger's
    off();
    event.stopImmediatePropagation();
    event.preventDefault();
  };
  const off = () => { removeEventListener("click", stop, { capture: true }); removeEventListener("pointerdown", off, { capture: true }); };
  addEventListener("click", stop, { capture: true });
  addEventListener("pointerdown", off, { capture: true });
}

export function bindLongPress(el, open) {
  let timer = 0;
  let held = false;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  el.addEventListener("pointerdown", (event) => {
    held = false;
    cancel();
    if (event.pointerType !== "touch") return;
    const { clientX, clientY, pointerId, pointerType } = event;
    timer = setTimeout(() => { held = true; swallowRelease(); open({ type: "longpress", preventDefault() {}, currentTarget: el, clientX, clientY, pointerId, pointerType }); }, HOLD_MS);
  });
  for (const type of ["pointerup", "pointercancel"]) el.addEventListener(type, cancel);
  el.addEventListener("contextmenu", (event) => {
    if (!held && !timer) return;
    cancel();
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!held) { held = true; swallowRelease(); open(event); }
  }, true);
}
