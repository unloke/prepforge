import { runCoverageScan } from "../coverage.js";
import { GENERATE_PLIES, MAX_GENERATE_BUDGET } from "./build-generate-settings.js";
// Build-Generate browser orchestrator (docs/browser-engine-migration.md Phase 3c, Stage 2).
//
// Binds the ranked planner (build-generator.js) to the REAL browser engines:
//   - Stockfish candidates on both turns (stockfish-provider.js)
//   - Maia predictions on the opponent's turn (maia3-provider.js)
// One provider/worker is reused across the whole run (NOT one per node). The server
// never computes — this produces a tree-mutation plan the server later re-validates.
//
// The adapters are exported separately so they unit-test against fake providers; the
// orchestrator takes injectable factories for the same reason.
import { Chess } from "chess.js";

import { createEngineProvider, isBrowserEngineAvailable } from "./stockfish-provider.js";
import { createMaia3Provider } from "./maia3-provider.js";
import { isTerminalPosition } from "./game-analyzer.js";
import { gamePhase } from "../coach/material.js";
import { waitForEngineSearch } from "./engine-search-wait.js";
import { abortError, generateBuildPlan, buildExistingSubtreeFromFlatNodes } from "./build-generator.js";

const DEFAULT_GEN_DEPTH = 8; // match the server's GenerateConfig / EngineAnalysisConfig(depth=8)
const DEFAULT_MAX_MULTIPV = 5; // Standalone adapter default.
const MULTIPV_CEILING = 256; // Stockfish's hard MultiPV maximum
const PER_POSITION_TIMEOUT_MS = 30000; // a stuck search must fail, not silently under-generate

function throwIfAborted(signal) {
  if (signal && signal.aborted) throw abortError();
}

function fenKey(fen, fieldCount) {
  if (typeof fen !== "string") return "";
  const parts = fen.trim().split(/\s+/);
  return parts.length >= fieldCount ? parts.slice(0, fieldCount).join(" ") : fen;
}

// Stockfish candidate adapter. Reuses ONE provider/worker (open the first position, update
// the rest) and runs each search to its requested depth and candidate count.
export function createEngineCandidateAdapter(
  provider,
  { signal = null, maxMultipv = DEFAULT_MAX_MULTIPV, pollMs = 90, timeoutMs = PER_POSITION_TIMEOUT_MS } = {},
) {
  let opened = false;
  const cache = new Map();
  return {
    async candidates(fen, count) {
      throwIfAborted(signal);
      if (isTerminalPosition(fen)) return []; // no legal continuation → no candidates (== server)

      const want = Math.max(1, Math.floor(Number(count)) || 1);
      if (want > maxMultipv) {
        throw new Error(
          `Browser Stockfish supports at most ${maxMultipv} candidate lines at this position ` +
            `but ${want} were requested. Reduce the candidate count.`,
        );
      }

      const key = fenKey(fen, 5); // The halfmove clock affects the fifty-move rule.
      const cached = cache.get(key);
      if (cached && cached.requested >= want) {
        return cached.items.slice(0, want);
      }

      if (!opened) {
        await provider.open({ fen, multipv: want });
        opened = true;
      } else {
        await provider.update({ fen, multipv: want });
      }

      // Event-driven wait on worker UCI lines (pollMs fallback for test fakes only).
      const snap = await waitForEngineSearch(provider, {
        cancelled: () => signal && signal.aborted,
        timeoutMs,
        pollMs,
        fen,
        onCancel: abortError,
      });
      throwIfAborted(signal);
      const out = [];
      for (const pv of (snap.pvs || []).slice(0, want)) {
        if (!pv || !pv.pv_uci || pv.pv_uci.length === 0) continue; // empty placeholder slot
        if (pv.score_cp === null && pv.mate_in === null) continue; // no eval yet
        out.push({
          moveUci: pv.pv_uci[0],
          // White-POV eval (the provider already flips for Black) — matches the server's
          // EngineEvaluation and the _engine_eval_to_json build-load payload shape.
          evaluation: {
            engine: snap.engine,
            depth: pv.depth || snap.current_depth || null,
            score_cp: pv.score_cp,
            mate_in: pv.mate_in,
            best_move_uci: pv.pv_uci[0],
            pv: pv.pv_uci.slice(),
          },
          rank: pv.rank,
        });
      }
      cache.set(key, { requested: want, items: out });
      return out;
    },
  };
}

// Maia prediction adapter. Reuses one provider session; predictions() returns the provider's
// [{ move_uci, probability, rank }] (already legal-masked + sorted); [] for a terminal
// position is passed through (the planner's opponent turn returns with no children).
export function createMaiaPredictionAdapter(provider, { signal = null } = {}) {
  return {
    async predictions(fen, rating, historyFens) {
      throwIfAborted(signal);
      const recent = Array.isArray(historyFens) && historyFens.length > 1 ? historyFens.slice(-8) : null;
      const req = recent ? { fen, historyFens: recent, rating } : { fen, rating };
      const preds = await provider.predictions(req);
      throwIfAborted(signal);
      return preds || [];
    },
    async predictionsMulti(fen, ratings, historyFens) {
      throwIfAborted(signal);
      const list = Array.isArray(ratings) ? ratings : [];
      if (!list.length) return [];
      if (list.length === 1 || list.every((r) => r === list[0]) || typeof provider.batch !== "function") {
        const single = await this.predictions(fen, list[0], historyFens);
        return list.map(() => single);
      }
      const recent = Array.isArray(historyFens) && historyFens.length > 1 ? historyFens.slice(-8) : null;
      const req = recent ? { fen, historyFens: recent, ratings: list } : { fen, ratings: list };
      const batch = await provider.batch("predictionsRatings", req);
      throwIfAborted(signal);
      return (batch || []).map((rows) => rows || []);
    },
  };
}

// chess.js-backed adapter for side-to-move + applyUci. applyUci returns null for an illegal
// move (the planner then throws — fail fast, matching the server's apply_uci raising).
export function createChessAdapter() {
  return {
    isTerminal: isTerminalPosition,
    positionKey: (fen) => fenKey(fen, 4),
    searchPositionKey: (fen) => fenKey(fen, 5),
    sideToMove(fen) {
      const turn = typeof fen === "string" ? fen.split(" ")[1] : "";
      if (turn === "w") return "white";
      if (turn === "b") return "black";
      return new Chess(fen).turn() === "w" ? "white" : "black";
    },
    applyUci(fen, uci) {
      try {
        const game = new Chess(fen);
        const inCheckBefore = game.isCheck();
        const move = game.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
        if (!move) return null;
        const inCheckAfter = game.isCheck();
        return {
          uci,
          fenAfter: game.fen(),
          piece: move.piece,
          capturedSquare: move.captured ? move.to : null,
          isPawnBreak: move.piece === "p" && "cdef".includes(move.to[0]),
          actionToken: move.piece + uci.slice(2),
          isForcing: !!move.captured || inCheckAfter,
          isQuiet: !move.captured && !move.promotion && !inCheckBefore && !inCheckAfter,
          isCheckmate: inCheckAfter && game.isCheckmate(),
        };
      } catch {
        return null; // unparseable FEN / illegal move
      }
    },
    inspectPosition(fen, ownColor) {
      try {
        const game = new Chess(fen);
        const own = ownColor === "black" ? "b" : "w";
        const home = own === "w" ? "1" : "8";
        const ownPawns = [];
        const material = [];
        let ownKing = "";
        let oppKing = "";
        let developed = 0;
        for (const row of game.board()) {
          for (const piece of row) {
            if (!piece) continue;
            material.push(piece.color + piece.type);
            if (piece.color === own) {
              if (piece.type === "p") ownPawns.push(piece.square);
              else if (piece.type === "k") ownKing = piece.square;
              else if ((piece.type === "n" || piece.type === "b") && piece.square[1] !== home) developed += 1;
            } else if (piece.type === "k") {
              oppKing = piece.square;
            }
          }
        }
        ownPawns.sort();
        material.sort();
        let homeCleared = 0;
        for (const file of "bcfg") {
          const p = game.get(file + home);
          if (!p || p.color !== own || (p.type !== "n" && p.type !== "b")) homeCleared += 1;
        }
        const kingHome = game.get("e" + home);
        const castled = !kingHome || kingHome.color !== own || kingHome.type !== "k" ? 0.25 : 0;
        const pawnStr = ownPawns.join("");
        const castling = fen.split(" ")[2] || "-";
        return {
          phase: gamePhase(fen),
          inCheck: game.isCheck(),
          maturity: (homeCleared / 4) * 0.75 + castled,
          easeKey: `${pawnStr}|${developed}|${ownKing}|${material.join("")}|${oppKing}|${castling}`,
          schemaKey: `${pawnStr}|${developed}`,
        };
      } catch {
        return { phase: "opening", inCheck: false, maturity: 0, easeKey: "", schemaKey: "" };
      }
    },
    tacticalContext(fen, recaptureSquare = null) {
      try {
        const game = new Chess(fen);
        const moves = game.moves({ verbose: true });
        let recaptureCount = 0;
        if (recaptureSquare) {
          for (const m of moves) if (m.to === recaptureSquare) recaptureCount += 1;
        }
        return {
          legalCount: moves.length,
          inCheck: game.isCheck(),
          recaptureCount,
          onlyMoveUci: moves.length === 1 ? moves[0].from + moves[0].to + (moves[0].promotion || "") : null,
        };
      } catch {
        return { legalCount: 2, inCheck: false, recaptureCount: 0, onlyMoveUci: null };
      }
    },
    repetitionMoves(fen, repKeys) {
      if (!repKeys || !repKeys.size) return [];
      try {
        const game = new Chess(fen);
        const out = [];
        for (const m of game.moves({ verbose: true })) {
          game.move(m);
          if (repKeys.has(fenKey(game.fen(), 4))) {
            out.push(m.from + m.to + (m.promotion || ""));
          }
          game.undo();
        }
        return out;
      } catch {
        return [];
      }
    },
    actionToken(fen, uci) {
      try {
        const piece = new Chess(fen).get(uci.slice(0, 2));
        return (piece ? piece.type : "") + uci.slice(2);
      } catch {
        return uci;
      }
    },
  };
}

function buildRepertoireContext(flatNodes, rootNodeId, repertoireColor, chess) {
  const byId = new Map();
  for (const n of flatNodes || []) byId.set(n.id, n);
  const rootHistoryFens = [];
  let cur = byId.get(rootNodeId);
  while (cur) {
    if (typeof cur.fen === "string") rootHistoryFens.push(cur.fen);
    cur = cur.parent_id != null ? byId.get(cur.parent_id) : null;
  }
  rootHistoryFens.reverse();

  const disabledIds = new Set();
  const enabledIds = new Set();
  const isEnabled = (node) => {
    if (!node) return false;
    if (enabledIds.has(node.id)) return true;
    if (node.is_enabled === false || disabledIds.has(node.id)) {
      disabledIds.add(node.id);
      return false;
    }
    if (node.parent_id != null && !isEnabled(byId.get(node.parent_id))) {
      disabledIds.add(node.id);
      return false;
    }
    enabledIds.add(node.id);
    return true;
  };

  const knownPositions = new Set();
  const existingOwnChoices = new Map();
  const seedPlans = [];
  for (const node of flatNodes || []) {
    if (!isEnabled(node) || typeof node.fen !== "string") continue;
    knownPositions.add(chess.positionKey(node.fen));
    const uci = node.uci ?? node.move_uci ?? null;
    const parent = node.parent_id != null ? byId.get(node.parent_id) : null;
    if (!uci || !parent || !isEnabled(parent) || typeof parent.fen !== "string") continue;
    const parentTurn = parent.side_to_move ?? chess.sideToMove(parent.fen);
    if (parentTurn === repertoireColor && (node.is_user_prepared_move || node.is_prepared || node.is_mainline)) {
      const pk = chess.positionKey(parent.fen);
      if (!existingOwnChoices.has(pk) || node.is_mainline) existingOwnChoices.set(pk, uci);
      seedPlans.push({ fen: parent.fen, moveUci: uci });
    }
  }
  return { rootHistoryFens, knownPositions, existingOwnChoices, seedPlans };
}

// Resolve the browser engines and generate from `rootNodeId` of a loaded build
// payload (appState.build), returning a tree-mutation plan. NO server fallback: if the
// browser engine is unavailable this throws an actionable error. Factories +
// availability check are injectable so the wiring unit-tests without a browser.
export async function runBrowserBuildGenerate({
  build,
  rootNodeId,
  budget = MAX_GENERATE_BUDGET,
  coverageTarget,
  onCoverage,
  maiaRating,
  depth = DEFAULT_GEN_DEPTH,
  signal = null,
  onProgress = () => {},
  onEvent = () => {},
  onMaiaInitProgress = null,
  maiaProvider: borrowedMaia = null,
  engineProvider: borrowedEngine = null,
  createEngine = (opts) => createEngineProvider(opts),
  createMaia = (opts) => createMaia3Provider(opts),
  isEngineAvailable = isBrowserEngineAvailable,
} = {}) {
  if (!build || !Array.isArray(build.nodes)) throw new Error("runBrowserBuildGenerate requires a loaded build payload");
  if (!rootNodeId) throw new Error("runBrowserBuildGenerate requires rootNodeId");
  if (!isEngineAvailable()) {
    throw new Error(
      "Browser engine unavailable: this page is not cross-origin isolated (COOP/COEP " +
        "required). Build Generate runs locally; there is no server fallback.",
    );
  }

  const repertoireColor = build.color === "black" ? "black" : "white";
  const existingSubtree = buildExistingSubtreeFromFlatNodes(build.nodes, rootNodeId);
  const chessAdapter = createChessAdapter();
  const repertoireContext = buildRepertoireContext(build.nodes, rootNodeId, repertoireColor, chessAdapter);

  const ownsEngine = !borrowedEngine;
  const engineProvider = borrowedEngine || createEngine({ maxDepth: depth, maxMultipv: MULTIPV_CEILING });
  if (engineProvider && engineProvider.kind === "unavailable") {
    const msg =
      (engineProvider.snapshot && engineProvider.snapshot().error) || "Browser engine unavailable";
    throw new Error(msg);
  }

  // Maia provider: reuse a borrowed (shared) provider when given so repeated runs don't
  // re-download/re-create the ~46 MB model (Stage 4b); otherwise create+own a fresh one.
  // Acquired inside the try so an engine teardown still runs if anything below throws.
  let maiaProvider = null;
  const ownsMaia = !borrowedMaia;
  let unsubscribeProgress = null;
  try {
    maiaProvider = borrowedMaia || createMaia({});
    // Route the worker's cold-init download/verify/session progress to the caller for the
    // duration of this run (cleared in finally so a shared provider doesn't hold a stale cb).
    if (onMaiaInitProgress && typeof maiaProvider.subscribeInitProgress === "function") {
      unsubscribeProgress = maiaProvider.subscribeInitProgress(onMaiaInitProgress);
    }
    return await generateBuildPlan({
      existingSubtree,
      rootNodeId,
      repertoireColor,
      budget,
      coverage: coverageTarget == null ? null : generationCoverage({
        build, rootNodeId, target: coverageTarget, rating: maiaRating, provider: maiaProvider, signal, onCoverage,
      }),
      maiaRating,
      repertoireContext,
      engine: createEngineCandidateAdapter(engineProvider, { signal, maxMultipv: MULTIPV_CEILING }),
      maia: createMaiaPredictionAdapter(maiaProvider, { signal }),
      chess: chessAdapter,
      onProgress,
      onEvent,
      signal,
    });
  } finally {
    if (ownsEngine) {
      try {
        if (engineProvider && engineProvider.close) await engineProvider.close();
      } catch (_) {
        /* ignore teardown errors */
      }
    }
    // Detach our progress handler so a borrowed/shared provider doesn't keep calling a
    // stale callback after this run ends.
    try {
      unsubscribeProgress?.();
    } catch (_) {
      /* ignore */
    }
    // Only tear down a provider we created; a borrowed (shared) one stays warm for reuse.
    if (ownsMaia) {
      try {
        if (maiaProvider && maiaProvider.terminate) maiaProvider.terminate();
      } catch (_) {
        /* ignore teardown errors */
      }
    }
  }
}

// Run the same position-based scan as Coverage on a private tree. Reuse
// predictions across checks so a position is only inferred once per run.
function generationCoverage({ build, rootNodeId, target, rating, provider, signal, onCoverage }) {
  if (!(target > 0 && target <= 1)) throw new Error("Invalid coverage target");
  const nodes = [...build.nodes];
  const predictions = new Map();
  const facts = { edges: new Set(), positions: new Map() };
  let measured = -1;
  return {
    horizon: GENERATE_PLIES,
    add(parent, child) {
      nodes.push({
        id: child.tempId, parent_id: parent.id ?? parent.tempId, uci: child.moveUci,
        fen: child.fen, is_prepared: child.isUserPreparedMove, is_mainline: child.isMainline,
      });
    },
    async reached() {
      if (measured === nodes.length) return false;
      measured = nodes.length;
      const { coveredMass } = await runCoverageScan({
        nodes, myColor: build.color, rootNodeId, rating, provider, signal, predictions, facts, maxDepth: GENERATE_PLIES,
      });
      onCoverage?.(coveredMass);
      return coveredMass + 1e-10 >= target;
    },
  };
}
