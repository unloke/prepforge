// Scout-ML v4 (v12) Personalization Pipeline for PrepForge Scout: HPOS_HYB (their opening
// statistics over the Maia3 base) + B4 Discounted Expectimax Prep Tree + their habits.
// The WebGPU Track B twin (TB_M2_FINAL) trains only for Practice, when it is asked for: on
// the plan's path it cost minutes on a few hundred games for the same rows.

import { Chess } from "chess.js";
import { createEngineProvider } from "./engine/stockfish-provider.js";
import { waitForEngineSearch } from "./engine/engine-search-wait.js";
import { usableEngineProfile } from "./engine/engine-profile.js";
import { isHandheld } from "./engine/engine-ladder.js";
import { SCOUT_ENGINE_DEPTH } from "./scout-engine.js";
import { buildScoutPrepTree, terminalStmWinProb } from "./scout-prep-tree.js";
import { findHabits, observedChance, observedPositions } from "./scout-habits.js";
import { fitsPreparation, preparedMoves } from "./prep-answers.js";
import { applyUciMove } from "./engine/opponent-model-encoding.js";
import { getOpponentModelProvider } from "./engine/opponent-model-provider.js";
import { GAME_PLAN_MIN_GAMES, PLAN_ROWS } from "./scout.js";

const SF_TREE_DEPTH = 10;
const SF_TREE_NODES = 40000;
const SF_READ_TIMEOUT_MS = 20000;

function isBlackToMove(fen) {
  return String(fen || "").split(" ")[1] === "b";
}

/** Convert White-POV Stockfish PV entry to side-to-move POV { uci, cp, mate }. */
function whitePvToStm(pv, blackToMove) {
  const cp = pv?.score_cp, mate = pv?.mate_in;
  const hasMate = Number.isFinite(mate) && mate !== 0;
  if (!Number.isFinite(cp) && !hasMate) return null;
  const sign = blackToMove ? -1 : 1;
  return { uci: pv.pv_uci?.[0] || null, cp: Number.isFinite(cp) ? cp * sign : null, mate: hasMate ? mate * sign : null };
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
  // A phone keeps one Stockfish worker here, like the deep scan: Scout holds the
  // opponent model in memory at the same time. Computers use the engine profile.
  const defaultWorkers = createProvider === createEngineProvider && !isHandheld(globalThis.navigator ?? {})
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
    return whitePvToStm(deep && { ...deep, pv_uci: [deep.best_move_uci || deep.pv?.[0]] }, isBlackToMove(fen));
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
        const stm = whitePvToStm(snap?.pvs?.[0], isBlackToMove(fen));
        if (stm) singleCache.set(fk, stm);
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
        if (out.length) mpvCache.set(k, out);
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

/**
 * Run B4 Discounted Expectimax Prep Tree + their habits for one opponent colour.
 * `observedRows` are the opponent model's opening rows for that colour; `lookups` your
 * repertoires for the other one. At your turns the plan keeps to them while the move is
 * sound, and asks the engine only where they have none.
 */
export async function buildPersonalizedPlanForColor({
  oppColor,
  provider,
  hposModel,
  medianElo = 1500,
  observedRows = [],
  lookups = [],
  sfClient,
  maxPly = 10,
  maxYouNodes = 18,
  shouldCancel = () => false,
  onProgress = null,
}) {
  const myColor = oppColor === "white" ? "black" : "white";
  const policyBatchFn = (items) => provider.predictHPos(hposModel, items, { oppoElo: medianElo });
  const sfSingleFn = (fen) => sfClient.evalSingle(fen);
  const ownMovesFn = (fen) => soundPreparedMoves(lookups, fen, sfClient);
  const positions = observedPositions(observedRows, { maxPly });
  const supported = [...positions.values()].filter((at) => at.games >= GAME_PLAN_MIN_GAMES && fitsPreparation(lookups, at.ucis, myColor))
    .sort((a, b) => b.games - a.games || a.ply - b.ply);

  const tree = await buildScoutPrepTree({
    oppColor,
    policyBatchFn,
    sfMultiPvFn: (fen, mpv) => sfClient.evalMultiPv(fen, mpv),
    sfSingleFn,
    ownMovesFn,
    metFn: (key) => (positions.get(key)?.games || 0) >= GAME_PLAN_MIN_GAMES,
    maxPly,
    maxYouNodes,
    gamma: 0.5,
    soundness: "sound",
    sfConcurrency: sfClient.concurrency || 1,
    shouldCancel,
    onProgress,
  });
  if (!tree || shouldCancel()) return null;

  const habits = await findHabits({ positions: supported.slice(0, HABIT_POSITIONS), policyBatchFn, sfSingleFn, shouldCancel });
  if (shouldCancel()) return null;

  const played = new Set();
  for (const { line } of observedRows) for (let k = 1; k <= Math.min(line.length, maxPly); k++) played.add(line.slice(0, k).join(">"));
  const chanceOf = (ucis) => observedChance(positions, ucis, oppColor);
  // Where the tree runs short: what they have played most, at the ends of the lines they repeat.
  const mostPlayed = supported
    .map((at) => ({ ...at, reply: [...at.moves].sort((a, b) => b[1] - a[1])[0] }))
    .filter((at) => at.reply[1] >= GAME_PLAN_MIN_GAMES && !supported.some((other) => startsWith(other.ucis, [...at.ucis, at.reply[0]])));

  const candidates = [
    ...habits.slice(0, PLAN_HABIT_ROWS).map(({ ucis, prob }) => planRow({ ucis, category: "habit", chance: chanceOf(ucis.slice(0, -1)) * prob, replyProb: prob, played: true })),
    ...tree.allLines.map((line) => {
      const seen = played.has(line.ucis.join(">"));
      return planRow({ ucis: line.ucis, category: line.isNovelty && !seen ? "novelty" : "main", chance: line.reach, replyProb: line.lastReplyProb, played: seen });
    }),
    ...mostPlayed.map(({ ucis, reply: [uci, n], games }) => planRow({ ucis: [...ucis, uci], category: "main", chance: chanceOf([...ucis, uci]), replyProb: n / games, played: true })),
  ];

  // Every row must survive the check of your moves, and the plan stops once it has enough
  // to prepare; rows your repertoire already answers only fill what is left.
  const lines = [], prepared = [], seen = new Set();
  for (const row of candidates) {
    if (lines.length >= PLAN_ROWS || shouldCancel()) break;
    const key = row.ucis.join(">");
    if (seen.has(key)) continue;
    seen.add(key);
    const checked = await verifyPlanRow(row, { oppColor, sfClient, ownMovesFn });
    if (checked) (isPrepared(lookups, checked, myColor) ? prepared : lines).push(checked);
  }
  if (shouldCancel()) return null;
  return { oppColor, nNodes: tree.nNodes, lines: [...lines, ...prepared].slice(0, PLAN_ROWS) };
}

const startsWith = (ucis, prefix) => prefix.every((uci, i) => ucis[i] === uci);

/** Whether your repertoires hold every move of yours in the row and an answer at its end. */
function isPrepared(lookups, row, myColor) {
  const line = row.engineAnswer ? [...row.ucis, row.engineAnswer.uci] : row.ucis;
  const chess = new Chess();
  for (const uci of line) {
    const mine = (chess.turn() === "w" ? "white" : "black") === myColor;
    if (mine && !preparedMoves(lookups, chess.fen())?.includes(uci)) return false;
    applyUciMove(chess, uci);
  }
  return true;
}

/** Your repertoires' moves in a position that hold the plan's floor, for the prep tree. */
async function soundPreparedMoves(lookups, fen, sfClient) {
  const moves = [];
  for (const uci of preparedMoves(lookups, fen) || []) {
    const chess = new Chess(fen);
    const cp = applyUciMove(chess, uci) ? await yourCpAfterYourMove(sfClient, chess) : null;
    if (cp != null && cp >= PLAN_USER_FLOOR_CP) moves.push({ uci, cp });
  }
  return moves;
}

const PLAN_HABIT_ROWS = 3;
// Their most reached positions, read for habits: one model batch.
const HABIT_POSITIONS = 24;
// A row is dropped once any of your moves leaves you below this (your view). The browser's
// lite Stockfish reads about 15 cp worse for you than full Stockfish 19 does, whose −75 cp
// marks a bad opening position; −90 here lands on that line.
export const PLAN_USER_FLOOR_CP = -90;
const MATE_CP = 10000;

/** Your score in centipawns after your move, from a side-to-move read of the opponent. */
async function yourCpAfterYourMove(sfClient, chess) {
  const read = await sfClient.evalSingle(chess.fen());
  if (read?.wp != null) return read.wp === 0 ? MATE_CP : read.wp === 1 ? -MATE_CP : read.wp === 0.5 ? 0 : null;
  if (Number.isFinite(read?.mate) && read.mate !== 0) return read.mate > 0 ? -MATE_CP : MATE_CP;
  return Number.isFinite(read?.cp) ? -read.cp : null;
}

/**
 * Check every one of your moves on a plan row and add your answer when the row ends on
 * their move: your repertoire's when it is sound, else the engine's. Returns null when a move of yours leaves you below the floor, so a
 * row copied from someone else's game can't walk you into a bad position. The row's
 * score is the position it ends in, never an average over other branches.
 */
export async function verifyPlanRow(row, { oppColor, sfClient, ownMovesFn = async () => [] }) {
  const yourTurn = oppColor === "white" ? "b" : "w";
  const chess = new Chess();
  let endCp = null;
  for (const uci of row.ucis) {
    const mine = chess.turn() === yourTurn;
    if (!applyUciMove(chess, uci)) return null;
    if (!mine) continue;
    endCp = await yourCpAfterYourMove(sfClient, chess);
    if (endCp == null || endCp < PLAN_USER_FLOOR_CP) return null;
  }
  let engineAnswer = null;
  if (chess.turn() === yourTurn) {
    if (chess.isGameOver()) return null;
    const own = (await ownMovesFn(chess.fen())).sort((a, b) => b.cp - a.cp)[0];
    const uci = own?.uci || (await sfClient.evalSingle(chess.fen()))?.uci;
    const mv = uci && applyUciMove(chess, uci);
    if (!mv) return null;
    endCp = await yourCpAfterYourMove(sfClient, chess);
    if (endCp == null || endCp < PLAN_USER_FLOOR_CP) return null;
    engineAnswer = { uci, san: mv.san };
  }
  return { ...row, engineAnswer, personalModel: { ...row.personalModel, endCp } };
}
// Below a few hundred of their moves a twin learns no style and predicts worse than the
// base model (maia4all E30: the cold-start knee is 200-400 moves); HPOS_HYB serves them.
export const TWIN_MIN_MOVES = 400;

function planRow({ ucis, category, chance, replyProb, played }) {
  return {
    ucis,
    sans: sansForUcis(ucis),
    prepCategory: category,
    personalModel: {
      // How likely they are to play this line when you play your moves in it.
      reachPct: chance * 100,
      replyProb: replyProb == null ? null : replyProb * 100,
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

// The habit model of the last plan run, so Practice trains its twin on the same read.
let lastBuilt = null;

/**
 * Scout plan runner called by views/scout.js: HPOS_HYB on the base model. twinState ends
 * "ready", "unavailable" (this browser has no WebGPU or WebGL) or "failed" (a load or an
 * engine broke; a retry can work): never a guessed plan. `twinAvailable` says whether Practice can train a twin.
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
        observedRows: built.dataset.openingRows[oppColor],
        lookups: scoutState.lookups?.[oppColor === "white" ? "black" : "white"] || [],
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
    scoutState.twinState = /WebGPU nor WebGL/.test(err?.message) ? "unavailable" : "failed";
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
