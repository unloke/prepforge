// Deterministic large repertoires for the review tour: our side plays one move,
// the opponent fans out (3 replies early, 2 mid, 1 late), to a fixed depth.
// Moves are chosen by a simple development-first heuristic, not by an engine.
import { Chess } from "chess.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const CENTER = new Set(["d4", "e4", "d5", "e5", "c4", "c5", "f4", "f5", "c3", "c6", "f3", "f6"]);
const HOME = { n: ["b1", "g1", "b8", "g8"], b: ["c1", "f1", "c8", "f8"] };
function score(m, ply) {
  let s = 0;
  if (ply < 6 && m.piece === "p" && ["d4", "e4", "d5", "e5", "c4", "c5", "e6", "c6", "d6", "g6"].includes(m.to)) s += 3;
  if ((m.piece === "n" || m.piece === "b") && ply < 16 && !HOME[m.piece].includes(m.from)) s -= 3;
  if (m.piece === "n" && /^[ah]/.test(m.to)) s -= 2;
  if (CENTER.has(m.to)) s += 3;
  if (m.piece === "n" || m.piece === "b") s += 2.5;
  if (m.san.startsWith("O-O")) s += 4;
  if (m.piece === "q" && ply < 12) s -= 3;
  if (m.piece === "k" && !m.san.startsWith("O-O")) s -= 5;
  if (m.captured) s += 2;
  if (m.piece === "p" && /[ah]/.test(m.to[0])) s -= 1;
  return s;
}
export function buildTree({ color, depth = 18, seed = 1, fan = (ply) => (ply < 6 ? 3 : ply < 12 ? 2 : 1) }) {
  const r = rng(seed);
  const own = color === "white" ? "w" : "b";
  function expand(chess, ply) {
    if (ply >= depth || chess.isGameOver()) return [];
    const moves = chess.moves({ verbose: true }).map((m) => ({ m, s: score(m, ply) + r() * 2.5 })).sort((a, b) => b.s - a.s);
    const n = chess.turn() === own ? 1 : Math.min(fan(ply), moves.length);
    return moves.slice(0, n).map(({ m }) => { chess.move(m.san); const kids = expand(chess, ply + 1); chess.undo(); return { san: m.san, ply, kids }; });
  }
  return expand(new Chess(), 0);
}
function countNodes(nodes) { return nodes.reduce((a, n) => a + 1 + countNodes(n.kids), 0); }
function num(ply, forceBlack) { return ply % 2 === 0 ? `${ply / 2 + 1}. ` : forceBlack ? `${(ply + 1) / 2}... ` : ""; }
function line(nodes, forceNum) {
  // nodes: siblings at the same ply. First is main, rest become variations.
  if (!nodes.length) return "";
  const [main, ...alts] = nodes;
  let out = num(main.ply, forceNum) + main.san;
  for (const a of alts) out += ` (${num(a.ply, true)}${a.san}${a.kids.length ? " " + line(a.kids, false) : ""})`;
  if (main.kids.length) out += " " + line(main.kids, alts.length > 0);
  return out;
}
export function repertoirePgn(opts) {
  const tree = buildTree(opts);
  return { pgn: `[Event "${opts.name || "Seed"}"]\n\n${line(tree, false)} *`, nodes: countNodes(tree) };
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  for (const [color, seed] of [["white", 7], ["black", 11], ["black", 23]]) {
    const { pgn, nodes } = repertoirePgn({ color, seed });
    console.log(color, seed, nodes, pgn.length);
  }
}

// Games for the fake Lichess. `player` follows the repertoire tree, and in some
// games leaves it on an own move (forgotten prep) or the opponent leaves it.
export function gamesFromTree({ color, seed, n, player, opponent, startMs }) {
  const r = rng(seed * 97 + 3);
  const tree = buildTree({ color, seed });
  const own = color === "white" ? "w" : "b";
  const out = [];
  for (let g = 0; g < n; g++) {
    const chess = new Chess();
    let nodes = tree, deviateAt = r() < 0.45 ? 4 + Math.floor(r() * 10) : 99;
    for (let ply = 0; ply < 44 && !chess.isGameOver(); ply++) {
      const legal = chess.moves();
      let san;
      if (nodes.length) {
        const pick = nodes[Math.floor(r() * nodes.length)];
        if (chess.turn() === own && ply >= deviateAt) { const others = legal.filter((m) => m !== pick.san); san = others[Math.floor(r() * others.length)]; nodes = []; }
        else { san = pick.san; nodes = pick.kids; }
      } else {
        const scored = chess.moves({ verbose: true }).map((m) => ({ m, s: score(m, ply) + r() * 4 })).sort((a, b) => b.s - a.s);
        san = scored[0].m.san;
      }
      chess.move(san);
    }
    const white = color === "white" ? player : opponent, black = color === "white" ? opponent : player;
    const winner = r() < 0.45 ? "white" : r() < 0.8 ? "black" : null;
    const id = `rv${color[0]}${seed}${String(g).padStart(4, "0")}`;
    const lastMoveAt = startMs - g * 3_600_000 * (3 + Math.floor(r() * 20));
    const result = winner === "white" ? "1-0" : winner === "black" ? "0-1" : "1/2-1/2";
    const d = new Date(lastMoveAt);
    const date = `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}`;
    chess.header("Event", "Rated blitz game", "Site", `https://lichess.org/${id}`, "Date", date, "UTCDate", date, "UTCTime", d.toISOString().slice(11, 19),
      "White", white, "Black", black, "Result", result, "TimeControl", "180+2", "Termination", "Normal", "Variant", "Standard");
    out.push({ id, white, black, winner, lastMoveAt, pgn: chess.pgn() });
  }
  return out;
}

// A scouted opponent with stable preferences (its own seed), mixed colours.
export function opponentGames({ name, n, seed, startMs }) {
  const r = rng(seed);
  const prefs = new Map();
  const out = [];
  for (let g = 0; g < n; g++) {
    const chess = new Chess();
    const oppWhite = g % 2 === 0;
    for (let ply = 0; ply < 40 && !chess.isGameOver(); ply++) {
      const moves = chess.moves({ verbose: true });
      const isOpp = (chess.turn() === "w") === oppWhite;
      const key = chess.fen().split(" ").slice(0, 4).join(" ");
      let san;
      if (isOpp && ply < 16) {
        if (!prefs.has(key)) prefs.set(key, moves.map((m) => ({ m, s: score(m, ply) + r() * 3 })).sort((a, b) => b.s - a.s).slice(0, 2).map((x) => x.m.san));
        const p = prefs.get(key); san = r() < 0.8 ? p[0] : p[p.length - 1];
      } else {
        const scored = moves.map((m) => ({ m, s: score(m, ply) + r() * (ply < 8 ? 6 : 4) })).sort((a, b) => b.s - a.s);
        san = scored[0].m.san;
      }
      chess.move(san);
    }
    const other = `Rival${g % 17}`;
    const white = oppWhite ? name : other, black = oppWhite ? other : name;
    const winner = r() < 0.45 ? "white" : r() < 0.8 ? "black" : null;
    const result = winner === "white" ? "1-0" : winner === "black" ? "0-1" : "1/2-1/2";
    const id = `sc${seed}${String(g).padStart(5, "0")}`;
    const lastMoveAt = startMs - g * 3_600_000 * 7;
    const d = new Date(lastMoveAt);
    const date = `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}`;
    chess.header("Event", "Rated blitz game", "Site", `https://lichess.org/${id}`, "Date", date, "UTCDate", date, "UTCTime", d.toISOString().slice(11, 19),
      "White", white, "Black", black, "Result", result, "TimeControl", "180+2", "WhiteElo", "1850", "BlackElo", "1870", "Termination", "Normal", "Variant", "Standard");
    out.push({ id, white, black, winner, lastMoveAt, pgn: chess.pgn() });
  }
  return out;
}
