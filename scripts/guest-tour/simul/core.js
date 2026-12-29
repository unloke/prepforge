// What both sides know. Speaks in moves { from, to, pro } and positions as FEN.
function makeCore(C, BOOK, seed0) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_", book = new Map();
  let seed = seed0 || (Date.now() % 1e9) + 1; const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  // The usual moves, by position: how many known openings go through each.
  let at = 0;
  const read = (key) => { // the moves on from here; answers with how many lines it holds
    let lines = 0, plays = 0;
    const note = (id, n) => { const here = book.get(key) || book.set(key, {}).get(key); here[id] = (here[id] || 0) + n; lines += n; };
    const step = () => { const from = A.indexOf(BOOK[at]), to = A.indexOf(BOOK[at + 1]); at += 2; C.play({ from, to }); const n = read(C.key()); C.undo(); note(from | to << 6, n); };
    while (at < BOOK.length && BOOK[at] !== ")") { if (BOOK[at] === "(") { at++; step(); at++; } else { step(); break; } plays++; }
    return lines || 1;
  };
  C.load(C.start); read(C.key());
  const same = (a, b) => a.from === b.from && a.to === b.to && (a.pro || 0) === (b.pro || 0), id = (m) => m.from | m.to << 6;
  const usual = () => book.get(C.key()) || {};
  const draw = (list, weight) => { let sum = 0; const w = list.map((m) => { const x = weight(m); sum += x; return x; }); let r = rand() * sum; for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; } return list.at(-1); };
  const FIRST = { e4: "e5 c5 g6 e6 d6 c6 Nf6", d4: "d5 Nf6 f5 e6 g6 d6 c6", c4: "e5 c5 Nf6 e6 c6 g6", Nf3: "d5 Nf6 c5 g6 e6 d6" }, firsts = new Map();
  for (const [m, list] of Object.entries(FIRST)) { C.load(C.start); C.play(C.legal().find((x) => C.san(x) === m)); firsts.set(C.key(), list.split(" ")); }
  const plain = (list, by) => list.reduce((top, m) => { const v = C.natural(m) + by(m) + rand() * 1.5; return !top || v > top.v ? { m, v } : top; }, null).m;
  // A move that starts a quarrel: it takes, comes over the middle, or strikes at a man.
  const loud = (m) => { const p = C.piece(m.from) & 7; if (C.piece(m.to) || m.to < 32) return true; const f = m.to & 7, hits = p === 1 ? [f > 0 ? m.to - 9 : -1, f < 7 ? m.to - 7 : -1] : []; return hits.some((s) => { const q = s >= 0 ? C.piece(s) : 0; return q > 1 && q < 8; }); };
  // An opponent's answer. `not` = what others answered to the very same position.
  function reply(fen, not = [], calm = 0) {
    C.load(fen);
    const { best, sound, close } = C.weigh({ nodes: 110000, margin: 45, tight: calm ? 22 : 14 }); if (!best) return null;
    const named = firsts.get(C.key());
    if (named) { const all = C.legal(), next = named.map((n) => all.find((m) => C.san(m) === n)).find((m) => !not.some((n) => same(m, n))); if (next) return next; }
    const known = usual(), fresh = (list) => list.filter((m) => !not.some((n) => same(m, n))), normal = fresh(close).filter((m) => known[id(m)] > 1);
    if (normal.length) return draw(normal, (m) => known[id(m)] * (calm && loud(m) ? 0.12 : 1));
    const list = fresh(close).length ? fresh(close) : fresh(sound);
    return list.length ? plain(list, (m) => (same(m, best) ? 1.5 : 0) - (calm && loud(m) ? calm : 0)) : best;
  }
  // White here: the prepared move, and every move that is good enough to follow.
  function ready(fen, wants = []) {
    C.load(fen);
    const { best, sound, close, score } = C.weigh({ nodes: 110000, margin: 55, tight: 20 }); if (!best) return { own: null, fits: [], close: [], score };
    const known = usual(), normal = sound.filter((m) => known[id(m)] > 1).sort((x, y) => known[id(y)] - known[id(x)]);
    // What stands on the board in hand and not here yet comes first.
    const alike = close.filter((m) => wants.some((w) => same(w, m)));
    if (alike.length) return { alike: true, own: plain(alike, () => 0), fits: sound, close, score };
    return { own: normal[0] || plain(close, (m) => (same(m, best) ? 1.5 : 0)), best, fits: sound, close, score };
  }
  // Six answers to one first move, all different.
  const split = (fen, count) => { const out = []; for (let i = 0; i < count; i++) out.push(reply(fen, out)); return out; };
  // Another good answer to the same position, or none.
  function rival(fen, not) {
    C.load(fen); const { sound, close } = C.weigh({ nodes: 110000, margin: 38, tight: 18 }), known = usual();
    const fresh = (list) => list.filter((m) => !not.some((n) => same(m, n))), normal = fresh(sound).filter((m) => known[id(m)] > 1), list = normal.length ? normal : fresh(close).length ? fresh(close) : fresh(sound);
    return list.length ? plain(list, (m) => (loud(m) ? -4 : 0)) : null;
  }
  return { reply, rival, split, ready, usual, rand, same, id };
}
// Where the 32 men stand (-1 = taken), man by man: 0-15 White, 16-31 Black.
const START = Array.from({ length: 32 }, (_, i) => (i < 16 ? i : 32 + i));
function shift(at, { from, to }) {
  const man = at.indexOf(from), next = at.slice(), pawn = (man > 7 && man < 16) || (man > 15 && man < 24);
  let took = at.indexOf(to);
  if (took < 0 && pawn && (from & 7) !== (to & 7)) took = at.indexOf((from & 56) | (to & 7));
  if (took >= 0) next[took] = -1;
  next[man] = to;
  if ((man === 4 || man === 28) && Math.abs(to - from) === 2) next[at.indexOf(to > from ? from + 3 : from - 4)] = (from + to) / 2;
  return { at: next, man, took };
}
// What White still has to do here to stand as on the board in hand.
const wanted = (at, hand) => at.slice(0, 16).map((s, i) => ({ from: s, to: hand[i] })).filter(({ from, to }) => from >= 0 && to >= 0 && from !== to);
// What a board does when man `man` of the board in hand goes to `to`: the same, or what is prepared here.
function follow({ at, plan }, man, to) {
  const from = at[man], hit = (list, test) => list.find((m) => m.from === from && test(m));
  const alike = from >= 0 && hit(plan.fits, (m) => m.to === to && (!m.pro || m.pro === 5));
  if (alike) return { move: alike, man, how: "same" };
  const { own } = plan; if (!own) return null;
  if (own.from !== from && from >= 0) { const other = hit(plan.close, (m) => !m.pro); if (other && !plan.alike) return { move: other, man, how: "man" }; }
  return { move: own, man: at.indexOf(own.from), how: "own" };
}
if (typeof module !== "undefined") module.exports = { makeCore, START, shift, wanted, follow };
