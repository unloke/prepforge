import { CREW } from "./library-intro-acts.js";
import { MAN, clamp, smooth, trace } from "./library-intro-forms.js";
import { lerp } from "./stage.js";

// Draws the Library's intro: where each letter is between its place in the text and its
// part of the board, and what it looks like there. `page.way` is how far along that is.

export const WAY_MS = 1900;
const WHO = ["#b0432c", "#2b62c4", "#1f7a52", "#7a4bb0", "#8a5a0c"]; // the five of Teams
const POINTER = "M0 0L5.6 17.2 8.7 10 15.9 6.9Z";

export function createPaint(page, { ctx, acts: [, , snap, lens, crew], label, arrow }) {
  const { tokens, lines } = page, hand = new Path2D(POINTER);

  // A letter's own part of the way, and what is left of it after it has landed.
  const steps = (c, r) => { const { by } = page.turn; return by === 4 ? Math.max(Math.abs(c - 3.5), Math.abs(r - 3.5)) * 4 : (by % 2 ? 7 - c : c) + (by > 1 ? r : 7 - r); };
  function partOf(t) {
    const at = page.way * WAY_MS;
    let from, span;
    if (t.l === 1 || t.l === 2) { from = 40 + steps(...t.spot) * 34; span = 620; }
    else if (t.l === 4) { from = 700 + (page.turn.by % 2 ? 15 - t.i : t.i) * 22; span = 600; }
    else { const pawn = /p/i.test(t.piece); from = 330 + (pawn ? 0 : 180) + steps(t.spot[0], page.turn.by > 1 ? 0 : 7) * 34; span = 680; }
    return { k: clamp((at - from) / span, 0, 1), over: (at - from - span) / 1000 };
  }
  function goalOf(t) {
    const { size, x, y } = page.grid, [c, r] = t.spot;
    if (t.piece) return { x: x + (c + 0.5) * size, y: y + (r + 0.5) * size + (39 - 22.5) / 45 * 0.86 * size, size: 0.86 * size / MAN };
    if (t.coord) return t.i < 8 ? { x: x + (c + 1) * size - 3 - 3.4, y: y + (r + 1) * size - 3.5, size: 11 } : { x: x + 3 + 3.2, y: y + r * size + 10.8, size: 11 };
    return { x: x + (c + 0.5) * size, y: y + (r + 0.5) * size, size };
  }
  // ----- Colors ---------------------------------------------------------------

  const inks = {}, who = [];
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (value) => { probe.fillStyle = "#000"; probe.fillStyle = value; probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  function readInks() {
    const css = getComputedStyle(document.documentElement), get = (name) => rgb(css.getPropertyValue(name).trim());
    WHO.forEach((color, i) => { who[i] = rgb(color); });
    const dark = document.documentElement.dataset.theme === "dark";
    Object.assign(inks, { bg: get("--bg"), text: get("--text"), light: get("--square-light"), square: get("--square-dark"), onLight: get("--coord-on-light"), onDark: get("--coord-on-dark"), danger: get("--danger"), accent: get("--accent-text"),
      night: rgb(dark ? "#050608" : "#171c22"), dim: rgb(dark ? "#262c33" : "#3b444d"), pale: rgb("#e6e9ea"), lens: get(dark ? "--square-light" : "--bg"), white: rgb("#f9fbff"), black: rgb("#253247"), edge: rgb("#1b2638"), whiteLine: rgb("#425368"), blackLine: rgb("#91a9c4"), whiteCut: rgb("#33435a"), blackCut: rgb("#b8cce5") });
  }
  const crewOf = (t) => CREW.findIndex(([, b]) => t.i <= b);
  const mix = (a, b, k) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(" ")})`;
  const mixed = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

  // ----- Drawing --------------------------------------------------------------

  function at(x, y, r = 0, sx = 1, sy = sx) {
    const c = Math.cos(r), s = Math.sin(r);
    ctx.setTransform(page.dpr * c * sx, page.dpr * s * sx, -page.dpr * s * sy, page.dpr * c * sy, page.dpr * x, page.dpr * y);
  }
  function drawMan(t, alpha = 1) {
    const white = t.piece < "a";
    ctx.globalAlpha = alpha;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.fillStyle = mix(white ? inks.white : inks.black, inks.edge, 0); ctx.strokeStyle = mix(inks.edge, inks.edge, 0); ctx.lineWidth = 1.35 / 45 * MAN;
    ctx.fill(t.man.paths.body); ctx.stroke(t.man.paths.body);
    ctx.strokeStyle = mix(white ? inks.whiteLine : inks.blackLine, inks.edge, 0); ctx.lineWidth = 1.45 / 45 * MAN;
    ctx.stroke(t.man.paths.lines);
    ctx.fillStyle = mix(white ? inks.whiteCut : inks.blackCut, inks.edge, 0);
    ctx.fill(t.man.paths.cuts);
    ctx.globalAlpha = 1;
  }
  // A letter on its way to being something else.
  function drawBetween(t, k, ink) {
    trace(ctx, t.morph, k);
    if (t.piece) {
      const white = t.piece < "a";
      ctx.lineJoin = "round";
      ctx.strokeStyle = mix(ink, inks.edge, k); ctx.lineWidth = 2.7 / 45 * MAN * smooth(k * 1.8 - 0.5);
      if (k > 0.28) ctx.stroke();
      ctx.fillStyle = mix(ink, white ? inks.white : inks.black, smooth((k - 0.12) / 0.55));
      ctx.fill();
      if (k > 0.72) {
        ctx.globalAlpha = (k - 0.72) / 0.28;
        ctx.strokeStyle = mix(white ? inks.whiteLine : inks.blackLine, ink, 0); ctx.lineWidth = 1.45 / 45 * MAN;
        ctx.stroke(t.man.paths.lines);
        ctx.globalAlpha = 1;
      }
      return;
    }
    ctx.fillStyle = mix(ink, t.coord ? ((t.spot[0] + t.spot[1]) % 2 ? inks.onDark : inks.onLight) : inks.square, smooth(k * 1.3));
    ctx.fill();
  }
  function drawLetter(t, ink) {
    ctx.fillStyle = mix(ink, ink, 0);
    ctx.fill(t.glyph.path);
    if (t.known > 0) { ctx.strokeStyle = ctx.fillStyle; ctx.lineJoin = "round"; ctx.lineWidth = t.known * 0.028; ctx.stroke(t.glyph.path); }
  }

  function pose(t) {
    const run = t.m > 0.5 && !t.airy ? Math.abs(Math.sin(t.walk)) * Math.min(1, Math.hypot(t.vx, t.vy) / (page.F * 3)) : 0;
    const p = { x: t.hx + t.x, y: t.hy + t.y - run * page.F * 0.2, r: t.r + (run ? Math.sin(t.walk) * 0.13 * Math.min(1, Math.hypot(t.vx, t.vy) / (page.F * 3)) : 0), s: t.s, size: page.F * t.z, m: clamp(t.m, 0, 1), k: 0 };
    if (page.way <= 0) return p;
    const { k, over } = partOf(t);
    if (k <= 0) return p;
    const goal = goalOf(t), e = k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2, high = Math.sin(Math.PI * k), square = !t.piece && !t.coord;
    p.x = lerp(p.x, goal.x, e);
    p.y = lerp(p.y, goal.y, e) - high * page.F * (square ? 0.5 : 1.3) * (t.piece ? 1 : 0.7);
    p.r = lerp(p.r, 0, e) + (square ? (1 - e) * e * 4 * (t.seed < 0.5 ? -1 : 1) * page.turn.spin * 0.9 : high * (t.seed - 0.5) * 0.9);
    p.size = lerp(p.size, goal.size, square ? smooth(k) : e) * (1 + high * (square ? 0.12 : 0.22));
    p.m = Math.max(p.m, smooth((k - 0.12) / 0.6));
    p.s = lerp(p.s, 1, e);
    if (over > 0) p.s *= 1 - (square ? 0 : 0.3) * Math.exp(-over * 9) * Math.sin(Math.min(Math.PI * 4, over * 30)) * Math.min(1, over * 40);
    p.k = k;
    return p;
  }

  // The board is light in both themes, and so is what the light ink is written on.
  const plate = () => { const h = page.grid.w * smooth(page.way * WAY_MS / 620); return { y: page.grid.y + (page.grid.w - h) / 2, h }; };
  const onPlate = (x, y, soft) => { if (page.way <= 0) return 0; const { y: top, h } = plate(); return smooth(Math.min(x - page.grid.x, page.grid.x + page.grid.w - x, y - top, top + h - y) / soft + 0.5); };

  function draw() {
    const night = lens.dark * (1 - smooth(page.way * 4)), base = mix(inks.bg, inks.night, smooth(night));
    ctx.setTransform(page.dpr, 0, 0, page.dpr, 0, 0);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, page.W, page.H);
    const letter = mixed(inks.text, inks.dim, smooth(night)), scouted = mixed(inks.text, inks.pale, smooth(night));
    if (page.way > 0) {
      const { y, h } = plate();
      ctx.fillStyle = mix(inks.light, inks.light, 0);
      if (page.grid.rim) { ctx.fillStyle = page.grid.color; ctx.fillRect(page.grid.x - page.grid.rim, y - page.grid.rim, page.grid.w + 2 * page.grid.rim, h + 2 * page.grid.rim); ctx.fillStyle = mix(inks.light, inks.light, 0); }
      ctx.fillRect(page.grid.x, y, page.grid.w, h);
    }
    const poses = new Map(tokens.map((t) => [t, pose(t)]));
    // The place a letter has left stays readable.
    for (const t of [...lines[0], ...lines[1], ...lines[3]]) {
      if (t.tile || (t.l === 3 && !t.roam)) continue;
      const p = poses.get(t), gone = Math.max(clamp(Math.hypot(t.x, t.y) / page.F - 0.1, 0, 1), t.l === 0 || t.roam ? t.m : 0) * (t.l === 1 ? t.tint : 1) * t.trace * (1 - smooth(page.way * 3));
      if (gone < 0.02 || p.k > 0) continue;
      at(t.hx, t.hy, 0, page.F);
      ctx.globalAlpha = (t.roam ? 0.24 : 0.11) * gone;
      ctx.fillStyle = mix(letter, letter, 0);
      ctx.fill(t.glyph.path);
      ctx.globalAlpha = 1;
    }
    const order = page.way > 0 ? [...lines[1], ...lines[2]].filter((t) => poses.get(t).k > 0).concat(lines[4].filter((t) => poses.get(t).k > 0), tokens.filter((t) => !poses.get(t).k).sort((a, b) => a.roam - b.roam), [...lines[0], ...lines[3]].filter((t) => poses.get(t).k > 0).sort((a, b) => poses.get(a).y - poses.get(b).y)) : [...lines[3].filter((t) => !t.roam), ...lines[2], ...lines[4], ...lines[1], ...lines[3].filter((t) => t.roam), ...[...lines[0]].sort((a, b) => (a.m > 0.5) - (b.m > 0.5) || a.y + a.hy - b.y - b.hy)];
    for (const t of order) {
      const p = poses.get(t), plain = t.l === 3 ? scouted : t.l === 1 ? mixed(letter, inks.accent, smooth(t.tint) * (1 - smooth(night))) : t.l === 4 && p.k ? mixed(letter, who[crewOf(t)], crew.hands[crewOf(t)].ink) : letter;
      if (p.size < 0.5) continue;
      const ink = page.way > 0 ? mixed(plain, inks.edge, onPlate(p.x, p.y - page.F * 0.3, page.F * 0.6)) : plain;
      const wide = 1 / Math.sqrt(Math.max(0.2, p.s)), crack = t.l === 2 && !p.k ? snap.of(t.row).broken : null;
      if (crack?.t === t) { drawBroken(t, crack, ink); continue; }
      at(p.x, p.y, p.r, p.size * wide, p.size * p.s);
      if (t.l === 3 && lens.wipe < page.W * 2 && !p.k) { ctx.save(); ctx.setTransform(page.dpr, 0, 0, page.dpr, 0, 0); ctx.beginPath(); ctx.rect(0, 0, lens.wipe, t.row.y + page.F * 0.3); ctx.clip(); at(p.x, p.y, p.r, p.size * wide, p.size * p.s); }
      if (p.m < 0.004) drawLetter(t, ink);
      else if (p.m > 0.996) { if (t.piece) { if (t.face < 0.99) ctx.scale(Math.abs(t.face) < 0.08 ? 0.08 : t.face, 1); drawMan(t); } else drawBetween(t, 1, ink); }
      else drawBetween(t, p.m, ink);
      if (t.l === 4 && !p.k) pour(t, p, wide);
      if (t.l === 3 && lens.wipe < page.W * 2 && !p.k) ctx.restore();
    }
    ctx.fillStyle = mix(letter, letter, 0);
    for (const it of snap.chips) {
      at(it.x, it.y, it.r, it.size * (1 - ((page.now - it.at) / 900) ** 3));
      ctx.beginPath(); ctx.moveTo(-0.8, 0.5); ctx.lineTo(0.9, 0.6); ctx.lineTo(0.1, -0.9); ctx.fill();
    }
    if (lens.size > 0.01) drawLens(1 - smooth(page.way * 5));
    drawHands(1 - smooth(page.way * 5));
  }

  function drawBroken(t, crack, ink) {
    const row = t.row, beam = snap.of(row);
    for (const [side, path] of [[-1, crack.left], [1, crack.right]]) {
      const shut = Math.abs(beam.left) + Math.abs(beam.right) < 1e-4, a = side < 0 ? beam.left : -beam.right, pivot = side < 0 ? row.x0 : row.x1, dx = t.hx + t.shift - pivot;
      if (shut) at(t.hx + t.x, t.hy + t.y, t.r, page.F / Math.sqrt(t.s), page.F * t.s); else at(pivot + dx * Math.cos(a), row.y + dx * Math.sin(a), a, page.F);
      ctx.save();
      ctx.clip(path);
      drawLetter(t, ink);
      ctx.restore();
      // Where it broke is marked, and the mark goes as it heals.
      ctx.save();
      ctx.clip(t.glyph.path);
      ctx.beginPath();
      crack.edge.forEach(([x, y], n) => (n ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = mix(inks.danger, inks.danger, 0); ctx.lineWidth = 0.075 * smooth(beam.seam * 1.4); ctx.lineJoin = "miter";
      if (beam.seam > 0.02) ctx.stroke();
      ctx.restore();
    }
  }

  // Each pointer's color rises through the letters it holds and drains again.
  function pour(t, p, wide) {
    const n = crewOf(t), h = crew.hands[n];
    if (h.ink < 0.01) return;
    const level = 0.28 - 1.08 * h.ink, wave = Math.sin(Math.PI * h.ink) * 0.07;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-0.7, 0.4); ctx.lineTo(-0.7, level + wave * Math.sin(page.now / 130 + t.i));
    ctx.quadraticCurveTo(0, level + wave * 2.4 * Math.cos(page.now / 160 + t.i * 1.3), 0.7, level - wave * Math.sin(page.now / 130 + t.i));
    ctx.lineTo(0.7, 0.4);
    ctx.clip();
    ctx.fillStyle = WHO[n];
    ctx.fill(t.glyph.path);
    ctx.restore();
  }

  function drawLens(shown) {
    const size = lens.size * page.F * shown;
    if (size < 1) return;
    const speed = Math.hypot(lens.vx, lens.vy), pull = Math.min(0.1, speed / (page.F * 110)), turn = Math.atan2(lens.vy, lens.vx);
    ctx.save();
    ctx.setTransform(page.dpr, 0, 0, page.dpr, 0, 0);
    ctx.beginPath();
    ctx.ellipse(lens.x, lens.y, size * (1 + pull), size * (1 - pull * 0.7), turn, 0, Math.PI * 2);
    ctx.fillStyle = mix(inks.lens, inks.lens, 0);
    ctx.fill();
    ctx.clip();
    for (const t of tokens) {
      const x = t.hx + t.x + (t.l === 3 && !t.roam ? t.even : 0), y = t.hy + t.y, off = Math.hypot(x - lens.x, y - page.F * 0.35 - lens.y) / size;
      if (off > 1.7) continue;
      if (t.l !== 3 || t.roam) { at(x, y, t.r, page.F * t.z); if (t.m > 0.9 && t.piece) drawMan(t); else if (t.m > 0.5) drawBetween(t, 1, inks.text); else drawLetter(t, inks.text); continue; }
      // Found: whoever is in the middle starts and rises.
      const found = smooth(1.15 - off * 1.3), jump = found * 0.16, shy = clamp((x - lens.x) / size, -1, 1) * 0.12;
      at(x, y - jump * page.F, shy + Math.sin(page.now / 38 + t.i * 2) * 0.018 * found, page.F * (0.92 + 0.12 * found));
      drawMan(t);
    }
    ctx.restore();
    ctx.setTransform(page.dpr, 0, 0, page.dpr, 0, 0);
    ctx.beginPath();
    ctx.ellipse(lens.x, lens.y, size * (1 + pull), size * (1 - pull * 0.7), turn, 0, Math.PI * 2);
    ctx.strokeStyle = mix(inks.accent, inks.pale, 0.25); ctx.lineWidth = Math.max(2.5, page.F * 0.035);
    ctx.stroke();
  }

  function drawHands(shown) {
    const size = clamp(page.F / 58, 1, 1.9);
    for (const h of crew.hands) {
      if (h.home || shown <= 0) continue;
      ctx.globalAlpha = shown;
      const lean = clamp(h.vx / 2600, -0.35, 0.35);
      at(h.x, h.y, lean, size * (1 - h.grip * 0.14));
      ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "#15181b"; ctx.stroke(hand);
      ctx.fillStyle = "#fff"; ctx.fill(hand);
      ctx.save(); ctx.clip(hand); ctx.fillStyle = WHO[h.i]; ctx.fillRect(-2, 18 - 19 * (h.job ? h.grip : h.ink), 22, 22); ctx.restore();
      ctx.font = "500 12px 'Geist Variable', system-ui, sans-serif";
      const wide = ctx.measureText(h.name).width + 14;
      ctx.fillStyle = WHO[h.i];
      ctx.beginPath(); ctx.roundRect(13, 17, wide, 20, 6); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(h.name, 20, 27.5);
      ctx.globalAlpha = 1;
    }
  }

  // The button's words are the next page's title: they fly to where it stands.
  function paintLabel() {
    if (!page.text) return;
    const side = page.grid.title.x > page.grid.x + page.grid.w / 2, kx = smooth(page.way * (side ? 2.1 : 1.3)), k = smooth(side ? page.way * 1.7 - 0.55 : page.way * 1.3), size = lerp(page.text.size, page.grid.title.size, k), hop = 0;
    label.style.transform = `translate(${lerp(page.text.x, page.grid.title.x, kx).toFixed(2)}px, ${(lerp(page.text.y, page.grid.title.y, k) + hop).toFixed(2)}px) scale(${(size / 40).toFixed(4)}) translateY(-50%)`;
    label.style.color = lens.dark && !page.way ? mix(inks.accent, inks.pale, smooth(lens.dark)) : mix(mixed(inks.accent, inks.text, k), inks.edge, onPlate(lerp(page.text.x, page.grid.title.x, kx) + 60, lerp(page.text.y, page.grid.title.y, k), 40));
    arrow.style.opacity = 1 - smooth(page.way * 5);
    arrow.style.transform = `translateX(${smooth(page.way * 5) * 60}px)`;
  }
  return { draw, pose, paintLabel, readInks };
}
