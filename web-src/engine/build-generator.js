// Pure browser planner. The server revalidates the parentage, legality and flags
// of every generated move before persisting the plan.
import { MAINLINE_THRESHOLD } from "../generated/shared-constants.js";
import { MAX_GENERATE_BUDGET } from "./build-generate-settings.js";

// MoveSource string values mirror core/models.py MoveSource.
export const SOURCE = Object.freeze({
  MANUAL: "manual", IMPORTED_PGN: "imported_pgn", GENERATED_STOCKFISH: "generated_stockfish", GENERATED_MAIA3: "generated_maia3",
});

// Sources a generation pass must never overwrite (user-authored), mirroring
// _upsert_child's `existing.source not in {MANUAL, IMPORTED_PGN}` guard.
const PROTECTED_SOURCES = new Set([SOURCE.MANUAL, SOURCE.IMPORTED_PGN]);

export function abortError() {
  return Object.assign(new Error("Build generation aborted"), { name: "AbortError" });
}

// Mirror of OpeningBuilderService._clamp_rating (opening_builder.py:220-226): coerce to int,
// default 2200 on garbage, clamp 600-2600.
function clampRating(rating) {
  const value = Number.parseInt(rating, 10);
  return Number.isNaN(value) ? 2200 : Math.max(600, Math.min(2600, value));
}

// Normalize a server/app subtree node (snake_case payload) into a mutable working node the
// planner grows. The anchor (root of the recursion) and every existing descendant come
// in this shape so generation can extend existing paths without replacing authored moves.
function toWorkingNode(node, chess, ancestorFens = []) {
  const historyFens = typeof node.fen === "string" ? [...ancestorFens, node.fen] : ancestorFens;
  return {
    // existing node id; null for planned nodes; tempId assigned when freshly planned
    id: node.id ?? null, tempId: null, fen: node.fen, historyFens, enabled: node.is_enabled !== false,
    sideToMove: node.side_to_move ?? chess.sideToMove(node.fen),
    moveUci: node.move_uci ?? node.uci ?? null, source: node.source ?? null, isMainline: !!node.is_mainline,
    // `/api/build/load` calls it `is_prepared`; accept that alias too so a raw payload
    // node fed directly here still preserves manual moves.
    isUserPreparedMove: !!(node.is_user_prepared_move ?? node.is_prepared),
    engineEvaluation: node.engine_evaluation ?? null, maiaProbability: node.maia_probability ?? null,
    children: Array.isArray(node.children) ? node.children.map((c) => toWorkingNode(c, chess, historyFens)) : [],
  };
}

// child_by_uci (opening_generation.py:111-115).
const childByUci = (node, moveUci) => node.children.find((child) => child.moveUci === moveUci) || null;

// Convert the FLAT `/api/build/load` node list (each: id, parent_id, uci, fen,
// side_to_move, source, is_mainline, is_prepared, maia_probability, engine_evaluation, …)
// into the nested anchor subtree `generateBuildPlan` consumes. Pure + exported so app.js
// (Stage 4) doesn't hand-roll the conversion and lose manual/prepared or existing children.
// Field names are the REAL payload names (`uci`, `is_prepared`, `parent_id`); throws if the
// anchor id isn't present.
export function buildExistingSubtreeFromFlatNodes(flatNodes, rootNodeId) {
  const byId = new Map(), childrenByParent = new Map();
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
    id: flat.id, fen: flat.fen, is_enabled: flat.is_enabled !== false, side_to_move: flat.side_to_move,
    move_uci: flat.uci ?? flat.move_uci ?? null, source: flat.source ?? null, is_mainline: !!flat.is_mainline,
    is_user_prepared_move: !!(flat.is_user_prepared_move ?? flat.is_prepared),
    engine_evaluation: flat.engine_evaluation ?? null, maia_probability: flat.maia_probability ?? null,
    children: (childrenByParent.get(flat.id) || []).map(build),
  });
  return build(anchor);
}

function moverCp(evaluation, sideToMove) {
  if (evaluation == null) return null;
  const sign = sideToMove === "black" ? -1 : 1;
  if (typeof evaluation === "number") return Number.isFinite(evaluation) ? sign * evaluation : null;
  if (evaluation.mate_in != null && evaluation.mate_in !== 0) return sign * (10000 - Math.min(999, Math.abs(evaluation.mate_in)) * 10) * Math.sign(evaluation.mate_in);
  return evaluation.score_cp != null && Number.isFinite(evaluation.score_cp) ? sign * evaluation.score_cp : null;
}

const cpToWinProb = (cp) => 1 / (1 + Math.exp(-0.00368208 * Math.max(-4000, Math.min(4000, cp))));
const W_VIAB_LO = cpToWinProb(-55), W_VIAB_HI = cpToWinProb(0);
const oppViability = (cp) => (cp == null ? 0 : cp >= 9000 ? 1 : Math.max(0, Math.min(1, (cpToWinProb(cp) - W_VIAB_LO) / (W_VIAB_HI - W_VIAB_LO))));
const oppAlphaCrit = (bCp, aCp) => {
  if (bCp == null) return 0; if (bCp >= 9000) return 0.55;
  const r = oppViability(bCp); if (r <= 0 || aCp == null) return 0;
  const dw = Math.max(0, cpToWinProb(bCp) - cpToWinProb(aCp)); return dw <= 0.018 ? 0 : 0.23 * r * Math.min(1, (dw - 0.018) / 0.040);
};

// Optional fine-grained lifecycle stream `onEvent`: the planner emits
// { type: "search", engine: "stockfish"|"maia", fen } before each engine call and
// { type: "expanded", relativePly } after a node finishes expanding. Purely
// observational — it never affects the plan, so determinism is unchanged.
export async function generateBuildPlan({
  rootFen, rootNodeId = null, existingSubtree = null, repertoireColor, budget, maiaRating,
  repertoireContext = null, engine, maia, chess, onProgress = () => {}, onEvent = () => {}, signal = null,
} = {}) {
  if (!engine || !maia || !chess) throw new Error("generateBuildPlan requires engine, maia, and chess adapters");
  if (!repertoireColor) throw new Error("generateBuildPlan requires repertoireColor");
  if (!Number.isInteger(budget) || budget < 1 || budget > MAX_GENERATE_BUDGET) throw new Error("Invalid Generate budget");
  const rating = clampRating(maiaRating);

  // Anchor = root of the selected subtree. Use the supplied subtree when present (so existing
  // children merge), else synthesize a childless anchor from rootFen.
  const anchorSource = existingSubtree || { id: rootNodeId, fen: rootFen, side_to_move: chess.sideToMove(rootFen), children: [] };
  const priorHistory = Array.isArray(repertoireContext?.rootHistoryFens) && repertoireContext.rootHistoryFens.length
    ? repertoireContext.rootHistoryFens.slice(0, -1) : [];
  const anchor = toWorkingNode(anchorSource, chess, priorHistory);
  // Every planned_add anchored at the root needs a real parentRef; a null anchor id would
  // produce an unanchored plan apply-plan must reject. Require it up front.
  if (anchor.id == null) throw new Error("generateBuildPlan requires existingSubtree.id or rootNodeId (the anchor node id)");

  const changes = [], summary = { addedCount: 0, updatedCount: 0, highProbabilityUnprepared: 0 };
  let tempCounter = 0;
  const checkAbort = () => { if (signal && signal.aborted) throw abortError(); };

  // onEvent is purely observational (documented above): a throwing UI/test callback must
  // NEVER abort plan generation. Emit through this guard so a faulty listener can't change
  // planner behavior — failures in the stream are swallowed, the plan is unaffected.
  const emit = (event) => {
    try { onEvent(event); } catch { /* observational stream — a listener error must not fail the run */ }
  };
  const pushChange = (change) => { changes.push(change); emit({ type: "change", change }); };

  const hasBoardSemantics = typeof chess.positionKey === "function" && typeof chess.inspectPosition === "function";
  const posKey = (fen) => (typeof chess.positionKey === "function" ? chess.positionKey(fen) : fen);
  const searchKey = (fen) => chess.searchPositionKey?.(fen) ?? fen;
  const repKeysOf = (fens) => { if (!hasBoardSemantics || !Array.isArray(fens) || fens.length < 4) return null; const counts = new Map(), reps = new Set(); for (const f of fens) { const pk = posKey(f), n = (counts.get(pk) || 0) + 1; counts.set(pk, n); if (n >= 2) reps.add(pk); } return reps.size ? reps : null; };
  const scopedKey = (node, disabled) => { const rk = repKeysOf(node.historyFens), base = searchKey(node.fen), d = disabled.size ? [...disabled].sort().join(",") : "", r = rk ? [...rk].sort().join(",") : ""; return d || r ? `${base}|${d}|${r}` : base; };
  const isThreefold = (fens, targetFen) => { if (!hasBoardSemantics || !Array.isArray(fens) || fens.length < 5) return false; const t = posKey(targetFen); let n = 0; for (let i = fens.length - 1; i >= 0; i--) if (posKey(fens[i]) === t && ++n >= 3) return true; return false; };
  const isNodeTerminal = (node) => chess.isTerminal(node.fen) || isThreefold(node.historyFens, node.fen), maiaHist = (node) => node.historyFens?.slice(-8);
  const knownPositions = new Set(repertoireContext?.knownPositions || []);
  const existingOwnChoices = new Map(repertoireContext?.existingOwnChoices || []);
  const chosenOwnByKey = new Map(), expandedOppKeys = new Set(), exactPlanMem = new Map(), schemaPlanMem = new Map();

  const bumpPlan = (map, key, token) => {
    if (key && token) { if (!map.has(key)) map.set(key, new Map()); map.get(key).set(token, (map.get(key).get(token) || 0) + 1); }
  };
  const recordPlanChoice = (fen, moveUci, tokenHint = null) => { if (!hasBoardSemantics) return; const info = chess.inspectPosition(fen, repertoireColor), token = tokenHint || (chess.actionToken?.(fen, moveUci) ?? moveUci); bumpPlan(exactPlanMem, info.easeKey, token); bumpPlan(schemaPlanMem, info.schemaKey, token); };
  const planBonus = (map, key, token, weight) => {
    const bucket = key ? map.get(key) : null; if (!bucket?.has(token)) return 0;
    let total = 0; for (const v of bucket.values()) total += v;
    return total > 0 ? weight * (bucket.get(token) / total) : 0;
  };

  if (hasBoardSemantics) {
    for (const hFen of priorHistory) if (typeof hFen === "string") knownPositions.add(posKey(hFen));
    for (const seed of repertoireContext?.seedPlans || []) recordPlanChoice(seed.fen, seed.moveUci);
    const seedWalk = (node) => {
      if (!node.enabled) return;
      if (typeof node.fen === "string") knownPositions.add(posKey(node.fen));
      for (const child of node.children) {
        if (!child.enabled) continue;
        if (node.sideToMove === repertoireColor && (child.isUserPreparedMove || child.isMainline) && child.moveUci) {
          const pk = posKey(node.fen);
          if (!existingOwnChoices.has(pk) || child.isMainline) existingOwnChoices.set(pk, child.moveUci);
          recordPlanChoice(node.fen, child.moveUci);
        }
        seedWalk(child);
      }
    };
    seedWalk(anchor);
  }

  // _upsert_child (opening_builder.py:357-424). Returns the existing-or-new working node;
  // the caller recurses into it either way. Records the corresponding plan change.
  const upsertChild = (parent, moveUci, source, evaluation, probability, preApplied = null) => {
    const existing = childByUci(parent, moveUci);
    if (existing) {
      if (preApplied) existing.isQuiet = preApplied.isQuiet !== false;
      const changed = {};
      if (evaluation != null && existing.engineEvaluation == null) { existing.engineEvaluation = evaluation; changed.engineEvaluation = evaluation; }
      if (probability != null && existing.maiaProbability == null) { existing.maiaProbability = probability; changed.maiaProbability = probability; }
      if (!PROTECTED_SOURCES.has(existing.source) && source === SOURCE.GENERATED_STOCKFISH && existing.source !== source) { existing.source = source; changed.source = source; }
      if (Object.keys(changed).length > 0) { summary.updatedCount += 1; pushChange({ action: "updated", nodeId: existing.id, ...changed }); }
      return existing;
    }

    // New child. An illegal move FAILS FAST (server apply_uci raises) — never a silent skip.
    const applied = preApplied ?? chess.applyUci(parent.fen, moveUci);
    if (applied == null) throw new Error(`illegal move ${moveUci} from ${parent.fen} (adapter returned no legal result)`);
    // First admitted move is the mainline when no saved sibling already claims it.
    const isMainline = !parent.children.some((c) => c.isMainline);
    // is_user_prepared_move is recomputed by the
    // server; tracked here only so we don't drift, never sent as a final flag.
    const isUserPreparedMove = parent.sideToMove === repertoireColor, tempId = `tmp-${++tempCounter}`;
    const historyFens = typeof applied.fenAfter === "string" ? [...(parent.historyFens || []), applied.fenAfter] : parent.historyFens || [];
    const child = {
      id: null, tempId, enabled: true, fen: applied.fenAfter, historyFens, isQuiet: applied.isQuiet !== false,
      sideToMove: chess.sideToMove(applied.fenAfter), moveUci, source, isMainline, isUserPreparedMove,
      engineEvaluation: evaluation ?? null, maiaProbability: probability ?? null, children: [],
    };
    parent.children.push(child);
    if (hasBoardSemantics) knownPositions.add(posKey(applied.fenAfter));
    summary.addedCount += 1;
    // parentRef: existing node id, or a same-run tempId (tmp- prefix is never a real uuid).
    pushChange({
      action: "planned_add", tempId, parentRef: parent.id ?? parent.tempId, moveUci, source,
      intendedMainline: isMainline, // INTENT only; server computes final is_mainline
      engineEvaluation: evaluation ?? null, maiaProbability: probability ?? null,
    });
    if (probability != null && probability >= MAINLINE_THRESHOLD) summary.highProbabilityUnprepared += 1;
    onProgress(summary.addedCount);
    return child;
  };

  const maxPlies = 24, plyDiscount = 0.90, compoundDecay = 0.72, stepKeep = (s) => (s === 2 ? 0.90 : 0.72);
  const oppTheoryRating = Math.max(rating, 2400), ownTheoryRating = Math.min(2600, Math.max(rating + 350, 2400));
  const initInfo = hasBoardSemantics ? chess.inspectPosition(anchor.fen, repertoireColor) : { phase: "opening", inCheck: false, maturity: 0 };
  const openingScope = initInfo.phase === "opening", pending = [];
  let remaining = budget;

  const isWorse = (a, b) => (a.tier !== b.tier ? a.tier > b.tier : a.priority < b.priority);
  function enqueue(tier, priority, visit) {
    const item = { tier, priority, visit };
    let low = 0, high = pending.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (isWorse(pending[mid], item)) low = mid + 1; else high = mid;
    }
    pending.splice(low, 0, item);
  }

  const toProbMap = (preds, disabled) => new Map((preds ?? []).filter((r) => !disabled.has(r.move_uci)).map((r) => [r.move_uci, r.probability]));
  const rawSfCache = new Map(), fetchRawSf = async (fen, want) => {
    const k = searchKey(fen), hit = rawSfCache.get(k); if (hit && hit.requested >= want) return hit.items;
    emit({ type: "search", engine: "stockfish", fen }); const items = (await Promise.resolve().then(() => engine.candidates(fen, want))) ?? [];
    checkAbort(); rawSfCache.set(k, { requested: want, items }); return items;
  }, querySf = async (fen, count, disabled) => (await fetchRawSf(fen, count + disabled.size)).filter((c) => !disabled.has(c.moveUci)).slice(0, count);
  const drawEval = (ev, moveUci) => ({ ...(typeof ev?.engine === "string" ? { engine: ev.engine } : {}), depth: 1, score_cp: 0, mate_in: null, best_move_uci: moveUci, pv: [moveUci] }), queryNodeSf = async (node, count, disabled) => {
    const rk = repKeysOf(node.historyFens); if (!rk) return querySf(node.fen, count, disabled);
    const adj = (await fetchRawSf(node.fen, Math.max(count, 2) + disabled.size)).filter((c) => !disabled.has(c.moveUci)).map((c) => { const app = chess.applyUci(node.fen, c.moveUci); return app && rk.has(posKey(app.fenAfter)) ? { ...c, evaluation: drawEval(c.evaluation, c.moveUci) } : c; });
    for (const u of chess.repetitionMoves?.(node.fen, rk) || []) if (!disabled.has(u) && !adj.some((c) => c.moveUci === u)) adj.push({ moveUci: u, evaluation: drawEval(adj[0]?.evaluation, u), rank: adj.length + 1 });
    adj.sort((a, b) => (moverCp(b.evaluation, node.sideToMove) ?? -1e9) - (moverCp(a.evaluation, node.sideToMove) ?? -1e9)); return adj.slice(0, count);
  };
  const deriveOppHint = (ownEval, ownCp) => {
    const oppMove = ownEval?.pv?.[1];
    if (!oppMove || typeof oppMove !== "string") return null;
    const derivedEval = ownEval.mate_in == null && typeof ownEval.engine === "string"
      ? { engine: ownEval.engine, depth: ownEval.depth != null ? Math.max(1, ownEval.depth - 1) : null, score_cp: ownEval.score_cp ?? null, mate_in: null, best_move_uci: oppMove, pv: ownEval.pv.slice(1) }
      : null;
    return { moveUci: oppMove, evaluation: derivedEval, cp: ownCp != null ? -ownCp : null };
  };

  async function searchOpponent(node, ply, sidelinesTaken, sfOppHint) {
    const disabled = new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci));
    const oppTac = hasBoardSemantics && typeof chess.tacticalContext === "function" ? chess.tacticalContext(node.fen) : null;
    if (oppTac?.legalCount === 1 && oppTac.onlyMoveUci) { if (disabled.has(oppTac.onlyMoveUci)) return { best: null, bestCp: null, useDual: false, userProbs: new Map(), theoryProbs: new Map(), disabled };
      const onlyApp = chess.applyUci(node.fen, oppTac.onlyMoveUci), onlyRep = !!(onlyApp && repKeysOf(node.historyFens)?.has(posKey(onlyApp.fenAfter)));
      const forcedHint = onlyRep ? { moveUci: oppTac.onlyMoveUci, evaluation: drawEval(null, oppTac.onlyMoveUci), cp: 0 } : sfOppHint?.moveUci === oppTac.onlyMoveUci ? sfOppHint : null, onlyMap = new Map([[oppTac.onlyMoveUci, 1]]); return { best: forcedHint, bestCp: forcedHint?.cp ?? null, useDual: false, userProbs: onlyMap, theoryProbs: onlyMap, disabled };
    }
    const useDual = oppTheoryRating !== rating && ply <= 2 && sidelinesTaken <= 1, validHint = !repKeysOf(node.historyFens) && sfOppHint && !disabled.has(sfOppHint.moveUci) && (!hasBoardSemantics || chess.applyUci(node.fen, sfOppHint.moveUci) != null) ? sfOppHint : null;
    emit({ type: "search", engine: "maia", fen: node.fen });
    const [candidates, maiaPair] = await Promise.all([
      validHint ? [validHint] : queryNodeSf(node, 1, disabled),
      useDual && typeof maia.predictionsMulti === "function" ? Promise.resolve().then(() => maia.predictionsMulti(node.fen, [rating, oppTheoryRating], maiaHist(node))) : Promise.resolve().then(() => maia.predictions(node.fen, rating, maiaHist(node))).then((res) => [res, res]),
    ]);
    checkAbort(); const [userPreds, theoryPreds] = maiaPair || [[], []], validCands = (candidates ?? []).filter((c) => !disabled.has(c.moveUci)).slice(0, 1);
    const best = validHint ?? (validCands[0] ?? null); return { best, bestCp: validHint ? validHint.cp : (best ? moverCp(best.evaluation, node.sideToMove) : null), useDual, userProbs: toProbMap(userPreds, disabled), theoryProbs: toProbMap(theoryPreds, disabled), disabled };
  }

  function scoreOwnCandidate(fen, moveUci, loss, applied, beforeInfo, pM, existingMove) {
    let score = -(loss / 16) + (pM != null ? 0.60 * Math.log(Math.max(pM, 1e-4)) : 0) + (existingMove && moveUci === existingMove ? 2.5 : 0);
    if (hasBoardSemantics && applied) {
      if (knownPositions.has(posKey(applied.fenAfter))) score += 2.2;
      const tok = applied.actionToken || chess.actionToken(fen, moveUci);
      score += planBonus(exactPlanMem, beforeInfo.easeKey, tok, 0.85) + planBonus(schemaPlanMem, beforeInfo.schemaKey, tok, 0.35);
      if (beforeInfo.phase === "opening") {
        const afterMat = chess.inspectPosition(applied.fenAfter, repertoireColor).maturity;
        if (afterMat > beforeInfo.maturity) score += 0.22 * ((afterMat - beforeInfo.maturity) / 0.25);
      }
      if (applied.isQuiet) score += 0.10;
    }
    return score;
  }

  function commitOwn(node, key, moveUci, evaluation, cp, applied = null, voiSig = 0, oppHint = null) {
    const app = applied ?? chess.applyUci(node.fen, moveUci), resolvedHint = oppHint ?? deriveOppHint(evaluation, cp);
    const child = upsertChild(node, moveUci, SOURCE.GENERATED_STOCKFISH, evaluation, null, app);
    if (hasBoardSemantics) { chosenOwnByKey.set(key, { moveUci, evaluation, cp, oppHint: resolvedHint }); recordPlanChoice(node.fen, moveUci, app?.actionToken); }
    return { answers: [child], voiSig, ownCp: cp, oppHint: resolvedHint };
  }

  async function prepareAnswer(node, ply, sidelinesTaken = 0, oppCapturedSquare = null, allowTheory = false) {
    if (isNodeTerminal(node)) return { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    const prepared = node.children.filter((c) => c.enabled && (c.isUserPreparedMove || c.isMainline));
    if (prepared.length) {
      for (const p of prepared) if (p.isQuiet == null) p.isQuiet = hasBoardSemantics && p.moveUci ? chess.applyUci(node.fen, p.moveUci)?.isQuiet !== false : true;
      return { answers: prepared, voiSig: 0, ownCp: moverCp(prepared[0].engineEvaluation, node.sideToMove), oppHint: null };
    }
    const disabled = new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci)), key = scopedKey(node, disabled);
    if (hasBoardSemantics && chosenOwnByKey.has(key)) {
      const prev = chosenOwnByKey.get(key), applied = !disabled.has(prev.moveUci) ? chess.applyUci(node.fen, prev.moveUci) : null;
      if (applied != null) { emit({ type: "expanded", relativePly: ply }); return { answers: [upsertChild(node, prev.moveUci, SOURCE.GENERATED_STOCKFISH, prev.evaluation, null, applied)], voiSig: 0.02, ownCp: prev.cp, oppHint: prev.oppHint }; }
    }

    emit({ type: "expanded", relativePly: ply });
    const beforeInfo = hasBoardSemantics ? chess.inspectPosition(node.fen, repertoireColor) : { phase: "opening", inCheck: false, maturity: 0, easeKey: "", schemaKey: "" };
    const tac = hasBoardSemantics && typeof chess.tacticalContext === "function" ? chess.tacticalContext(node.fen, oppCapturedSquare) : null;
    const isTacticalOrPost = (tac && (tac.legalCount <= 1 || tac.inCheck)) || (hasBoardSemantics && (beforeInfo.phase !== "opening" || ply > 18)) || (tac && oppCapturedSquare && tac.recaptureCount === 1);

    let preC1 = null;
    if (!isTacticalOrPost && tac && oppCapturedSquare && tac.recaptureCount > 1) {
      preC1 = await queryNodeSf(node, exactPlanMem.has(beforeInfo.easeKey) ? 2 : 1, disabled);
      const app0 = preC1.length ? chess.applyUci(node.fen, preC1[0].moveUci) : null;
      if (app0 && preC1[0].moveUci.slice(2, 4) === oppCapturedSquare && ["p", "n", "b"].includes(app0.piece)) {
        return commitOwn(node, key, preC1[0].moveUci, preC1[0].evaluation, moverCp(preC1[0].evaluation, node.sideToMove), app0);
      }
    }
    if (isTacticalOrPost) {
      const c1 = preC1 ?? (await queryNodeSf(node, 1, disabled));
      return c1.length ? commitOwn(node, key, c1[0].moveUci, c1[0].evaluation, moverCp(c1[0].evaluation, node.sideToMove)) : { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    }

    const existingMove = hasBoardSemantics ? existingOwnChoices.get(posKey(node.fen)) : null;
    const tieBreakSf = (cands, transCap) => {
      let chosenCand = cands[0], chosenApp = null, chosenCp = moverCp(chosenCand.evaluation, node.sideToMove);
      const secCp = cands.length >= 2 ? moverCp(cands[1].evaluation, node.sideToMove) : null;
      if (chosenCp != null && chosenCp < 9000 && secCp != null && chosenCp - secCp <= transCap) {
        const topCp = chosenCp;
        let bestSc = -Infinity;
        for (const cand of cands) {
          const cpV = moverCp(cand.evaluation, node.sideToMove), app = cpV != null ? chess.applyUci(node.fen, cand.moveUci) : null;
          if (!app) continue;
          const cap = knownPositions.has(posKey(app.fenAfter)) ? transCap : 8;
          if (topCp - cpV > cap || (topCp >= -15 && cpV < -45)) continue;
          const sc = scoreOwnCandidate(node.fen, cand.moveUci, topCp - cpV, app, beforeInfo, null, existingMove);
          if (sc > bestSc) { bestSc = sc; chosenCand = cand; chosenApp = app; chosenCp = cpV; }
        }
      }
      const vSig = chosenCp != null && secCp != null ? Math.min(0.35, Math.max(0, cpToWinProb(chosenCp) - cpToWinProb(secCp))) : 0;
      return commitOwn(node, key, chosenCand.moveUci, chosenCand.evaluation, chosenCp, chosenApp, vSig);
    };

    const inCoreWindow = !hasBoardSemantics || (((ply <= 6 && sidelinesTaken <= 1) || allowTheory) && !oppCapturedSquare);
    if (!inCoreWindow) {
      const want = exactPlanMem.has(beforeInfo.easeKey) ? 2 : 1;
      const candsLate = preC1 && preC1.length >= want ? preC1 : await queryNodeSf(node, want, disabled);
      return candsLate.length ? tieBreakSf(candsLate, 18) : { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    }

    let valid, maiaPreds;
    if (!hasBoardSemantics || (ply <= 2 && sidelinesTaken === 0) || (ply <= 1 && sidelinesTaken <= 1)) {
      emit({ type: "search", engine: "maia", fen: node.fen });
      [valid, maiaPreds] = await Promise.all([queryNodeSf(node, 3, disabled), Promise.resolve().then(() => maia.predictions(node.fen, ownTheoryRating, maiaHist(node)))]);
      checkAbort();
    } else {
      valid = await queryNodeSf(node, 3, disabled);
      if (!valid.length) return { answers: [], voiSig: 0, ownCp: null, oppHint: null };
      const b0 = valid[0], cp0 = moverCp(b0.evaluation, node.sideToMove), cp1 = valid.length >= 2 ? moverCp(valid[1].evaluation, node.sideToMove) : null;
      if (cp0 == null) return { answers: [upsertChild(node, b0.moveUci, SOURCE.GENERATED_STOCKFISH, b0.evaluation, null)], voiSig: 0, ownCp: null, oppHint: null };
      const cMoves = repertoireColor === "black" ? ["e8g8", "e8c8"] : ["e1g1", "e1c1"];
      const castleOmitted = cMoves.some((cm) => !disabled.has(cm) && !valid.some((v) => v.moveUci === cm) && chess.applyUci(node.fen, cm) != null);
      if (Math.abs(cp0) >= 100 || ((cp1 == null || cp0 - cp1 > 9) && !castleOmitted)) return tieBreakSf(valid, 20);
      emit({ type: "search", engine: "maia", fen: node.fen });
      maiaPreds = await Promise.resolve().then(() => maia.predictions(node.fen, ownTheoryRating, maiaHist(node)));
      checkAbort();
    }
    if (!valid.length) return { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    const theoryProbs = toProbMap(maiaPreds, disabled), rankedTh = [...theoryProbs.entries()].sort((a, b) => b[1] - a[1]);
    const gm1Mv = rankedTh[0]?.[0] ?? null, gm1P = rankedTh[0]?.[1] ?? 0;
    const convCands = hasBoardSemantics ? rankedTh.slice(0, 5).filter(([mvU, pr]) => { const app = pr >= 0.05 ? chess.applyUci(node.fen, mvU) : null; return !!(app && knownPositions.has(posKey(app.fenAfter))); }).map(([mvU]) => mvU) : [];

    const best = valid[0], bestCp = moverCp(best.evaluation, node.sideToMove);
    if (bestCp == null) return { answers: [upsertChild(node, best.moveUci, SOURCE.GENERATED_STOCKFISH, best.evaluation, null)], voiSig: 0, ownCp: null, oppHint: null };
    if (bestCp >= 9000) return commitOwn(node, key, best.moveUci, best.evaluation, bestCp);
    const pBest = theoryProbs.get(best.moveUci) ?? 1e-4;
    const bestWp = cpToWinProb(bestCp);
    const secondCp = valid.length >= 2 ? moverCp(valid[1].evaluation, node.sideToMove) : null;
    let voiSig = Math.min(0.35, secondCp != null ? Math.max(0, bestWp - cpToWinProb(secondCp)) : 0);

    const pool = new Map();
    for (const cand of valid) {
      const cp = moverCp(cand.evaluation, node.sideToMove);
      if (cp == null) continue;
      const applied = chess.applyUci(node.fen, cand.moveUci);
      if (applied == null) { if (cand === best) throw new Error(`illegal move ${cand.moveUci} from ${node.fen} (adapter returned no legal result)`); continue; }
      pool.set(cand.moveUci, { moveUci: cand.moveUci, evaluation: cand.evaluation, cp, applied, oppHint: deriveOppHint(cand.evaluation, cp) });
    }

    if (hasBoardSemantics) {
      const extra = [gm1Mv && !pool.has(gm1Mv) && gm1P >= 0.40 && gm1P >= 1.7 * pBest ? gm1Mv : null, convCands[0] && !pool.has(convCands[0]) ? convCands[0] : null].filter(Boolean);
      for (const exMv of [...new Set(extra)]) {
        const appEx = !disabled.has(exMv) ? chess.applyUci(node.fen, exMv) : null;
        if (!appEx) continue;
        if (chess.isTerminal(appEx.fenAfter) || isThreefold([...node.historyFens, appEx.fenAfter], appEx.fenAfter)) {
          const isMate = appEx.isCheckmate ?? !!(typeof chess.tacticalContext === "function" && (() => { const t = chess.tacticalContext(appEx.fenAfter); return t?.inCheck && t.legalCount === 0; })());
          const mateIn = isMate ? (node.sideToMove === "black" ? -1 : 1) : null;
          const termEval = best.evaluation && typeof best.evaluation === "object"
            ? { ...(typeof best.evaluation.engine === "string" ? { engine: best.evaluation.engine } : {}), depth: 1, score_cp: isMate ? null : 0, mate_in: mateIn, best_move_uci: exMv, pv: [exMv] }
            : null;
          if (isMate) return commitOwn(node, key, exMv, termEval, 9990, appEx);
          pool.set(exMv, { moveUci: exMv, evaluation: termEval, cp: 0, applied: appEx, oppHint: null });
          continue;
        }
        const oppCands = await querySf(appEx.fenAfter, 1, new Set());
        const rawEval = oppCands[0]?.evaluation, rawCp = oppCands.length ? moverCp(rawEval, node.sideToMove) : null;
        if (rawCp != null) {
          const adjMate = rawEval?.mate_in != null && rawEval.mate_in !== 0 && ((node.sideToMove === "white") === (rawEval.mate_in > 0))
            ? Math.sign(rawEval.mate_in) * Math.min(200, Math.abs(rawEval.mate_in) + 1) : (rawEval?.mate_in ?? null);
          const exEval = rawEval && typeof rawEval === "object"
            ? { ...(typeof rawEval.engine === "string" ? { engine: rawEval.engine } : {}), depth: rawEval.depth != null ? Math.min(64, rawEval.depth + 1) : null, score_cp: rawEval.score_cp ?? null, mate_in: adjMate, best_move_uci: exMv, pv: [exMv, ...(Array.isArray(rawEval.pv) ? rawEval.pv.slice(0, 7) : [])] }
            : rawEval;
          pool.set(exMv, { moveUci: exMv, evaluation: exEval, cp: rawCp - 6, applied: appEx, oppHint: { moveUci: oppCands[0].moveUci, evaluation: rawEval, cp: moverCp(rawEval, chess.sideToMove(appEx.fenAfter)) } });
        }
      }
    }

    let chosen = pool.get(best.moveUci) ?? { moveUci: best.moveUci, evaluation: best.evaluation, cp: bestCp, applied: null, oppHint: deriveOppHint(best.evaluation, bestCp) };
    let bestScore = -Infinity;
    for (const item of pool.values()) {
      const loss = Math.max(0, bestCp - item.cp), pM = theoryProbs.get(item.moveUci) ?? 1e-4;
      const wide = (hasBoardSemantics && knownPositions.has(posKey(item.applied.fenAfter))) || (pM >= 0.42 && pM >= 2.5 * Math.max(pBest, 1e-4));
      if (loss > (wide ? 30 : 15) || bestWp - cpToWinProb(item.cp) > (wide ? 0.032 : 0.017)) {
        if (item.moveUci === gm1Mv && loss >= 45) voiSig = Math.max(voiSig, Math.min(0.35, bestWp - cpToWinProb(item.cp)));
        continue;
      }
      if (bestCp >= -15 && item.cp < -45) continue;
      const score = scoreOwnCandidate(node.fen, item.moveUci, loss, item.applied, beforeInfo, pM, existingMove);
      if (score > bestScore) { bestScore = score; chosen = item; }
    }
    return commitOwn(node, key, chosen.moveUci, chosen.evaluation, chosen.cp, chosen.applied, voiSig, chosen.oppHint);
  }

  function handoverState(fen, ply, sidelinesTaken, prevPhase, quietStreak, lastOwnCp, prevOwnCp) {
    if (!hasBoardSemantics) return { factor: 1, phase: "opening", resolved: false };
    const info = chess.inspectPosition(fen, repertoireColor);
    if (openingScope && info.phase !== "opening" && prevPhase !== "opening" && quietStreak >= 2 && !info.inCheck) return { factor: 0.05, phase: info.phase, resolved: true };
    if (lastOwnCp != null && !info.inCheck && quietStreak >= 1) {
      if (lastOwnCp <= -320) return { factor: 0.05, phase: info.phase, resolved: true };
      const punished = sidelinesTaken > 0 && (lastOwnCp >= 105 || (prevOwnCp != null && lastOwnCp - prevOwnCp >= 48 && lastOwnCp >= 65));
      if ((sidelinesTaken === 0 && lastOwnCp >= 250) || punished) return { factor: 0.16, phase: info.phase, resolved: true };
    }
    if (openingScope && ply >= 10 && info.maturity >= 0.99 && quietStreak >= 2 && !info.inCheck) return { factor: 0.28, phase: info.phase, resolved: true };
    return { factor: 1, phase: info.phase, resolved: false };
  }

  async function expandOpponent(state) {
    const { node, ply, trueReach, spineReach, isCoTrunk, commitPrio, commitStepsLeft, sidelinesTaken, tier, prevPhase, quietStreak, lastOwnCp, prevOwnCp, sfOppHint } = state;
    checkAbort();
    if (remaining === 0 || ply + 2 > maxPlies || isNodeTerminal(node)) return;
    if (hasBoardSemantics && tier === 0) {
      const k = scopedKey(node, new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci)));
      if (expandedOppKeys.has(k)) {
        enqueue(1, trueReach * (plyDiscount ** ply) * 0.02, () => expandOpponent({ ...state, spineReach: spineReach * 0.02, isCoTrunk: false, commitPrio: 0, commitStepsLeft: 0, tier: 1 }));
        return;
      }
      expandedOppKeys.add(k);
    }

    emit({ type: "expanded", relativePly: ply });
    let { best, bestCp, useDual, userProbs, theoryProbs, disabled } = await searchOpponent(node, ply, sidelinesTaken, sfOppHint);
    const savedReplies = new Map(node.children.filter((c) => c.enabled).map((c) => [c.moveUci, c])), moves = new Set([...userProbs.keys(), ...theoryProbs.keys(), ...savedReplies.keys()]);
    if (best) moves.add(best.moveUci); if (!moves.size) return;

    const buildPrior = (bUci, bCp) => {
      const wMap = new Map(), mult = 1 + 0.25 * oppViability(bCp);
      let baseTot = 0, tot = 0;
      for (const u of moves) {
        const pu = userProbs.get(u) ?? 0, pt = theoryProbs.get(u) ?? pu; let w = useDual ? 0.62 * pu + 0.38 * pt : pu;
        if (useDual && pt < 0.015 && pu > 3 * pt && u !== bUci) w *= 0.74; baseTot += w; if (u === bUci && w > 0) w *= mult;
        wMap.set(u, w); tot += w;
      }
      const capTot = Math.min(1, baseTot); if (tot > 0) for (const [u, w] of wMap) wMap.set(u, w * (capTot / tot));
      return { wMap, capTot };
    };

    let { wMap: pTilde, capTot } = buildPrior(best?.moveUci, bestCp), aCrit = 0; const aMax = 0.23 * oppViability(bestCp);
    if (best && bestCp != null && bestCp < 9000 && tier === 0 && sidelinesTaken <= 1 && trueReach >= 0.06 && userProbs.size > 0 && aMax > 0.01 && (pTilde.get(best.moveUci) ?? 0) < aMax * capTot) {
      const c2 = await queryNodeSf(node, 2, disabled); if (c2.length) {
        best = c2[0]; bestCp = moverCp(best.evaluation, node.sideToMove); moves.add(best.moveUci); ({ wMap: pTilde, capTot } = buildPrior(best.moveUci, bestCp)); aCrit = oppAlphaCrit(bestCp, c2.length >= 2 ? moverCp(c2[1].evaluation, node.sideToMove) : null);
      }
    }
    const rows = []; let entropy = 0;
    for (const uci of moves) {
      const saved = savedReplies.get(uci), isBest = uci === best?.moveUci, isMate = isBest && bestCp >= 9000, rawUserProb = userProbs.has(uci) ? userProbs.get(uci) : null, pu = rawUserProb ?? 0;
      let pb = pTilde.get(uci) ?? 0;
      if (isMate) pb = Math.max(pb, 0.55);
      else if (isBest && aCrit > 0) pb = Math.max(pb, capTot > 0 ? aCrit * capTot : aCrit);
      if (saved && (PROTECTED_SOURCES.has(saved.source) || saved.isMainline)) pb = Math.max(pb, saved.isMainline ? 0.35 : 0.12);
      else if (pb <= 0 && isBest) pb = 1e-3;
      if (!saved && pb <= 0) continue;
      if (pb > 1e-6) entropy -= pb * Math.log(pb); rows.push({ uci, saved, isBest, isMate, rawUserProb, pu, pb });
    }
    rows.sort((a, b) => Number(b.isMate) - Number(a.isMate) || b.pb - a.pb || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0));
    if (!rows.length) return;

    const isDiffuse = Math.exp(entropy) >= 4.1, p1 = Math.max(rows[0].pb, 1e-6), disc = plyDiscount ** ply;
    const { factor: hFactor, phase: curPhase, resolved } = handoverState(node.fen, ply, sidelinesTaken, prevPhase, quietStreak, lastOwnCp, prevOwnCp);
    let cum = 0;
    for (let rankIdx = 0; rankIdx < rows.length; rankIdx++) {
      const { uci, saved, isBest, isMate, rawUserProb, pu, pb } = rows[rankIdx];
      const maxP = Math.max(pb, pu);
      const moveTier = !saved && rankIdx >= 1 && (maxP < 0.018 || (rankIdx >= 2 && cum >= 0.91 && maxP < 0.052)) ? Math.max(tier, 1) : tier;
      cum += pb;

      const appliedHint = hasBoardSemantics ? chess.applyUci(node.fen, uci) : null;
      const isForcing = !!appliedHint?.isForcing, isPawnBreak = !!appliedHint?.isPawnBreak;
      const fMult = isForcing ? 1.15 : isPawnBreak ? 1.04 : 1, childTrueReach = trueReach * pb;
      let rawPrio, nextSpine = childTrueReach, nextCoTrunk = isCoTrunk, nextCommit = 0, nextCommitSteps = 0, nextSidelines = sidelinesTaken;

      if (rankIdx === 0) {
        if (sidelinesTaken === 0) {
          nextSpine = ply <= 1 ? childTrueReach : spineReach * (pb ** 0.45);
          rawPrio = Math.max(childTrueReach, nextSpine) * disc * hFactor * fMult;
        } else {
          if (isCoTrunk) nextSpine = spineReach * (pb ** 0.56);
          const base = isCoTrunk ? Math.max(childTrueReach, nextSpine) : childTrueReach * (compoundDecay ** Math.max(0, sidelinesTaken - 1));
          rawPrio = base * disc * hFactor * fMult;
          if (!resolved && commitStepsLeft > 0 && pb >= 0.11) {
            rawPrio = Math.max(rawPrio, commitPrio * stepKeep(commitStepsLeft));
            nextCommit = commitStepsLeft === 2 ? commitPrio : 0;
            nextCommitSteps = commitStepsLeft - 1;
          }
        }
      } else {
        nextSidelines = sidelinesTaken + 1;
        if (ply <= 1) {
          rawPrio = trueReach * pb * (rankIdx <= 2 ? 1 : 1 / (1 + 0.28 * (rankIdx - 2))) * disc * hFactor * fMult;
        } else {
          const breadthFac = 1 / (1 + 0.38 * Math.max(0, rankIdx - 1));
          const diffuseFac = isDiffuse && !isForcing && !isPawnBreak && pb < 0.22 ? 0.55 : 1;
          const effParent = (sidelinesTaken === 0 || isCoTrunk ? (trueReach ** 0.56) * (spineReach ** 0.44) : trueReach * (compoundDecay ** sidelinesTaken)) * (isCoTrunk ? compoundDecay : 1);
          rawPrio = (0.78 * effParent * pb * ((pb / p1) ** 0.40) * diffuseFac + 0.22 * trueReach * (0.75 * pu + 0.25 * pb)) * breadthFac * disc * hFactor * fMult;
        }
        nextCoTrunk = ply <= 1 && rankIdx === 1 && pb >= 0.24;
        if (!resolved && moveTier === 0 && nextSidelines <= 2) {
          nextCommit = rawPrio * (ply === 0 ? 0.80 : 1);
          nextCommitSteps = pb >= 0.18 && sidelinesTaken === 0 && ply >= 1 ? 2 : 1;
        }
      }

      const qAfterOpp = appliedHint?.isQuiet !== false ? quietStreak + 1 : 0;
      enqueue(moveTier, (isMate ? 1e9 : rawPrio) * (moveTier >= 1 ? 0.02 : 1), async () => {
        checkAbort();
        const before = summary.addedCount;
        const source = isBest ? SOURCE.GENERATED_STOCKFISH : (saved?.source ?? SOURCE.GENERATED_MAIA3);
        const child = PROTECTED_SOURCES.has(saved?.source) ? saved : upsertChild(node, uci, source, isBest ? best.evaluation : null, rawUserProb, appliedHint);
        const { answers, voiSig, ownCp, oppHint } = await prepareAnswer(child, ply + 1, nextSidelines, appliedHint?.capturedSquare ?? null, nextCoTrunk && ply <= 1);
        if (summary.addedCount > before) remaining--;
        for (const answer of answers) {
          const ansCp = answers.length > 1 ? moverCp(answer.engineEvaluation, child.sideToMove) : ownCp;
          scheduleOpponent({ node: answer, ply: ply + 2, trueReach: childTrueReach, spineReach: nextSpine, isCoTrunk: nextCoTrunk, commitPrio: nextCommit, commitStepsLeft: nextCommitSteps, sidelinesTaken: nextSidelines, tier: moveTier, prevPhase: curPhase, quietStreak: answer.isQuiet !== false ? qAfterOpp + 1 : 0, lastOwnCp: ansCp, prevOwnCp: lastOwnCp, voiSig, sfOppHint: oppHint });
        }
      });
    }
  }

  function scheduleOpponent(s) {
    if (remaining === 0 || s.ply + 2 > maxPlies || isNodeTerminal(s.node)) return;
    if (hasBoardSemantics && s.tier === 0 && expandedOppKeys.has(scopedKey(s.node, new Set(s.node.children.filter((c) => !c.enabled).map((c) => c.moveUci))))) {
      enqueue(1, s.trueReach * (plyDiscount ** s.ply) * 0.02, () => expandOpponent({ ...s, spineReach: s.spineReach * 0.02, isCoTrunk: false, commitPrio: 0, commitStepsLeft: 0, tier: 1 }));
      return;
    }
    const boost = 1 + 0.48 * Math.min(0.35, s.voiSig || 0);
    const trAdj = s.trueReach * boost, spAdj = s.spineReach * boost, cmAdj = (s.commitPrio || 0) * boost;
    const { factor: hFactor, resolved } = handoverState(s.node.fen, s.ply, s.sidelinesTaken, s.prevPhase, s.quietStreak, s.lastOwnCp, s.prevOwnCp);
    const disc = plyDiscount ** s.ply, effStepsLeft = resolved ? 0 : (s.commitStepsLeft || 0), effCoTrunk = s.isCoTrunk && !resolved;
    let ubPrio = s.ply <= 1 ? 1
      : s.sidelinesTaken === 0 ? Math.max(trAdj, spAdj * 0.68) * disc * hFactor
      : effCoTrunk ? Math.max(Math.max(trAdj, spAdj * 0.60) * disc * hFactor, effStepsLeft > 0 ? cmAdj * stepKeep(effStepsLeft) : 0)
      : effStepsLeft > 0 ? cmAdj * stepKeep(effStepsLeft)
      : trAdj * (compoundDecay ** Math.max(0, s.sidelinesTaken - 1)) * disc * hFactor * 0.40;
    if (s.tier >= 1) ubPrio *= 0.02;
    enqueue(s.tier, ubPrio, () => expandOpponent({ ...s, isCoTrunk: effCoTrunk, trueReach: trAdj, spineReach: spAdj, commitPrio: cmAdj, commitStepsLeft: effStepsLeft }));
  }

  checkAbort();
  if (!anchor.enabled) throw new Error("Enable this branch before generating moves.");
  if (anchor.sideToMove === repertoireColor) {
    const { answers, voiSig, ownCp, oppHint } = await prepareAnswer(anchor, 0, 0, null);
    if (summary.addedCount) remaining--;
    for (const answer of answers) {
      const ansCp = answers.length > 1 ? moverCp(answer.engineEvaluation, anchor.sideToMove) : ownCp;
      scheduleOpponent({ node: answer, ply: 1, trueReach: 1, spineReach: 1, isCoTrunk: false, commitPrio: 0, commitStepsLeft: 0, sidelinesTaken: 0, tier: 0, prevPhase: initInfo.phase, quietStreak: answer.isQuiet !== false ? 1 : 0, lastOwnCp: ansCp, prevOwnCp: null, voiSig, sfOppHint: oppHint });
    }
  } else {
    await expandOpponent({ node: anchor, ply: 0, trueReach: 1, spineReach: 1, isCoTrunk: false, commitPrio: 0, commitStepsLeft: 0, sidelinesTaken: 0, tier: 0, prevPhase: initInfo.phase, quietStreak: 0, lastOwnCp: null, prevOwnCp: null, sfOppHint: null });
  }
  while (remaining > 0 && pending.length) await pending.pop().visit();
  return { rootNodeId: anchor.id, addedCount: summary.addedCount, updatedCount: summary.updatedCount, highProbabilityUnprepared: summary.highProbabilityUnprepared, changes };
}
