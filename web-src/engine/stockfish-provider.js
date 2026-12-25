import { isChess960 } from "../chess.js";
import { stockfishBudget } from "./compute-budget.js";
import { loadEngineNet, EngineAssetError } from "./engine-assets.js";

import { usableEngineProfile, subscribeUsableEngineProfile, engineStarted, guardEngineStartup, reportEngineFailure,
  setProbeEngine } from "./engine-profile.js";

// Stockfish is fast-web-stockfish (GPL-3.0), a separate program served from
// /static/engine/<dir>/ (scripts/sync-stockfish.mjs). This module never imports its
// code: it starts the program's own worker by URL and exchanges UCI text with it.
// Its single-threaded builds run one engine per worker, so Threads is always 1. A search
// is stopped through a shared 4-byte flag the engine polls (the worker's one thread is busy
// searching, so a queued `stop` message would never be read in time).
export const STOCKFISH = globalThis.__STOCKFISH__;
const THREADS = 1;
const HASH_MB = 16;
export function engineIdentity(net = usableEngineProfile().net) {
  return `${STOCKFISH[net].id} t${THREADS} h${HASH_MB}`;
}
export function engineScriptUrl(net = usableEngineProfile().net) {
  return `/static/engine/${STOCKFISH[net].dir}/st-worker.js`;
}
// A minimal module using i32x4.relaxed_dot_i8x16_i7x16_add_s: the relaxed-SIMD build
// where it validates, the SIMD128 build otherwise.
const RELAXED_SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 8, 1, 96, 3, 123, 123, 123, 1, 123,
  3, 2, 1, 0, 10, 13, 1, 11, 0, 32, 0, 32, 1, 32, 2, 253, 147, 2, 11]);
let variant = null;
function engineVariant() {
  variant ??= globalThis.WebAssembly?.validate?.(RELAXED_SIMD) ? "st-relaxed" : "st-simd";
  return variant;
}
export function engineModuleUrl(net = usableEngineProfile().net) {
  const { dir, prefix } = STOCKFISH[net];
  return `/static/engine/${dir}/${prefix}${engineVariant()}.mjs`;
}
export let ENGINE_ID = engineIdentity();
subscribeUsableEngineProfile(() => { ENGINE_ID = engineIdentity(); });
// A saved eval from either net this app ships reads as a Stockfish eval here: a review
// made on the full net keeps its numbers on a phone that runs the lite one.
export function savedEvalUsable(id) {
  return !!id && Object.keys(STOCKFISH || {}).some((net) => id === engineIdentity(net));
}

const DEFAULT_MAX_DEPTH = 18;
// Node budget for searches that must finish (whole-game analysis, the coach's verdict),
// sent together with the depth limit; UCI stops at whichever comes first. A typical game
// position reaches depth 16 in 100k-500k nodes, but a forcing finish can explode: the last
// position of Levitsky-Marshall 1912 (after 23...Qg3) needs ~16M nodes / ~18 s for depth 16,
// and more threads do not shorten it (measured 1/2/4/8 threads: 18/17/21/19 s). The depth
// actually reached is what gets reported and stored.
export const ANALYSIS_MAX_NODES = 1500000;
// MultiPV ceiling. The engine widget only ever shows a few lines, but Build Generate
// (Phase 3c) needs `branchLimit + manualPreparedCount` candidates so it can skip preserved
// manual moves and still find a new branch — so the cap is configurable per provider.
const DEFAULT_MAX_MULTIPV = 5;
const READY_TIMEOUT_MS = 60000; // Instantiation/handshake only; the net is already loaded.

function uid() {
  return "sfw-" + Math.random().toString(36).slice(2, 10);
}

const defaultCreateWorker = url => new Worker(url, { type: "module" });
// Detect's probe runs outside the profile and the compute budget it is measuring.
setProbeEngine(opts => createStockfishWasmProvider({ ...opts, computeBudget: null, profileManaged: false }));

export function createStockfishWasmProvider({
  maxDepth = DEFAULT_MAX_DEPTH,
  maxMultipv = DEFAULT_MAX_MULTIPV,
  // Optional per-search node budget, sent alongside the depth limit. Whole-game analysis
  // uses it so one explosive tactical position cannot dominate the run.
  maxNodes = null,
  priority = "background",
  net = null,
  batch = false,
  profileManaged = true,
  // The net's bytes, when the caller already holds them (Detect's probe).
  nnue = null,
  loadNet = loadEngineNet,
  // Injectable for tests; the live flow always constructs the real Web Worker. A factory
  // (not a worker instance) so the provider still owns the worker lifecycle and can rebuild
  // it after a fatal error exactly as before.
  createWorker = defaultCreateWorker,
  computeBudget = createWorker === defaultCreateWorker ? stockfishBudget : null,
} = {}) {
  let worker = null;
  let selectedNet = net || usableEngineProfile().net;
  let selectedProfile = null;
  let attemptedProfile = null;
  let startupGuard = null;
  let allocation = null;
  let releaseAllocation = null;
  function freeAllocation() {
    startupGuard?.done();
    startupGuard = null;
    allocation?.abort();
    allocation = null;
    releaseAllocation?.();
    releaseAllocation = null;
  }
  let readyPromise = null;
  let readyResolve = null;
  let readyReject = null;
  let readyTimer = null;
  let newGameSent = false;
  let chess960 = false; // what the current worker was last told
  // Per worker: the stop flag shared with the engine, the generation of the last `go`, and
  // how many stopped searches still owe their `bestmove` (their lines are dropped).
  let stopFlag = null;
  let searchGen = 0;
  let staleSearches = 0;
  // Serialize open/update so only ONE search-switch is ever in flight: two overlapping update()
  // calls (e.g. the Engine widget's onBoardChanged + a multipv change) would otherwise both
  // replace the worker or both post `go`.
  let opChain = Promise.resolve();
  // Bumped by close(). Each open()/update() captures this at CALL time (before queueing behind
  // opChain) and re-checks it after every await: an op whose captured generation no longer matches
  // was created before a close() and must NOT proceed. This is what stops an op already QUEUED
  // behind a worker start from recreating a worker and launching a search on a torn-down provider (resurrecting a hidden
  // worker / making the widget re-poll a closed panel). A fresh open()/update() issued AFTER close
  // captures the new generation and revives cleanly — the widget reuses the same provider instance
  // on reopen (app.js _ensureEngine keeps `this.engine` after close). Note we must NOT reset this
  // inside the serialized task body, or a queued pre-close op would wrongly "revive" the provider.
  let generation = 0;
  // Event-driven waiters for waitForSearchComplete — woken on worker UCI lines, not timers.
  let searchWaiters = [];
  // Subscriber told about every depth the search reaches (see watch), so a consumer
  // renders lines as they arrive instead of sampling the state on a timer.
  let onChange = null;

  function notifySearchWaiters() {
    if (!searchWaiters.length) return;
    const pending = [];
    for (const w of searchWaiters) {
      if (!w.check()) pending.push(w);
    }
    searchWaiters = pending;
  }

  function rejectAllSearchWaiters(message) {
    const pending = searchWaiters;
    searchWaiters = [];
    const err = new Error(message);
    for (const w of pending) {
      w.cleanup();
      w.reject(err);
    }
  }

  function failReady(message) {
    const failedGuard = startupGuard;
    startupGuard = null;
    state.error = message;
    state.running = false;
    // A worker error / startup timeout is a HARD failure of this worker. Bump the generation so an
    // op awaiting (or queued behind) this worker bails on its post-await generation check instead of silently recreating a worker and masking the error — that op then resolves
    // with the error snapshot, which the caller (waitForEval / the widget) surfaces. Also reset
    // newGameSent so a later rebuild re-sends `ucinewgame` to the fresh worker.
    generation += 1;
    newGameSent = false;
    chess960 = false;
    if (readyTimer) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
    if (worker) {
      try {
        worker.terminate();
      } catch (_) {
        /* ignore */
      }
      worker = null;
    }
    if (readyReject) {
      const reject = readyReject;
      readyReject = null;
      readyResolve = null;
      reject(new Error(message));
    }
    freeAllocation();
    notifySearchWaiters();
    if (failedGuard) failedGuard.fail();
    else if (attemptedProfile) reportEngineFailure(attemptedProfile);
  }

  const state = {
    session_id: null,
    engine: engineIdentity(selectedNet),
    fen: null,
    side_to_move: "white",
    multipv: 1,
    max_depth: maxDepth,
    current_depth: 0,
    nodes: 0,
    pvs: [],
    running: false,
    error: null,
  };

  // Drop the current worker WITHOUT a permanent failure, so the next search starts a fresh one
  // via ensureWorker.
  function hardResetWorker() {
    if (worker) {
      try {
        worker.terminate();
      } catch (_) {
        /* ignore */
      }
      worker = null;
    }
    freeAllocation();
    readyPromise = null;
    readyResolve = null;
    readyReject = null;
    newGameSent = false;
    chess960 = false;
  }

  // Stop the running search and keep the worker (and its hash). The engine answers with a
  // `bestmove`; everything up to it belongs to the stopped search and is dropped.
  function stopRunning() {
    if (!worker || !state.running) return;
    Atomics.store(stopFlag, 0, searchGen);
    staleSearches += 1;
    state.running = false;
  }

  function handleLine(line) {
    if (staleSearches) {
      if (line.startsWith("bestmove")) staleSearches -= 1;
      return;
    }
    if (line === "readyok") {
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      readyReject = null;
      if (readyResolve) {
        const resolve = readyResolve;
        readyResolve = null;
        resolve();
        if (createWorker === defaultCreateWorker && (profileManaged || computeBudget)) engineStarted();
      }
      return;
    }
    if (line.startsWith("bestmove")) {
      state.running = false;
      notifySearchWaiters();
      onChange?.();
      return;
    }
    if (line.startsWith("info ") && line.includes(" pv ")) parseInfo(line);
  }

  function parseInfo(line) {
    const parts = line.split(/\s+/);
    let depth = null;
    let multipv = 1;
    let scoreCp = null;
    let mateIn = null;
    let nodes = null;
    let pv = [];
    for (let i = 1; i < parts.length; i += 1) {
      const tok = parts[i];
      if (tok === "depth") depth = Number(parts[i + 1]);
      else if (tok === "multipv") multipv = Number(parts[i + 1]);
      else if (tok === "nodes") nodes = Number(parts[i + 1]);
      else if (tok === "score") {
        if (parts[i + 1] === "cp") scoreCp = Number(parts[i + 2]);
        else if (parts[i + 1] === "mate") mateIn = Number(parts[i + 2]);
        if (parts[i + 3] === "lowerbound" || parts[i + 3] === "upperbound") return;
      } else if (tok === "pv") {
        pv = parts.slice(i + 1).filter(Boolean);
        break;
      }
    }
    if (!pv.length) return;
    // UCI reports from the side-to-move's POV; the rest of the app expects
    // White's POV (matches the server's EngineSession), so flip for Black.
    if (state.side_to_move === "black") {
      if (scoreCp !== null) scoreCp = -scoreCp;
      if (mateIn !== null) mateIn = -mateIn;
    }

    if (depth !== null && depth > state.current_depth) state.current_depth = depth;
    // Nodes searched so far (cumulative within one search) — part of the
    // evaluation's identity so different searches never share one row.
    if (nodes !== null && Number.isFinite(nodes)) state.nodes = nodes;

    const rank = Math.max(1, multipv);
    while (state.pvs.length < rank) {
      state.pvs.push({
        rank: state.pvs.length + 1,
        depth: 0,
        score_cp: null,
        mate_in: null,
        pv_uci: [],
      });
    }
    // UCI only: SAN costs a full replay of the line, and most versions of a PV are never
    // shown (the panel paints one per animation frame; batch work keeps only the last).
    // pvSan() converts a version once, when a reader actually needs it.
    state.pvs[rank - 1] = {
      rank,
      depth: depth || 0,
      score_cp: scoreCp,
      mate_in: mateIn,
      pv_uci: pv,
    };
    notifySearchWaiters();
    onChange?.();
  }

  async function ensureWorker() {
    if (worker) return readyPromise;
    const gen = generation;
    selectedProfile ||= { ...usableEngineProfile(), ...(net ? { net } : {}) };
    selectedNet = selectedProfile.net;
    state.engine = engineIdentity(selectedNet);
    let bytes;
    try {
      bytes = nnue || await loadNet(selectedNet);
    } catch (cause) {
      if (gen !== generation) throw new Error("Browser engine closed");
      const error = cause instanceof EngineAssetError ? cause : new EngineAssetError(cause);
      state.error = error.message;
      throw error;
    }
    if (gen !== generation) throw new Error("Browser engine closed");
    if (computeBudget) {
      const waiting = new AbortController();
      allocation = waiting;
      const release = await computeBudget.acquire({
        interactive: priority === "interactive", signal: waiting.signal, batch, reclaim: () => provider.close(),
      });
      if (waiting.signal.aborted || gen !== generation) {
        release();
        throw new Error("Browser engine closed");
      }
      releaseAllocation = release;
    }
    try {
      if (profileManaged && createWorker === defaultCreateWorker) startupGuard = guardEngineStartup(selectedProfile);
      attemptedProfile = startupGuard ? selectedProfile : null;
      worker = createWorker(engineScriptUrl(selectedNet));
      const stopBuffer = new SharedArrayBuffer(4);
      stopFlag = new Int32Array(stopBuffer);
      searchGen = 0;
      staleSearches = 0;
      // Posting copies the net: the page keeps its bytes for the next worker.
      worker.postMessage({ type: "init", moduleUrl: engineModuleUrl(selectedNet), nnueBuffer: bytes, stopBuffer });
    } catch (err) {
      worker?.terminate();
      worker = null;
      startupGuard?.fail();
      startupGuard = null;
      freeAllocation();
      readyPromise = Promise.reject(
        new Error("Browser engine could not start: " + (err && err.message)),
      );
      return readyPromise;
    }
    readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
      readyTimer = setTimeout(() => {
        readyTimer = null;
        failReady(
          "Browser engine timed out starting up. Analysis must run locally; " +
            "server fallback is disabled.",
        );
      }, READY_TIMEOUT_MS);
    });
    // A stopped worker's queued lines are dropped: only the current worker is read.
    const current = worker;
    worker.onmessage = ({ data }) => {
      if (worker !== current) return;
      if (data?.type === "ready") {
        send("uci");
        send(`setoption name Hash value ${HASH_MB}`);
        send("isready");
      } else if (data?.type === "error") {
        failReady(data.message || "engine worker failed to start");
      } else if (data?.type === "out" || data?.type === "err") {
        if (/abort|out of memory|OOM/i.test(data.line)) failReady(data.line);
        else if (data.type === "out") handleLine(data.line);
      }
    };
    worker.onerror = (event) => {
      if (worker === current) failReady((event && event.message) || "engine worker failed to load");
    };
    worker.onmessageerror = () => {
      if (worker === current) failReady("engine worker could not receive the net");
    };
    return readyPromise;
  }

  function send(cmd) {
    worker.postMessage({ type: "uci", cmd });
  }

  // Run `task` only after every previously-queued open/update has fully settled, so search
  // switches never overlap. Each op runs regardless of whether the prior one resolved or threw;
  // the returned promise carries this op's own outcome, while opChain is kept rejection-safe so
  // one failure can't wedge the queue.
  function serialize(task) {
    const result = opChain.then(task, task);
    opChain = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  // Start a fresh search for `fen`. A search still in flight is stopped first (see
  // stopRunning), so none of its output can land on the new FEN.
  async function startSearch(fen, multipv, gen, searchmoves, depth, newGame = false) {
    stopRunning();
    // A generation bump means this op is stale — do not recreate a worker or launch on a
    // torn-down provider (that resurrects a hidden worker and makes the widget re-poll a closed
    // panel).
    if (gen !== generation) {
      state.running = false;
      return;
    }
    if (!worker) {
      await ensureWorker();
      // Re-check: close() can also land during the ready handshake above.
      if (gen !== generation) {
        hardResetWorker();
        state.running = false;
        return;
      }
    }
    state.fen = fen;
    state.side_to_move = fen.split(" ")[1] === "b" ? "black" : "white";
    state.multipv = Math.max(1, Math.min(maxMultipv, multipv || 1));
    // A per-search depth (a pooled whole-game worker serves batches of different depths)
    // overrides the provider's own limit for this search only.
    state.max_depth = Number.isFinite(depth) && depth > 0 ? Math.floor(depth) : maxDepth;
    state.current_depth = 0;
    state.nodes = 0;
    state.pvs = [];
    state.running = true;
    state.error = null;
    // `newGame` clears the hash so a caller can read one line at a time (Scout's path guard).
    if (!newGameSent || newGame) {
      send("ucinewgame");
      newGameSent = true;
    }
    send("setoption name MultiPV value " + state.multipv);
    if (chess960 !== isChess960(fen)) {
      chess960 = !chess960;
      send(`setoption name UCI_Chess960 value ${chess960}`);
    }
    send("position fen " + fen);
    // Optional root-move restriction (UCI `searchmoves`): the Explorer eval worker scores
    // exactly the candidate rows on screen instead of whatever Stockfish ranks top-N.
    const restrict = Array.isArray(searchmoves)
      ? searchmoves.filter((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m))
      : [];
    const nodeLimit =
      Number.isFinite(maxNodes) && maxNodes > 0 ? " nodes " + Math.floor(maxNodes) : "";
    searchGen += 1;
    worker.postMessage({
      type: "uci",
      cmd: "go depth " + state.max_depth + nodeLimit + (restrict.length ? " searchmoves " + restrict.join(" ") : ""),
      gen: searchGen,
    });
  }

  const provider = {
    kind: "wasm",
    prepare() {
      const gen = generation;
      return serialize(() => {
        if (gen !== generation) throw new Error("Browser engine closed");
        return ensureWorker();
      });
    },
    // open/update both run through serialize() so a search-switch never overlaps another (see
    // opChain). update() inlines the no-worker fallback rather than delegating to open(), since
    // re-entering serialize() from within a serialized op would deadlock on opChain.
    open({ fen, multipv, searchmoves, depth, newGame }) {
      const gen = generation; // capture at call time, before this op queues behind opChain
      return serialize(async () => {
        if (gen !== generation) return this.snapshot(); // a close() landed after this call
        await ensureWorker();
        if (gen !== generation) return this.snapshot();
        state.session_id = state.session_id || uid();
        await startSearch(fen, multipv, gen, searchmoves, depth, newGame);
        return this.snapshot();
      });
    },
    update({ fen, multipv, searchmoves, depth, newGame }) {
      const gen = generation; // capture at call time, before this op queues behind opChain
      return serialize(async () => {
        if (gen !== generation) return this.snapshot(); // a close() landed after this call
        if (!worker) {
          await ensureWorker();
          state.session_id = state.session_id || uid();
        } else {
          await readyPromise;
        }
        if (gen !== generation) return this.snapshot();
        await startSearch(fen, multipv, gen, searchmoves, depth, newGame);
        return this.snapshot();
      });
    },
    snapshot() {
      return { ...state, pvs: state.pvs.map((pv) => ({ ...pv })) };
    },
    // Replace (or, with null, remove) the change listener. The store's capture is the
    // only consumer; the provider calls it after every parsed depth and at bestmove.
    watch(fn) { onChange = fn || null; },
    // Resolve when the in-flight search finishes (worker `info`/`bestmove` driven).
    // A 1s cancel poll is the only timer — Chromium clamps hidden-tab timers to ≥1s anyway,
    // so this avoids the old 90ms poll loop that made background Analyze ~10× slower.
    waitForSearchComplete({
      targetDepth,
      cancelled,
      timeoutMs,
      started = Date.now(),
      acceptShallowOnTimeout = false,
      fen = null,
      onCancel,
    } = {}) {
      const depth = targetDepth ?? state.max_depth;
      return new Promise((resolve, reject) => {
        let timeoutTimer = null;
        let cancelTimer = null;
        let waiter = null;

        const cleanup = () => {
          if (timeoutTimer) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          if (cancelTimer) {
            clearInterval(cancelTimer);
            cancelTimer = null;
          }
          if (waiter) {
            searchWaiters = searchWaiters.filter((w) => w !== waiter);
          }
        };

        const check = () => {
          if (state.error) {
            cleanup();
            reject(new Error(state.error));
            return true;
          }
          if (cancelled && cancelled()) {
            cleanup();
            if (typeof onCancel === "function") {
              reject(onCancel());
            } else {
              const err = new Error("cancelled");
              err.cancelled = true;
              reject(err);
            }
            return true;
          }
          const done = !state.running && state.current_depth > 0;
          const wantLines = Math.max(1, state.multipv || 1);
          const reached = state.current_depth >= depth && state.pvs.length >= wantLines
            && state.pvs.slice(0, wantLines).every((pv) => pv && pv.depth >= depth && pv.pv_uci?.length > 0);
          if (done || reached) {
            cleanup();
            resolve(this.snapshot());
            return true;
          }
          if (Date.now() - started >= timeoutMs) {
            if (acceptShallowOnTimeout) {
              const top = state.pvs[0];
              if (top && (top.score_cp !== null || top.mate_in !== null)) {
                cleanup();
                resolve(this.snapshot());
                return true;
              }
              cleanup();
              const suffix = fen ? ` for ${fen}` : "";
              reject(
                new Error(`Engine timed out after ${timeoutMs}ms with no evaluation${suffix}`),
              );
              return true;
            }
            cleanup();
            const suffix = fen ? ` at ${fen}` : "";
            reject(new Error(`Browser Stockfish timed out after ${timeoutMs}ms${suffix}`));
            return true;
          }
          return false;
        };

        if (check()) return;

        waiter = { check, cleanup, reject };
        searchWaiters.push(waiter);

        const remaining = Math.max(0, timeoutMs - (Date.now() - started));
        timeoutTimer = setTimeout(() => check(), remaining);
        if (cancelled) {
          cancelTimer = setInterval(() => check(), 1000);
        }
      });
    },
    // Halt the in-flight search but keep the provider open, for callers that park a
    // search (e.g. the Explorer eval worker while its rows are mid-fetch).
    // Idempotent; safe to call when idle.
    stopSearch() {
      if (!worker || !state.running) return;
      stopRunning();
      notifySearchWaiters();
      onChange?.();
    },
    close() {
      // Any op already queued captured the old generation, so it bails instead of recreating
      // a worker.
      generation += 1;
      if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
      // Settle a pending ready handshake. If we close while a worker is still starting up, the op
      // awaiting ensureWorker()'s readyPromise would otherwise hang forever — and because every op
      // chains through opChain, that wedges ALL future open()/update() on this (reused) instance.
      // Reject it so the awaiting op settles and the queue stays usable.
      if (readyReject) {
        const reject = readyReject;
        readyReject = null;
        readyResolve = null;
        reject(new Error("Browser engine closed"));
      }
      if (worker) {
        worker.terminate();
        worker = null;
      }
      freeAllocation();
      readyPromise = null;
      readyResolve = null;
      readyReject = null;
      newGameSent = false;
      chess960 = false;
      selectedProfile = null;
      state.session_id = null;
      state.running = false;
      state.error ||= "Browser engine closed";
      rejectAllSearchWaiters("Browser engine closed");
      return Promise.resolve();
    },
  };
  return provider;
}

/**
 * Provider stub used when the browser engine cannot run. It never touches the
 * server — per the hard product rule, engine compute is browser-only and there
 * is NO server fallback. open/update reject with a clear, actionable message;
 * snapshot surfaces the same error so the widget renders it.
 */
function createUnavailableProvider(message) {
  return {
    kind: "unavailable",
    open() {
      return Promise.reject(new Error(message));
    },
    update() {
      return Promise.reject(new Error(message));
    },
    snapshot() {
      return { session_id: null, running: false, pvs: [], error: message };
    },
    stopSearch() {
      return Promise.resolve();
    },
    close() {
      return Promise.resolve();
    },
  };
}

/**
 * The engine provider for the public flow: browser Stockfish only. If the page
 * is not cross-origin isolated, or the engine cannot be constructed, return a
 * provider that surfaces an actionable error — it NEVER falls back to the
 * server (hard product rule: no server-side engine compute in the public flow).
 */
export function createEngineProvider(options = {}) {
  if (!self.crossOriginIsolated) {
    return createUnavailableProvider(
      "Browser engine unavailable: this page is not cross-origin isolated " +
        "(COOP/COEP required). Analysis must run locally in a supported browser; " +
        "server fallback is disabled.",
    );
  }
  try {
    return createStockfishWasmProvider(options);
  } catch (_) {
    return createUnavailableProvider(
      "Browser engine unavailable. Analysis must run locally; server fallback " +
        "is disabled.",
    );
  }
}

/** True when the browser can run the local engine (cross-origin isolated). */
export function isBrowserEngineAvailable() {
  return Boolean(self.crossOriginIsolated);
}
