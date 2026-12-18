// Scout-ML v4 (v11) Personalization Pipeline for PrepForge Scout: HPOS_HYB (their opening
// statistics over the Maia3 base) + B4 Discounted Expectimax Prep Tree + B2 Passive Excess.
// The WebGPU Track B twin (TB_M2_FINAL) trains only for Practice, when it is asked for: on
// the plan's path it cost minutes on a few hundred games for the same rows.

import { Chess } from "chess.js";
import { createEngineProvider } from "./engine/stockfish-provider.js";
import { waitForEngineSearch } from "./engine/engine-search-wait.js";
import { usableEngineProfile } from "./engine/engine-profile.js";
import { SCOUT_ENGINE_DEPTH } from "./scout-engine.js";
import {
  PREP_REPLY_CAP,
  PREP_REPLY_MASS,
  buildScoutPrepTree,
  keptReplyIndices,
  normalizedSubsetProbs,
  sfEvalToStmWinProb,
  terminalStmWinProb,
} from "./scout-prep-tree.js";
import {
  encodeBoardInt8,
  packHistory8,
  posKey,
  pawnFileKey,
  legalColsAndUcis,
  applyUciMove,
} from "./engine/opponent-model-encoding.js";
import { getOpponentModelProvider } from "./engine/opponent-model-provider.js";
import { PLAN_ROWS } from "./scout.js";

const SF_TREE_DEPTH = 10;
const SF_TREE_NODES = 40000;
const SF_READ_TIMEOUT_MS = 20000;

function isBlackToMove(fen) {
  return String(fen || "").split(" ")[1] === "b";
}

/** Convert White-POV Stockfish PV entry to side-to-move POV { uci, cp, mate }. */
function whitePvToStm(pv, blackToMove) {
  if (!pv) return null;
  const sign = blackToMove ? -1 : 1;
  return { uci: pv.pv_uci?.[0] || null, cp: pv.score_cp != null ? pv.score_cp * sign : null, mate: pv.mate_in != null ? pv.mate_in * sign : null };
}

/**
 * Reusable browser Stockfish WASM worker pool for B4 Prep Tree & B2 Excess scoring.
 * Memoizes single & MultiPV evaluations by FEN across Stage 1 (HPOS) and Stage 2 (Track B),
 * deduplicates in-flight searches, and reuses deeper Deep Scan cache hits when available.
 */
export function createPrepTreeSfClient({
  createProvider = createEngineProvider,
  maxDepth = SF_TREE_DEPTH,
  maxNodes = SF_TREE_NODES,
  concurrency = null,
  shouldCancel = () => false,
  singleCache = new Map(),
  mpvCache = new Map(),
  sharedEvalCache = null,
} = {}) {
  const defaultWorkers = createProvider === createEngineProvider
    ? Math.max(1, Math.min(3, usableEngineProfile().workers || 1))
    : 1;
  const maxWorkers = Number.isFinite(concurrency) && concurrency >= 1
    ? Math.min(3, Math.floor(concurrency))
    : defaultWorkers;
  const allSlots = [];
  const idleSlots = [];
  const waiters = [];
  const inFlightSingle = new Map();
  const inFlightMpv = new Map();
  let closed = false;

  async function acquireSlot() {
    if (idleSlots.length) return idleSlots.pop();
    if (allSlots.length < maxWorkers) {
      const slot = { provider: null, opened: false };
      allSlots.push(slot);
      return slot;
    }
    return new Promise((resolve) => waiters.push(resolve));
  }

  function releaseSlot(slot) {
    if (closed) return;
    const next = waiters.shift();
    if (next) next(slot);
    else idleSlots.push(slot);
  }

  async function query(fen, multipv) {
    if (shouldCancel() || closed) throw new Error("cancelled");
    const slot = await acquireSlot();
    try {
      if (shouldCancel() || closed) throw new Error("cancelled");
      slot.provider ??= createProvider({ maxDepth, maxNodes, maxMultipv: 5, priority: "background" });
      const req = { fen, multipv, depth: maxDepth, newGame: false };
      if (slot.opened) await slot.provider.update(req);
      else {
        await slot.provider.open(req);
        slot.opened = true;
      }
      return await waitForEngineSearch(slot.provider, {
        targetDepth: maxDepth,
        cancelled: () => closed || shouldCancel(),
        timeoutMs: SF_READ_TIMEOUT_MS,
        acceptShallowOnTimeout: true,
        fen,
      });
    } finally {
      releaseSlot(slot);
    }
  }

  const posKey4 = (fen) => {
    const p = String(fen || "").trim().split(/\s+/);
    return p.length >= 4 ? p.slice(0, 4).join(" ") : String(fen || "");
  };

  function readSharedEval(fen) {
    if (!sharedEvalCache?.get) return null;
    const deep = sharedEvalCache.get(SCOUT_ENGINE_DEPTH, fen);
    if (!deep || (deep.score_cp == null && deep.mate_in == null)) return null;
    const sign = isBlackToMove(fen) ? -1 : 1;
    return {
      uci: deep.best_move_uci || deep.pv?.[0] || null,
      cp: deep.score_cp != null ? deep.score_cp * sign : null,
      mate: deep.mate_in != null ? deep.mate_in * sign : null,
    };
  }

  return {
    concurrency: maxWorkers,
    singleCache,
    mpvCache,
    async evalSingle(fen) {
      const fk = posKey4(fen);
      if (singleCache.has(fk)) return singleCache.get(fk);
      const shared = readSharedEval(fen);
      if (shared) {
        singleCache.set(fk, shared);
        return shared;
      }
      if (inFlightSingle.has(fk)) return inFlightSingle.get(fk);
      const p = (async () => {
        const chess = new Chess(fen);
        const term = terminalStmWinProb(chess);
        if (term !== null) {
          const res = { wp: term };
          singleCache.set(fk, res);
          return res;
        }
        const snap = await query(fen, 1);
        const stm = whitePvToStm(snap?.pvs?.[0], isBlackToMove(fen)) || { cp: 0 };
        singleCache.set(fk, stm);
        return stm;
      })().finally(() => inFlightSingle.delete(fk));
      inFlightSingle.set(fk, p);
      return p;
    },
    async evalMultiPv(fen, multipv = 5) {
      const fk = posKey4(fen);
      const k = `${multipv}|${fk}`;
      if (mpvCache.has(k)) return mpvCache.get(k);
      if (inFlightMpv.has(k)) return inFlightMpv.get(k);
      const p = (async () => {
        const chess = new Chess(fen);
        const legalCount = chess.moves().length;
        if (!legalCount) {
          mpvCache.set(k, []);
          return [];
        }
        const nPv = Math.min(multipv, legalCount);
        const snap = await query(fen, nPv);
        const black = isBlackToMove(fen);
        const out = (snap?.pvs || [])
          .map((pv) => whitePvToStm(pv, black))
          .filter((pv) => pv && pv.uci && (pv.cp != null || pv.mate != null));
        mpvCache.set(k, out);
        if (out.length && !singleCache.has(fk)) singleCache.set(fk, out[0]);
        return out;
      })().finally(() => inFlightMpv.delete(k));
      inFlightMpv.set(k, p);
      return p;
    },
    async close() {
      closed = true;
      while (waiters.length) waiters.shift()(null);
      await Promise.all(
        allSlots.map((slot) => (slot.provider ? Promise.resolve(slot.provider.close()).catch(() => {}) : null)),
      );
      allSlots.length = 0;
      idleSlots.length = 0;
    },
  };
}

/** Collect top frequent opponent-turn positions from observed opening lines for B2 Excess. */
function collectObservedPassiveCandidates(observedLines, oppColor, limit = 16) {
  const out = [];
  const seen = new Set();
  const oppTurn = oppColor === "white" ? "w" : "b";
  for (const line of observedLines || []) {
    if (out.length >= limit) break;
    const ucis = line.ucis || [];
    if (!ucis.length) continue;
    const chess = new Chess();
    const frames = [encodeBoardInt8(chess)];
    let lastOppPos = null;
    for (let ply = 0; ply < Math.min(ucis.length, 10); ply++) {
      if (chess.turn() === oppTurn && ply >= 1) {
        const key = posKey(chess);
        lastOppPos = {
          ucis: ucis.slice(0, ply),
          fen: chess.fen(),
          key,
          boards: packHistory8(frames),
          kpf: pawnFileKey(chess),
          reach: line.conditionalReach ?? line.routeReach ?? (line.share || 0.1),
          games: line.routeSupportGames ?? line.games ?? 1,
          line,
        };
      }
      if (!applyUciMove(chess, ucis[ply])) break;
      frames.push(encodeBoardInt8(chess));
    }
    if (lastOppPos && !seen.has(lastOppPos.key)) {
      seen.add(lastOppPos.key);
      out.push(lastOppPos);
    }
  }
  return out;
}

function buildRepertoireMoveLookup(lookups, oppColor) {
  const myColor = oppColor === "white" ? "black" : "white";
  const entries = lookups?.[myColor];
  if (!entries?.length) return null;
  return (pathUcis) => {
    const out = new Set();
    for (const { lookup } of entries) {
      if (!lookup?.rootId) continue;
      let nodeId = lookup.rootId;
      let ok = true;
      for (const u of pathUcis || []) {
        const next = lookup.childUci?.get(nodeId)?.get(u);
        if (!next) { ok = false; break; }
        nodeId = next.id;
      }
      if (!ok) continue;
      const children = lookup.childUci?.get(nodeId);
      if (!children) continue;
      for (const uci of children.keys()) out.add(uci);
    }
    return out;
  };
}

/**
 * Run B4 Discounted Expectimax Prep Tree + B2 Passive Excess for one opponent colour.
 */
export async function buildPersonalizedPlanForColor({
  oppColor,
  provider,
  hposModel,
  medianElo = 1500,
  observedLines = [],
  sfClient,
  maxPly = 10,
  maxYouNodes = 18,
  budget = 10,
  repertoireMovesForPath = null,
  shouldCancel = () => false,
  onProgress = null,
}) {
  const policyBatchFn = (items) => provider.predictHPos(hposModel, items, { oppoElo: medianElo });

  const tree = await buildScoutPrepTree({
    oppColor,
    policyBatchFn,
    sfMultiPvFn: (fen, mpv) => sfClient.evalMultiPv(fen, mpv),
    sfSingleFn: (fen) => sfClient.evalSingle(fen),
    maxPly,
    maxYouNodes,
    gamma: 0.5,
    soundness: "sound",
    budget,
    sfConcurrency: sfClient.concurrency || 1,
    repertoireMovesForPath,
    shouldCancel,
    onProgress,
  });
  if (!tree || shouldCancel()) return null;

  // B2 Passive Excess on opponent's most frequently reached positions
  const passiveCandidates = collectObservedPassiveCandidates(observedLines, oppColor, 12);
  const passiveScored = passiveCandidates.length
    ? await scorePassiveExcess({
        candidates: passiveCandidates,
        policyBatchFn,
        sfSingleFn: (fen) => sfClient.evalSingle(fen),
        shouldCancel,
      })
    : [];
  if (shouldCancel()) return null;

  // A prefix of a line they have actually played is not unseen, whatever the model's counts say.
  const playedPrefixes = new Set();
  for (const obs of observedLines || []) {
    const u = obs.ucis || [];
    for (let k = 1; k <= u.length; k++) playedPrefixes.add(u.slice(0, k).join(">"));
  }

  // Their own lines: the reply they would give at a position they reach often. A reply
  // that suits you is a habit; the rest fill the plan as their main lines.
  const observedRow = (p) => planRow({
    ucis: [...p.ucis, p.topReplyUci], oppColor, category: p.excessWp >= HABIT_EXCESS ? "habit" : "main",
    reach: null, replyProb: p.topReplyProb, played: true, reachUcis: p.ucis,
  });
  const observed = passiveScored.filter((p) => p.topReplyUci);
  const treeRows = tree.allLines.map((line) => {
    const played = playedPrefixes.has(line.ucis.join(">"));
    const gain = Math.max(line.gainVsSfWp, line.excessWp);
    const category = line.isNovelty && !played ? "novelty" : gain >= 0.01 ? "habit" : "main";
    return planRow({ ucis: line.ucis, oppColor, category, reach: line.reach, replyProb: line.lastReplyProb, played });
  });

  // Their habits carry most of a plan's value, so they go first; every candidate must
  // survive the user-move check, and the plan stops once it has enough that do.
  const habits = observed.filter((p) => p.excessWp >= HABIT_EXCESS).map(observedRow);
  const fills = observed.filter((p) => p.excessWp < HABIT_EXCESS).map(observedRow);
  const lines = [];
  const seen = new Set();
  let habitRows = 0;
  for (const row of [...habits, ...treeRows, ...fills]) {
    if (lines.length >= PLAN_ROWS || shouldCancel()) break;
    const key = row.ucis.join(">");
    if (seen.has(key)) continue;
    seen.add(key);
    const isHabit = habits.includes(row);
    if (isHabit && habitRows >= PLAN_HABIT_ROWS) continue;
    const checked = await verifyPlanRow(row, { oppColor, sfClient });
    if (!checked) continue;
    if (isHabit) habitRows++;
    lines.push(checked);
  }
  if (shouldCancel()) return null;
  return { oppColor, nNodes: tree.nNodes, lines };
}

const PLAN_HABIT_ROWS = 3;
const HABIT_EXCESS = 0.015;
// A row is dropped once any of your moves leaves you below this (your view). The browser's
// lite Stockfish reads about 15 cp worse for you than full Stockfish 19 does, whose −75 cp
// marks a bad opening position; −90 here lands on that line.
export const PLAN_USER_FLOOR_CP = -90;
const MATE_CP = 10000;

/** Your score in centipawns after your move, from a side-to-move read of the opponent. */
async function yourCpAfterYourMove(sfClient, chess) {
  const read = await sfClient.evalSingle(chess.fen());
  if (read?.wp != null) return read.wp === 0 ? MATE_CP : read.wp === 1 ? -MATE_CP : 0;
  if (read?.mate != null && read.mate !== 0) return read.mate > 0 ? -MATE_CP : MATE_CP;
  return -(read?.cp ?? 0);
}

/**
 * Check every one of your moves on a plan row and add your engine answer when the row
 * ends on their move. Returns null when a move of yours leaves you below the floor, so a
 * row copied from someone else's game can't walk you into a bad position. The row's
 * score is the position it ends in, never an average over other branches.
 */
export async function verifyPlanRow(row, { oppColor, sfClient }) {
  const yourTurn = oppColor === "white" ? "b" : "w";
  const chess = new Chess();
  let endCp = null;
  for (const uci of row.ucis) {
    const mine = chess.turn() === yourTurn;
    if (!applyUciMove(chess, uci)) return null;
    if (!mine) continue;
    endCp = await yourCpAfterYourMove(sfClient, chess);
    if (endCp < PLAN_USER_FLOOR_CP) return null;
  }
  let engineAnswer = null;
  if (chess.turn() === yourTurn) {
    if (chess.isGameOver()) return null;
    const uci = (await sfClient.evalSingle(chess.fen()))?.uci;
    const mv = uci && applyUciMove(chess, uci);
    if (!mv) return null;
    endCp = await yourCpAfterYourMove(sfClient, chess);
    if (endCp < PLAN_USER_FLOOR_CP) return null;
    engineAnswer = { uci, san: mv.san };
  }
  return { ...row, engineAnswer, personalModel: { ...row.personalModel, endCp } };
}
// Below a few hundred of their moves a twin learns no style and predicts worse than the
// base model (maia4all E30: the cold-start knee is 200-400 moves); HPOS_HYB serves them.
export const TWIN_MIN_MOVES = 400;

function planRow({ ucis, oppColor, category, reach, replyProb, played, reachUcis = null }) {
  return {
    ucis,
    sans: sansForUcis(ucis),
    oppColor,
    prepCategory: category,
    isNovelty: category === "novelty",
    personalModel: {
      // Positions from their games take their real share of games in the report (reach null):
      // how often they reach `reachUcis`, the position before the reply.
      reachPct: reach == null ? null : Math.round(reach * 100),
      reachUcis,
      replyProb: replyProb == null ? null : Math.round(replyProb * 100),
      replyUci: ucis.at(-1),
      played,
    },
  };
}

function sansForUcis(ucis) {
  const chess = new Chess();
  const sans = [];
  for (const u of ucis) {
    const mv = applyUciMove(chess, u);
    if (!mv) break;
    sans.push(mv.san);
  }
  return sans;
}

/** B2 Passive Personal Excess: reach * (E_TB[V_SF(yourPov)] - E_BASE[V_SF(yourPov)]). */
export async function scorePassiveExcess({ candidates, policyBatchFn, sfSingleFn, shouldCancel = () => false }) {
  if (!candidates?.length) return [];
  const items = [];
  for (const c of candidates) {
    const chess = new Chess(c.fen);
    if (chess.isGameOver()) continue;
    const { cols, ucis } = legalColsAndUcis(chess);
    if (cols.length) items.push({ ...c, cols, legalUcis: ucis });
  }
  if (!items.length) return [];
  const preds = await policyBatchFn(items);
  if (shouldCancel()) return [];
  const sfCache = new Map();
  async function evalChildYourPov(parentFen, moveUci) {
    const ch = new Chess(parentFen);
    if (!applyUciMove(ch, moveUci)) return 0.5;
    const cfen = ch.fen();
    if (sfCache.has(cfen)) return sfCache.get(cfen);
    const term = terminalStmWinProb(ch);
    const stmWp = term !== null ? term : sfEvalToStmWinProb(await sfSingleFn(cfen));
    sfCache.set(cfen, stmWp);
    return stmWp;
  }
  const scored = [];
  for (let i = 0; i < items.length; i++) {
    if (shouldCancel()) return [];
    const it = items[i], pred = preds[i];
    if (!pred?.lpFinal) continue;
    const lpPers = pred.lpFinal, lpBase = pred.lpBase || lpPers;
    const kept = [...new Set([
      ...keptReplyIndices(lpPers, { mass: PREP_REPLY_MASS, cap: PREP_REPLY_CAP }),
      ...keptReplyIndices(lpBase, { mass: PREP_REPLY_MASS, cap: PREP_REPLY_CAP }),
    ])];
    const pPers = normalizedSubsetProbs(lpPers, kept);
    const pBase = normalizedSubsetProbs(lpBase, kept);
    let topReplyUci = it.legalUcis[kept[0]], topReplyProb = -1, l1 = 0;
    for (let j = 0; j < kept.length; j++) {
      l1 += Math.abs(pPers[j] - pBase[j]);
      if (pPers[j] > topReplyProb) { topReplyProb = pPers[j]; topReplyUci = it.legalUcis[kept[j]]; }
    }
    let ePers = 0, eBase = 0;
    // Since wpYou ∈ [0, 1], |E_pers[wp] - E_base[wp]| <= 0.5 * L1(pPers, pBase): skip SF when too small to be a habit.
    if (0.5 * l1 >= HABIT_EXCESS) {
      const wps = await Promise.all(
        kept.map((idx) => evalChildYourPov(it.fen, it.legalUcis[idx])),
      );
      if (shouldCancel()) return [];
      for (let j = 0; j < kept.length; j++) {
        ePers += pPers[j] * wps[j];
        eBase += pBase[j] * wps[j];
      }
    }
    const excessWp = ePers - eBase;
    scored.push({
      ...it, excessWp, passiveScore: (Number(it.reach) || 0) * excessWp,
      topReplyUci, topReplyProb, nPos: pred.nPos || 0,
    });
  }
  return scored.sort((a, b) => b.passiveScore - a.passiveScore || b.excessWp - a.excessWp);
}

// The habit model of the last plan run, so Practice trains its twin on the same read.
let lastBuilt = null;

/**
 * Scout plan runner called by views/scout.js: HPOS_HYB on the base model. Throws
 * OPPONENT_MODEL_UNAVAILABLE when the device cannot run it, so Scout shows a blocking
 * state instead of a guessed plan. `twinAvailable` says whether Practice can train a twin.
 */
export async function runScoutPersonalization({
  scoutState,
  scopeKey,
  isCurrent,
  setEngineProgress,
  preferredColor = null,
  onColorReady = null,
}) {
  scoutState.twinState = "loading";
  scoutState.sfTreeCaches ||= { single: new Map(), mpv: new Map() };
  const plans = { white: null, black: null };
  let sfClient = null;
  try {
    const provider = getOpponentModelProvider();
    setEngineProgress({ phase: "model", done: 0, total: 0 });
    const built = await provider.buildHPos(scoutState.games, { speedFilter: scoutState.activeSpeed });
    if (!isCurrent()) return;
    lastBuilt = { scopeKey, built };
    sfClient = createPrepTreeSfClient({
      shouldCancel: () => !isCurrent(),
      singleCache: scoutState.sfTreeCaches.single,
      mpvCache: scoutState.sfTreeCaches.mpv,
      sharedEvalCache: scoutState.scanEvalCache || null,
    });
    const activeColors = ["white", "black"].filter((c) => (scoutState.sections?.[c]?.gameCount || 0) > 0);
    if (preferredColor && activeColors.includes(preferredColor)) {
      activeColors.sort((a, b) => (a === preferredColor ? -1 : b === preferredColor ? 1 : 0));
    }
    for (const [ci, oppColor] of activeColors.entries()) {
      const plan = await buildPersonalizedPlanForColor({
        oppColor, provider,
        hposModel: oppColor === "white" ? built.hposWhite : built.hposBlack,
        medianElo: built.medianElo,
        observedLines: scoutState.sections?.[oppColor]?.openingLines || [],
        repertoireMovesForPath: buildRepertoireMoveLookup(scoutState.lookups, oppColor),
        sfClient, shouldCancel: () => !isCurrent(),
        onProgress: (p) => {
          if (isCurrent()) setEngineProgress({ ...p, done: ci * p.total + p.done, total: p.total * activeColors.length });
        },
      });
      if (!isCurrent()) return;
      plans[oppColor] = plan;
      scoutState.personalizedPlan = { ...plans };
      onColorReady?.(oppColor);
    }
    scoutState.personalizedPlan = plans;
    scoutState.twinAvailable = provider.canTrainTwin && built.dataset.n >= TWIN_MIN_MOVES;
    scoutState.personalizeScopeKey = scopeKey;
    scoutState.twinState = "ready";
  } catch (err) {
    if (!isCurrent()) return;
    console.warn("[scout-personalize]", err?.message || err);
    // Settle this scope so renders don't reschedule the same run forever.
    scoutState.personalizeScopeKey = scopeKey;
    scoutState.twinState = "unavailable";
  } finally {
    await sfClient?.close();
  }
}

/** Practice's twin for the plan's scope: from memory or IndexedDB when it exists, else trained now. */
export async function prepareScoutTwin({ scoutState, scopeKey, onProgress }) {
  const provider = getOpponentModelProvider();
  return provider.prepareTwin({
    username: scoutState.username, speed: scoutState.activeSpeed,
    games: scoutState.games, tier: "TB_M2_FINAL",
    preExtracted: lastBuilt?.scopeKey === scopeKey ? lastBuilt.built : null,
    onProgress: (ev) => { if (ev.stage === "train" && ev.total > 0) onProgress(ev.done, ev.total); },
  });
}
