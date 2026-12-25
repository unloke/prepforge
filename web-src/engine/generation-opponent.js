import { SOURCE, PROTECTED_SOURCES, moverCp, oppViability, oppAlphaCrit } from "./generation-tree.js";
import { branchMoves } from "./build-generate-settings.js";

const RARE_REPLY = 0.02; // below this, a reply is prepared only when it is the engine's critical one

// The opponent's side of the plan. The trunk follows their most played reply for
// `left` more moves; every other reply is a branch, shorter the less it is played.
// At zero coverage there is only the trunk.
export function createOpponentPlanner({
  hasBoardSemantics,
  chess,
  repertoireColor,
  openingScope,
  coverage,
  checkAbort,
  isNodeTerminal,
  scopedKey,
  enqueue,
  emit,
  searchOpponent,
  queryNodeSf,
  upsertChild,
  prepareAnswer,
}) {
  const expandedLeft = new Map(); // position -> moves already prepared below it

  // A branch ends early once the opening is over, or the game is won or lost.
  function settled(info, { sidelines, prevPhase, quietStreak, lastOwnCp, prevOwnCp }) {
    if (!info || info.inCheck) return false;
    if (openingScope && info.phase !== "opening" && prevPhase !== "opening" && quietStreak >= 2) return true;
    if (lastOwnCp == null || quietStreak < 1) return false;
    const punished =
      sidelines > 0 && (lastOwnCp >= 105 || (prevOwnCp != null && lastOwnCp - prevOwnCp >= 48 && lastOwnCp >= 65));
    return punished || Math.abs(lastOwnCp) >= 300;
  }

  async function expandOpponent(state) {
    const { node, ply, left, trunk, reach, sidelines, quietStreak, lastOwnCp, sfOppHint } = state;
    checkAbort();
    if (left <= 0 || isNodeTerminal(node)) return;
    const info = hasBoardSemantics ? chess.inspectPosition(node.fen, repertoireColor) : null;
    if (!trunk && settled(info, state)) return;
    if (hasBoardSemantics) {
      const key = scopedKey(node, new Set(node.children.filter((c) => !c.enabled).map((c) => c.moveUci)));
      if (expandedLeft.get(key) >= left) return; // the same position is prepared by another move order
      expandedLeft.set(key, left);
    }

    emit({ type: "expanded", relativePly: ply });
    let { best, bestCp, useDual, userProbs, theoryProbs, disabled } = await searchOpponent(
      node,
      ply,
      sidelines,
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

    let { wMap: prior, capTot } = buildPrior(best?.moveUci, bestCp),
      critical = 0;
    const maxCritical = 0.23 * oppViability(bestCp);
    if (
      best &&
      bestCp != null &&
      bestCp < 9000 &&
      (trunk || (sidelines <= 1 && reach >= 0.06)) &&
      userProbs.size > 0 &&
      maxCritical > 0.01 &&
      (prior.get(best.moveUci) ?? 0) < maxCritical * capTot
    ) {
      const c2 = await queryNodeSf(node, 2, disabled);
      if (c2.length) {
        best = c2[0];
        bestCp = moverCp(best.evaluation, node.sideToMove);
        moves.add(best.moveUci);
        ({ wMap: prior, capTot } = buildPrior(best.moveUci, bestCp));
        critical = oppAlphaCrit(bestCp, c2.length >= 2 ? moverCp(c2[1].evaluation, node.sideToMove) : null);
      }
    }

    const rows = [];
    for (const uci of moves) {
      const saved = savedReplies.get(uci),
        isBest = uci === best?.moveUci,
        isMate = isBest && bestCp >= 9000,
        userProb = userProbs.has(uci) ? userProbs.get(uci) : null;
      if (PROTECTED_SOURCES.has(saved?.source) && userProb != null && saved.maiaProbability == null) {
        upsertChild(node, uci, saved.source, null, userProb);
      }
      let share = prior.get(uci) ?? 0;
      if (isMate) share = Math.max(share, 0.55);
      else if (isBest && critical > 0) share = Math.max(share, capTot > 0 ? critical * capTot : critical);
      if (!saved && !isBest && share <= 0) continue;
      rows.push({ uci, saved, isBest, isMate, userProb, share });
    }
    if (!rows.length) return;
    const played = (row) => prior.get(row.uci) ?? 0;
    const by = (weight) => (a, b) => weight(b) - weight(a) || (a.uci < b.uci ? -1 : 1);
    rows.sort(by((row) => row.share));
    // The line goes on through the saved main move, else through what opponents play most:
    // a mate they rarely find is answered, but never ends the trunk.
    const main = rows.find((row) => row.saved?.isMainline) ?? [...rows].sort(by(played))[0];
    rows.splice(rows.indexOf(main), 1);
    rows.unshift(main);

    const total = rows.reduce((sum, row) => sum + row.share, 0),
      top = Math.max(...rows.map((row) => row.share), 1e-6);
    let answered = 0;
    for (const [rank, row] of rows.entries()) {
      const { uci, saved, isBest, isMate, userProb, share } = row;
      const wanted = share >= RARE_REPLY * capTot && answered < coverage * total - 1e-9;
      if (rank > 0 && (!coverage || (!saved && !isMate && !wanted))) continue;
      answered += share;
      const applied = hasBoardSemantics ? chess.applyUci(node.fen, uci) : null;
      const childTrunk = trunk && rank === 0,
        childLeft = rank === 0 ? left - 1 : branchMoves(left, share / top),
        childReach = reach * share,
        childSidelines = sidelines + Number(rank > 0);
      enqueue(childTrunk ? Infinity : childReach, childLeft, async () => {
        checkAbort();
        const source = isBest ? SOURCE.GENERATED_STOCKFISH : (saved?.source ?? SOURCE.GENERATED_MAIA3);
        const child = PROTECTED_SOURCES.has(saved?.source)
          ? saved
          : upsertChild(node, uci, source, isBest ? best.evaluation : null, userProb, applied);
        const { answers, ownCp, oppHint } = await prepareAnswer(
          child,
          ply + 1,
          childSidelines,
          applied?.capturedSquare ?? null,
          childTrunk || (ply <= 1 && rank === 1 && share >= 0.24),
        );
        continueFrom(answers, {
          ply: ply + 2,
          left: childLeft,
          trunk: childTrunk,
          reach: childReach,
          sidelines: childSidelines,
          prevPhase: info?.phase ?? "opening",
          quietStreak: applied?.isQuiet !== false ? quietStreak + 1 : 0,
          prevOwnCp: lastOwnCp,
          ownCp,
          sfOppHint: oppHint,
        });
      });
    }
  }

  // Our main answer carries the line on; another prepared answer is a branch of it.
  function continueFrom(answers, { ownCp, ...state }) {
    const main = answers.find((answer) => answer.isMainline) ?? answers[0];
    for (const answer of coverage ? answers : [main]) {
      if (!answer) break;
      const isMain = answer === main;
      const next = {
        ...state,
        node: answer,
        left: isMain ? state.left : branchMoves(state.left + 1, 0.5),
        trunk: state.trunk && isMain,
        reach: isMain ? state.reach : state.reach / 2,
        quietStreak: answer.isQuiet !== false ? state.quietStreak + 1 : 0,
        lastOwnCp: isMain ? ownCp : moverCp(answer.engineEvaluation, repertoireColor),
      };
      if (next.left > 0) enqueue(next.trunk ? Infinity : next.reach, next.left, () => expandOpponent(next));
    }
  }

  return { expandOpponent, continueFrom };
}
