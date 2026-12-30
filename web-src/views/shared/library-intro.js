import "./library-intro.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { CREW, createActs, kick, spring } from "./library-intro-acts.js";
import { clamp, flatten, morphOf, pathOf, readMan } from "./library-intro-forms.js";
import { WAY_MS, createPaint } from "./library-intro-paint.js";
import { createRest } from "./library-intro-rest.js";
import { ADVANCE, COORDS, GLYPHS, LINES } from "./library-intro-shapes.js";
import { createClock, lerp, stillMotion } from "./stage.js";

// The Library's intro for a visitor: five lines, one for each page, and every letter
// a thing that can be touched. Each line has sixteen letters. Two of them are the two
// armies, two the thirty-two dark squares, one the sixteen coordinates, so in the end
// the whole text becomes a chessboard, with nothing over and nothing missing.
//
// A letter is a body on springs with a home to go to. What a line does under the hand
// (acts, below) only says where its letters should be now, so that anything can be cut
// short at any moment and carries on from where it stands. The way to the board is one
// number, `way`: it runs forward and back.

const VIEWS = ["build", "train", "games", "scout", "teams"];
const SPLIT = [9, 9, 8, 8, 9]; // where a line breaks on a phone
export const WHITE = "BPPRQBPPRPPPNPNK", BLACK = "RPPQBPPRPPPPNBNK"; // who each letter of "Build your opening" and "Read your opponent" is
const REACH = 1700, SURE = 0.5; // how far a scroll goes, in px, before it takes the visitor along, and where on the way that is
const TIGHT = 20; // thousandths of an em taken out between letters
const LETTERS = LINES.map(({ text }) => [...text].filter((ch) => ch !== " "));
const seeded = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

export function mountLibraryIntro(host, { board, title, titleAt = () => null, black = () => false, onCall = () => {}, onWay = () => {}, onBoard = () => {}, onLeave = () => {}, seed = 1 + Math.floor(Math.random() * 2e9) }) {
  const root = document.createElement("div");
  root.className = "intro";
  root.innerHTML = html`<h1 class="visually-hidden">${LINES.map(({ text }) => text).join(". ")}</h1><canvas aria-hidden="true"></canvas><button type="button" class="intro-go" data-testid="intro-go" aria-label="${title}"></button><span class="intro-title" aria-hidden="true">${title}<svg viewBox="0 0 24 24"><path d="M4 12h15M13 6l6 6-6 6"/></svg></span><span class="intro-name" aria-hidden="true"></span>`;
  host.append(root);
  const canvas = root.querySelector("canvas"), ctx = canvas.getContext("2d"), go = root.querySelector(".intro-go"), label = root.querySelector(".intro-title"), arrow = label.querySelector("svg"), named = root.querySelector(".intro-name");
  const clock = createClock(canvas), rand = seeded(seed);

  // ----- Shapes ---------------------------------------------------------------

  const glyphs = Object.fromEntries(Object.entries(GLYPHS).map(([ch, d]) => {
    const half = ADVANCE[ch] / 2, lines = flatten(d, (x, y) => [(x - half) / 1000, y / 1000]);
    return [ch, { lines, path: pathOf(lines), wide: ADVANCE[ch] / 1000 }];
  }));
  const men = Object.fromEntries([..."PNBRQKpnbrqk"].map((it) => [it, readMan(pieceSvg(it))]));
  const block = [[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]];

  // ----- The letters ----------------------------------------------------------

  const tokens = [], rows = [];
  const words = (l, i) => { let left = i, word = 0; for (const it of LINES[l].text.split(" ")) { if (left < it.length) break; left -= it.length; word++; } return word; };
  const lines = LINES.map((_, l) => LETTERS[l].map((ch, i) => {
    const piece = l === 0 ? WHITE[i] : l === 3 ? BLACK[i].toLowerCase() : null, coord = l === 4 ? "abcdefgh12345678"[i] : null;
    const other = piece ? men[piece].body : coord ? flatten(COORDS[coord], (x, y) => [(x - 280) / 1000, y / 1000]) : block;
    const t = { l, i, ch, word: words(l, i), shift: 0, glyph: glyphs[ch], piece, man: piece && men[piece], coord, morph: morphOf(glyphs[ch].lines, other), x: 0, y: 0, r: 0, s: 1, m: 0, z: 1, vx: 0, vy: 0, vr: 0, vs: 0, vm: 0, vz: 0, hx: 0, hy: 0, walk: 0, tint: 0, post: null, grab: null, face: 1, tile: false, roam: false, known: 0, back: 0, wait: 0, delay: 0, seed: rand() };
    tokens.push(t);
    return t;
  }));
  const goalsReady = () => {
    const byKind = (line, back, front) => {
      const spots = {}, put = (kind, files) => line.filter((t) => t.piece.toUpperCase() === kind).sort((a, b) => a.hx - b.hx).forEach((t, n) => { spots[t.i] = [files[n], kind === "P" ? front : back]; });
      for (const [kind, files] of [["P", [0, 1, 2, 3, 4, 5, 6, 7]], ["R", [0, 7]], ["N", [1, 6]], ["B", [2, 5]], ["Q", [3]], ["K", [4]]]) put(kind, files);
      for (const t of line) t.spot = spots[t.i];
    };
    byKind(lines[0], 7, 6);
    byKind(lines[3], 0, 1);
    [lines[1], lines[2]].forEach((line, half) => line.forEach((t, i) => { const y = half * 4 + (i >> 2); t.spot = [(i % 4) * 2 + (y % 2 ? 0 : 1), y]; }));
    lines[4].forEach((t, i) => { t.spot = i < 8 ? [i, 7] : [0, 15 - i]; });
    // Played from the other side, everybody goes to the opposite place; the coordinates stay at the edge.
    if (black()) for (const t of tokens) t.spot = t.coord ? (t.i < 8 ? [7 - t.i, 7] : [0, t.i - 8]) : t.spot.map((n) => 7 - n);
  };

  // ----- The hand -------------------------------------------------------------

  const ptr = { x: 0, y: 0, vx: 0, vy: 0, on: false, down: false, touch: false, line: -1, sx: 0, sy: 0, since: 0, at: 0, over: -1, came: 0, moved: 0 };
  const rowAt = (y) => rows.reduce((a, b) => (Math.abs(b.y - page.F * 0.32 - y) < Math.abs(a.y - page.F * 0.32 - y) ? b : a));

  // What the parts of the intro share: its size, the letters and the hand.
  const page = { W: 0, H: 0, F: 60, dpr: 1, grid: null, text: null, now: 0, ms: 16, way: 0, turn: { by: 0, spin: 1 }, tokens, lines, rows, ptr, rand, rowAt };
  const acts = createActs(page), [army, , snap, lens, crew] = acts, quiet = createRest(page, acts, named);
  const { draw, pose, paintLabel, readInks } = createPaint(page, { ctx, acts, label, arrow });

  // ----- Where everything stands ----------------------------------------------

  let seen = false;
  function layout() {
    const box = root.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    page.W = box.width; page.H = box.height;
    page.dpr = Math.min(2, devicePixelRatio || 1); // type this large gains nothing from a third
    canvas.width = Math.round(page.W * page.dpr);
    canvas.height = Math.round(page.H * page.dpr);
    const tall = page.W / page.H < 1, pad = tall ? Math.max(14, page.W * 0.045) : clamp(page.W * 0.04, 24, 72), foot = tall ? 74 : clamp(page.H * 0.12, 64, 104);
    rows.length = 0;
    lines.forEach((line, l) => {
      const gaps = [...LINES[l].text].map((ch, i) => (ch === " " ? null : i)).filter((i) => i !== null), at = line.map((_, i) => LINES[l].x[i] - gaps[i] * TIGHT);
      const cut = tall ? SPLIT[l] : 16;
      for (const [a, b] of tall ? [[0, cut], [cut, 16]] : [[0, 16]]) rows.push({ l, a, b, at: at.slice(a, b).map((x) => (x - at[a]) / 1000), wide: (at[b - 1] - at[a]) / 1000 + line[b - 1].glyph.wide });
    });
    const lead = tall ? 0.96 : 1.02, rest = tall ? 0.17 : 0;
    const high = rows.length * lead + 4 * rest;
    page.F = Math.min((page.W - pad * 2) / Math.max(...rows.map(({ wide }) => wide)), (page.H - foot - 16) / (high + 0.34), 190);
    let y = Math.max(8, (page.H - foot - (high + 0.3) * page.F) * 0.4) + page.F * 1.12, last = 0;
    for (const row of rows) {
      if (row.l !== last) y += rest * page.F;
      last = row.l;
      row.y = y;
      row.x0 = pad; row.x1 = pad + row.wide * page.F;
      for (let i = row.a; i < row.b; i++) {
        const t = lines[row.l][i];
        t.row = row;
        t.hx = pad + (row.at[i - row.a] + t.glyph.wide / 2) * page.F;
        t.hy = y;
        // A line of chessmen stands evenly, whatever the letters' widths.
        t.even = lerp(row.x0 + page.F * 0.28, row.x1 - page.F * 0.28, (i - row.a) / (row.b - row.a - 1)) - t.hx;
      }
      y += lead * page.F;
    }
    page.text = { x: pad, y: page.H - foot / 2 - (tall ? 6 : 8), size: tall ? clamp(page.W * 0.068, 22, 34) : clamp(page.H * 0.042, 22, 40) };
    const b = board.getBoundingClientRect(), size = b.width / 8;
    const rim = getComputedStyle(board.parentElement);
    page.grid = { x: b.left - box.left, y: b.top - box.top, w: b.width, size, rim: parseFloat(rim.borderTopWidth) || 0, color: rim.borderTopColor };
    const from = titleAt(), head = from?.getBoundingClientRect(), style = from && getComputedStyle(from);
    page.grid.title = head ? { x: head.left - box.left, y: head.top - box.top + head.height / 2, size: parseFloat(style.fontSize) } : { x: pad, y: 20, size: 30 };
    goalsReady();
    Object.assign(go.style, { left: `${page.text.x - 14}px`, top: `${page.text.y - 28}px`, height: "56px", width: `${label.offsetWidth / parseFloat(getComputedStyle(label).fontSize) * page.text.size + 28}px` });
    Object.assign(named.style, tall ? { top: `${page.text.y + 27}px`, left: `${pad}px`, right: "auto" } : { top: `${page.text.y}px`, left: "auto", right: `${pad}px` });
    paintLabel();
    return true;
  }

  // ----- Every frame ----------------------------------------------------------

  let toward = 0, arrived = false, pace = 0; // where `way` is going, and how fast
  let before = null, called = -1, restful = 0;
  function frame(t) {
    const ms = Math.min(48, t - (before ?? t));
    before = page.now = t;
    if (!seen) { readInks(); if (!layout()) return; seen = true; enter(); }
    page.ms = ms;
    if (scroll.on && page.now - scroll.last > 240) scroll.on = false;
    if (scroll.on) { followScroll(ms); onWay(page.way); paintLabel(); }
    else if (toward !== page.way) {
      // Turned round on the way, it slows down before it goes back.
      pace += (Math.sign(toward - page.way) - pace) * (1 - Math.exp(-ms / 110));
      page.way = clamp(page.way + pace * ms / WAY_MS, 0, 1);
      if (Math.abs(toward - page.way) < 0.002 || stillMotion()) page.way = toward;
      if (page.way === toward) pace = 0;
      onWay(page.way);
      paintLabel();
      if (page.way === 1 && !arrived) arrive();
    }
    if (arrived) return;
    ptr.vx *= Math.exp(-ms / 60); ptr.vy *= Math.exp(-ms / 60);
    const line = page.way > 0 ? -1 : ptr.down ? ptr.line : ptr.on && page.now - ptr.moved < 3000 ? rowAt(ptr.y).l : -1;
    if (line !== ptr.over) { ptr.over = line; ptr.came = page.now; }
    call(line >= 0 ? line : performer());
    for (const it of tokens) { it.tx = it.ty = it.tr = it.tm = 0; it.k = 150; it.d = 15; it.own = it.soft = it.held = false; }
    if (entering) entrance(ms);
    acts.forEach((act, l) => act.step(ms, line === l));
    if (!entering && !page.way && !ptr.down && !stillMotion()) quiet.step();
    quiet.walk(ms);
    // Whoever is carried through the text parts it.
    const carried = tokens.filter((t) => !t.roam && (t.piece < "a" && t.piece ? t.m > 0.5 : t.held) && Math.hypot(t.x, t.y) > page.F * 0.45);
    if (carried.length) for (const t of tokens) {
      if (t.free || t.own || t.l === carried[0].l) continue;
      let px = 0, py = 0;
      for (const it of carried) {
        const dx = t.hx - it.hx - it.x, dy = t.hy - it.hy - it.y, long = Math.hypot(dx * 1.1, dy), near = 1 - long / (page.F * 1.05);
        if (near > 0) { px += (dx || 1) / (long || 1) * near; py += (dy || 1) / (long || 1) * near; }
      }
      const long = Math.hypot(px, py);
      if (long) { const hard = Math.min(0.62, long * 0.75) * page.F / long; t.tx += px * hard; t.ty += py * hard; t.tr += px * hard / page.F * 0.5; }
    }
    let moving = 0;
    for (const it of tokens) {
      const wasUp = it.y < -page.F * 0.03, px = it.x, py = it.y;
      if (it.hidden) continue;
      if (!it.own) {
        spring(it, "x", "vx", it.tx, it.k, it.d, ms);
        spring(it, "y", "vy", it.ty, it.k, it.d, ms);
        spring(it, "r", "vr", it.tr, it.held ? 120 : 260, it.held ? 14 : 20, ms);
        // The line is solid ground: what comes down on it is squashed and bounces.
        if (!it.soft && !it.ty && wasUp && it.y > 0) { it.y = 0; kick(it, clamp(it.vy / page.F * 1.5, 0, 13)); it.vy *= -0.24; }
      }
      spring(it, "s", "vs", 1, 520, 17, ms); it.s = clamp(it.s, 0.45, 1.6);
      if (it.roam && !it.post && !it.grab && Math.hypot(it.x, it.y) < page.F * 0.3 && it.m < 0.05) it.roam = it.airy = false;
      if (it.piece || it.tile || it.m > 0) {
        if ((it.l === 0 || it.roam) && !it.tm && Math.hypot(it.x, it.y) > page.F * 0.5) it.tm = 1; // still out: a man until it is home
        spring(it, "m", "vm", it.tm, 330, 34, ms); it.m = clamp(it.m, 0, 1);
      }
      spring(it, "z", "vz", it.tz, 240, 26, ms);
      if (it.l === 1) it.tint = clamp(it.tint + (it.free || it.wait ? ms / 90 : -ms / 260), 0, 1);
      it.walk += Math.hypot(it.x - px, it.l === 0 && army.lead ? it.y - py : 0) / page.F * 5.2;
      moving += Math.abs(it.vx) + Math.abs(it.vy) + Math.abs(it.vs) * 8 + Math.abs(it.vr) * 8 + Math.abs(it.vm) * 8 + (it.m > 0.01 && it.m < 0.99 ? 1 : 0);
    }
    const busy = moving > 6 || page.way !== toward || page.way > 0 || lens.size > 0.01 || lens.dark > 0 || snap.chips.length || crew.hands.some((h) => !h.home) || [...snap.beams.values()].some((b) => b.broken || b.due || Math.abs(b.vsag) + Math.abs(b.sag) > 0.2);
    if (busy) restful = 0; else restful++;
    if (restful < 3) { draw(); if (lens.dark || page.way) paintLabel(); }
  }
  // The page a line belongs to is pointed out wherever pages are named.
  function call(line) { if (line !== called) { called = line; onCall(line < 0 ? null : VIEWS[line]); } }
  const performer = () => (entering ? entering.line : quiet.act && page.now < quiet.act.until ? quiet.act.l : -1);

  // ----- Coming in: each line arrives the way its page works --------------------

  let entering = null;
  function enter() {
    readInks();
    for (const t of tokens) t.trace = 0;
    if (stillMotion()) { for (const t of tokens) t.trace = 1; draw(); return; }
    entering = { at: page.now, line: 0, done: 0 };
    lines[0].forEach((t) => { t.x = -t.hx - page.F * (1 + (15 - t.i) * 0.55); t.m = 1; t.wait = page.now + 60; });
    lines[1].forEach((t) => { t.x = rand() * page.W - t.hx; t.y = rand() * page.H - t.hy; t.r = (rand() - 0.5) * 7; t.z = 0; t.hidden = true; t.wait = page.now + 420 + rand() * 260; t.goes = page.now + 900 + t.i * 48; });
    lines[2].forEach((t) => { t.y = -t.hy - page.F; t.hidden = true; });
    lens.wipe = 0;
    lines[4].forEach((t) => { t.x = page.W * 1.05; t.hidden = true; });
  }
  function entrance(ms) {
    const at = page.now - entering.at, e = entering;
    e.line = at < 1000 ? 0 : at < 1700 ? 1 : at < 2700 ? 2 : at < 4000 ? 3 : 4;
    for (const t of lines[0]) if (t.wait) { t.k = 26; t.d = 9.6; if (t.x > -page.F * 0.4) { t.wait = 0; } else t.tm = 1; }
    for (const t of lines[1]) if (t.wait) {
      if (page.now < t.wait) continue;
      t.hidden = false;
      if (page.now < t.goes) { t.own = true; t.x += (t.seed - 0.5) * 0.06 * ms; t.r += (t.seed - 0.5) * 0.004 * ms; t.vx = t.vy = 0; }
      else { t.k = 120; t.d = 17; t.r -= Math.round(t.r / (Math.PI * 2)) * Math.PI * 2; if (Math.hypot(t.x, t.y) < page.F * 0.06) { t.wait = 0; kick(t, 6); } }
    }
    if (at > 1500 && !(e.done & 1)) { e.done |= 1; for (const t of lines[2]) { t.hidden = false; t.y = -t.hy - page.F; t.vy = 0; } e.fall = page.now; }
    if (e.fall) {
      // The third line falls as one plank and breaks as it lands.
      const k = Math.min(1, (page.now - e.fall) / 330);
      if (k < 1) for (const t of lines[2]) { t.y = lerp(-t.hy - page.F * 0.4, 0, k * k); t.own = true; t.vy = 0; }
      else { e.fall = 0; for (const row of rows.filter(({ l }) => l === 2)) { const last = row.b === 16, beam = snap.of(row); beam.vsag = page.F * 9; if (last) { beam.at = lines[2][10].hx - page.F * 0.1; beam.due = page.now + 90; } } }
    }
    if (at > 2500 && !(e.done & 2)) {
      e.done |= 2;
      const mine = rows.filter(({ l }) => l === 3), up = page.F * 0.34;
      Object.assign(lens, { x: mine[0].x0 - page.F * 1.6, y: mine[0].y - up, size: 0.3, vx: 0, vy: 0 });
      lens.trip = mine.flatMap((row, n) => (n ? [[row.x0 - page.F * 1.2, row.y - up], [row.x1 + page.F * 0.9, row.y - up]] : [[row.x1 + page.F * 0.9, row.y - up]]));
      e.rows = mine;
    }
    if (e.done & 2) {
      const cur = e.rows.length > 1 && !e.second ? e.rows[0] : e.rows.at(-1);
      if (e.rows.length > 1 && !e.second && lens.trip?.length === 1) e.second = true;
      lens.wipe = lens.trip ? lens.x : 1e6;
      e.wipeRow = cur;
      if (!lens.trip) e.done |= 8;
    }
    if (at > 3500 && !(e.done & 4)) {
      e.done |= 4;
      crew.since = page.now; crew.until = page.now + 1500;
      crew.hands.forEach((h, n) => { const [a, b] = CREW[n], t = lines[4][(a + b) >> 1]; h.home = false; h.held = true; h.grip = 1; h.ink = 1; h.leave = 0; h.x = t.hx + page.W * 1.05; h.y = t.hy - page.F * 0.16; });
      for (const t of lines[4]) { t.hidden = false; }
    }
    if (at > 3500) for (const h of crew.hands) if (page.now < crew.until) for (const t of lines[4].slice(CREW[h.i][0], CREW[h.i][1] + 1)) { t.k = 60 - h.i * 5; t.d = 12; }
    if (at > 5200) { entering = null; lens.wipe = 1e6; quiet.at = page.now + 1500; }
    for (const t of tokens) if (!t.trace && !t.wait && !t.hidden && Math.hypot(t.x, t.y) < page.F * 0.3) t.trace = 1;
  }
  // Touched on the way in: everybody is let in at once and goes on from where it is.
  function hurry() {
    if (!entering) return;
    for (const t of tokens) { if (t.hidden) { t.hidden = false; t.z = Math.max(t.z, 0.01); if (t.l !== 1) { t.x = t.y = t.vx = t.vy = 0; t.z = 0.01; } } t.wait = 0; t.trace = 1; }
    if (lens.wipe < page.W * 2) lens.trip = null;
    lens.wipe = 1e6;
    if (crew.until < 1e8) crew.until = Math.min(crew.until, page.now + 200);
    entering = null;
  }
  function arrive() {
    arrived = true;
    const focus = document.activeElement === go;
    root.classList.add("is-done");
    onBoard({ focus });
  }
  // The board is laid from another corner every time, or from the middle.
  const deal = () => { if (!page.way) page.turn = { by: (page.turn.by + 1 + Math.floor(rand() * 4)) % 5, spin: rand() < 0.5 ? -1 : 1 }; };
  function leave() { hurry(); deal(); toward = 1; scroll.on = false; scroll.far = 0; ptr.on = ptr.down = false; acts.forEach((act) => act.release?.(false, 0, 0)); }
  function back() {
    if (arrived) { arrived = false; root.classList.remove("is-done"); quiet.stop(1800); layout(); readInks(); onLeave(); }
    toward = 0;
  }

  // ----- What the hand does ---------------------------------------------------

  const place = (event) => { const box = root.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
  function track(event) {
    const [x, y] = place(event), passed = Math.max(4, event.timeStamp - ptr.at);
    if (ptr.on && passed < 80) { ptr.vx = lerp(ptr.vx, (x - ptr.x) / passed, 0.5); ptr.vy = lerp(ptr.vy, (y - ptr.y) / passed, 0.5); }
    Object.assign(ptr, { x, y, at: event.timeStamp, on: true, touch: event.pointerType === "touch" });
  }
  canvas.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button || toward) return;
    hurry();
    scroll.on = false;
    ptr.on = false;
    track(event);
    canvas.setPointerCapture?.(event.pointerId);
    Object.assign(ptr, { down: true, line: rowAt(ptr.y).l, sx: ptr.x, sy: ptr.y, since: event.timeStamp, vx: 0, vy: 0 });
    quiet.stop(3200, ptr.line);
    acts[ptr.line].press(ptr.x, ptr.y);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!event.isPrimary || toward) return;
    if (event.pointerType === "touch" && !ptr.down) return;
    ptr.moved = page.now;
    if (!entering) quiet.stop();
    track(event);
  });
  const up = (event) => {
    if (!event.isPrimary) return;
    if (ptr.down) {
      ptr.down = false;
      acts[ptr.line].release(event.type === "pointerup" && event.timeStamp - ptr.since < 320 && Math.hypot(ptr.x - ptr.sx, ptr.y - ptr.sy) < 9, ptr.x, ptr.y);
    }
    if (ptr.touch || event.type !== "pointerup") ptr.on = false;
  };
  for (const name of ["pointerup", "pointercancel", "pointerleave"]) canvas.addEventListener(name, up);
  go.addEventListener("click", () => { if (toward) back(); else leave(); });
  // Scrolling pulls the board together by hand: it follows the wheel both ways, and
  // lets go if the visitor stops early. Only a scroll that is clearly meant goes on.
  const scroll = { on: false, far: 0, last: -1e9 };
  const wayAt = (far) => SURE * (clamp(far, 0, REACH) / REACH) ** 0.65;
  // However hard it is scrolled, the letters move at a pace the eye can follow, and turn round without a jerk.
  function followScroll(ms) {
    const want = clamp((wayAt(scroll.far) - page.way) * WAY_MS / 75, -2.4, 2.4);
    pace += clamp((want - pace) * (1 - Math.exp(-ms / 30)), -ms / 45, ms / 45);
    page.way = clamp(page.way + pace * ms / WAY_MS, 0, 1);
    if (scroll.far >= REACH) leave();
  }
  root.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return; // zooming, or sideways
    event.preventDefault();
    const px = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? page.H : 1), notch = Math.abs(px) >= 90 && page.now - scroll.last > 25;
    const by = clamp(px, -120, 120) * (notch ? 2 : 1); // a wheel's click counts for more than a finger's glide
    if (!scroll.on && !toward && page.now - scroll.last > 240) scroll.far = REACH * Math.min(0.8, (page.way / SURE) ** (1 / 0.65)); // from where the letters are
    scroll.last = page.now;
    if (toward) { scroll.far = Math.min(0, scroll.far) + by; if (scroll.far < -200) { scroll.far = 0; back(); } return; }
    scroll.far = clamp(scroll.far + by, 0, REACH);
    if (entering) { if (scroll.far < 400) return; hurry(); }
    if (ptr.down) { ptr.down = false; acts[ptr.line].release(false, ptr.x, ptr.y); }
    if (!scroll.on) deal();
    scroll.on = true;
    quiet.at = Math.max(quiet.at, page.now + 1500);
  }, { passive: false });

  const sized = new ResizeObserver(() => { if (seen && !arrived) { for (const beam of snap.beams.values()) Object.assign(beam, { broken: null, due: 0, left: 0, right: 0, sag: 0 }); layout(); restful = 0; draw(); } });
  sized.observe(root);
  const halt = clock.every((t) => { frame(t); return true; });
  return {
    leave, back,
    repaint() { readInks(); restful = 0; if (seen && !arrived) { draw(); paintLabel(); } },
    stop() { halt(); sized.disconnect(); root.remove(); },
    // For tests: where every letter is drawn.
    poses: () => tokens.map((t) => { const p = pose(t); return [p.x, p.y, t.hidden ? 0 : p.size, p.m]; }),
    get state() { return { way: page.way, toward, entering: !!entering, line: called, F: page.F }; },
  };
}
