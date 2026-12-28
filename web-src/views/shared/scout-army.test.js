// Whatever interrupts Scout's first screen, and whenever, every man goes on from
// where it is drawn: nothing jumps, and nothing is left behind. Drives the real
// board and the real show over a small DOM, in steps of 2 ms.
import { Chess } from "chess.js";
import { beforeAll, describe, expect, it, vi } from "vitest";

const world = { at: 0, frames: [], due: [], men: null, away: false, rand: Math.random };
vi.mock("../../core/sound.js", () => ({ playSound: () => {} }));
vi.mock("./scout-men.js", async (load) => { const real = await load(); return { ...real, createMen: (deps) => (world.men = real.createMen(deps)) }; });
// An engine that finds something about every move, after a while.
vi.mock("./sparring.js", () => ({
  weigh: (fen) => new Promise((resolve) => {
    const moves = new Chess(fen).moves({ verbose: true }).map(({ lan }) => ({ uci: lan, score: -3 * world.rand() })).sort((a, b) => b.score - a.score);
    world.due.push([world.at + (world.rand() < 0.2 ? 1500 : 60) * world.rand(), () => resolve(moves.slice(0, 8))]);
  }),
}));

// ----- A small DOM ------------------------------------------------------------

const SIDE = 400;
class Node_ {
  constructor(tag) {
    const classes = new Set();
    Object.assign(this, { tag, children: [], parentElement: null, dataset: {}, attributes: {}, heard: [] });
    this.style = { setProperty(key, value) { this[key] = value; }, getPropertyValue(key) { return this[key] || ""; } };
    this.classList = { add: (...names) => names.forEach((name) => classes.add(name)), remove: (...names) => names.forEach((name) => classes.delete(name)), contains: (name) => classes.has(name), toggle: (name, on = !classes.has(name)) => { if (on) classes.add(name); else classes.delete(name); } };
  }
  get className() { return ""; }
  set className(names) { this.classList.add(...String(names).split(/\s+/).filter(Boolean)); }
  get lastChild() { return this.children.at(-1) || null; }
  get firstChild() { return this.children[0] || null; }
  get clientWidth() { return world.away ? 0 : SIDE; }
  set innerHTML(markup) { this.children = []; this.insertAdjacentHTML("beforeend", markup); }
  setAttribute(name, value) { if (name === "class") this.className = value; this.attributes[name] = String(value); }
  append(child) { child.remove(); child.parentElement = this; this.children.push(child); }
  appendChild(child) { if (child.tag === "#fragment") [...child.children].forEach((one) => this.append(one)); else this.append(child); return child; }
  after(node) { this.parentElement.append(node); }
  before(node) { this.parentElement.append(node); }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((one) => one !== this); this.parentElement = null; }
  replaceChildren() { this.children = []; }
  insertAdjacentHTML(_, markup) {
    let at = this;
    for (const [, shuts, tag, rest, self] of String(markup).matchAll(/<(\/?)([\w-]+)([^>]*?)(\/?)>/g)) {
      if (shuts) { at = at.parentElement; continue; }
      const el = new Node_(tag);
      for (const [, name, value] of rest.matchAll(/([\w-]+)="([^"]*)"/g)) el.setAttribute(name, value);
      at.append(el);
      if (!self) at = el;
    }
  }
  matches(selector) {
    const [, tag, names, not] = /^([\w-]*)((?:\.[\w-]+)*)(?::not\(\.([\w-]+)\))?$/.exec(selector);
    return (!tag || tag === this.tag) && names.split(".").filter(Boolean).every((name) => this.classList.contains(name)) && !(not && this.classList.contains(not));
  }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  querySelectorAll(selector) {
    const parts = selector.split(" "), own = parts.pop();
    return this.children.flatMap((child) => [...(child.matches(own) && (!parts.length || child.parentElement?.closest(parts.join(" "))) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  cloneNode() { return new Node_(this.tag); }
  contains(node) { return !!node && (node === this || this.contains(node.parentElement)); }
  getBoundingClientRect() { return this.closest(".taken") ? { left: 300, top: 410, width: 24, height: 24 } : { left: 0, top: 0, width: this.clientWidth, height: this.clientWidth }; }
  addEventListener(type, fn, options) { this.heard.push({ type, fn, capture: options === true || !!options?.capture, once: !!options?.once }); }
  removeEventListener(type, fn) { this.heard = this.heard.filter((it) => it.fn !== fn); }
  hear(event, capture) { for (const it of [...this.heard]) if (it.type === event.type && it.capture === capture) { if (it.once) this.removeEventListener(it.type, it.fn); it.fn(event); } }
  focus() {}
  blur() {}
}
function dispatch(target, type, init = {}) {
  let stopped = false;
  const path = [];
  for (let el = target; el; el = el.parentElement) path.push(el);
  path.push(document, window);
  const event = { type, target, button: 0, detail: 1, pointerId: 1, isPrimary: true, pointerType: "mouse", preventDefault() {}, stopPropagation() { stopped = true; }, ...init };
  for (const [el, capture] of [...[...path].reverse().map((it) => [it, true]), ...path.map((it) => [it, false])]) if (!stopped) el.hear(event, capture);
}

let mountShow, createBoardController, ui, info;
beforeAll(async () => {
  const doc = new Node_("document");
  Object.assign(doc, { documentElement: new Node_("html"), body: new Node_("body"), activeElement: null, byId: {}, createElement: (tag) => new Node_(tag), createElementNS: (_, tag) => new Node_(tag), createDocumentFragment: () => new Node_("#fragment"), getElementById(id) { return this.byId[id]; }, elementFromPoint: () => null });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", Object.assign(new Node_("window"), { setTimeout: (fn, ms) => { world.due.push([world.at + ms, fn]); }, clearTimeout() {} }));
  vi.stubGlobal("requestAnimationFrame", (fn) => world.frames.push(fn));
  vi.stubGlobal("cancelAnimationFrame", (id) => { world.frames[id - 1] = () => {}; });
  vi.stubGlobal("getComputedStyle", (el) => ({ opacity: el.style.opacity || "1" }));
  vi.stubGlobal("IntersectionObserver", class { constructor(tell) { this.tell = tell; } observe() { this.tell([{ isIntersecting: true }]); } });
  vi.spyOn(performance, "now").mockImplementation(() => world.at);
  ({ mountShow } = await import("./scout-army.js"));
  ({ createBoardController } = await import("../../board/board-controller.js"));
  ui = await import("../../board/ui.js");
  info = await import("../../chess-local.js");
});

async function frame(ms = 2) {
  world.at += ms;
  for (const it of world.due.filter(([at]) => at <= world.at)) { world.due.splice(world.due.indexOf(it), 1); it[1](); }
  for (const fn of world.frames.splice(0)) fn(world.at);
  for (let i = 0; i < 12; i++) await null;
}

async function mount(seed) {
  let state = seed;
  world.rand = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  Object.assign(world, { frames: [], due: [], away: false });
  const { createClock } = await import("./stage.js"), host = new Node_("div"), stack = new Node_("div"), grid = new Node_("div"), overlay = new Node_("svg"), line = new Node_("div");
  line.insertAdjacentHTML("beforeend", '<span class="first-turns"></span>');
  document.body.children = [];
  document.body.append(host);
  host.append(stack); host.append(line); stack.append(grid); stack.append(overlay);
  document.byId = { board: grid, marks: overlay };
  let show = null;
  const Board = createBoardController({
    pref: (name) => ["legalMoves", "lastMoveHighlight"].includes(name), renderAnnotations: () => {}, files: [..."abcdefgh"], playSound: () => {}, isPromotionMove: () => false, resolveBoardMove: () => {},
    legalMoveFor: (from, to, moves) => moves.find((move) => move.startsWith(from + to)) || null, legalTargetsFrom: (from, moves) => moves.filter((move) => move.startsWith(from)).map((move) => move.slice(2, 4)),
    pieceSvg: ui.pieceSvg, parseFenBoard: ui.parseFenBoard, pieceLabel: ui.pieceLabel,
  });
  const board = new Board({ boardId: "board", overlayId: "marks", onMove: (uci) => show?.play(uci) });
  board.setPosition({ fen: new Chess().fen(), legalMoves: info.localBoardInfo(new Chess().fen()).legal_moves });
  show = mountShow({ host, board, line, stack, clock: createClock(grid), tell: () => {} });
  return { board, show, stack, grid };
}

// Where each man is drawn, read off the page: { x, y, size, fade }.
function drawn({ board }) {
  return new Map(world.men.all().map((man) => {
    const held = world.men.held() === man, el = held ? board.ghost.querySelector(".piece") : board.squares.get(man.square).querySelector(".piece");
    const [, dx = 0, dy = 0] = /^translate\((-?[\d.]+)px, (-?[\d.]+)px/.exec(el.style.transform || "") || [], [, , tall = 1] = /scale\((-?[\d.]+), (-?[\d.]+)/.exec(el.style.transform || "") || [], unit = SIDE / 8;
    const [, gx, gy] = held ? /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(board.ghost.style.transform) : [0, man.home.x * unit, man.home.y * unit];
    return [man, { x: (Number(gx) + Number(dx)) / unit, y: (Number(gy) + Number(dy)) / unit, size: tall * (held ? 1 : 0.86), fade: Number(el.style.opacity || 1), home: man.home, held }];
  }));
}

describe("Scout's first screen, interrupted at any moment", () => {
  it.each(Array.from({ length: 30 }, (_, i) => i + 1))("never jumps and leaves nothing behind (%i)", async (seed) => {
    const page = await mount(seed), { board, show, stack, grid } = page, rnd = (n) => Math.floor(world.rand() * n), faults = [], done = [];
    let before = drawn(page), down = null, pointer = { x: 200, y: 200 }, moved = 0, cracks = new Map();
    const send = (type, init = {}) => dispatch(type === "pointerdown" ? board.squares.get("abcdefgh"[Math.floor(pointer.x / 50)] + (8 - Math.floor(pointer.y / 50))) || grid : grid, type, { clientX: pointer.x, clientY: pointer.y, pointerType: seed % 2 ? "mouse" : "touch", ...init });
    const goTo = (x, y) => { moved += Math.hypot(x - pointer.x, y - pointer.y) / 50; pointer = { x, y }; send("pointermove"); };
    const over = (square) => goTo("abcdefgh".indexOf(square[0]) * 50 + 5 + rnd(40), (8 - square[1]) * 50 + 5 + rnd(40));
    const legal = () => board.legalMoves[rnd(board.legalMoves.length)];
    const acts = {
      grab() { if (down) return; const uci = legal(); if (uci) { over(uci.slice(0, 2)); send("pointerdown"); down = uci; } },
      carry() { if (down) over(rnd(3) ? (board.legalMoves.filter((uci) => uci.startsWith(down.slice(0, 2)))[0] || down).slice(2, 4) : "abcdefgh"[rnd(8)] + (1 + rnd(8))); },
      drop() { if (!down) return; if (rnd(4)) over(down.slice(2, 4)); send("pointerup"); down = null; },
      outside() { if (down && !rnd(3)) { goTo(460, 470); send("pointerleave"); send("pointerup"); down = null; } },
      tap() { if (down) return; const uci = legal(); if (!uci) { over("d5"); send("pointerdown"); send("pointerup"); return; } for (const square of [uci.slice(0, 2), uci.slice(2, 4)]) { over(square); send("pointerdown"); send("pointerup"); } if (!rnd(4)) { send("pointerdown"); send("pointerup"); } },
      stray() { if (down) return; const man = world.men.all().find((it) => !it.black && Math.hypot(it.x.at, it.y.at) > 0.5); if (!man) return; const { x, y } = world.men.spotOf(man); goTo(x * 50, y * 50); if (pointer.x > 0 && pointer.x < 400 && pointer.y > 0 && pointer.y < 400) { send("pointerdown"); down = man.square + "a1"; } },
      finger() { send("pointerdown", { pointerId: 2, isPrimary: false }); send("pointermove", { pointerId: 2, isPrimary: false, clientX: 10, clientY: 10 }); send("pointerup", { pointerId: 2, isPrimary: false }); },
      blur() { if (!rnd(3)) { window.hear({ type: "blur" }, false); down = null; } },
      leave() { world.away = true; },
      undo() { if (!rnd(3)) show.undo(); },
      again() { if (!rnd(8)) show.again(); },
    };
    const watch = (label) => {
      const now = drawn(page);
      for (const [man, spot] of now) {
        const last = before.get(man);
        if (!last) continue;
        // As far as a spring may take it in 2 ms, and the pointer with it.
        const far = Math.hypot(spot.x - last.x, spot.y - last.y), room = 0.06 + 0.03 * (1 + Math.max(Math.hypot(last.x - spot.home.x, last.y - spot.home.y), Math.hypot(spot.x - spot.home.x, spot.y - spot.home.y))) + (spot.held || last.held ? moved * 1.01 : 0);
        if (far > room) faults.push(`${label}: ${man.piece} ${man.square} went ${far.toFixed(2)}, of ${room.toFixed(2)}, held ${last.held}/${spot.held}`);
        if (Math.abs(spot.size - last.size) > 0.06) faults.push(`${label}: ${man.piece} ${man.square} size ${last.size} to ${spot.size}`);
        if (Math.abs(spot.fade - last.fade) > 0.06) faults.push(`${label}: ${man.piece} ${man.square} fade ${last.fade} to ${spot.fade}`);
      }
      const open = new Map(stack.querySelectorAll(".crack").map((el) => [el, (el.attributes.d || "").length]));
      for (const [el, long] of cracks) if (long && !open.has(el)) faults.push(`${label}: a crack went out`);
      [before, cracks, moved] = [now, open, 0];
    };
    // Every other time the show runs on by itself for a while before anyone comes.
    for (let i = 0, wait = seed % 2 ? 900 + rnd(2200) : 0; i < wait; i += 2) { await frame(); watch("alone"); }
    for (let i = 0; i < 90; i++) {
      const name = Object.keys(acts)[rnd(Object.keys(acts).length)];
      if (!(name === "undo" && board.fen === new Chess().fen())) { acts[name](); done.push(name); }
      for (let k = rnd(5) ? rnd(90) : rnd(500); k >= 0; k--) { await frame(); watch(`${i} ${done.slice(-3).join(" ")}`); world.away = false; }
    }
    expect(faults.slice(0, 12)).toEqual([]);

    if (down) send("pointerup");
    show.again();
    for (let i = 0; i < 2200; i++) await frame();
    expect(board.fen).toBe(new Chess().fen());
    expect(world.men.all()).toHaveLength(32);
    for (const { x, y, size, fade, home } of drawn(page).values()) expect([x, y, size, fade]).toEqual([home.x, home.y, 0.86, 1]);
    expect(board.ghost).toBeNull();
    for (const left of [".is-on", ".crack", ".legal", ".selected", ".is-aloft", ".is-lifted", ".dragging", ".leaving-men .piece"]) expect([left, stack.querySelectorAll(left).length]).toEqual([left, 0]);
  }, 60000);
});
