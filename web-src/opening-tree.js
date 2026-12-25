import { createClock, inOut, out, ribbon, stillMotion, svgEl } from "./views/shared/stage.js";

// The openings as boughs of one tree. The trunk is the board's edge; each bough
// is as thick as the number of openings beyond it, and ends in their buds. A
// new position grows new boughs, and the tree sways when a pointer brushes it.

export function createOpeningTree(host) {
  let clock = null, boughs = [], stop = null, wind = null, root = null, down = false, size = null, repaint = null;
  // The boughs reach to where the names stand: a new list size grows them again,
  // a name that changed width (its font arrived) only moves its twigs.
  const resized = new ResizeObserver(() => requestAnimationFrame(() => { // drawing inside the observer would loop it
    const list = host.querySelector(".start-list");
    if (list && sizeOf(list) !== size) repaint();
    else for (const bough of boughs) if (bough.grown) draw(bough, 1);
  }));
  const sizeOf = (list) => `${list.offsetWidth} ${list.offsetHeight}`;

  const draw = (bough, k) => {
    const { name, tip, path, buds, thick } = bough, y = tip.y + bough.sway;
    // Leaves the trunk straight out and arrives the same way.
    const run = (from, to, t) => { const j = 1 - t; return j ** 3 * from + 3 * j * j * t * (from + (to - from) * 0.55) + 3 * j * t * t * (from + (to - from) * 0.45) + t ** 3 * to; };
    const turn = (from, to, t) => { const j = 1 - t; return (j ** 3 + 3 * j * j * t) * from + (3 * j * t * t + t ** 3) * to; };
    const points = Array.from({ length: 25 }, (_, i) => {
      const t = (i / 24) * k;
      return down ? [turn(root.x, tip.x, t), run(root.y, y, t)] : [run(root.x, tip.x, t), turn(root.y, y, t)];
    });
    path.setAttribute("d", k > 0.03 ? ribbon(points, (n) => thick + (1.6 - thick) * (n * k) ** 0.55) : "");
    buds.setAttribute("transform", `translate(${name.offsetLeft + name.offsetWidth + 10} ${y}) rotate(${bough.sway * 1.6}) scale(${Math.max(0, out(Math.max(0, k * 3 - 2)))})`);
    bough.tip.el.setAttribute("transform", `translate(${tip.x} ${y}) scale(${Math.max(0, k * 4 - 3)})`);
    bough.name.style.transform = `translateY(${bough.sway.toFixed(2)}px)`;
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
    const push = wind && !down && !stillMotion() ? Math.max(-14, Math.min(14, now.y - wind.y)) : 0;
    wind = now;
    if (!push) return;
    for (const bough of boughs) {
      const box = bough.name.parentElement.getBoundingClientRect();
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
    for (const el of [list, ...list.querySelectorAll(".start-name")]) resized.observe(el);
    list.querySelector(".start-tree")?.remove();
    if (!list.getClientRects().length) return;
    // On a phone the openings are a row under the board: the tree grows down,
    // and its boughs bend as the row is swiped.
    down = getComputedStyle(list).flexDirection === "row";
    clock ||= createClock(host.closest(".study")); // stacked, the boxes between them are gone
    const before = boughs;
    const svg = svgEl("svg", { class: "start-tree", "aria-hidden": "true" });
    list.prepend(svg);
    const plant = () => { root = down ? { x: list.scrollLeft + list.clientWidth / 2, y: 0 } : { x: -parseFloat(getComputedStyle(host).paddingInlineStart), y: list.offsetHeight / 2 }; };
    plant();
    list.onscroll = down ? () => { plant(); for (const bough of boughs) if (bough.grown) draw(bough, 1); } : null;
    const ends = [...list.querySelectorAll(".start-row")].map((el) => { const name = el.querySelector(".start-name"), move = el.querySelector(".start-move"); return move ? move.offsetLeft - name.offsetLeft - name.offsetWidth : Infinity; });
    const room = !down && Math.min(...ends) > 56; // twigs only where none meets a move label
    boughs = [...list.querySelectorAll(".start-row")].map((el, i) => {
      const name = el.querySelector(".start-name"), { lines = 0 } = rows[i]; // offsets, which the names' own entrance does not move
      const g = svgEl("g", { class: i === picked ? "is-picked" : "" }, svg);
      const bough = {
        name, sway: before[i]?.sway || 0, speed: 0, grown: !grow, thick: 2 + Math.min(9, lines * 1.5),
        tip: { ...(down ? { x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop - 7 } : { x: name.offsetLeft - 14, y: el.offsetTop + el.offsetHeight / 2 }), el: svgEl("circle", { r: i === picked ? 5 : 3.2, class: lines ? "bud" : "bud is-open" }, g) },
        path: svgEl("path", {}, g),
        buds: svgEl("g", {}, g),
      };
      const more = room ? Math.min(6, lines - 1) : 0;
      for (let n = 0; n < more; n++) {
        const a = more === 1 ? 0 : (n / (more - 1) - 0.5) * 1.5, far = 26 + 9 * Math.cos(n * 2.1 + i), x = Math.cos(a) * far, y = Math.sin(a) * far * 0.72;
        svgEl("path", { class: "twig", d: `M0 0Q${x * 0.55} ${y * 0.15} ${x} ${y}` }, bough.buds);
        svgEl("circle", { cx: x, cy: y, r: 2.6 }, bough.buds);
      }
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
