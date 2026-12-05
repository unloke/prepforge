// Scout weak spots by Track B's zero-gradient tilt (research: scout-tb-20261205, PASS on
// dev55). The opponent's move choice is Maia's policy p0 tilted by their own counts at
// four nested keys (their previous move → plus your last move → pawn files → exact
// position), each level w = (c + α·w_parent) / (e + α) with e = Σ p0 over the same rows.
// A target is a position they reach often (R, along their games) where the tilted
// choice gives you more than a typical player of their rating would (L, Maia's value
// head). Rank = R·L. No training, no gradients: only counts over Maia reads.

import { Chess } from "chess.js";

export const TILT_ALPHA = 8;
export const TILT_MAX_PLY = 24;
export const TARGET_MAX_PLY = 20;
export const TARGET_MIN_VISITS = 2;
export const TARGET_COUNT = 5;
export const KEEP_MASS = 0.97;
export const KEEP_CAP = 8;

const posKey = (fen) => fen.split(" ").slice(0, 4).join(" ");

function pawnFiles(chess, me) {
  const board = chess.board();
  let key = "";
  for (let f = 0; f < 8; f += 1) {
    let own = 0;
    let opp = 0;
    for (let r = 0; r < 8; r += 1) {
      const p = board[r][f];
      if (p?.type === "p") p.color === me ? (own += 1) : (opp += 1);
    }
    key += `${own}${opp}`;
  }
  return key;
}

/** The opponent-to-move rows of their games of one colour, ply < TILT_MAX_PLY. */
export function tiltRows(games, oppColor) {
  const me = oppColor === "white" ? "w" : "b";
  const rows = [];
  games.forEach((game, gameIndex) => {
    const chess = new Chess();
    const last = { w: null, b: null };
    const ucis = game.ucis || [];
    for (let ply = 0; ply < Math.min(ucis.length, TILT_MAX_PLY); ply += 1) {
      const uci = ucis[ply];
      const turn = chess.turn();
      const fen = chess.fen();
      if (turn === me) {
        rows.push({
          gameIndex, ply, fen, key: posKey(fen), uci, path: ucis.slice(0, ply),
          own: last[me], both: `${last[me]}|${last[me === "w" ? "b" : "w"]}`, kpf: pawnFiles(chess, me),
        });
      }
      try {
        chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      } catch {
        break;
      }
      last[turn] = uci;
    }
  });
  return rows;
}

const LEVELS = ["own", "both", "kpf", "key"];

function addCounts(table, key, p0, played) {
  let t = table.get(key);
  if (!t) table.set(key, (t = { c: new Map(), e: new Map(), n: 0 }));
  t.n += 1;
  t.c.set(played, (t.c.get(played) || 0) + 1);
  for (const [uci, p] of p0) t.e.set(uci, (t.e.get(uci) || 0) + p);
}

/** Fit the chain from rows and their Maia policies (Map fen → Map uci → p). */
export function fitTilt(rows, policyOf) {
  const root = { c: new Map(), e: new Map(), n: 0 };
  const tables = Object.fromEntries(LEVELS.map((l) => [l, new Map()]));
  for (const r of rows) {
    const p0 = policyOf(r.fen);
    if (!p0) continue;
    root.n += 1;
    root.c.set(r.uci, (root.c.get(r.uci) || 0) + 1);
    for (const [uci, p] of p0) root.e.set(uci, (root.e.get(uci) || 0) + p);
    for (const l of LEVELS) addCounts(tables[l], r[l], p0, r.uci);
  }
  return { root, tables };
}

/** Tilted policy at a row: Map uci → probability (normalised). */
export function tiltedPolicy(model, row, p0) {
  const level = (t, uci, parent) =>
    t ? ((t.c.get(uci) || 0) + TILT_ALPHA * parent) / ((t.e.get(uci) || 0) + TILT_ALPHA) : parent;
  const out = new Map();
  let total = 0;
  for (const [uci, p] of p0) {
    let w = level(model.root, uci, 1);
    for (const l of LEVELS) w = level(model.tables[l].get(row[l]), uci, w);
    out.set(uci, p * w);
    total += p * w;
  }
  for (const [uci, v] of out) out.set(uci, total > 0 ? v / total : 0);
  return out;
}

/** Moves whose value is read at a target: Maia's top mass KEEP_MASS, at most KEEP_CAP. */
export function keptMoves(p0) {
  const sorted = [...p0].sort((a, b) => b[1] - a[1]);
  const keep = [];
  let mass = 0;
  for (const [uci, p] of sorted) {
    keep.push(uci);
    mass += p;
    if (mass >= KEEP_MASS || keep.length >= KEEP_CAP) break;
  }
  return keep;
}

export function fenAfter(fen, uci) {
  const chess = new Chess(fen);
  chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  return chess.fen();
}

/** Positions worth a value read: seen TARGET_MIN_VISITS+ times at ply ≤ TARGET_MAX_PLY. */
export function targetCandidates(rows) {
  const byKey = new Map();
  for (const r of rows) {
    if (r.ply > TARGET_MAX_PLY) continue;
    const c = byKey.get(r.key) || { row: r, moves: [] };
    c.moves.push(r.uci);
    byKey.set(r.key, c);
  }
  return [...byKey.values()].filter((c) => c.moves.length >= TARGET_MIN_VISITS);
}

/**
 * Reach R per position: along each game, their moves multiply by the tilted π, yours
 * keep it; a position keeps its best route (max over parents) and that route's moves.
 */
export function reachByKey(rows, piOf) {
  const reach = new Map();
  let game = -1;
  let r = 1;
  for (const row of rows) {
    if (row.gameIndex !== game) {
      game = row.gameIndex;
      r = 1;
    }
    if (row.ply > TARGET_MAX_PLY) continue;
    const best = reach.get(row.key);
    if (!best || r > best.reach) reach.set(row.key, { reach: r, path: row.path });
    r *= piOf(row) ?? 0;
  }
  return reach;
}

/**
 * Loss L = E_π[V] − E_p0[V] over the kept moves (V = your score after their move) and
 * the habit: their over-played move that contributes most to L, one they played here
 * (`seen`) before one the tilt only infers from their other games.
 */
export function personalLoss(p0, pi, kept, valueOf, seen = new Set()) {
  const pb = kept.map((u) => p0.get(u) || 0);
  const pt = kept.map((u) => pi.get(u) || 0);
  const sb = pb.reduce((a, b) => a + b, 0) || 1;
  const st = pt.reduce((a, b) => a + b, 0) || 1;
  const v = kept.map(valueOf);
  const eb = v.reduce((a, x, i) => a + (pb[i] / sb) * x, 0);
  const et = v.reduce((a, x, i) => a + (pt[i] / st) * x, 0);
  let habit = null;
  kept.forEach((uci, i) => {
    const lift = pt[i] / st - pb[i] / sb;
    const part = lift * (v[i] - eb);
    const better = !habit || seen.has(uci) > seen.has(habit.uci) || (seen.has(uci) === seen.has(habit.uci) && part > habit.part);
    if (lift > 0 && better) habit = { uci, part, pi: pt[i] / st, p0: pb[i] / sb, value: v[i] };
  });
  return { loss: et - eb, expected: eb, habit };
}

const scoreOf = (wdl) => (wdl ? (wdl.win + 0.5 * wdl.draw) / (wdl.win + wdl.draw + wdl.loss || 1) : null);

function sansAlong(ucis) {
  const chess = new Chess();
  return ucis.map((u) => chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san);
}

/**
 * Find the opponent's weak spots for one colour. `read(fens)` resolves Maia reads
 * aligned to `fens`: { predictions: [{ move_uci, probability }], wdl }.
 */
export async function findTiltTargets(games, oppColor, read, { onProgress = null, count = TARGET_COUNT } = {}) {
  const rows = tiltRows(games, oppColor);
  if (!rows.length) return [];
  const policies = new Map();
  const values = new Map();
  const fens = [...new Set(rows.map((r) => r.fen))];
  const candidates = targetCandidates(rows);
  const total = fens.length + candidates.length * KEEP_CAP;
  let done = 0;
  const reads = await read(fens, (n) => onProgress?.({ done: done + n, total }));
  fens.forEach((fen, i) => {
    const pred = reads[i]?.predictions;
    if (pred?.length) policies.set(fen, new Map(pred.map((p) => [p.move_uci, p.probability])));
  });
  done = fens.length;
  const model = fitTilt(rows, (fen) => policies.get(fen));
  const piByKey = new Map();
  for (const c of candidates) {
    const p0 = policies.get(c.row.fen);
    if (p0) piByKey.set(c.row.key, { p0, pi: tiltedPolicy(model, c.row, p0) });
  }
  const shares = new Map(candidates.map((c) => [c.row.key, c.moves]));
  const reach = reachByKey(rows, (row) => {
    const t = piByKey.get(row.key);
    if (t) return t.pi.get(row.uci) || 0;
    const moves = shares.get(row.key);
    return moves ? moves.filter((m) => m === row.uci).length / moves.length : 1;
  });

  const kept = new Map([...piByKey].map(([key, t]) => [key, keptMoves(t.p0)]));
  const childFens = [];
  for (const c of candidates) for (const uci of kept.get(c.row.key) || []) childFens.push(fenAfter(c.row.fen, uci));
  const childReads = await read(childFens, (n) => onProgress?.({ done: done + n, total }));
  childFens.forEach((fen, i) => values.set(fen, scoreOf(childReads[i]?.wdl)));

  const targets = [];
  for (const c of candidates) {
    const t = piByKey.get(c.row.key);
    const r = reach.get(c.row.key);
    if (!t || !r) continue;
    const { loss, expected, habit } = personalLoss(t.p0, t.pi, kept.get(c.row.key), (uci) => values.get(fenAfter(c.row.fen, uci)) ?? 0, new Set(c.moves));
    if (!(loss > 0) || !habit) continue;
    const ucis = [...r.path, habit.uci];
    targets.push({
      ucis,
      sans: sansAlong(ucis),
      fen: c.row.fen,
      reach: r.reach,
      loss,
      expected,
      rank: r.reach * loss,
      visits: c.moves.length,
      habit: { ...habit, played: c.moves.filter((m) => m === habit.uci).length },
    });
  }
  return targets.sort((a, b) => b.rank - a.rank).slice(0, count);
}
