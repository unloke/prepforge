import "./library-intro.css";
import { html } from "../../html.js";
import { pieceSvg } from "../../board/ui.js";
import { MAN, flatten, morphOf, pathOf, readMan, trace } from "./library-intro-forms.js";
import { ADVANCE, COORDS, GLYPHS, LINES } from "./library-intro-shapes.js";
import { TEAM } from "./teams-hands.js";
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
const WHITE = "BPPRQBPPRPPPNPNK", BLACK = "RPPQBPPRPPPPNBNK"; // who each letter of "Build your opening" and "Read your opponent" is
const WAY_MS = 1900;
const TIGHT = 20; // thousandths of an em taken out between letters
const LETTERS = LINES.map(({ text }) => [...text].filter((ch) => ch !== " "));
const WHO = ["#b0432c", "#2b62c4", "#1f7a52", "#7a4bb0", "#8a5a0c"]; // the five of Teams
const CREW = [[0, 2], [3, 4], [5, 8], [9, 11], [12, 15]];
const POINTER = "M0 0L5.6 17.2 8.7 10 15.9 6.9Z";
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (k) => { const v = clamp(k, 0, 1); return v * v * (3 - 2 * v); };
const seeded = (seed) => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

export function mountLibraryIntro(host, { board, title, onCall = () => {}, onWay = () => {}, onBoard = () => {}, onLeave = () => {} }) {
  const root = document.createElement("div");
  root.className = "intro";
  root.innerHTML = html`<h1 class="visually-hidden">${LINES.map(({ text }) => text).join(". ")}</h1><canvas aria-hidden="true"></canvas><button type="button" class="intro-go" data-testid="intro-go" aria-label="${title}"></button><span class="intro-title" aria-hidden="true">${title}<svg viewBox="0 0 24 24"><path d="M4 12h15M13 6l6 6-6 6"/></svg></span>`;
  host.append(root);
  const canvas = root.querySelector("canvas"), ctx = canvas.getContext("2d"), go = root.querySelector(".intro-go"), label = root.querySelector(".intro-title"), arrow = label.querySelector("svg");
  const clock = createClock(canvas), rand = seeded(20261230);

  // ----- Shapes ---------------------------------------------------------------

  const glyphs = Object.fromEntries(Object.entries(GLYPHS).map(([ch, d]) => {
    const half = ADVANCE[ch] / 2, lines = flatten(d, (x, y) => [(x - half) / 1000, y / 1000]);
    return [ch, { lines, path: pathOf(lines), wide: ADVANCE[ch] / 1000 }];
  }));
  const men = Object.fromEntries([..."PNBRQKpnbrqk"].map((it) => [it, readMan(pieceSvg(it))]));
  const block = [[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]];
  const hand = new Path2D(POINTER);

  // ----- The letters ----------------------------------------------------------

  const tokens = [], rows = [];
  const lines = LINES.map((_, l) => LETTERS[l].map((ch, i) => {
    const piece = l === 0 ? WHITE[i] : l === 3 ? BLACK[i].toLowerCase() : null, coord = l === 4 ? "abcdefgh12345678"[i] : null;
    const other = piece ? men[piece].body : coord ? flatten(COORDS[coord], (x, y) => [(x - 280) / 1000, y / 1000]) : block;
    const t = { l, i, ch, glyph: glyphs[ch], piece, man: piece && men[piece], coord, morph: morphOf(glyphs[ch].lines, other), x: 0, y: 0, r: 0, s: 1, m: 0, z: 1, vx: 0, vy: 0, vr: 0, vs: 0, vm: 0, vz: 0, hx: 0, hy: 0, walk: 0, tint: 0, known: 0, back: 0, wait: 0, delay: 0, seed: rand() };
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
  };

  // ----- Where everything stands ----------------------------------------------

  let W = 0, H = 0, F = 60, dpr = 1, grid = null, text = null, from = null, seen = false;
  function layout() {
    const box = root.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    W = box.width; H = box.height;
    dpr = Math.min(2, devicePixelRatio || 1); // type this large gains nothing from a third
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const tall = W / H < 1, pad = tall ? Math.max(14, W * 0.045) : clamp(W * 0.04, 24, 72), foot = tall ? 74 : clamp(H * 0.12, 64, 104);
    rows.length = 0;
    lines.forEach((line, l) => {
      const gaps = [...LINES[l].text].map((ch, i) => (ch === " " ? null : i)).filter((i) => i !== null), at = line.map((_, i) => LINES[l].x[i] - gaps[i] * TIGHT);
      const cut = tall ? SPLIT[l] : 16;
      for (const [a, b] of tall ? [[0, cut], [cut, 16]] : [[0, 16]]) rows.push({ l, a, b, at: at.slice(a, b).map((x) => (x - at[a]) / 1000), wide: (at[b - 1] - at[a]) / 1000 + line[b - 1].glyph.wide });
    });
    const lead = tall ? 0.96 : 1.02, rest = tall ? 0.17 : 0;
    const high = rows.length * lead + 4 * rest;
    F = Math.min((W - pad * 2) / Math.max(...rows.map(({ wide }) => wide)), (H - foot - 16) / (high + 0.34), 190);
    let y = Math.max(8, (H - foot - (high + 0.3) * F) * 0.4) + F * 1.12, last = 0;
    for (const row of rows) {
      if (row.l !== last) y += rest * F;
      last = row.l;
      row.y = y;
      row.x0 = pad; row.x1 = pad + row.wide * F;
      for (let i = row.a; i < row.b; i++) {
        const t = lines[row.l][i];
        t.row = row;
        t.hx = pad + (row.at[i - row.a] + t.glyph.wide / 2) * F;
        t.hy = y;
        // A line of chessmen stands evenly, whatever the letters' widths.
        t.even = lerp(row.x0 + F * 0.28, row.x1 - F * 0.28, (i - row.a) / (row.b - row.a - 1)) - t.hx;
      }
      y += lead * F;
    }
    text = { x: pad, y: H - foot / 2 - (tall ? 6 : 8), size: tall ? clamp(W * 0.068, 22, 34) : clamp(H * 0.042, 22, 40) };
    const b = board.getBoundingClientRect(), size = b.width / 8;
    const rim = getComputedStyle(board.parentElement);
    grid = { x: b.left - box.left, y: b.top - box.top, w: b.width, size, rim: parseFloat(rim.borderTopWidth) || 0, color: rim.borderTopColor };
    const head = from?.getBoundingClientRect(), style = from && getComputedStyle(from);
    grid.title = head ? { x: head.left - box.left, y: head.top - box.top + head.height / 2, size: parseFloat(style.fontSize) } : { x: pad, y: 20, size: 30 };
    goalsReady();
    Object.assign(go.style, { left: `${text.x - 14}px`, top: `${text.y - 28}px`, height: "56px", width: `${label.offsetWidth / parseFloat(getComputedStyle(label).fontSize) * text.size + 28}px` });
    paintLabel();
    return true;
  }

  // ----- Springs --------------------------------------------------------------

  function spring(t, at, speed, to, pull, drag, ms) {
    for (let left = ms; left > 0; left -= 4) {
      const s = Math.min(4, left) / 1000;
      t[speed] += ((to - t[at]) * pull - t[speed] * drag) * s;
      t[at] += t[speed] * s;
    }
  }
  const kick = (t, v) => { t.vs -= v; };

  // ----- The hand -------------------------------------------------------------

  const ptr = { x: 0, y: 0, vx: 0, vy: 0, on: false, down: false, touch: false, line: -1, sx: 0, sy: 0, since: 0, at: 0, over: -1, came: 0 };
  const rowAt = (y) => rows.reduce((a, b) => (Math.abs(b.y - F * 0.32 - y) < Math.abs(a.y - F * 0.32 - y) ? b : a));
  const nearest = (line, x, y) => lines[line].reduce((a, b) => (Math.hypot(b.hx - x, (b.hy - F * 0.3 - y) * 1.5) < Math.hypot(a.hx - x, (a.hy - F * 0.3 - y) * 1.5) ? b : a));
  let now = 0;

  // ----- Repertoire: the letters are your men, and they come out behind your hand

  const army = {
    lead: null, since: 0, ax: 0, ay: -1, waves: [],
    press(x, y) { army.lead = nearest(0, x, y); army.since = now; army.ax = 0; army.ay = -1; army.order = lines[0].filter((t) => t !== army.lead).sort((a, b) => Math.hypot(a.hx - army.lead.hx, a.hy - army.lead.hy) - Math.hypot(b.hx - army.lead.hx, b.hy - army.lead.hy)); },
    release(tap, x, y) { if (tap) army.tap(x, y); army.lead = null; },
    tap(x, y) { army.waves.push({ x, y, at: now }); },
    step(ms, mine) {
      if (army.lead) {
        const speed = Math.hypot(ptr.vx, ptr.vy), turn = 1 - Math.exp(-ms / 130);
        if (speed > 0.12) { army.ax = lerp(army.ax, ptr.vx / speed, turn); army.ay = lerp(army.ay, ptr.vy / speed, turn); }
        const long = Math.hypot(army.ax, army.ay) || 1, ax = army.ax / long, ay = army.ay / long;
        const put = (t, x, y, pull) => { t.tx = clamp(x, F * 0.3, W - F * 0.3) - t.hx; t.ty = clamp(y, F * 1.05, H - 6) - t.hy; t.k = pull; t.d = 1.5 * Math.sqrt(pull); t.tm = 1; };
        put(army.lead, ptr.x, ptr.y + F * (ptr.touch ? -0.35 : 0.45), 900);
        army.order.forEach((t, n) => {
          if (now - army.since < n * 24) return;
          let r = 1, c = n;
          while (c > r) { c -= r + 1; r++; }
          const side = (c - r / 2) * 0.74 * F, back = r * 0.66 * F;
          put(t, army.lead.hx + army.lead.x - ax * back - ay * side, army.lead.hy + army.lead.y - ay * back + ax * side, 190 - r * 19);
        });
        return;
      }
      army.waves = army.waves.filter(({ at }) => now - at < 2200);
      for (const t of lines[0]) {
        const reach = mine ? 1 - Math.hypot(t.hx - ptr.x, (t.hy - F * 0.3 - ptr.y) * 1.2) / (F * 1.55) : 0;
        if (reach > 0) { t.tm = reach > 0.3 ? 1 : 0; t.ty = -F * 0.24 * smooth(reach * 1.2); t.k = 300; t.d = 17; }
        for (const wave of army.waves) {
          const since = now - wave.at - Math.hypot(t.hx - wave.x, t.hy - wave.y) / F * 85;
          if (since > 0 && since < 560) { t.tm = 1; t.ty = -F * 0.34 * Math.sin(Math.PI * Math.min(1, since / 420)); t.k = 420; t.d = 24; }
          else if (since >= 560 && since < 900) t.tm = 1;
        }
      }
    },
  };

  // ----- Train: knock a letter out and it finds its place, sooner every time ----

  const drill = {
    knock(t, vx, vy, wait) {
      const hold = 1 - 0.86 * t.known;
      t.free = true;
      t.vx = vx * hold; t.vy = vy * hold; t.vr += (vx / F) * 1.4 * hold + (t.seed - 0.5) * 6 * hold;
      t.back = now + wait * lerp(1, 0.3, t.known);
    },
    press(x, y) {
      for (const t of lines[1]) {
        const dx = t.hx + t.x - x, dy = t.hy + t.y - F * 0.3 - y, long = Math.hypot(dx, dy) || 1, hard = F * (8.5 - Math.min(5.5, long / F * 1.1));
        drill.knock(t, dx / long * hard + (t.seed - 0.5) * F * 5, dy / long * hard * 0.6 + F * (((t.i * 7) % 16) / 16 - 0.42) * 13, 620 + t.i * 62);
      }
    },
    release() {},
    tap: (x, y) => drill.press(x, y),
    step(ms, mine) {
      const pace = Math.hypot(ptr.vx, ptr.vy);
      for (const t of lines[1]) {
        if (mine && !t.free && pace > 0.25 && Math.hypot(t.hx + t.x - ptr.x, t.hy + t.y - F * 0.3 - ptr.y) < F * 0.42) drill.knock(t, clamp(ptr.vx * 900, -F * 13, F * 13), clamp(ptr.vy * 700, -F * 9, F * 7) - F * 5, 460);
        if (!t.free) continue;
        if (now < t.back || (mine && ptr.down && now < t.back + 6000)) {
          const slow = Math.exp(-ms / 520);
          t.vx *= slow; t.vy *= slow; t.vr *= slow;
          t.x += t.vx * ms / 1000; t.y += t.vy * ms / 1000; t.r += t.vr * ms / 1000;
          const x = t.hx + t.x, y = t.hy + t.y;
          if (x < F * 0.3 || x > W - F * 0.3) { t.x = clamp(x, F * 0.3, W - F * 0.3) - t.hx; t.vx *= -0.7; t.vr *= -0.8; }
          if (y < F * 0.7 || y > H - 4) { t.y = clamp(y, F * 0.7, H - 4) - t.hy; t.vy *= -0.62; kick(t, 3); }
          t.own = true;
        } else {
          t.k = lerp(190, 420, t.known); t.d = 1.7 * Math.sqrt(t.k); t.r -= Math.round(t.r / (Math.PI * 2)) * Math.PI * 2;
          if (Math.hypot(t.x, t.y) < F * 0.05 && Math.hypot(t.vx, t.vy) < F * 3) { t.free = false; t.known = Math.min(1, t.known + 0.25); kick(t, 7); }
        }
      }
    },
  };

  // ----- Games: a line bends under the hand and breaks where it is pressed ------

  const snap = {
    beams: new Map(), chips: [],
    of(row) {
      if (!snap.beams.has(row.a)) snap.beams.set(row.a, { at: row.x0, sag: 0, vsag: 0, left: 0, vleft: 0, right: 0, vright: 0, gap: 0, broken: null, until: 0, seam: 0, due: 0 });
      return snap.beams.get(row.a);
    },
    press(x, y) {
      const row = rowAt(y), beam = snap.of(row.l === 2 ? row : rows.find(({ l }) => l === 2));
      if (beam.broken) { beam.until = Infinity; return; }
      beam.at = clamp(x, row.x0 + F * 0.3, row.x1 - F * 0.3);
      beam.due = now + 130;
      beam.held = true;
    },
    release(tap) { for (const beam of snap.beams.values()) { beam.held = false; if (beam.broken) beam.until = now + (tap ? 900 : 420); } },
    tap(x, y) { snap.press(x, y); for (const beam of snap.beams.values()) beam.held = false; },
    crack(row, beam) {
      const t = lines[2].slice(row.a, row.b).reduce((a, b) => (Math.abs(b.hx - beam.at) < Math.abs(a.hx - beam.at) ? b : a)), cut = clamp(beam.at - t.hx, -t.glyph.wide * F * 0.2, t.glyph.wide * F * 0.2) / F;
      const edge = [[cut - 0.05, -1.1], [cut + 0.07, -0.62], [cut - 0.06, -0.44], [cut + 0.06, -0.24], [cut - 0.05, -0.08], [cut + 0.03, 0.4]];
      beam.broken = { t, edge, x: t.hx + cut * F, left: pathOf([[[-2, -1.1], ...edge, [-2, 0.4]]]), right: pathOf([[[2, -1.1], ...edge, [2, 0.4]]]) };
      beam.seam = 1;
      beam.until = now + (beam.held ? Infinity : 900);
      beam.vleft = beam.vright = 5;
      for (let n = 0; n < 9; n++) snap.chips.push({ x: beam.broken.x + (rand() - 0.5) * F * 0.2, y: row.y - rand() * F * 0.6, vx: (rand() - 0.5) * F * 9, vy: -F * (2 + rand() * 7), r: rand() * 6, vr: (rand() - 0.5) * 24, size: F * (0.03 + rand() * 0.06), at: now });
      for (const it of tokens) {
        if (it.l === 2) { it.vr += (it.seed - 0.5) * 9; it.vy -= F * 3 * it.seed; continue; }
        const near = 1 - Math.hypot(it.hx - beam.broken.x, it.hy - row.y) / (F * 5);
        if (near > 0) { it.vy -= F * 7 * near * (0.5 + it.seed); it.vr += (it.seed - 0.5) * 7 * near; }
      }
    },
    pose(row, beam, x) {
      if (beam.broken && (Math.abs(beam.left) > 1e-4 || Math.abs(beam.right) > 1e-4)) {
        const left = x < beam.broken.x, a = left ? beam.left : -beam.right, pivot = left ? row.x0 : row.x1;
        return { x: pivot + (x - pivot) * Math.cos(a), y: row.y + (x - pivot) * Math.sin(a), r: a };
      }
      const left = x < beam.at, k = clamp(left ? (x - row.x0) / (beam.at - row.x0) : (row.x1 - x) / (row.x1 - beam.at), 0, 1), long = left ? beam.at - row.x0 : row.x1 - beam.at;
      return { x, y: row.y + beam.sag * k * (1.5 - 0.5 * k * k), r: beam.sag / long * (1.5 - 1.5 * k * k) * (left ? 1 : -1) };
    },
    step(ms, mine) {
      for (const row of rows) {
        if (row.l !== 2) continue;
        const beam = snap.of(row), here = mine && rowAt(ptr.y) === row;
        if (here && !beam.broken && !beam.due) beam.at = lerp(beam.at, clamp(ptr.x, row.x0 + F * 0.4, row.x1 - F * 0.4), 1 - Math.exp(-ms / 70));
        if (beam.due) {
          spring(beam, "sag", "vsag", F * 0.55, 500, 18, ms);
          if (now >= beam.due) { beam.due = 0; snap.crack(row, beam); }
        } else spring(beam, "sag", "vsag", here && !beam.broken ? F * 0.17 : 0, 260, 9, ms);
        if (beam.broken) {
          const open = now < beam.until, drop = !open ? 0 : beam.held && ptr.down ? clamp(ptr.y - row.y + F * 0.5, F * 0.12, F * 1.5) : F * 0.6;
          const lean = (long) => Math.asin(Math.min(0.62, drop / Math.max(F * 0.4, long)));
          spring(beam, "left", "vleft", lean(beam.broken.x - row.x0), open ? 150 : 210, open ? 7 : 20, ms);
          spring(beam, "right", "vright", lean(row.x1 - beam.broken.x), open ? 120 : 190, open ? 6 : 19, ms);
          if (!open && Math.abs(beam.left) + Math.abs(beam.right) < 0.004 && Math.abs(beam.vleft) + Math.abs(beam.vright) < 0.05) {
            beam.left = beam.right = beam.vleft = beam.vright = 0;
            if (!beam.shut) { beam.shut = true; for (const t of lines[2].slice(row.a, row.b)) kick(t, 5 * Math.exp(-Math.abs(t.hx - beam.broken.x) / F)); }
            beam.seam -= ms / 700;
            if (beam.seam <= 0) { beam.broken = null; beam.shut = false; }
          } else if (open) beam.shut = false;
        }
        for (const t of lines[2].slice(row.a, row.b)) {
          const pose = snap.pose(row, beam, t.hx);
          t.tx = pose.x - t.hx; t.ty += pose.y - t.hy; t.tr = pose.r; t.k = 900; t.d = 34; t.soft = true;
        }
        // Everything under it gives way by as much.
        if (!beam.broken && Math.abs(beam.sag) < 0.5) continue;
        for (const t of tokens) if (t.row.y > row.y) t.ty += Math.max(0, snap.pose(row, beam, clamp(t.hx, row.x0, row.x1)).y - row.y - F * 0.05) * 0.94;
      }
      snap.chips = snap.chips.filter((it) => now - it.at < 900);
      for (const it of snap.chips) { it.vy += F * 0.03 * ms; it.x += it.vx * ms / 1000; it.y += it.vy * ms / 1000; it.r += it.vr * ms / 1000; }
    },
  };

  // ----- Scout: the page goes dark, and a lens shows who the letters really are --

  const lens = {
    x: 0, y: 0, vx: 0, vy: 0, size: 0, vsize: 0, dark: 0, trip: null, held: false, wipe: 1e6,
    press(x, y) { lens.trip = null; lens.held = true; lens.open(x, y); },
    release(tap, x, y) { lens.held = false; if (tap) lens.tap(x, y); },
    open(x, y) { if (lens.size < 0.05) Object.assign(lens, { x, y, vx: 0, vy: 0 }); },
    tap(x, y) {
      const mine = rows.filter(({ l }) => l === 3), row = rowAt(y).l === 3 ? rowAt(y) : mine[0], other = mine.find((it) => it !== row), up = F * 0.34;
      lens.open(x, y);
      lens.trip = [[row.x1 - F * 0.2, row.y - up], ...(other ? [[other.x1 - F * 0.2, other.y - up], [other.x0 + F * 0.2, other.y - up]] : [[row.x0 + F * 0.2, row.y - up]])];
    },
    step(ms, mine) {
      let on = false, tx = lens.x, ty = lens.y, pull = 260;
      if (lens.trip) {
        on = true;
        const [x, y] = lens.trip[0], long = Math.hypot(x - lens.x, y - lens.y), pace = F * 0.0125 * ms;
        [tx, ty] = long > F * 0.6 ? [lens.x + (x - lens.x) / long * F * 1.1, lens.y + (y - lens.y) / long * F * 1.1] : [x, y];
        lens.x += (tx - lens.x) / (F * 1.1) * pace; lens.y += (ty - lens.y) / (F * 1.1) * pace;
        lens.vx = (tx - lens.x) * 9; lens.vy = (ty - lens.y) * 9;
        if (long < F * 0.7) lens.trip.shift();
        if (!lens.trip.length) lens.trip = null;
      } else if (mine && (ptr.down || lens.size > 0.05 || now - ptr.came > 110)) {
        on = true; lens.open(ptr.x, ptr.y);
        [tx, ty] = [ptr.x, ptr.y - (ptr.touch ? F * 0.25 : 0)];
        if (ptr.down) pull = 420;
        spring(lens, "x", "vx", tx, pull, 1.5 * Math.sqrt(pull), ms); spring(lens, "y", "vy", ty, pull, 1.5 * Math.sqrt(pull), ms);
      } else { spring(lens, "x", "vx", lens.x, 0, 9, ms); spring(lens, "y", "vy", lens.y, 0, 9, ms); }
      spring(lens, "size", "vsize", on ? (lens.held ? 1.55 : 1.2) : 0, on ? 210 : 300, on ? 17 : 32, ms);
      lens.size = Math.max(0, lens.size);
      lens.dark = clamp(lens.dark + (on ? ms / 260 : -ms / 380), 0, 1);
    },
  };

  // ----- Teams: five pointers come in and carry the line between them -----------

  const crew = {
    hands: TEAM.map((name, i) => ({ name, i, x: 0, y: 0, vx: 0, vy: 0, grip: 0, ink: 0, away: true, home: true })), until: 0, since: 0, px: 0, py: 0, grab: -1,
    call(ms) { if (now > crew.until) crew.since = now; crew.until = Math.max(crew.until, now + ms); },
    press(x, y) { crew.call(1e9); crew.px = x; crew.py = y; const t = nearest(4, x, y); crew.grab = CREW.findIndex(([a, b]) => t.i >= a && t.i <= b); },
    release(tap) { crew.until = now + (tap ? 1500 : 500); crew.grab = -1; },
    tap() { crew.call(1900); },
    step(ms, mine) {
      if (mine && !ptr.down && now - ptr.came > 110) crew.call(500);
      const on = now < crew.until;
      crew.hands.forEach((h, n) => {
        const [a, b] = CREW[n], mineTokens = lines[4].slice(a, b + 1), at = mineTokens[(b - a) >> 1], spot = { x: at.hx + at.x + F * 0.06, y: at.hy + at.y - F * 0.16 };
        const outside = { x: W + 60 + n * 50, y: H * (0.55 + n * 0.11) };
        if (h.home) { h.x = outside.x; h.y = outside.y; h.vx = h.vy = 0; }
        if (on && now - crew.since > n * 70) { h.home = false; h.leave = 0; }
        const busy = on && !h.home;
        if (h.home) return;
        const near = Math.hypot(h.x - spot.x, h.y - spot.y) < F * 0.32;
        if (busy) { if (near) h.held = true; } else { h.held = false; h.leave ||= now + 380 + n * 80; }
        h.grip = clamp(h.grip + (h.held ? ms / 110 : -ms / 130), 0, 1);
        h.ink = clamp(h.ink + (h.held ? ms / 420 : -ms / 760), 0, 1);
        const to = busy || now < h.leave ? spot : outside, pull = h.held ? 1400 : 95;
        spring(h, "x", "vx", to.x, pull, 1.7 * Math.sqrt(pull), ms); spring(h, "y", "vy", to.y, pull, 1.7 * Math.sqrt(pull), ms);
        if (!busy && now > h.leave && h.x > W + 40) h.home = true;
        if (!h.held) return;
        // Whoever holds letters lifts them, highest by the visitor's hand; drag one and all follow.
        const pulled = ptr.down && mine && crew.grab >= 0, far = Math.abs(n - crew.grab), tug = pulled ? 0.8 ** far : 0;
        const by = mine && !ptr.down ? Math.max(0, 1 - Math.hypot(at.hx - ptr.x, at.row.y - ptr.y) / (F * 3)) : 0, bob = Math.sin(now / 240 + n * 1.7), lean = pulled ? clamp(ptr.vx * 0.12, -0.3, 0.3) : 0;
        for (const t of mineTokens) {
          t.tr = bob * 0.07 + lean;
          t.tx = tug * (ptr.x - crew.px); t.ty = tug * (ptr.y - crew.py) - F * (0.13 + 0.34 * by + 0.08 * bob) + (t.hx - at.hx) * Math.sin(t.tr);
          t.k = pulled ? 240 - far * 40 : 170; t.d = pulled ? 22 : 15; t.held = true;
        }
      });
    },
  };
  const acts = [army, drill, snap, lens, crew];

  // ----- The way to the board -------------------------------------------------

  let way = 0, toward = 0, arrived = false, pace = 0;
  // A letter's own part of the way, and what is left of it after it has landed.
  function partOf(t) {
    const at = way * WAY_MS;
    let from, span;
    if (t.l === 1 || t.l === 2) { from = 40 + (t.spot[0] + (7 - t.spot[1])) * 34; span = 620; }
    else if (t.l === 4) { from = 700 + t.i * 22; span = 600; }
    else { const pawn = /p/i.test(t.piece); from = 330 + (pawn ? 0 : 180) + t.spot[0] * 34; span = 680; }
    return { k: clamp((at - from) / span, 0, 1), over: (at - from - span) / 1000 };
  }
  function goalOf(t) {
    const { size, x, y } = grid, [c, r] = t.spot;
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
    ctx.setTransform(dpr * c * sx, dpr * s * sx, -dpr * s * sy, dpr * c * sy, dpr * x, dpr * y);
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
    const run = t.m > 0.5 && !t.airy ? Math.abs(Math.sin(t.walk)) * Math.min(1, Math.hypot(t.vx, t.vy) / (F * 3)) : 0;
    const p = { x: t.hx + t.x, y: t.hy + t.y - run * F * 0.2, r: t.r + (run ? Math.sin(t.walk) * 0.13 * Math.min(1, Math.hypot(t.vx, t.vy) / (F * 3)) : 0), s: t.s, size: F * t.z, m: clamp(t.m, 0, 1), k: 0 };
    if (way <= 0) return p;
    const { k, over } = partOf(t);
    if (k <= 0) return p;
    const goal = goalOf(t), e = k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2, high = Math.sin(Math.PI * k), square = !t.piece && !t.coord;
    p.x = lerp(p.x, goal.x, e);
    p.y = lerp(p.y, goal.y, e) - high * F * (square ? 0.5 : 1.3) * (t.piece ? 1 : 0.7);
    p.r = lerp(p.r, 0, e) + (square ? (1 - e) * e * 4 * (t.seed < 0.5 ? -1 : 1) * 0.9 : high * (t.seed - 0.5) * 0.9);
    p.size = lerp(p.size, goal.size, square ? smooth(k) : e) * (1 + high * (square ? 0.12 : 0.22));
    p.m = Math.max(p.m, smooth((k - 0.12) / 0.6));
    p.s = lerp(p.s, 1, e);
    if (over > 0) p.s *= 1 - (square ? 0 : 0.3) * Math.exp(-over * 9) * Math.sin(Math.min(Math.PI * 4, over * 30)) * Math.min(1, over * 40);
    p.k = k;
    return p;
  }

  // The board is light in both themes, and so is what the light ink is written on.
  const plate = () => { const h = grid.w * smooth(way * WAY_MS / 620); return { y: grid.y + (grid.w - h) / 2, h }; };
  const onPlate = (x, y, soft) => { if (way <= 0) return 0; const { y: top, h } = plate(); return smooth(Math.min(x - grid.x, grid.x + grid.w - x, y - top, top + h - y) / soft + 0.5); };

  function draw() {
    const night = lens.dark * (1 - smooth(way * 4)), base = mix(inks.bg, inks.night, smooth(night));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, H);
    const letter = mixed(inks.text, inks.dim, smooth(night)), scouted = mixed(inks.text, inks.pale, smooth(night));
    if (way > 0) {
      const { y, h } = plate();
      ctx.fillStyle = mix(inks.light, inks.light, 0);
      if (grid.rim) { ctx.fillStyle = grid.color; ctx.fillRect(grid.x - grid.rim, y - grid.rim, grid.w + 2 * grid.rim, h + 2 * grid.rim); ctx.fillStyle = mix(inks.light, inks.light, 0); }
      ctx.fillRect(grid.x, y, grid.w, h);
    }
    const poses = new Map(tokens.map((t) => [t, pose(t)]));
    // The place a letter has left stays readable.
    for (const t of [...lines[0], ...lines[1]]) {
      const p = poses.get(t), gone = Math.max(clamp(Math.hypot(t.x, t.y) / F - 0.1, 0, 1), t.l === 0 ? t.m : 0) * t.trace * (1 - smooth(way * 3));
      if (gone < 0.02 || p.k > 0) continue;
      at(t.hx, t.hy, 0, F);
      ctx.globalAlpha = 0.11 * gone;
      ctx.fillStyle = mix(letter, letter, 0);
      ctx.fill(t.glyph.path);
      ctx.globalAlpha = 1;
    }
    const order = way > 0 ? [...lines[1], ...lines[2]].filter((t) => poses.get(t).k > 0).concat(lines[4].filter((t) => poses.get(t).k > 0), tokens.filter((t) => !poses.get(t).k), [...lines[0], ...lines[3]].filter((t) => poses.get(t).k > 0).sort((a, b) => poses.get(a).y - poses.get(b).y)) : [...lines[3], ...lines[2], ...lines[4], ...lines[1], ...[...lines[0]].sort((a, b) => (a.m > 0.5) - (b.m > 0.5) || a.y + a.hy - b.y - b.hy)];
    for (const t of order) {
      const p = poses.get(t), plain = t.l === 3 ? scouted : t.l === 1 ? mixed(letter, inks.accent, smooth(t.tint) * (1 - smooth(night))) : t.l === 4 && p.k ? mixed(letter, who[crewOf(t)], crew.hands[crewOf(t)].ink) : letter;
      if (p.size < 0.5) continue;
      const ink = way > 0 ? mixed(plain, inks.edge, onPlate(p.x, p.y - F * 0.3, F * 0.6)) : plain;
      const wide = 1 / Math.sqrt(Math.max(0.2, p.s)), crack = t.l === 2 && !p.k ? snap.of(t.row).broken : null;
      if (crack?.t === t) { drawBroken(t, crack, ink); continue; }
      at(p.x, p.y, p.r, p.size * wide, p.size * p.s);
      if (t.l === 3 && lens.wipe < W * 2 && !p.k) { ctx.save(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.beginPath(); ctx.rect(0, 0, lens.wipe, t.row.y + F * 0.3); ctx.clip(); at(p.x, p.y, p.r, p.size * wide, p.size * p.s); }
      if (p.m < 0.004) drawLetter(t, ink);
      else if (p.m > 0.996) { if (t.piece) drawMan(t); else drawBetween(t, 1, ink); }
      else drawBetween(t, p.m, ink);
      if (t.l === 4 && !p.k) pour(t, p, wide);
      if (t.l === 3 && lens.wipe < W * 2 && !p.k) ctx.restore();
    }
    ctx.fillStyle = mix(letter, letter, 0);
    for (const it of snap.chips) {
      at(it.x, it.y, it.r, it.size * (1 - ((now - it.at) / 900) ** 3));
      ctx.beginPath(); ctx.moveTo(-0.8, 0.5); ctx.lineTo(0.9, 0.6); ctx.lineTo(0.1, -0.9); ctx.fill();
    }
    if (lens.size > 0.01) drawLens(1 - smooth(way * 5));
    drawHands(1 - smooth(way * 5));
  }

  function drawBroken(t, crack, ink) {
    const row = t.row, beam = snap.of(row);
    for (const [side, path] of [[-1, crack.left], [1, crack.right]]) {
      const shut = Math.abs(beam.left) + Math.abs(beam.right) < 1e-4, a = side < 0 ? beam.left : -beam.right, pivot = side < 0 ? row.x0 : row.x1, dx = t.hx - pivot;
      if (shut) at(t.hx + t.x, t.hy + t.y, t.r, F / Math.sqrt(t.s), F * t.s); else at(pivot + dx * Math.cos(a), row.y + dx * Math.sin(a), a, F);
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
    ctx.moveTo(-0.7, 0.4); ctx.lineTo(-0.7, level + wave * Math.sin(now / 130 + t.i));
    ctx.quadraticCurveTo(0, level + wave * 2.4 * Math.cos(now / 160 + t.i * 1.3), 0.7, level - wave * Math.sin(now / 130 + t.i));
    ctx.lineTo(0.7, 0.4);
    ctx.clip();
    ctx.fillStyle = WHO[n];
    ctx.fill(t.glyph.path);
    ctx.restore();
  }

  function drawLens(shown) {
    const size = lens.size * F * shown;
    if (size < 1) return;
    const speed = Math.hypot(lens.vx, lens.vy), pull = Math.min(0.1, speed / (F * 110)), turn = Math.atan2(lens.vy, lens.vx);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.ellipse(lens.x, lens.y, size * (1 + pull), size * (1 - pull * 0.7), turn, 0, Math.PI * 2);
    ctx.fillStyle = mix(inks.lens, inks.lens, 0);
    ctx.fill();
    ctx.clip();
    for (const t of tokens) {
      const x = t.hx + t.x + (t.l === 3 ? t.even : 0), y = t.hy + t.y, off = Math.hypot(x - lens.x, y - F * 0.35 - lens.y) / size;
      if (off > 1.7) continue;
      if (t.l !== 3) { at(x, y, t.r, F * t.z); if (t.m > 0.9 && t.piece) drawMan(t); else drawLetter(t, inks.text); continue; }
      // Found: whoever is in the middle starts and rises.
      const found = smooth(1.15 - off * 1.3), jump = found * 0.16, shy = clamp((x - lens.x) / size, -1, 1) * 0.12;
      at(x, y - jump * F, shy + Math.sin(now / 38 + t.i * 2) * 0.018 * found, F * (0.92 + 0.12 * found));
      drawMan(t);
    }
    ctx.restore();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.beginPath();
    ctx.ellipse(lens.x, lens.y, size * (1 + pull), size * (1 - pull * 0.7), turn, 0, Math.PI * 2);
    ctx.strokeStyle = mix(inks.accent, inks.pale, 0.25); ctx.lineWidth = Math.max(2.5, F * 0.035);
    ctx.stroke();
  }

  function drawHands(shown) {
    const size = clamp(F / 58, 1, 1.9);
    for (const h of crew.hands) {
      if (h.home || shown <= 0) continue;
      ctx.globalAlpha = shown;
      const lean = clamp(h.vx / 2600, -0.35, 0.35);
      at(h.x, h.y, lean, size * (1 - h.grip * 0.14));
      ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "#15181b"; ctx.stroke(hand);
      ctx.fillStyle = "#fff"; ctx.fill(hand);
      ctx.save(); ctx.clip(hand); ctx.fillStyle = WHO[h.i]; ctx.fillRect(-2, 18 - 19 * h.ink, 22, 22); ctx.restore();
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
    if (!text) return;
    const side = grid.title.x > grid.x + grid.w / 2, kx = smooth(way * (side ? 2.1 : 1.3)), k = smooth(side ? way * 1.7 - 0.55 : way * 1.3), size = lerp(text.size, grid.title.size, k), hop = 0;
    label.style.transform = `translate(${lerp(text.x, grid.title.x, kx).toFixed(2)}px, ${(lerp(text.y, grid.title.y, k) + hop).toFixed(2)}px) scale(${(size / 40).toFixed(4)}) translateY(-50%)`;
    label.style.color = lens.dark && !way ? mix(inks.accent, inks.pale, smooth(lens.dark)) : mix(mixed(inks.accent, inks.text, k), inks.edge, onPlate(lerp(text.x, grid.title.x, kx) + 60, lerp(text.y, grid.title.y, k), 40));
    arrow.style.opacity = 1 - smooth(way * 5);
    arrow.style.transform = `translateX(${smooth(way * 5) * 60}px)`;
  }

  // ----- Every frame ----------------------------------------------------------

  let before = null, called = -1, idle = 0, invited = 0, touched = false, restful = 0;
  function frame(t) {
    const ms = Math.min(48, t - (before ?? t));
    before = now = t;
    if (!seen) { readInks(); if (!layout()) return; seen = true; enter(); }
    if (toward !== way) {
      // Turned round on the way, it slows down before it goes back.
      pace += (Math.sign(toward - way) - pace) * (1 - Math.exp(-ms / 110));
      way = clamp(way + pace * ms / WAY_MS, 0, 1);
      if (Math.abs(toward - way) < 0.002 || stillMotion()) way = toward;
      if (way === toward) pace = 0;
      onWay(way);
      paintLabel();
      if (way === 1 && !arrived) arrive();
    }
    if (arrived) return;
    ptr.vx *= Math.exp(-ms / 60); ptr.vy *= Math.exp(-ms / 60);
    const line = way > 0 ? -1 : ptr.down ? ptr.line : ptr.on ? rowAt(ptr.y).l : -1;
    if (line !== ptr.over) { ptr.over = line; ptr.came = now; }
    call(line >= 0 ? line : performer());
    for (const it of tokens) { it.tx = it.ty = it.tr = it.tm = 0; it.k = 150; it.d = 15; it.own = it.soft = it.held = false; }
    if (entering) entrance(ms);
    acts.forEach((act, l) => act.step(ms, line === l));
    // Whoever is carried through the text parts it.
    const carried = tokens.filter((t) => (t.piece < "a" && t.piece ? t.m > 0.5 : t.held) && Math.hypot(t.x, t.y) > F * 0.45);
    if (carried.length) for (const t of tokens) {
      if (t.free || t.own || t.l === carried[0].l) continue;
      let px = 0, py = 0;
      for (const it of carried) {
        const dx = t.hx - it.hx - it.x, dy = t.hy - it.hy - it.y, long = Math.hypot(dx * 1.1, dy), near = 1 - long / (F * 1.05);
        if (near > 0) { px += (dx || 1) / (long || 1) * near; py += (dy || 1) / (long || 1) * near; }
      }
      const long = Math.hypot(px, py);
      if (long) { const hard = Math.min(0.62, long * 0.75) * F / long; t.tx += px * hard; t.ty += py * hard; t.tr += px * hard / F * 0.5; }
    }
    let moving = 0;
    for (const it of tokens) {
      const wasUp = it.y < -F * 0.03, px = it.x, py = it.y;
      if (it.hidden) continue;
      if (!it.own) {
        spring(it, "x", "vx", it.tx, it.k, it.d, ms);
        spring(it, "y", "vy", it.ty, it.k, it.d, ms);
        spring(it, "r", "vr", it.tr, it.held ? 120 : 260, it.held ? 14 : 20, ms);
        // The line is solid ground: what comes down on it is squashed and bounces.
        if (!it.soft && !it.ty && wasUp && it.y > 0) { it.y = 0; kick(it, clamp(it.vy / F * 1.5, 0, 13)); it.vy *= -0.24; }
      }
      spring(it, "s", "vs", 1, 520, 17, ms); it.s = clamp(it.s, 0.45, 1.6);
      if (it.piece) {
        if (it.l === 0 && !it.tm && Math.hypot(it.x, it.y) > F * 0.5) it.tm = 1; // still out: a man until it is home
        spring(it, "m", "vm", it.tm, 330, 34, ms); it.m = clamp(it.m, 0, 1);
      }
      spring(it, "z", "vz", 1, 240, 22, ms);
      if (it.l === 1) it.tint = clamp(it.tint + (it.free || it.wait ? ms / 90 : -ms / 260), 0, 1);
      it.walk += Math.hypot(it.x - px, it.l === 0 && army.lead ? it.y - py : 0) / F * 5.2;
      moving += Math.abs(it.vx) + Math.abs(it.vy) + Math.abs(it.vs) * 8 + Math.abs(it.vr) * 8 + Math.abs(it.vm) * 8 + (it.m > 0.01 && it.m < 0.99 ? 1 : 0);
    }
    const busy = moving > 6 || way !== toward || way > 0 || lens.size > 0.01 || lens.dark > 0 || snap.chips.length || crew.hands.some((h) => !h.home) || [...snap.beams.values()].some((b) => b.broken || b.due || Math.abs(b.vsag) + Math.abs(b.sag) > 0.2);
    if (busy) restful = 0; else restful++;
    if (restful < 3) { draw(); if (lens.dark || way) paintLabel(); }
    invite(ms, busy);
  }
  // The page a line belongs to is pointed out wherever pages are named.
  function call(line) { if (line !== called) { called = line; onCall(line < 0 ? null : VIEWS[line]); } }
  const performer = () => (entering ? entering.line : invited && now < inviting ? (invited - 1) % 5 : -1);

  // ----- Coming in: each line arrives the way its page works --------------------

  let entering = null, inviting = 0;
  function enter() {
    readInks();
    for (const t of tokens) t.trace = 0;
    if (stillMotion()) { for (const t of tokens) t.trace = 1; draw(); return; }
    entering = { at: now, line: 0, done: 0 };
    lines[0].forEach((t) => { t.x = -t.hx - F * (1 + (15 - t.i) * 0.55); t.m = 1; t.wait = now + 60; });
    lines[1].forEach((t) => { t.x = rand() * W - t.hx; t.y = rand() * H - t.hy; t.r = (rand() - 0.5) * 7; t.z = 0; t.hidden = true; t.wait = now + 420 + rand() * 260; t.goes = now + 900 + t.i * 48; });
    lines[2].forEach((t) => { t.y = -t.hy - F; t.hidden = true; });
    lens.wipe = 0;
    lines[4].forEach((t) => { t.x = W * 1.05; t.hidden = true; });
  }
  function entrance(ms) {
    const at = now - entering.at, e = entering;
    e.line = at < 1000 ? 0 : at < 1700 ? 1 : at < 2700 ? 2 : at < 4000 ? 3 : 4;
    for (const t of lines[0]) if (t.wait) { t.k = 26; t.d = 9.6; if (t.x > -F * 0.4) { t.wait = 0; } else t.tm = 1; }
    for (const t of lines[1]) if (t.wait) {
      if (now < t.wait) continue;
      t.hidden = false;
      if (now < t.goes) { t.own = true; t.x += (t.seed - 0.5) * 0.06 * ms; t.r += (t.seed - 0.5) * 0.004 * ms; t.vx = t.vy = 0; }
      else { t.k = 120; t.d = 17; t.r -= Math.round(t.r / (Math.PI * 2)) * Math.PI * 2; if (Math.hypot(t.x, t.y) < F * 0.06) { t.wait = 0; kick(t, 6); } }
    }
    if (at > 1500 && !(e.done & 1)) { e.done |= 1; for (const t of lines[2]) { t.hidden = false; t.y = -t.hy - F; t.vy = 0; } e.fall = now; }
    if (e.fall) {
      // The third line falls as one plank and breaks as it lands.
      const k = Math.min(1, (now - e.fall) / 330);
      if (k < 1) for (const t of lines[2]) { t.y = lerp(-t.hy - F * 0.4, 0, k * k); t.own = true; t.vy = 0; }
      else { e.fall = 0; for (const row of rows.filter(({ l }) => l === 2)) { const last = row.b === 16, beam = snap.of(row); beam.vsag = F * 9; if (last) { beam.at = lines[2][10].hx - F * 0.1; beam.due = now + 90; } } }
    }
    if (at > 2500 && !(e.done & 2)) {
      e.done |= 2;
      const mine = rows.filter(({ l }) => l === 3), up = F * 0.34;
      Object.assign(lens, { x: mine[0].x0 - F * 1.6, y: mine[0].y - up, size: 0.3, vx: 0, vy: 0 });
      lens.trip = mine.flatMap((row, n) => (n ? [[row.x0 - F * 1.2, row.y - up], [row.x1 + F * 0.9, row.y - up]] : [[row.x1 + F * 0.9, row.y - up]]));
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
      crew.since = now; crew.until = now + 1500;
      crew.hands.forEach((h, n) => { const [a, b] = CREW[n], t = lines[4][(a + b) >> 1]; h.home = false; h.held = true; h.grip = 1; h.ink = 1; h.leave = 0; h.x = t.hx + W * 1.05; h.y = t.hy - F * 0.16; });
      for (const t of lines[4]) { t.hidden = false; }
    }
    if (at > 3500) for (const h of crew.hands) if (now < crew.until) for (const t of lines[4].slice(CREW[h.i][0], CREW[h.i][1] + 1)) { t.k = 60 - h.i * 5; t.d = 12; }
    if (at > 5200) { entering = null; lens.wipe = 1e6; }
    for (const t of tokens) if (!t.trace && !t.wait && !t.hidden && Math.hypot(t.x, t.y) < F * 0.3) t.trace = 1;
  }
  // Touched on the way in: everybody is let in at once and goes on from where it is.
  function hurry() {
    if (!entering) return;
    for (const t of tokens) { if (t.hidden) { t.hidden = false; t.z = Math.max(t.z, 0.01); if (t.l !== 1) { t.x = t.y = t.vx = t.vy = 0; t.z = 0.01; } } t.wait = 0; t.trace = 1; }
    if (lens.wipe < W * 2) lens.trip = null;
    lens.wipe = 1e6;
    if (crew.until < 1e8) crew.until = Math.min(crew.until, now + 200);
    entering = null;
  }
  // Nobody has touched it yet: now and then a line does its part by itself.
  function invite(ms, busy) {
    if (touched || entering || way || busy || invited >= 5 || stillMotion()) { if (busy) idle = 0; return; }
    idle += ms;
    if (idle < 2600) return;
    idle = 0;
    const l = invited++ % 5, t = lines[l][[4, 7, 10, 3, 7][l]];
    inviting = now + 1900;
    acts[l].tap(t.hx, t.hy - F * 0.3);
  }

  function arrive() {
    arrived = true;
    root.classList.add("is-done");
    onBoard();
  }
  function leave() { hurry(); toward = 1; ptr.on = ptr.down = false; acts.forEach((act) => act.release?.(false, 0, 0)); }
  function back() {
    if (arrived) { arrived = false; root.classList.remove("is-done"); layout(); readInks(); onLeave(); }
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
    if (!event.isPrimary || event.button || way) return;
    touched = true;
    hurry();
    ptr.on = false;
    track(event);
    canvas.setPointerCapture?.(event.pointerId);
    Object.assign(ptr, { down: true, line: rowAt(ptr.y).l, sx: ptr.x, sy: ptr.y, since: event.timeStamp, vx: 0, vy: 0 });
    acts[ptr.line].press(ptr.x, ptr.y);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!event.isPrimary || way) return;
    if (event.pointerType !== "touch" && !entering) touched = true;
    if (event.pointerType !== "touch" || ptr.down) track(event);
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
  go.addEventListener("click", () => { touched = true; if (toward) back(); else leave(); });
  root.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (Math.abs(event.deltaY) < 2) return;
    touched = true;
    if (event.deltaY > 0) leave(); else back();
  }, { passive: false });

  const sized = new ResizeObserver(() => { if (seen && !arrived) { for (const beam of snap.beams.values()) Object.assign(beam, { broken: null, due: 0, left: 0, right: 0, sag: 0 }); layout(); restful = 0; draw(); } });
  sized.observe(root);
  const halt = clock.every((t) => { frame(t); return true; });
  return {
    leave, back, titleFrom(el) { from = el; if (seen) layout(); },
    repaint() { readInks(); restful = 0; if (seen && !arrived) { draw(); paintLabel(); } },
    stop() { halt(); sized.disconnect(); root.remove(); },
    // For tests: where every letter is drawn.
    poses: () => tokens.map((t) => { const p = pose(t); return [p.x, p.y, t.hidden ? 0 : p.size, p.m]; }),
    get state() { return { way, toward, entering: !!entering, line: called, F }; },
  };
}
