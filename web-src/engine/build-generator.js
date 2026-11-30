// Pure browser planner. The server revalidates the parentage, legality and flags
// of every generated move before persisting the plan.
import { MAINLINE_THRESHOLD } from "../generated/shared-constants.js";

// MoveSource string values mirror core/models.py MoveSource.
export const SOURCE = Object.freeze({
  MANUAL: "manual",
  IMPORTED_PGN: "imported_pgn",
  GENERATED_STOCKFISH: "generated_stockfish",
  GENERATED_MAIA3: "generated_maia3",
});

// Maia share a human branch needs: MAINLINE_THRESHOLD (server-owned) on the mainline
// path, BRANCH_THRESHOLD off it.
const BRANCH_THRESHOLD = 0.3;

// Sources a generation pass must never overwrite (user-authored), mirroring
// _upsert_child's `existing.source not in {MANUAL, IMPORTED_PGN}` guard.
const PROTECTED_SOURCES = new Set([SOURCE.MANUAL, SOURCE.IMPORTED_PGN]);

export function abortError() {
  const err = new Error("Build generation aborted");
  err.name = "AbortError";
  return err;
}

// Mirror of OpeningBuilderService._clamp_rating (opening_builder.py:220-226): coerce to int,
// default 2200 on garbage, clamp 600-2600.
function clampRating(rating) {
  const value = Number.parseInt(rating, 10);
  if (Number.isNaN(value)) return 2200;
  return Math.max(600, Math.min(2600, value));
}

// Normalize a server/app subtree node (snake_case payload) into a mutable working node the
// recursion grows. The anchor (root of the recursion) and every existing descendant come
// in this shape so merge / manual-preservation / deeper re-expansion all match _expand.
function toWorkingNode(node, chess) {
  return {
    id: node.id ?? null, // existing node id; null for planned nodes
    tempId: null, // assigned when this is a freshly planned node
    fen: node.fen,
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
    children: Array.isArray(node.children) ? node.children.map((c) => toWorkingNode(c, chess)) : [],
  };
}

// child_by_uci (opening_generation.py:111-115).
function childByUci(node, moveUci) {
  return node.children.find((child) => child.moveUci === moveUci) || null;
}

// Convert the FLAT `/api/build/load` node list (each: id, parent_id, uci, fen,
// side_to_move, source, is_mainline, is_prepared, maia_probability, engine_evaluation, …)
// into the nested anchor subtree `generateBuildPlan` consumes. Pure + exported so app.js
// (Stage 4) doesn't hand-roll the conversion and lose manual/prepared or existing children.
// Field names are the REAL payload names (`uci`, `is_prepared`, `parent_id`); throws if the
// anchor id isn't present.
export function buildExistingSubtreeFromFlatNodes(flatNodes, rootNodeId) {
  const byId = new Map();
  const childrenByParent = new Map();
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

export async function generateBuildPlan({
  rootFen,
  rootNodeId = null,
  existingSubtree = null,
  repertoireColor,
  ownColor = null,
  plyDepth,
  detailMode = "balanced",
  maiaRating,
  ownSideCandidateCount = 1,
  // Optional coverage knobs from the Generate dialog: minimum human-reply share (0..1)
  // on the mainline path and inside side branches. null = the 10% / 30% defaults.
  mainThreshold = null,
  branchThreshold = null,
  preserveManualPreparedMoves = true,
  engine,
  maia,
  chess,
  onProgress = () => {},
  // Optional fine-grained lifecycle stream for the progress UI: the planner emits
  // { type: "search", engine: "stockfish"|"maia", fen } before each engine call and
  // { type: "expanded", relativePly } after a node finishes expanding. Purely
  // observational — it never affects the plan, so determinism is unchanged.
  onEvent = () => {},
  maxChanges = null,
  signal = null,
} = {}) {
  if (!engine || !maia || !chess) throw new Error("generateBuildPlan requires engine, maia, and chess adapters");
  if (!repertoireColor) throw new Error("generateBuildPlan requires repertoireColor");

  // The recursion follows ownColor for "whose turn is the user's"; persisted
  // is_user_prepared_move is keyed to repertoireColor (recomputed server-side).
  const resolvedOwnColor = ownColor || repertoireColor;
  const depthLimit = Math.max(1, Math.floor(Number(plyDepth) || 1));
  const branchLimit = Math.max(1, Math.floor(Number(ownSideCandidateCount) || 1));
  const changeLimit =
    maxChanges !== null && Number.isFinite(Number(maxChanges)) && Number(maxChanges) > 0
      ? Math.floor(Number(maxChanges))
      : null;
  const rating = clampRating(maiaRating);
  const mode = String(detailMode || "balanced").toLowerCase();
  const shareOr = (value, fallback) =>
    value !== null && Number.isFinite(Number(value)) && Number(value) > 0
      ? Math.min(1, Number(value))
      : fallback;
  const mainShare = shareOr(mainThreshold, MAINLINE_THRESHOLD);
  const branchShare = shareOr(branchThreshold, BRANCH_THRESHOLD);

  // Anchor = root of the recursion. Use the supplied subtree when present (so existing
  // children merge), else synthesize a childless anchor from rootFen.
  const anchorSource =
    existingSubtree ||
    { id: rootNodeId, fen: rootFen, side_to_move: chess.sideToMove(rootFen), children: [] };
  const anchor = toWorkingNode(anchorSource, chess);
  // Every planned_add anchored at the root needs a real parentRef; a null anchor id would
  // produce an unanchored plan apply-plan must reject. Require it up front.
  if (anchor.id == null) {
    throw new Error("generateBuildPlan requires existingSubtree.id or rootNodeId (the anchor node id)");
  }

  const changes = [];
  const summary = { addedCount: 0, updatedCount: 0, highProbabilityUnprepared: 0 };
  let tempCounter = 0;

  const checkAbort = () => {
    if (signal && signal.aborted) throw abortError();
  };

  // onEvent is purely observational (documented above): a throwing UI/test callback must
  // NEVER abort plan generation. Emit through this guard so a faulty listener can't change
  // planner behavior — failures in the stream are swallowed, the plan is unaffected.
  const emit = (event) => {
    try {
      onEvent(event);
    } catch {
      /* observational stream — a listener error must not fail the run */
    }
  };
  const pushChange = (change) => {
    changes.push(change);
    emit({ type: "change", change });
  };

  // _upsert_child (opening_builder.py:357-424). Returns the existing-or-new working node;
  // the caller recurses into it either way. Records the corresponding plan change.
  const upsertChild = (parent, moveUci, source, evaluation, probability, intendedMainline) => {
    const existing = childByUci(parent, moveUci);
    if (existing) {
      const changed = {};
      if (evaluation != null && existing.engineEvaluation == null) {
        existing.engineEvaluation = evaluation;
        changed.engineEvaluation = evaluation;
      }
      if (probability != null && existing.maiaProbability == null) {
        existing.maiaProbability = probability;
        changed.maiaProbability = probability;
      }
      if (!PROTECTED_SOURCES.has(existing.source) && existing.source !== source) {
        existing.source = source;
        changed.source = source;
      }
      if (Object.keys(changed).length > 0) {
        summary.updatedCount += 1;
        pushChange({ action: "updated", nodeId: existing.id, ...changed });
      }
      return existing;
    }

    // New child. An illegal move FAILS FAST (server apply_uci raises) — never a silent skip.
    const applied = chess.applyUci(parent.fen, moveUci);
    if (applied == null) {
      throw new Error(`illegal move ${moveUci} from ${parent.fen} (adapter returned no legal result)`);
    }
    // is_mainline = intended AND no existing sibling already claims the mainline.
    const isMainline = !!intendedMainline && !parent.children.some((c) => c.isMainline);
    // is_user_prepared_move keyed to REPERTOIRE color (not ownColor) — recomputed by the
    // server; tracked here only so we don't drift, never sent as a final flag.
    const isUserPreparedMove = parent.sideToMove === repertoireColor;
    const tempId = `tmp-${++tempCounter}`;
    const child = {
      id: null,
      tempId,
      enabled: true,
      fen: applied.fenAfter,
      sideToMove: chess.sideToMove(applied.fenAfter),
      moveUci,
      source,
      isMainline,
      isUserPreparedMove,
      engineEvaluation: evaluation ?? null,
      maiaProbability: probability ?? null,
      children: [],
    };
    parent.children.push(child);
    summary.addedCount += 1;
    // parentRef: existing node id, or a same-run tempId (tmp- prefix is never a real uuid).
    pushChange({
      action: "planned_add",
      tempId,
      parentRef: parent.id ?? parent.tempId,
      moveUci,
      source,
      intendedMainline: !!intendedMainline, // INTENT only; server computes final is_mainline
      engineEvaluation: evaluation ?? null,
      maiaProbability: probability ?? null,
    });
    if (probability != null && probability >= MAINLINE_THRESHOLD) summary.highProbabilityUnprepared += 1;
    onProgress(summary.addedCount);
    return child;
  };

  // Expand the selected continuation immediately. Store unvisited siblings as edges,
  // so a queued move uses no change budget until it can actually be prepared.
  const pending = [];
  const remaining = () => (changeLimit ?? Infinity) - changes.length;
  function enqueue(priority, visit) {
    let low = 0;
    let high = pending.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (pending[middle].priority < priority) low = middle + 1;
      else high = middle;
    }
    pending.splice(low, 0, { priority, visit });
  }

  async function expand(node, ply, mainPath, reach) {
    checkAbort();
    if (ply >= depthLimit || !remaining()) return;
    emit({ type: "expanded", relativePly: ply });
    const ownTurn = node.sideToMove === resolvedOwnColor;
    const disabled = new Set(node.children.filter(c => !c.enabled).map(c => c.moveUci));
    const choices = new Map();
    const existingMain = node.children.find(c => c.enabled && c.isMainline);
    for (const child of node.children) {
      if (!child.enabled) continue;
      if (ownTurn && !preserveManualPreparedMoves) continue;
      if (child === existingMain || (ownTurn ? child.isUserPreparedMove : PROTECTED_SOURCES.has(child.source))) {
        choices.set(child.moveUci, { existing: child });
      }
    }
    if (!ownTurn && remaining() < 2 && ply + 1 < depthLimit && !node.children.some(c => c.enabled)) return;
    const needEngine = !ownTurn || choices.size < branchLimit;
    const count = (ownTurn ? branchLimit : 1) + disabled.size;
    if (needEngine) emit({ type: "search", engine: "stockfish", fen: node.fen });
    if (!ownTurn) emit({ type: "search", engine: "maia", fen: node.fen });
    const [candidates, raw] = await Promise.all([
      needEngine ? Promise.resolve().then(() => engine.candidates(node.fen, count)) : [],
      ownTurn ? [] : Promise.resolve().then(() => maia.predictions(node.fen, rating)),
    ]);
    checkAbort();
    const predictions = (raw || []).filter(p => !disabled.has(p.move_uci)).sort((a, b) => b.probability - a.probability);
    const probabilities = new Map(predictions.map(p => [p.move_uci, p.probability]));
    for (const candidate of candidates || []) {
      if (disabled.has(candidate.moveUci)) continue;
      const existing = choices.get(candidate.moveUci)?.existing;
      if (!existing || !PROTECTED_SOURCES.has(existing.source)) {
        choices.set(candidate.moveUci, { source: SOURCE.GENERATED_STOCKFISH, evaluation: candidate.evaluation });
      }
      if (!ownTurn || choices.size >= branchLimit) break;
    }
    if (!ownTurn) {
      const threshold = mainPath ? mainShare : branchShare;
      for (const p of predictions) {
        if (p !== predictions[0] && p.probability < threshold) break;
        if (!choices.has(p.move_uci)) choices.set(p.move_uci, { source: SOURCE.GENERATED_MAIA3 });
      }
    }
    // Existing mainline flags also cover engine moves explicitly promoted by the player.
    const preferred = (ownTurn && !preserveManualPreparedMoves ? null : existingMain?.moveUci)
      ?? choices.keys().next().value;
    let first;
    for (const [uci, choice] of choices) {
      const main = uci === preferred;
      const probability = probabilities.get(uci) ?? choice.existing?.maiaProbability ?? null;
      const mass = ownTurn ? reach : reach * (probability ?? 0);
      const follow = ownTurn || main || mode !== "simple" || !!choice.existing;
      const visit = async () => {
        if (!remaining()) return;
        if (!ownTurn && follow && ply + 1 < depthLimit && remaining() < 2 && !childByUci(node, uci)) return;
        const child = choice.existing ?? upsertChild(node, uci, choice.source, choice.evaluation ?? null, probability, main);
        if (follow) await expand(child, ply + 1, mainPath && main, mass);
      };
      if (main && (mainPath || ownTurn)) first = visit;
      // Queued authored continuations take precedence over new probability-ranked edges.
      else enqueue(choice.existing ? 2 : mass, visit);
    }
    if (first) await first();
  }

  if (!anchor.enabled) throw new Error("Enable this branch before generating moves.");
  await expand(anchor, 0, true, 1);
  while (pending.length && remaining()) await pending.pop().visit();

  return {
    rootNodeId: anchor.id ?? rootNodeId ?? null,
    addedCount: summary.addedCount,
    updatedCount: summary.updatedCount,
    highProbabilityUnprepared: summary.highProbabilityUnprepared,
    changes,
  };
}
