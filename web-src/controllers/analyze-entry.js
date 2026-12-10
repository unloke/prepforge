import { html } from "../html.js";
import { appState, analysisState, boards } from "../core/state.js";
import { api, currentOwnerId, localDayOf, setStatus, setStatusError } from "../core/api.js";
import { holdNewGameNudge, lichessAccounts, markLichessSeen, orientAnalysisForSelf, orientAnalysisFromPgn,
  requireSignIn, startLichessOAuth, syncFetchMyGameButton } from "../account-entry.js";
import { analysisHistoryResult } from "../analyze-orient.js";
import { parsePgn } from "../analyze-pgn.js";
import { createAnalysisStudySaver } from "../analyze-study.js";
import { showUndoToast } from "../undo.js";
import { ensureAnalyzeView, analyzeView } from "../views/analyze-loader.js";
import { shell } from "../core/app-context.js";

const { switchView, syncViewHeads } = shell;

// The Analyze entry points that are not the analysis run itself: "My last
// game", the saved-list "Recent analyses", recalling one, and deleting one with
// its undo window. The run and everything it renders stay in analyze-session.js;
// this module is what the shell's Analyze buttons and drawer call.

// The analysis session is lazy (it pulls chess.js, the coach and the engine), so
// the shell hands its entry points in as wrappers that wait for it to load.
let loadPgnIntoAnalyze, resetAnalysisVariations, revealAnalysisResults, runAnalysis,
  showAnalysisPly;

export function createAnalyzeEntry(session) {
  ({ loadPgnIntoAnalyze, resetAnalysisVariations, revealAnalysisResults, runAnalysis,
    showAnalysisPly } = session);
  return {
    fetchMyLichessGame, fetchLatestGame, importLatestGame, loadAnalysisHistory, refreshAnalysisHistoryIfOpen,
    invalidateAnalysisSource, recallAnalysis, deleteSavedAnalysis, syncPgnFromTree, openAnalyzeGame,
    bindAnalyzePgnInput, invalidateHistory: () => { analysisHistorySeq++; },
  };
}

// Analyze source order. A recall, paste or new review must not let an older
// request (including a lazy view load) replace the latest game.
export let analysisRecallSeq = 0;

function latestGameHandoff() {
  const sourceSeq = invalidateAnalysisSource(), owner = currentOwnerId(), generation = appState.ownerGeneration;
  const isCurrent = () => sourceSeq === analysisRecallSeq && owner === currentOwnerId() && generation === appState.ownerGeneration;
  return { sourceSeq, isCurrent, release: holdNewGameNudge(isCurrent) };
}

export async function fetchMyLichessGame(accountId = null) {
  if (!requireSignIn("Sign in to load your latest Lichess game", "my-last-game")) return;
  if (!appState.lichessUsername && !lichessAccounts().length) {
    setStatus("Connect a Lichess account first");
    startLichessOAuth();
    return;
  }
  const handoff = latestGameHandoff();
  const query = accountId ? `?account_id=${encodeURIComponent(accountId)}` : "";
  const button = document.getElementById("fetch-my-game"), token = String(handoff.sourceSeq);
  setStatus("Fetching your latest game...");
  if (button) {
    button.dataset.wasDisabled = token;
    button.disabled = true;
  }
  try {
    const latest = await api(`/api/lichess/latest${query}`);
    if (!handoff.isCurrent()) return;
    if (!latest.has_game) {
      setStatus("No recent games found", { severity: "warning" });
      return;
    }
    return await importLatestGame(latest, handoff);
  } catch (error) {
    if (handoff.isCurrent()) setStatusError(error.message);
  } finally {
    handoff.release();
    if (button?.dataset.wasDisabled === token) {
      delete button.dataset.wasDisabled;
      button.disabled = false;
      syncFetchMyGameButton();
    }
  }
}

// The full latest game (with PGN), or null when Lichess does not answer: the
// import then fetches it itself.
function fetchLatestGame() {
  return api("/api/lichess/latest").catch(() => null);
}

// Both entry points import the same full response. A light hint can become
// outdated while its PGN is fetched; players, identity and text must travel together.
export async function importLatestGame(game, context = null) {
  if (!game?.has_game) return false;
  const handoff = context || latestGameHandoff();
  try {
    if (!game.pgn) game = await api("/api/lichess/latest");
    if (!handoff.isCurrent()) return false;
    const pgn = game.pgn || "";
    if (!game.has_game || !pgn.trim()) {
      setStatus("No recent games found", { severity: "warning" });
      return false;
    }
    // The review on screen is this game already: running it again would only
    // wipe its grades while the same game is analyzed a second time.
    if (analysisState.analysisSourcePgn && document.getElementById("pgn-input").value.trim() === pgn.trim()) {
      setStatus("Your latest game is already analyzed here");
      return true;
    }
    document.getElementById("pgn-input").value = pgn;
    orientAnalysisForSelf(game.white, game.black, [game.source_account]);
    const loaded = await loadPgnIntoAnalyze(pgn, { goToEnd: false, quiet: true, sourceSeq: handoff.sourceSeq });
    if (!handoff.isCurrent()) return false;
    if (!loaded) {
      setStatusError('Could not load this game. Try Last game again.');
      return false;
    }
    orientAnalysisForSelf(game.white, game.black, [game.source_account]);
    if (game.lichess_id) void markLichessSeen(game.lichess_id);
    handoff.release();
    const source = game.source_account ? ` · from ${game.source_account}` : "";
    setStatus(`Loaded ${game.white || "?"} vs ${game.black || "?"}${source} · analyzing`);
    await runAnalysis();
    return true;
  } catch (error) {
    if (handoff.isCurrent()) setStatusError(error.message);
    return false;
  } finally {
    handoff.release();
  }
}


// The handoff another feature uses to review a game it holds (a finished
// Practice game): Analyze takes the PGN as its new source, shows it from the
// player's side and runs the review. `failure` is the line shown when the PGN
// does not load; `loading` the status while the review runs.
export async function openAnalyzeGame({ pgn, orientation = "white", failure, loading }) {
  const owner = currentOwnerId(), generation = appState.ownerGeneration;
  const sourceSeq = invalidateAnalysisSource();
  const isCurrent = () => sourceSeq === analysisRecallSeq && owner === currentOwnerId() && generation === appState.ownerGeneration;
  const input = document.getElementById("pgn-input");
  if (input) input.value = pgn;
  const drawer = document.getElementById("pgn-drawer");
  if (drawer) drawer.open = false;
  switchView("analyze");
  if (boards.analysis) boards.analysis.setOrientation(orientation === "black" ? "black" : "white");
  if (!input) return;
  try {
    const loaded = await loadPgnIntoAnalyze(pgn, { goToEnd: false, quiet: true, sourceSeq });
    if (!isCurrent()) return;
    if (!loaded) { setStatusError(failure); return; }
    setStatus(loading);
    await runAnalysis();
  } catch (error) {
    if (isCurrent()) setStatusError(error.message);
  }
}

// Analyze "History": list previously analyzed games; click to recall a saved
// report without re-running the engine.
// A save adds a row to "Recent analyses": refresh the open drawer so it never
// keeps saying "No saved analyses yet" beside the review just saved.
export function refreshAnalysisHistoryIfOpen() {
  const drawer = document.getElementById("history-drawer");
  if (appState.signedIn && drawer && drawer.open) void loadAnalysisHistory();
  // A save landed: the next open reads the list again, and a read still in
  // flight (the drawer closed mid-load) began before it, so it cannot count.
  else { historyFreshFor = null; historySaves += 1; }
}

// The account (owner and generation) whose list the drawer holds, read since the
// last save. Reopening the drawer for it ({ ifStale }) keeps that list.
let analysisHistorySeq = 0, historyFreshFor = null, historySaves = 0;
export async function loadAnalysisHistory({ ifStale = false } = {}) {
  const owner = currentOwnerId();
  const generation = appState.ownerGeneration;
  const freshKey = `${owner}:${generation}`;
  if (ifStale && historyFreshFor === freshKey) return;
  historyFreshFor = null;
  const seq = ++analysisHistorySeq, saves = historySaves;
  const isCurrent = () => seq === analysisHistorySeq && owner === currentOwnerId() && generation === appState.ownerGeneration;
  const host = document.getElementById("analysis-history");
  if (!host) return;
  if (!host.querySelector(".history-item")) host.innerHTML = html`<div class="history-item" aria-hidden="true"><span class="hi-open"><span class="hi-players skeleton-text">Player vs Opponent</span><span class="hi-meta skeleton-text">2026-11-02</span></span><span class="btn icon sm hi-delete skeleton-text"><span>×</span></span></div>`;
  host.setAttribute("aria-busy", "true");
  const rows = new Map();
  let cursor = null, loading = false;
  async function loadPage() {
    if (loading || !isCurrent()) return;
    loading = true;
    const button = host.querySelector("[data-history-more]");
    if (button) button.disabled = true;
    try {
      const payload = await api(`/api/analyses${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      if (!isCurrent()) return;
      if (saves === historySaves) historyFreshFor = freshKey;
      for (const row of payload.analyses || []) rows.set(row.game_id, row);
      cursor = payload.next_cursor || null;
      const scroll = host.scrollTop;
      // A game with no player names (a pasted move list) is an untitled game, not
      // "? vs ?"; an unfinished one ("*") has no result to show.
      const known = (name) => (name && name !== "?" ? name : "");
      const label = (a) => (known(a.white) || known(a.black) ? `${known(a.white) || "?"} vs ${known(a.black) || "?"}` : "Untitled game");
      const resultOf = (a) => analysisHistoryResult(a, [appState.lichessUsername, ...(appState.lichessAccounts || []).map((account) => account.username)]);
      const meta = (a) => {
        const result = resultOf(a);
        return html`<span class="hi-result ${result.tone}" title="${result.label}" aria-hidden="true">${result.mark}</span><span aria-hidden="true">${localDayOf(a.analyzed_at)}</span>`;
      };
      // Read as one sentence, not "Untitled game2026-11-02".
      const spoken = (a) => [label(a), resultOf(a).label, localDayOf(a.analyzed_at)].filter(Boolean).join(", ");
      // A row whose delete is still in its undo window stays gone: a refresh while
      // the window is open (a save lands, the drawer reopens) must not bring it back.
      const shown = [...rows.values()].filter((a) => !analysisState.pendingAnalysisDeletes.has(String(a.game_id)));
      host.innerHTML = shown.length ? html`${shown.map((a) =>
        html`<div class="history-item" data-game-id="${a.game_id}"><button class="hi-open" type="button" aria-label="${spoken(a)}"><span class="hi-players">${label(a)}</span><span class="hi-meta">${meta(a)}</span></button><button class="btn icon sm hi-delete" type="button" data-history-delete="${a.game_id}" data-history-label="${label(a)}" title="Delete this analysis" aria-label="Delete analysis of ${label(a)}"><svg class="bi" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div>`
      )}` : html`<div class="muted hint">No saved analyses yet.</div>`;
      const drawer = document.getElementById("history-drawer");
      if (drawer?.dataset?.autoOpened === "1") {
        delete drawer.dataset.autoOpened;
        if (!shown.length) drawer.open = false;
      }
      if (cursor) host.innerHTML += html`<button class="btn sm" data-history-more>Load more</button>`;
      host.scrollTop = scroll;
      host.querySelectorAll(".hi-open").forEach((open) => {
        open.addEventListener("click", () => {
          if (isCurrent()) recallAnalysis(open.closest(".history-item").dataset.gameId, rows.get(open.closest(".history-item").dataset.gameId));
        });
      });
      host.querySelectorAll("[data-history-delete]").forEach((del) => {
        del.addEventListener("click", () => deleteSavedAnalysis(del));
      });
      host.querySelector("[data-history-more]")?.addEventListener("click", loadPage);
    } catch (error) {
      if (!isCurrent()) return;
      if (rows.size) {
        if (button) button.textContent = "Retry load more";
        setStatusError(error.message);
      } else {
        host.innerHTML = html`<div class="empty-state">${error.message} <button class="btn sm" type="button" data-history-retry>Retry</button></div>`;
        host.querySelector("[data-history-retry]")?.addEventListener("click", () => void loadAnalysisHistory());
      }
    } finally {
      if (isCurrent()) host.setAttribute("aria-busy", "false");
      loading = false;
      if (button && isCurrent()) button.disabled = false;
    }
  }
  await loadPage();
}

// Delete one saved analysis, with an undo window: the row disappears at once and
// the DELETE only fires once the window closes, so a misclick costs one notice
// rather than a lost analysis.
export function deleteSavedAnalysis(delButton) {
  const gameId = delButton.dataset.historyDelete;
  const label = delButton.dataset.historyLabel || "this game";
  if (!gameId || analysisState.pendingAnalysisDeletes.has(gameId)) return;
  analysisState.pendingAnalysisDeletes.add(gameId);
  const restore = () => {
    analysisState.pendingAnalysisDeletes.delete(gameId);
    void loadAnalysisHistory();
  };
  showUndoToast({
    title: "Analysis deleted",
    message: `"${label}" removed from your history.`,
    onUndo: () => {
      setStatus("Delete undone");
      restore();
    },
    onCommit: () => {
      api(`/api/analyses/${encodeURIComponent(gameId)}`, { method: "DELETE" })
        .then(() => analysisState.pendingAnalysisDeletes.delete(gameId))
        .catch((error) => {
          setStatus(`Delete failed — ${error.message}`, { severity: "error" });
          restore();
        });
    },
  });
  // Optimistic paint: the row goes now, the server hears about it when the
  // undo window closes.
  delButton.closest(".history-item")?.remove();
  const host = document.getElementById("analysis-history");
  if (host && !host.querySelector(".history-item")) {
    host.innerHTML = html`<div class="muted hint">No saved analyses yet.</div>`;
  }
}

export function invalidateAnalysisSource() {
  analyzeView?.endReview?.();
  analysisState.analysisFileSeq = null;
  // A new source supersedes the batch an import picker may still be listing.
  analysisState.analysisMultiPgn = null;
  clearTimeout(analyzePgnInputTimer);
  return ++analysisRecallSeq;
}

const analysisStudy = createAnalysisStudySaver({
  save: (gameId, pgn, ownerId) => {
    if (ownerId !== currentOwnerId()) throw new Error("Account changed before study was saved");
    return api(`/api/analyses/${encodeURIComponent(gameId)}/pgn`, { method: "PUT", body: JSON.stringify({ pgn }) });
  },
  onError: (error) => setStatusError(`Study changes not saved: ${error.message}`),
});

export async function recallAnalysis(gameId, listItem = null, { sourceSeq = invalidateAnalysisSource(), quiet = false, onMissing = null } = {}) {
  const seq = sourceSeq;
  analysisState.analysisSourcePgn = null;
  const sidebar = document.getElementById("analyze-sidebar");
  sidebar?.setAttribute("aria-busy", "true");
  try {
    await analysisStudy.flush(currentOwnerId());
    if (seq !== analysisRecallSeq) return false;
    const payload = await api(`/api/analyses/${encodeURIComponent(gameId)}`);
    const view = await ensureAnalyzeView();
    if (seq !== analysisRecallSeq) return false;
    // The saved result carries no player names; the history row does. Without
    // them the head fell back to "Analysis board" for a named game.
    for (const key of ["white", "black", "result", "lichess_id"]) {
      if (!payload[key] && listItem?.[key]) payload[key] = listItem[key];
    }
    analysisState.analysis = payload;
    const pgnInput = document.getElementById("pgn-input");
    if (pgnInput) pgnInput.value = payload.pgn || "";
    orientAnalysisForSelf(payload.white, payload.black);
    resetAnalysisVariations();
    if (payload.pgn) {
      const parsed = parsePgn(payload.pgn);
      if (!parsed.ok) throw new Error(parsed.error);
      const { varNodes } = view.adaptParsedTree(parsed.root, payload.moves.length);
      analysisState.analysisVarNodes = varNodes;
      analysisState.analysisVarCounter = varNodes.size;
    }
    await showAnalysisPly(0);
    if (seq !== analysisRecallSeq) return false;
    view.renderAnalysis(payload);
    const picker = document.getElementById("analysis-import-picker");
    if (picker && !analysisState.analysisMultiPgn) picker.hidden = true;
    syncViewHeads();
    revealAnalysisResults();
    // The list sits at the panel's foot; open the new game at its summary.
    document.querySelector("#analyze-sidebar .panel-scroll")?.scrollTo({ top: 0 });
    await syncPgnFromTree();
    return seq === analysisRecallSeq;
  } catch (error) {
    if (seq === analysisRecallSeq) {
      if (onMissing && (error.status === 404 || error.status === 409)) onMissing();
      else if (!quiet) setStatusError(error.message);
    }
    return false;
  } finally {
    if (seq === analysisRecallSeq) sidebar?.setAttribute("aria-busy", "false");
  }
}

// ----- Analyze PGN ↔ move-list two-way sync ------------------------------------
// The PGN drawer and the move list are two views of one game. Typing legal moves
// into the PGN box rebuilds the move list (and drives the board); playing moves on
// the board (or stepping into variations) rewrites the PGN box. The two directions
// are event-driven and guarded against feedback loops:
//   • board / move-list → PGN  : syncPgnFromTree() — skipped while the textarea is
//     focused, so a user mid-edit is never clobbered.
//   • PGN box → board / list   : loadPgnIntoAnalyze() — fired (debounced) on the
//     textarea `input` event and called directly by every importer.
// A plain typed/pasted game carries no engine classifications, so its move list
// shows neutral dots and an empty eval chart until the user presses Analyze.
let analyzePgnInputTimer = null;
// True only while we programmatically rewrite #pgn-input from the tree, so the
// defensive guard below can tell our own writes from user edits. (Assigning
// `.value` does not fire `input`, so this is belt-and-suspenders.)
let analyzePgnWriting = false;

// Board / move-list → PGN box. Serialize the current Analyze tree (analyzed or
// typed mainline + explored variations) and write it back, preserving the header
// block.
//
// A focused textarea is the user's: rewriting it mid-edit moves the caret and eats
// a keystroke. The one exception is a branch that exists only in the tree
// (`appState.analysisPgnStale`): without it in the box, a reload would lose the
// branch. The user's own edit clears that flag at once, so text they typed is never
// replaced.
export async function syncPgnFromTree() {
  const input = document.getElementById("pgn-input");
  if (!input) return;
  const analysis = analysisState.analysis;
  const seq = analysisRecallSeq;
  const original = input.value;
  const moves = analysis ? analysis.moves : [];
  const hasVars = analysisState.analysisVarNodes && analysisState.analysisVarNodes.size;
  if ((!moves || !moves.length) && !hasVars) return;
  if (document.activeElement === input && !analysisState.analysisPgnStale) return;
  const view = await ensureAnalyzeView();
  if (seq !== analysisRecallSeq || input.value !== original) return;
  const next = view.serializeAnalysisPgn(input.value);
  if (!next) return;
  if (analysis?.game_id && analysisState.analysisPgnStale) analysisStudy.queue(analysis.game_id, next, currentOwnerId());
  if (analysis) analysis.pgn = next;
  analysisState.analysisPgnStale = false;
  if (next !== input.value) {
    analyzePgnWriting = true;
    input.value = next;
    analyzePgnWriting = false;
  }
}

// Live PGN → move-list sync: every edit (debounced) re-parses the box and
// rebuilds the move list + board. Invalid/half-typed movetext is ignored
// (quiet) so the list never flickers mid-keystroke.
export function bindAnalyzePgnInput() {
  const pgnInput = document.getElementById("pgn-input");
  if (!pgnInput) return;
  pgnInput.addEventListener("input", () => {
    if (analyzePgnWriting) return;
    // The user's text is the source of truth from this instant: the old tree is not
    // what they are writing any more, and a serialization already in flight must not
    // write over it. Bumping the source epoch now (not only when the debounced
    // reload runs) fences those continuations.
    analysisState.analysisPgnStale = false;
    invalidateAnalysisSource();
    analyzePgnInputTimer = setTimeout(() => {
      void loadPgnIntoAnalyze(pgnInput.value, { goToEnd: true, quiet: true }).then((loaded) => {
        if (loaded) orientAnalysisFromPgn(analysisState.analysis?.pgn || "");
      }).catch(
        () => {}
      );
    }, 300);
  });
}
