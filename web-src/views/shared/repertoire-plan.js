// Where White's army is headed, for every move that White can make. From a position
// it finds the setup that a few sensible moves lead to: the center claimed, the men
// on squares where they see something and keep the man just played company, the king
// castled. It knows no openings. It walks White's own quiet moves one after the
// other, keeps the walks that stand best, and says where each man has come to. The
// other side's men stay where they are, and what they attack is avoided.
//
// Squares are 0 (a1) to 63 (h8). White's men are 1 to 6, the other side's -1 to -6.

const WALK = 5, WIDE = 9; // how many moves ahead, and how many walks it keeps
const STEP = 11, STAY = 6; // a move's cost, and what a man is worth where it is already headed
const CAST = 3, CROWD = 4; // how many men show where they go, and with those that must make way for them
const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
const WORTH = [0, 1, 3, 3, 5, 9, 99], LETTERS = " PNBRQK";
const nameOf = (square) => "abcdefgh"[square & 7] + ((square >> 3) + 1);
const squareOf = (name) => name.charCodeAt(0) - 97 + (name.charCodeAt(1) - 49) * 8;
const at = (file, rank) => (file >= 0 && file < 8 && rank >= 0 && rank < 8 ? rank * 8 + file : -1);
const ways = (list) => Array.from({ length: 64 }, (_, square) => list.map(([df, dr]) => at((square & 7) + df, (square >> 3) + dr)).filter((to) => to >= 0));
const DIRECTIONS = [[1, 1], [1, -1], [-1, -1], [-1, 1], [1, 0], [0, 1], [-1, 0], [0, -1]]; // aslant first
const JUMPS = ways([[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]), NEXT = ways(DIRECTIONS);
const UP = ways([[1, 1], [-1, 1]]), DOWN = ways([[1, -1], [-1, -1]]);
const RAYS = Array.from({ length: 64 }, (_, square) => DIRECTIONS.map(([df, dr]) => { const ray = []; for (let i = 1, to; (to = at((square & 7) + df * i, (square >> 3) + dr * i)) >= 0; i++) ray.push(to); return ray; }));
const [B2, C2, D2, E2, F2, G2, A3, B3, C3, D3, E3, F3, G3, H3, C4, D4, E4, F4, G4, H4, A4, B4, B5, C5, D5, E5, F7, G1] = "b2 c2 d2 e2 f2 g2 a3 b3 c3 d3 e3 f3 g3 h3 c4 d4 e4 f4 g4 h4 a4 b4 b5 c5 d5 e5 f7 g1".split(" ").map(squareOf);
const table = (names, rest) => { const all = new Float32Array(64).fill(rest); for (const [name, much] of Object.entries(names)) all[squareOf(name)] = much; return all; };
const KNIGHT = table({ f3: 52, c3: 46, e2: 24, d2: 27, b3: 14, g3: 16, d4: 40, e4: 40, d5: 50, e5: 50, c4: 30, f4: 28, c5: 30, f5: 40, e3: 24, d3: 20, b1: 0, g1: 0 }, 4);
const QUEEN = table({ e2: 15, d2: 14, c2: 15, b3: 14, f3: 14, d3: 10, a4: 8, g4: 8, h5: 4, e1: 8, c1: 4, d1: 0 }, -14);
const SALT = Int32Array.from({ length: 64 * 7 }, (_, i) => Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(i + 77, 0x85ebca6b));

// How many men of a side (1 or -1) attack a square, and what the cheapest is worth.
let least = 0;
function hits(board, square, side) {
  let count = 0;
  least = 1000;
  const meet = (kind) => { count++; if (WORTH[kind] < least) least = WORTH[kind]; };
  for (const from of side > 0 ? DOWN[square] : UP[square]) if (board[from] === P * side) meet(P);
  for (const from of JUMPS[square]) if (board[from] === N * side) meet(N);
  for (const from of NEXT[square]) if (board[from] === K * side) meet(K);
  for (let way = 0; way < 8; way++) for (const from of RAYS[square][way]) {
    const man = board[from] * side;
    if (!board[from]) continue;
    if (man === Q || man === (way < 4 ? B : R)) meet(man);
    break;
  }
  return count;
}
// What stands to be lost on a square that White holds.
function risk(board, square, feared) {
  if (!feared[square]) return 0;
  const foes = hits(board, square, -1), cheap = least, own = WORTH[board[square]];
  if (!foes) return 0;
  if (cheap < own) return own - cheap;
  const friends = hits(board, square, 1);
  return own === 1 && cheap > 1 ? (friends ? 0 : 1) : friends >= foes ? 0 : own;
}
// The squares that the other side could reach if White's men were not there.
function fearedOn(board) {
  const bare = board.map((man) => (man > 0 ? 0 : man)), feared = new Uint8Array(64);
  for (let square = 0; square < 64; square++) feared[square] = hits(bare, square, -1) ? 1 : 0;
  return feared;
}
// The squares a man attacks that matter: the other side's men, the middle, and f7.
function* aims(board, square, man) {
  const counts = (to) => board[to] < 0 || to === D5 || to === E5 || to === F7 || to === D4 || to === E4;
  if (man === P || man === N || man === K) { for (const to of (man === P ? UP : man === N ? JUMPS : NEXT)[square]) if (counts(to)) yield to; return; }
  for (let way = man === R ? 4 : 0; way < (man === B ? 4 : 8); way++) for (const to of RAYS[square][way]) { if (counts(to)) yield to; if (board[to]) break; }
}

// How well White's men stand together. The pawns decide what goes with what.
function worthOf(board, castled, scene) {
  const e4 = board[E4] === P, d4 = board[D4] === P, c4 = board[C4] === P, f4 = board[F4] === P, c3 = board[C3] === P, flank = board[G3] === P || board[G4] === P, wing = board[B3] === P || board[B4] === P;
  let sum = 0;
  // A center pawn first; a second beside it where nothing stands in its way.
  if (e4 && d4) sum += board[D5] === -P || board[E5] === -P || board[C5] === -P ? 78 : 98;
  else if (e4) sum += 62 + (board[D3] === P ? 24 : 0) + (c3 ? 10 : 0);
  else if (d4) sum += 62 + (board[E3] === P ? 22 : 0) + (c3 ? 4 : 0);
  else sum += board[D3] === P ? 26 : board[E3] === P ? 18 : 0;
  if (e4 && d4 && c4) sum += 4;
  else if (c4) sum += d4 ? 22 : e4 ? -4 : 20;
  if (f4) sum += e4 && !d4 ? 12 : 4;
  sum += (board[E5] === P ? 58 : 0) + (board[D5] === P ? 58 : 0);
  // What a man already out asks of the pawns.
  if (f4 && (board[E2] === N || board[H3] === N)) sum += 34;
  if (f4 && e4 && board[C3] === N && board[F3] !== N) sum += 10;
  if ((board[D2] === N || board[A3] === N) && (c4 || c3)) sum += 18;
  if (board[B5] === B && c3) sum += 24;
  if ((board[D3] === B || board[E2] === B) && c4) sum += 10;
  if (board[D3] === B && d4 && board[E3] === P) sum += 16;
  sum += (flank ? -14 : 0) + (wing ? -14 : 0) + (board[F3] === P ? -34 : 0) + (board[H3] === P || board[H4] === P ? -13 : 0) + (board[A3] === P || board[A4] === P ? -13 : 0);
  for (let square = 0; square < 64; square++) {
    const man = board[square];
    if (man <= 0) continue;
    const file = square & 7, rank = square >> 3;
    if (man === N) {
      sum += KNIGHT[square];
      // Not in its own c pawn's way where that belongs beside the d pawn.
      if (square === C3 && board[C2] === P && d4 && !e4) sum -= 26;
      if (square === F3 && board[F2] === P && e4 && c4) sum -= 26;
    } else if (man === B) {
      let sees = 0;
      for (let way = 0; way < 4; way++) for (const to of RAYS[square][way]) {
        sees += board[to] <= 0 ? (to > 31 ? 7 : 3) : board[to] === P ? 0 : 3;
        if (board[to]) break;
      }
      sum += Math.min(52, sees) * (rank ? 1 : 0.35) + (rank ? 14 : 0);
      if ((file === 3 && board[D2] === P) || (file === 4 && board[E2] === P)) sum -= 60;
      if (file === 0 || file === 7 || rank > 4) sum -= 20;
      if (square === G2 && flank) sum += c4 || (!e4 && !d4) ? 46 : 34;
      if (square === B2 && wing) sum += 40;
    } else if (man === Q) sum += QUEEN[square];
    else if (man === R && castled) {
      let own = false, foe = false;
      for (let to = file; to < 64; to += 8) { if (board[to] === P) own = true; if (board[to] === -P) foe = true; }
      sum += own ? (file === 3 || file === 4 ? 13 : 0) : foe ? 16 : 24;
    }
    // Two that look at the same thing are worth more than one.
    if (man !== K && square !== scene.held) for (const to of aims(board, square, man)) sum += scene.focus[to];
    if (man !== K) sum -= 34 * risk(board, square, scene.feared);
  }
  // A king behind pawns that have not run away.
  return sum + (castled ? 74 - (board[G1] === K && board[G2] !== P && board[G2] !== B ? 26 : 0) : 0);
}

// The setup from a position in which `held` has just been played, as a list of
// [from, to, when]: `origin` says where each man stood before that.
function setupOf(board, may, castled, origin, held, keep) {
  const focus = new Float32Array(64), scene = { held, focus, feared: fearedOn(board) };
  if (held >= 0) {
    for (const to of aims(board, held, board[held])) focus[to] = board[to] < 0 ? 18 : 8;
    if (scene.feared[held]) focus[held] = 12;
  }
  const kept = (state) => { let sum = 0; for (const [man, to] of keep) if (state[to] === man) sum += STAY; return sum; };
  const first = { board, origin, out: new Uint8Array(64), may, castled, cost: 0, order: [], key: 0 };
  first.score = worthOf(board, castled, scene) + kept(board);
  let best = first, open = [first];
  for (let depth = 0; depth < WALK; depth++) {
    const next = new Map();
    for (const path of open) {
      const { board: now, out } = path, walk = (from, to, rook = null) => {
        const state = now.slice(), was = path.origin.slice(), moved = out.slice();
        let key = path.key;
        for (const [a, b] of rook ? [[from, to], rook] : [[from, to]]) {
          const man = state[a];
          state[b] = man; state[a] = 0; was[b] = was[a]; was[a] = -1; moved[b] = 1; moved[a] = 0;
          key ^= SALT[a * 7 + man] ^ SALT[b * 7 + man];
        }
        // The e pawn does not go where nobody holds it, nor beside the d pawn unasked.
        const bold = to === E4 && now[from] === P ? (hits(now, E4, 1) ? 0 : 30) + (now[D4] === P ? 26 : 0) : 0;
        const it = { board: state, origin: was, out: moved, may: rook ? 0 : path.may, castled: path.castled || !!rook, cost: path.cost + bold + STEP, order: [...path.order, was[to]], key };
        it.score = worthOf(state, it.castled, scene) + kept(state) - it.cost;
        const same = next.get(key);
        if (!same || same.score < it.score) next.set(key, it);
      };
      let minors = 0;
      for (const square of [1, 2, 5, 6]) if (now[square] === N || now[square] === B) minors++;
      for (let from = 0; from < 64; from++) {
        const man = now[from];
        if (man <= 0 || out[from] || from === held) continue;
        const rank = from >> 3;
        // A man that stands somewhere already was put there: it stays, unless it is in danger.
        if ((man === P ? rank !== 1 : rank !== 0) && !(risk(now, from, scene.feared) > 0)) continue;
        if (man === P) { if (from < 48 && !now[from + 8]) { walk(from, from + 8); if (rank === 1 && !now[from + 16]) walk(from, from + 16); } }
        else if (man === N) { for (const to of JUMPS[from]) if (!now[to]) walk(from, to); }
        else if (man === B || (man === Q && minors < 3)) { for (let way = 0; way < (man === B ? 4 : 8); way++) for (const to of RAYS[from][way]) { if (now[to]) break; if (man === B || to < 40) walk(from, to); } }
        else if (man === R && path.castled) { for (const way of [4, 6]) for (const to of RAYS[from][way]) { if (now[to]) break; walk(from, to); } }
        else if (man === K && from === 4) {
          if (path.may & 1 && !now[5] && !now[6] && now[7] === R && !hits(now, 4, -1) && !hits(now, 5, -1) && !hits(now, 6, -1)) walk(4, 6, [7, 5]);
          if (path.may & 2 && !now[3] && !now[2] && !now[1] && now[0] === R && !hits(now, 4, -1) && !hits(now, 3, -1) && !hits(now, 2, -1)) walk(4, 2, [0, 3]);
        }
      }
    }
    open = [...next.values()].sort((a, b) => b.score - a.score).slice(0, WIDE);
    if (!open.length) break;
    if (open[0].score > best.score) best = open[0];
  }
  const men = [];
  for (let to = 0; to < 64; to++) if (best.out[to]) men.push([best.origin[to], to, best.order.indexOf(best.origin[to])]);
  return men;
}

function read(fen) {
  const [rows, , rights] = fen.split(" "), board = new Int8Array(64);
  rows.split("/").forEach((row, r) => { let file = 0; for (const it of row) { if (it > "8") { const kind = LETTERS.indexOf(it.toUpperCase()); board[(7 - r) * 8 + file++] = it < "a" ? kind : -kind; } else file += Number(it); } });
  const may = (rights.includes("K") ? 1 : 0) | (rights.includes("Q") ? 2 : 0);
  return { board, may, castled: !may && [1, 2, 6, 7].some((square) => board[square] === K) };
}
const IDENTITY = Int8Array.from({ length: 64 }, (_, i) => i);

// Every setup from a position, a man at a time, the likeliest first: yields
// { from, setups }, in which `setups` has for each of its squares the few men that show
// where they go: { e4: [{ from: "g1", to: "f3" }] }. `was` is what the setup was before.
export function* planFor(fen, ucis, was = []) {
  const { board, may, castled } = read(fen), base = setupOf(board, may, castled, IDENTITY, -1, was);
  const keep = base.map(([from, to]) => [board[from], to]), byMan = new Map();
  for (const uci of ucis) { const from = uci.slice(0, 2); if (!byMan.has(from)) byMan.set(from, new Set()); byMan.get(from).add(uci.slice(2, 4)); }
  for (const [name, squares] of [...byMan].sort(([, a], [, b]) => b.size - a.size)) {
    const from = squareOf(name), man = board[from], all = new Map();
    for (const square of squares) {
      const to = squareOf(square), state = board.slice(), origin = IDENTITY.slice(), leap = man === K && Math.abs(to - from) === 2;
      if (man === P && (to - from) % 8 && !state[to]) state[to - 8] = 0;
      state[to] = man === P && to > 55 ? Q : man; state[from] = 0; origin[to] = from;
      if (leap) { const [a, b] = to > from ? [7, 5] : [0, 3]; state[b] = R; state[a] = 0; origin[b] = a; }
      const rights = man === K ? 0 : may & ~(from === 7 ? 1 : 0) & ~(from === 0 ? 2 : 0);
      all.set(square, setupOf(state, rights, castled || leap, origin, to, keep));
    }
    yield { from: name, setups: cast(board, from, all, castled), base: keep };
  }
}

// Chooses who shows where it goes while a man is in the hand: the same few for all of
// its squares, those first whose place depends on the square.
function cast(board, held, all, castled) {
  const men = new Map();
  for (const setup of all.values()) for (const [from, to, when] of setup) {
    // The king's own journey is a story of its own, and the rooks' comes after it.
    if (from === held || board[from] === K || (board[from] === R && !castled)) continue;
    const it = men.get(from) || men.set(from, { from, places: new Map(), when: 0, times: 0 }).get(from);
    it.places.set(to, (it.places.get(to) || 0) + 1); it.when += when; it.times++;
  }
  const n = all.size, kinds = [0, 0.4, 4, 4, 1.5, 3];
  const rank = (it) => { const most = Math.max(n - it.times, ...it.places.values()); return kinds[board[it.from]] + 9 * Math.min(0.5, 1 - most / n) - 0.5 * (it.when / it.times); };
  const steady = (it) => { const most = Math.max(...it.places.values()); return kinds[board[it.from]] + 9 * (most / n) - 0.5 * (it.when / it.times); };
  // Those whose place hangs on the square, and others that go to the same one whatever it is: the difference stands out against them.
  const by = (rate) => [...men.values()].filter((it) => !chosen.has(it.from)).sort((a, b) => rate(b) - rate(a)), chosen = new Set();
  for (const { from } of by(rank).slice(0, 1)) chosen.add(from);
  for (const { from } of by(steady).slice(0, CAST - chosen.size)) chosen.add(from);
  const shown = {};
  for (const [square, setup] of all) {
    const going = new Map(setup.map(([from, to]) => [from, to])), show = new Set([...chosen].filter((from) => going.has(from)));
    // Those in the way of one that is shown go too: who stands on its square, and the pawn before a bishop.
    for (const from of [...show]) {
      const to = going.get(from), shut = board[from] === B && Math.abs((to & 7) - (from & 7)) === Math.abs((to >> 3) - (from >> 3)) ? RAYS[from].slice(0, 4).find((ray) => ray.includes(to))?.find((it) => board[it] > 0 && it !== held) : undefined;
      for (const it of [board[to] > 0 && to !== held ? to : undefined, shut]) if (it !== undefined && men.has(it) && going.has(it)) show.add(it);
    }
    // Nobody goes to a square that one of the others would still stand on.
    if (show.size > CROWD) for (const from of show) if (!chosen.has(from)) show.delete(from);
    for (let was = -1; was !== show.size;) { was = show.size; for (const from of show) { const to = going.get(from); if (board[to] > 0 && to !== held && !show.has(to)) show.delete(from); } }
    const list = [...show];
    shown[square] = list.map((from) => ({ from: nameOf(from), to: nameOf(going.get(from)), piece: LETTERS[board[from]] }));
  }
  return shown;
}
