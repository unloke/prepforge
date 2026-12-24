import { prepareReview, reviewGame } from "../local-review.js";
import { html } from "../html.js";
// Analyze: whole-game analysis runs, the move list and variations, the position coach
// and its Maia read, saving and the handoff to a new repertoire. Lazy-loaded by app.js
// with the Analyze view. The startup recovery check for unsaved runs stays in app.js.

import {
  clearCheckpoint, evalMapFrom, loadCheckpoint, markCheckpointSaved, saveCheckpoint,
} from "../analyze-checkpoint.js";
import { isReviewedMove } from "../analyze-orient.js";
import { parsePgn } from "../analyze-pgn.js";
import { createBatchSwitcher } from "../analyze-batch.js";
import { analysisRecallSeq, invalidateAnalysisSource, recallAnalysis, refreshAnalysisHistoryIfOpen, syncPgnFromTree } from "./analyze-entry.js";
import { ANALYSIS_ROOT_PATH } from "../analyze-node-path.js";
import { setPositionCaption } from "../board-caption.js";
import { isAuthError } from "../auth-gate.js";
import { localBoardAfterMove, localGameOver, pvSan } from "../chess-local.js";
import { buildGameSummary, hasClassifiedMoves } from "../coach/game-summary.js";
import { getSharedMaia3Provider } from "../engine/maia3-provider.js";
import { isBrowserEngineAvailable, ENGINE_ID, engineIdentity, savedEvalUsable } from "../engine/stockfish-provider.js";
import { createEngineAnalysisRun, readyIfCached } from "../engine/engine-profile.js";
import { isHandheld } from "../engine/engine-ladder.js";
import { describeMove } from "../explain.js";
import { moveTextHtml, moveTokenHtml } from "../move-text.js";
import { clearPeek } from "../line-preview.js";
import { analysisTextContext } from "../move-links.js";
import { classBadgeSymbol } from "../move-grades.js";
import { clearReturnState, saveReturnState } from "../handoff-context.js";
import { createAnalysisSelection } from "./analyze-selection.js";

import { activeViewName, api, BROWSER_ENGINE_UNAVAILABLE, currentOwnerId, engineLifecycleMark, postJson,
  setStatus, setStatusError } from "../core/api.js";
import { analysisStore, engineWidget, sanLineFromUci, savedPvSan, setEngineBestArrow,
  syncAnalysisEvalCard } from "../core/engine.js";
import { appState, analysisState, boards, buildState, notices, START_FEN } from "../core/state.js";
import { boardAfterMove, boardInfo } from "../board/ui.js";
import { effectiveMaiaRating, effectiveStockfishDepth, maiaAnalysisEnabled, pref } from "../core/prefs.js";
import { analyzeView, ensureAnalyzeView, renderAnalysisTreeEmptyState } from "../views/analyze-loader.js";
import { _coachReady, loadPhaseCoach, preloadCoach } from "../coach/coach-loader.js";
import { showInputModal } from "../core/modals.js";
import { updateBookline } from "../analyze-book-state.js";
import { startReviewArchive } from "../analyze-saved-run.js";
import { noteTriedGrade, noteUngraded } from "../analyze-tried-grade.js";
import { hideAnalysisRetrySave, refreshAnalyzeRecovery, showAnalysisRetrySave } from "../analyze-recovery.js";
import { accountService, analysisSelfSide } from "../account-entry.js";
import { handoffs, persistence, shell } from "../core/app-context.js";
import { extractAnalysisLine, saveAnalysisLineToRepertoire as writeAnalysisLine } from "../analyze-repertoire-handoff.js";
import { buildProvisionalNode, queueBuildAdd, resolveBuildId } from "../build-entry.js";
const { switchView, syncViewHeads, syncWorkspaceUrl } = shell, { defaultRepertoireNameFromPgn } = handoffs, { hardFlushBuild } = persistence;

async function openLocalReport(payload, seq) {
  await loadPgnIntoAnalyze(payload.pgn, { quiet: true, goToEnd: false, sourceSeq: seq });
  if (seq !== analysisRecallSeq) return false;
  document.getElementById("pgn-input").value = payload.pgn;
  analysisState.analysis = payload;
  analysisState.analysisTree = analysisState.liveGrades = null;
  await renderAnalysis(payload, { sourceSeq: seq });
  if (seq !== analysisRecallSeq) return false;
  await showAnalysisPly((await ensureAnalyzeView()).firstKeyPly() ?? payload.moves.length);
  return seq === analysisRecallSeq;
}

const switchBatchAnalysis = createBatchSwitcher({ openLocalReport, analysisState, recallAnalysis, runAnalysis, invalidateAnalysisSource,
  sourceIsCurrent: (seq) => seq === analysisRecallSeq,
  isBusy: () => analysisState.analysisBusy || notices.isBusy(), setStatus });

export function createAnalyzeSession() {
  positionCoach = new PositionCoach();
  positionCoach.bind();
  // Selection (controllers/analyze-selection.js): one path from a picked node to the
  // board, caption, Coach context and engine card — mainline and branch alike.
  ({ analysisTreeNav, onAnalysisBoardMove, selectAnalysisNode, selectAnalysisNodePath,
    selectedNodePath, showAnalysisPly } =
    createAnalysisSelection({
      analysisState, START_FEN, boardInfo, boards, classBadgeSymbol, setPositionCaption,
      highlightCurrentMove, persistAnalysisSession, syncViewHeads, syncWorkspaceUrl,
      refreshAnalysisExplain, engineWidget, analysisVariationLabel, ensureAnalyzeView,
      // The source epoch: every await in the selection path re-checks it, so a board
      // read for a superseded game/owner can never repaint the board.
      analysisSourceSeq: () => analysisRecallSeq, currentOwnerId, ownerGeneration: () => appState.ownerGeneration,
      boardAfterMove, syncPgnFromTree, setStatusError, tryReviewMove: (uci, fen) => analyzeView?.tryReviewMove(uci, fen) ?? false,
    }));
  return {
    analysisTreeNav, discardAnalyzeCheckpoint, loadPgnIntoAnalyze, onAnalysisBoardMove,
    playHumanPick, playAnalysisLine, saveAnalysisLineToRepertoire,
    positionCoach, gradeReviewPosition: (fen, ctx) => positionCoach.update(fen, { ...ctx, immediate: true, force: true }),
    rebuildAnalysisVariations, resetAnalysisVariations, retryAnalyzeSave, revealAnalysisResults, runAnalysis,
    selectAnalysisNode, selectAnalysisNodePath, selectedNodePath, showAnalysisPly,
    reviewNav: (kind) => ensureAnalyzeView().then((view) => view.reviewStep(kind)),
  };
}

// ---------------------------------------------------------------------------
// Position coach — the "basic explanation" layer for Analyze. Every position
// change gets instant, engine-free heuristic text (describePosition): material
// read, what the last move did, whose move it is, loose pieces. On top of that
// the engine's suggested move is drawn as a green board arrow with a one-line
// rationale — that arrow IS "the idea shown on the board".
//
// The engine half is debounced + token-cancellable so a flurry of next-clicks
// never queues stale searches. When the full Engine window is open we mirror its
// (deeper) top line via onWidgetSnapshot instead of spinning a second worker and
// fighting over the arrow.
// ---------------------------------------------------------------------------
// The saved full-game analysis move matching an exact (fen_before, played move, fen_after),
// or null. Lets the coach reuse Analyze's persisted verdict on a mainline ply instead of
// recomputing it. A free-exploration variation never matches (its fen/uci aren't on the saved
// mainline), so the coach still computes those live. Cheap linear scan — a game is well under
// a few hundred plies and this runs once per (debounced) position change.
function savedAnalysisMove(prevFen, uci, fen) {
  const analysis = analysisState.analysis;
  const moves = analysis && analysis.moves;
  if (!Array.isArray(moves) || !prevFen || !uci || !fen) return null;
  // Index lazily, memoised on the analysis object and rebuilt only when its `moves` array is
  // replaced (a new analysis run). Move objects are upgraded in place (markBrilliant) without
  // changing their fen/uci, so the index stays valid across those mutations. Keep first-match
  // semantics (a repeated position keeps its earliest ply) to mirror the old linear scan exactly.
  if (analysis._moveIndexSrc !== moves) {
    const index = new Map();
    for (const m of moves) {
      const key = `${m.fen_before}|${m.uci}|${m.fen_after}`;
      if (!index.has(key)) index.set(key, m);
    }
    analysis._moveIndex = index;
    analysis._moveIndexSrc = moves;
  }
  return analysis._moveIndex.get(`${prevFen}|${uci}|${fen}`) || null;
}

// The saved move for the position the coach is showing. On the analysed MAINLINE we know the
// exact `ply`, so we index straight into `moves[ply - 1]` — O(1), and immune to any future where
// a verdict stops being a pure function of the (fen_before, uci, fen_after) transition (today it
// is, so the fen-key path can't return a *wrong* verdict, but ply is the more direct, more
// robust lookup). We still verify the transition matches before trusting the index, then fall
// back to the fen-key scan for free-exploration variations (no ply) or any mismatch.
function savedMainlineMove(ply, prevFen, uci, fen) {
  const moves = analysisState.analysis && analysisState.analysis.moves;
  if (Array.isArray(moves) && Number.isInteger(ply) && ply >= 1 && ply <= moves.length) {
    const m = moves[ply - 1];
    if (m && m.fen_before === prevFen && m.uci === uci && m.fen_after === fen) return m;
  }
  return savedAnalysisMove(prevFen, uci, fen);
}

function savedPositionEvalRead(fen, depth) {
  const positionEvals = analysisState.analysis && analysisState.analysis.position_evals;
  const ev = positionEvals && positionEvals[fen];
  if (!ev || !savedEvalUsable(analysisState.analysis.engine)) return null;
  if (Number.isFinite(Number(ev.depth)) && Number(depth) > 0 && Number(ev.depth) < Number(depth)) return null;
  const pvUci = Array.isArray(ev.pv) ? ev.pv.slice() : [];
  const firstUci = ev.best_move_uci || pvUci[0] || null;
  if (!firstUci && ev.score_cp == null && ev.mate_in == null) return null;
  let pvSan = savedPvSan.get(ev);
  if (!pvSan) {
    pvSan = sanLineFromUci(fen, pvUci);
    savedPvSan.set(ev, pvSan);
  }
  return {
    fen,
    depth: ev.depth ?? depth ?? 0,
    lines: [
      {
        uci: firstUci,
        san: pvSan[0] || firstUci || "",
        cp: ev.score_cp ?? null,
        mate: ev.mate_in ?? null,
        pvUci,
        pvSan: pvSan.slice(),
      },
    ],
  };
}

// Steps closer together than this count as one held key or a fast run of clicks;
// the coach then reads only once they have paused this long.
const COACH_RAPID_STEP_MS = 120;
const COACH_RAPID_SETTLE_MS = 160;

const SAVED_ERROR_GRADES = new Set(["inaccuracy", "mistake", "blunder"]);

// Shallowest interrupted/borrowed search the coach reuses as a position read.
const COACH_MIN_REUSE_DEPTH = 10;

class PositionCoach {
  constructor() {
    this.lastUpdateAt = -Infinity;
    this.engineDepth = null;
    // Store leases this coach holds; cancel() releases them so a newer move frees the lanes.
    this.leases = new Set();
    this.fen = null;
    this.ctx = {};
    this.enabled = true;
    this.timer = null;
    this.token = 0;
    // `${depth}|${lines}|fen` -> engine read { lines:[{uci,san,cp,mate,pvUci,pvSan}],
    // depth } (White-POV), one entry per read width: the before-move check needs two
    // lines, the after-move one needs one, and a narrower search can't answer a wider
    // question. Cached so stepping forward (this position was last turn's "after") costs
    // one new search, not two. The depth is part of the key so a Settings depth change
    // can't serve a shallower read for a position seen at the old depth.
    this.evalCache = new Map();
  }

  // Follow the Settings depth, dropping the now-stale eval cache when it changes.
  _ensureEngine() {
    const depth = effectiveStockfishDepth();
    if (this.engineDepth === depth && this.engineId === ENGINE_ID) return;
    this.engineId = ENGINE_ID;
    this.engineDepth = depth;
    this.evalCache.clear();
  }

  bind() {
    const toggle = document.getElementById("explain-engine-toggle");
    if (!toggle) return;
    const read = () => toggle.classList.contains("is-on");
    const paint = (on) => {
      toggle.classList.toggle("is-on", on);
      toggle.setAttribute("aria-checked", String(on));
    };
    this.enabled = read();
    paint(this.enabled);
    toggle.addEventListener("click", () => {
      const next = !read();
      paint(next);
      this.enabled = next;
      if (this.enabled) this.update(this.fen, this.ctx);
      else {
        this.cancel();
        renderInstantCoach(); noteUngraded(this.ctx);
        setAnalysisBetterArrow(null);
      }
    });
  }

  // Both consumers subscribe to the shared position search. Keep the deeper
  // panel snapshot in the Coach's small, immediate-read cache too.
  onWidgetSnapshot(snapshot) {
    if (this.engineDepth !== effectiveStockfishDepth()) return;
    if (!snapshot || snapshot.fen !== this.fen && snapshot.fen !== this.ctx.prevFen) return;
    this._remember(snapshot.fen, snapshot, COACH_MIN_REUSE_DEPTH);
  }

  // Called on every Analyze position change. The instant plain-language read is
  // already on screen (renderInstantCoach); this replaces it with the engine's
  // verdict on the move that was JUST PLAYED — never a next-move instruction.
  cancel() {
    window.clearTimeout(this.timer);
    this.timer = null;
    this.token += 1;
    for (const lease of this.leases) lease.release();
    this.leases.clear();
  }

  update(fen, ctx) {
    this.cancel();
    this.fen = fen;
    this.ctx = ctx || {};
    setEngineBestArrow(null); // review mode: the board shows your move, not a hint
    // A saved grade draws its better move at once; the live read fills in the rest.
    setAnalysisBetterArrow(this.enabled && fen ? savedBetterMove(this.ctx) : null);
    if (!fen) return;
    if (!this.enabled && !this.ctx.force) return noteUngraded(this.ctx); // grading off → leave the instant read; Retry says so
    if (activeViewName() !== "analyze") return;
    const hasMove = !!(this.ctx.prevFen && this.ctx.lastUci);
    if (!hasMove) return; // nothing played in → leave the instant read
    if (!isBrowserEngineAvailable()) return noteUngraded(this.ctx); // no engine → leave the instant read
    this._ensureEngine();
    // Holding → steps faster than the coach can read: each move keeps the instant
    // line, and the full read waits until the stepping pauses.
    const now = performance.now();
    const rapid = now - this.lastUpdateAt < COACH_RAPID_STEP_MS;
    this.lastUpdateAt = now;
    // Both reads are one line wide. The position before the move gets its best ALTERNATIVE
    // only when a verdict actually turns on it — see _run.
    const cached = (position) => this.evalCache.get(`${this.engineDepth}|1|${position}`) ||
      savedPositionEvalRead(position, this.engineDepth);
    if (this.ctx.immediate || (!rapid && cached(this.ctx.prevFen) && (localGameOver(fen) || cached(fen)))) {
      void this._run(fen);
      return true; // cached verdict lands before the next browser paint
    }
    this.timer = window.setTimeout(() => this._run(fen), rapid ? COACH_RAPID_SETTLE_MS : 280);
    return false;
  }

  async _run(fen) {
    if (fen !== this.fen) return;
    const ctx = this.ctx;
    const prevFen = ctx.prevFen;
    const token = ++this.token;
    const mover = fen.split(" ")[1] === "b" ? "white" : "black";
    // "Engine review" on a game the user played grades only their own mainline moves;
    // the opponent's get their own read: the threat, the slip to punish, your reply.
    const opponentRead = !isReviewedMove({ mover, selfSide: analysisSelfSide(), mainline: Number.isInteger(ctx.ply) });
    try {
      const c = await (_coachReady || preloadCoach());
      if (token !== this.token || fen !== this.fen || !this.enabled || activeViewName() !== "analyze") return;
      this._ensureEngine();
      // A move that ends the game leaves no position for the
      // engine to search, so the "after" read is synthesized instead.
      const over = localGameOver(fen);
      // Both positions are read one line wide: the top move is all either needs on its
      // own. The second line of the position BEFORE the move (its best alternative) is the
      // one fact a single line can't carry, and only a few verdicts read it — see below.
      const [before, after] = await Promise.all([
        this._eval(prevFen, token, 1),
        over ? null : this._eval(fen, token, 1),
      ]);
      if (token !== this.token || fen !== this.fen) return;
      if (!before || !before.lines.length) return noteUngraded(ctx);
      let top;
      if (over?.kind === "checkmate") {
        top = { cp: null, mate: mover === "white" ? 1 : -1, pvUci: [], pvSan: [] };
      } else if (over) {
        top = { cp: 0, mate: null, pvUci: [], pvSan: [] };
      } else {
        if (!after) return noteUngraded(ctx);
        top = after.lines[0] || {};
      }
      const prevMove = previousAnalysisMove();
      // The best alternative decides only three things: the "only move"/Great wording, and
      // the only_move_gap behind a Brilliant. All three need the played move to BE the
      // engine's top choice — so only that move ever reads the second line. A move with a
      // saved GRADE is skipped even then: Analyze already decided it, and the alternative
      // would only re-word a settled answer, not worth a search of its own.
      const saved = savedMainlineMove(ctx.ply, prevFen, ctx.lastUci, fen);
      const wide = !saved?.classification && before.lines[0].uci === ctx.lastUci ? await this._eval(prevFen, token, 2) : null;
      // The saved grade wins (below), so its best move must too: a shallower live read that
      // still prefers the played move would word "Nbd6 is not the best move. Nbd6 was the move."
      const savedBest = await this._savedBestLine(saved, before, token);
      if (token !== this.token || fen !== this.fen) return;
      const features = c.buildMoveFeatures({
        ply: ctx.ply ?? null,
        moveNumber: Number(prevFen.split(" ")[5]) || null,
        mover,
        uci: ctx.lastUci,
        san: ctx.lastSan,
        prevSan: prevMove ? prevMove.san : null,
        prevUci: prevMove ? prevMove.uci : null,
        prevFenBefore: prevMove ? prevMove.fenBefore : null,
        fenBefore: prevFen,
        fenAfter: fen,
        beforeEval: { lines: savedBest ? [savedBest] : wide && wide.lines.length > 1 ? wide.lines : before.lines },
        afterEval: { cp: top.cp ?? null, mate: top.mate ?? null, pvUci: top.pvUci || [], pvSan: top.pvSan || [] },
      });
      features.opponentRead = opponentRead;
      // The saved grade is authoritative: the board badge, the move list and the review bar
      // show it, so the coach never words a different verdict off its shallower live read.
      if (saved && saved.classification === "great") c.markGreat(features);
      else if (saved) c.applySavedGrade(features, saved.classification);
      else noteTriedGrade(prevFen, ctx.lastUci, features.classification?.code); // the review bar's Retry reads it
      renderCoachProse(c.buildCommentary(features, { selfSide: analysisSelfSide() }));
      if (!opponentRead) offerLiveBetterArrow(features, saved, fen);
      // Read the position's "texture" from Maia's human-move distribution (one obvious
      // move vs. a rich spread) and fold it into the commentary — best-effort and async,
      // reusing the same Maia worker the brilliant check uses.
      this._checkIntuition(features, prevFen, fen, token);
      // A move can only be "brilliant" if the engine loves it but humans wouldn't. If a
      // full-game analysis already ran the complete Maia/Stockfish Brilliant check on THIS
      // exact move and saved its verdict (we're stepping through an analysed mainline), defer
      // to that verdict UNCONDITIONALLY — Analyze searched deeper than this debounced live
      // read, so it is authoritative, and deferring keeps the coach consistent with the saved
      // analysis even when the two disagree on eligibility. It also skips the per-click
      // recompute (a Maia assessment + policy read + a Stockfish eval). Only free exploration
      // (a variation with no saved move) is judged by the live brilliantCandidate gate here.
      if (saved) {
        if (saved.classification === "brilliant") {
          this._showSavedBrilliant(c, features, prevFen, ctx.lastUci, fen, token);
        }
        // Any other saved verdict is authoritative → the base read (already reconciled
        // with the saved Great grade above) stands.
      } else if (features.brilliantCandidate && maiaAnalysisEnabled()) {
        this._checkBrilliant(features, prevFen, ctx.lastUci, fen, token);
      }
    } catch (err) {
      console.warn("Coach: failed to build move commentary", err);
      if (token === this.token && fen === this.fen && activeViewName() === "analyze") { renderInstantCoach(); noteUngraded(ctx); }
    }
  }

  // Maia (a ~human-strength move model) confirms a brilliancy: it rates the move
  // poorly and assigns it a tiny human-probability, yet the engine had it as best.
  // Best-effort and async — Maia may be unavailable (e.g. weights not served), in
  // which case we simply keep the engine read with no brilliancy. Lazily inits Maia
  // on the first candidate; the shared provider caches the model after that.
  async _checkBrilliant(features, prevFen, uci, fen, token) {
    try {
      const c = await (_coachReady || preloadCoach());
      const provider = getSharedMaia3Provider();
      const rating = effectiveMaiaRating();
      // Personalized: "humans wouldn't find it" is judged at the player's own strength
      // (Settings → Playing strength), so a move can be brilliant FOR THEM.
      const a = await provider.moveAssessment({ fen: prevFen, moveUci: uci, rating });
      if (token !== this.token || fen !== this.fen || !a) return;
      // Brilliant has four layers, cheapest-first (see brilliant-assess.js). The cheap
      // ones gate the costly trap_gap (a Maia policy read + a Stockfish eval of the natural
      // move), so we never pay for it on a move a free check already ruled out:
      //   • Unintuitive — a human rarely finds it.
      //   • Reveal — Stockfish's truth sits far above Maia's first-glance read. (Free: both
      //     numbers are already in hand.)
      const hardFind = a.humanProbability <= c.BRILLIANT_MAX_HUMAN_PROB &&
        features.winAfterMover - a.winChanceAfter * 100 >= c.BRILLIANT_MIN_WIN_GAP;
      // Great's critical find, the server's second route: an only move bounds its gaps
      // (free), so it needs no search either — just a moderately unexpected move.
      const only = c.onlyMoveGaps(features, a.naturalUci);
      if (!hardFind && !(only && a.humanProbability <= c.GREAT_MAX_HUMAN_PROB)) return;
      const trapGap = hardFind ? await this._trapGap(features, prevFen, uci, fen, token, a.naturalUci) : only.trapGap;
      if (token !== this.token || fen !== this.fen) return;
      //   • Trap, then Decisive — a hard find that is also the only move (or a sacrifice) is
      //     Brilliant; one that another quiet move would match is Great.
      const grade = c.gradeByMaia(features, {
        maiaHumanProb: a.humanProbability,
        maiaWinAfter: a.winChanceAfter,
        trapGap,
        twoMoveGap: only ? only.twoMoveGap : null,
      });
      const maia = { humanProb: a.humanProbability, winChanceAfter: a.winChanceAfter };
      if (grade === "brilliant") c.markBrilliant(features, maia);
      else if (grade === "great") c.markGreat(features, maia);
      else return;
      noteTriedGrade(prevFen, uci, grade);
      renderCoachProse(c.buildCommentary(features, { selfSide: analysisSelfSide() }));
    } catch (err) {
      console.warn("Coach: Maia brilliancy check unavailable", err);
      /* Maia unavailable → no brilliancy; the engine read stands. */
    }
  }

  // Render the Brilliant verdict a full-game analysis already saved for this move — no
  // recompute. We still fetch ONE cheap Maia move assessment (not the costly trap_gap) so the
  // prose can name how rarely a human finds it; if Maia is unavailable the star still shows,
  // just without that grounding detail. The verdict itself comes from Analyze, so the live
  // coach never disagrees with the saved analysis on a mainline move.
  async _showSavedBrilliant(c, features, prevFen, uci, fen, token) {
    // The saved verdict is authoritative and already says Brilliant, so commit the star to the
    // screen NOW — don't make the user stare at the base "Best" read while Maia loads. (On a
    // direct jump to a brilliant ply there's no warm cache; awaiting Maia FIRST meant Best
    // showed first, and if the user jumped on before it answered, the token invalidated and the
    // star never appeared at all.) We're called synchronously from _run right after the base
    // render, so the token is still current here; guard anyway for safety.
    if (token !== this.token || fen !== this.fen) return;
    c.markBrilliant(features, null);
    renderCoachProse(c.buildCommentary(features, { selfSide: analysisSelfSide() }));
    // Then enrich — non-blocking — with how rarely a human finds it. This is a cosmetic detail
    // on top of an already-shown Brilliant; a re-render only if the user is still on this move
    // when Maia answers. Analysis-layer Maia off (or unavailable) → the star
    // simply stays without the rarity grounding.
    if (!maiaAnalysisEnabled()) return;
    try {
      const provider = getSharedMaia3Provider();
      const a = await provider.moveAssessment({ fen: prevFen, moveUci: uci, rating: effectiveMaiaRating() });
      if (!a || token !== this.token || fen !== this.fen) return;
      c.markBrilliant(features, { humanProb: a.humanProbability, winChanceAfter: a.winChanceAfter });
      renderCoachProse(c.buildCommentary(features, { selfSide: analysisSelfSide() }));
    } catch (_) {
      /* Maia unavailable → brilliant read with no rarity detail */
    }
  }

  // trap_gap = sf_truth(played) − sf_truth(the move Maia thinks a human would naturally
  // play), mover POV (0..1) — the third brilliant layer. Asks Maia for the top-policy
  // move, then runs Stockfish on the position it leads to. Returns null when Maia has no
  // policy or the natural move can't be evaluated (→ not flagged, failing closed like the
  // server); 0 when the natural move IS the played one (no trap to avoid).
  async _trapGap(features, prevFen, playedUci, fen, token, naturalUci) {
    const c = await (_coachReady || preloadCoach());
    if (!naturalUci) return null;
    if (naturalUci.toLowerCase() === String(playedUci).toLowerCase()) return 0;
    let humanFen;
    try {
      humanFen = localBoardAfterMove(prevFen, naturalUci).move.fen_after;
    } catch (_) {
      return null; // illegal/unparseable natural move → trap un-evaluable
    }
    // Only the top line is read here, so ask for one: a wider search would cost the
    // user a slower Brilliant verdict for a score it never looks at.
    const read = await this._eval(humanFen, token, 1);
    if (token !== this.token || fen !== this.fen || !read || !read.lines.length) return null;
    const line = read.lines[0];
    const humanWc = c.moverWinChanceAfter({ cp: line.cp ?? null, mate: line.mate ?? null }, features.mover);
    return features.winAfterMover / 100 - humanWc;
  }

  // Fold Maia's view of the position's TEXTURE into the read: its human-move distribution
  // over the position before the move says whether one move was obvious (a recapture) or
  // many looked reasonable (a sharp middlegame). Crossed with the move's quality, that's
  // what lets the coach call an error in an obvious spot a slip, and an error in a rich
  // one a hard choice. Best-effort and async — analysis-layer Maia OFF (or
  // unavailable) leaves the engine read standing with no texture note. One Maia
  // forward per move, reusing the shared
  // worker (the model is loaded once and cached), so it rides the existing budget.
  async _checkIntuition(features, prevFen, fen, token) {
    if (!maiaAnalysisEnabled()) return;
    try {
      const read = await (await analysisStore()).maiaRead(prevFen, effectiveMaiaRating());
      if (token !== this.token || fen !== this.fen || !read) return;
      paintMaiaCoachFromRead(prevFen, read, { playedUci: features.uci, bestUci: features.bestUci });
    } catch (err) {
      console.warn("Coach: Maia intuition read unavailable", err);
    }
  }

  // Run (or reuse a cached) engine read of `fen`, White-POV. `lines` is how many lines the
  // caller reads: 2 for the position before a move that needs its best ALTERNATIVE to
  // decide "only move" / Brilliant, 1 everywhere else — including that same position when
  // the played move isn't the top choice. The Engine card searches exactly the lines it
  // shows, so its snapshot only ever answers a 1-line need.
  async _eval(fen, token, lines = 1) {
    if (!fen) return null;
    const cacheKey = `${this.engineDepth}|${lines}|${fen}`;
    const cached = this.evalCache.get(cacheKey);
    if (cached) return cached;
    const saved = lines <= 1 ? savedPositionEvalRead(fen, this.engineDepth) : null;
    if (saved) {
      this.evalCache.set(cacheKey, saved);
      return saved;
    }
    const store = await analysisStore();
    // Two tries: a worker that dies mid-search gets one fresh lane before the coach gives up.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (token !== this.token) return null;
      const lease = store.acquire(fen, { depth: this.engineDepth, multipv: lines });
      this.leases.add(lease);
      // No wall-clock deadline: a busy machine is slower, not wrong. Only a newer move
      // (cancel releases the lease, resolving null) or an engine failure ends the wait.
      // An interrupted search keeps its depth in the store, so stepping back is instant.
      const snap = await lease.until(
        (s) => s.pvs?.length >= lines && s.pvs[0]?.pv_uci?.length && (s.running === false || s.current_depth >= 14),
      );
      this.leases.delete(lease);
      lease.release();
      if (token !== this.token || !snap) return null;
      if (!snap.error) return this._remember(fen, snap, 0);
    }
    return null;
  }

  // The saved best move as a before-line, when the saved run graded the move an error and
  // named a better one the live read does not lead with: the line is that move, then the
  // read of the position it reaches (White-POV like every coach read).
  async _savedBestLine(saved, before, token) {
    const best = saved && SAVED_ERROR_GRADES.has(saved.classification) ? saved.best_move_uci : null;
    if (!best || before.lines[0]?.uci === best) return null;
    let move;
    try {
      move = localBoardAfterMove(saved.fen_before, best).move;
    } catch (_) {
      return null;
    }
    const read = await this._eval(move.fen_after, token, 1);
    const top = read && read.lines[0];
    if (!top) return null;
    return {
      uci: best, san: move.san, cp: top.cp, mate: top.mate,
      pvUci: [best, ...(top.pvUci || [])], pvSan: [move.san, ...(top.pvSan || [])],
    };
  }

  // Cache a snapshot of `fen` (if it is for that position and deep enough) as a
  // coach read; returns the read or null. It is filed under every read width it can
  // answer, so the deep 1-line snapshot the Engine card produces still serves a 1-line
  // after-read without ever standing in for the 2-line alternative read.
  _remember(fen, snap, minDepth) {
    if (!snap || snap.fen !== fen || (snap.current_depth || 0) < minDepth) return null;
    const lines = (snap.pvs || [])
      .filter((pv) => pv.pv_uci && pv.pv_uci.length)
      .map((pv) => {
        // A live snapshot carries UCI only; this read is kept and reused, so convert once.
        const sans = pvSan(fen, pv);
        return {
          uci: pv.pv_uci[0],
          san: sans[0] || pv.pv_uci[0],
          cp: pv.score_cp ?? null,
          mate: pv.mate_in ?? null,
          pvUci: pv.pv_uci.slice(),
          pvSan: sans.slice(),
        };
      });
    if (!lines.length) return null;
    const result = { fen, depth: snap.current_depth || 0, lines };
    for (let need = lines.length; need >= 1; need -= 1) {
      const key = `${this.engineDepth}|${need}|${fen}`;
      const existing = this.evalCache.get(key);
      if (!existing || existing.depth <= result.depth) this.evalCache.set(key, result);
    }
    if (this.evalCache.size > 50) this.evalCache.delete(this.evalCache.keys().next().value);
    return result;
  }
}

// Created by createAnalyzeSession, once the app state it reads is bound.
let positionCoach = null;
// The selection entry points, created by controllers/analyze-selection.js (see
// createAnalyzeSession). Module-level so the session's own functions can call them.
let analysisTreeNav, onAnalysisBoardMove, selectAnalysisNode, selectAnalysisNodePath,
  selectedNodePath, showAnalysisPly;

const COACH_TONES = ["good", "warn", "danger", "info", "brilliant"];

// A grade (the saved analysis' classification or the live read's code) as the move
// list's colour group, for the coach's left rule.
const COACH_QUALITY_GROUP = {
  brilliant: "brilliant",
  great: "great",
  best: "good",
  excellent: "good",
  good: "good",
  book: "good",
  forced: "good",
  inaccuracy: "inaccuracy",
  mistake: "mistake",
  blunder: "blunder",
  missed_win: "missed",
  missed_tactic: "missed",
};

// Grades whose better move is drawn on the Analyze board.
const BETTER_ARROW_GRADES = new Set(["inaccuracy", "mistake", "blunder", "missed_win", "missed_tactic"]);

// The better move a saved analysis already names for an error the user made, so the
// arrow lands with the badge instead of waiting for the engine.
function savedBetterMove(ctx) {
  if (!ctx || !ctx.prevFen || !ctx.lastUci || !ctx.fen) return null;
  const mover = ctx.fen.split(" ")[1] === "b" ? "white" : "black";
  if (!isReviewedMove({ mover, selfSide: analysisSelfSide(), mainline: Number.isInteger(ctx.ply) })) return null;
  const saved = savedMainlineMove(ctx.ply, ctx.prevFen, ctx.lastUci, ctx.fen);
  if (!saved || !BETTER_ARROW_GRADES.has(String(saved.classification || "").toLowerCase())) return null;
  const ev = analysisState.analysis && analysisState.analysis.position_evals && analysisState.analysis.position_evals[ctx.prevFen];
  const best = ev && (ev.best_move_uci || (Array.isArray(ev.pv) ? ev.pv[0] : null));
  return best && best !== ctx.lastUci ? best : null;
}

// Draw (or clear) the better-move arrow on the Analyze board; with ``fen``, only while
// the board still shows that position.
function setAnalysisBetterArrow(uci, fen = null) {
  const board = boards.analysis;
  if (!board?.setBetterArrow || (uci && fen && board.fen !== fen)) return;
  board.setBetterArrow(uci && pref("bestArrow") && !document.getElementById("view-analyze")?.hasAttribute("data-review-replay") ? uci : null);
}

// The live read's better move, when no saved one is drawn yet and the move (by its saved
// grade first) is an error.
function offerLiveBetterArrow(features, saved, fen) {
  if (boards.analysis?.betterArrow || !features.bestUci || features.isBest) return;
  const grade = (saved && saved.classification) || features.classification?.code;
  if (BETTER_ARROW_GRADES.has(String(grade || "").toLowerCase())) setAnalysisBetterArrow(features.bestUci, fen);
}

// The saved whole-game verdict on the move the coach is reading, when it has one.
function savedCoachQuality(ctx) {
  if (!ctx || !ctx.prevFen || !ctx.lastUci) return null;
  const saved = savedMainlineMove(ctx.ply, ctx.prevFen, ctx.lastUci, ctx.fen);
  return saved ? saved.classification || null : null;
}

// The Coach speaks in one short paragraph. Set its text + tone (subtle colour); the
// left rule takes the move's grade when there is one. A new sentence ends the peek
// the last one was showing: its token is about to be replaced under the pointer.
function setCoachProse(text, tone = "info", state = "instant", quality = null) {
  const el = document.getElementById("coach-prose");
  if (!el) return;
  clearPeek(el);
  el.innerHTML = moveTextHtml(text || "", analysisTextContext());
  el.dataset.state = state;
  el.dataset.quality = COACH_QUALITY_GROUP[String(quality || "").toLowerCase()] || "";
  for (const t of COACH_TONES) el.classList.toggle(`is-${t}`, t === tone);
}

// The move before the current Analyze node (lets the coach tell a recapture from a
// fresh capture). null at the root or one move in.
function previousAnalysisMove() {
  const tree = analysisState.analysisTree;
  const node = tree && tree.byId ? tree.byId.get(analysisState.analysisCurrentNodeId || "root") : null;
  const parent = node && node.parent;
  if (!parent || !parent.uci) return null;
  return { san: parent.san, uci: parent.uci, fenBefore: parent.fenBefore };
}

// Render the engine's read of the move just played, in the coach's own voice.
function renderCoachProse(c) {
  if (!c) return;
  // A saved verdict outranks the live read's grade, so the rule matches the move list.
  const saved = savedCoachQuality(positionCoach.ctx);
  setCoachProse(c.prose, c.tone, "engine", saved || c.quality);
  // A move with no saved grade (a variation, an unanalysed game) takes the live grade's
  // badge, as long as the board still shows that move.
  const ctx = positionCoach.ctx || {};
  const board = boards.analysis;
  const glyph = saved ? "" : classBadgeSymbol(c.quality);
  if (glyph && ctx.lastUci && board && board.fen === ctx.fen && board.lastMove === ctx.lastUci) {
    board.setMoveBadge(ctx.lastUci.slice(2, 4), c.quality, glyph);
  }
}

function paintPhaseChip(phase, label) {
  const el = document.getElementById("coach-phase");
  if (!el) return;
  if (!phase) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.dataset.phase = phase;
  el.textContent = label || phase;
  // The chip yields its width to the coach's actions on a narrow panel, so the
  // whole word is the tooltip.
  el.title = el.textContent;
}

// What players at this level pick in the position the move was played from (Maia):
// one pill per move, filled to its share, the played move outlined, the engine's
// choice ticked. A pill plays its move from that position as a variation.
function paintMaiaCoachLine(model) {
  const el = document.getElementById("coach-maia");
  if (!el) return;
  const picks = (model && model.picks) || [];
  if (!picks.length) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const rating = effectiveMaiaRating();
  const who = Number.isFinite(rating) ? `players around ${rating}` : "players";
  const pct = (p) => (p.pct < 1 ? "<1%" : `${Math.round(p.pct)}%`);
  el.hidden = false;
  el.title = `How ${who} choose here (Maia 3)`;
  el.innerHTML =
    html`<span class="hp-label">Humans</span>${picks
      .map((p) => {
        const notes = [p.played ? "played" : "", p.best ? "engine's choice" : ""].filter(Boolean).join(", ");
        return (
          html`<button type="button" class="hp${p.played ? " is-played" : ""}${p.best ? " is-best" : ""}" data-uci="${p.uci}" title="${`${p.san}: ${pct(p)} of ${who}${notes ? ` (${notes})` : ""}`}"><b>${p.san}</b><span class="hp-pct">${pct(p)}</span></button>`
        );
      })}`;
  paintPhaseChip(model.phase, model.title);
}

// Play a human pick from the position before the current move (a variation, or the
// existing continuation when it is the move that was played).
async function playHumanPick(uci) {
  const tree = analysisState.analysisTree;
  const node = tree && tree.byId ? tree.byId.get(analysisState.analysisCurrentNodeId || "root") : null;
  if (node?.parent) await playMoveAt(node.parent.id, uci);
}

async function playAnalysisLine(line, ply) {
  const tree = analysisState.analysisTree;
  if (!tree?.byId || !line?.plies?.length || !ply) return;
  const samePos = (a, b) => !!a && !!b && a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");
  const cur = tree.byId.get(analysisState.analysisCurrentNodeId || "root");
  const candidates = [cur?.parent, cur, ...tree.byId.values()].filter(Boolean);
  const start = candidates.find((n) => samePos(n.fenAfter, line.baseFen));
  if (!start) return;
  await selectAnalysisNode(start.id);
  for (let i = 0; i < Math.min(ply, line.plies.length); i += 1) {
    const step = line.plies[i];
    if (!step?.uci) break;
    await onAnalysisBoardMove(step.uci, step.fenBefore);
  }
}

// Play `uci` from the tree node `nodeId`: the existing move there, or a new branch.
async function playMoveAt(nodeId, uci) {
  const from = analysisState.analysisTree?.byId?.get(nodeId);
  if (!from || !uci) return;
  await selectAnalysisNode(from.id);
  await onAnalysisBoardMove(uci, from.fenAfter);
}

function monotonicPhaseForCurrentNode(gamePhaseFn) {
  const tree = analysisState.analysisTree;
  const nodeId = analysisState.analysisCurrentNodeId;
  if (!tree?.byId || !nodeId || typeof gamePhaseFn !== "function") return null;
  const order = ["opening", "middlegame", "endgame"];
  const chain = [];
  let cur = tree.byId.get(nodeId);
  while (cur) {
    chain.push(cur);
    cur = cur.parentId ? tree.byId.get(cur.parentId) : null;
  }
  let at = 0;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const f = chain[i].fenAfter;
    if (!f) continue;
    const idx = order.indexOf(gamePhaseFn(f));
    if (idx > at) at = idx;
  }
  return order[at];
}

function paintPhaseFromFen(fen) {
  if (!fen) return;
  const ctx = analysisState.explainContext;
  loadPhaseCoach()
    .then((m) => {
      if (analysisState.explainContext !== ctx || activeViewName() !== "analyze") return;
      const phase = monotonicPhaseForCurrentNode(m.gamePhase) || undefined;
      const model = m.buildPhaseCoach({ fen, phase, predictions: [] });
      paintPhaseChip(model.phase, model.title);
    })
    .catch(() => {});
}

function paintMaiaCoachFromRead(fen, read, extra = {}) {
  loadPhaseCoach()
    .then((m) => {
      const phase = typeof monotonicPhaseForCurrentNode === "function"
        ? monotonicPhaseForCurrentNode(m.gamePhase) || undefined
        : undefined;
      m.paintAnalysisCoach({
        fen,
        phase,
        predictions: read?.predictions,
        rating: effectiveMaiaRating(),
        ...extra,
      }, analysisState.explainContext, paintMaiaCoachLine);
    })
    .catch(() => {});
}

// Drive the coach from one position-change call: show an instant plain-language read
// immediately, then let the engine replace it with a graded verdict.
function refreshAnalysisExplain(ctx) {
  analysisState.explainContext = ctx || {};
  const cached = positionCoach.update(ctx ? ctx.fen : null, ctx || {});
  if (cached) {
    paintPhaseFromFen(ctx.prevFen);
    paintMaiaCoachLine(null);
  } else renderInstantCoach();
  updateBookline().catch(() => { /* book read is best-effort */ });
}

// Instant, engine-free sentence: what the last move did, or whose move it is. This is
// the placeholder the engine commentary upgrades a beat later.
function renderInstantCoach() {
  const ctx = analysisState.explainContext || {};
  const fen = ctx.fen || analysisState.analysisBoardFen || START_FEN;
  const turn = fen.split(" ")[1] === "b" ? "black" : "white";
  if (ctx.prevFen && ctx.lastSan) {
    paintPhaseFromFen(ctx.prevFen || fen);
    // The Maia note belongs to the previous move until this move's read lands.
    paintMaiaCoachLine(null);
    const mover = turn === "white" ? "Black" : "White"; // the side that just moved
    const did = describeMove(ctx.prevFen, ctx.lastUci, ctx.lastSan);
    setCoachProse(did ? `${mover} ${did}.` : `${mover} plays ${ctx.lastSan}.`, "info", "instant", savedCoachQuality(ctx));
  } else {
    paintPhaseChip(null);
    paintMaiaCoachLine(null);
    // A finished whole-game analysis on the start position: summarise the game instead
    // of the empty-board invitation.
    const summary = hasClassifiedMoves(analysisState.analysis)
      ? buildGameSummary({ moves: analysisState.analysis.moves, selfSide: analysisSelfSide() })
      : null;
    // A game is on the board but its review hasn't landed yet: the coach has nothing
    // to grade, and "make a move" would invite one in a game the user is reviewing.
    const loaded = analysisState.analysis?.moves?.length > 0;
    setCoachProse(
      summary?.text || (loaded ? "Reading the game…" : "Make a move and I'll tell you what I think."),
      "info",
    );
    const turn = summary?.turningPoint;
    if (turn) {
      const prose = document.getElementById("coach-prose");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "coach-bookaction";
      // The move peeks on hover like every move the coach names; the button jumps.
      const move = analysisState.analysis.moves.find((m) => Number(m.ply) === turn.ply);
      button.innerHTML = html`Turning point ${move?.fen_before && move.uci ? moveTokenHtml(move.fen_before, [move.uci], 0, turn.label, { focusable: false }) : turn.label}`;
      button.addEventListener("click", () => void showAnalysisPly(turn.ply).catch(() => {}));
      prose?.append(" ", button);
    }
  }
}

async function runAnalysis(options = {}) {
  const importMode = options.mode === "multi" ? "multi" : "single";
  const selectIndex = options.selectIndex ?? (importMode === "multi" ? null : 0);
  if (!isBrowserEngineAvailable()) {
    setStatusError(BROWSER_ENGINE_UNAVAILABLE);
    return;
  }
  // A picker switch names a game inside the batch that is already on screen: the
  // box holds one game now, so the POST carries the paste the picker's list came
  // from. Everything else analyzes what the box holds.
  const batchPgn = options.fromBatch ? analysisState.analysisMultiPgn : null;
  const pgn = (batchPgn || document.getElementById("pgn-input").value).trim();
  if (!pgn) {
    setStatus("Paste PGN before analyzing");
    return;
  }
  const analysisOwnerId = currentOwnerId();
  if (notices.queueJob("Review", () => {
    const source = options.fromBatch ? analysisState.analysisMultiPgn : document.getElementById("pgn-input").value;
    if (analysisOwnerId === currentOwnerId() && source?.trim() === pgn) return runAnalysis(options);
  })) return;
  const seq = invalidateAnalysisSource();
  // Keep the batch this run belongs to (a picker switch re-posts it): the
  // invalidation above dropped it because a new source normally ends it.
  analysisState.analysisMultiPgn = batchPgn || (importMode === "multi" ? pgn : null);
  // Keep the game on screen while the engine works: (re)load the source into the move
  // list instead of hiding it behind the "Play on the board" placeholder. Only a source
  // that won't parse here (e.g. a multi-game paste) falls back to hiding the old list.
  analysisState.analysisSourcePgn = null;
  // A picker switch names a game inside a paste that is not one game: the selected
  // game's text arrives with `prepare`, and loading the paste first would only show
  // the other games' moves for the duration of the run.
  const listed = batchPgn
    ? false
    : await loadPgnIntoAnalyze(pgn, { goToEnd: false, quiet: true, sourceSeq: seq }).catch(() => false);
  if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) return;
  // A batch switch keeps the game already on screen (box, list and board all still
  // name it) until `prepare` names the selected one.
  if (!listed && !batchPgn) hideAnalysisResults();
  if (listed && options.initialPly > 0) {
    await showAnalysisPly(options.initialPly);
    if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) return;
  }
  analysisState.analysisBusy = true;
  let batchNext = false;
  let activeSummary;
  // Lifecycle origin for the timing marks below (click → stockfish/maia starts).
  const tAnalyze = engineLifecycleMark("analyze-click");

  let cancelled = false;
  // F-04: when the device refuses the checkpoint, the retry copy is built from
  // these (declared out here so the catch block can reach them).
  let inMemoryCheckpoint = null;
  let completedCheckpoint = null;
  let started = false;
  const current = () => seq === analysisRecallSeq && analysisOwnerId === currentOwnerId();
  const jobId = `browser-analysis-${Date.now()}`;
  try {
    let prep;
    try {
      prep = await prepareReview({ pgn, mode: importMode, select_index: selectIndex },
        analysisOwnerId, effectiveStockfishDepth(), postJson, isAuthError);
    } catch (prepError) {
      if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) return;
      // F-04: single mode refuses multi-game pastes BEFORE storing anything:
      // they are reviewed as a batch, with its game picker.
      if (importMode === "single" && prepError.status === 400 && /games in the PGN/i.test(prepError.message || "")) {
        batchNext = true;
        return;
      }
      throw prepError;
    }
    if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) return;
    const summary = prep.import_summary;
    activeSummary = summary;
    const batch = summary?.total_games > 1;
    const selected = summary.games[summary.selected_index];
    const queue = [selected];
    if (batch && !options.fromBatch) {
      queue.push(...summary.games.filter((g) => g !== selected && g.status !== "failed"));
    }
    renderImportPicker(summary, importMode);
    async function reviewOne(prep, game, visibleGame) {
      let engineRun = null;
      let endPass = null;
      try {
        const gamePgn = prep.pgn;
        if (typeof gamePgn !== "string" || !gamePgn.trim()) throw new Error("Missing game PGN");
        const positions = prep.positions || [];
        if (!positions.length) throw new Error("No positions to analyze");
        if (visibleGame && batch) {
          const input = document.getElementById("pgn-input");
          if (input) input.value = gamePgn;
          await loadPgnIntoAnalyze(gamePgn, { goToEnd: false, quiet: true, sourceSeq: seq });
          if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) return;
        }

        const { archive, savedReads } = startReviewArchive(prep, {
          pgn, mode: importMode, select_index: selectIndex,
        }, analysisOwnerId, () => !cancelled && analysisOwnerId === currentOwnerId(), postJson, api, analysisState.analysis);
        const timings = {};
        const timed = async (phase, fn) => {
          const start = performance.now();
          try {
            return await fn();
          } finally {
            timings[`${phase}_ms`] = Math.round((timings[`${phase}_ms`] || 0) + (performance.now() - start));
          }
        };

        if (!started) notices.startJob({
          id: jobId,
          title: "Stockfish",
          message: `0/${positions.length}`,
          tab: "analyze",
          // Docked in the Analyze panel (above the eval card) rather than floating
          // bottom-right, where it covered the right half of the eval graph.
          dock: document.getElementById("analysis-job-dock"),
          total: positions.length,
          onCancel: () => {
            cancelled = true;
          },
        });
        started = true;
        await readyIfCached();
        engineRun = createEngineAnalysisRun();

        // Start the shared Maia init (worker spawn + weight fetch + ORT session) NOW,
        // in parallel with the Stockfish pass below — but only when this run can
        // actually use Maia signals. The Stockfish, classification and inference
        // algorithms are untouched; the Maia phase still awaits the same shared
        // ready promise, so inference simply finds a warm provider more often.
        const wantsMaia =
          maiaAnalysisEnabled() &&
          Array.isArray(prep.moves) &&
          prep.moves.length > 0;
        // A phone holds the Stockfish heap or Maia's init, not both: the OS kills the
        // tab past its limit, and Detect only ever measured Stockfish. There Maia starts
        // once the pass has closed its workers.
        const handheld = wantsMaia && isHandheld(globalThis.navigator ?? {});
        const overlapMaia = wantsMaia && !handheld;
        // Null-safe: warmup() only rejects on init failure, which the Maia phase
        // below retries through predictions(), exactly as before.
        let maiaReady = overlapMaia ? getSharedMaia3Provider().warmup() : null;
        if (overlapMaia) engineLifecycleMark("analyze-maia-init-start", tAnalyze);
        engineLifecycleMark("analyze-stockfish-start", tAnalyze);
        // Dedicated full-speed workers; positions the store already answers at this depth
        // are reused, and each result is published for the Engine panel and the Coach.
        const store = await timed("load", analysisStore);
        // Keep the card on the game's saved reads through Maia and save/render too.
        // Each search batch has its own pass, but ending one must not reboot the live
        // engine beside Maia or leave that heap resident while checkpointing.
        endPass = store.passStart();
        const live = !visibleGame ? () => {} : (await ensureAnalyzeView()).liveEvalChart(positions, prep.moves, () => seq === analysisRecallSeq);
        // Every job update also drives the live graph's animation for that phase.
        const job = (update) => {
          live.phase?.(update.phase, update.current, update.total);
          notices.updateJob(batch ? { ...update, title: `${game.index + 1}/${summary.total_games} · ${update.title}` } : update);
        };
        // The Maia pass streams alongside Stockfish: every finished eval goes to the assessor,
        // which assesses a move as soon as both of its positions are known, so most of the Maia
        // work is done by the time the last Stockfish search lands (off a phone).
        const shouldCancel = () => cancelled || !current();
        let assessor = null;
        const pendingEvals = [];
        const startAssessor = () => (_coachReady || preloadCoach())
          .then((c) => {
            assessor = c.createBrilliantAssessor({
              moves: prep.moves,
              depth: prep.depth,
              rating: effectiveMaiaRating(),
              provider: getSharedMaia3Provider(),
              // Its searches run beside the resident Maia session: a phone keeps them to one heap.
              analyzeFn: (o) => store.analyzeGame({ ...o, engineRun, ...(handheld ? { concurrency: 1 } : {}) }),
              shouldCancel,
              onPhase: ({ phase: sub, detail }) => {
                timings[`maia_${sub}`] = detail || 1;
                engineLifecycleMark(`analyze-${sub}`, tAnalyze);
              },
              onProgress: (done, total) =>
                job({ current: done, total, phase: "maia-inference", title: "Maia", message: `${done}/${total}` }),
              onTrapProgress: (done, total) =>
                job({ current: done, total, phase: "maia-traps", title: "Traps", message: `${done}/${total}` }),
            });
            for (const [fen, ev] of pendingEvals.splice(0)) assessor.push(fen, ev);
            return assessor;
          })
          .catch(() => null);
        let assessorReady = overlapMaia ? startAssessor() : null;
        const evals = await timed("stockfish", () => store.analyzeGame({
          engineRun, saved: savedReads,
          positions,
          depth: prep.depth,
          onResult: (fen, ev) => {
            live(fen, ev);
            if (assessor) assessor.push(fen, ev);
            else if (wantsMaia) pendingEvals.push([fen, ev]);
          },
          onProgress: (done, total) => job({ current: done, total, phase: "stockfish",
            title: "Stockfish", message: `${done}/${total}` }),
          shouldCancel,
        }));
        if (wantsMaia && !overlapMaia) engineRun.closePool?.();
        engineLifecycleMark("analyze-stockfish-done", tAnalyze);
        if (wantsMaia && !overlapMaia) {
          maiaReady = getSharedMaia3Provider().warmup();
          engineLifecycleMark("analyze-maia-init-start", tAnalyze);
          assessorReady = startAssessor();
        }
        if (wantsMaia && maiaReady && typeof maiaReady.then === "function") {
          live.phase?.("maia-load");
          try {
            await maiaReady;
            engineLifecycleMark("analyze-maia-ready", tAnalyze);
          } catch (_) { /* init failure surfaces in the Maia phase, as before */ }
        }

        // Browser Maia pass for local Brilliant and Great detection. Skipped entirely
        // when Maia analysis is OFF — Stockfish classification runs either way.
        // Maia's ~46 MB model downloads once (then cached) when the pass runs;
        // progress shows in the toast. Any failure (no weights / inference error)
        // leaves the base grades intact. Init and most of the inference already ran alongside
        // Stockfish above (the streaming assessor); this phase drains the rest and
        // runs the trap / gap batches on the same shared worker.
        let maiaAssessments = [];
        if (wantsMaia) {
          engineLifecycleMark("analyze-maia-phase-start", tAnalyze);
          try {
            const provider = getSharedMaia3Provider();
            const unsubscribeProgress = provider.subscribeInitProgress(({ phase, loaded, total }) => {
              // Cached weights still need an ORT session rebuild (the slow part): say
              // so, rather than leave a stale download figure up.
              const message = phase === "download"
                ? `${total ? Math.min(100, Math.round((loaded / total) * 100)) : 0}%`
                : { cache: "Loading", verify: "Starting", session: "Starting" }[phase];
              if (message) job({ current: 0, total: 1, phase: "maia-load", title: "Maia", message });
            });
            try {
              const ready = await timed("maia-load", () => assessorReady);
              if (!ready) throw new Error("Coach bundle unavailable");
              maiaAssessments = await timed("maia-inference", () => ready.finish(evals));
            } finally {
              unsubscribeProgress();
            }
          } catch (brilliantErr) {
            if (brilliantErr && brilliantErr.cancelled) throw brilliantErr;
            maiaAssessments = [];
          }
        }

        // Final cancellation checkpoint: even if eval/Maia work completed, a Stop that arrived
        // during it must prevent persistence. save is the write — don't post past a Stop.
        if (engineRun.error) throw engineRun.error;
        const runEngineId = engineIdentity(engineRun.profile().net);
        if (shouldCancel()) {
          const err = new Error("Analysis stopped");
          err.cancelled = true;
          throw err;
        }

        if (!batch) notices.lockJob();
        job({
          current: positions.length,
          total: positions.length,
          phase: "classifying",
          title: "Grading",
          message: "Moves",
        });
        const payload = await timed("classify", () => reviewGame(prep, evals, maiaAssessments, runEngineId,
          wantsMaia ? effectiveMaiaRating() : null));
        if (analysisOwnerId !== currentOwnerId()) throw Object.assign(new Error("Account changed"), { cancelled: true });
        let saveError = null;
        let saving;
        if (analysisOwnerId) {
          const checkpoint = {
            gameId: prep.game_id || crypto.randomUUID(), needsImport: !prep.game_id,
            requestId: crypto.randomUUID(), savedAt: Date.now(), ownerId: analysisOwnerId,
            engine: runEngineId, depth: prep.depth, positions, evals: [...evals.entries()], pgn: gamePgn,
            grades: payload.moves.map(({ uci, classification, generated_comment }) => ({ uci, classification, generated_comment })),
            maia: payload.quality.maia,
          };
          payload.reviewRequestId = checkpoint.requestId;
          completedCheckpoint = checkpoint;
          engineLifecycleMark("analyze-checkpoint-start", tAnalyze);
          const stored = await saveCheckpoint(checkpoint);
          engineLifecycleMark("analyze-checkpoint-done", tAnalyze);
          if (!stored) inMemoryCheckpoint = { ...checkpoint, inMemoryOnly: true };
          if (analysisOwnerId !== currentOwnerId()) throw Object.assign(new Error("Account changed"), { cancelled: true });
          notices.updateJob({ current: positions.length, total: positions.length, phase: "saving", title: "Saving", message: "Report" });
          engineLifecycleMark("analyze-save-start", tAnalyze);
          // Draw the local result while the archive is in flight. Handle a rejection
          // immediately even if rendering or a source change ends this run early.
          saving = timed("save", async () => {
            if (checkpoint.needsImport) {
              const error = await archive;
              if (error) throw error;
              if (!prep.game_id) throw new Error("Game not uploaded");
              payload.game_id = prep.game_id;
            }
            if (!current() || cancelled) throw new Error("Analysis stopped");
            await postJson("/api/analyze/save", {
              game_id: prep.game_id, request_id: checkpoint.requestId, engine: runEngineId, depth: prep.depth,
              positions: classifyPositions(positions, evals), grades: checkpoint.grades, maia: checkpoint.maia,
            });
            engineLifecycleMark("analyze-save-response", tAnalyze);
            await finishAnalyzeCheckpoint(inMemoryCheckpoint || checkpoint);
            if (analysisOwnerId === currentOwnerId()) refreshAnalysisHistoryIfOpen();
          }).catch(error => { saveError = error; });
        }
        const complete = async (current = false) => {
          await saving;
          if (analysisOwnerId !== currentOwnerId()) {
            notices.cancelJob("Account changed");
            return false;
          }
          if (saveError) {
            analysisState.analysisUnsavedCheckpoint = inMemoryCheckpoint;
            showAnalysisRetrySave(inMemoryCheckpoint || completedCheckpoint, saveError.message);
          }
          const visible = current && seq === analysisRecallSeq;
          if (batch) {
            game.review = saveError ? "unsaved" : "ready";
            if (summary.local || saveError) game.result = { ...payload, pgn: gamePgn };
            return visible;
          }
          notices.completeJob({
            title: saveError ? "Report not saved" : visible || !analysisOwnerId ? "Analysis ready" : "Analysis saved",
            message: `${payload.moves.length} plies classified`,
            onClick: visible ? () => switchView("analyze") : null,
          });
          return visible;
        };
        if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) {
          await complete();
          return;
        }
        if (!visibleGame) return complete();
        // The loaded tree also holds lines explored while the engine was working.
        // Replace its mainline grades, keeping those branches and the current move.
        const userSelectedPath = selectedNodePath();
        // Nothing chosen on the board: open on the first key move, where the review starts.
        const nodePath = (!userSelectedPath || userSelectedPath === ANALYSIS_ROOT_PATH) && payload.moves?.length
          ? null
          : (userSelectedPath || ANALYSIS_ROOT_PATH);
        analysisState.analysis = Object.assign(payload, { pgn: gamePgn });
        analysisState.analysisTree = analysisState.liveGrades = null;
        engineLifecycleMark("analyze-render-start", tAnalyze);
        await timed("render", () => renderAnalysis(payload, { sourceSeq: seq }));
        if (seq !== analysisRecallSeq || analysisOwnerId !== currentOwnerId()) {
          await complete();
          return;
        }
        if (nodePath) {
          await selectAnalysisNodePath(nodePath);
        } else {
          await showAnalysisPly((await ensureAnalyzeView()).firstKeyPly() ?? payload.moves.length);
        }
        if (seq === analysisRecallSeq && analysisOwnerId === currentOwnerId()) {
          analysisState.analysisSourcePgn = gamePgn;
          revealAnalysisResults();
        }
        if (!await complete(true)) return;
        console.debug("[analyze-timings]", timings);
        // The docked job toast goes with the Analyze panel; a run that finishes
        // after the user left gets a card in the stack instead.
        if (!batch && activeViewName() !== "analyze") {
          notices.show(`${payload.moves.length} plies classified`, {
            tone: "success",
            title: "Analysis ready",
            duration: 10000,
            actions: [{ label: "Open", primary: true, onClick: () => switchView("analyze") }],
          });
        }
        // The source has done its job — fold it away so the report gets the room.
        const pgnDrawer = document.getElementById("pgn-drawer");
        if (pgnDrawer) pgnDrawer.open = false;
      } finally {
        endPass?.();
        engineRun?.done();
      }
    }

    for (const game of queue) {
      if (!current() || cancelled) break;
      inMemoryCheckpoint = completedCheckpoint = null;
      try {
        const visibleGame = game === selected;
        const item = visibleGame ? prep : {
          ...await prepareReview({ pgn: game.pgn, mode: "single", select_index: 0 }, null, prep.depth),
          game_id: game.game_id || null,
        };
        if (!current()) break;
        await reviewOne(item, game, visibleGame);
      } catch (error) {
        if (error.cancelled) cancelled = true;
        if (!batch || error.cancelled || isAuthError(error) || !current()) throw error;
        game.review = "failed";
        game.error = error.message;
      } finally {
        if (batch && current()) renderImportPicker(summary, importMode);
      }
    }
    if (batch) {
      if (!current() || cancelled) {
        notices.cancelJob("Analysis stopped");
        return;
      }
      const ready = summary.games.filter(g => g.review === "ready").length;
      notices.completeJob({ title: "Batch finished", message: `${ready}/${summary.total_games} ready` });
    }
  } catch (error) {
    const current = seq === analysisRecallSeq && analysisOwnerId === currentOwnerId();
    if (error && error.cancelled) {
      if (current) {
        analysisState.analysisSourcePgn = null;
        // The coach must not go on reading a game that was stopped.
        setCoachProse("The analysis stopped.", "warn", "error");
      }
      notices.cancelJob(error.message || "Analysis stopped");
    } else if (isAuthError(error)) {
      if (current) accountService().handleAuthRequired("Sign in again to save this review.");
      notices.failJob("Sign in required");
    } else {
      if (current) {
        setStatusError(error.message);
        // The coach must not go on reading a game that could not be read.
        setCoachProse(`The analysis failed: ${error.message}`, "danger", "error");
      }
      notices.failJob(error.message);
    }
    // F-03: if the compute finished but the SAVE didn't, offer "Retry save" —
    // the checkpoint holds the evals, so a retry never re-runs the engine.
    const checkpoint = current && (inMemoryCheckpoint || completedCheckpoint);
    if (checkpoint?.serverSaved) { await refreshAnalyzeRecovery(); return; }
    if (checkpoint && checkpoint.gameId && seq === analysisRecallSeq && analysisOwnerId === currentOwnerId()) {
      // Keep the in-memory-only variant reachable for Retry save — the device
      // copy doesn't exist in that case.
      analysisState.analysisUnsavedCheckpoint = checkpoint.inMemoryOnly ? checkpoint : null;
      showAnalysisRetrySave(checkpoint, error.message);
    }
  } finally {
    if (current() && activeSummary?.total_games > 1 && cancelled) {
      for (const g of activeSummary.games) if (!g.review && g.status !== "failed") g.review = "stopped";
      renderImportPicker(activeSummary, importMode);
    }
    analysisState.analysisBusy = false;
    if (batchNext) void runAnalysis({ mode: "multi" });
  }
}

// The save body's per-position evaluations. `depth` is the depth actually
// reached (a timeout may have accepted a shallower result): the server stores it
// per position instead of the requested depth. `nodes` is the real search effort
// and is part of the stored evaluation's identity.
function classifyPositions(positions, evals) {
  return positions.map((fen) => {
    const ev = evals.get(fen) || {};
    return {
      fen,
      score_cp: ev.score_cp ?? null, mate_in: ev.mate_in ?? null,
      best_move_uci: ev.best_move_uci ?? null, pv: ev.pv || [],
      depth: ev.depth ?? null, nodes: ev.nodes ?? null,
      // A read taken from a saved review keeps the net that searched it (analyze-saved-run.js).
      engine: ev.engine ?? null,
    };
  });
}

// F-04: after a batch import, name what was stored and which game is being
// analyzed, and let the user switch to another imported game.
function renderImportPicker(summary, mode) {
  const host = document.getElementById("analysis-import-picker");
  if (!host) return;
  if (!summary || mode !== "multi" || summary.total_games <= 1) {
    host.hidden = true;
    host.innerHTML = "";
    // Nothing to switch between: the batch this picker listed is over.
    analysisState.analysisMultiPgn = null;
    return;
  }
  const games = summary.games || [];
  const label = (g) =>
    `Game ${g.index + 1}: ${g.white || "?"} vs ${g.black || "?"}, ${g.review || g.status}${g.error ? ` (${g.error})` : ""}`;
  host.hidden = false;
  host.setAttribute("aria-busy", "false");
  host.innerHTML =
    html`<span class="import-summary">${games.filter(g => g.review === "ready").length} ready · ${summary.local ? summary.total_games + " games" : summary.imported_count + " new · " + summary.existing_count + " already present · " + summary.failed_count + " failed of " + summary.total_games}</span><select id="analysis-import-select" aria-label="Choose analyzed game">${games
      .map(
        (g) =>
          html`<option value="${g.index}"${g.index === summary.selected_index ? " selected" : ""}${g.status === "failed" ? " disabled" : ""}>${label(g)}</option>`,
      )}</select>`;
  const select = host.querySelector("#analysis-import-select");
  select?.addEventListener("change", () => { void switchBatchAnalysis(summary, Number(select.value), host); });
  setStatus("");
}

async function finishAnalyzeCheckpoint(checkpoint) {
  checkpoint.serverSaved = true;
  // Record confirmation separately; if storage is unavailable, recovery checks
  // the server's request receipt before describing the work as unsaved.
  if (!checkpoint.inMemoryOnly) await markCheckpointSaved(checkpoint.gameId, checkpoint.ownerId, checkpoint.requestId);
  const cleared = checkpoint.inMemoryOnly || await clearCheckpoint(checkpoint.gameId, checkpoint.ownerId, checkpoint.requestId);
  if (checkpoint.ownerId !== currentOwnerId()) return;
  if (analysisState.analysisUnsavedCheckpoint === checkpoint) analysisState.analysisUnsavedCheckpoint = null;
  if (!cleared) { showAnalysisRetrySave(checkpoint); return; }
  if (analysisState.analysisRetryCheckpoint === checkpoint) analysisState.analysisRetryCheckpoint = null;
  await refreshAnalyzeRecovery();
}

async function discardAnalyzeCheckpoint() {
  if (analysisState.analysisSaveInFlight) return;
  const checkpoint = analysisState.analysisRetryCheckpoint;
  if (!checkpoint || checkpoint.ownerId !== currentOwnerId()) return;
  if (!checkpoint.inMemoryOnly && !await clearCheckpoint(checkpoint.gameId, checkpoint.ownerId, checkpoint.requestId)) {
    setStatusError("Could not discard analysis: try again");
    return;
  }
  if (checkpoint.ownerId !== currentOwnerId()) return;
  if (analysisState.analysisUnsavedCheckpoint === checkpoint) analysisState.analysisUnsavedCheckpoint = null;
  if (analysisState.analysisRetryCheckpoint !== checkpoint) return;
  analysisState.analysisRetryCheckpoint = null;
  await refreshAnalyzeRecovery();
  setStatus(checkpoint.serverSaved ? "Device copy removed" : "Discarded unsaved analysis");
}

// Re-post save from the checkpoint — engine/model work is NOT redone.
async function retryAnalyzeSave() {
  if (analysisState.analysisSaveInFlight || analysisState.analysisBusy) return;
  analysisState.analysisSaveInFlight = true;
  // Owner-scoped: this only ever retries work saved under the CURRENT account.
  const ownerId = currentOwnerId();
  const checkpoint = [analysisState.analysisRetryCheckpoint, analysisState.analysisUnsavedCheckpoint]
    .find((candidate) => candidate?.ownerId === ownerId) || await loadCheckpoint(null, ownerId);
  if (!checkpoint || !checkpoint.gameId || ownerId !== currentOwnerId()) {
    analysisState.analysisSaveInFlight = false;
    hideAnalysisRetrySave();
    return;
  }
  const retryButton = document.getElementById("analysis-retry-save-btn");
  if (retryButton) retryButton.disabled = true;
  const displayed = checkpoint.requestId && analysisState.analysis?.reviewRequestId === checkpoint.requestId;
  const seq = displayed ? analysisRecallSeq : invalidateAnalysisSource();
  analysisState.analysisBusy = true;
  try {
    if (checkpoint.serverSaved) return await finishAnalyzeCheckpoint(checkpoint);
    const evals = evalMapFrom(checkpoint);
    const gameId = checkpoint.needsImport
      ? (await postJson("/api/analyze/prepare", { pgn: checkpoint.pgn, mode: "single" })).game_id
      : checkpoint.gameId;
    if (ownerId !== currentOwnerId()) return;
    const payload = await postJson("/api/analyze/save", {
      game_id: gameId,
      request_id: checkpoint.requestId,
      engine: checkpoint.engine,
      depth: checkpoint.depth,
      positions: classifyPositions(checkpoint.positions || [], evals),
      grades: checkpoint.grades, maia: checkpoint.maia,
    });
    await finishAnalyzeCheckpoint(checkpoint);
    if (ownerId !== currentOwnerId()) return;
    refreshAnalysisHistoryIfOpen();
    if (seq !== analysisRecallSeq || ownerId !== currentOwnerId()) return;
    if (displayed) {
      if (analysisState.analysis?.reviewRequestId !== checkpoint.requestId) return;
      analysisState.analysis.game_id = gameId;
      if (checkpoint.needsImport && analysisState.analysis.pgn !== checkpoint.pgn) {
        analysisState.analysisPgnStale = true;
        await syncPgnFromTree();
      }
      return setStatus("Analysis saved", { severity: "success" });
    }
    if (!checkpoint.pgn) {
      // A checkpoint without the analyzed game's PGN cannot rebuild its branches;
      // the server still owns that text, so say so rather than parse the box.
      setStatusError("Could not restore this game's lines: reload it and run Analyze again");
      return;
    }
    const input = document.getElementById("pgn-input");
    if (input) input.value = checkpoint.pgn;
    analysisState.analysis = payload;
    resetAnalysisVariations();
    await rebuildAnalysisVariations(checkpoint.pgn);
    await showAnalysisPly(0);
    await renderAnalysis(payload, { sourceSeq: seq });
    if (seq !== analysisRecallSeq || ownerId !== currentOwnerId()) return;
    setStatus("Analysis saved", { severity: "success" });
    analysisState.analysisSourcePgn = checkpoint.pgn || analysisState.analysisSourcePgn;
    revealAnalysisResults();
  } catch (error) {
    if (ownerId !== currentOwnerId()) return;
    if (checkpoint.serverSaved) { setStatusError(error.message); return; }
    if (isAuthError(error)) {
      accountService().handleAuthRequired("Sign in to save. The analysis stays on this device until you do.");
    }
    showAnalysisRetrySave(checkpoint, error.message);
  } finally {
    analysisState.analysisSaveInFlight = false;
    if (retryButton) retryButton.disabled = false;
    analysisState.analysisBusy = false;
  }
}

// The line at the position being looked at (or the mainline to `targetPly`)
// written into a repertoire the reader picks — existing or new.
async function saveAnalysisLineToRepertoire({ targetPly = null, preferredRepId = null } = {}) {
  const line = extractAnalysisLine(analysisState, { targetPly });
  if (!line) { setStatus("No line to add — only a game from the standard start can go into a repertoire"); return null; }
  const pgn = analysisState.analysisSourcePgn || analysisState.analysis?.pgn || document.getElementById("pgn-input")?.value || "";
  return writeAnalysisLine({
    line, preferredRepId, selfSide: analysisSelfSide(), pgn,
    deps: {
      api, showInputModal,
      createRepertoirePrompt: handoffs.createRepertoirePrompt,
      editRepertoire: handoffs.editRepertoire,
      defaultRepertoireNameFromPgn,
      boardAfterMove, buildProvisionalNode, hardFlushBuild,
      selectBuildNode: handoffs.selectBuildNode,
      resolveBuildId, queueBuildAdd,
      getBuildState: () => buildState.build,
      switchView, setStatus, setStatusError,
    },
  });
}

function hideAnalysisResults() {
  const panel = document.getElementById("analysis-results");
  if (!panel) return;
  panel.classList.remove("is-visible");
  panel.hidden = true;
  analysisState.analysisSourcePgn = null;
  syncAnalysisEvalCard();
}

function revealAnalysisResults() {
  const panel = document.getElementById("analysis-results");
  if (!panel) return;
  panel.hidden = false;
  syncAnalysisEvalCard();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      panel.classList.add("is-visible");
      // Now that the chart has real dimensions, round out the key-moment dots.
      rescaleEvalMarkers();
    });
  });
}

async function renderAnalysis(payload, { sourceSeq = analysisRecallSeq } = {}) {
  const view = await ensureAnalyzeView();
  if (sourceSeq !== analysisRecallSeq || analysisState.analysis !== payload) return;
  const rendered = view.renderAnalysis(payload);
  syncViewHeads();
  return rendered;
}

function rescaleEvalMarkers() {
  if (analyzeView) return analyzeView.rescaleEvalMarkers();
  void ensureAnalyzeView().then((view) => view.rescaleEvalMarkers()).catch(() => {});
}

function updateEvalChartCursor() {
  if (analyzeView) return analyzeView.updateEvalChartCursor();
  void ensureAnalyzeView().then((view) => view.updateEvalChartCursor()).catch(() => {});
}

// The loaded game and the position the board shows are one session: a reload that
// keeps only one of them (the PGN box's browser-restored text, say) leaves the
// move list and the board disagreeing. Save both, keyed like Games' return state.
//
// Two rules make the saved pair reconstructible:
//   • the saved text is the CURRENT tree (serialized before saving), so a branch
//     the user just created is in the PGN a reload parses — an older box text
//     silently lost it; and
//   • the position is saved as the node's root-to-node UCI PATH, not `v<seq>`:
//     creation order and a reloaded PGN's depth-first numbering differ, so a
//     sequence number could name another branch (or none) after the reload.
// The caller (controllers/analyze-selection.js) starts this after every applied
// selection. The serialization is awaited, so a selection made meanwhile can land
// first: the write below re-checks that the position is still the one it started
// for, and an older snapshot never overwrites a newer one.
async function persistAnalysisSession() {
  const startedAt = selectedNodePath();
  const analysis = analysisState.analysis;
  const moves = analysis ? analysis.moves || [] : [];
  if (!moves.length && !(analysisState.analysisVarNodes && analysisState.analysisVarNodes.size)) {
    clearReturnState("analyze");
    return;
  }
  // A focused box the user is editing is ahead of this tree (its debounced reload
  // has not run): the pair would mix their new text with this tree's position, so
  // leave the previous snapshot alone until the tree follows the box.
  const input = document.getElementById("pgn-input");
  if (document.activeElement === input && !analysisState.analysisPgnStale) return;
  // Serialize first: the saved PGN must contain every branch the tree has now.
  await syncPgnFromTree().catch(() => {});
  if (analysis !== analysisState.analysis || selectedNodePath() !== startedAt) return;
  const pgn = input?.value || "";
  if (!pgn.trim()) {
    clearReturnState("analyze");
    return;
  }
  saveReturnState("analyze", {
    pgn,
    // A saved review: a reload recalls its grades, chart and report by id instead
    // of re-parsing a bare PGN (which carries none of them).
    gameId: analysis?.game_id || null,
    ply: Math.max(0, Number(analysisState.analysisPly) || 0),
    // The position's stable identity: `root`, or the UCI path that leads to it
    // (`e2e4-d7d6` for 1... d6, `e2e4-e7e5-g1f3-a7a6` for a branch at move 3).
    // A mainline position resolves to the same node either way.
    node: selectedNodePath() || ANALYSIS_ROOT_PATH,
  });
}

function resetAnalysisVariations(varNodes = new Map()) {
  analysisState.analysisVarNodes = varNodes;
  analysisState.analysisVarCounter = varNodes.size;
  analysisState.analysisCurrentNodeId = "root";
  analysisState.analysisNodePath = null;
  analysisState.analysisTree = null;
}

// Re-install the branches the ANALYZED GAME carries. A finished analysis payload
// holds only the mainline it classified, so assigning it and resetting the
// variations threw away every branch the game had — the tree came back flat and
// the nested lines the user loaded to study were gone.
//
// The text this parses is one game: the selected game's own PGN as the server
// parsed it (`prep.pgn`), never the multi-game textarea. Parsing the whole box
// glued the other games' movetext onto this one (their branches then hung off this
// game's last move) because the parser strips every header block before it reads.
async function rebuildAnalysisVariations(gamePgn) {
  const parsed = parsePgn(gamePgn);
  if (!parsed.ok) return false;
  const view = await ensureAnalyzeView();
  const { varNodes } = view.adaptParsedTree(parsed.root, analysisState.analysis?.moves?.length);
  analysisState.analysis.pgn = gamePgn;
  analysisState.analysisVarNodes = varNodes;
  analysisState.analysisVarCounter = varNodes.size;
  analysisState.analysisTree = null;
  analysisState.analysisPgnStale = false;
  return true;
}

// PGN box → board / move list. Parse the text and rebuild the Analyze move tree
// (mainline + variations) from it. Returns false (and, unless quiet, sets a status
// hint) when the movetext has an illegal/unparseable move — leaving the existing
// tree untouched so mid-typing never flickers the list to empty.
async function loadPgnIntoAnalyze(pgnText, { goToEnd = true, quiet = false, onInvalid = null, orientation = null, sourceSeq = invalidateAnalysisSource() } = {}) {
  const parsed = parsePgn(pgnText);
  if (!parsed.ok) {
    if (onInvalid) onInvalid(parsed.error, parsed);
    else if (!quiet) setStatus(`PGN: ${parsed.error}`, { severity: "error" });
    return false;
  }
  const view = await ensureAnalyzeView();
  if (sourceSeq !== analysisRecallSeq) return false;
  if (orientation) boards.analysis?.setOrientation(orientation);
  const { moves, varNodes } = view.adaptParsedTree(parsed.root);
  // A FEN header with no moves shows that position on its own.
  const fenOnly = !moves.length && !varNodes.size ? parsed.headers.FEN : null;
  if (!moves.length && !varNodes.size && !fenOnly) {
    // Emptied box → clear the move list and eval chart, drop any analyzed game.
    analysisState.analysis = null;
    resetAnalysisVariations();
    analysisState.analysisPly = 0;
    renderAnalysisTreeEmptyState();
    view.renderEvalChart([]);
    view.renderReport([]);
    await showAnalysisPly(0);
    return true;
  }
  // A typed/edited game replaces any prior analysis (classifications are dropped
  // until the user re-runs Analyze). Synthetic payload keeps showAnalysisPly happy.
  analysisState.analysis = { pgn: pgnText, moves, eval_graph: [], engine: null, depth: null, ...(fenOnly && { initialFen: fenOnly }) };
  resetAnalysisVariations(varNodes);
  analysisState.analysisSourcePgn = analysisState.liveGrades = null;
  // The box and this tree are one source again.
  if (!fenOnly) analysisState.analysisPgnStale = false;
  view.renderAnalysisTree(moves);
  view.renderEvalChart([]);
  view.renderReport([]);
  revealAnalysisResults();
  await showAnalysisPly(goToEnd ? moves.length : 0);
  return true;
}

// Highlight the active move + sync the eval-chart cursor. The tree keeps its
// markup: only the current mark and the on-path trail change when the selection
// moves, and a structural change (a new branch, a loaded game) re-renders the
// list through renderAnalysisTree.
function highlightCurrentMove() {
  if (analyzeView) analyzeView.updateAnalysisTreeSelection();
  else void ensureAnalyzeView().then((view) => view.updateAnalysisTreeSelection()).catch(() => {});
  updateEvalChartCursor();
}

// Board label for an off-mainline move. "· variation" only means something when there is
// a mainline to vary from — the first moves played on an empty board are just the game.
function analysisVariationLabel(moveNumber, side, san) {
  const base = `${moveNumber}${side === "black" ? "..." : "."} ${san}`;
  const hasMainline = !!(analysisState.analysis && analysisState.analysis.moves && analysisState.analysis.moves.length);
  return hasMainline ? `${base} · variation` : base;
}
