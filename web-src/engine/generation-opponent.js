import { SOURCE, PROTECTED_SOURCES, moverCp, oppViability, oppAlphaCrit } from "./generation-tree.js";

export function createOpponentPlanner({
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
}) {
  function handoverState(fen, ply, sidelinesTaken, prevPhase, quietStreak, lastOwnCp, prevOwnCp) {
    if (!hasBoardSemantics) return { factor: 1, phase: "opening", resolved: false };
    const info = chess.inspectPosition(fen, repertoireColor);
    if (openingScope && info.phase !== "opening" && prevPhase !== "opening" && quietStreak >= 2 && !info.inCheck)
      return { factor: 0.05, phase: info.phase, resolved: true };
    if (lastOwnCp != null && !info.inCheck && quietStreak >= 1) {
      if (lastOwnCp <= -320) return { factor: 0.05, phase: info.phase, resolved: true };
      const punished =
        sidelinesTaken > 0 &&
        (lastOwnCp >= 105 || (prevOwnCp != null && lastOwnCp - prevOwnCp >= 48 && lastOwnCp >= 65));
      if ((sidelinesTaken === 0 && lastOwnCp >= 250) || punished)
        return { factor: 0.16, phase: info.phase, resolved: true };
    }
    if (openingScope && ply >= 10 && info.maturity >= 0.99 && quietStreak >= 2 && !info.inCheck)
      return { factor: 0.28, phase: info.phase, resolved: true };
    return { factor: 1, phase: info.phase, resolved: false };
  }

  async function expandOpponent(state) {
    const {
      node,
      ply,
      trueReach,
      spineReach,
      isCoTrunk,
      commitPrio,
      commitStepsLeft,
      sidelinesTaken,
      tier,
      prevPhase,
      quietStreak,
      lastOwnCp,
      prevOwnCp,
      sfOppHint,
    } = state;
    checkAbort();
    if (work.remaining === 0 || ply + 2 > maxPlies || isNodeTerminal(node)) return;
    if (hasBoardSemantics && tier === 0) {
      const k = scopedKey(node, new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci)));
      if (expandedOppKeys.has(k)) {
        enqueue(1, trueReach * plyDiscount ** ply * 0.02, () =>
          expandOpponent({
            ...state,
            spineReach: spineReach * 0.02,
            isCoTrunk: false,
            commitPrio: 0,
            commitStepsLeft: 0,
            tier: 1,
          }),
        );
        return;
      }
      expandedOppKeys.add(k);
    }

    emit({ type: "expanded", relativePly: ply });
    let { best, bestCp, useDual, userProbs, theoryProbs, disabled } = await searchOpponent(
      node,
      ply,
      sidelinesTaken,
      sfOppHint,
    );
    const savedReplies = new Map(node.children.filter((c) => c.enabled).map((c) => [c.moveUci, c])),
      moves = new Set([...userProbs.keys(), ...theoryProbs.keys(), ...savedReplies.keys()]);
    if (best) moves.add(best.moveUci);
    if (!moves.size) return;

    const buildPrior = (bUci, bCp) => {
      const wMap = new Map(),
        mult = 1 + 0.25 * oppViability(bCp);
      let baseTot = 0,
        tot = 0;
      for (const u of moves) {
        const pu = userProbs.get(u) ?? 0,
          pt = theoryProbs.get(u) ?? pu;
        let w = useDual ? 0.62 * pu + 0.38 * pt : pu;
        if (useDual && pt < 0.015 && pu > 3 * pt && u !== bUci) w *= 0.74;
        baseTot += w;
        if (u === bUci && w > 0) w *= mult;
        wMap.set(u, w);
        tot += w;
      }
      const capTot = Math.min(1, baseTot);
      if (tot > 0) for (const [u, w] of wMap) wMap.set(u, w * (capTot / tot));
      return { wMap, capTot };
    };

    let { wMap: pTilde, capTot } = buildPrior(best?.moveUci, bestCp),
      aCrit = 0;
    const aMax = 0.23 * oppViability(bestCp);
    if (
      best &&
      bestCp != null &&
      bestCp < 9000 &&
      tier === 0 &&
      sidelinesTaken <= 1 &&
      trueReach >= 0.06 &&
      userProbs.size > 0 &&
      aMax > 0.01 &&
      (pTilde.get(best.moveUci) ?? 0) < aMax * capTot
    ) {
      const c2 = await queryNodeSf(node, 2, disabled);
      if (c2.length) {
        best = c2[0];
        bestCp = moverCp(best.evaluation, node.sideToMove);
        moves.add(best.moveUci);
        ({ wMap: pTilde, capTot } = buildPrior(best.moveUci, bestCp));
        aCrit = oppAlphaCrit(bestCp, c2.length >= 2 ? moverCp(c2[1].evaluation, node.sideToMove) : null);
      }
    }
    const rows = [];
    let entropy = 0;
    for (const uci of moves) {
      const saved = savedReplies.get(uci),
        isBest = uci === best?.moveUci,
        isMate = isBest && bestCp >= 9000,
        rawUserProb = userProbs.has(uci) ? userProbs.get(uci) : null,
        pu = rawUserProb ?? 0;
      if (PROTECTED_SOURCES.has(saved?.source) && rawUserProb != null && saved.maiaProbability == null) {
        upsertChild(node, uci, saved.source, null, rawUserProb);
      }
      let pb = pTilde.get(uci) ?? 0;
      if (isMate) pb = Math.max(pb, 0.55);
      else if (isBest && aCrit > 0) pb = Math.max(pb, capTot > 0 ? aCrit * capTot : aCrit);
      if (saved && (PROTECTED_SOURCES.has(saved.source) || saved.isMainline))
        pb = Math.max(pb, saved.isMainline ? 0.35 : 0.12);
      else if (pb <= 0 && isBest) pb = 1e-3;
      if (!saved && pb <= 0) continue;
      if (pb > 1e-6) entropy -= pb * Math.log(pb);
      rows.push({ uci, saved, isBest, isMate, rawUserProb, pu, pb });
    }
    rows.sort(
      (a, b) => Number(b.isMate) - Number(a.isMate) || b.pb - a.pb || (a.uci < b.uci ? -1 : a.uci > b.uci ? 1 : 0),
    );
    if (!rows.length) return;

    const isDiffuse = Math.exp(entropy) >= 4.1,
      p1 = Math.max(rows[0].pb, 1e-6),
      disc = plyDiscount ** ply;
    const {
      factor: hFactor,
      phase: curPhase,
      resolved,
    } = handoverState(node.fen, ply, sidelinesTaken, prevPhase, quietStreak, lastOwnCp, prevOwnCp);
    let cum = 0;
    for (let rankIdx = 0; rankIdx < rows.length; rankIdx++) {
      const { uci, saved, isBest, isMate, rawUserProb, pu, pb } = rows[rankIdx];
      const maxP = Math.max(pb, pu);
      const moveTier =
        !saved && rankIdx >= 1 && (maxP < 0.018 || (rankIdx >= 2 && cum >= 0.91 && maxP < 0.052))
          ? Math.max(tier, 1)
          : tier;
      cum += pb;

      const appliedHint = hasBoardSemantics ? chess.applyUci(node.fen, uci) : null;
      const isForcing = !!appliedHint?.isForcing,
        isPawnBreak = !!appliedHint?.isPawnBreak;
      const fMult = isForcing ? 1.15 : isPawnBreak ? 1.04 : 1,
        childTrueReach = trueReach * pb;
      let rawPrio,
        nextSpine = childTrueReach,
        nextCoTrunk = isCoTrunk,
        nextCommit = 0,
        nextCommitSteps = 0,
        nextSidelines = sidelinesTaken;

      if (rankIdx === 0) {
        if (sidelinesTaken === 0) {
          nextSpine = ply <= 1 ? childTrueReach : spineReach * pb ** 0.45;
          rawPrio = Math.max(childTrueReach, nextSpine) * disc * hFactor * fMult;
        } else {
          if (isCoTrunk) nextSpine = spineReach * pb ** 0.56;
          const base = isCoTrunk
            ? Math.max(childTrueReach, nextSpine)
            : childTrueReach * compoundDecay ** Math.max(0, sidelinesTaken - 1);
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
          const effParent =
            (sidelinesTaken === 0 || isCoTrunk
              ? trueReach ** 0.56 * spineReach ** 0.44
              : trueReach * compoundDecay ** sidelinesTaken) * (isCoTrunk ? compoundDecay : 1);
          rawPrio =
            (0.78 * effParent * pb * (pb / p1) ** 0.4 * diffuseFac + 0.22 * trueReach * (0.75 * pu + 0.25 * pb)) *
            breadthFac *
            disc *
            hFactor *
            fMult;
        }
        nextCoTrunk = ply <= 1 && rankIdx === 1 && pb >= 0.24;
        if (!resolved && moveTier === 0 && nextSidelines <= 2) {
          nextCommit = rawPrio * (ply === 0 ? 0.8 : 1);
          nextCommitSteps = pb >= 0.18 && sidelinesTaken === 0 && ply >= 1 ? 2 : 1;
        }
      }

      const qAfterOpp = appliedHint?.isQuiet !== false ? quietStreak + 1 : 0;
      enqueue(moveTier, (isMate ? 1e9 : rawPrio) * (moveTier >= 1 ? 0.02 : 1), async () => {
        checkAbort();
        const before = summary.addedCount;
        const source = isBest ? SOURCE.GENERATED_STOCKFISH : (saved?.source ?? SOURCE.GENERATED_MAIA3);
        const child = PROTECTED_SOURCES.has(saved?.source)
          ? saved
          : upsertChild(node, uci, source, isBest ? best.evaluation : null, rawUserProb, appliedHint);
        const { answers, voiSig, ownCp, oppHint } = await prepareAnswer(
          child,
          ply + 1,
          nextSidelines,
          appliedHint?.capturedSquare ?? null,
          nextCoTrunk && ply <= 1,
        );
        if (summary.addedCount > before) work.remaining--;
        for (const answer of answers) {
          const ansCp = answers.length > 1 ? moverCp(answer.engineEvaluation, child.sideToMove) : ownCp;
          scheduleOpponent({
            node: answer,
            ply: ply + 2,
            trueReach: childTrueReach,
            spineReach: nextSpine,
            isCoTrunk: nextCoTrunk,
            commitPrio: nextCommit,
            commitStepsLeft: nextCommitSteps,
            sidelinesTaken: nextSidelines,
            tier: moveTier,
            prevPhase: curPhase,
            quietStreak: answer.isQuiet !== false ? qAfterOpp + 1 : 0,
            lastOwnCp: ansCp,
            prevOwnCp: lastOwnCp,
            voiSig,
            sfOppHint: oppHint,
          });
        }
      });
    }
  }

  function scheduleOpponent(s) {
    if (work.remaining === 0 || s.ply + 2 > maxPlies || isNodeTerminal(s.node)) return;
    if (
      hasBoardSemantics &&
      s.tier === 0 &&
      expandedOppKeys.has(
        scopedKey(s.node, new Set(s.node.children.filter((c) => !c.enabled).map((c) => c.moveUci))),
      )
    ) {
      enqueue(1, s.trueReach * plyDiscount ** s.ply * 0.02, () =>
        expandOpponent({
          ...s,
          spineReach: s.spineReach * 0.02,
          isCoTrunk: false,
          commitPrio: 0,
          commitStepsLeft: 0,
          tier: 1,
        }),
      );
      return;
    }
    const boost = 1 + 0.48 * Math.min(0.35, s.voiSig || 0);
    const trAdj = s.trueReach * boost,
      spAdj = s.spineReach * boost,
      cmAdj = (s.commitPrio || 0) * boost;
    const { factor: hFactor, resolved } = handoverState(
      s.node.fen,
      s.ply,
      s.sidelinesTaken,
      s.prevPhase,
      s.quietStreak,
      s.lastOwnCp,
      s.prevOwnCp,
    );
    const disc = plyDiscount ** s.ply,
      effStepsLeft = resolved ? 0 : s.commitStepsLeft || 0,
      effCoTrunk = s.isCoTrunk && !resolved;
    let ubPrio =
      s.ply <= 1
        ? 1
        : s.sidelinesTaken === 0
          ? Math.max(trAdj, spAdj * 0.68) * disc * hFactor
          : effCoTrunk
            ? Math.max(
                Math.max(trAdj, spAdj * 0.6) * disc * hFactor,
                effStepsLeft > 0 ? cmAdj * stepKeep(effStepsLeft) : 0,
              )
            : effStepsLeft > 0
              ? cmAdj * stepKeep(effStepsLeft)
              : trAdj * compoundDecay ** Math.max(0, s.sidelinesTaken - 1) * disc * hFactor * 0.4;
    if (s.tier >= 1) ubPrio *= 0.02;
    enqueue(s.tier, ubPrio, () =>
      expandOpponent({
        ...s,
        isCoTrunk: effCoTrunk,
        trueReach: trAdj,
        spineReach: spAdj,
        commitPrio: cmAdj,
        commitStepsLeft: effStepsLeft,
      }),
    );
  }

  return { expandOpponent, scheduleOpponent };
}
