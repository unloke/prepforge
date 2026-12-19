import { SOURCE, moverCp, cpToWinProb } from "./generation-tree.js";

export function createAnswerPlanner({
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
}) {
  function scoreOwnCandidate(fen, moveUci, loss, applied, beforeInfo, pM, existingMove) {
    let score =
      -(loss / 16) +
      (pM != null ? 0.6 * Math.log(Math.max(pM, 1e-4)) : 0) +
      (existingMove && moveUci === existingMove ? 2.5 : 0);
    if (hasBoardSemantics && applied) {
      if (knownPositions.has(posKey(applied.fenAfter))) score += 2.2;
      const tok = applied.actionToken || chess.actionToken(fen, moveUci);
      score +=
        planBonus(exactPlanMem, beforeInfo.easeKey, tok, 0.85) +
        planBonus(schemaPlanMem, beforeInfo.schemaKey, tok, 0.35);
      if (beforeInfo.phase === "opening") {
        const afterMat = chess.inspectPosition(applied.fenAfter, repertoireColor).maturity;
        if (afterMat > beforeInfo.maturity) score += 0.22 * ((afterMat - beforeInfo.maturity) / 0.25);
      }
      if (applied.isQuiet) score += 0.1;
    }
    return score;
  }

  function commitOwn(node, key, moveUci, evaluation, cp, applied = null, voiSig = 0, oppHint = null) {
    const app = applied ?? chess.applyUci(node.fen, moveUci),
      resolvedHint = oppHint ?? deriveOppHint(evaluation, cp);
    const child = upsertChild(node, moveUci, SOURCE.GENERATED_STOCKFISH, evaluation, null, app);
    if (hasBoardSemantics) {
      chosenOwnByKey.set(key, { moveUci, evaluation, cp, oppHint: resolvedHint });
      recordPlanChoice(node.fen, moveUci, app?.actionToken);
    }
    return { answers: [child], voiSig, ownCp: cp, oppHint: resolvedHint };
  }

  async function prepareAnswer(node, ply, sidelinesTaken = 0, oppCapturedSquare = null, allowTheory = false) {
    if (isNodeTerminal(node)) return { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    const prepared = node.children.filter((c) => c.enabled && (c.isUserPreparedMove || c.isMainline));
    if (prepared.length) {
      for (const p of prepared)
        if (p.isQuiet == null)
          p.isQuiet =
            hasBoardSemantics && p.moveUci ? chess.applyUci(node.fen, p.moveUci)?.isQuiet !== false : true;
      return {
        answers: prepared,
        voiSig: 0,
        ownCp: moverCp(prepared[0].engineEvaluation, node.sideToMove),
        oppHint: null,
      };
    }
    const disabled = new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci)),
      key = scopedKey(node, disabled);
    if (hasBoardSemantics && chosenOwnByKey.has(key)) {
      const prev = chosenOwnByKey.get(key),
        applied = !disabled.has(prev.moveUci) ? chess.applyUci(node.fen, prev.moveUci) : null;
      if (applied != null) {
        emit({ type: "expanded", relativePly: ply });
        return {
          answers: [upsertChild(node, prev.moveUci, SOURCE.GENERATED_STOCKFISH, prev.evaluation, null, applied)],
          voiSig: 0.02,
          ownCp: prev.cp,
          oppHint: prev.oppHint,
        };
      }
    }

    emit({ type: "expanded", relativePly: ply });
    const beforeInfo = hasBoardSemantics
      ? chess.inspectPosition(node.fen, repertoireColor)
      : { phase: "opening", inCheck: false, maturity: 0, easeKey: "", schemaKey: "" };
    const tac =
      hasBoardSemantics && typeof chess.tacticalContext === "function"
        ? chess.tacticalContext(node.fen, oppCapturedSquare)
        : null;
    const isTacticalOrPost =
      (tac && (tac.legalCount <= 1 || tac.inCheck)) ||
      (hasBoardSemantics && (beforeInfo.phase !== "opening" || ply > 18)) ||
      (tac && oppCapturedSquare && tac.recaptureCount === 1);

    let preC1 = null;
    if (!isTacticalOrPost && tac && oppCapturedSquare && tac.recaptureCount > 1) {
      preC1 = await queryNodeSf(node, exactPlanMem.has(beforeInfo.easeKey) ? 2 : 1, disabled);
      const app0 = preC1.length ? chess.applyUci(node.fen, preC1[0].moveUci) : null;
      if (app0 && preC1[0].moveUci.slice(2, 4) === oppCapturedSquare && ["p", "n", "b"].includes(app0.piece)) {
        return commitOwn(
          node,
          key,
          preC1[0].moveUci,
          preC1[0].evaluation,
          moverCp(preC1[0].evaluation, node.sideToMove),
          app0,
        );
      }
    }
    if (isTacticalOrPost) {
      const c1 = preC1 ?? (await queryNodeSf(node, 1, disabled));
      return c1.length
        ? commitOwn(node, key, c1[0].moveUci, c1[0].evaluation, moverCp(c1[0].evaluation, node.sideToMove))
        : { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    }

    const existingMove = hasBoardSemantics ? existingOwnChoices.get(posKey(node.fen)) : null;
    const tieBreakSf = (cands, transCap) => {
      let chosenCand = cands[0],
        chosenApp = null,
        chosenCp = moverCp(chosenCand.evaluation, node.sideToMove);
      const secCp = cands.length >= 2 ? moverCp(cands[1].evaluation, node.sideToMove) : null;
      if (chosenCp != null && chosenCp < 9000 && secCp != null && chosenCp - secCp <= transCap) {
        const topCp = chosenCp;
        let bestSc = -Infinity;
        for (const cand of cands) {
          const cpV = moverCp(cand.evaluation, node.sideToMove),
            app = cpV != null ? chess.applyUci(node.fen, cand.moveUci) : null;
          if (!app) continue;
          const cap = knownPositions.has(posKey(app.fenAfter)) ? transCap : 8;
          if (topCp - cpV > cap || (topCp >= -15 && cpV < -45)) continue;
          const sc = scoreOwnCandidate(node.fen, cand.moveUci, topCp - cpV, app, beforeInfo, null, existingMove);
          if (sc > bestSc) {
            bestSc = sc;
            chosenCand = cand;
            chosenApp = app;
            chosenCp = cpV;
          }
        }
      }
      const vSig =
        chosenCp != null && secCp != null
          ? Math.min(0.35, Math.max(0, cpToWinProb(chosenCp) - cpToWinProb(secCp)))
          : 0;
      return commitOwn(node, key, chosenCand.moveUci, chosenCand.evaluation, chosenCp, chosenApp, vSig);
    };

    const inCoreWindow =
      !hasBoardSemantics || (((ply <= 6 && sidelinesTaken <= 1) || allowTheory) && !oppCapturedSquare);
    if (!inCoreWindow) {
      const want = exactPlanMem.has(beforeInfo.easeKey) ? 2 : 1;
      const candsLate = preC1 && preC1.length >= want ? preC1 : await queryNodeSf(node, want, disabled);
      return candsLate.length ? tieBreakSf(candsLate, 18) : { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    }

    let valid, maiaPreds;
    if (!hasBoardSemantics || (ply <= 2 && sidelinesTaken === 0) || (ply <= 1 && sidelinesTaken <= 1)) {
      emit({ type: "search", engine: "maia", fen: node.fen });
      [valid, maiaPreds] = await Promise.all([
        queryNodeSf(node, 3, disabled),
        Promise.resolve().then(() => maia.predictions(node.fen, ownTheoryRating, maiaHist(node))),
      ]);
      checkAbort();
    } else {
      valid = await queryNodeSf(node, 3, disabled);
      if (!valid.length) return { answers: [], voiSig: 0, ownCp: null, oppHint: null };
      const b0 = valid[0],
        cp0 = moverCp(b0.evaluation, node.sideToMove),
        cp1 = valid.length >= 2 ? moverCp(valid[1].evaluation, node.sideToMove) : null;
      if (cp0 == null)
        return {
          answers: [upsertChild(node, b0.moveUci, SOURCE.GENERATED_STOCKFISH, b0.evaluation, null)],
          voiSig: 0,
          ownCp: null,
          oppHint: null,
        };
      const cMoves = repertoireColor === "black" ? ["e8g8", "e8c8"] : ["e1g1", "e1c1"];
      const castleOmitted = cMoves.some(
        (cm) => !disabled.has(cm) && !valid.some((v) => v.moveUci === cm) && chess.applyUci(node.fen, cm) != null,
      );
      if (Math.abs(cp0) >= 100 || ((cp1 == null || cp0 - cp1 > 9) && !castleOmitted)) return tieBreakSf(valid, 20);
      emit({ type: "search", engine: "maia", fen: node.fen });
      maiaPreds = await Promise.resolve().then(() => maia.predictions(node.fen, ownTheoryRating, maiaHist(node)));
      checkAbort();
    }
    if (!valid.length) return { answers: [], voiSig: 0, ownCp: null, oppHint: null };
    const theoryProbs = toProbMap(maiaPreds, disabled),
      rankedTh = [...theoryProbs.entries()].sort((a, b) => b[1] - a[1]);
    const gm1Mv = rankedTh[0]?.[0] ?? null,
      gm1P = rankedTh[0]?.[1] ?? 0;
    const convCands = hasBoardSemantics
      ? rankedTh
          .slice(0, 5)
          .filter(([mvU, pr]) => {
            const app = pr >= 0.05 ? chess.applyUci(node.fen, mvU) : null;
            return !!(app && knownPositions.has(posKey(app.fenAfter)));
          })
          .map(([mvU]) => mvU)
      : [];

    const best = valid[0],
      bestCp = moverCp(best.evaluation, node.sideToMove);
    if (bestCp == null)
      return {
        answers: [upsertChild(node, best.moveUci, SOURCE.GENERATED_STOCKFISH, best.evaluation, null)],
        voiSig: 0,
        ownCp: null,
        oppHint: null,
      };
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
      if (applied == null) {
        if (cand === best)
          throw new Error(`illegal move ${cand.moveUci} from ${node.fen} (adapter returned no legal result)`);
        continue;
      }
      pool.set(cand.moveUci, {
        moveUci: cand.moveUci,
        evaluation: cand.evaluation,
        cp,
        applied,
        oppHint: deriveOppHint(cand.evaluation, cp),
      });
    }

    if (hasBoardSemantics) {
      const extra = [
        gm1Mv && !pool.has(gm1Mv) && gm1P >= 0.4 && gm1P >= 1.7 * pBest ? gm1Mv : null,
        convCands[0] && !pool.has(convCands[0]) ? convCands[0] : null,
      ].filter(Boolean);
      for (const exMv of [...new Set(extra)]) {
        const appEx = !disabled.has(exMv) ? chess.applyUci(node.fen, exMv) : null;
        if (!appEx) continue;
        if (
          chess.isTerminal(appEx.fenAfter) ||
          isThreefold([...node.historyFens, appEx.fenAfter], appEx.fenAfter)
        ) {
          const isMate =
            appEx.isCheckmate ??
            !!(
              typeof chess.tacticalContext === "function" &&
              (() => {
                const t = chess.tacticalContext(appEx.fenAfter);
                return t?.inCheck && t.legalCount === 0;
              })()
            );
          const mateIn = isMate ? (node.sideToMove === "black" ? -1 : 1) : null;
          const termEval =
            best.evaluation && typeof best.evaluation === "object"
              ? {
                  ...(typeof best.evaluation.engine === "string" ? { engine: best.evaluation.engine } : {}),
                  depth: 1,
                  score_cp: isMate ? null : 0,
                  mate_in: mateIn,
                  best_move_uci: exMv,
                  pv: [exMv],
                }
              : null;
          if (isMate) return commitOwn(node, key, exMv, termEval, 9990, appEx);
          pool.set(exMv, { moveUci: exMv, evaluation: termEval, cp: 0, applied: appEx, oppHint: null });
          continue;
        }
        const oppCands = await querySf(appEx.fenAfter, 1, new Set());
        const rawEval = oppCands[0]?.evaluation,
          rawCp = oppCands.length ? moverCp(rawEval, node.sideToMove) : null;
        if (rawCp != null) {
          const adjMate =
            rawEval?.mate_in != null &&
            rawEval.mate_in !== 0 &&
            (node.sideToMove === "white") === rawEval.mate_in > 0
              ? Math.sign(rawEval.mate_in) * Math.min(200, Math.abs(rawEval.mate_in) + 1)
              : (rawEval?.mate_in ?? null);
          const exEval =
            rawEval && typeof rawEval === "object"
              ? {
                  ...(typeof rawEval.engine === "string" ? { engine: rawEval.engine } : {}),
                  depth: rawEval.depth != null ? Math.min(64, rawEval.depth + 1) : null,
                  score_cp: rawEval.score_cp ?? null,
                  mate_in: adjMate,
                  best_move_uci: exMv,
                  pv: [exMv, ...(Array.isArray(rawEval.pv) ? rawEval.pv.slice(0, 7) : [])],
                }
              : rawEval;
          pool.set(exMv, {
            moveUci: exMv,
            evaluation: exEval,
            cp: rawCp - 6,
            applied: appEx,
            oppHint: {
              moveUci: oppCands[0].moveUci,
              evaluation: rawEval,
              cp: moverCp(rawEval, chess.sideToMove(appEx.fenAfter)),
            },
          });
        }
      }
    }

    let chosen = pool.get(best.moveUci) ?? {
      moveUci: best.moveUci,
      evaluation: best.evaluation,
      cp: bestCp,
      applied: null,
      oppHint: deriveOppHint(best.evaluation, bestCp),
    };
    let bestScore = -Infinity;
    for (const item of pool.values()) {
      const loss = Math.max(0, bestCp - item.cp),
        pM = theoryProbs.get(item.moveUci) ?? 1e-4;
      const wide =
        (hasBoardSemantics && knownPositions.has(posKey(item.applied.fenAfter))) ||
        (pM >= 0.42 && pM >= 2.5 * Math.max(pBest, 1e-4));
      if (loss > (wide ? 30 : 15) || bestWp - cpToWinProb(item.cp) > (wide ? 0.032 : 0.017)) {
        if (item.moveUci === gm1Mv && loss >= 45)
          voiSig = Math.max(voiSig, Math.min(0.35, bestWp - cpToWinProb(item.cp)));
        continue;
      }
      if (bestCp >= -15 && item.cp < -45) continue;
      const score = scoreOwnCandidate(node.fen, item.moveUci, loss, item.applied, beforeInfo, pM, existingMove);
      if (score > bestScore) {
        bestScore = score;
        chosen = item;
      }
    }
    return commitOwn(
      node,
      key,
      chosen.moveUci,
      chosen.evaluation,
      chosen.cp,
      chosen.applied,
      voiSig,
      chosen.oppHint,
    );
  }

  return prepareAnswer;
}
