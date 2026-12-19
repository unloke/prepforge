import { SOURCE, PROTECTED_SOURCES, childByUci, moverCp, toWorkingNode } from "./generation-tree.js";
export { SOURCE, buildExistingSubtreeFromFlatNodes } from "./generation-tree.js";
import { createAnswerPlanner } from "./generation-answer.js";
import { createOpponentPlanner } from "./generation-opponent.js";
// Pure browser planner. The server revalidates the parentage, legality and flags
// of every generated move before persisting the plan.
import { MAINLINE_THRESHOLD } from "../generated/shared-constants.js";
import { MAX_GENERATE_BUDGET } from "./build-generate-settings.js";

export function abortError() {
  return Object.assign(new Error("Build generation aborted"), { name: "AbortError" });
}

// Mirror of OpeningBuilderService._clamp_rating (opening_builder.py:220-226): coerce to int,
// default 2200 on garbage, clamp 600-2600.
function clampRating(rating) {
  const value = Number.parseInt(rating, 10);
  return Number.isNaN(value) ? 2200 : Math.max(600, Math.min(2600, value));
}

// Optional fine-grained lifecycle stream `onEvent`: the planner emits
// { type: "search", engine: "stockfish"|"maia", fen } before each engine call and
// { type: "expanded", relativePly } after a node finishes expanding. Purely
// observational — it never affects the plan, so determinism is unchanged.
export async function generateBuildPlan({
  rootFen,
  rootNodeId = null,
  existingSubtree = null,
  repertoireColor,
  budget,
  maiaRating,
  coverage = null,
  repertoireContext = null,
  engine,
  maia,
  chess,
  onProgress = () => {},
  onEvent = () => {},
  signal = null,
} = {}) {
  if (!engine || !maia || !chess) throw new Error("generateBuildPlan requires engine, maia, and chess adapters");
  if (!repertoireColor) throw new Error("generateBuildPlan requires repertoireColor");
  if (!Number.isInteger(budget) || budget < 1 || budget > MAX_GENERATE_BUDGET)
    throw new Error("Invalid Generate budget");
  const rating = clampRating(maiaRating);

  // Anchor = root of the selected subtree. Use the supplied subtree when present (so existing
  // children merge), else synthesize a childless anchor from rootFen.
  const anchorSource = existingSubtree || {
    id: rootNodeId,
    fen: rootFen,
    side_to_move: chess.sideToMove(rootFen),
    children: [],
  };
  const priorHistory =
    Array.isArray(repertoireContext?.rootHistoryFens) && repertoireContext.rootHistoryFens.length
      ? repertoireContext.rootHistoryFens.slice(0, -1)
      : [];
  const anchor = toWorkingNode(anchorSource, chess, priorHistory);
  // Every planned_add anchored at the root needs a real parentRef; a null anchor id would
  // produce an unanchored plan apply-plan must reject. Require it up front.
  if (anchor.id == null)
    throw new Error("generateBuildPlan requires existingSubtree.id or rootNodeId (the anchor node id)");

  const changes = [],
    summary = { addedCount: 0, updatedCount: 0, highProbabilityUnprepared: 0 };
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

  const hasBoardSemantics = typeof chess.positionKey === "function" && typeof chess.inspectPosition === "function";
  const posKey = (fen) => (typeof chess.positionKey === "function" ? chess.positionKey(fen) : fen);
  const searchKey = (fen) => chess.searchPositionKey?.(fen) ?? fen;
  const repKeysOf = (fens) => {
    if (!hasBoardSemantics || !Array.isArray(fens) || fens.length < 4) return null;
    const counts = new Map(),
      reps = new Set();
    for (const f of fens) {
      const pk = posKey(f),
        n = (counts.get(pk) || 0) + 1;
      counts.set(pk, n);
      if (n >= 2) reps.add(pk);
    }
    return reps.size ? reps : null;
  };
  const scopedKey = (node, disabled) => {
    const rk = repKeysOf(node.historyFens),
      base = searchKey(node.fen),
      d = disabled.size ? [...disabled].sort().join(",") : "",
      r = rk ? [...rk].sort().join(",") : "";
    return d || r ? `${base}|${d}|${r}` : base;
  };
  const isThreefold = (fens, targetFen) => {
    if (!hasBoardSemantics || !Array.isArray(fens) || fens.length < 5) return false;
    const t = posKey(targetFen);
    let n = 0;
    for (let i = fens.length - 1; i >= 0; i--) if (posKey(fens[i]) === t && ++n >= 3) return true;
    return false;
  };
  const isNodeTerminal = (node) => chess.isTerminal(node.fen) || isThreefold(node.historyFens, node.fen),
    maiaHist = (node) => node.historyFens?.slice(-8);
  const knownPositions = new Set(repertoireContext?.knownPositions || []);
  const existingOwnChoices = new Map(repertoireContext?.existingOwnChoices || []);
  const chosenOwnByKey = new Map(),
    expandedOppKeys = new Set(),
    exactPlanMem = new Map(),
    schemaPlanMem = new Map();

  const bumpPlan = (map, key, token) => {
    if (key && token) {
      if (!map.has(key)) map.set(key, new Map());
      map.get(key).set(token, (map.get(key).get(token) || 0) + 1);
    }
  };
  const recordPlanChoice = (fen, moveUci, tokenHint = null) => {
    if (!hasBoardSemantics) return;
    const info = chess.inspectPosition(fen, repertoireColor),
      token = tokenHint || (chess.actionToken?.(fen, moveUci) ?? moveUci);
    bumpPlan(exactPlanMem, info.easeKey, token);
    bumpPlan(schemaPlanMem, info.schemaKey, token);
  };
  const planBonus = (map, key, token, weight) => {
    const bucket = key ? map.get(key) : null;
    if (!bucket?.has(token)) return 0;
    let total = 0;
    for (const v of bucket.values()) total += v;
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
        if (
          node.sideToMove === repertoireColor &&
          (child.isUserPreparedMove || child.isMainline) &&
          child.moveUci
        ) {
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
      if (evaluation != null && existing.engineEvaluation == null) {
        existing.engineEvaluation = evaluation;
        changed.engineEvaluation = evaluation;
      }
      if (probability != null && existing.maiaProbability == null) {
        existing.maiaProbability = probability;
        changed.maiaProbability = probability;
      }
      if (
        !PROTECTED_SOURCES.has(existing.source) &&
        source === SOURCE.GENERATED_STOCKFISH &&
        existing.source !== source
      ) {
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
    const applied = preApplied ?? chess.applyUci(parent.fen, moveUci);
    if (applied == null)
      throw new Error(`illegal move ${moveUci} from ${parent.fen} (adapter returned no legal result)`);
    // First admitted move is the mainline when no saved sibling already claims it.
    const isMainline = !parent.children.some((c) => c.isMainline);
    // is_user_prepared_move is recomputed by the
    // server; tracked here only so we don't drift, never sent as a final flag.
    const isUserPreparedMove = parent.sideToMove === repertoireColor,
      tempId = `tmp-${++tempCounter}`;
    const historyFens =
      typeof applied.fenAfter === "string"
        ? [...(parent.historyFens || []), applied.fenAfter]
        : parent.historyFens || [];
    const child = {
      id: null,
      tempId,
      enabled: true,
      fen: applied.fenAfter,
      historyFens,
      isQuiet: applied.isQuiet !== false,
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
    coverage?.add(parent, child);
    if (hasBoardSemantics) knownPositions.add(posKey(applied.fenAfter));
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

  const maxPlies = coverage ? coverage.horizon + 1 : 24,
    plyDiscount = 0.9,
    compoundDecay = 0.72,
    stepKeep = (s) => (s === 2 ? 0.9 : 0.72);
  const oppTheoryRating = Math.max(rating, 2400),
    ownTheoryRating = Math.min(2600, Math.max(rating + 350, 2400));
  const initInfo = hasBoardSemantics
    ? chess.inspectPosition(anchor.fen, repertoireColor)
    : { phase: "opening", inCheck: false, maturity: 0 };
  const openingScope = initInfo.phase === "opening",
    pending = [];
  const work = { remaining: budget };

  const isWorse = (a, b) => (a.tier !== b.tier ? a.tier > b.tier : a.priority < b.priority);
  function enqueue(tier, priority, visit) {
    const item = { tier, priority, visit };
    let low = 0,
      high = pending.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (isWorse(pending[mid], item)) low = mid + 1;
      else high = mid;
    }
    pending.splice(low, 0, item);
  }

  const toProbMap = (preds, disabled) =>
    new Map((preds ?? []).filter((r) => !disabled.has(r.move_uci)).map((r) => [r.move_uci, r.probability]));
  const rawSfCache = new Map(),
    fetchRawSf = async (fen, want) => {
      const k = searchKey(fen),
        hit = rawSfCache.get(k);
      if (hit && hit.requested >= want) return hit.items;
      emit({ type: "search", engine: "stockfish", fen });
      const items = (await Promise.resolve().then(() => engine.candidates(fen, want))) ?? [];
      checkAbort();
      rawSfCache.set(k, { requested: want, items });
      return items;
    },
    querySf = async (fen, count, disabled) =>
      (await fetchRawSf(fen, count + disabled.size)).filter((c) => !disabled.has(c.moveUci)).slice(0, count);
  const drawEval = (ev, moveUci) => ({
      ...(typeof ev?.engine === "string" ? { engine: ev.engine } : {}),
      depth: 1,
      score_cp: 0,
      mate_in: null,
      best_move_uci: moveUci,
      pv: [moveUci],
    }),
    queryNodeSf = async (node, count, disabled) => {
      const rk = repKeysOf(node.historyFens);
      if (!rk) return querySf(node.fen, count, disabled);
      const adj = (await fetchRawSf(node.fen, Math.max(count, 2) + disabled.size))
        .filter((c) => !disabled.has(c.moveUci))
        .map((c) => {
          const app = chess.applyUci(node.fen, c.moveUci);
          return app && rk.has(posKey(app.fenAfter)) ? { ...c, evaluation: drawEval(c.evaluation, c.moveUci) } : c;
        });
      for (const u of chess.repetitionMoves?.(node.fen, rk) || [])
        if (!disabled.has(u) && !adj.some((c) => c.moveUci === u))
          adj.push({ moveUci: u, evaluation: drawEval(adj[0]?.evaluation, u), rank: adj.length + 1 });
      adj.sort(
        (a, b) =>
          (moverCp(b.evaluation, node.sideToMove) ?? -1e9) - (moverCp(a.evaluation, node.sideToMove) ?? -1e9),
      );
      return adj.slice(0, count);
    };
  const deriveOppHint = (ownEval, ownCp) => {
    const oppMove = ownEval?.pv?.[1];
    if (!oppMove || typeof oppMove !== "string") return null;
    const derivedEval =
      ownEval.mate_in == null && typeof ownEval.engine === "string"
        ? {
            engine: ownEval.engine,
            depth: ownEval.depth != null ? Math.max(1, ownEval.depth - 1) : null,
            score_cp: ownEval.score_cp ?? null,
            mate_in: null,
            best_move_uci: oppMove,
            pv: ownEval.pv.slice(1),
          }
        : null;
    return { moveUci: oppMove, evaluation: derivedEval, cp: ownCp != null ? -ownCp : null };
  };

  async function searchOpponent(node, ply, sidelinesTaken, sfOppHint) {
    const disabled = new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci));
    const oppTac =
      hasBoardSemantics && typeof chess.tacticalContext === "function" ? chess.tacticalContext(node.fen) : null;
    if (oppTac?.legalCount === 1 && oppTac.onlyMoveUci) {
      if (disabled.has(oppTac.onlyMoveUci))
        return { best: null, bestCp: null, useDual: false, userProbs: new Map(), theoryProbs: new Map(), disabled };
      const onlyApp = chess.applyUci(node.fen, oppTac.onlyMoveUci),
        onlyRep = !!(onlyApp && repKeysOf(node.historyFens)?.has(posKey(onlyApp.fenAfter)));
      const forcedHint = onlyRep
          ? { moveUci: oppTac.onlyMoveUci, evaluation: drawEval(null, oppTac.onlyMoveUci), cp: 0 }
          : sfOppHint?.moveUci === oppTac.onlyMoveUci
            ? sfOppHint
            : null,
        onlyMap = new Map([[oppTac.onlyMoveUci, 1]]);
      return {
        best: forcedHint,
        bestCp: forcedHint?.cp ?? null,
        useDual: false,
        userProbs: onlyMap,
        theoryProbs: onlyMap,
        disabled,
      };
    }
    const useDual = oppTheoryRating !== rating && ply <= 2 && sidelinesTaken <= 1,
      validHint =
        !repKeysOf(node.historyFens) &&
        sfOppHint &&
        !disabled.has(sfOppHint.moveUci) &&
        (!hasBoardSemantics || chess.applyUci(node.fen, sfOppHint.moveUci) != null)
          ? sfOppHint
          : null;
    emit({ type: "search", engine: "maia", fen: node.fen });
    const [candidates, maiaPair] = await Promise.all([
      validHint ? [validHint] : queryNodeSf(node, 1, disabled),
      useDual && typeof maia.predictionsMulti === "function"
        ? Promise.resolve().then(() => maia.predictionsMulti(node.fen, [rating, oppTheoryRating], maiaHist(node)))
        : Promise.resolve()
            .then(() => maia.predictions(node.fen, rating, maiaHist(node)))
            .then((res) => [res, res]),
    ]);
    checkAbort();
    const [userPreds, theoryPreds] = maiaPair || [[], []],
      validCands = (candidates ?? []).filter((c) => !disabled.has(c.moveUci)).slice(0, 1);
    const best = validHint ?? validCands[0] ?? null;
    return {
      best,
      bestCp: validHint ? validHint.cp : best ? moverCp(best.evaluation, node.sideToMove) : null,
      useDual,
      userProbs: toProbMap(userPreds, disabled),
      theoryProbs: toProbMap(theoryPreds, disabled),
      disabled,
    };
  }

  const prepareAnswer = createAnswerPlanner({
    hasBoardSemantics,
    knownPositions,
    posKey,
    chess,
    planBonus,
    exactPlanMem,
    schemaPlanMem,
    repertoireColor,
    deriveOppHint,
    upsertChild,
    chosenOwnByKey,
    recordPlanChoice,
    isNodeTerminal,
    scopedKey,
    emit,
    queryNodeSf,
    existingOwnChoices,
    maia,
    ownTheoryRating,
    maiaHist,
    checkAbort,
    toProbMap,
    isThreefold,
    querySf,
  });
  const { expandOpponent, scheduleOpponent } = createOpponentPlanner({
    hasBoardSemantics,
    chess,
    repertoireColor,
    openingScope,
    checkAbort,
    work,
    maxPlies,
    isNodeTerminal,
    scopedKey,
    expandedOppKeys,
    enqueue,
    plyDiscount,
    emit,
    searchOpponent,
    queryNodeSf,
    compoundDecay,
    stepKeep,
    summary,
    upsertChild,
    prepareAnswer,
  });

  checkAbort();
  if (!anchor.enabled) throw new Error("Enable this branch before generating moves.");
  if (coverage && (await coverage.reached())) return { rootNodeId: anchor.id, ...summary, changes };
  if (anchor.sideToMove === repertoireColor) {
    const { answers, voiSig, ownCp, oppHint } = await prepareAnswer(anchor, 0, 0, null);
    if (summary.addedCount) work.remaining--;
    for (const answer of answers) {
      const ansCp = answers.length > 1 ? moverCp(answer.engineEvaluation, anchor.sideToMove) : ownCp;
      scheduleOpponent({
        node: answer,
        ply: 1,
        trueReach: 1,
        spineReach: 1,
        isCoTrunk: false,
        commitPrio: 0,
        commitStepsLeft: 0,
        sidelinesTaken: 0,
        tier: 0,
        prevPhase: initInfo.phase,
        quietStreak: answer.isQuiet !== false ? 1 : 0,
        lastOwnCp: ansCp,
        prevOwnCp: null,
        voiSig,
        sfOppHint: oppHint,
      });
    }
  } else {
    await expandOpponent({
      node: anchor,
      ply: 0,
      trueReach: 1,
      spineReach: 1,
      isCoTrunk: false,
      commitPrio: 0,
      commitStepsLeft: 0,
      sidelinesTaken: 0,
      tier: 0,
      prevPhase: initInfo.phase,
      quietStreak: 0,
      lastOwnCp: null,
      prevOwnCp: null,
      sfOppHint: null,
    });
  }
  while (work.remaining > 0 && pending.length) {
    if (coverage && (await coverage.reached())) break;
    await pending.pop().visit();
  }
  if (coverage) await coverage.reached();
  return {
    rootNodeId: anchor.id,
    addedCount: summary.addedCount,
    updatedCount: summary.updatedCount,
    highProbabilityUnprepared: summary.highProbabilityUnprepared,
    changes,
  };
}
