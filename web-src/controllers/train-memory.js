import { boards } from "../core/state.js";
import { createClock, lerp, stillMotion } from "../views/shared/stage.js";

// Train with nothing to drill yet: the board slowly forgets its pieces, and a
// pointer passing over one brings it back. Each recall lasts longer than the
// one before, until the piece stays.

const FORGOTTEN = 0.06;
let clock = null, stop = null, men = new Map(), pointer = null;

function wipe() {
  for (const square of men.keys()) {
    const piece = boards.train.squares.get(square)?.querySelector(".piece");
    if (piece) piece.style.opacity = piece.style.scale = "";
  }
  men = new Map();
}

export function showTrainMemory(on) {
  const board = boards.train?.board;
  if (!board || on === !!stop || (on && stillMotion())) return;
  if (!on) {
    stop();
    stop = pointer = null;
    return wipe();
  }
  if (!clock) {
    clock = createClock(board);
    const place = (event) => {
      const box = board.getBoundingClientRect();
      pointer = { x: ((event.clientX - box.left) / box.width) * 8 - 0.5, y: ((event.clientY - box.top) / box.height) * 8 - 0.5 };
    };
    board.addEventListener("pointermove", place);
    board.addEventListener("pointerdown", place);
    board.addEventListener("pointerleave", () => { pointer = null; });
  }
  let last = null;
  stop = clock.every((now) => {
    if (stillMotion()) return showTrainMemory(false);
    const passed = now - (last ?? now);
    last = now;
    const turned = boards.train.orientation === "black";
    [...boards.train.squares].forEach(([square, el], i) => {
      const piece = el.querySelector(".piece");
      if (!piece) return void men.delete(square);
      // Each goes in its own time.
      if (!men.has(square)) men.set(square, { age: 0, lasts: 3200 + ((i * 7919) % 6200), seen: 1, pop: 0 });
      const man = men.get(square);
      man.age += passed;
      const near = pointer && Math.hypot(pointer.x - (turned ? 7 - (i % 8) : i % 8), pointer.y - (turned ? 7 - Math.floor(i / 8) : Math.floor(i / 8))) < 1.15;
      if (near && man.seen < 0.99) {
        if (man.age > 1200 && man.seen < 0.7) { man.lasts *= 2.4; man.pop = 1; }
        man.age = 0;
      }
      const kept = man.lasts > 60000 ? 1 : Math.max(FORGOTTEN, Math.min(1, 1.25 * Math.exp(-((man.age / man.lasts) ** 2))));
      man.seen = kept > man.seen ? lerp(man.seen, kept, 1 - Math.exp(-passed / 90)) : kept;
      man.pop *= Math.exp(-passed / 160);
      piece.style.opacity = man.seen.toFixed(3);
      piece.style.scale = (1 + man.pop * 0.12).toFixed(3);
    });
    return true;
  });
}
