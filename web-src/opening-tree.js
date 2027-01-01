import { createClock, inOut, out, ribbon, stillMotion, svgEl } from "./views/shared/stage.js";

// The openings as boughs of one tree. The trunk is the board's edge, and a bough is
// as thick as the number of openings beyond it. A new position grows new boughs, and
// the tree sways when a pointer brushes it. A phone lists the openings without one.

export function createOpeningTree(host) {
  let clock = null, boughs = [], stop = null, wind = null, root = null, size = null, repaint = null;
  // The boughs reach to where the names stand: a new list size grows them again.
  const resized = new ResizeObserver(() => requestAnimationFrame(() => { // drawing inside the observer would loop it
    const list = host.querySelector(".start-list");
    if (list && sizeOf(list) !== size) repaint();
    else for (const bough of boughs) if (bough.grown) draw(bough, 1);
  }));
  const sizeOf = (list) => `${list.offsetWidth} ${list.offsetHeight}`;

  const draw = (bough, k) => {
    const { tip, path, thick } = bough, y = tip.y + bough.sway;
    // Leaves the trunk straight out and arrives the same way.
    const run = (from, to, t) => { const j = 1 - t; return j ** 3 * from + 3 * j * j * t * (from + (to - from) * 0.55) + 3 * j * t * t * (from + (to - from) * 0.45) + t ** 3 * to; };
    const turn = (from, to, t) => { const j = 1 - t; return (j ** 3 + 3 * j * j * t) * from + (3 * j * t * t + t ** 3) * to; };
    const points = Array.from({ length: 25 }, (_, i) => {
      const t = (i / 24) * k;
      return [run(root.x, tip.x, t), turn(root.y, y, t)];
    });
    path.setAttribute("d", k > 0.03 ? ribbon(points, (n) => thick + (1.6 - thick) * (n * k) ** 0.55) : "");
    bough.tip.el.setAttribute("transform", `translate(${tip.x} ${y}) scale(${Math.max(0, k * 4 - 3)})`);
    bough.row.style.transform = `translateY(${bough.sway.toFixed(2)}px)`;
  };

  function sway() {
    stop ||= clock.every(() => {
      let moving = false;
      for (const bough of boughs) {
        bough.speed = (bough.speed - bough.sway * 0.045) * 0.93;
        bough.sway += bough.speed;
        moving ||= Math.abs(bough.speed) + Math.abs(bough.sway) > 0.05;
        if (!moving) bough.sway = 0;
        if (bough.grown) draw(bough, 1);
      }
      if (!moving) stop = null;
      return moving;
    });
  }

  function brush(event) {
    const now = { x: event.clientX, y: event.clientY };
    const push = wind && !stillMotion() ? Math.max(-14, Math.min(14, now.y - wind.y)) : 0;
    wind = now;
    if (!push || !boughs.length) return;
    for (const bough of boughs) {
      const box = bough.row.getBoundingClientRect();
      const near = Math.max(0, 1 - Math.abs(now.y - box.top - box.height / 2) / 70);
      bough.speed += push * near * 0.1;
    }
    sway();
  }
  host.addEventListener("pointermove", brush);
  host.addEventListener("pointerleave", () => { wind = null; });

  function paint(rows, picked, grow) {
    const list = host.querySelector(".start-list");
    resized.disconnect();
    if (!list) return;
    repaint = () => paint(rows, picked, false);
    size = sizeOf(list);
    resized.observe(list);
    list.querySelector(".start-tree")?.remove();
    if (!list.getClientRects().length || getComputedStyle(list).display === "grid") return void (boughs = []);
    clock ||= createClock(host.closest(".study")); // stacked, the boxes between them are gone
    const before = boughs;
    const svg = svgEl("svg", { class: "start-tree", "aria-hidden": "true" });
    list.prepend(svg);
    root = { x: -parseFloat(getComputedStyle(host).paddingInlineStart), y: list.offsetHeight / 2 };
    boughs = [...list.querySelectorAll(".start-row")].map((el, i) => {
      const name = el.querySelector(".start-name"); // offsets, which the names' own entrance does not move
      const g = svgEl("g", { class: i === picked ? "is-picked" : "" }, svg);
      const bough = {
        row: el, sway: before[i]?.sway || 0, speed: 0, grown: !grow, thick: 2 + Math.min(9, rows[i].lines * 1.5),
        tip: { x: name.offsetLeft - 14, y: el.offsetTop + el.offsetHeight / 2, el: svgEl("circle", { r: i === picked ? 5 : 3.2 }, g) },
        path: svgEl("path", {}, g),
      };
      draw(bough, grow ? 0 : 1);
      return bough;
    });
    const top = svg.querySelector(".is-picked");
    if (top) svg.append(top);
    if (!grow) return;
    const mine = boughs;
    mine.forEach((bough, i) => {
      void clock.wait(i * 45).then(() => clock.tween(520, (k) => { if (boughs === mine) draw(bough, k); }, { ease: inOut })).then(() => { bough.grown = true; });
    });
  }
  return { paint };
}
