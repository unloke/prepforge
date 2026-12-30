import { Chess } from "../chess.js";
import { pvSan } from "../chess-local.js";
import { ANALYSIS_MAX_NODES, createEngineProvider } from "./stockfish-provider.js";
import { isEngineSearchComplete, waitForEngineSearch } from "./engine-search-wait.js";
import { stockfishBudget } from "./compute-budget.js";
import { loadEngineNet, EngineAssetError } from "./engine-assets.js";
import { usableEngineProfile, createEngineAnalysisRun } from "./engine-profile.js";

// Positions are evaluated by a pool of workers that pull from one shared dynamic
// queue (not static partitioning): each worker owns its own Stockfish provider
// and grabs the next un-taken position whenever it finishes one, so fast
// positions never wait on slow neighbours and the load self-balances. Results
// are stored by original index, so final ordering is deterministic regardless of
// which worker finished what. The UI is unchanged — progress still reports only a
// completed count and a total.

// Hard ceiling per position so a stuck search can't hang the whole run.
const PER_POSITION_TIMEOUT_MS = 30000;
// A search reports its first depth within milliseconds, so this long without a word
// means the worker died without saying so.
const SILENT_WORKER_MS = 10000;
// Instantiation and handshake only; assets finish before this deadline starts.
const STARTUP_TIMEOUT_MS = 60000;
// Node budget per position (see ANALYSIS_MAX_NODES), applied with the depth limit.
const DEFAULT_MAX_NODES = ANALYSIS_MAX_NODES;
const MAX_CONCURRENCY = 3;

export function resolveConcurrency(requested) {
  return Number.isFinite(requested) && requested >= 1
    ? Math.min(MAX_CONCURRENCY, Math.floor(requested)) : usableEngineProfile().workers;
}

class AnalysisCancelled extends Error {
  constructor(message = "Analysis stopped") {
    super(message);
    this.cancelled = true;
  }
}

// True when the position has no legal continuation (checkmate, stalemate,
// insufficient material, threefold, 50-move) — the engine returns only
// `bestmove` with no depth info for these, so we must not wait on it.
export function isTerminalPosition(fen) {
  try {
    return new Chess(fen).isGameOver();
  } catch (_) {
    return false;
  }
}

// Decisive evaluation for a position with no engine line (game already over):
// checkmate-on-board saturates the score for the side that delivered mate;
// stalemate / dead position is a draw. Keeps every FEN classifiable.
export function terminalEval(fen) {
  try {
    const game = new Chess(fen);
    if (game.isCheckmate()) {
      // The side to move is the one checkmated, so the OTHER side won.
      const whiteIsMated = game.turn() === "w";
      return {
        score_cp: whiteIsMated ? -100000 : 100000,
        mate_in: null,
        best_move_uci: null,
        pv: [],
        depth: 0,
        nodes: 0,
      };
    }
  } catch (_) {
    // Unparseable FEN — fall through to a neutral score.
  }
  return { score_cp: 0, mate_in: null, best_move_uci: null, pv: [], depth: 0, nodes: 0 };
}

// Extract a White-POV eval from the provider's snapshot, or a terminal fallback.
// The result carries the ACTUAL depth the search reached — a timeout that
// accepted a shallow result must never be stored/marked as the requested depth.
// This is the final result of the position (it is what gets stored and published), so the
// PV gets its SAN here, once — intermediate provider versions carry UCI only.
function evalFromSnapshot(fen, snapshot) {
  const top = snapshot && snapshot.pvs && snapshot.pvs[0];
  if (!top || (top.score_cp === null && top.mate_in === null)) {
    return terminalEval(fen);
  }
  return {
    score_cp: top.score_cp,
    mate_in: top.mate_in,
    best_move_uci: top.pv_uci && top.pv_uci.length ? top.pv_uci[0] : null,
    pv: top.pv_uci ? top.pv_uci.slice() : [],
    pv_san: pvSan(fen, top),
    depth: (snapshot && snapshot.current_depth) || top.depth || 0,
    nodes: (snapshot && snapshot.nodes) ?? null,
    // The second line of a MultiPV >= 2 search (the best OTHER move), when there is one.
    second: lineAt(snapshot, 1),
    third: lineAt(snapshot, 2),
  };
}

function lineAt(snapshot, index) {
  const line = snapshot && snapshot.pvs && snapshot.pvs[index];
  if (!line || !line.pv_uci || !line.pv_uci.length || (line.score_cp == null && line.mate_in == null)) return null;
  return { move_uci: line.pv_uci[0], score_cp: line.score_cp ?? null, mate_in: line.mate_in ?? null };
}

// Block until `provider` has a usable eval for `fen` at `targetDepth`, then
// return its White-POV eval. The search is done when it is no longer running AND
// has produced at least one depth of info; the depth guard rejects the spurious
// `bestmove` the engine emits in response to the `stop` that precedes each new
// search. Throws AnalysisCancelled if `cancelled()` flips while we wait.
async function waitForEval(provider, fen, targetDepth, cancelled) {
  const wait = (timeoutMs) => waitForEngineSearch(provider, {
    targetDepth,
    cancelled,
    timeoutMs,
    acceptShallowOnTimeout: true,
    fen,
    onCancel: () => new AnalysisCancelled(),
  });
  // Throws when nothing at all has come back: that worker is gone.
  let snapshot = await wait(SILENT_WORKER_MS);
  if (!isEngineSearchComplete(snapshot, targetDepth)) snapshot = await wait(PER_POSITION_TIMEOUT_MS - SILENT_WORKER_MS);
  return evalFromSnapshot(fen, snapshot);
}

// Whatever a provider throws, except a cancel or a net that would not load, means its worker is lost.
const isEngineFailure = error => !(error instanceof EngineAssetError) && !error.cancelled;

/**
 * Analyze every FEN in `positions` to `depth`, returning a Map<fen, evalResult>.
 *
 * A pool of `concurrency` workers pulls from one shared dynamic queue of DISTINCT
 * FENs; each worker owns one Stockfish provider. The queue is deduplicated up front,
 * so a FEN that appears at several indices (a caller that didn't dedup, or a game with
 * a repeated position) is searched exactly ONCE and its eval is fanned out to every
 * index that shares it — no two workers ever burn redundant compute on the same
 * position. The returned Map's insertion order matches the FENs' first appearance in
 * `positions`, identical to the previous last-wins behaviour for distinct input.
 *
 * @param {{
 *   positions: string[],
 *   depth: number,
 *   multipv?: number,
 *   onProgress?: (done: number, total: number) => void,
 *   shouldCancel?: () => boolean,
 *   concurrency?: number,
 *   maxNodes?: number,
 *   createProvider?: (opts: { maxDepth: number, maxNodes: number }) => object,
 *   reuse?: (fen: string) => object | null,
 *   onResult?: (fen: string, evalResult: object) => void,
 *   engineRun?: object, // Shared guard/retry budget owned by the analysis session.
 * }} opts
 */
export async function analyzeGamePositions(options) {
  const pooled = !options.createProvider || options.createProvider === createEngineProvider;
  const run = options.engineRun || (pooled ? createEngineAnalysisRun() : null);
  const completed = new Map();
  try {
    for (;;) {
      // Both startup deadlines and the whole-run crash marker begin after assets.
      if (pooled) {
        const assetNet = run.profile().net;
        await loadEngineNet(assetNet);
        if (options.shouldCancel?.()) throw new AnalysisCancelled();
      }
      const attempt = run?.start();
      try {
        return await analyzePositionsPass({ ...options, attempt,
          sessionPool: pooled && options.engineRun ? options.engineRun : null,
          reuse: fen => completed.get(fenPosKey(fen)) || options.reuse?.(fen),
          onResult: (fen, ev) => { completed.set(fenPosKey(fen), ev); options.onResult?.(fen, ev); },
        });
      } catch (error) {
        if (!run || !isEngineFailure(error) || options.shouldCancel?.()) throw error;
        if (!run.retry(error)) throw run.error;
      }
    }
  } finally {
    if (!options.engineRun) run?.done();
  }
}

const fenPosKey = (fen) => {
  const parts = String(fen || "").trim().split(/\s+/);
  return parts.length >= 5 ? parts.slice(0, 5).join(" ") : String(fen || "");
};

function forcedMoveTarget(fen, knownKeys) {
  try {
    const chess = new Chess(fen);
    if (chess.isGameOver()) return null;
    const moves = chess.moves({ verbose: true });
    if (moves.length !== 1) return null;
    const mv = moves[0];
    const mover = chess.turn();
    chess.move(mv);
    if (chess.isGameOver()) return null;
    const afterKey = fenPosKey(chess.fen());
    if (!knownKeys.has(afterKey) || afterKey === fenPosKey(fen)) return null;
    return { uci: mv.from + mv.to + (mv.promotion || ""), mover, afterKey };
  } catch (_) {
    return null;
  }
}

function synthesizeForcedEval(fen, uci, mover, evAfter) {
  let mateIn = evAfter.mate_in ?? null;
  if (mateIn !== null) {
    const sideWins = (mover === "w" && mateIn > 0) || (mover === "b" && mateIn < 0);
    if (sideWins) mateIn = mateIn > 0 ? mateIn + 1 : mateIn - 1;
  }
  const pv = [uci, ...(evAfter.pv || [])];
  return {
    score_cp: evAfter.score_cp ?? null,
    mate_in: mateIn,
    best_move_uci: uci,
    pv,
    pv_san: pvSan(fen, { pv_uci: pv }),
    depth: evAfter.depth || 0,
    nodes: evAfter.nodes ?? null,
    second: null,
    third: null,
  };
}

async function analyzePositionsPass({
  positions,
  depth,
  multipv = 1,
  onProgress,
  shouldCancel,
  concurrency,
  maxNodes = DEFAULT_MAX_NODES,
  createProvider = createEngineProvider,
  reuse = null,
  onResult = null,
  attempt = null,
  sessionPool = null,
}) {
  const pooled = createProvider === createEngineProvider;
  const targetDepth = Math.max(1, Math.min(Number(depth) || 16, 60));
  const total = positions.length;
  if (!total) return new Map();

  // Deduplicate by 5-field position key (ignoring fullmove number) so transpositions
  // and repetitions search once and fan out to every raw FEN that shares the position.
  const uniqueFens = [];
  const seenRaw = new Set();
  const uniqueKeys = [];
  const keyToFens = new Map();
  const coverage = new Map();
  for (const fen of positions) {
    if (!seenRaw.has(fen)) { seenRaw.add(fen); uniqueFens.push(fen); }
    const key = fenPosKey(fen);
    const list = keyToFens.get(key);
    if (!list) {
      keyToFens.set(key, [fen]);
      coverage.set(key, 1);
      uniqueKeys.push(key);
    } else {
      if (!list.includes(fen)) list.push(fen);
      coverage.set(key, coverage.get(key) + 1);
    }
  }

  const evalByKey = new Map();
  let completed = 0;
  function record(key, ev) {
    if (evalByKey.has(key)) return;
    evalByKey.set(key, ev);
    if (typeof onResult === "function") {
      for (const rawFen of keyToFens.get(key) || []) {
        try { onResult(rawFen, ev); } catch (_) { /* a consumer's error never stops the pass */ }
      }
    }
    completed += coverage.get(key) || 1;
    if (typeof onProgress === "function") onProgress(completed, total);
  }
  const pending = [];
  const forcedLinks = [];
  const forcedAfterByKey = new Map();
  const createsForcedCycle = (fromKey, afterKey) => {
    let cur = afterKey;
    const seen = new Set([fromKey]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = forcedAfterByKey.get(cur);
    }
    return false;
  };
  const allKeys = new Set(uniqueKeys);
  for (const key of uniqueKeys) {
    const rawFens = keyToFens.get(key);
    let known = null;
    if (typeof reuse === "function") {
      for (const rawFen of rawFens) {
        known = reuse(rawFen);
        if (known) break;
      }
    }
    if (known) {
      record(key, known);
      continue;
    }
    const repFen = rawFens[0];
    if (multipv === 1) {
      const forced = forcedMoveTarget(repFen, allKeys);
      if (forced && !createsForcedCycle(key, forced.afterKey)) {
        forcedAfterByKey.set(key, forced.afterKey);
        forcedLinks.push({ key, fen: repFen, ...forced });
        continue;
      }
    }
    pending.push({ key, fen: repFen });
  }
  const workerCount = Math.max(
    1,
    Math.min(resolveConcurrency(concurrency ?? attempt?.workers), attempt?.workers ?? MAX_CONCURRENCY, pending.length),
  );
  // Contiguous reversed chunks on full-game passes keep Stockfish's TT warm across
  // adjacent plies while still letting fast workers pull more chunks for load balance.
  const chunkSize = pending.length < 6 || pending.length <= workerCount
    ? 1
    : Math.max(2, Math.min(6, Math.ceil(pending.length / (workerCount * 4))));
  const chunks = [];
  for (let i = 0; i < pending.length; i += chunkSize) {
    chunks.push(pending.slice(i, i + chunkSize).reverse());
  }
  let nextChunk = 0;
  let aborted = false;

  const externalCancel = () =>
    typeof shouldCancel === "function" ? shouldCancel() : false;
  const endBatch = pooled ? stockfishBudget.beginBatch() : () => {};
  const cancelled = () => aborted || externalCancel();

  async function workerLoop() {
    let provider, opened = false, healthy = false;
    async function startRead(read) {
      let timer;
      try {
        return await Promise.race([read(), new Promise((_, reject) => {
          const started = Date.now();
          timer = setInterval(() => {
            const stopped = cancelled();
            if (!stopped && Date.now() - started < STARTUP_TIMEOUT_MS) return;
            reject(stopped ? new AnalysisCancelled() : new Error("Browser engine startup timed out"));
            Promise.resolve(provider.close()).catch(() => {});
          }, 100);
        })]);
      } finally { clearInterval(timer); }
    }
    try {
      const borrowed = sessionPool?.takeWorker?.();
      if (borrowed) {
        provider = borrowed;
        opened = true;
      } else {
        provider = createProvider({ maxDepth: targetDepth, maxNodes, batch: true,
          profileManaged: false, net: attempt?.net });
      }
      while (!cancelled()) {
        if (nextChunk >= chunks.length) break;
        const chunk = chunks[nextChunk++];
        for (const item of chunk) {
          if (cancelled()) break;
          const { key, fen } = item;
          // An archive read may have landed since this chunk was queued.
          const late = reuse?.(fen);
          if (late) {
            record(key, late);
            continue;
          }
          if (isTerminalPosition(fen)) {
            record(key, terminalEval(fen));
            continue;
          }
          if (!opened) {
            await startRead(() => provider.open({ fen, multipv, depth: targetDepth, nodes: maxNodes }));
            opened = true;
          } else {
            await startRead(() => provider.update({ fen, multipv, depth: targetDepth, nodes: maxNodes }));
          }
          record(key, await waitForEval(provider, fen, targetDepth, cancelled));
        }
      }
      healthy = !cancelled();
    } catch (err) {
      aborted = true;
      throw err;
    } finally {
      if (provider) {
        if (healthy && sessionPool?.parkWorker) {
          sessionPool.parkWorker(provider);
        } else {
          try { await provider.close(); } catch (_) { /* ignore teardown errors */ }
        }
      }
    }
  }

  const settled = await Promise.allSettled(
    pending.length ? Array.from({ length: workerCount }, () => workerLoop()) : [],
  );

  endBatch();
  let remainingForced = forcedLinks;
  while (remainingForced.length) {
    const next = [];
    let progressed = false;
    for (const link of remainingForced) {
      const evAfter = evalByKey.get(link.afterKey);
      if (evAfter) {
        record(link.key, synthesizeForcedEval(link.fen, link.uci, link.mover, evAfter));
        progressed = true;
      } else {
        next.push(link);
      }
    }
    if (!progressed) break;
    remainingForced = next;
  }
  const fanOut = () => {
    const map = new Map();
    for (const fen of uniqueFens) {
      const ev = evalByKey.get(fenPosKey(fen));
      if (ev) map.set(fen, ev);
    }
    return map;
  };
  const rejection = settled.find(s => s.status === "rejected" && isEngineFailure(s.reason)) ||
    settled.find((s) => s.status === "rejected");
  if (rejection) {
    const err = rejection.reason;
    if (err instanceof AnalysisCancelled) err.partialResults = fanOut();
    throw err;
  }
  if (externalCancel()) {
    const err = new AnalysisCancelled();
    err.partialResults = fanOut();
    throw err;
  }
  return fanOut();
}

export { AnalysisCancelled };
