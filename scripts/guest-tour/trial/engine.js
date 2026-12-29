// A small engine of our own: rules, a book, and enough search to tell a sound move from a loose one.
const Chess = (() => {
  const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6; // black men carry 8
  const T = (s) => s.trim().split(/[\s,]+/).map(Number), Z = "0,0,0,0,0,0,0,0,";
  const MG = [0, 82, 337, 365, 477, 1025, 0], EG = [0, 94, 281, 297, 512, 936, 0];
  const PM = [null, T(Z + "98,134,61,95,68,126,34,-11,-6,7,26,31,65,56,25,-20,-14,13,6,21,23,12,17,-23,-27,-2,-5,12,17,6,10,-25,-26,-4,-4,-10,3,3,33,-12,-35,-1,-20,-23,-15,24,38,-22," + Z.slice(0, -1)),
    T("-167,-89,-34,-49,61,-97,-15,-107,-73,-41,72,36,23,62,7,-17,-47,60,37,65,84,129,73,44,-9,17,19,53,37,69,18,22,-13,4,16,13,28,19,21,-8,-23,-9,12,10,19,17,25,-16,-29,-53,-12,-3,-1,18,-14,-19,-105,-21,-58,-33,-17,-28,-19,-23"),
    T("-29,4,-82,-37,-25,-42,7,-8,-26,16,-18,-13,30,59,18,-47,-16,37,43,40,35,50,37,-2,-4,5,19,50,37,37,7,-2,-6,13,13,26,34,12,10,4,0,15,15,15,14,27,18,10,4,15,16,0,7,21,33,1,-33,-3,-14,-21,-13,-12,-39,-21"),
    T("32,42,32,51,63,9,31,43,27,32,58,62,80,67,26,44,-5,19,26,36,17,45,61,16,-24,-11,7,26,24,35,-8,-20,-36,-26,-12,-1,9,-7,6,-23,-45,-25,-16,-17,3,0,-5,-33,-44,-16,-20,-9,-1,11,-6,-71,-19,-13,1,17,16,7,-37,-26"),
    T("-28,0,29,12,59,44,43,45,-24,-39,-5,1,-16,57,28,54,-13,-17,7,8,29,56,47,57,-27,-27,-16,-16,-1,17,-2,1,-9,-26,-9,-10,-2,-4,3,-3,-14,2,-11,-2,-5,2,14,5,-35,-8,11,2,8,15,-3,1,-1,-18,-9,10,-15,-25,-31,-50"),
    T("-65,23,16,-15,-56,-34,2,13,29,-1,-20,-7,-8,-4,-38,-29,-9,24,2,-16,-20,6,22,-22,-17,-20,-12,-27,-30,-25,-14,-36,-49,-1,-27,-39,-46,-44,-33,-51,-14,-14,-22,-46,-44,-30,-15,-27,1,7,-8,-64,-43,-16,9,8,-15,36,12,-54,8,-28,24,14")];
  const PE = [null, T(Z + "178,173,158,134,147,132,165,187,94,100,85,67,56,53,82,84,32,24,13,5,-2,4,17,17,13,9,-3,-7,-7,-8,3,-1,4,7,-6,1,0,-5,-1,-8,13,8,8,10,13,0,2,-7," + Z.slice(0, -1)),
    T("-58,-38,-13,-28,-31,-27,-63,-99,-25,-8,-25,-2,-9,-25,-24,-52,-24,-20,10,9,-1,-9,-19,-41,-17,3,22,22,22,11,8,-18,-18,-6,16,25,16,17,4,-18,-23,-3,-1,15,10,-3,-20,-22,-42,-20,-10,-5,-2,-20,-23,-44,-29,-51,-23,-15,-22,-18,-50,-64"),
    T("-14,-21,-11,-8,-7,-9,-17,-24,-8,-4,7,-12,-3,-13,-4,-14,2,-8,0,-1,-2,6,0,4,-3,9,12,9,14,10,3,2,-6,3,13,19,7,10,-3,-9,-12,-3,8,10,13,3,-7,-15,-14,-18,-7,-1,4,-9,-15,-27,-23,-9,-23,-5,-9,-16,-5,-17"),
    T("13,10,18,15,12,12,8,5,11,13,13,11,-3,3,8,3,7,7,7,5,4,-3,-5,-3,4,3,13,1,2,1,-1,2,3,5,8,4,-5,-6,-8,-11,-4,0,-5,-1,-7,-12,-8,-16,-6,-6,0,2,-9,-9,-11,-3,-9,2,3,-1,-5,-13,4,-20"),
    T("-9,22,22,27,27,19,10,20,-17,20,32,41,58,25,30,0,-20,6,9,49,47,35,19,9,3,22,24,45,57,40,57,36,-18,28,19,47,31,34,39,23,-16,-27,15,6,9,17,10,5,-22,-23,-30,-16,-16,-23,-36,-32,-33,-28,-22,-43,-5,-32,-20,-41"),
    T("-74,-35,-18,-18,-11,15,4,-17,-12,17,14,17,17,38,23,11,10,17,23,15,20,45,44,13,-8,22,24,27,26,33,26,3,-18,-4,21,24,27,23,9,-11,-19,-3,11,21,23,16,7,-9,-27,-11,4,13,14,4,-5,-17,-53,-34,-21,-11,-28,-14,-24,-43")];
  const PH = [0, 0, 1, 1, 2, 4, 0], VAL = [0, 100, 320, 330, 500, 950, 9999];
  // squares: 0 = a1 ... 63 = h8; inside, 0x88
  const in88 = (s) => s + (s & 56), out64 = (s) => (s + (s & 7)) >> 1;
  let seed = 20261229; const rnd = () => { seed = Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x9e3779b9 | 0; let t = Math.imul(seed ^ (seed >>> 13), 3266489909); t ^= t >>> 16; return t >>> 0; };
  const ZA = [], ZB = []; for (let p = 0; p < 15; p++) { ZA.push(Uint32Array.from({ length: 128 }, rnd)); ZB.push(Uint32Array.from({ length: 128 }, rnd)); }
  const CA = Uint32Array.from({ length: 16 }, rnd), CB = Uint32Array.from({ length: 16 }, rnd), EA = Uint32Array.from({ length: 129 }, rnd), EB = Uint32Array.from({ length: 129 }, rnd), SA = rnd(), SB = rnd();
  const mgv = [], egv = []; for (let p = 0; p < 15; p++) { const t = p & 7, m = new Int16Array(128), e = new Int16Array(128); if (t && t < 7) for (let s = 0; s < 128; s++) if (!(s & 0x88)) { const q = out64(s), at = p & 8 ? q : q ^ 56; m[s] = MG[t] + PM[t][at]; e[s] = EG[t] + PE[t][at]; } mgv.push(m); egv.push(e); }
  const right = new Uint8Array(128).fill(15); right[0] = 13; right[7] = 14; right[4] = 12; right[112] = 7; right[119] = 11; right[116] = 3; // K1 Q2 k4 q8
  const NJ = [31, 33, 14, 18, -31, -33, -14, -18], KJ = [1, -1, 16, -16, 15, 17, -15, -17], BJ = [15, 17, -15, -17], RJ = [1, -1, 16, -16];

  const b = new Int8Array(128); let side = 0, castle = 0, ep = 128, mg = 0, eg = 0, phase = 0, ha = 0, hb = 0; const king = [0, 0]; let half = 0;
  const put = (p, s) => { b[s] = p; if (p & 8) { mg -= mgv[p][s]; eg -= egv[p][s]; } else { mg += mgv[p][s]; eg += egv[p][s]; } phase += PH[p & 7]; ha ^= ZA[p][s]; hb ^= ZB[p][s]; if ((p & 7) === K) king[p >> 3] = s; };
  const lift = (s) => { const p = b[s]; b[s] = 0; if (p & 8) { mg += mgv[p][s]; eg += egv[p][s]; } else { mg -= mgv[p][s]; eg -= egv[p][s]; } phase -= PH[p & 7]; ha ^= ZA[p][s]; hb ^= ZB[p][s]; return p; };
  const stack = [];
  // a move: from | to << 7 | promotes << 14
  function make(m) {
    const from = m & 127, to = (m >> 7) & 127, pro = m >> 14, me = side << 3;
    const u = { m, took: 0, at: to, castle, ep, ha, hb, half };
    const p = lift(from), t = p & 7; half++;
    if (t === P && to === ep && !b[to]) u.at = to + (side ? 16 : -16);
    if (b[u.at]) { u.took = lift(u.at); half = 0; }
    if (t === P) half = 0;
    put(pro ? pro | me : p, to);
    if (t === K && Math.abs(to - from) === 2) { if (to > from) put(lift(from + 3), from + 1); else put(lift(from - 4), from - 1); }
    ha ^= CA[castle] ^ EA[ep]; hb ^= CB[castle] ^ EB[ep];
    castle &= right[from] & right[to];
    ep = 128;
    if (t === P && Math.abs(to - from) === 32) { const foe = P | (me ^ 8); if ((!((to + 1) & 0x88) && b[to + 1] === foe) || (!((to - 1) & 0x88) && b[to - 1] === foe)) ep = (from + to) >> 1; }
    ha ^= CA[castle] ^ EA[ep] ^ SA; hb ^= CB[castle] ^ EB[ep] ^ SB;
    side ^= 1; stack.push(u);
  }
  function undo() {
    const u = stack.pop(), from = u.m & 127, to = (u.m >> 7) & 127; side ^= 1;
    const p = lift(to); put(u.m >> 14 ? P | (side << 3) : p, from);
    if ((p & 7) === K && Math.abs(to - from) === 2) { if (to > from) put(lift(from + 1), from + 3); else put(lift(from - 1), from - 4); }
    if (u.took) put(u.took, u.at);
    ({ castle, ep, ha, hb, half } = u);
  }
  function hit(s, by) { // is s attacked by side `by`
    const c = by << 3, d = by ? 16 : -16;
    if (!((s + d + 1) & 0x88) && b[s + d + 1] === (P | c)) return true;
    if (!((s + d - 1) & 0x88) && b[s + d - 1] === (P | c)) return true;
    for (const j of NJ) if (!((s + j) & 0x88) && b[s + j] === (N | c)) return true;
    for (const j of KJ) if (!((s + j) & 0x88) && b[s + j] === (K | c)) return true;
    for (const j of BJ) { let q = s + j; while (!(q & 0x88)) { const p = b[q]; if (p) { if (p === (B | c) || p === (Q | c)) return true; break; } q += j; } }
    for (const j of RJ) { let q = s + j; while (!(q & 0x88)) { const p = b[q]; if (p) { if (p === (R | c) || p === (Q | c)) return true; break; } q += j; } }
    return false;
  }
  function moves(only) { // pseudo-legal; `only` = captures and queens
    const out = [], me = side << 3, d = side ? -16 : 16, last = side ? 0 : 7, home = side ? 6 : 1;
    for (let s = 0; s < 120; s++) {
      if (s & 0x88) { s += 7; continue; }
      const p = b[s]; if (!p || (p & 8) !== me) continue;
      const t = p & 7;
      if (t === P) {
        const add = (to) => { if (to >> 4 === last) { out.push(s | to << 7 | Q << 14); if (!only) out.push(s | to << 7 | N << 14, s | to << 7 | R << 14, s | to << 7 | B << 14); } else out.push(s | to << 7); };
        for (const j of [d - 1, d + 1]) { const to = s + j; if (!(to & 0x88) && ((b[to] && (b[to] & 8) !== me) || to === ep)) add(to); }
        const f = s + d; if (!b[f] && (!only || f >> 4 === last)) { add(f); if (!only && s >> 4 === home && !b[f + d]) out.push(s | (f + d) << 7); }
      } else if (t === N || t === K) {
        for (const j of t === N ? NJ : KJ) { const to = s + j; if (to & 0x88) continue; const q = b[to]; if (q ? (q & 8) !== me : !only) out.push(s | to << 7); }
        if (t === K && !only) { const short = side ? 4 : 1, long = side ? 8 : 2; if (castle & (short | long) && !hit(s, side ^ 1)) { if (castle & short && !b[s + 1] && !b[s + 2] && !hit(s + 1, side ^ 1)) out.push(s | (s + 2) << 7); if (castle & long && !b[s - 1] && !b[s - 2] && !b[s - 3] && !hit(s - 1, side ^ 1)) out.push(s | (s - 2) << 7); } }
      } else for (const j of t === B ? BJ : t === R ? RJ : KJ) { let to = s + j; while (!(to & 0x88)) { const q = b[to]; if (q) { if ((q & 8) !== me) out.push(s | to << 7); break; } if (!only) out.push(s | to << 7); to += j; } }
    }
    return out;
  }
  const inCheck = () => hit(king[side], side ^ 1), safe = () => !hit(king[side ^ 1], side);
  const legal = () => moves(false).filter((m) => { make(m); const ok = safe(); undo(); return ok; });

  function evaluate() {
    const ph = Math.min(24, phase); let v = (mg * ph + eg * (24 - ph)) / 24;
    // pieces that can move about, and pawns that stand in each other's way
    let mob = 0, wb = 0, bb = 0; const wf = [0, 0, 0, 0, 0, 0, 0, 0], bf = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let s = 0; s < 120; s++) {
      if (s & 0x88) { s += 7; continue; }
      const p = b[s]; if (!p) continue; const t = p & 7, sign = p & 8 ? -1 : 1;
      if (t === P) { (p & 8 ? bf : wf)[s & 7]++; continue; }
      if (t === B) { if (p & 8) bb++; else wb++; }
      if (t === B || t === R) { let n = 0; for (const j of t === B ? BJ : RJ) { let q = s + j; while (!(q & 0x88)) { n++; if (b[q]) { if ((b[q] & 7) === P && (b[q] & 8) === (p & 8)) n--; break; } q += j; } } mob += sign * (t === B ? n * 5 : n * 3); }
    }
    v += mob + (wb > 1 ? 25 : 0) - (bb > 1 ? 25 : 0);
    for (let f = 0; f < 8; f++) { if (wf[f] > 1) v -= 14; if (bf[f] > 1) v += 14; if (wf[f] && !wf[f - 1] && !wf[f + 1]) v -= 12; if (bf[f] && !bf[f - 1] && !bf[f + 1]) v += 12; }
    return Math.round(side ? -v : v) + 12;
  }
  const SIZE = 1 << 17, tk = new Uint32Array(SIZE), tm = new Int32Array(SIZE), ts = new Int16Array(SIZE), td = new Int8Array(SIZE), tf = new Uint8Array(SIZE), hist = new Int32Array(1 << 14), kill = new Int32Array(64);
  let count = 0, cap = Infinity;
  function order(list, first, ply) {
    const n = list.length, v = new Int32Array(n);
    for (let i = 0; i < n; i++) { const m = list[i], got = b[(m >> 7) & 127] & 7; v[i] = m === first ? 1e9 : got ? 1e6 + VAL[got] * 10 - VAL[b[m & 127] & 7] : m >> 14 ? 9e5 : m === kill[ply] ? 8e5 : hist[m & 16383]; }
    return v;
  }
  const pick = (list, v, i) => { let k = i; for (let j = i + 1; j < list.length; j++) if (v[j] > v[k]) k = j; if (k !== i) { const m = list[i], x = v[i]; list[i] = list[k]; v[i] = v[k]; list[k] = m; v[k] = x; } return list[i]; };
  function quiet(a, z, ply) {
    count++;
    const check = ply < 40 && inCheck(); let best = -30000 + ply;
    if (!check) { best = evaluate(); if (best >= z) return best; if (best > a) a = best; }
    const list = moves(!check), v = order(list, 0, 63); let any = false;
    for (let i = 0; i < list.length; i++) {
      const m = pick(list, v, i), got = b[(m >> 7) & 127] & 7;
      if (!check && !(m >> 14) && best + VAL[got || 1] + 150 < a) continue;
      make(m); if (!safe()) { undo(); continue; } any = true;
      const s = -quiet(-z, -a, ply + 1); undo();
      if (s > best) { best = s; if (s > a) a = s; if (a >= z) break; }
    }
    return check && !any ? -30000 + ply : best;
  }
  function search(depth, a, z, ply, nul) {
    if (count > cap) return 0;
    const check = inCheck(); if (check) depth++;
    if (depth <= 0) return quiet(a, z, ply);
    count++;
    if (ply) for (let i = stack.length - 2; i >= 0 && i >= stack.length - 1 - half; i -= 2) if (stack[i].ha === ha && stack[i].hb === hb) return 0;
    const slot = (ha & (SIZE - 1)) >>> 0, known = tk[slot] === hb >>> 0; let first = 0;
    if (known) { first = tm[slot]; if (td[slot] >= depth && ply) { const s = ts[slot], f = tf[slot]; if (f === 0 || (f === 1 && s >= z) || (f === 2 && s <= a)) return s; } }
    if (nul && !check && depth >= 3 && phase > 6 && z - a === 1 && evaluate() >= z) { const keep = { ep, ha, hb }; ha ^= EA[ep] ^ EA[128] ^ SA; hb ^= EB[ep] ^ EB[128] ^ SB; ep = 128; side ^= 1; stack.push({ ha, hb }); const s = -search(depth - 3, -z, -z + 1, ply + 1, false); stack.pop(); side ^= 1; ({ ep, ha, hb } = keep); if (s >= z && s < 20000) return s; }
    const list = moves(false), v = order(list, first, ply); let best = -30001, top = 0, done = 0; const from = a;
    for (let i = 0; i < list.length; i++) {
      const m = pick(list, v, i), loud = b[(m >> 7) & 127] || m >> 14;
      make(m); if (!safe()) { undo(); continue; } done++;
      let s;
      if (done === 1) s = -search(depth - 1, -z, -a, ply + 1, true);
      else { const less = done > 6 && depth >= 3 && !loud && !check ? 1 : 0; s = -search(depth - 1 - less, -a - 1, -a, ply + 1, true); if (s > a && (less || s < z)) s = -search(depth - 1, -z, -a, ply + 1, true); }
      undo(); if (count > cap) return 0;
      if (s > best) { best = s; top = m; if (s > a) a = s; if (a >= z) { if (!loud) { kill[ply] = m; hist[m & 16383] += depth * depth; } break; } }
    }
    if (!done) return check ? -30000 + ply : 0;
    tk[slot] = hb >>> 0; tm[slot] = top; ts[slot] = best; td[slot] = depth; tf[slot] = best >= z ? 1 : best > from ? 0 : 2;
    return best;
  }
  const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  function load(fen) {
    b.fill(0); mg = eg = phase = ha = hb = 0; stack.length = 0; half = 0;
    const [rows, s, c, e] = fen.split(" "); let r = 7, f = 0;
    for (const ch of rows) { if (ch === "/") { r--; f = 0; } else if (ch > "0" && ch < "9") f += +ch; else { put("PNBRQK".indexOf(ch.toUpperCase()) + 1 | (ch > "a" ? 8 : 0), r * 16 + f); f++; } }
    side = s === "b" ? 1 : 0; castle = 0; if (c !== "-") for (const ch of c) castle |= { K: 1, Q: 2, k: 4, q: 8 }[ch];
    ep = e === "-" ? 128 : (e.charCodeAt(0) - 97) + (e.charCodeAt(1) - 49) * 16;
    ha ^= CA[castle] ^ EA[ep] ^ (side ? SA : 0); hb ^= CB[castle] ^ EB[ep] ^ (side ? SB : 0);
  }
  const fen = () => { let out = ""; for (let r = 7; r >= 0; r--) { let gap = 0; for (let f = 0; f < 8; f++) { const p = b[r * 16 + f]; if (!p) gap++; else { if (gap) out += gap; gap = 0; const c = "PNBRQK"[(p & 7) - 1]; out += p & 8 ? c.toLowerCase() : c; } } if (gap) out += gap; if (r) out += "/"; } const c = (castle & 1 ? "K" : "") + (castle & 2 ? "Q" : "") + (castle & 4 ? "k" : "") + (castle & 8 ? "q" : ""); return `${out} ${side ? "b" : "w"} ${c || "-"} ${ep === 128 ? "-" : "abcdefgh"[ep & 7] + ((ep >> 4) + 1)} 0 1`; };
  const key = () => `${ha >>> 0}.${hb >>> 0}`;
  // The outside speaks of moves as { from, to, pro } on 64 squares.
  const wrap = (m) => ({ m, from: out64(m & 127), to: out64((m >> 7) & 127), pro: m >> 14 }), unwrap = ({ from, to, pro = 0 }) => in88(from) | in88(to) << 7 | pro << 14;
  // The best move, and for every legal one whether it gives away less than each margin.
  let light = false; // on the page itself, where a long thought would be felt
  function weigh({ nodes = 40000, depth = 7, margin = 65, tight = 28 } = {}) {
    if (light) nodes = 12000;
    const all = legal(); if (!all.length) return { best: null, score: inCheck() ? -30000 : 0, sound: [], close: [] };
    hist.fill(0); kill.fill(0);
    let best = all[0], score = 0, reached = 0; count = 0;
    for (let d = 1; d <= depth; d++) {
      cap = d < (light ? 4 : 6) ? Infinity : nodes; if (d >= (light ? 4 : 6) && count > nodes / 4) break;
      let a = -30001, top = 0; const list = [best, ...all.filter((m) => m !== best)];
      for (const m of list) { make(m); let s = a > -30001 ? -search(d - 1, -a - 1, -a, 1, true) : 1e9; if (s > a && count <= cap) s = -search(d - 1, -30001, -a, 1, true); undo(); if (count > cap) break; if (s > a) { a = s; top = m; } }
      if (count > cap) break; best = top; score = a; reached = d;
    }
    cap = Infinity; const spent = count, d = Math.min(light ? 4 : 6, reached), sound = [], close = [];
    const holds = (m, floor) => { make(m); const s = -search(d - 1, -floor, -floor + 1, 1, true); undo(); return s >= floor; };
    for (const m of all) if (m === best || holds(m, score - margin)) { sound.push(m); if (m === best || holds(m, score - tight)) close.push(m); }
    return { best: wrap(best), score, depth: reached, spent, nodes: count, sound: sound.map(wrap), close: close.map(wrap) };
  }
  // The best `n` moves with their scores.
  function lines(n) {
    const all = legal(); hist.fill(0); kill.fill(0); count = 0; cap = Infinity; let out = all.map((m) => ({ m, s: 0 }));
    for (let d = 1; d <= (light ? 4 : 6); d++) {
      if (d > 4 && count > 150000) break; const next = []; let floor = -30001;
      for (const { m } of out) { make(m); const s = -search(d - 1, -30001, floor > -30001 ? -(floor - 1) : 30001, 1, true); undo(); next.push({ m, s }); next.sort((x, y) => y.s - x.s); if (next.length >= n) floor = next[n - 1].s; }
      out = next;
    }
    return out.slice(0, n).map(({ m, s }) => ({ ...wrap(m), score: s }));
  }
  // How ordinary a move looks to a person, whatever the count says.
  function natural({ from, to, pro }) {
    const f = in88(from), g = in88(to), t = b[f] & 7, up = side ? 7 - (from >> 3) : from >> 3, on = side ? 7 - (to >> 3) : to >> 3, file = from & 7, takes = b[g] ? 1.5 : 0, early = phase > 20;
    if (pro) return pro === Q ? 9 : -9;
    if (t === K) return Math.abs(to - from) === 2 ? 6 : early ? -6 : 0;
    if (t === N || t === B) return takes + (up === 0 ? ((to & 7) === 0 || (to & 7) === 7 ? 0 : on > 0 ? 4 : -3) : takes ? 0 : on === 0 ? -5 : on < up ? -1.5 : -1);
    if (t === Q) return takes + (early ? (on > 2 ? -3 : -0.5) : 0);
    if (t === R) return takes + (castle & (side ? 12 : 3) ? -4 : (to & 7) > 1 && (to & 7) < 6 && on === 0 ? 1.5 : -1);
    return takes + (file === 3 || file === 4 ? 2.5 : file === 2 ? 1.5 : file === 0 || file === 7 ? -0.8 : file === 5 ? -0.8 : early && on === 3 ? -2 : 0.3);
  }
  const play = (x) => make(typeof x === "number" ? x : unwrap(x));
  function san(m) { // before it is played
    const { from, to, pro } = m, p = b[in88(from)], t = p & 7, file = "abcdefgh", name = (s) => file[s & 7] + ((s >> 3) + 1);
    if (t === K && Math.abs(to - from) === 2) return to > from ? "O-O" : "O-O-O";
    const takes = b[in88(to)] || (t === P && (from & 7) !== (to & 7)); let out;
    if (t === P) out = (takes ? file[from & 7] + "x" : "") + name(to) + (pro ? "=" + " NBRQ"[pro - 1] : "");
    else { const twins = legal().map(wrap).filter((o) => o.to === to && o.from !== from && b[in88(o.from)] === p); let who = ""; if (twins.length) who = twins.every((o) => (o.from & 7) !== (from & 7)) ? file[from & 7] : twins.every((o) => o.from >> 3 !== from >> 3) ? String((from >> 3) + 1) : name(from); out = " NBRQK"[t - 1] + who + (takes ? "x" : "") + name(to); }
    play(m); if (inCheck()) out += legal().length ? "+" : "#"; undo(); return out;
  }
  return { lines, lighten: () => { light = true; }, start, load, fen, key, play, undo, weigh, natural, san, legal: () => legal().map(wrap), piece: (s) => b[in88(s)], side: () => side, check: inCheck, count: () => count };
})();
if (typeof module !== "undefined") module.exports = Chess;
