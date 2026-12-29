// What both sides know. Speaks in moves { from, to, pro } and positions as FEN.
// Moves that a deeper look (Stockfish) found wanting, by position.
const WANTING = new Set(/*WANTING*/[]);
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
  // Black's usual or best answers here, the likeliest first; at most `most`.
  const spot = (fen) => fen.split(" ").slice(0, 2).join(" "), fine = (fen, list) => { const left = list.filter((m) => !WANTING.has(`${spot(fen)} ${m.from}-${m.to}`)); return left; };
  function answers(fen, most = 3) {
    C.load(fen); let { best, sound, close } = C.weigh({ nodes: 60000, margin: 40, tight: 10 }); sound = fine(fen, sound); close = fine(fen, close); if (best && !fine(fen, [best]).length) best = close[0] || sound[0] || best; if (!close.length) close = [best]; if (!best) return [];
    const known = usual(), out = [], add = (m) => { if (m && out.length < most && !out.some((o) => same(o, m))) out.push(m); };
    const normal = sound.filter((m) => known[id(m)] >= 1).sort((x, y) => known[id(y)] - known[id(x)]);
    normal.forEach(add); if (out.length < 2 || !normal.some((m) => known[id(m)] > 2)) { add(close.length > 1 ? close.slice().sort((x, y) => C.natural(y) - C.natural(x))[0] : best); add(best); close.slice().sort((x, y) => C.natural(y) - C.natural(x)).forEach(add); }
    return out;
  }
  // White's weapons here: good moves that differ from one another; the best one is always among them.
  function options(fen, most = 3) {
    C.load(fen); let { best, sound: wide, close: sound } = C.weigh({ nodes: 90000, margin: 45, tight: 24 }); sound = fine(fen, sound); wide = fine(fen, wide); if (best && !fine(fen, [best]).length) best = sound[0] || wide[0] || best; if (!sound.length) sound = best ? [best] : []; if (!best) return [];
    const known = usual(), out = [], men = new Set(), add = (m) => { if (m && out.length < most && !out.some((o) => same(o, m)) && !men.has(m.from)) { out.push(m); men.add(m.from); } };
    const sharp = (m) => (C.piece(m.to) ? 1 : 0) + (m.to > 31 ? 1 : 0) + ((C.piece(m.from) & 7) === 1 && m.to > 23 ? 1 : 0);
    const by = (score) => sound.slice().sort((x, y) => score(y) - score(x));
    const top = by((m) => known[id(m)] || 0)[0]; if (known[id(top)] > 1) add(top); else add(best);
    add(best); const second = by((m) => known[id(m)] || 0).filter((m) => known[id(m)] > 1); second.slice(0, 3).forEach(add);
    add(by((m) => C.natural(m) + sharp(m)).find((m) => sharp(m) && C.natural(m) >= 0 && !men.has(m.from))); add(by((m) => C.natural(m)).find((m) => C.natural(m) >= 1.5 && !men.has(m.from)));
    if (out.length < 2) add(wide.slice().sort((x, y) => C.natural(y) - C.natural(x)).find((m) => C.natural(m) >= 0 && !men.has(m.from)));
    return out;
  }
  return { answers, options, usual, rand, same, id };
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
if (typeof module !== "undefined") module.exports = { makeCore, START, shift };
