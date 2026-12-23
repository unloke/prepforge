import { html } from "../html.js";
import { MAX_FETCH } from "../generated/shared-constants.js";
import { countOf } from "../plural.js";
import { appState, buildState, replayState } from "../core/state.js";
import { api, currentOwnerId, postJson, setStatus, setStatusError } from "../core/api.js";
import { analysisRecallSeq, invalidateAnalysisSource, recallAnalysis } from "../controllers/analyze-entry.js";
import { localBoardInfo } from "../chess-local.js";
import { lichessGames } from "../lichess-games.js";
import { parseFenBoard, pieceSvg } from "../board/ui.js";
import { saveReturnState, rememberHandoff, takeHandoff } from "../handoff-context.js";
import { normalizeSelection, openSourceComposer, resolveFetchUsernames, selectionChips } from "./shared/source-composer.js";
import { readSourceStore, writeSourceStore } from "./shared/source-store.js";

// Games: the Lichess comparison, its source picker, the ledger and the handoffs
// the ledger's row actions start. Lazy-loaded with the Games page; the functions
// stay at module level and createGamesController binds the shell's state and
// helpers they share, once.

let requireSignIn, switchView, editRepertoire, isBuildReadOnly, onBuildBoardMove, trainRepertoire,
  orientAnalysisForSelf, loadPgnIntoAnalyze, showAnalysisPly, runAnalysis, openSettingsSection, lichessAccounts, promptImportRepertoire;

export function createGamesController(deps) {
  ({ requireSignIn, switchView, editRepertoire, isBuildReadOnly, onBuildBoardMove, trainRepertoire,
    orientAnalysisForSelf, loadPgnIntoAnalyze, showAnalysisPly, runAnalysis, openSettingsSection, lichessAccounts, promptImportRepertoire } = deps);

async function runLichessCompare({ snapshot } = {}) {
  // This browser reads the games from Lichess; the server checks them against
  // your repertoires (owner-scoped /api/lichess/compare).
  if (!requireSignIn("Sign in to check your games against your repertoire", "games-check")) return;
  const selection = gamesSourceSelection();
  const token = replayState.replayCheckToken = (replayState.replayCheckToken || 0) + 1;
  const owner = appState.accountUserId;
  const sourceKey = JSON.stringify(selection);
  const isCurrent = () => replayState.replayCheckToken === token && appState.signedIn
    && appState.accountUserId === owner && JSON.stringify(gamesSourceSelection()) === sourceKey;
  const usernames = resolveFetchUsernames({
    selection,
    linkedAccounts: lichessAccounts(),
    includeExternal: true,
  });
  if (!usernames.length) {
    setStatus("No Games sources selected — open Add and pick one.");
    return;
  }
  const countInput = document.getElementById("replay-count");
  const count = snapshot?.count ?? Math.max(1, Math.min(MAX_FETCH, Number(countInput.value) || 10));
  const button = document.getElementById("lichess-compare-btn");
  replayState.replayCheckBusy = true;
  button.disabled = true;
  button.textContent = "Checking…";
  button.setAttribute("aria-busy", "true");
  setStatus(snapshot ? "Checking preparation" : "Fetching games from Lichess");
  // Paint the ledger's own rows as bars while the fetch runs, so the panel
  // shows what it will fill instead of the flat pre-check text.
  const skeletonHost = document.getElementById("replay-results");
  void renderLedgerSkeleton(skeletonHost);
  try {
    const { sources, sourceErrors } = snapshot || await lichessGames.recentSources(usernames, count);
    if (!isCurrent()) return;
    const payload = await postJson("/api/lichess/compare", { count, sources, ...(snapshot && { purpose: "refresh" }) });
    payload.source_errors = sourceErrors;
    if (!isCurrent()) return;
    payload.requested_sources = usernames.length;
    payload.checked_at = snapshot?.checked_at || new Date().toISOString();
    replayState.replayResults = payload;
    if (!snapshot) cacheGamesCheck(owner, sourceKey, {
      count, sources, sourceErrors, usernames, checked_at: payload.checked_at,
      ids: payload.games.map(game => game.lichess_id),
    });
    // Preserve the selected game when rematching exactly the same source list.
    const index = replayState.replayOpenIndex;
    if (!snapshot || (index != null && snapshot.ids?.[index] !== payload.games[index]?.lichess_id)) {
      replayState.replayOpenIndex = undefined;
    }
    await renderReplayResults(payload, isCurrent);
    if (!isCurrent()) return;
    // The ledger header already names the count and the source; a notice only
    // says what the ledger cannot: moves this check added to training.
    const queued = Number(payload.misses_recorded) || 0;
    setStatus(
      queued > 0
        ? `Fetched ${countOf(payload.count, "game")} · ${queued} forgotten move${queued === 1 ? "" : "s"} added to training`
        : ""
    );
  } catch (error) {
    if (isCurrent()) {
      // The fetch painted skeleton rows; a failure must not leave the ledger
      // pulsing forever. The panel carries the one error message and the way
      // to retry; a notification on top of it would say the same thing twice.
      resetGamesResults({ keepPanel: true });
      setStatus("");
      await renderReplayFailure(error.message);
    }
  } finally {
    if (replayState.replayCheckToken === token) {
      replayState.replayCheckBusy = false;
      button.disabled = false;
      button.textContent = "Check games";
      button.removeAttribute("aria-busy");
    }
  }
}

// Games source selection — shared explicit model with Scout:
// { linkedMode: "all" | "subset" | "none", accountIds, external }.
// "all" = Self (every linked identity, the default); "subset" = exactly the
// listed linked ids; "none" = no linked accounts. External Lichess usernames
// ride alongside on both pages (Games fetches them too). Kept with the
// account (shared/source-store.js).

// Cache only the source games. Both preparation and training status can
// change between visits, even when Lichess has no newer game.
const checkCacheKey = (owner) => `prepforge.games_check:${owner}`;

function cacheGamesCheck(owner, sourceKey, snapshot) {
  try {
    localStorage.setItem(checkCacheKey(owner), JSON.stringify({ sourceKey, snapshot }));
  } catch { /* private mode or quota: fetch again next visit */ }
}

function restoreGamesCheck(selection, usernames) {
  try {
    const cached = JSON.parse(localStorage.getItem(checkCacheKey(appState.accountUserId)) || "null");
    if (cached?.sourceKey !== JSON.stringify(selection)) return null;
    const snapshot = cached.snapshot;
    if (Array.isArray(snapshot?.ids) && Array.isArray(snapshot.sources) && snapshot.sources.length
      && JSON.stringify(snapshot.usernames) === JSON.stringify(usernames)) return snapshot;
  } catch { /* unreadable local data */ }
  return null;
}

// Games follows the player's games. With the page open, a ledger that is
// missing, or that lacks the newest game the Lichess watch has seen, is checked
// without a click: once per account, sources and newest game, so a game the
// sources leave out (or a failed read) is not fetched again and again.
let gamesAutoChecked = null;
let gamesAutoTimer = null;
function refreshGamesIfBehind() {
  clearTimeout(gamesAutoTimer);
  // A manual check started after this visit supersedes its scheduled refresh.
  const checkToken = replayState.replayCheckToken;
  gamesAutoTimer = setTimeout(() => {
    if (checkToken !== replayState.replayCheckToken) return;
    if (!appState.signedIn || replayState.replayCheckBusy) return;
    if (appState.currentView !== "replay" || replayState.replaySection === "scout") return;
    const selection = gamesSourceSelection();
    const usernames = resolveFetchUsernames({ selection, linkedAccounts: lichessAccounts(), includeExternal: true });
    if (!usernames.length) return;
    const cached = restoreGamesCheck(selection, usernames);
    const newest = selection.linkedMode === "none" ? null : appState.lichessBaselineId;
    const mark = JSON.stringify([appState.accountUserId, selection, usernames, newest]);
    if (cached && (!newest || cached.ids.includes(newest) || gamesAutoChecked === mark)) {
      void runLichessCompare({ snapshot: cached });
      return;
    }
    if (gamesAutoChecked === mark) return;
    gamesAutoChecked = mark;
    void runLichessCompare();
  }, 400);
}


function gamesSourceSelection() {
  return readSourceStore("games");
}

function writeGamesSelection(selection) {
  writeSourceStore("games", selection);
}

// The ledger belongs to the sources the last Check fetched from. Changing the
// sources replaces it with the pre-check prompt, otherwise the header keeps
// naming accounts the user just removed ("2 shown · old_account").
function clearGamesResults() {
  replayState.replayCheckToken = (replayState.replayCheckToken || 0) + 1;
  replayState.replayCheckBusy = false;
  const button = document.getElementById("lichess-compare-btn");
  if (button) {
    button.textContent = "Check games";
    button.removeAttribute("aria-busy");
  }
  resetGamesResults();
  refreshGamesIfBehind();
}

// The visual/state half of clearing, without the check-token bump: a FAILED
// Check must drop its skeleton too, but its own response is still the current
// one, so the finally still has to re-enable the button.
function resetGamesResults({ keepPanel = false } = {}) {
  replayState.replayResults = null;
  replayState.replayFilter = null;
  replayState.replayOpenIndex = undefined;
  saveReturnState("replay", { filter: null, openIndex: null });
  const summary = document.getElementById("replay-summary");
  if (summary) {
    summary.hidden = true;
    summary.innerHTML = "";
  }
  const results = document.getElementById("replay-results");
  if (results && !keepPanel) {
    // Same shape index.html ships: the ledger's columns with the idle message
    // in the table body, so the page never collapses to a floating sentence.
    results.innerHTML =
      html`<div class="triage"><section class="ledger card" aria-label="Games to review"><header class="card-head"><h2>Games to review</h2></header><div class="ledger-table" data-ui><div class="ledger-empty empty-state big"><h3>No games checked yet</h3><p id="games-idle-hint"></p></div></div></section></div>`;
  }
  paintGamesSource();
}


function openGamesComposer(anchor) {
  const composer = openSourceComposer({
    anchor,
    selection: gamesSourceSelection(),
    linkedAccounts: lichessAccounts(),
    allowExternal: true,
    title: "Games sources",
    externalPlaceholder: "Add Lichess username…",
    onChange: (sel) => {
      writeGamesSelection(sel);
      clearGamesResults();
    },
    onClose: () => paintGamesSource(),
  });
  return composer;
}

function paintGamesSource() {
  const tray = document.getElementById("games-source-chips");
  if (!tray) return;
  paintGamesIdleHint();
  // Signed out there is no "Self" (no linked accounts) and Check needs an
  // account anyway: a selected-looking "Self · all linked" chip contradicted
  // the "No Games sources selected" error. Offer the sign-in instead. While the
  // session is unread neither is true yet, so the tray stays empty.
  if (!appState.authKnown) {
    tray.hidden = true;
    tray.innerHTML = "";
    return;
  }
  if (!appState.signedIn) {
    tray.hidden = false;
    tray.innerHTML =
      html`<button type="button" class="src-chip src-chip-signin" data-games-signin>Sign in to use your games</button>`;
    return;
  }
  const selection = gamesSourceSelection();
  // An added username is a source on its own: Check runs without a linked
  // account (it stayed disabled with only an external username picked).
  appState.gamesExternalCount = normalizeSelection(selection).external.length;
  const compare = document.getElementById("lichess-compare-btn");
  if (compare) compare.disabled = replayState.replayCheckBusy || (!appState.lichessUsername && !appState.gamesExternalCount);
  const { chips } = selectionChips(selection, lichessAccounts());
  const n = lichessAccounts().length;
  const label = n > 0 ? `Self · ${n} linked account${n === 1 ? "" : "s"}` : "Self · all linked";
  tray.hidden = false;
  // Signed in with nothing linked and no usernames added: "Self · all linked"
  // named an empty set and Check stayed disabled without saying why.
  if (n === 0 && !selection.external.length && selection.linkedMode === "all") {
    tray.innerHTML =
      html`<button type="button" class="src-chip src-chip-signin" data-games-link>Link Lichess account</button>`;
    return;
  }
  // Nothing picked: the ledger's empty state names the next step, so the tray
  // stays empty rather than carrying a sentence of its own.
  tray.innerHTML = chips.length ? html`${chips
    .map((c) =>
      c.kind === "self"
        ? html`<span class="src-chip is-self" data-games-chip-self>${label}</span>`
        : c.kind === "external"
          ? html`<span class="src-chip" data-games-chip="${c.id}">${c.label}<button type="button" class="src-chip-x" data-games-unpick-external="${c.id}" aria-label="Remove ${c.label} from Games sources">×</button></span>`
          : html`<span class="src-chip" data-games-chip="${c.id}">${c.label}${c.primary ? html` <span class="conn-primary">Primary</span>` : ""}<button type="button" class="src-chip-x" data-games-unpick="${c.id}" aria-label="Remove ${c.label} from Games sources">×</button></span>`
    )}` : "";
}

// The idle card names the next step for where the user actually is. While the
// session is unread it says nothing: a guest/signed-in distinction is a guess.
// It only shows before a check — a rendered result replaces the whole host.
function gamesIdleHint() {
  const selection = gamesSourceSelection();
  if (!appState.authKnown || !appState.signedIn) return "";
  return lichessAccounts().length || selection.external.length
    ? ""
    : "Add a Lichess username";
}

// With no source the idle card's one line is the button that adds one: on a
// phone the toolbar's Add sits behind the setup toggle.
function paintGamesIdleHint() {
  const hint = document.getElementById("games-idle-hint");
  if (!hint) return;
  const label = gamesIdleHint();
  hint.innerHTML = label ? html`<button type="button" class="btn primary" data-games-empty-add data-testid="games-empty-add">${label}</button>` : "";
}

function bindGamesSource() {
  document.getElementById("games-setup")?.addEventListener("click", (event) => {
    const open = event.currentTarget.getAttribute("aria-expanded") !== "true";
    event.currentTarget.setAttribute("aria-expanded", String(open));
    event.currentTarget.closest(".games-panel").toggleAttribute("data-setup", open);
  });
  document.getElementById("games-source-add")?.addEventListener("click", (event) => {
    // Sources only matter for a Check, which needs an account — don't let a
    // guest collect usernames that would silently ride into their account.
    if (!requireSignIn("Sign in to check your games against your repertoire", "games-check")) return;
    openGamesComposer(event?.currentTarget || document.getElementById("games-source-add"));
  });
  document.getElementById("replay-results")?.addEventListener("click", (event) => {
    const add = event.target.closest("[data-games-empty-add]");
    if (!add) return;
    if (!requireSignIn("Sign in to check your games against your repertoire", "games-check")) return;
    openGamesComposer(add);
  });
  document.getElementById("games-source-chips")?.addEventListener("click", (event) => {
    if (event.target.closest("[data-games-signin]")) {
      requireSignIn("Sign in to check your games against your repertoire", "games-check");
      return;
    }
    if (event.target.closest("[data-games-link]")) {
      openSettingsSection("set-connections").catch(() => {});
      return;
    }
    const removeExt = event.target.closest("[data-games-unpick-external]");
    if (removeExt) {
      const sel = gamesSourceSelection();
      writeGamesSelection({
        linkedMode: sel.linkedMode,
        accountIds: sel.accountIds,
        external: sel.external.filter((n) => n !== removeExt.dataset.gamesUnpickExternal),
      });
      clearGamesResults();
      return;
    }
    const remove = event.target.closest("[data-games-unpick]");
    if (!remove) return;
    const sel = gamesSourceSelection();
    const current =
      sel.linkedMode === "all" ? lichessAccounts().map((a) => a.id) : sel.accountIds;
    const rest = current.filter((id) => id !== remove.dataset.gamesUnpick);
    if (!rest.length && sel.linkedMode === "all") {
      writeGamesSelection({ linkedMode: "none", accountIds: [], external: sel.external });
    } else {
      writeGamesSelection({ linkedMode: "subset", accountIds: rest, external: sel.external });
    }
    clearGamesResults();
  });
  paintGamesSource();
  refreshGamesIfBehind();
}


let replayModule = null;
let replayView = null;

function preloadReplayView() {
  if (!replayModule) {
    replayModule = import("./replay.js").catch((err) => {
      replayModule = null;
      throw err;
    });
  }
  return replayModule;
}

async function ensureReplayView() {
  const mod = await preloadReplayView();
  if (!replayView) {
    replayView = mod.createReplayView({
      onError: setStatusError,
      // Focus-board renderers: the production FEN decoder + active piece-SVG
      // set, shared with the Library preview (piece style follows Settings).
      boardRenderers: { parseFenBoard, pieceSvg },
      isOwnAccount: (account) => {
        const name = String(account || "").toLowerCase();
        return lichessAccounts().some((linked) => String(linked.username || "").toLowerCase() === name);
      },
      getReplayFilter: () => replayState.replayFilter,
      getOpenGameIndex: () => replayState.replayOpenIndex,
      onToggleFilter: (kind) => {
        replayState.replayFilter = replayState.replayFilter === kind ? null : kind;
        // The selection survives the filter: the ledger falls back to the
        // first visible row while the open game is filtered out, so clearing
        // the filter again brings the user's own game back.
        saveReturnState("replay", {
          filter: replayState.replayFilter,
          openIndex: replayState.replayOpenIndex,
        });
        void renderReplayResults(replayState.replayResults).catch(() => {});
      },
      onToggleGame: (index, wasOpen) => {
        replayState.replayOpenIndex = wasOpen ? null : index;
        saveReturnState("replay", { filter: replayState.replayFilter, openIndex: replayState.replayOpenIndex });
        void renderReplayResults(replayState.replayResults).catch(() => {});
      },
      onTrainMiss: async (game, focus) => {
        const task = rememberHandoff(gameHandoff(game, focus, "practice-missed-move"));
        if (task.persisted === false) setStatus("Task kept in this tab only; browser storage is unavailable", { severity: "warning" });
        if (!game.expected_node_id || !game.repertoire_id) throw new Error("Prepared move unavailable; reopen the repertoire");
        await trainRepertoire(game.repertoire_id, { targetNodeIds: [game.expected_node_id], fresh: true, onlyTargetNodes: true });
      },
      onBuildReply: async (game, focus) => {
        rememberHandoff(gameHandoff(game, focus, "build-reply"));
        const owner = currentOwnerId(), generation = appState.ownerGeneration;
        const isCurrent = () => owner === currentOwnerId() && generation === appState.ownerGeneration;
        const mod = await import("../controllers/replay-actions.js");
        if (!isCurrent()) return;
        await mod.buildReply(game, { editRepertoire,
          getNode: () => buildState.buildNodeById.get(buildState.buildCurrentNodeId),
          isBuildReadOnly, localBoardInfo, onBuildBoardMove, isCurrent });
      },
      onAnalyze: (game, focus) => {
        rememberHandoff(gameHandoff(game, focus, "review-in-analyze"));
        return replayToAnalyze(game);
      },
      onCreatePrep: (game, ply) => {
        const history = game.move_san_history;
        if (!Number.isInteger(ply) || ply < 1 || ply > history.length) return;
        const moves = history.slice(0, ply).map((san, i) => i % 2 === 0 ? `${i / 2 + 1}. ${san}` : san).join(" ");
        return promptImportRepertoire(`${moves} *`, {
          defaultName: `${game.white || "White"} vs ${game.black || "Black"}`.slice(0, 80),
          defaultColor: game.user_color,
          switchToBuild: true,
          fromGame: true,
        });
      },
      onRetry: () => void runLichessCompare(),
    });
  }
  return replayView;
}

async function renderReplayResults(payload, isCurrent = () => true) {
  const view = await ensureReplayView();
  if (isCurrent()) return view.renderReplayResults(payload);
}

async function renderLedgerSkeleton(host) {
  if (!host) return;
  const view = await ensureReplayView();
  host.innerHTML = view.renderLedgerSkeleton();
}

async function renderReplayFailure(message) {
  const view = await ensureReplayView();
  view.renderReplayError(message);
}

// F-06: the Games→Train/Analyze handoff record — source game, the decision
// ply + anchor FEN (the position where the user left prep), the user's side and
// the matched repertoire. Identity covers the whole tuple, so white/black,
// transpositions and different root FENs never interleave.
function gameHandoff(game, focus, reason) {
  return {
    source: "games",
    sourceView: "replay",
    reason,
    gameId: game.lichess_id || null,
    lineUcis: [game.expected_move_uci].filter(Boolean),
    ply: Number(game.departure_ply) || null,
    anchorFen: (focus && focus.fen) || null,
    side: game.user_color === "black" ? "black" : "white",
    repertoireId: game.repertoire_id ?? null,
    targetNodeIds: [game.expected_node_id].filter(Boolean),
  };
}

// Reuse this game's saved review, or load its PGN ready for a first analysis.
async function replayToAnalyze(game) {
  const owner = currentOwnerId(), generation = appState.ownerGeneration;
  const sourceSeq = invalidateAnalysisSource();
  const isCurrent = () => owner === currentOwnerId() && generation === appState.ownerGeneration && sourceSeq === analysisRecallSeq;
  const mod = await import("../controllers/replay-actions.js");
  if (!isCurrent()) return;
  return mod.replayToAnalyze(game, { switchView, orientAnalysisForSelf,
    loadPgnIntoAnalyze, showAnalysisPly, runAnalysis, takeHandoff, setStatus, isCurrent,
    api, recallAnalysis, sourceSeq });
}

  return {
    runLichessCompare, gamesSourceSelection, writeGamesSelection, clearGamesResults,
    resetGamesResults, paintGamesSource, refreshGamesIfBehind, bindGamesSource, renderReplayResults,
    renderLedgerSkeleton, renderReplayFailure, replayToAnalyze, ensureReplayView,
  };
}
