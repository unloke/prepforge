import { Chess } from "chess.js";
import { OPENINGS } from "../../openings.js";
import { kick } from "./library-intro-acts.js";
import { MAN, TILE, clamp, smooth } from "./library-intro-forms.js";
import { lerp } from "./stage.js";

// The page is a board already: your men above, the opponent's below, and between them
// the letters that are its squares. While nobody touches it, openings are played there,
// one man at a time. None is cleared away for the next: the moves that differ are taken
// back and others are played instead, as in the repertoire this app is for. So there is
// one thing to watch, and what makes it new is the chess.

const FAMILY = 4; // openings that begin alike, before another first move is made
const ODD = /Damiano|Wayward|Latvian|Elephant|Englund|Owen|Blackmar|Snake|^(Open|Closed) Game|^Indian/; // jokes, and names that say too little

// The app's quiet openings that are short enough to read.
export const shortOpenings = () => OPENINGS.filter(({ name, line }) => !ODD.test(name) && line.length > 1 && line.length < 6 && !line.some((san) => /[x+O]/.test(san)));
// A line's moves as squares.
export function movesOf(line) {
  const chess = new Chess();
  return line.map((san) => { const { from, to, piece, color } = chess.move(san); return { san, from, to, kind: color === "w" ? piece.toUpperCase() : piece }; });
}
const alike = (sans, moves) => { let n = 0; while (moves[n] && moves[n].san === sans[n]) n++; return n; };

export function createRest(page, acts, named) {
  const { tokens, lines, rows, rand } = page;
  const between = (a, b) => a + rand() * (b - a), one = (list) => list[Math.floor(rand() * list.length)];
  let book = null, unseen = [], last = null, show = null, wait = 0, line = [], board = new Map();

  // The letter that becomes the square a man goes to: thereabouts, and never beside one already laid.
  function squareFor(name) {
    const rank = Number(name[1]), l = rank < 5 ? 1 : 2, mine = rows.filter((row) => row.l === l), row = mine[mine.length > 1 ? (rank - 1) % 2 : 0];
    const x = lerp(row.x0, row.x1, (7.5 - "abcdefgh".indexOf(name[0])) / 8); // seen from the opponent's side, as they sit below
    const free = lines[l].slice(row.a, row.b).filter((t) => [...board.values()].every(({ tile }) => tile.row !== row || Math.abs(tile.hx - t.hx) > page.F * 0.95));
    return one(free.sort((a, b) => Math.abs(a.hx - x) - Math.abs(b.hx - x)).slice(0, 2));
  }
  const manFor = (kind, tile) => one(lines[kind < "a" ? 0 : 3].filter((t) => t.piece === kind && !t.post).sort((a, b) => Math.hypot(a.hx - tile.hx, a.hy - tile.hy) - Math.hypot(b.hx - tile.hx, b.hy - tile.hy)).slice(0, 2));

  // One movement: he stands up out of his letter, gathers himself, goes his own way and
  // comes down. A pawn takes as many steps as squares, a knight jumps, the others glide.
  function go(man, tile, { steps = 1, ready = 330 } = {}) {
    const kind = man.piece.toLowerCase(), far = Math.hypot((tile || man).hx - man.hx - man.x, (tile || man).hy - man.hy - man.y) / page.F;
    if (man.post) man.post.tile.tile = false;
    man.roam = true;
    man.post = { tile, x0: man.hx + man.x, y0: man.hy + man.y, at: page.now + ready, ms: (kind === "n" ? 720 : 520 + steps * 60) * clamp(0.75 + far * 0.1, 0.8, 1.3), steps, stage: 0 };
    return ready + man.post.ms;
  }

  // ----- What is played --------------------------------------------------------

  const stepsOf = ({ kind, from, to }) => (/p/i.test(kind) ? Math.abs(from[1] - to[1]) : 1);
  function* play({ name, line: sans }) {
    const moves = movesOf(sans);
    for (const move of moves.slice(line.length)) {
      const old = board.get(move.from), tile = squareFor(move.to), man = old?.man || manFor(move.kind, tile);
      board.delete(move.from);
      board.set(move.to, { man, tile, old });
      line.push(move);
      // Some moves are known at once, others are thought about.
      yield go(man, tile, { steps: stepsOf(move), ready: one([300, 360, 420, 900]) });
      if (line.length < moves.length) yield between(360, 1000);
    }
    named.textContent = name;
    named.classList.add("is-on");
    yield between(2100, 2900);
    named.classList.remove("is-on");
  }
  function* takeBack(to) {
    while (line.length > to) {
      const move = line.pop(), { man, old } = board.get(move.to);
      board.delete(move.to);
      if (old) board.set(move.from, old);
      yield go(man, old?.tile, { steps: stepsOf(move), ready: 170 }) + (line.length > to ? 60 : 420);
    }
  }
  // Next comes what has most in common with what stands; after a few of those, another first move.
  function* openings() {
    book ||= shortOpenings();
    for (let n = 0; ; n++) {
      if (!unseen.length) unseen = [...book];
      const near = unseen.map((it) => [it, alike(it.line, line)]), kin = Math.max(...near.map(([, same]) => same));
      const fresh = near.filter(([it]) => it.line[0] !== last?.line[0]);
      const [next, same] = one(n % FAMILY && kin ? near.filter(([, it]) => it === kin) : fresh.length ? fresh : near);
      unseen.splice(unseen.indexOf(next), 1);
      yield* takeBack(same);
      yield* play((last = next));
    }
  }

  const quiet = {
    at: Infinity,
    step() {
      if (page.now < quiet.at || page.now < wait) return;
      show ||= openings();
      wait = page.now + show.next().value;
    },
    walk() {
      for (const row of rows) {
        if (row.l !== 1 && row.l !== 2) continue;
        // The words make room for the squares laid in them, and the gaps between words take some of it.
        const mine = lines[row.l].slice(row.a, row.b), laid = mine.filter((t) => t.tile && !t.free);
        for (const t of mine) t.shift = laid.reduce((sum, it) => sum + Math.sign(t.i - it.i) * Math.max(0, TILE + 0.07 - it.glyph.wide) / 2 * page.F * 0.62 ** Math.abs(t.word - it.word), 0);
        if (laid.length) for (const t of mine) if (!t.free) t.tx += t.shift;
        for (const t of laid) { t.tm = 1; t.ty += -page.F * 0.3; t.soft = true; t.k = 260; t.d = 22; }
      }
      for (const t of tokens) {
        t.tz = t.tile && !t.free ? TILE : 1;
        if (t.post) step(t);
      }
    },
    // Everybody home at once, from wherever they are.
    stop(rest = 3200) {
      for (const t of tokens) { t.post = null; t.tile = false; }
      named.classList.remove("is-on");
      board = new Map(); line = []; show = null; wait = 0;
      quiet.at = page.now + rest;
    },
  };
  function step(t) {
    const { post } = t, { tile, x0, y0 } = post, down = post.stage === 3, kind = t.piece.toLowerCase();
    const x = tile ? tile.hx + (down ? tile.x : tile.shift) : t.hx, y = tile ? tile.hy + (down ? tile.y + page.F * 0.246 : -page.F * 0.054) : t.hy;
    const raw = (page.now - post.at) / post.ms;
    t.tm = 1; t.soft = t.airy = true;
    if (raw < 0) { // stands up, then bends his knees
      t.tx = x0 - t.hx; t.ty = y0 - t.hy; t.k = 420; t.d = 34;
      if (page.now > post.at - 130 && !post.stage) { post.stage = 1; kick(t, 6.5); }
      return;
    }
    t.tz = tile ? 0.86 * TILE / MAN : 1;
    t.tx = x - t.hx; t.ty = y - t.hy; t.k = down ? 700 : 420; t.d = down ? 46 : 34;
    if (raw < 1) {
      if (post.stage < 2) { post.stage = 2; kick(t, -5); }
      const k = raw < 0.5 ? 2 * raw * raw : 1 - (2 - 2 * raw) ** 2 / 2, px = t.x, py = t.y, leaps = kind === "n";
      // The knight goes the way it moves: straight on, then to the side.
      const kx = leaps ? smooth((raw - 0.3) / 0.7) : k, ky = leaps ? smooth(raw / 0.72) : k, up = leaps ? Math.sin(Math.PI * raw) : Math.abs(Math.sin(k * Math.PI * post.steps));
      t.x = lerp(x0, x, kx) - t.hx; t.y = lerp(y0, y, ky) - up * (leaps ? 1.05 : kind === "p" ? 0.36 : 0.08) * page.F - t.hy;
      t.vx = (t.x - px) / Math.max(1, page.ms) * 1000; t.vy = (t.y - py) / Math.max(1, page.ms) * 1000; t.own = true;
      t.r = clamp(t.vx / page.F * (leaps ? 0.05 : 0.035), -0.3, 0.3) * Math.sin(Math.PI * raw);
      if (tile && raw > 0.45) tile.tile = true;
    } else if (post.stage < 3) {
      post.stage = 3; post.landed = page.now; t.vx = t.vy = t.vr = 0;
      kick(t, kind === "n" ? 9 : 6);
      if (tile) { tile.vy += page.F * (kind === "n" ? 5 : 3); kick(tile, 3); }
    } else if (!tile && page.now > post.landed + 170) { t.post = null; t.tm = 0; t.airy = false; kick(t, 3); }
  }
  return quiet;
}
