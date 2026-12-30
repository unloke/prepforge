import { clamp, pathOf, smooth } from "./library-intro-forms.js";
import { TEAM } from "./teams-hands.js";
import { lerp } from "./stage.js";

// What each line of the Library's intro does under the hand. An act has press, release,
// tap and step; step says where the line's letters should be now and leaves the springs
// to take them there.

export const CREW = [[0, 2], [3, 4], [5, 8], [9, 11], [12, 15]]; // the letters each of the five carries

export function spring(t, at, speed, to, pull, drag, ms) {
  for (let left = ms; left > 0; left -= 4) {
    const s = Math.min(4, left) / 1000;
    t[speed] += ((to - t[at]) * pull - t[speed] * drag) * s;
    t[at] += t[speed] * s;
  }
}
export const kick = (t, v) => { t.vs -= v; }; // squashes a letter against its line

export function createActs(page) {
  const { tokens, lines, rows, ptr, rand, rowAt } = page;
  const nearest = (line, x, y) => lines[line].reduce((a, b) => (Math.hypot(b.hx - x, (b.hy - page.F * 0.3 - y) * 1.5) < Math.hypot(a.hx - x, (a.hy - page.F * 0.3 - y) * 1.5) ? b : a));

  // ----- Repertoire: the letters are your men, and they come out behind your hand

  const army = {
    lead: null, since: 0, ax: 0, ay: -1, waves: [],
    press(x, y) { army.lead = nearest(0, x, y); army.since = page.now; army.ax = 0; army.ay = -1; army.order = lines[0].filter((t) => t !== army.lead).sort((a, b) => Math.hypot(a.hx - army.lead.hx, a.hy - army.lead.hy) - Math.hypot(b.hx - army.lead.hx, b.hy - army.lead.hy)); },
    release(tap, x, y) { if (tap) army.tap(x, y); army.lead = null; },
    tap(x, y) { army.waves.push({ x, y, at: page.now }); },
    step(ms, mine) {
      if (army.lead) {
        const speed = Math.hypot(ptr.vx, ptr.vy), turn = 1 - Math.exp(-ms / 130);
        if (speed > 0.12) { army.ax = lerp(army.ax, ptr.vx / speed, turn); army.ay = lerp(army.ay, ptr.vy / speed, turn); }
        const long = Math.hypot(army.ax, army.ay) || 1, ax = army.ax / long, ay = army.ay / long;
        const put = (t, x, y, pull) => { t.tx = clamp(x, page.F * 0.3, page.W - page.F * 0.3) - t.hx; t.ty = clamp(y, page.F * 1.05, page.H - 6) - t.hy; t.k = pull; t.d = 1.5 * Math.sqrt(pull); t.tm = 1; };
        put(army.lead, ptr.x, ptr.y + page.F * (ptr.touch ? -0.35 : 0.45), 900);
        army.order.forEach((t, n) => {
          if (page.now - army.since < n * 24) return;
          let r = 1, c = n;
          while (c > r) { c -= r + 1; r++; }
          const side = (c - r / 2) * 0.74 * page.F, back = r * 0.66 * page.F;
          put(t, army.lead.hx + army.lead.x - ax * back - ay * side, army.lead.hy + army.lead.y - ay * back + ax * side, 190 - r * 19);
        });
        return;
      }
      army.waves = army.waves.filter(({ at }) => page.now - at < 2200);
      for (const t of lines[0]) {
        const reach = mine ? 1 - Math.hypot(t.hx - ptr.x, (t.hy - page.F * 0.3 - ptr.y) * 1.2) / (page.F * 1.55) : 0;
        if (reach > 0) { t.tm = reach > 0.3 ? 1 : 0; t.ty = -page.F * 0.24 * smooth(reach * 1.2); t.k = 300; t.d = 17; }
        for (const wave of army.waves) {
          const { size = 0.34, reach = Infinity } = wave, far = Math.hypot(t.hx - wave.x, t.hy - wave.y), since = page.now - wave.at - far / page.F * 85;
          if (far > reach || t.post || t.grab || (far < 1 && wave.reach)) continue;
          const man = wave.men ?? true;
          if (since > 0 && since < 560) { t.tm = +man; t.ty = -page.F * size * (wave.reach ? 1 - far / reach * 0.6 : 1) * Math.sin(Math.PI * Math.min(1, since / 420)); t.k = 420; t.d = 24; }
          else if (since >= 560 && since < 900) t.tm = +man;
        }
      }
    },
  };

  // ----- Train: knock a letter out and it finds its place, sooner every time ----

  const drill = {
    knock(t, vx, vy, wait) {
      const hold = 1 - 0.86 * t.known;
      t.free = true; t.light = false;
      t.vx = vx * hold; t.vy = vy * hold; t.vr += (vx / page.F) * 1.4 * hold + (t.seed - 0.5) * 6 * hold;
      t.back = page.now + wait * lerp(1, 0.3, t.known);
    },
    press(x, y) {
      for (const t of lines[1]) {
        const dx = t.hx + t.x - x, dy = t.hy + t.y - page.F * 0.3 - y, long = Math.hypot(dx, dy) || 1, hard = page.F * (8.5 - Math.min(5.5, long / page.F * 1.1));
        drill.knock(t, dx / long * hard + (t.seed - 0.5) * page.F * 5, dy / long * hard * 0.6 + page.F * (((t.i * 7) % 16) / 16 - 0.42) * 13, 620 + t.i * 62);
      }
    },
    release() {},
    tap: (x, y) => drill.press(x, y),
    step(ms, mine) {
      const pace = Math.hypot(ptr.vx, ptr.vy);
      for (const t of lines[1]) {
        if (mine && !t.free && pace > 0.25 && Math.hypot(t.hx + t.x - ptr.x, t.hy + t.y - page.F * 0.3 - ptr.y) < page.F * 0.42) drill.knock(t, clamp(ptr.vx * 900, -page.F * 13, page.F * 13), clamp(ptr.vy * 700, -page.F * 9, page.F * 7) - page.F * 5, 460);
        if (!t.free) { t.known = Math.max(0, t.known - ms / 60000); continue; } // and is forgotten again, slowly
        if (page.now < t.back || (mine && ptr.down && page.now < t.back + 6000)) {
          const slow = Math.exp(-ms / 520);
          t.vx *= slow; t.vy *= slow; t.vr *= slow;
          t.x += t.vx * ms / 1000; t.y += t.vy * ms / 1000; t.r += t.vr * ms / 1000;
          const x = t.hx + t.x, y = t.hy + t.y;
          if (x < page.F * 0.3 || x > page.W - page.F * 0.3) { t.x = clamp(x, page.F * 0.3, page.W - page.F * 0.3) - t.hx; t.vx *= -0.7; t.vr *= -0.8; }
          if (y < page.F * 0.7 || y > page.H - 4) { t.y = clamp(y, page.F * 0.7, page.H - 4) - t.hy; t.vy *= -0.62; kick(t, 3); }
          t.own = true;
        } else {
          t.k = lerp(190, 420, t.known); t.d = 1.7 * Math.sqrt(t.k); t.r -= Math.round(t.r / (Math.PI * 2)) * Math.PI * 2;
          if (Math.hypot(t.x, t.y) < page.F * 0.05 && Math.hypot(t.vx, t.vy) < page.F * 3) { t.free = false; if (!t.light) t.known = Math.min(1, t.known + 0.25); t.light = false; kick(t, 7); }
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
      beam.at = clamp(x, row.x0 + page.F * 0.3, row.x1 - page.F * 0.3);
      beam.due = page.now + 130; beam.deep = 0;
      beam.held = true;
    },
    release(tap) { for (const beam of snap.beams.values()) { beam.held = false; if (beam.broken) beam.until = page.now + (tap ? 900 : 420); } },
    tap(x, y) { snap.press(x, y); for (const beam of snap.beams.values()) beam.held = false; },
    crack(row, beam) {
      const t = lines[2].slice(row.a, row.b).reduce((a, b) => (Math.abs(b.hx - beam.at) < Math.abs(a.hx - beam.at) ? b : a)), cut = clamp(beam.at - t.hx, -t.glyph.wide * page.F * 0.2, t.glyph.wide * page.F * 0.2) / page.F;
      const edge = [[cut - 0.05, -1.1], [cut + 0.07, -0.62], [cut - 0.06, -0.44], [cut + 0.06, -0.24], [cut - 0.05, -0.08], [cut + 0.03, 0.4]];
      beam.broken = { t, edge, x: t.hx + cut * page.F, left: pathOf([[[-2, -1.1], ...edge, [-2, 0.4]]]), right: pathOf([[[2, -1.1], ...edge, [2, 0.4]]]) };
      beam.seam = 1;
      beam.until = page.now + (beam.held ? Infinity : beam.lasts || 900);
      beam.lasts = 0;
      beam.vleft = beam.vright = 5;
      for (let n = 0; n < 9; n++) snap.chips.push({ x: beam.broken.x + (rand() - 0.5) * page.F * 0.2, y: row.y - rand() * page.F * 0.6, vx: (rand() - 0.5) * page.F * 9, vy: -page.F * (2 + rand() * 7), r: rand() * 6, vr: (rand() - 0.5) * 24, size: page.F * (0.03 + rand() * 0.06), at: page.now });
      for (const it of tokens) {
        if (it.l === 2) { it.vr += (it.seed - 0.5) * 9; it.vy -= page.F * 3 * it.seed; continue; }
        const near = 1 - Math.hypot(it.hx - beam.broken.x, it.hy - row.y) / (page.F * 5);
        if (near > 0) { it.vy -= page.F * 7 * near * (0.5 + it.seed); it.vr += (it.seed - 0.5) * 7 * near; }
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
        if (here && !beam.broken && !beam.due) beam.at = lerp(beam.at, clamp(ptr.x, row.x0 + page.F * 0.4, row.x1 - page.F * 0.4), 1 - Math.exp(-ms / 70));
        if (beam.due) {
          spring(beam, "sag", "vsag", page.F * 0.55, 500, 18, ms);
          if (page.now >= beam.due) { beam.due = 0; snap.crack(row, beam); }
        } else spring(beam, "sag", "vsag", here && !beam.broken ? page.F * 0.17 : 0, 260, 9, ms);
        if (beam.broken) {
          const open = page.now < beam.until, drop = !open ? 0 : beam.held && ptr.down ? clamp(ptr.y - row.y + page.F * 0.5, page.F * 0.12, page.F * 1.5) : page.F * (beam.deep || 0.6);
          const lean = (long) => Math.asin(Math.min(0.62, drop / Math.max(page.F * 0.4, long)));
          spring(beam, "left", "vleft", lean(beam.broken.x - row.x0), open ? 150 : 210, open ? 7 : 20, ms);
          spring(beam, "right", "vright", lean(row.x1 - beam.broken.x), open ? 120 : 190, open ? 6 : 19, ms);
          if (!open && Math.abs(beam.left) + Math.abs(beam.right) < 0.004 && Math.abs(beam.vleft) + Math.abs(beam.vright) < 0.05) {
            beam.left = beam.right = beam.vleft = beam.vright = 0;
            if (!beam.shut) { beam.shut = true; for (const t of lines[2].slice(row.a, row.b)) kick(t, 5 * Math.exp(-Math.abs(t.hx - beam.broken.x) / page.F)); }
            beam.seam -= ms / 700;
            if (beam.seam <= 0) { beam.broken = null; beam.shut = false; beam.deep = 0; }
          } else if (open) beam.shut = false;
        }
        for (const t of lines[2].slice(row.a, row.b)) {
          const pose = snap.pose(row, beam, t.hx);
          t.tx = pose.x - t.hx; t.ty += pose.y - t.hy; t.tr = pose.r; t.k = 900; t.d = 34; t.soft = true;
        }
        // Everything under it gives way by as much.
        if (!beam.broken && Math.abs(beam.sag) < 0.5) continue;
        for (const t of tokens) if (t.row.y > row.y) t.ty += Math.max(0, snap.pose(row, beam, clamp(t.hx, row.x0, row.x1)).y - row.y - page.F * 0.05) * 0.94;
      }
      snap.chips = snap.chips.filter((it) => page.now - it.at < 900);
      for (const it of snap.chips) { it.vy += page.F * 0.03 * ms; it.x += it.vx * ms / 1000; it.y += it.vy * ms / 1000; it.r += it.vr * ms / 1000; }
    },
  };

  // ----- Scout: the page goes dark, and a lens shows who the letters really are --

  const lens = {
    x: 0, y: 0, vx: 0, vy: 0, size: 0, vsize: 0, dark: 0, trip: null, watch: null, until: 0, soft: false, wide: 1.2, held: false, wipe: 1e6,
    press(x, y) { lens.trip = null; lens.held = true; lens.open(x, y); },
    release(tap, x, y) { lens.held = false; if (tap) lens.tap(x, y); },
    open(x, y) { lens.soft = false; lens.wide = 1.2; if (lens.size < 0.05) Object.assign(lens, { x, y, vx: 0, vy: 0 }); },
    tap(x, y) {
      const mine = rows.filter(({ l }) => l === 3), row = rowAt(y).l === 3 ? rowAt(y) : mine[0], other = mine.find((it) => it !== row), up = page.F * 0.34;
      lens.open(x, y);
      lens.trip = [[row.x1 - page.F * 0.2, row.y - up], ...(other ? [[other.x1 - page.F * 0.2, other.y - up], [other.x0 + page.F * 0.2, other.y - up]] : [[row.x0 + page.F * 0.2, row.y - up]])];
    },
    step(ms, mine) {
      let on = false, tx = lens.x, ty = lens.y, pull = 260;
      if (lens.trip) {
        on = true;
        const [x, y] = lens.trip[0], long = Math.hypot(x - lens.x, y - lens.y), pace = page.F * 0.0125 * ms;
        [tx, ty] = long > page.F * 0.6 ? [lens.x + (x - lens.x) / long * page.F * 1.1, lens.y + (y - lens.y) / long * page.F * 1.1] : [x, y];
        lens.x += (tx - lens.x) / (page.F * 1.1) * pace; lens.y += (ty - lens.y) / (page.F * 1.1) * pace;
        lens.vx = (tx - lens.x) * 9; lens.vy = (ty - lens.y) * 9;
        if (long < page.F * 0.7) lens.trip.shift();
        if (!lens.trip.length) lens.trip = null;
      } else if (lens.watch) {
        const t = lens.watch;
        on = true;
        spring(lens, "x", "vx", t.hx + t.x + (t.roam ? 0 : t.even), 70, 15, ms); spring(lens, "y", "vy", t.hy + t.y - page.F * 0.34, 70, 15, ms);
        if (t.roam && page.now > lens.until) lens.watch = null;
      } else if (mine && (ptr.down || lens.size > 0.05 || page.now - ptr.came > 110)) {
        on = true; lens.open(ptr.x, ptr.y);
        [tx, ty] = [ptr.x, ptr.y - (ptr.touch ? page.F * 0.25 : 0)];
        if (ptr.down) pull = 420;
        spring(lens, "x", "vx", tx, pull, 1.5 * Math.sqrt(pull), ms); spring(lens, "y", "vy", ty, pull, 1.5 * Math.sqrt(pull), ms);
      } else { spring(lens, "x", "vx", lens.x, 0, 9, ms); spring(lens, "y", "vy", lens.y, 0, 9, ms); }
      spring(lens, "size", "vsize", on ? (lens.held ? 1.55 : lens.wide) : 0, on ? 210 : 300, on ? 17 : 32, ms);
      lens.size = Math.max(0, lens.size);
      lens.dark = clamp(lens.dark + (on && !lens.soft ? ms / 260 : -ms / 380), 0, 1);
    },
  };

  // ----- Teams: five pointers come in and carry the line between them -----------

  const crew = {
    hands: TEAM.map((name, i) => ({ name, i, x: 0, y: 0, vx: 0, vy: 0, grip: 0, ink: 0, home: true, job: null, out: null })), who: null, until: 0, since: 0, px: 0, py: 0, grab: -1,
    call(ms) { if (page.now > crew.until) crew.since = page.now; crew.until = Math.max(crew.until, page.now + ms); },
    press(x, y) { crew.call(1e9); crew.px = x; crew.py = y; const t = nearest(4, x, y); crew.grab = CREW.findIndex(([a, b]) => t.i >= a && t.i <= b); },
    release(tap) { crew.until = page.now + (tap ? 1500 : 500); crew.grab = -1; },
    tap() { crew.call(1900); },
    // One of them goes and gets a man, and takes him where he should go.
    errand(h, ms) {
      const { man, tile, then, pull, bow } = h.job, held = man.grab === h, to = !held ? { x: man.hx + man.x, y: man.hy + man.y - page.F * 0.3 } : tile ? { x: tile.hx + tile.shift, y: tile.hy - page.F * 0.36 } : { x: man.hx, y: man.hy - page.F * 0.3 };
      const dx = to.x - h.x, dy = to.y - h.y, long = Math.hypot(dx, dy), side = bow * Math.min(1, long / page.F / 3);
      spring(h, "x", "vx", to.x - dy * side, pull, 1.6 * Math.sqrt(pull), ms); spring(h, "y", "vy", to.y + dx * side, pull, 1.6 * Math.sqrt(pull), ms);
      h.grip = clamp(h.grip + (held ? ms / 110 : -ms / 130), 0, 1);
      if (!held) { if (long < page.F * 0.2) { man.grab = h; man.post = null; if (!tile) then(); } return; }
      if (tile && long < page.F * 0.9) tile.tile = true;
      if (long > page.F * 0.12 || Math.hypot(h.vx, h.vy) > page.F * 1.6) return;
      man.grab = null;
      man.post = tile ? { tile, down: true, at: 0, ms: 1 } : null;
      if (tile) then(); else kick(man, 5);
      h.job = null; h.leave = page.now;
    },
    step(ms, mine) {
      if (mine && !ptr.down && page.now - ptr.came > 110) crew.call(500);
      const on = page.now < crew.until;
      crew.hands.forEach((h, n) => {
        const [a, b] = CREW[n], mineTokens = lines[4].slice(a, b + 1), at = mineTokens[(b - a) >> 1], spot = { x: at.hx + at.x + page.F * 0.06, y: at.hy + at.y - page.F * 0.16 };
        const outside = h.out || { x: page.W + 60 + n * 50, y: page.H * (0.55 + n * 0.11) };
        if (h.job) return void crew.errand(h, ms);
        if (h.home) { h.x = outside.x; h.y = outside.y; h.vx = h.vy = 0; }
        if (on && (!crew.who || crew.who.includes(n)) && page.now - crew.since > n * 70) { h.home = false; h.leave = 0; }
        const busy = on && !h.home;
        if (h.home) return;
        const near = Math.hypot(h.x - spot.x, h.y - spot.y) < page.F * 0.32;
        if (busy) { if (near) h.held = true; } else { h.held = false; h.leave ||= page.now + 380 + n * 80; }
        h.grip = clamp(h.grip + (h.held ? ms / 110 : -ms / 130), 0, 1);
        h.ink = clamp(h.ink + (h.held ? ms / 420 : -ms / 760), 0, 1);
        const to = busy || page.now < h.leave ? spot : outside, pull = h.held ? 1400 : 95;
        spring(h, "x", "vx", to.x, pull, 1.7 * Math.sqrt(pull), ms); spring(h, "y", "vy", to.y, pull, 1.7 * Math.sqrt(pull), ms);
        if (!busy && page.now > h.leave && Math.hypot(h.x - outside.x, h.y - outside.y) < 24) { h.home = true; h.out = null; }
        if (!h.held) return;
        // Whoever holds letters lifts them, highest by the visitor's hand; drag one and all follow.
        const pulled = ptr.down && mine && crew.grab >= 0, far = Math.abs(n - crew.grab), tug = pulled ? 0.8 ** far : 0;
        const by = mine && !ptr.down ? Math.max(0, 1 - Math.hypot(at.hx - ptr.x, at.row.y - ptr.y) / (page.F * 3)) : 0, bob = Math.sin(page.now / 240 + n * 1.7), lean = pulled ? clamp(ptr.vx * 0.12, -0.3, 0.3) : 0;
        for (const t of mineTokens) {
          t.tr = bob * 0.07 + lean;
          t.tx = tug * (ptr.x - crew.px); t.ty = tug * (ptr.y - crew.py) - page.F * (0.13 + 0.34 * by + 0.08 * bob) + (t.hx - at.hx) * Math.sin(t.tr);
          t.k = pulled ? 240 - far * 40 : 170; t.d = pulled ? 22 : 15; t.held = true;
        }
      });
    },
  };
  return [army, drill, snap, lens, crew];
}
