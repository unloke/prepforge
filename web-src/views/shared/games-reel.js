import "./games-reel.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { playSound } from "../../core/sound.js";
import { createFinale } from "./finale.js";
import { boardTranslate, menOf, spotAt } from "./men.js";
import { centerOf } from "./position-marks.js";
import { inOut, lerp, out, stillMotion, svgEl } from "./stage.js";

// Games' first screen: a whole game to hold. It plays by itself; drag over the
// board or the reel under it and every piece follows, forward or back. A
// captured piece flies to the moment it fell. After mate they all walk home.

const GAMES = [
  ["Opera Game", "Morphy, 1858", "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#"],
  ["Immortal Game", "Anderssen, 1851", "e4 e5 f4 exf4 Bc4 Qh4+ Kf1 b5 Bxb5 Nf6 Nf3 Qh6 d3 Nh5 Nh4 Qg5 Nf5 c6 g4 Nf6 Rg1 cxb5 h4 Qg6 h5 Qg5 Qf3 Ng8 Bxf4 Qf6 Nc3 Bc5 Nd5 Qxb2 Bd6 Bxg1 e5 Qxa1+ Ke2 Na6 Nxg7+ Kd8 Qf6+ Nxf6 Be7#"],
  ["Evergreen Game", "Anderssen, 1852", "e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O d3 Qb3 Qf6 e5 Qg6 Re1 Nge7 Ba3 b5 Qxb5 Rb8 Qa4 Bb6 Nbd2 Bb7 Ne4 Qf5 Bxd3 Qh5 Nf6+ gxf6 exf6 Rg8 Rad1 Qxf3 Rxe7+ Nxe7 Qxd7+ Kxd7 Bf5+ Ke8 Bd7+ Kf8 Bxe7#"],
];
const STEP_MS = 620;
const FALL = 4; // steps from the last move until everyone walks home
const HOME_MS = 1500;

export function mountShow({ board, clock, stack, line, title }) {
  const paths = svgEl("svg", { class: "reel-path", viewBox: "0 0 8 8", "aria-hidden": "true" });
  const layer = document.createElement("div");
  layer.className = "reel-men";
  stack.classList.add("is-reel");
  stack.append(paths, layer);
  line.insertAdjacentHTML("beforebegin", html`<div class="reel"><input type="range" min="0" step="0.01" aria-label="Move" /></div>`);
  line.insertAdjacentHTML("beforeend", html`<span class="reel-by"></span>`);
  const reel = line.previousElementSibling, slider = reel.querySelector("input"), by = line.querySelector(".reel-by");
  let at = 0, game, length, time = 0, shown = -1, held = 700, home = 0, grip = null, focus = null, slots = null, net = null;
  const finale = createFinale({ board, clock });

  function load() {
    const [name, who, moves] = GAMES[at];
    game = menOf(moves);
    length = game.fens.length - 1;
    title(name);
    by.textContent = who;
    slider.max = String(length);
    layer.innerHTML = html`${game.men.map(({ piece }) => html`<span class="reel-man">${pieceSvg(piece)}</span>`)}`;
    game.men.forEach((man, i) => { man.el = layer.children[i]; });
    finale.clear();
    net = game.king && finale.netFor(game.chess);
    time = home = 0;
    shown = -1;
  }

  // The reel under the board, in squares.
  function measure() {
    const box = layer.getBoundingClientRect(), strip = reel.getBoundingClientRect(), square = box.width / 8;
    if (!square) return;
    slots = { x: (strip.left - box.left) / square, y: (strip.top - box.top) / square, w: strip.width / square, h: strip.height / square };
    paint();
  }

  function paint() {
    const ply = Math.min(length, Math.ceil(time)), playing = Math.min(length, time);
    if (ply !== shown) {
      board.setPosition({ fen: game.fens[ply], lastMove: home ? null : game.lasts[ply], back: true });
      shown = ply;
    }
    game.men.forEach((man, i) => {
      const spot = spotAt(man, time), white = man.piece < "a";
      let { x, y } = spot, size = 1, turn = 0;
      if (spot.fallen && slots) {
        const k = inOut(spot.fallen), lift = Math.sin(Math.PI * k) * 0.5;
        const slot = { x: slots.x + slots.w * Math.min(0.985, (man.fell + 1) / length), y: slots.y + slots.h * (white ? 0.29 : 0.71) };
        x = lerp(x, slot.x, k);
        y = lerp(y, slot.y, k) - lift;
        size = lerp(1, slots.h * 0.68, k);
        turn = (white ? -1 : 1) * 24 * Math.sin(Math.PI * k);
      }
      if (man === game.king) turn = 82 * out(Math.max(0, Math.min(1, (time - length - 1.5) / 0.7)));
      if (home) {
        const to = centerOf(man.start), k = inOut(Math.max(0, Math.min(1, home * 1.35 - (i % 8) * 0.05)));
        x = lerp(x, to.x, k);
        y = lerp(y, to.y, k);
        size = lerp(size, 1, k);
        turn *= 1 - k;
      }
      man.el.style.transform = `${boardTranslate(x, y)} scale(${size}) rotate(${turn}deg)`;
      man.el.style.zIndex = spot.moving || (spot.fallen && spot.fallen < 1) ? 2 : 1;
      man.el.style.opacity = focus && focus !== man ? 0.3 : 1;
    });
    net?.(home ? 0 : (time - length) / 1.5);
    slider.value = String(playing);
    reel.style.setProperty("--at", home ? 1 - inOut(home) : playing / length);
  }

  // One piece's journey, as one line.
  let trail;
  function trace(man) {
    if (man === focus) return;
    const previous = trail;
    trail = null;
    focus = man;
    if (previous) {
      if (stillMotion()) previous.remove();
      else previous.animate({ opacity: 0 }, { duration: 140, fill: "forwards" }).onfinish = () => previous.remove();
    }
    if (man) {
      trail = svgEl("g", {}, paths);
      if (!stillMotion()) trail.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
      const spots = [man.start, ...man.stops.map(({ square }) => square)].map(centerOf);
      svgEl("polyline", { points: spots.map(({ x, y }) => `${x},${y}`).join(" ") }, trail);
      for (const { x, y } of spots) svgEl("circle", { cx: x, cy: y, r: 0.08 }, trail);
    }
    paint();
  }

  // In the visitor's hand every move is heard.
  const seek = (next) => {
    const before = Math.floor(Math.min(length, time) + 0.4);
    time = Math.max(0, Math.min(length, next));
    home = 0;
    held = time === length ? 200 : 1500;
    const ply = Math.floor(time + 0.4);
    if (ply !== before && ply) playSound(game.men.some(({ fell }) => fell === ply - 1) ? "capture" : "move");
    trace(null);
    paint();
  };
  slider.addEventListener("input", () => seek(Number(slider.value)));
  board.board.addEventListener("pointerdown", (event) => { grip = { x: event.clientX, time: Math.min(length, time) }; });
  for (const name of ["pointerup", "pointercancel"]) addEventListener(name, () => { grip = null; });
  board.board.addEventListener("pointermove", (event) => {
    if (grip && event.buttons) {
      const moved = event.clientX - grip.x;
      if (Math.abs(moved) > 4) seek(grip.time + (moved / stack.clientWidth) * length);
      return;
    }
    const square = event.target.closest?.("[data-square]")?.dataset.square;
    if (event.pointerType === "touch" || home || !square) return;
    const spot = centerOf(square);
    trace(game.men.find((man) => {
      const now = spotAt(man, time);
      return !now.fallen && Math.hypot(now.x - spot.x, now.y - spot.y) < 0.5;
    }) || null);
  });
  board.board.addEventListener("pointerleave", () => trace(null));

  load();
  if (stillMotion()) time = length + FALL;
  let last = null, running = false;
  const step = (now) => {
    // Reduced motion: nothing moves, so nothing ticks.
    if (stillMotion()) return running = false;
    const passed = now - (last ?? now);
    last = now;
    if (grip || focus) return true;
    if (held > 0) { held -= passed; return true; }
    if (home) {
      home += passed / HOME_MS;
      if (home >= 1) {
        at = (at + 1) % GAMES.length;
        load();
        held = 900;
      }
    } else {
      time = Math.min(length + FALL, time + passed / STEP_MS);
      if (time === length + FALL) { home = 0.001; shown = -1; held = 1200; }
    }
    paint();
    return true;
  };
  // Asked again whenever the board gets its size back, so the setting can change meanwhile.
  function run() {
    if (running || stillMotion()) return;
    running = true;
    last = null;
    clock.every(step);
  }
  const sized = new ResizeObserver(() => { measure(); run(); });
  sized.observe(stack);
  sized.observe(reel);
  measure();
  return { play() {} };
}
