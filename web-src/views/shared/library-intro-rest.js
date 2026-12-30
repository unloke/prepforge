import { kick } from "./library-intro-acts.js";
import { MAN, TILE, clamp } from "./library-intro-forms.js";
import { lerp } from "./stage.js";

// The page is a board already: your men above, the opponent's below, and between
// them the letters that will be its squares. So one of your men steps out onto a
// letter, which turns into its square, and one of theirs answers. After a few
// moves they are taken back. The next time, a line does its part; then another
// opening. A hand on the page, or a mouse that moves, sends everybody home.

// What the text plays while nobody touches it.
const OPENINGS = [
  ["Italian Game", "Pe4 pe5 Nf3 nc6 Bc4"], ["Queen's Gambit Declined", "Pd4 pd5 Pc4 pe6"], ["Sicilian Defense", "Pe4 pc5 Nf3 pd6"],
  ["King's Indian Defense", "Pd4 nf6 Pc4 pg6"], ["French Defense", "Pe4 pe6 Pd4 pd5"], ["London System", "Pd4 pd5 Bf4 nf6"], ["English Opening", "Pc4 pe5 Nc3 nf6"],
];

export function createRest(page, acts, named) {
  const { tokens, lines, rows } = page;
  const quiet = {
    at: Infinity, turn: 0, moves: null, out: [], ply: 0,
    // The letter that is the square a man goes to, not one beside a square already laid.
    squareFor(name) {
      const rank = Number(name[1]), l = rank < 5 ? 1 : 2, mine = rows.filter((row) => row.l === l), row = mine[mine.length > 1 ? (rank - 1) % 2 : 0];
      const x = lerp(row.x0, row.x1, (7.5 - "abcdefgh".indexOf(name[0])) / 8); // seen from the opponent's side, as they sit below
      const free = lines[l].slice(row.a, row.b).filter((t) => quiet.out.every(({ tile }) => tile.row !== row || Math.abs(tile.hx - t.hx) > page.F * 0.95));
      return free.sort((a, b) => Math.abs(a.hx - x) - Math.abs(b.hx - x))[0];
    },
    play(move) {
      const kind = move[0], tile = quiet.squareFor(move.slice(1)), line = kind < "a" ? lines[0] : lines[3];
      const man = line.filter((t) => t.piece === kind && !t.post).sort((a, b) => Math.hypot(a.hx - tile.hx, a.hy - tile.hy) - Math.hypot(b.hx - tile.hx, b.hy - tile.hy))[0];
      quiet.out.push({ man, tile });
      quiet.leap(man, { x: tile.hx, y: tile.hy - page.F * 0.054 }, tile);
    },
    leap(man, to, tile) {
      Object.assign(man, { roam: true, post: { ...to, tile, x0: man.hx + man.x, y0: man.hy + man.y, at: page.now, ms: /n/i.test(man.piece) ? 520 : 440 } });
    },
    step() {
      if (page.now < quiet.at) return;
      if (!quiet.moves) {
        // What went before is let to come to rest, and the text to be read, but it never stands still for long.
        if (page.still < 750 && page.now < quiet.at + 3000) return;
        // An opening and a line by turns.
        const n = quiet.turn++;
        if (n % 2) { const l = (n >> 1) % 5, t = lines[l][[4, 7, 10, 3, 7][l]]; quiet.act = { l, until: page.now + 1900 }; acts[l].tap(t.hx, t.hy - page.F * 0.3); quiet.at = page.now + 1900; return; }
        const [name, moves] = OPENINGS[(n >> 1) % OPENINGS.length];
        Object.assign(quiet, { moves: moves.split(" "), ply: 0, name });
      }
      if (quiet.ply < quiet.moves.length) {
        quiet.play(quiet.moves[quiet.ply++]);
        const last = quiet.ply === quiet.moves.length;
        if (last) { named.textContent = quiet.name; named.classList.add("is-on"); }
        quiet.at = page.now + (last ? 2600 : 1050);
        return;
      }
      // Taken back, the last one first.
      named.classList.remove("is-on");
      const { man, tile } = quiet.out.pop();
      tile.tile = false;
      quiet.leap(man, { x: man.hx, y: man.hy }, null);
      quiet.at = page.now + 150;
      if (!quiet.out.length) { quiet.moves = null; quiet.at = page.now + 500; }
    },
    // Each kind goes its own way: a pawn in two steps, a knight high over the others, the rest straight.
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
        if (!t.post) continue;
        const { y, x0, y0, at, ms, tile } = t.post, x = t.post.x + (tile?.shift || 0), raw = clamp((page.now - at) / ms, 0, 1), k = raw < 0.5 ? 2 * raw * raw : 1 - (2 - 2 * raw) ** 2 / 2;
        t.tm = 1;
        t.tz = tile ? 0.86 * TILE / MAN : 1;
        t.tx = x - t.hx; t.ty = y - t.hy; t.soft = true; t.k = 420; t.d = 34;
        if (raw < 1) {
          const kind = t.piece.toLowerCase(), high = kind === "p" ? Math.abs(Math.sin(k * Math.PI * 2)) * 0.2 : kind === "n" ? Math.sin(k * Math.PI) * 0.75 : Math.sin(k * Math.PI) * 0.12;
          const px = t.x, py = t.y;
          t.x = lerp(x0, x, k) - t.hx; t.y = lerp(y0, y, k) - high * page.F - t.hy;
          t.vx = (t.x - px) / Math.max(1, page.ms) * 1000; t.vy = (t.y - py) / Math.max(1, page.ms) * 1000; t.own = true; t.leaping = true;
          if (tile && raw > 0.5) tile.tile = true;
        } else if (t.leaping) {
          t.leaping = false; t.vx = t.vy = 0; kick(t, 5);
          if (!tile) { t.post = null; t.tm = 0; }
        }
      }
    },
    // Everybody home at once, from wherever they are.
    stop(rest = 3200) {
      if (quiet.moves || quiet.out.length) {
        for (const t of tokens) { t.post = null; t.tile = false; t.leaping = false; }
        named.classList.remove("is-on");
        Object.assign(quiet, { moves: null, out: [] });
      }
      quiet.act = null;
      quiet.at = page.now + rest;
    },
  };
  return quiet;
}
