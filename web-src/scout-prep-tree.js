// Scout-ML v4 Prep Engine:
//   - B4 Bottom-Up Discounted Expectimax Opening Prep Tree (gamma=0.50, cap=4, mass=0.90)
//   - B2 Passive Personal Excess scorer (E_TB[V_SF] - E_BASE[V_SF])
//
// Pure JS (only chess.js + opponent-model-encoding.js). Works identically with either
// the instant HPOS_HYB policy or the WebGPU Track B TB_M2_FINAL / TB_M1_FINAL policy.

import { Chess } from "chess.js";
import { mirrorMove } from "./engine/maia3-tokenizer.js";
import {
  encodeBoardInt8,
  packHistory8,
  pushBoardHistory8,
  posKey,
  pawnFileKey,
  legalColsAndUcis,
  applyUciMove,
} from "./engine/opponent-model-encoding.js";

export const PREP_TREE_GAMMA = 0.5;
export const PREP_REPLY_CAP = 4;
export const PREP_REPLY_MASS = 0.9;
export const SOUND_WP_LOSS = 0.045; // ~45 cp
export const SHARP_WP_LOSS = 0.075; // ~75 cp
const EXPANSION_DEPTH_DISCOUNT = 0.75;
const REPERTOIRE_TIE_BONUS_WP = 0.008;

/** Lichess win-probability curve: centipawns (side-to-move) -> [0, 1]. */
export function cpToWinProb(cp) {
  if (!Number.isFinite(cp)) return 0.5;
  const x = Math.max(-4000, Math.min(4000, cp));
  return 1 / (1 + Math.exp(-0.00368208 * x));
}

/** Convert Stockfish { cp, mate } (side-to-move POV) to side-to-move win probability [0, 1]. */
export function sfEvalToStmWinProb(ev) {
  if (!ev) return 0.5;
  if (Number.isFinite(ev.wp)) return Math.max(0, Math.min(1, ev.wp));
  if (Number.isFinite(ev.mate) && ev.mate !== 0) return ev.mate > 0 ? 1 : 0;
  if (Number.isFinite(ev.cp)) return cpToWinProb(ev.cp);
  return 0.5;
}

/** Terminal game win probability from side-to-move POV, or null if non-terminal. */
export function terminalStmWinProb(chess) {
  if (chess.isCheckmate()) return 0;
  if (chess.isStalemate() || chess.isInsufficientMaterial() || chess.isDraw()) return 0.5;
  return null;
}

/** Return top indices of `logProbs` up to `cap` covering cumulative probability >= `mass`. */
export function keptReplyIndices(logProbs, { mass = PREP_REPLY_MASS, cap = PREP_REPLY_CAP } = {}) {
  const n = logProbs?.length || 0;
  if (!n) return [];
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => logProbs[b] - logProbs[a]);
  const kept = [];
  let acc = 0;
  for (let k = 0; k < order.length && kept.length < cap; k++) {
    const idx = order[k];
    kept.push(idx);
    acc += Math.exp(logProbs[idx]);
    if (acc >= mass) break;
  }
  return kept;
}

export function normalizedSubsetProbs(logProbs, indices) {
  const p = new Float64Array(indices.length);
  let sum = 0;
  for (let i = 0; i < indices.length; i++) {
    const v = Math.exp(logProbs[indices[i]]);
    p[i] = v;
    sum += v;
  }
  if (sum > 0) {
    for (let i = 0; i < p.length; i++) p[i] /= sum;
  } else if (p.length > 0) {
    p.fill(1 / p.length);
  }
  return p;
}

function ucisToSans(ucis) {
  const chess = new Chess();
  const sans = [];
  for (const uci of ucis || []) {
    const mv = applyUciMove(chess, uci);
    if (!mv) break;
    sans.push(mv.san);
  }
  return sans;
}

function childState(parentNode, uci) {
  const chess = new Chess(parentNode.fen);
  const mv = applyUciMove(chess, uci);
  if (!mv) return null;
  const nextBoard = encodeBoardInt8(chess);
  return {
    chess,
    fen: chess.fen(),
    key: posKey(chess),
    boards: pushBoardHistory8(parentNode.boards, nextBoard),
    kpf: pawnFileKey(chess),
    san: mv.san,
  };
}

/**
 * Build and solve the B4 Discounted Expectimax Opening Prep Tree (Move 1 -> maxPly).
 *
 * @param {object} opts
 * @param {"white"|"black"} opts.oppColor - colour the scouted opponent plays
 * @param {Function} opts.policyBatchFn - async (items) => [{ lpBase, lpFinal, nPos }]
 * @param {Function} opts.sfMultiPvFn - async (fen, multipv) => [{ uci, cp?, mate?, wp? }] (sorted best-first, STM POV)
 * @param {Function} opts.sfSingleFn - async (fen) => { cp?, mate?, wp? } (STM POV)
 * @param {number} [opts.maxPly=6]
 * @param {number} [opts.maxYouNodes=20]
 * @param {number} [opts.gamma=0.5]
 * @param {"sound"|"sharp"} [opts.soundness="sound"]
 * @param {number} [opts.budget=8]
 * @param {Function} [opts.shouldCancel]
 * @param {Function} [opts.onProgress]
 */
export async function buildScoutPrepTree({
  oppColor,
  policyBatchFn,
  sfMultiPvFn,
  sfSingleFn,
  maxPly = 6,
  maxYouNodes = 20,
  gamma = PREP_TREE_GAMMA,
  soundness = "sound",
  budget = 8,
  sfConcurrency = 1,
  repertoireMovesForPath = null,
  shouldCancel = () => false,
  onProgress = null,
}) {
  const oppIsWhite = oppColor === "white";
  const wpTol = soundness === "sharp" ? SHARP_WP_LOSS : SOUND_WP_LOSS;
  const batchLimit = Math.max(1, Math.min(4, Math.floor(Number(sfConcurrency) || 1)));

  const rootChess = new Chess();
  const rootBoards = packHistory8([encodeBoardInt8(rootChess)]);
  const rootId = `${posKey(rootChess)}|0`;

  const nodes = new Map();
  const rootNodeInit = {
    id: rootId, fen: rootChess.fen(), key: posKey(rootChess), ply: 0, ucis: [], boards: rootBoards,
    isOpp: oppIsWhite, own: null, opp: null, kpf: pawnFileKey(rootChess), children: new Map(),
    reachEst: 1.0, bestPathReach: 1.0, nPos: 0, expanded: false,
  };
  nodes.set(rootId, rootNodeInit);

  const upsertChild = (nd, uci, ch, { isOpp, own, opp, reach, combine, frontier }) => {
    const cid = `${ch.key}|${nd.ply + 1}`;
    nd.children.set(uci, cid);
    const existing = nodes.get(cid);
    if (!existing) {
      const child = {
        id: cid, fen: ch.fen, key: ch.key, ply: nd.ply + 1, ucis: [...nd.ucis, uci], boards: ch.boards,
        isOpp, own, opp, kpf: ch.kpf, children: new Map(), reachEst: reach, bestPathReach: reach, nPos: 0, expanded: false,
      };
      nodes.set(cid, child);
      if (child.ply < maxPly) frontier.add(child);
    } else {
      existing.reachEst = combine === "sum" ? existing.reachEst + reach : Math.max(existing.reachEst, reach);
      if (reach > (existing.bestPathReach ?? 0)) { existing.bestPathReach = reach; existing.ucis = [...nd.ucis, uci]; }
      if (!existing.expanded && existing.ply < maxPly) frontier.add(existing);
    }
  };

  // Memoize Stockfish evaluations by FEN within this tree build (with in-flight dedupe).
  const sfSingleCache = new Map();
  const sfMpvCache = new Map();
  const sfSingleInFlight = new Map();
  const sfMpvInFlight = new Map();

  async function evalSingle(fen) {
    if (sfSingleCache.has(fen)) return sfSingleCache.get(fen);
    if (sfSingleInFlight.has(fen)) return sfSingleInFlight.get(fen);
    const p = (async () => {
      const chess = new Chess(fen);
      const term = terminalStmWinProb(chess);
      if (term !== null) {
        sfSingleCache.set(fen, term);
        return term;
      }
      const ev = await sfSingleFn(fen);
      const wp = sfEvalToStmWinProb(ev);
      sfSingleCache.set(fen, wp);
      return wp;
    })().finally(() => sfSingleInFlight.delete(fen));
    sfSingleInFlight.set(fen, p);
    return p;
  }

  async function evalMultiPv(fen, multipv = 5) {
    if (sfMpvCache.has(fen)) return sfMpvCache.get(fen);
    if (sfMpvInFlight.has(fen)) return sfMpvInFlight.get(fen);
    const p = (async () => {
      const lines = (await sfMultiPvFn(fen, multipv)) || [];
      const norm = lines
        .filter((l) => l?.uci)
        .map((l) => ({ uci: l.uci, cp: l.cp ?? null, mate: l.mate ?? null, wp: sfEvalToStmWinProb(l) }))
        .sort((a, b) => b.wp - a.wp);
      sfMpvCache.set(fen, norm);
      if (norm.length && !sfSingleCache.has(fen)) sfSingleCache.set(fen, norm[0].wp);
      return norm;
    })().finally(() => sfMpvInFlight.delete(fen));
    sfMpvInFlight.set(fen, p);
    return p;
  }

  const nodePriority = (nd) => nd.reachEst * Math.pow(EXPANSION_DEPTH_DISCOUNT, Math.floor(nd.ply / 2));
  const oppFrontier = new Set();
  const youFrontier = new Set();
  if (rootNodeInit.ply < maxPly) {
    (rootNodeInit.isOpp ? oppFrontier : youFrontier).add(rootNodeInit);
  }

  let youExpanded = 0;

  while ((oppFrontier.size > 0 || (youFrontier.size > 0 && youExpanded < maxYouNodes))) {
    if (shouldCancel()) return null;

    if (oppFrontier.size > 0) {
      const oppBatch = [...oppFrontier]
        .filter((nd) => !nd.expanded && nd.ply < maxPly)
        .sort((a, b) => nodePriority(b) - nodePriority(a) || a.ply - b.ply || a.id.localeCompare(b.id));
      oppFrontier.clear();
      const items = [];
      for (const nd of oppBatch) {
        nd.expanded = true;
        const chess = new Chess(nd.fen);
        if (chess.isGameOver()) continue;
        const { cols, ucis } = legalColsAndUcis(chess);
        if (!cols.length) continue;
        nd.cols = cols;
        nd.legalUcis = ucis;
        items.push(nd);
      }
      if (items.length) {
        const preds = await policyBatchFn(items);
        if (shouldCancel()) return null;
        for (let i = 0; i < items.length; i++) {
          const nd = items[i];
          const pred = preds[i];
          if (!pred?.lpFinal) continue;
          nd.lpFinal = pred.lpFinal;
          nd.lpBase = pred.lpBase || pred.lpFinal;
          nd.nPos = pred.nPos || 0;
          const kept = keptReplyIndices(pred.lpFinal, { mass: PREP_REPLY_MASS, cap: PREP_REPLY_CAP });
          nd.keptOpp = kept;
          const probs = normalizedSubsetProbs(pred.lpFinal, kept);
          nd.keptProbs = probs;

          for (let j = 0; j < kept.length; j++) {
            const u = nd.legalUcis[kept[j]];
            const ch = childState(nd, u);
            if (!ch) continue;
            upsertChild(nd, u, ch, {
              isOpp: false, own: oppIsWhite ? u : mirrorMove(u), opp: nd.opp,
              reach: nd.reachEst * probs[j], combine: "sum", frontier: youFrontier,
            });
          }
        }
      }
      continue;
    }

    if (youFrontier.size === 0 || youExpanded >= maxYouNodes) break;
    const rankedYou = [...youFrontier]
      .filter((nd) => !nd.expanded && nd.ply < maxPly)
      .sort((a, b) => nodePriority(b) - nodePriority(a) || a.ply - b.ply || a.id.localeCompare(b.id));
    if (!rankedYou.length) {
      youFrontier.clear();
      break;
    }
    const remainingBudget = maxYouNodes - youExpanded;
    const take = Math.min(batchLimit, remainingBudget, rankedYou.length);
    const batch = [];
    for (const nd of rankedYou) {
      if (batch.length >= take) break;
      youFrontier.delete(nd);
      nd.expanded = true;
      const chess = new Chess(nd.fen);
      if (chess.isGameOver()) continue;
      batch.push(nd);
    }
    if (!batch.length) continue;

    const mpvs = await Promise.all(
      batch.map(async (nd) => {
        if (shouldCancel()) return null;
        const mpv = await evalMultiPv(nd.fen, 5);
        youExpanded += 1;
        onProgress?.({ phase: "prep-tree", done: youExpanded, total: maxYouNodes });
        return mpv;
      }),
    );
    if (shouldCancel()) return null;

    for (let bi = 0; bi < batch.length; bi++) {
      const nd = batch[bi];
      const mpv = mpvs[bi];
      if (!mpv?.length) continue;
      const bestWp = mpv[0].wp;
      const soundCands = mpv.filter((m) => m.wp >= bestWp - wpTol);
      const repMoves = repertoireMovesForPath ? repertoireMovesForPath(nd.ucis) : null;
      const picked = soundCands.slice(0, 3);
      if (repMoves?.size) {
        nd.repMoves = repMoves;
        for (const m of soundCands.slice(3)) {
          if (repMoves.has(m.uci) && !picked.some((p) => p.uci === m.uci)) picked.push(m);
        }
      }
      const chosenCands = picked.length ? picked : [mpv[0]];
      nd.youCands = chosenCands;

      for (const cand of chosenCands) {
        const ch = childState(nd, cand.uci);
        if (!ch) continue;
        upsertChild(nd, cand.uci, ch, {
          isOpp: true, own: nd.own, opp: !oppIsWhite ? cand.uci : mirrorMove(cand.uci),
          reach: nd.reachEst, combine: "max", frontier: oppFrontier,
        });
      }
    }
  }

  // Evaluate all leaf nodes and all your-turn nodes (used as immediate value vi in discounted DP)
  const evalTargets = [...new Set(
    [...nodes.values()].filter((nd) => nd.children.size === 0 || !nd.isOpp).map((nd) => nd.fen),
  )];
  if (evalTargets.length) {
    if (batchLimit > 1) {
      await Promise.all(evalTargets.map((fen) => (shouldCancel() ? null : evalSingle(fen))));
    } else {
      for (let i = 0; i < evalTargets.length; i++) {
        if (shouldCancel()) return null;
        await evalSingle(evalTargets[i]);
      }
    }
  }
  if (shouldCancel()) return null;

  function sfYouAt(nd) {
    const stmWp = sfSingleCache.get(nd.fen) ?? 0.5;
    return nd.isOpp ? 1 - stmWp : stmWp;
  }

  // Bottom-Up Discounted Expectimax DP (gamma = 0.50) for personalized policy AND baseline SF_BEST
  const V = new Map();      // nodeId -> DP value under personalized policy
  const Vbase = new Map();  // nodeId -> DP value under unpersonalized BASE policy (for excess)
  const Vsf = new Map();    // nodeId -> value if user always plays SF_BEST
  const bestMove = new Map(); // your nodeId -> chosen uci
  const sfBestMove = new Map(); // your nodeId -> SF_BEST uci
  const moveValues = new Map(); // your nodeId -> Map<uci, { v, vBase, sfCp }>

  const setLeaf = (id, v) => { V.set(id, v); Vbase.set(id, v); Vsf.set(id, v); };
  for (let ply = maxPly; ply >= 0; ply--) {
    for (const nd of nodes.values()) {
      if (nd.ply !== ply) continue;
      if (nd.children.size === 0) { setLeaf(nd.id, sfYouAt(nd)); continue; }
      if (nd.isOpp) {
        if (!nd.keptOpp?.length || !nd.lpFinal) { setLeaf(nd.id, sfYouAt(nd)); continue; }
        const pPers = nd.keptProbs;
        const pBase = normalizedSubsetProbs(nd.lpBase || nd.lpFinal, nd.keptOpp);
        let val = 0, valBase = 0, valSf = 0;
        for (let j = 0; j < nd.keptOpp.length; j++) {
          const cnd = nodes.get(nd.children.get(nd.legalUcis[nd.keptOpp[j]]));
          if (!cnd) continue;
          const vi = sfYouAt(cnd);
          val += pPers[j] * ((1 - gamma) * vi + gamma * (V.get(cnd.id) ?? vi));
          valBase += pBase[j] * ((1 - gamma) * vi + gamma * (Vbase.get(cnd.id) ?? vi));
          valSf += pPers[j] * ((1 - gamma) * vi + gamma * (Vsf.get(cnd.id) ?? vi));
        }
        V.set(nd.id, val); Vbase.set(nd.id, valBase); Vsf.set(nd.id, valSf);
      } else {
        const cands = nd.youCands || [];
        if (!cands.length) { setLeaf(nd.id, sfYouAt(nd)); continue; }
        const sfUci = cands[0].uci;
        sfBestMove.set(nd.id, sfUci);
        const sfCnd = nodes.get(nd.children.get(sfUci));
        Vsf.set(nd.id, sfCnd ? (Vsf.get(sfCnd.id) ?? sfYouAt(sfCnd)) : sfYouAt(nd));

        let pickUci = sfUci, pickVal = -Infinity, pickScore = -Infinity, pickBase = 0.5;
        const mvMap = new Map(), repMoves = nd.repMoves;
        for (const cand of cands) {
          const cid = nd.children.get(cand.uci), cnd = nodes.get(cid);
          if (!cnd) continue;
          const vc = V.get(cnd.id) ?? sfYouAt(cnd), vb = Vbase.get(cnd.id) ?? sfYouAt(cnd);
          mvMap.set(cand.uci, { v: vc, vBase: vb, cp: cand.cp, mate: cand.mate, wp: cand.wp, childId: cid });
          const score = vc + (repMoves?.has(cand.uci) ? REPERTOIRE_TIE_BONUS_WP : 0);
          if (score > pickScore) { pickScore = score; pickVal = vc; pickBase = vb; pickUci = cand.uci; }
        }
        moveValues.set(nd.id, mvMap); bestMove.set(nd.id, pickUci); V.set(nd.id, pickVal); Vbase.set(nd.id, pickBase);
      }
    }
  }

  // Forward reach propagation under the chosen optimal policy
  const reachMap = new Map([[rootId, 1.0]]);
  for (let ply = 0; ply < maxPly; ply++) {
    for (const nd of nodes.values()) {
      if (nd.ply !== ply) continue;
      const r = reachMap.get(nd.id) || 0;
      if (r <= 0 || nd.children.size === 0) continue;
      if (nd.isOpp) {
        if (!nd.keptOpp?.length) continue;
        for (let j = 0; j < nd.keptOpp.length; j++) {
          const u = nd.legalUcis[nd.keptOpp[j]];
          const cid = nd.children.get(u);
          if (cid) reachMap.set(cid, (reachMap.get(cid) || 0) + r * nd.keptProbs[j]);
        }
      } else {
        const u = bestMove.get(nd.id);
        const cid = u ? nd.children.get(u) : null;
        if (cid) reachMap.set(cid, (reachMap.get(cid) || 0) + r);
      }
    }
  }

  // Extract concrete opening prep lines following optimal choices at your turns and main replies at opponent turns
  const rawLines = [];
  function walkLine(nd, pathUcis, reach, lastReplyProb = null) {
    if (nd.children.size === 0 || nd.ply >= maxPly) {
      if (!pathUcis.length) return;
      const endWp = V.get(nd.id) ?? sfYouAt(nd);
      const baseWp = Vbase.get(nd.id) ?? endWp;
      const sfWp = Vsf.get(nd.id) ?? endWp;
      rawLines.push({
        ucis: pathUcis, terminalFen: nd.fen, terminalKey: nd.key, reach, lastReplyProb,
        expectedWp: endWp, baseWp, sfWp, excessWp: endWp - baseWp, gainVsSfWp: endWp - sfWp,
      });
      return;
    }
    if (nd.isOpp) {
      if (!nd.keptOpp?.length) {
        walkLine({ ...nd, children: new Map() }, pathUcis, reach, lastReplyProb);
        return;
      }
      for (let j = 0; j < nd.keptOpp.length; j++) {
        const u = nd.legalUcis[nd.keptOpp[j]];
        const cid = nd.children.get(u);
        const cnd = cid ? nodes.get(cid) : null;
        if (!cnd) continue;
        const p = nd.keptProbs[j];
        if (reach * p < 0.015 && j > 0) continue;
        walkLine(cnd, [...pathUcis, u], reach * p, p);
      }
    } else {
      const u = bestMove.get(nd.id);
      const cid = u ? nd.children.get(u) : null;
      const cnd = cid ? nodes.get(cid) : null;
      if (!cnd) {
        walkLine({ ...nd, children: new Map() }, pathUcis, reach, lastReplyProb);
        return;
      }
      walkLine(cnd, [...pathUcis, u], reach, lastReplyProb);
    }
  }

  const rootNode = nodes.get(rootId);
  walkLine(rootNode, [], 1.0);

  // Enrich each extracted line with novelty flag (nPos === 0 at any chosen opponent response node),
  // expected opponent replies, and prep utility = reach * (max(0, gainVsSf) + max(0, excess) + 0.05)
  const byTerm = new Map();
  for (const line of rawLines) {
    const prev = byTerm.get(line.terminalKey);
    if (!prev) byTerm.set(line.terminalKey, { ...line, bestPathReach: line.reach });
    else {
      prev.reach += line.reach;
      if (line.reach > prev.bestPathReach) { prev.bestPathReach = line.reach; prev.ucis = line.ucis; prev.lastReplyProb = line.lastReplyProb; }
    }
  }
  const lines = [];
  for (const line of byTerm.values()) {

    // Inspect decision nodes along this line to find sharpest personal gain & novelty tag
    let cur = rootNode;
    let isNovelty = false;
    let maxDecisionGain = 0;
    let bestDecisionCp = null;
    let minOppPosVisits = Infinity;
    let chosenDeviationUci = null;
    for (let i = 0; i < line.ucis.length; i++) {
      const u = line.ucis[i];
      if (!cur.isOpp) {
        const mvMap = moveValues.get(cur.id);
        const sfU = sfBestMove.get(cur.id);
        const chosenInfo = mvMap?.get(u);
        const sfInfo = sfU ? mvMap?.get(sfU) : null;
        if (chosenInfo && sfInfo) {
          const g = chosenInfo.v - sfInfo.v;
          if (g > maxDecisionGain) {
            maxDecisionGain = g;
            chosenDeviationUci = u;
          }
          if (chosenInfo.cp != null) bestDecisionCp = chosenInfo.cp;
        }
      } else {
        minOppPosVisits = Math.min(minOppPosVisits, cur.nPos || 0);
        if ((cur.nPos || 0) === 0 && i > 0) isNovelty = true;
      }
      const nextId = cur.children.get(u);
      if (!nextId || !nodes.has(nextId)) break;
      cur = nodes.get(nextId);
    }
    if (cur?.isOpp && (cur.nPos || 0) === 0) isNovelty = true;

    const gain = Math.max(line.gainVsSfWp, maxDecisionGain);
    const excess = line.excessWp;
    // Utility mirrors B4 budgeted prep ranking: high reach * (personal gain vs SF + passive excess)
    const utility = line.reach * (Math.max(0, gain) + 0.5 * Math.max(0, excess) + 0.015);
    const sans = ucisToSans(line.ucis);
    const oppScorePct = Math.round((1 - line.expectedWp) * 100);
    const userScorePct = Math.round(line.expectedWp * 100);

    lines.push({
      ucis: line.ucis, sans, terminalFen: line.terminalFen, terminalKey: line.terminalKey,
      reach: line.reach, lastReplyProb: line.lastReplyProb, expectedWp: line.expectedWp,
      baseWp: line.baseWp, sfWp: line.sfWp, gainVsSfWp: gain, excessWp: excess,
      userScorePct, oppScorePct, prefilterScore: bestDecisionCp, isNovelty,
      minOppPosVisits: Number.isFinite(minOppPosVisits) ? minOppPosVisits : 0,
      chosenDeviationUci, utility, source: "prep-tree",
    });
  }

  lines.sort((a, b) => b.utility - a.utility || b.reach - a.reach || a.ucis.join(">").localeCompare(b.ucis.join(">")));

  return {
    oppColor, rootExpectedWp: V.get(rootId) ?? 0.5, rootSfWp: Vsf.get(rootId) ?? 0.5,
    rootBaseWp: Vbase.get(rootId) ?? 0.5, treeGainVsSfWp: (V.get(rootId) ?? 0.5) - (Vsf.get(rootId) ?? 0.5),
    nNodes: nodes.size, nYouExpanded: youExpanded, lines: lines.slice(0, budget), allLines: lines,
  };
}
