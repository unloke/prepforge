// MoveSource string values mirror core/models.py MoveSource.
export const SOURCE = Object.freeze({
  MANUAL: "manual",
  IMPORTED_PGN: "imported_pgn",
  GENERATED_STOCKFISH: "generated_stockfish",
  GENERATED_MAIA3: "generated_maia3",
});

// Sources a generation pass must never overwrite (user-authored), mirroring
// _upsert_child's `existing.source not in {MANUAL, IMPORTED_PGN}` guard.
export const PROTECTED_SOURCES = new Set([SOURCE.MANUAL, SOURCE.IMPORTED_PGN]);

// Normalize a server/app subtree node (snake_case payload) into a mutable working node the
// planner grows. The anchor (root of the recursion) and every existing descendant come
// in this shape so generation can extend existing paths without replacing authored moves.
export function toWorkingNode(node, chess, ancestorFens = []) {
  const historyFens = typeof node.fen === "string" ? [...ancestorFens, node.fen] : ancestorFens;
  return {
    // existing node id; null for planned nodes; tempId assigned when freshly planned
    id: node.id ?? null,
    tempId: null,
    fen: node.fen,
    historyFens,
    enabled: node.is_enabled !== false,
    sideToMove: node.side_to_move ?? chess.sideToMove(node.fen),
    moveUci: node.move_uci ?? node.uci ?? null,
    source: node.source ?? null,
    isMainline: !!node.is_mainline,
    // `/api/build/load` calls it `is_prepared`; accept that alias too so a raw payload
    // node fed directly here still preserves manual moves.
    isUserPreparedMove: !!(node.is_user_prepared_move ?? node.is_prepared),
    engineEvaluation: node.engine_evaluation ?? null,
    maiaProbability: node.maia_probability ?? null,
    children: Array.isArray(node.children) ? node.children.map((c) => toWorkingNode(c, chess, historyFens)) : [],
  };
}

// child_by_uci (opening_generation.py:111-115).
export const childByUci = (node, moveUci) => node.children.find((child) => child.moveUci === moveUci) || null;

// Convert the FLAT `/api/build/load` node list (each: id, parent_id, uci, fen,
// side_to_move, source, is_mainline, is_prepared, maia_probability, engine_evaluation, …)
// into the nested anchor subtree `generateBuildPlan` consumes. Pure + exported so app.js
// (Stage 4) doesn't hand-roll the conversion and lose manual/prepared or existing children.
// Field names are the REAL payload names (`uci`, `is_prepared`, `parent_id`); throws if the
// anchor id isn't present.
export function buildExistingSubtreeFromFlatNodes(flatNodes, rootNodeId) {
  const byId = new Map(),
    childrenByParent = new Map();
  for (const n of flatNodes || []) {
    byId.set(n.id, n);
    if (n.parent_id != null) {
      if (!childrenByParent.has(n.parent_id)) childrenByParent.set(n.parent_id, []);
      childrenByParent.get(n.parent_id).push(n);
    }
  }
  const anchor = byId.get(rootNodeId);
  if (!anchor) throw new Error(`anchor node ${rootNodeId} not found in build nodes`);

  const build = (flat) => ({
    id: flat.id,
    fen: flat.fen,
    is_enabled: flat.is_enabled !== false,
    side_to_move: flat.side_to_move,
    move_uci: flat.uci ?? flat.move_uci ?? null,
    source: flat.source ?? null,
    is_mainline: !!flat.is_mainline,
    is_user_prepared_move: !!(flat.is_user_prepared_move ?? flat.is_prepared),
    engine_evaluation: flat.engine_evaluation ?? null,
    maia_probability: flat.maia_probability ?? null,
    children: (childrenByParent.get(flat.id) || []).map(build),
  });
  return build(anchor);
}

export function moverCp(evaluation, sideToMove) {
  if (evaluation == null) return null;
  const sign = sideToMove === "black" ? -1 : 1;
  if (typeof evaluation === "number") return Number.isFinite(evaluation) ? sign * evaluation : null;
  if (evaluation.mate_in != null && evaluation.mate_in !== 0)
    return sign * (10000 - Math.min(999, Math.abs(evaluation.mate_in)) * 10) * Math.sign(evaluation.mate_in);
  return evaluation.score_cp != null && Number.isFinite(evaluation.score_cp) ? sign * evaluation.score_cp : null;
}

export const cpToWinProb = (cp) => 1 / (1 + Math.exp(-0.00368208 * Math.max(-4000, Math.min(4000, cp))));
const W_VIAB_LO = cpToWinProb(-55),
  W_VIAB_HI = cpToWinProb(0);
export const oppViability = (cp) =>
  cp == null
    ? 0
    : cp >= 9000
      ? 1
      : Math.max(0, Math.min(1, (cpToWinProb(cp) - W_VIAB_LO) / (W_VIAB_HI - W_VIAB_LO)));
export const oppAlphaCrit = (bCp, aCp) => {
  if (bCp == null) return 0;
  if (bCp >= 9000) return 0.55;
  const r = oppViability(bCp);
  if (r <= 0 || aCp == null) return 0;
  const dw = Math.max(0, cpToWinProb(bCp) - cpToWinProb(aCp));
  return dw <= 0.018 ? 0 : 0.23 * r * Math.min(1, (dw - 0.018) / 0.04);
};
