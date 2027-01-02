import { gamesKey } from "../account-keys.js";
import { html } from "../html.js";
import { paintShape, readShape, rememberShape } from "../shape.js";
import { MAX_FETCH } from "../generated/shared-constants.js";
import { countOf } from "../plural.js";
import { appState, buildState, replayState, settingsState } from "../core/state.js";
import { api, currentOwnerId, postJson, setStatus, setStatusError } from "../core/api.js";
import { analysisRecallSeq, invalidateAnalysisSource, recallAnalysis } from "../controllers/analyze-entry.js";
import { localBoardInfo } from "../chess-local.js";
import { lichessGames } from "../lichess-games.js";
import { parseFenBoard, pieceSvg } from "../board/ui.js";
import { saveReturnState, rememberHandoff, takeHandoff } from "../handoff-context.js";
import { askHtml, bindFirstState, paintFirstState } from "./shared/first-state.js";
import { addExternal, normalizeSelection, openSourceComposer, resolveFetchUsernames, selectionChips } from "./shared/source-composer.js";
import { readSourceStore, writeSourceStore } from "./shared/source-store.js";

// Games: the Lichess comparison, its source picker, the ledger and the handoffs
// the ledger's row actions start. Lazy-loaded with the Games page; the functions
// stay at module level and createGamesController binds the shell's state and
// helpers they share, once.

const LEDGER_REGIONS = ["replay-summary", "replay-results"];

let ensureSession, switchView, editRepertoire, isBuildReadOnly, onBuildBoardMove, trainRepertoire,
  orientAnalysisForSelf, loadPgnIntoAnalyze, showAnalysisPly, runAnalysis, openSettingsSection, lichessAccounts, promptImportRepertoire;

export function createGamesController(deps) {
  ({ ensureSession, switchView, editRepertoire, isBuildReadOnly, onBuildBoardMove, trainRepertoire,
    orientAnalysisForSelf, loadPgnIntoAnalyze, showAnalysisPly, runAnalysis, openSettingsSection, lichessAccounts, promptImportRepertoire } = deps);

// `failure` is why Lichess could not be read: the list it would have replaced stays,
// under that message.
async function runLichessCompare({ snapshot, revalidate, failure } = {}) {
  clearTimeout(replayState.replayRetryTimer);
  // This browser reads the games from Lichess; the server checks them against
  // your repertoires (owner-scoped /api/lichess/compare).
  if (!(await ensureSession())) return;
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
    setStatus("Add a Lichess username first.");
    return;
  }
  const countInput = document.getElementById("replay-count");
  const count = snapshot?.count ?? revalidate?.count ?? Math.max(1, Math.min(MAX_FETCH, Number(countInput.value) || 10));
  const button = document.getElementById("lichess-compare-btn");
  replayState.replayCheckBusy = true;
  button.disabled = true;
  button.setAttribute("aria-label", "Checking…");
  button.setAttribute("aria-busy", "true");
  setStatus(snapshot ? "Checking preparation" : "Fetching games from Lichess");
  // Paint the ledger's own rows as bars while the fetch runs, so the panel
  // shows what it will fill instead of the flat pre-check text.
  const skeletonHost = document.getElementById("replay-results");
  void renderLedgerSkeleton(skeletonHost, isCurrent);
  try {
    const { sources, sourceErrors } = snapshot || await lichessGames.recentSources(usernames, count);
    if (!isCurrent()) return;
    // Re-reading public exports must not grade the same games again.
    const external = new Set((selection.external || []).map(name => name.toLowerCase()));
    const unchanged = revalidate && sources.every(({ username, pgn }) =>
      external.has(username.toLowerCase()) || revalidate.sources.some(old => old.username === username && old.pgn === pgn));
    const payload = await postJson("/api/lichess/compare", { count, sources, ...((snapshot || unchanged) && { purpose: "refresh" }) });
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
    const previous = snapshot || revalidate;
    if (!previous || (index != null && previous.ids?.[index] !== payload.games[index]?.lichess_id)) {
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
    if (failure) setStatusError(failure);
  } catch (error) {
    if (isCurrent()) {
      const kept = snapshot ? null : restoreGamesCheck(selection, usernames);
      if (kept) {
        countInput.value = String(kept.count);
        void runLichessCompare({ snapshot: kept, failure: error.message });
      }
      // Lichess says when it will answer again; the check goes on by itself then.
      if (error.retryInMs) replayState.replayRetryTimer = setTimeout(() => {
        if (appState.accountUserId === owner && appState.currentView === "replay" && !replayState.replayCheckBusy) {
          void runLichessCompare(kept ? { revalidate: { ...kept, count } } : {});
        }
      }, error.retryInMs + 250);
      if (kept) return;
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
      button.setAttribute("aria-label", "Check games");
      button.removeAttribute("aria-busy");
      // The sources changed under this check, so its answer was dropped: read the new ones.
      if (!isCurrent()) refreshGamesIfBehind();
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
const checkCacheKey = gamesKey;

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
    // The saved sources are still on their way; their arrival asks again.
    if ("sourcesPending" in appState) return;
    if (appState.currentView !== "replay" || replayState.replaySection === "scout") return;
    const selection = gamesSourceSelection();
    const usernames = resolveFetchUsernames({ selection, linkedAccounts: lichessAccounts(), includeExternal: true });
    if (!usernames.length) return;
    const cached = restoreGamesCheck(selection, usernames);
    // The control names the sample on screen, and the one a newer game is added to.
    if (cached) document.getElementById("replay-count").value = String(cached.count);
    // The linked-account watch cannot vouch for external sources or a
    // partially failed snapshot. Re-read those selections on each visit.
    if (cached && (selection.external?.length || cached.sourceErrors?.length)) {
      void runLichessCompare({ revalidate: cached });
      return;
    }
    const newest = appState.lichessBaselineId;
    const mark = JSON.stringify([appState.accountUserId, selection, usernames, newest]);
    if (cached && (!newest || cached.ids.includes(newest) || gamesAutoChecked === mark)) {
      void runLichessCompare({ snapshot: cached });
      return;
    }
    if (gamesAutoChecked === mark) return;
    gamesAutoChecked = mark;
    void runLichessCompare();
  }, replayState.replayResults ? 400 : 0);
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
    button.setAttribute("aria-label", "Check games");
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
      html`<div class="triage"><section class="ledger card" aria-label="Games to review"><div class="ledger-table" data-ui><div class="ledger-empty empty-state big"><h3>No games checked yet</h3></div></div></section></div>`;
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
  const hasName = lichessAccounts().length || appState.lichessUsername || gamesSourceSelection().external.length;
  // An account's names are unknown, not absent, until its links and settings are read.
  const known = appState.signedIn ? appState.lichessAccounts && settingsState.settings : appState.authKnown;
  if (known && !hasName) rememberShape("games", []);
  // Until then, a page that asked for a name last time asks at once.
  const asks = known ? !hasName : Object.keys(readShape("games") || { ledger: 1 }).length === 0;
  paintFirstState(document.querySelector(".games-panel"), asks ? "name" : "",
    { page: "games", body: () => askHtml({ title: "Where do you go off book?", action: "Check games", link: "Link Lichess" }) });
  if (!appState.authKnown) {
    tray.hidden = true;
    tray.innerHTML = "";
    return;
  }
  const selection = gamesSourceSelection();
  // An added username is a source on its own: Check runs without a linked
  // account (it stayed disabled with only an external username picked).
  appState.gamesExternalCount = normalizeSelection(selection).external.length;
  const compare = document.getElementById("lichess-compare-btn");
  if (compare) compare.disabled = replayState.replayCheckBusy || (!appState.lichessUsername && !appState.gamesExternalCount);
  const { chips } = selectionChips(selection, lichessAccounts());
  tray.hidden = false;
  tray.innerHTML = chips.length ? html`${chips
    .map((c) =>
      c.kind === "self"
        ? html`<span class="src-chip is-self" data-games-chip-self title="Your linked accounts">${c.label}</span>`
        : c.kind === "external"
          ? html`<span class="src-chip" data-games-chip="${c.id}">${c.label}<button type="button" class="src-chip-x" data-games-unpick-external="${c.id}" aria-label="Remove ${c.label} from Games sources">×</button></span>`
          : html`<span class="src-chip" data-games-chip="${c.id}">${c.label}${c.primary ? html` <span class="conn-primary">Primary</span>` : ""}<button type="button" class="src-chip-x" data-games-unpick="${c.id}" aria-label="Remove ${c.label} from Games sources">×</button></span>`
    )}` : "";
}

function bindGamesSource() {
  document.getElementById("games-setup")?.addEventListener("click", (event) => {
    const open = event.currentTarget.getAttribute("aria-expanded") !== "true";
    event.currentTarget.setAttribute("aria-expanded", String(open));
    event.currentTarget.closest(".games-panel").toggleAttribute("data-setup", open);
  });
  document.getElementById("replay-count")?.addEventListener("change", () => void runLichessCompare());
  document.getElementById("games-source-add")?.addEventListener("click", (event) => {
    openGamesComposer(event?.currentTarget || document.getElementById("games-source-add"));
  });
  bindFirstState(document.querySelector(".games-panel"), {
    onLink: () => { openSettingsSection("set-connections").catch(() => {}); },
    onName: async (name) => {
      // The name is the owner's: a visitor needs one before it can be kept.
      if (!(await ensureSession())) return;
      writeGamesSelection(addExternal(gamesSourceSelection(), name));
      clearGamesResults();
      return runLichessCompare();
    },
  });
  document.getElementById("games-source-chips")?.addEventListener("click", (event) => {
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
        // With no linked account, the one name typed into Games is the player's own.
        const typed = gamesSourceSelection().external;
        const own = lichessAccounts().length ? lichessAccounts().map((linked) => linked.username) : typed.length === 1 ? typed : [];
        return own.some((mine) => String(mine || "").toLowerCase() === name);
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
      onOpenGame: (index) => {
        replayState.replayOpenIndex = index;
        saveReturnState("replay", { filter: replayState.replayFilter, openIndex: replayState.replayOpenIndex });
        void renderReplayResults(replayState.replayResults).catch(() => {});
      },
      onTrainMiss: async (game, focus) => {
        const task = rememberHandoff(gameHandoff(game, focus, "practice-missed-move"));
        if (task.persisted === false) setStatus("Kept in this tab only", { severity: "warning" });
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
  if (!isCurrent()) return;
  view.renderReplayResults(payload);
  rememberShape("games", LEDGER_REGIONS);
}

async function renderLedgerSkeleton(host, isCurrent) {
  if (!host || paintShape("games", LEDGER_REGIONS)) return;
  const view = await ensureReplayView();
  if (isCurrent() && replayState.replayCheckBusy) host.innerHTML = view.renderLedgerSkeleton();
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
