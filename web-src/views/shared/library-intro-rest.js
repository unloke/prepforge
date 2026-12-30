import { kick } from "./library-intro-acts.js";
import { MAN, TILE, clamp } from "./library-intro-forms.js";
import { lerp } from "./stage.js";

// The page is a board already: your men above, the opponent's below, and between
// them the letters that are its squares. While nobody touches it, openings are played
// there, and what happens is what each line is: a man who comes down hard makes
// letters of "Know it all by heart" lose their places, or breaks "See where it
// breaks"; the lens finds a black man before he moves; friends carry a man out or
// everybody home. One thing leads to the next: an opening goes back only as far as
// the next one parts from it. How, where and how hard is dealt anew each time.

export const OPENINGS = [
  ["Italian Game", "Pe4 pe5 Nf3 nc6 Bc4"], ["Ruy Lopez", "Pe4 pe5 Nf3 nc6 Bb5"], ["Scotch Game", "Pe4 pe5 Nf3 nc6 Pd4 pe5xd4 Nf3xd4"], ["Vienna Game", "Pe4 pe5 Nc3 nf6"],
  ["Sicilian Defense", "Pe4 pc5 Nf3 pd6 Pd4 pc5xd4 Nf3xd4"], ["French Defense", "Pe4 pe6 Pd4 pd5"], ["Caro-Kann Defense", "Pe4 pc6 Pd4 pd5"], ["Scandinavian Defense", "Pe4 pd5 Pe4xd5 qxd5 Nc3"],
  ["Queen's Gambit Declined", "Pd4 pd5 Pc4 pe6"], ["Queen's Gambit Accepted", "Pd4 pd5 Pc4 pd5xc4"], ["Slav Defense", "Pd4 pd5 Pc4 pc6"], ["London System", "Pd4 pd5 Bf4 nf6"],
  ["King's Indian Defense", "Pd4 nf6 Pc4 pg6"], ["English Opening", "Pc4 pe5 Nc3 nf6"],
];
const WEIGHT = { p: 0.45, b: 0.6, n: 0.95, q: 1.05, r: 1, k: 1 };
const BIG = 32000; // ms at least from one thing that takes the whole page to the next

export function createRest(page, acts, named) {
  const { tokens, lines, rows, ptr, rand } = page, [army, drill, snap, lens, crew] = acts;
  const between = (a, b) => a + rand() * (b - a), one = (list) => list[Math.floor(rand() * list.length)];
  const shuffled = (list) => list.map((it) => [rand(), it]).sort((a, b) => a[0] - b[0]).map(([, it]) => it);
  // Dealt like cards: everything comes up before anything comes again, and never twice running.
  function deck(...cards) {
    let left = [], last;
    return (fits = () => true) => {
      let at = left.findIndex(fits);
      if (at < 0) { left = [...left, ...shuffled(cards)]; at = left.findIndex((it) => fits(it) && it !== last); }
      return at < 0 ? null : (last = left.splice(at, 1)[0]);
    };
  }
  const opening = deck(...OPENINGS), brings = { white: deck("walk", "walk", "hand", "walk", "twice", "hand"), black: deck("walk", "walk", "lens", "walk", "twice") };
  const weight = deck(false, false, true, false, false, false, true), ending = deck("undo", "all", "friends", "fall", "vary", "vary", "vary"), after = deck("on", "parade", "on", "lift");
  const shaken = { 1: deck("lost", "swap", "tip"), 2: deck("break", "bounce", "break") }; // what a hard landing does to each of the two lines
  let show = null, wait = 0, until = null, board = new Map(), large = 0, asked = -1, mover = null, tips = [], coming = null, kept = 0, falling = false;
  const big = () => page.now - large > BIG && rand() < 0.7 && ((large = page.now), true);
  const point = (l, ms = 1300) => { quiet.act = { l, until: page.now + ms }; };

  // ----- One man ---------------------------------------------------------------

  // The letter that becomes the square a man goes to: thereabouts, and never beside one already laid.
  function squareFor(name) {
    const rank = Number(name[1]), l = rank < 5 ? 1 : 2, mine = rows.filter((row) => row.l === l), row = mine[mine.length > 1 ? (rank - 1) % 2 : 0];
    const x = lerp(row.x0, row.x1, (7.5 - "abcdefgh".indexOf(name[0])) / 8); // seen from the opponent's side, as they sit below
    const laid = [...board.values()].map(({ tile }) => tile).filter((tile) => tile.row === row);
    const free = lines[l].slice(row.a, row.b).filter((t) => !t.free && laid.every((tile) => Math.abs(tile.hx - t.hx) > page.F * 0.95));
    return one(free.sort((a, b) => Math.abs(a.hx - x) - Math.abs(b.hx - x)).slice(0, 2)) || lines[l][row.a];
  }
  function manFor(kind, tile) {
    const from = asked === 0 && kind < "a" ? { hx: ptr.x, hy: tile.hy } : tile;
    return one(lines[kind < "a" ? 0 : 3].filter((t) => t.piece === kind && !t.post).sort((a, b) => Math.hypot(a.hx - from.hx, a.hy - from.hy) - Math.hypot(b.hx - from.hx, b.hy - from.hy)).slice(0, from === tile ? 2 : 1));
  }
  // Each kind goes its own way: a pawn in steps, a knight high over the others, the rest close to the ground.
  function leap(man, tile, { hard = 0, victim = null, thrown = 0, hop = false } = {}) {
    const kind = man.piece.toLowerCase(), force = WEIGHT[kind] * between(0.75, 1.15) + hard;
    const x0 = man.hx + man.x + (man.l === 3 && !man.roam && lens.size > 0.5 ? man.even : 0);
    Object.assign(man, { roam: true, grab: null, post: { tile, force, hard, victim, x0, y0: man.hy + man.y, at: page.now, hops: kind === "p" && !thrown && !hop ? one([1, 2, 2, 3]) : 1, bow: hop ? 0 : between(-0.35, 0.35), spin: thrown ? one([-1, 1]) : 0,
      high: hop ? between(0.3, 0.6) : thrown ? between(0.9, 1.5) : kind === "n" ? between(0.6, 1) + hard * 0.4 : (kind === "p" ? between(0.16, 0.34) : between(0.08, 0.26)) + hard * 0.6, ms: thrown ? between(620, 820) : (kind === "n" ? 520 : 430) * between(0.85, 1.25) + hard * 110 } });
    if (!hop) mover = man;
  }
  const standing = (man) => () => !man.post || man.post.down;

  // Coming down shakes whatever is there, in that line's own way.
  function land(man, { tile, force, hard }) {
    const at = tile || man, row = at.row;
    kick(man, 3.5 + force * 4);
    if (!tile && man.l === 0) { army.waves.push({ x: man.hx, y: man.hy, at: page.now, size: 0.14 + force * 0.14, reach: page.F * (0.9 + force * 1.1), men: rand() < 0.2 }); return; }
    if (row.l === 2) {
      const beam = snap.of(row);
      if (beam.broken) return;
      beam.at = clamp(at.hx, row.x0 + page.F * 0.3, row.x1 - page.F * 0.3);
      beam.vsag += page.F * force * 5;
      if (!hard) return;
      if (falling || shaken[2]() === "break") return void breakAt(row, at);
      // It gives instead, and throws up whoever else stands on it.
      beam.vsag += page.F * 7;
      point(2);
      for (const it of board.values()) if (it.tile.row === row && it.man !== man && it.man.post?.down) leap(it.man, it.tile, { hop: true });
      return;
    }
    for (const t of lines[row.l].slice(row.a, row.b)) {
      const far = Math.abs(t.hx - at.hx) / page.F, near = Math.exp(-far * 1.1);
      if (t === at || t.free || t.post) continue;
      t.vy -= page.F * force * 3.4 * near; kick(t, force * 3 * near);
    }
    if (!hard || row.l !== 1) return;
    const how = big() ? "all" : shaken[1](), side = rand() < 0.5 ? -1 : 1;
    if (how === "tip") for (const to of rand() < 0.5 ? [-1, 1] : [side]) tips.push({ row, x: at.hx, to, at: page.now, far: page.F * between(1.6, 5) });
    if (how !== "swap" || !swap(row, at)) { if (how !== "tip") loosen(row, at, how === "all" ? 16 : 1 + Math.floor(rand() * 4)); }
    point(1);
  }
  // Two letters come down in each other's places, and notice.
  function swap(row, at) {
    const mine = lines[1].slice(row.a, row.b).filter((t) => !t.tile && !t.free && !t.trade), pairs = [];
    for (const a of mine) for (const b of mine) if (a.i < b.i && a.ch !== b.ch && b.i - a.i < 6 && Math.abs(a.glyph.wide - b.glyph.wide) < 0.14) pairs.push([a, b]);
    const [a, b] = one(pairs.sort(([p, q], [r, s]) => Math.abs(p.hx + q.hx - 2 * at.hx) - Math.abs(r.hx + s.hx - 2 * at.hx)).slice(0, 4)) || [];
    if (!a) return false;
    const until = page.now + between(1000, 1900);
    for (const [t, to, up] of [[a, b, 9], [b, a, 5]]) { t.trade = { to, until: until + up * 12, up }; t.vy -= page.F * up; }
    return true;
  }
  function breakAt(row, at) {
    const next = lines[2].slice(row.a, row.b).filter((t) => !t.tile).sort((a, b) => Math.abs(a.hx - at.hx) - Math.abs(b.hx - at.hx)), beam = snap.of(row);
    beam.at = one(next.slice(0, 3)).hx; beam.due = page.now + between(60, 170); beam.lasts = between(420, 1100); beam.deep = between(0.16, 0.62);
    point(2);
  }
  // Letters knocked out of the line that is known by heart; they find their places again.
  function loosen(row, at, count) {
    const mine = count > 6 ? lines[1] : lines[1].slice(row.a, row.b);
    for (const t of mine.filter((it) => !it.tile && !it.free).sort((a, b) => Math.abs(a.hx - at.hx) - Math.abs(b.hx - at.hx)).slice(0, count)) {
      const side = Math.sign(t.hx - at.hx) || 1;
      drill.knock(t, page.F * (count > 6 ? side * 1.5 + between(-6, 6) : side * between(1.5, 5)), -page.F * between(3, 8.5), between(260, 900) + (count > 6 ? t.i * 45 : 0));
      t.light = true;
    }
  }

  // ----- One move --------------------------------------------------------------

  function* ply(move, { last, finish }) {
    const [, kind, from, hit, to] = /^(\w)([a-h][1-8])?(x)?([a-h][1-8])$/.exec(move), white = kind < "a";
    const tile = hit ? board.get(to).tile : squareFor(to), man = from ? board.get(from).man : manFor(kind, tile), l = tile.row.l;
    let how = from ? "walk" : brings[white ? "white" : "black"]();
    if (!from && asked === (white ? 4 : 3)) how = white ? "hand" : "lens";
    const falls = (falling = last && finish === "fall"), hard = falls || (!last && (weight() || asked === l)) ? between(0.5, 1) : 0;
    if ((asked < 3 ? l === asked : how !== "walk") || asked === 0) asked = -1;
    if (from) { board.get(from).tile.tile = false; board.delete(from); }
    if (how === "lens") yield* find(man);
    const dark = how === "lens" && !lens.soft;
    if (how === "hand") {
      point(4);
      const hand = fetchWith(man, tile, () => land(man, { tile, force: WEIGHT[kind.toLowerCase()] * 0.6, hard }));
      yield () => !hand.job;
    } else {
      if (how === "twice") { // makes ready, thinks again, and goes
        leap(man, null, { hop: true });
        yield standing(man);
        yield between(40, 420);
      }
      leap(man, tile, { hard: dark ? 0 : hard, victim: hit && board.get(to).man });
      yield standing(man);
    }
    board.set(to, { man, tile });
  }
  // The lens comes in from one end of the line, finds the man, and stays with him on his way.
  function* find(man) {
    const row = man.row, side = rand() < 0.5, all = big();
    lens.open(side ? row.x0 - page.F * between(0, 0.8) : Math.min(page.W, row.x1 + page.F * between(0, 0.8)), row.y - page.F * between(0.1, 0.6));
    lens.soft = !all; lens.wide = between(0.85, 1.35);
    if (all) { lens.trip = [[side ? row.x1 : row.x0, row.y - page.F * 0.34]]; yield () => !lens.trip; }
    lens.watch = man;
    point(3, 2200);
    yield () => Math.abs(lens.x - man.hx - man.even) < page.F * 0.25;
    yield between(180, 520);
    lens.until = page.now + between(350, 1100);
  }
  // A friend's pointer comes in from any side, takes hold of a man and puts him down.
  function fetchWith(man, tile, then, hand = one(crew.hands.filter((h) => h.home)) || crew.hands[0]) {
    const edge = rand() * 3, out = edge < 1 ? { x: page.W + 60, y: page.H * rand() } : edge < 2 ? { x: page.W * between(0.2, 1), y: page.H + 50 } : { x: -70, y: page.H * between(0.3, 1) };
    if (hand.home) Object.assign(hand, { x: out.x, y: out.y, vx: 0, vy: 0, home: false });
    Object.assign(hand, { out, job: { man, tile, then, pull: between(38, 75), bow: between(-0.9, 0.9) }, leave: 0 });
    mover = man;
    return hand;
  }

  // ----- One game, and what comes of it ----------------------------------------

  function* game() {
    const [name, line] = coming || opening(), moves = line.split(" "), finish = ending(), done = kept;
    // Another opening that begins the same way, as far as it does.
    const same = (other) => { let n = 0; while (moves[n] && moves[n] === other[n]) n++; return n; };
    coming = null; kept = 0;
    for (const [n, move] of moves.entries()) {
      if (n < done) continue;
      const last = n === moves.length - 1;
      if (last) { named.textContent = name; named.classList.add("is-on"); }
      yield* ply(move, { last, finish });
      yield last ? 0 : between(450, 1300);
    }
    if (finish === "vary" && !line.includes("x")) {
      coming = opening(([it, other]) => it !== name && same(other.split(" ")) > 0 && same(other.split(" ")) < moves.length);
      if (coming) {
        kept = same(coming[1].split(" "));
        yield between(1300, 2100);
        named.classList.remove("is-on");
        const back = moves.slice(kept).map((move) => move.slice(1)).reverse(), out = back.map((at) => board.get(at));
        for (const at of back) board.delete(at);
        yield* home(out, between(110, 300), {});
        yield between(250, 900);
        return;
      }
    }
    if (finish === "fall") {
      // The ground has gone from under them.
      yield between(260, 420);
      if ([...board.values()].at(-1).tile.l === 1) for (const { tile } of board.values()) if (tile.l === 1) tile.tile = false;
      yield* home(shuffled([...board.values()]), 60, { thrown: 1 });
    } else {
      yield between(1500, 2300);
      named.classList.remove("is-on");
      const out = [...board.values()];
      if (finish === "friends") {
        point(4, 2600);
        const hands = shuffled(crew.hands);
        const busy = [];
        for (const [n, { man, tile }] of out.entries()) { busy.push(fetchWith(man, null, () => { tile.tile = false; }, hands[n])); yield between(60, 260); }
        yield () => busy.every((h) => !h.job);
      } else yield* home(finish === "undo" ? out.reverse() : shuffled(out), finish === "undo" ? between(170, 260) : between(30, 80), {});
    }
    named.classList.remove("is-on");
    board = new Map();
    mover = null;
    const next = after();
    if (next === "parade" && big()) {
      // The last one home sets the whole army off, and the next man steps out of the ranks.
      point(0, 1500);
      army.waves.push({ x: ptr.on ? ptr.x : one(lines[0]).hx, y: rows[0].y, at: page.now });
      yield between(900, 1500);
    } else if (next === "lift") {
      // Some of the friends have a look at their own line; all five only now and then.
      point(4, 1800);
      crew.who = big() ? null : shuffled([0, 1, 2, 3, 4]).slice(0, one([1, 1, 2, 3]));
      crew.call(between(900, 2300));
      yield between(1500, 2900);
    } else yield between(900, 2300);
  }
  function* home(out, gap, how) {
    for (const { man, tile } of out) { tile.tile = false; leap(man, null, how); yield gap * between(0.6, 1.5); }
    yield () => out.every(({ man }) => !man.post);
  }

  const quiet = {
    at: Infinity, act: null,
    step() {
      if (page.now < quiet.at) return;
      if (until) { if (!until() && page.now < wait) return; } else if (page.now < wait) return;
      show ||= game();
      const { value, done } = show.next();
      until = typeof value === "function" ? value : null;
      wait = page.now + (done ? 0 : until ? 5000 : value);
      if (done) show = null;
    },
    walk(ms) {
      for (const row of rows) {
        if (row.l !== 1 && row.l !== 2) continue;
        // The words make room for the squares laid in them, and the gaps between words take some of it.
        const mine = lines[row.l].slice(row.a, row.b), laid = mine.filter((t) => t.tile && !t.free);
        for (const t of mine) t.shift = laid.reduce((sum, it) => sum + Math.sign(t.i - it.i) * Math.max(0, TILE + 0.07 - it.glyph.wide) / 2 * page.F * 0.62 ** Math.abs(t.word - it.word), 0);
        if (laid.length) for (const t of mine) if (!t.free) t.tx += t.shift;
        for (const t of laid) { t.tm = 1; t.ty += -page.F * 0.3; t.soft = true; t.k = 260; t.d = 22; }
      }
      // They watch whoever moves, or a pointer that rests beside them.
      const eye = ptr.on && !ptr.touch ? ptr : mover && { x: mover.hx + mover.x, y: mover.hy + mover.y };
      tips = tips.filter(({ at }) => page.now - at < 1500);
      for (const { row, x, to, at, far } of tips) for (const t of lines[1].slice(row.a, row.b)) {
        const off = (t.hx - x) * to, since = page.now - at - off / page.F * 75;
        if (off > page.F * 0.2 && off < far && !t.free && !t.tile && since > 0 && since < 230) t.tr = to * 0.62 * (1 - off / far * 0.5);
      }
      for (const t of lines[1]) if (t.trade) {
        if (t.free || page.now > t.trade.until) { if (!t.free) t.vy -= page.F * (14 - t.trade.up); t.trade = null; continue; }
        t.tx += t.trade.to.hx + t.trade.to.shift - t.hx - t.shift; t.k = 130; t.d = 17;
      }
      for (const t of tokens) {
        t.tz = t.tile && !t.free ? TILE : 1;
        if (!t.piece) continue;
        const x = t.hx + t.x, sees = eye && t.roam && t !== mover ? clamp((eye.x - x) / (page.F * 3), -1, 1) : 0;
        t.face += ((sees > 0.12 && /n/i.test(t.piece) ? -1 : 1) - t.face) * (1 - Math.exp(-ms / 90));
        if (t.grab) carried(t);
        else if (t.post) step(t, sees);
      }
    },
    // Everybody home at once, from wherever they are; and it goes on with what the line that was touched is about.
    stop(rest = 3200, line = -1) {
      for (const t of tokens) { t.post = null; t.grab = null; t.tile = false; t.leaping = false; t.trade = null; }
      for (const h of crew.hands) if (h.job) { h.job = null; h.leave = page.now + 1; }
      lens.watch = null; crew.who = null;
      named.classList.remove("is-on");
      board = new Map(); show = null; until = null; mover = null; coming = null; kept = 0; tips = []; wait = 0;
      if (line >= 0) asked = line;
      quiet.act = null;
      quiet.at = page.now + rest;
    },
  };
  function carried(t) {
    const h = t.grab;
    t.tm = 1; t.roam = true; t.airy = true; t.soft = true; t.k = 520; t.d = 34;
    t.tz = h.job?.tile ? 0.86 * TILE / MAN : 1;
    t.tx = h.x - t.hx + page.F * 0.05; t.ty = h.y - t.hy + page.F * 0.3; t.tr = clamp(-h.vx / (page.F * 14), -0.5, 0.5);
  }
  function step(t, sees) {
    const { post } = t, { tile } = post, x = tile ? tile.hx + (post.down ? tile.x : tile.shift) : t.hx, y = tile ? tile.hy + (post.down ? tile.y + page.F * 0.246 : -page.F * 0.054) : t.hy;
    const raw = clamp((page.now - post.at) / post.ms, 0, 1), k = raw < 0.5 ? 2 * raw * raw : 1 - (2 - 2 * raw) ** 2 / 2;
    t.tm = 1; t.airy = false;
    t.tz = tile ? 0.86 * TILE / MAN : 1;
    t.tx = x - t.hx; t.ty = y - t.hy; t.soft = true; t.k = post.down ? 700 : 420; t.d = post.down ? 46 : 34;
    t.tr = (tile && post.down ? tile.r : 0) + sees * 0.13;
    if (raw < 1) {
      const px = t.x, py = t.y, up = post.hops > 1 ? Math.abs(Math.sin(k * Math.PI * post.hops)) : Math.sin(k * Math.PI);
      t.x = lerp(post.x0, x, k) - t.hx + Math.sin(k * Math.PI) * post.bow * page.F; t.y = lerp(post.y0, y, k) - up * post.high * page.F - t.hy;
      if (post.spin) t.r = post.spin * k * Math.PI * 2;
      t.vx = (t.x - px) / Math.max(1, page.ms) * 1000; t.vy = (t.y - py) / Math.max(1, page.ms) * 1000; t.own = t.leaping = true;
      if (tile && raw > 0.5) tile.tile = true;
      // Taken: sent flying, all the way home.
      if (post.victim && raw > 0.84) { leap(post.victim, null, { thrown: 1 }); mover = t; post.victim = null; }
    } else if (t.leaping) {
      t.leaping = false; t.vx = t.vy = 0; if (post.spin) t.r = t.vr = 0;
      post.down = true;
      land(t, post);
      if (!tile) { t.post = null; t.tm = 0; }
    }
  }
  return quiet;
}
