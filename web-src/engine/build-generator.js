// Pure browser planner. The server revalidates the parentage, legality and flags
// of every generated move before persisting the plan.
import { MAINLINE_THRESHOLD } from "../generated/shared-constants.js";
import { MAX_GENERATE_BUDGET } from "./build-generate-settings.js";

// MoveSource string values mirror core/models.py MoveSource.
export const SOURCE = Object.freeze({
  MANUAL: "manual",
  IMPORTED_PGN: "imported_pgn",
  GENERATED_STOCKFISH: "generated_stockfish",
  GENERATED_MAIA3: "generated_maia3",
});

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
// planner grows. The anchor (root of the recursion) and every existing descendant come
// in this shape so generation can extend existing paths without replacing authored moves.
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
  budget,
  maiaRating,
  engine,
  maia,
  chess,
  onProgress = () => {},
  // Optional fine-grained lifecycle stream for the progress UI: the planner emits
  // { type: "search", engine: "stockfish"|"maia", fen } before each engine call and
  // { type: "expanded", relativePly } after a node finishes expanding. Purely
  // observational — it never affects the plan, so determinism is unchanged.
  onEvent = () => {},
  signal = null,
} = {}) {
  if (!engine || !maia || !chess) throw new Error("generateBuildPlan requires engine, maia, and chess adapters");
  if (!repertoireColor) throw new Error("generateBuildPlan requires repertoireColor");

  if (!Number.isInteger(budget) || budget < 1 || budget > MAX_GENERATE_BUDGET) {
    throw new Error("Invalid Generate budget");
  }
  const rating = clampRating(maiaRating);

  // Anchor = root of the selected subtree. Use the supplied subtree when present (so existing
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
  const upsertChild = (parent, moveUci, source, evaluation, probability) => {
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
      if (!PROTECTED_SOURCES.has(existing.source) && source === SOURCE.GENERATED_STOCKFISH && existing.source !== source) {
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
    // First admitted move is the mainline when no saved sibling already claims it.
    const isMainline = !parent.children.some(child => child.isMainline);
    // is_user_prepared_move is recomputed by the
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
      intendedMainline: isMainline, // INTENT only; server computes final is_mainline
      engineEvaluation: evaluation ?? null,
      maiaProbability: probability ?? null,
    });
    if (probability != null && probability >= MAINLINE_THRESHOLD) summary.highProbabilityUnprepared += 1;
    onProgress(summary.addedCount);
    return child;
  };

  const maxPlies = 24;
  const discount = 0.88;
  const stockfishShare = 0.2;
  let remaining = budget;
  const pending = [];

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

  async function search(node, opponentTurn) {
    const disabled = new Set(node.children.filter(child => !child.enabled).map(child => child.moveUci));
    emit({ type: "search", engine: "stockfish", fen: node.fen });
    if (opponentTurn) emit({ type: "search", engine: "maia", fen: node.fen });
    const [candidates, predictions] = await Promise.all([
      Promise.resolve().then(() => engine.candidates(node.fen, 1 + disabled.size)),
      opponentTurn ? Promise.resolve().then(() => maia.predictions(node.fen, rating)) : [],
    ]);
    checkAbort();
    return {
      best: candidates?.find(candidate => !disabled.has(candidate.moveUci)),
      probabilities: new Map((predictions ?? []).filter(reply => !disabled.has(reply.move_uci))
        .map(reply => [reply.move_uci, reply.probability])),
    };
  }

  async function prepareAnswer(node, ply) {
    if (chess.isTerminal(node.fen)) return [];
    const prepared = node.children.filter(child => child.enabled && (child.isUserPreparedMove || child.isMainline));
    if (prepared.length) return prepared;
    emit({ type: "expanded", relativePly: ply });
    const { best } = await search(node, false);
    if (!best) return [];
    return [upsertChild(node, best.moveUci, SOURCE.GENERATED_STOCKFISH, best.evaluation, null)];
  }

  async function queueReplies(node, ply, importance) {
    checkAbort();
    // Leave room for both the opponent move and our answer.
    if (remaining === 0 || ply + 2 > maxPlies || chess.isTerminal(node.fen)) return;
    emit({ type: "expanded", relativePly: ply });
    const { best, probabilities } = await search(node, true);
    const savedReplies = new Map(node.children.filter(child => child.enabled).map(child => [child.moveUci, child]));
    const moves = new Set([...probabilities.keys(), ...savedReplies.keys()]);
    if (best) moves.add(best.moveUci);
    for (const uci of moves) {
      const saved = savedReplies.get(uci);
      const isBest = uci === best?.moveUci;
      const probability = probabilities.get(uci) ?? null;
      // Priority uses the hybrid policy. Save the original Maia probability.
      // Retain enabled saved branches even if Maia assigns them no probability.
      const nextImportance = importance * ((1 - stockfishShare) * (probability ?? 0) + stockfishShare * Number(isBest));
      if (!saved && nextImportance <= 0) continue;
      enqueue(nextImportance * discount ** ply, async () => {
        checkAbort();
        const before = summary.addedCount;
        const source = isBest ? SOURCE.GENERATED_STOCKFISH : (saved?.source ?? SOURCE.GENERATED_MAIA3);
        const child = PROTECTED_SOURCES.has(saved?.source) ? saved
          : upsertChild(node, uci, source, isBest ? best.evaluation : null, probability);
        const answers = await prepareAnswer(child, ply + 1);
        if (summary.addedCount > before) remaining--;
        for (const answer of answers) await queueReplies(answer, ply + 2, nextImportance);
      });
    }
  }

  checkAbort();
  if (!anchor.enabled) throw new Error("Enable this branch before generating moves.");
  if (anchor.sideToMove === repertoireColor) {
    const answers = await prepareAnswer(anchor, 0);
    if (summary.addedCount) remaining--;
    for (const answer of answers) await queueReplies(answer, 1, 1);
  } else {
    await queueReplies(anchor, 0, 1);
  }
  while (remaining > 0 && pending.length) await pending.pop().visit();

  return {
    rootNodeId: anchor.id,
    addedCount: summary.addedCount,
    updatedCount: summary.updatedCount,
    highProbabilityUnprepared: summary.highProbabilityUnprepared,
    changes,
  };
}
