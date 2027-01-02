import { stepSmallBoard } from "./board-navigation.js";
import { watchAccountDeletion, wasDeleted } from "./core/account-deletion.js";
import { html } from "./html.js";
import { bindPgnInput, openPgnInput } from "./analyze-pgn-open.js";
import { analysisSelfSide, claimAnalysisSide, orientAnalysisForSelf, orientAnalysisFromPgn, typedNameLanded } from "./analyze-own-side.js";
import "./core/client-log.js";
import { createSyncController } from "./controllers/sync.js";
import "./styles/fonts.css";
import "./styles.css";
import { promptRenameRepertoire } from "./repertoire-rename.js";
import { repertoireLimitMessage } from "./repertoire-limit.js";
import { loadingSide, paintBuildSkeleton, rememberBuildShape } from "./views/build-skeleton.js";
import "./phone.css";
import "./touch.css";
import "./phone-kit.css";
import { keepViewScroll, resetViewScroll, restoreViewScroll } from "./view-scroll.js";
import { bindSheet } from "./phone/sheet.js";
import { lowerSheetOnBack } from "./phone/detail-sheet.js";
import { swapView } from "./view-swap.js";
import { reloadOnReconnect } from "./reconnect.js";
import { prefetchViews } from "./view-prefetch.js";
import { paintPhoneTabs } from "./phone-tabs.js";
import { oauthErrorFromUrl } from "./oauth-errors.js";
import { reportLichessLink } from "./lichess-link.js";
import { countOf } from "./plural.js";
import { createBook, ensureBookLoaded, updateBookline } from "./analyze-book-state.js";
import { announceRepertoireChanged } from "./repertoire-changes.js";
import { createCoverage, runCoverageScanUI, scheduleReplyMeasure } from "./coverage-entry.js";
import { createLibrary } from "./library-entry.js";
import { installE2eHooks } from "./e2e-hooks.js";
import { bindPhoneChrome, clearMaiaIdleTeardown, scheduleMaiaIdleTeardown } from "./phone-entry.js";
import { installMoveLinks } from "./move-links.js";
import { createSharedViewer, forkReadableRepertoire, renderReadOnlyBanner } from "./shared-viewer.js";
import { buildRole } from "./share-roles.js";
import { preloadTrainView } from "./train-entry.js";
import { setTrainBanner } from "./train-banner.js";
import { cancelLuckyDiscovery } from "./train-lucky-control.js";
import { showUndoToast } from "./undo.js";
import { analysisGameName } from "./analyze-name.js";
import { setBoardCaption } from "./board-caption.js";
import { localBoardInfo } from "./chess-local.js";
import { getBuildTree, summarizeBuild } from "./build-tree.js";
import { buildNodeAt, buildNodePath } from "./build-path.js";
import { bindUnlocks } from "./engine-unlock.js";
import { createBoardController } from "./board/board-controller.js";
import { hideAnalysisRetrySave, refreshAnalyzeRecovery } from "./analyze-recovery.js";
import { loadReturnState, setHandoffOwner } from "./handoff-context.js";
import { activateWorkspaceTab, opensElsewhere, parseWorkspaceLocation, serializeWorkspaceLocation, trainQueueRepertoireId, workspaceLocationFromState } from "./workspace-url.js";
import { createAnalyzeRestore } from "./controllers/analyze-restore.js";
import { bindCommandPalette, closePalette, createPalette, dismissTransientOverlays, openPalette, paletteIsOpen } from "./palette.js";
import { BUILD_DOCK_TABS, buildDockFolded, buildDockTab, buildProvisionalNode,
  isBuildReadOnly, explorerDrawerOpen, explorerEvalEngine, undoBuildEdit, queueBuildAdd,
  reloadOpenBuildTree, renderBuilderTree, renderBuildSync, setBuildInspector, setBuildSync,
  setBuildView, setExplorerDb, showBuildNodeLabel, startBuildLive, buildView, explorerDb, storedBuildDockTab } from "./build-entry.js";
import { hasPendingBuildOpsFor, resolveBuildId } from "./build-ops.js";

import { paintDockOptions } from "./dock-options.js";

const BUILD_PANE_KEY = "pf.buildPane";
import { isPendingActionId, restoredAuthHref, signInNotice, stripSignedInParam, takeAuthReturn, takePendingAction } from "./auth-gate.js";
import { paintShape } from "./shape.js";
import { storedSession } from "./controllers/session-store.js";
import { FILTERS_FROM, LIBRARY_REGIONS } from "./views/library-regions.js";
import { clearTeamDetail, loadTeamsWithShell } from "./views/teams-loading.js";
import { acceptRepertoireListing, cachedRepertoireList, finishRepertoireDelete, ownRepertoire, refreshRepertoireListing } from "./repertoire-listing.js";
import { LAST_BUILD_KEY, buildPlace, readLayoutPref, startDraft } from "./build-layout-prefs.js";
import { retryTrainEntry, trainRouteMatches } from "./train-route-failure.js";

import { START_FEN, files, appState, analysisState, buildState, replayState, teamsState, trainState, boards, notices } from "./core/state.js";
import { provideApp } from "./core/app-context.js";
import { activeBoardController, activeViewName, api, currentOwnerId, keepaliveHeaders, postJson, setStatus, setStatusError } from "./core/api.js";
import { applyAllAppearancePrefs, loadPrefs, pref, syncThemeToggle, toggleTheme } from "./core/prefs.js";
import { applyTheme } from "./theme.js";
import { enterOnce, settleEntrances } from "./list-enter.js";
import { showConfirmModal, showInputModal } from "./core/modals.js";
import { closeOverlayOnBack, isPopoverOpen } from "./core/dialog.js";
import { openOverflowMenu } from "./core/overflow-menu.js";
import { hooks } from "./core/hooks.js";
import { PIECE_SETS, PIECE_STYLE_KEY, boardInfo, isPromotionMove, legalMoveFor, legalTargetsFrom,
  parseFenBoard, pieceLabel, pieceSvg, renderAnnotations, renderPieceStylePicker, renderPrefsToggles,
  resolveBoardMove } from "./board/ui.js";
import { installSoundUnlock, moveCue, playSound } from "./core/sound.js";
import { engineWidget, setEngineOn, syncEngineForView, engineWantedIn,
  paintEngineBanners, setEngineWidgetImport } from "./core/engine.js";
import { preloadCoach } from "./coach/coach-loader.js";
import { createAccountEntry } from "./account-entry.js";
import { bindEvalChart, createAnalyzeView, ensureAnalyzeView, ensureMoveTreeRenderer, preloadAnalyzeView,
  renderAnalysisTree, analyzeView, refreshReportFromBook, repaintAnalysisSide } from "./views/analyze-loader.js";
import { readTextFile } from "./read-text-file.js";
import { createAnalyzeEntry, analysisRecallSeq } from "./controllers/analyze-entry.js";

// A controller chunk loaded on first use. `via(name)` calls straight through once it
// has loaded and waits for it before that; a failed load is retried on the next call.
function lazyModule(load) {
  const lazy = { current: null, loading: null };
  lazy.load = () => (lazy.loading ||= load().then((mod) => (lazy.current = mod)).catch((error) => {
    lazy.loading = null;
    throw error;
  }));
  lazy.via = (name) => (...args) => (lazy.current
    ? lazy.current[name](...args)
    : lazy.load().then((loaded) => loaded[name](...args)));
  return lazy;
}

// Teams: loaded with the Teams view, but the shell needs its entry points
// early (the rail, a ?join= link, a resumed sign-in action).
const teamsLazy = lazyModule(() => import("./views/teams-controller.js").then((mod) => mod.createTeamsController({
  switchView, editRepertoire, refreshDashboardRepertoires, requireAccount,
})));
const viaTeams = teamsLazy.via;
const loadTeams = () => loadTeamsWithShell(viaTeams("loadTeams"));
const hideTeamDetail = () => clearTeamDetail(teamsLazy.current?.renderTeamsList);
const createTeam = viaTeams("createTeam");

// The Library entry: its chunk, the listing load and PGN import. Bound in init,
// owned by library-entry.js.
let libraryEntry = null;
const viaLibrary = (name) => (...args) => libraryEntry[name](...args);
const refreshDashboardRepertoires = viaLibrary("refreshDashboardRepertoires");
const ensureDashboardView = viaLibrary("ensureDashboardView");
const loadDashboard = viaLibrary("loadDashboard");
const defaultRepertoireNameFromPgn = viaLibrary("defaultRepertoireNameFromPgn");
const importRepertoireFromPgnText = viaLibrary("importRepertoireFromPgnText");

// Coverage (Build inspector) and the shared-repertoire viewer: bound in init,
// owned by coverage-entry.js and shared-viewer.js.
let coverageEntry = null;
let sharedViewer = null;

// Sign-in + the Lichess identity (account-entry.js) and the Analyze entry
// points (controllers/analyze-entry.js). Both are imported at boot: the account
// chip, the auth gate, every owner-scoped action and the PGN drawer use them
// before any lazy chunk is fetched.
let accountEntry = null;
function accountService() {
  if (!accountEntry) throw new Error("Account controller is not initialized");
  return accountEntry.accountService();
}
const viaAccount = (name) => (...args) => accountEntry[name](...args);
const getStoredLichessUsername = viaAccount("getStoredLichessUsername");
const setLichessUsername = viaAccount("setLichessUsername");
const refreshAuthProviders = viaAccount("refreshAuthProviders");
const ensureSession = viaAccount("ensureSession");
const requireAccount = viaAccount("requireAccount");
const openAuthModal = viaAccount("openAuthModal");
const onAccountChipClick = viaAccount("onAccountChipClick");
const isAccountMenuOpen = viaAccount("isAccountMenuOpen");
const refreshAuthStatus = viaAccount("refreshAuthStatus");
const syncReplayControls = viaAccount("syncReplayControls");
const refreshLichessStatus = viaAccount("refreshLichessStatus");
const startLichessOAuth = viaAccount("startLichessOAuth");
const noteLichessActivity = viaAccount("noteLichessActivity");
const lichessAccounts = viaAccount("lichessAccounts");

let analyzeEntry = null;
const viaAnalyzeEntry = (name) => (...args) => analyzeEntry[name](...args);
const fetchMyLichessGame = viaAnalyzeEntry("fetchMyLichessGame");
const loadAnalysisHistory = viaAnalyzeEntry("loadAnalysisHistory");
const invalidateAnalysisSource = viaAnalyzeEntry("invalidateAnalysisSource");
const openAnalyzeGame = viaAnalyzeEntry("openAnalyzeGame");

// Settings: the view chunk, its readiness gate and the /api/settings actions.
const settingsLazy = lazyModule(() => import("./views/settings-controller.js").then((mod) => mod.createSettingsController({
  switchView, accountEntry, refreshLichessStatus, startLichessOAuth,
  get analyzeSession() { return analyzeLazy.current; },
  explorerEvalEngine, explorerDrawerOpen, refreshExplorerPanel,
})));
const viaSettings = settingsLazy.via;
const preloadSettingsView = viaSettings("preloadSettingsView");
const loadSettings = viaSettings("loadSettings");
const whenSettingsReady = viaSettings("whenSettingsReady");
const openSettingsSection = viaSettings("openSettingsSection");

// Scout: the report, its source tray and the Start guard. Loaded on first use;
// the shell paints the tray and wires Start at boot, so those wait for it.
const scoutLazy = lazyModule(() => import("./views/scout-controller.js").then((mod) => mod.createScoutController({
  ensureSession, switchView, editRepertoire, createRepertoirePrompt, buildProvisionalNode,
  hardFlushBuild, selectBuildNode, resolveBuildId, setBuildSync, queueBuildAdd, openAnalyzeGame,
  startLichessOAuth, lichessAccounts,
  openTrainPlayTwin: (opts) => loadTrainSession().then((train) => train.openPlayTwin(opts)),
})));
const viaScout = scoutLazy.via;
const paintScoutSource = viaScout("paintScoutSource");
const bindScoutSource = viaScout("bindScoutSource");
const showScoutReport = viaScout("showReport");
const preloadScoutUi = viaScout("preloadScoutUi");
const ensureScoutView = viaScout("ensureScoutView");

// Games: the comparison, its source tray and the ledger's row actions. Loaded
// on first use; the shell needs the entry points at boot (the tray paint, the
// Check button), so every one of them waits for the chunk.
const gamesLazy = lazyModule(() => import("./views/games-controller.js").then((mod) => mod.createGamesController({
  ensureSession, switchView, editRepertoire, isBuildReadOnly, onBuildBoardMove, trainRepertoire,
  promptImportRepertoire: viaLibrary("promptImportRepertoireFromPgn"),
  orientAnalysisForSelf, loadPgnIntoAnalyze, showAnalysisPly, runAnalysis, openSettingsSection, lichessAccounts,
})));
const viaGames = gamesLazy.via;
const runLichessCompare = viaGames("runLichessCompare");
const paintGamesSource = viaGames("paintGamesSource");
const refreshGamesIfBehind = viaGames("refreshGamesIfBehind");
const bindGamesSource = viaGames("bindGamesSource");
const preloadReplayView = viaGames("ensureReplayView");


let _buildGenReady = null;
function preloadBuildGen() {
  if (!_buildGenReady) {
    _buildGenReady = import("./engine/build-generate-runner.js").catch((err) => {
      _buildGenReady = null;
      throw err;
    });
  }
  return _buildGenReady;
}


const BoardController = createBoardController({
  pref, renderAnnotations, files, isPromotionMove, resolveBoardMove, legalMoveFor,
  pieceSvg, parseFenBoard, playSound, moveCue, pieceLabel, legalTargetsFrom,
});


// The engine widget loads on first open (core/engine.js keeps the facade).
setEngineWidgetImport(() => import("./controllers/engine-widget.js"));

// The repertoire editor lives in controllers/build-session.js, loaded with the Build view.
// Its wrappers resolve the lazy module on call, so they can exist before it loads
// (the sync controller below takes some of them).
const buildLazy = lazyModule(() => import("./controllers/build-session.js").then((mod) => mod.createBuildSession({
  captureBuildContext, closeRepertoireContextMenu, ensureBuildView, handleRepertoireContextAction, preloadBuildGen,
  renderBuildRepHeader, updateBuildReadOnlyUi,
})));
const loadBuildSession = buildLazy.load;
const viaBuildSession = buildLazy.via;
const buildBranchContext = viaBuildSession("buildBranchContext");
const buildBranchKey = viaBuildSession("buildBranchKey");
const buildGoBack = viaBuildSession("buildGoBack");
const buildGoForward = viaBuildSession("buildGoForward");
const buildGoRoot = viaBuildSession("buildGoRoot");
const buildGoToEnd = viaBuildSession("buildGoToEnd");
const createRepertoirePrompt = viaBuildSession("createRepertoirePrompt");
const hydrateBuild = viaBuildSession("hydrateBuild");
const onBuildBoardMove = viaBuildSession("onBuildBoardMove");
const openDockOptions = viaBuildSession("openDockOptions");
const openBuildMenu = viaBuildSession("openBuildMenu");
const openNodeContextMenu = viaBuildSession("openNodeContextMenu");
const paintExplorerEvals = viaBuildSession("paintExplorerEvals");
const paintInspectorScope = viaBuildSession("paintInspectorScope");
const refreshExplorerPanel = viaBuildSession("refreshExplorerPanel");
const saveBuildAnnotations = viaBuildSession("saveBuildAnnotations");
const scheduleExplorerRefresh = viaBuildSession("scheduleExplorerRefresh");
const selectBuildNode = viaBuildSession("selectBuildNode");
const setBuildDockFolded = viaBuildSession("setBuildDockFolded");

const syncController = createSyncController({ captureBuildContext, hydrateBuild });
const {
  scheduleBuildFlush, settleBuildOutbox, hardFlushBuild, beaconFlushBuild, discardBuildOps, queueTrainAttempt,
  markTrainPositionDirty, beaconFlushTrain, flushTrainSync,
  persistOutbox, restoreOutbox, moveOutbox, flushAllPendingForSignOut,
} = syncController;


let workspaceUrlReady = false;
// Stepping through a line rewrites the address on every move, and a browser takes
// only so many of those (Safari throws after 100): fast steps share one write.
const URL_WRITE_GAP_MS = 300;
let urlWrittenAt = 0;
let urlWriteTimer = null;
let workspaceNavigationSeq = 0;
let deferTrainEntry = false; function invalidateTrainEntries() { trainState.trainEntryVersion = (trainState.trainEntryVersion || 0) + 1; }
// Set when the user picks a page while boot is still awaiting auth / the
// workspace: restoreWorkspaceLocation must not then snap them back to the URL
// the page loaded with (a Scout click during boot landed on the dashboard).
let navigatedDuringBoot = false;


function syncWorkspaceUrl({ push = false } = {}) {
  if (!workspaceUrlReady || typeof window === "undefined") return;
  // The location reads the shell's view and the train, replay, build and analysis slices.
  const { training, smart, trainResult, trainPendingRoute, trainingRepertoireId } = trainState, { buildLoading, buildLoadTarget, build } = buildState, loc = workspaceLocationFromState({ currentView: appState.currentView, training, smart, trainResult, trainPendingRoute, trainingRepertoireId, replaySection: replayState.replaySection, scoutReport: replayState.scoutReport, buildLoading, buildLoadTarget, build, analysisPly: analysisState.analysisPly, analysisNodePath: analysisState.analysisNodePath, analysis: analysisState.analysis, buildNodePath: buildLoading ? null : buildNodePath(buildState.buildNodeById, buildState.buildCurrentNodeId) });
  // Until its tree lands, an address keeps the position it asked for.
  const asked = parseWorkspaceLocation(window.location.href);
  if (buildLoading && loc.view === "build" && asked.view === "build" && asked.repertoireId === String(loc.repertoireId)) loc.node = asked.node;
  const href = serializeWorkspaceLocation(loc, window.location.href);
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current === href) return;
  if (push) return history.pushState(loc, "", href);
  const wait = urlWrittenAt + URL_WRITE_GAP_MS - Date.now();
  if (wait > 0) {
    urlWriteTimer ??= setTimeout(() => { urlWriteTimer = null; syncWorkspaceUrl(); }, wait);
    return;
  }
  urlWrittenAt = Date.now();
  history.replaceState(loc, "", href);
}


// The URL owns the route on every reload: restoreWorkspaceLocation reads it and
// switches to it, so the static markup's view-dashboard default is only ever a
// first paint — never a route the user is sent to. What a deep link DOES need is
// for that default to be invisible, so hold the boot shell until the real view is
// painted. The hold ships hidden in index.html (nothing flashes before JS runs)
// and only shows a status for a slow server.
let bootHold = null;
let bootHeld = false;

function holdBootView() {
  bootHold = document.getElementById("boot-hold");
  bootHeld = !!bootHold;
  // A server that was asleep takes a while to answer: past a few seconds the
  // hold says so, instead of a spinner that reads as stuck.
  if (bootHeld) globalThis.setTimeout(() => {
    if (bootHeld) bootHold.hidden = false;
  }, 6000);
}

function releaseBootView() {
  if (!bootHeld) return;
  bootHeld = false;
  if (bootHold) bootHold.remove();
  bootHold = null;
}

async function restoreWorkspaceLocation() {
  if (navigatedDuringBoot) {
    // The user already moved on: stay there, re-entering the page so it loads
    // with the now-known session (it may have painted signed-out mid-boot),
    // and record it in the URL.
    switchView(appState.currentView);
    syncWorkspaceUrl();
    return;
  }
  const loc = parseWorkspaceLocation(window.location.href);
  // A share link opens Repertoire itself (shared-viewer.js), on its own tree.
  if (loc.view === "build" && new URL(window.location.href).searchParams.has("shared")) return;
  // F-06 return state: coming back to Games (even after a reload) restores the
  // selected game and the active filter, so the source page is where you left it.
  const replayReturn = loadReturnState("replay");
  if (replayReturn) {
    if (typeof replayReturn.filter === "string" && replayReturn.filter) {
      replayState.replayFilter = replayReturn.filter;
    }
    if (replayReturn.openIndex === null || Number.isFinite(replayReturn.openIndex)) {
      replayState.replayOpenIndex = replayReturn.openIndex;
    }
  }
  if (loc.view === "replay" && loc.replaySection) {
    replayState.replaySection = loc.replaySection;
    if (loc.replaySection === "scout") showScoutReport(loc.scoutReport || null);
  }
  const queueLink = loc.view === "train" && appState.signedIn && (loc.repertoireId || loc.trainMode === "smart");
  // Entering Repertoire opens what the address names behind its own skeleton.
  deferTrainEntry = loc.view === "train"; switchView(loc.view, { fromUrl: true }); deferTrainEntry = false;
  // Each page shows its own loading state from here on, instead of a blank one. Two
  // wait a moment: Analyze for the game it puts back, a drill for its board below.
  if (loc.view !== "analyze" && !queueLink) releaseBootView();
  if (loc.view === "analyze") { const linked = await restoreAnalyzeSession(loc.ply, loc.node, appState.signedIn && loc.gameId); if (!linked) void resumeAnalysis(analysisRecallSeq).catch(() => {}); }
  // #/train is Train Home; a link that names a repertoire opens its Due queue,
  // with that scope on the session's chip. A failed chunk leaves a retry instead of an inert skeleton.
  if (loc.view === "train" && (loc.repertoireId || loc.trainMode === "smart")) trainState.trainPendingRoute = { repertoireId: loc.repertoireId || null, trainMode: loc.trainMode || "smart" }; const enterTrain = async (stillActive) => { if (!stillActive()) return; (await loadTrainSession()).syncTrainControls(); if (!stillActive()) return; void loadTrainRepertoireOptions().catch(() => {}); if (!queueLink) return; const opening = openTrain({ mode: loc.trainMode || "smart", repertoireId: loc.repertoireId, roundId: loc.roundId, isCurrent: stillActive }); setTimeout(releaseBootView); await opening; };
  if (loc.view === "train") await retryTrainEntry(() => appState.currentView === "train" && trainRouteMatches(loc), enterTrain);
}

// Entering Repertoire with nothing open: the repertoire the address names (Train's,
// carried into Build's link), else the one last open here, else the last edited.
async function openBuildRepertoire() {
  const nothingOpen = () => appState.signedIn && !appState.sharedToken && !shownOrLoadingRepertoireId();
  if (!nothingOpen()) return;
  let id = parseWorkspaceLocation(window.location.href).repertoireId;
  if (!id) {
    const seq = workspaceNavigationSeq;
    // Until the listing is read, the panel is loading: an account's repertoires
    // are unknown, not absent.
    if (!repertoiresKnown()) {
      buildState.buildLoadTarget = null;
      setBuildLoading(true);
    }
    const listing = await cachedRepertoireList(appState, api, currentOwnerId()).catch(() => null);
    if (seq !== workspaceNavigationSeq || !nothingOpen()) {
      if (buildState.buildLoading && !buildState.buildLoadTarget && appState.currentView !== "build") setBuildLoading(false);
      return;
    }
    // A repertoire being started is still on its screen.
    if (listing && startDraft()) return buildState.buildLoading ? setBuildLoading(false) : paintBuildEmpty();
    const reps = (listing || []).filter((rep) => !appState.pendingRepDeletes.has(String(rep.id)));
    const last = readLayoutPref(LAST_BUILD_KEY);
    id = (reps.find((rep) => String(rep.id) === last) || reps[0])?.id;
    if (!id && buildState.buildLoading) setBuildLoading(false);
    if (!listing) return libraryEntry.showBuildError(openBuildRepertoire);
  }
  if (!id) return;
  void editRepertoire(id, null, { fromUrl: true });
  syncWorkspaceUrl();
}

function repertoiresKnown() {
  return appState.signedIn ? appState.repertoireListGeneration === (appState.ownerGeneration || 0) : appState.authKnown;
}

// The repertoire Build shows, or the one it is loading (A → B → A while B is
// still loading must open A again, not let B land).
function shownOrLoadingRepertoireId() {
  return buildState.buildLoading ? buildState.buildLoadTarget : buildState.build?.repertoire_id;
}

// Recent analyses are the owner's: shown and (when open) loaded only while
// signed in. Runs on entering Analyze and whenever the signed-in owner changes,
// so a sign-in made on the page lists that account's analyses at once.
function syncAnalysisHistoryDrawer({ entering = false } = {}) {
  const drawer = document.getElementById("history-drawer");
  if (!drawer) return;
  drawer.hidden = !appState.signedIn;
  const wide = window.matchMedia?.("(min-width: 861px)").matches;
  // With no game the panel's first job is to take one: the PGN box is open.
  const pgn = document.getElementById("pgn-drawer");
  if (entering && wide && pgn && !document.getElementById("pgn-input").value && document.getElementById("analysis-results").hidden) pgn.open = true;
  // Opening it the first time on a desktop fires its toggle, which loads the list.
  const ship = entering && appState.signedIn && !drawer.dataset.shipped && !drawer.open && wide;
  if (entering && appState.signedIn) drawer.dataset.shipped = "1";
  if (ship) {
    drawer.dataset.autoOpened = "1";
    drawer.open = true;
  }
  else if (appState.signedIn && drawer.open && (entering || appState.currentView === "analyze")) loadAnalysisHistory();
}

// In-page route changes (back/forward and location.hash) take the same path as
// boot restore: switch the view, then rebuild Train's queue for the URL's
// repertoire. Without this, ?rep= only took effect on a full reload. Coming
// back to the repertoire the queue already drills keeps the live session.
async function handleWorkspacePopstate() {
  const loc = parseWorkspaceLocation(window.location.href), from = appState.currentView;
  if (loc.view === "replay" && loc.replaySection) {
    replayState.replaySection = loc.replaySection;
    if (loc.replaySection === "scout") showScoutReport(loc.scoutReport || null);
  }
  // Back/forward (or an edited hash) naming another repertoire opens it: the
  // editor showing a different tree than its URL survived only until a reload.
  if (loc.view === "build" && loc.repertoireId && appState.signedIn &&
      loc.repertoireId !== shownOrLoadingRepertoireId()) {
    await editRepertoire(loc.repertoireId, null, { fromUrl: true });
    return;
  }
  const trainMode = loc.trainMode || "smart", trainNeedsQueue = loc.view === "train" && appState.signedIn && (loc.repertoireId ? loc.repertoireId !== trainQueueRepertoireId(trainState) || trainMode !== trainState.trainMode : loc.trainMode === "smart" && (!trainState.smart?.mixed || trainState.trainResult)); deferTrainEntry = trainNeedsQueue; switchView(loc.view, { fromUrl: true }); deferTrainEntry = false;
  if (from !== loc.view) restoreViewScroll(loc.view, () => appState.currentView === loc.view);
  // An unknown route lands on the Library: the address says so too.
  if (loc.view === "dashboard") syncWorkspaceUrl();
  // Back/forward to an Analyze position puts the board there, the same way boot does.
  // A position off the mainline has no ply, so it is what the URL names; otherwise
  // the ply does. The path is compared against the current position's path, not an
  // internal id, so a history entry is the same fact on both sides.
  if (loc.view === "analyze") {
    const current = selectedNodePath();
    if (appState.signedIn && loc.gameId && loc.gameId !== analysisState.analysis?.game_id) await restoreAnalyzeSession(loc.ply, loc.node, loc.gameId);
    else if (loc.node && loc.node !== current) await restoreAnalysisNodePath(loc.node);
    else if (!loc.node && loc.ply && loc.ply !== analysisState.analysisPly) await showAnalysisPly(loc.ply);
  }
  // The same tree at another position: a link pasted over this one, or Back.
  if (loc.view === "build" && loc.node && !buildState.buildLoading && loc.node !== buildNodePath(buildState.buildNodeById, buildState.buildCurrentNodeId)) {
    await selectBuildNode(buildNodeAt(buildState.build?.nodes || [], loc.node), { revealSelection: true });
  }
  if (loc.view === "train" && !loc.repertoireId && !loc.trainMode) { invalidateTrainEntries(); delete trainState.trainPendingRoute; }
  if (trainNeedsQueue) await retryTrainEntry(() => appState.currentView === "train" && trainRouteMatches(loc), async (stillActive) => { void loadTrainRepertoireOptions().catch(() => {}); const opening = openTrain({ mode: trainMode, repertoireId: loc.repertoireId, roundId: loc.roundId, isCurrent: stillActive }), entryVersion = trainState.trainEntryVersion; if ((await opening) === false && entryVersion === trainState.trainEntryVersion && stillActive()) syncWorkspaceUrl(); });
}

function setReplaySection(section, { focus = false, syncUrl = true } = {}) {
  const next = section === "scout" ? "scout" : "games";
  // Games ↔ Scout is a page change for the user even though both live in the
  // replay view: an error from one must not follow them to the other.
  if (replayState.replaySection && replayState.replaySection !== next) notices.clearStatusOnNavigate();
  replayState.replaySection = next;
  if (next === "games" && appState.currentView === "replay") refreshGamesIfBehind();
  resetViewScroll();
  document.querySelectorAll("[data-replay-panel]").forEach((panel) => {
    const active = panel.dataset.replayPanel === next;
    const entering = active && panel.hidden;
    panel.hidden = !active;
    panel.setAttribute("aria-hidden", String(!active));
    if (entering) enterOnce(panel);
  });
  // The rail's Games/Scout entries are per-section; the phone bar is painted
  // by paintPhoneTabs, which knows Scout lives behind More.
  document.querySelectorAll(".tab[data-replay-section]:not([data-review-tab])").forEach((button) => {
    const active = button.dataset.replaySection === next;
    button.classList.toggle("is-active", active && appState.currentView === "replay");
    button.setAttribute("aria-current", active && appState.currentView === "replay" ? "page" : "false");
  });
  paintPhoneTabs(appState.currentView, next);
  syncPageTitle();
  // Scout is a section of Replay, and its view chunk carries its own stylesheet
  // (views/scout.css). Load it as soon as the section is shown so the pre-Start
  // panel is styled by the same rules as every other state, rather than rendering
  // on the eager sheet alone until the first click pulls the chunk in.
  if (next === "scout") preloadScoutUi().catch(() => {});
  if (focus) {
    document.querySelector(`[data-replay-panel="${next}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // The replay section is part of the deep link (#/games vs #/scout). Sync it
  // on every section change — plain pushState, not a navigation — so refresh
  // and back/forward restore the right panel without a reload loop.
  if (syncUrl && appState.currentView === "replay") syncWorkspaceUrl({ push: true });
}

// Top-bar title follows the primary navigation (prototype IA labels). The
// replay view is titled by its active section (Games vs Scout).
const VIEW_TITLES = {
  dashboard: "Library",
  build: "Repertoire",
  analyze: "Analyze",
  train: "Train",
  replay: "Games",
  teams: "Teams",
  settings: "Settings",
};

// No visible page title (the active nav item names the page): the document
// title carries it for tabs, history and screen readers.
function syncPageTitle() {
  const page = appState.currentView === "replay"
    ? (replayState.replaySection === "scout" ? "Scout" : "Games")
    : VIEW_TITLES[appState.currentView] || "";
  document.title = page ? `${page} · PrepForge Chess` : "PrepForge Chess";
  syncViewHeads();
}

// Analyze: the loaded game's name (PGN headers, else the recalled analysis) in
// the bar under the board, which is the one place on the page that names it.
// Empty while no game is loaded, so nothing stands in the bar.

function syncAnalysisGameName() {
  setBoardCaption(analysisGameName(analysisState, document.getElementById("pgn-input")?.value || ""));
}

// Per-view chrome that lives inside the pages: Analyze's game on the board, the
// Repertoire header's size summary, and (phones) the More sheet's Library mirror
// of Import.
const buildHeadTitles = new WeakMap();
function syncViewHeads() {
  document.querySelectorAll("[data-lib-mirror]").forEach((item) => { item.hidden = appState.currentView !== "dashboard"; });
  if (appState.currentView === "analyze") syncAnalysisGameName();
  const nameEl = document.getElementById("build-rep-name");
  if (!nameEl) return;
  const build = buildState.build;
  // Two repertoires open in two tabs tell apart by name.
  if (build?.name && !buildState.buildLoading && appState.currentView === "build") document.title = `${build.name} · PrepForge Chess`;
  if (!build || isBuildReadOnly()) { nameEl.title = ""; return; }
  const tree = getBuildTree(build);
  let title = buildHeadTitles.get(tree);
  if (!title) {
    const { moves, lines, train } = summarizeBuild(build, tree);
    title = `${countOf(lines, "line")} · ${countOf(moves, "move")} · ${train} to train`;
    buildHeadTitles.set(tree, title);
  }
  if (nameEl.title !== title) nameEl.title = title;
}

function switchView(name, { fromUrl = false, blank = false } = {}) {
  workspaceNavigationSeq += 1;
  const previousView = appState.currentView;
  if (!fromUrl && !workspaceUrlReady) navigatedDuringBoot = true;
  if (previousView !== name) keepViewScroll(previousView);
  if (name !== "train" || name === "train" && !trainState.trainEntering) {
    invalidateTrainEntries();
    delete trainState.trainPendingRoute;
    cancelActiveTrainStart();
  }
  if (appState.currentView === "teams" && name !== "teams") teamsLazy.current?.invalidateRequests();
  if (appState.currentView !== name) notices.clearStatusOnNavigate();
  if (name !== "analyze") {
    analyzeLazy.current?.positionCoach.cancel();
    analyzeView?.endReview?.();
  }
  appState.currentView = name;
  paintBuildEmpty();
  libraryEntry?.followView(name, !fromUrl && previousView === name);
  // Navigating is user activity; if the Lichess watch is running, switching to
  // Analyze (where a fresh game matters most) tightens the poll cadence briefly.
  noteLichessActivity();
  document.querySelectorAll(".tab").forEach((button) => {
    const replayMatch = name === "replay"
      ? button.dataset.replaySection === (replayState.replaySection || "games")
      : !button.dataset.replaySection;
    const active = button.dataset.view === name && replayMatch;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
  paintPhoneTabs(name, replayState.replaySection);
  syncPageTitle();
  swapView(document.querySelectorAll(".view"), `view-${name}`, { animate: !bootHeld, onSwap: resetViewScroll });
  if (!fromUrl) syncWorkspaceUrl({ push: true });
  if (name === "replay") setReplaySection(replayState.replaySection, { syncUrl: false });
  if (name === "analyze") {
    preloadCoach().catch(() => {});
    preloadAnalyzeView().catch(() => {});
    if (!fromUrl) void resumeAnalysis(analysisRecallSeq).catch(() => {});
  }
  if (name !== "build") coverageEntry?.coverageView?.stopAutomatic();
  if (name === "build") {
    preloadBuildView().catch(() => {});
    if (!blank) void openBuildRepertoire();
  }
  if (name === "train") {
    preloadTrainView().catch(() => {});
    if (!deferTrainEntry && !trainState.trainEntering) void retryTrainEntry(() => appState.currentView === "train", async () => { if (previousView !== name) await (await loadTrainSession()).comeBack(); await loadTrainRepertoireOptions(); const loc = parseWorkspaceLocation(window.location.href), mode = loc.trainMode || "smart", needsQueue = loc.repertoireId ? loc.repertoireId !== trainQueueRepertoireId(trainState) || mode !== trainState.trainMode : loc.trainMode === "smart" && (!trainState.smart?.mixed || trainState.trainResult); if (appState.currentView === "train" && appState.signedIn && needsQueue) await openTrain({ mode, repertoireId: loc.repertoireId, roundId: loc.roundId }); });
  }
  if (name === "replay") {
    preloadReplayView().catch(() => {});
  }
  if (name === "settings") {
    preloadSettingsView().catch(() => {});
    loadSettings();
  }
  // Warm the Analyze book (active repertoire trees) so the first explored move
  // can be matched without waiting on the lazy load.
  // Recent analyses are owner-scoped: signed out the drawer is absent; signed
  // in it ships open on a desktop, so it loads on entry (not only on a manual
  // toggle) and an idle panel offers the games to reopen instead of a coach
  // line over blank tone. On a phone it lives in the Games sheet, closed.
  if (name === "analyze") syncAnalysisHistoryDrawer({ entering: true });
  if (name === "analyze" && appState.signedIn) {
    // Revalidate team and direct grants on entry, including remote revocations.
    ensureBookLoaded(previousView !== name)
      .then(() => { updateBookline(); refreshReportFromBook(); })
      .catch(() => { /* best-effort */ });
  }
  // Entering dashboard loads the chunk; signed-in users refresh counters, except a
  // boot restore of the view loadSignedInWorkspace just loaded. Moves and answers go first.
  if (name === "dashboard") {
    ensureDashboardView().catch(() => {});
    if (appState.signedIn && !(fromUrl && previousView === name)) {
      Promise.all([settleBuildOutbox(), trainState.trainSync.pending.length ? flushTrainSync() : null]).then(() => loadDashboard())
        .catch(() => { /* counters refresh is best-effort */ });
    }
  }
  // Entering Teams (re)loads the caller's teams + shared list.
  if (name === "teams") {
    // Signed out, loadTeams() makes no API call and paints the sign-in state;
    // skipping it left a deep link to #/teams on the bare "Choose a team" shell.
    loadTeams().catch(() => { /* best-effort */ });
  }
  if (name === "build") scheduleExplorerRefresh();
  // One engine session, shown inside whichever view owns a board: Build's
  // Explorer or Analyze's Evaluation card. Each view remembers its own on/off;
  // views without an analysis board close it.
  syncEngineForView(name, { from: previousView });
}


// `hint` is an on-demand tooltip on a number/text field's label; `onInput`
// (values, overlay) runs on open and on every change — e.g. to repaint a live
// note (a `note` field is addressable as [data-note="<name>"]). `onSubmit`
// (values, close) lets a caller run its request while the dialog holds the
// pending state: it calls `close(values)` on success, or returns/throws to leave
// the form open for another try.


let buildLoadSeq = 0;
async function editRepertoire(repertoireId, nodeId = null, { fromUrl = false } = {}) {
  // Picking a repertoire is navigation; a URL restore must not push over its entry.
  workspaceNavigationSeq += 1;
  if (!workspaceUrlReady) navigatedDuringBoot = true;
  // An optional `nodeId` opens the builder at that position (Analyze's "Open
  // repertoire" link); without one it opens where the player last stood in it.
  // The Repertoire view opens NOW with a skeleton; the tree fills in when the
  // load lands (it used to sit on the previous page for seconds).
  const loadSeq = ++buildLoadSeq;
  buildState.buildLoadRequest?.abort();
  // The repertoire this load opens. Until it lands appState.build is still the
  // previous tree, so a route back to that tree must not read as "already open".
  buildState.buildLoadTarget = repertoireId;
  buildState.buildFailed = false;
  const path = (fromUrl && parseWorkspaceLocation(window.location.href).node) || buildPlace(repertoireId);
  setBuildLoading(true);
  if (!fromUrl) syncWorkspaceUrl({ push: true });
  let request = null;
  try {
    // Unsaved moves are on the device under their own repertoire, so a save that
    // fails keeps no other repertoire shut. This one's go first: its tree then
    // comes back with them.
    if (hasPendingBuildOpsFor(repertoireId)) await settleBuildOutbox();
    if (loadSeq !== buildLoadSeq) return;
    appState.sharedToken = null;
    request = new AbortController();
    buildState.buildLoadRequest = request;
    // Fetch the tree renderer alongside the repertoire, not after it arrives.
    ensureMoveTreeRenderer().catch(() => {});
    const payload = await api(
      `/api/build/load?repertoire_id=${encodeURIComponent(repertoireId)}`,
      { signal: request.signal, responseType: "large-json" },
    );
    if (loadSeq !== buildLoadSeq) return;
    const target = nodeId ? payload.nodes.find((n) => n.id === nodeId)?.id : buildNodeAt(payload.nodes, path);
    await hydrateBuild(payload, target || payload.selected_node_id, { revealSelection: !!target });
    if (loadSeq !== buildLoadSeq) return;
    setBuildLoading(false, { restore: false });
    rememberBuildShape();
    trainState.trainingRepertoireId = payload.repertoire_id;
    // The rail remains usable during loading: a tree that lands behind another
    // page leaves that page's address alone.
    if (appState.currentView === "build") syncWorkspaceUrl();
  } catch (error) {
    if (loadSeq !== buildLoadSeq) return;
    buildState.buildFailed = !buildState.build;
    setBuildLoading(false);
    const gone = error.status === 404 || error.status === 403;
    if (buildState.buildFailed) libraryEntry.showBuildError(gone ? null : () => editRepertoire(repertoireId, nodeId, { fromUrl: true }));
    const loc = typeof window === "undefined"
      ? {} : parseWorkspaceLocation(window.location.href);
    if (buildState.build?.repertoire_id && appState.currentView === "build" && loc.view === "build"
      && String(loc.repertoireId) === String(repertoireId)) {
      syncWorkspaceUrl();
    }
    if (!buildState.buildFailed || error.authRequired) {
      const asked = [...(appState.repertoireList || []), ...(appState.sharedRepertoireList || [])].find((rep) => String(rep.id) === String(repertoireId));
      setStatusError(`${asked ? `Couldn't open ${asked.name}: ` : ""}${error.message}`);
    }
  } finally {
    if (buildState.buildLoadRequest === request) buildState.buildLoadRequest = null;
  }
}

// Repertoire loading state: switch to the view (without touching the URL —
// the opening navigation owns any history write) and show a skeleton in place
// of the previous tree. Turning it off restores whatever is actually loaded.
function setBuildLoading(on, { restore = true } = {}) {
  buildState.buildLoading = on;
  const view = document.getElementById("view-build");
  if (view) {
    view.inert = on;
    view.classList.toggle("is-loading", on);
    view.setAttribute("aria-busy", String(on));
  }
  if (!on) {
    if (!restore) return;
    const node = buildState.buildNodeById.get(buildState.buildCurrentNodeId);
    if (node && boards.build) {
      const info = localBoardInfo(node.fen);
      boards.build.setOrientation(buildState.build?.color === "black" ? "black" : "white");
      showBuildNodeLabel(node);
      boards.build.setPosition({ fen: node.fen, legalMoves: info.legal_moves, lastMove: node.uci });
      boards.build.setAnnotations(node.arrows || [], node.circles || []);
    }
    renderBuildRepHeader();
    renderBuilderTree();
    syncViewHeads();
    return;
  }
  if (boards.build) {
    // Another repertoire's position is not this one's, turned round or not.
    const same = String(buildState.build?.repertoire_id) === String(buildState.buildLoadTarget);
    if (!same) showBuildNodeLabel(null);
    boards.build.setPosition({ fen: same ? boards.build.fen : START_FEN, legalMoves: [], lastMove: null, back: true });
    boards.build.setAnnotations([], []);
    const side = loadingSide(buildState.buildLoadTarget, appState.repertoireList);
    if (side) boards.build.setOrientation(side);
  }
  if (appState.currentView !== "build") switchView("build", { fromUrl: true });
  paintBuildEmpty();
  paintBuildSkeleton();
}

function updateBuildReadOnlyUi(payload) {
  if (appState.sharedToken) return;
  if (buildRole(payload) !== "owner") {
    renderReadOnlyBanner(payload);
  } else {
    removeReadOnlyBanner();
  }
  syncCoverageReadOnlyState();
}

function removeReadOnlyBanner() {
  const banner = document.getElementById("shared-banner");
  if (banner) banner.hidden = true;
  syncCoverageReadOnlyState();
  syncViewHeads();
}

function syncCoverageReadOnlyState() {
  coverageEntry?.coverageView?.sync();
}

// "Train this repertoire", a forgotten move, coverage replies: that
// repertoire's Due queue (or just the picked moves), its name on the chip.
async function trainRepertoire(repertoireId, { targetNodeIds = [], fresh = false, onlyTargetNodes = false } = {}) {
  // Start the guarded Train entry before any waiting: startTraining drains the
  // Build outbox itself, and the entry must already exist if the user leaves.
  return openTrain({ mode: "smart", repertoireId, targets: targetNodeIds, ...(fresh ? { fresh: true } : {}), ...(onlyTargetNodes ? { onlyTargetNodes: true } : {}) });
}

// The Library row's ⋯ and the Repertoire header's ⋯ share one popover menu.
function closeRepertoireContextMenu() {
  const menu = document.getElementById("repertoire-context-menu");
  if (isPopoverOpen(menu)) menu.hidePopover();
}

const sharedWithMe = (repertoireId) => (appState.sharedRepertoireList || []).find((rep) => String(rep.id) === String(repertoireId));

function openRepertoireContextMenu(event, repertoireId, isActive) {
  const shared = sharedWithMe(repertoireId);
  openOverflowMenu(document.getElementById("repertoire-context-menu"), {
    event,
    title: event.currentTarget?.closest?.("[data-repertoire-id], .lib-row")?.querySelector?.(".name")?.textContent?.trim() || "",
    data: { "repertoire-id": repertoireId },
    items: shared ? [
      { action: "train", label: "Train" }, { action: "edit", label: "Open" },
      { action: "toggle-active", label: isActive ? "Take out of training" : "Add to training", group: 1 },
      ...(shared.removable ? [{ action: "delete", label: "Remove", danger: true, group: 2 }] : []),
    ] : [
      { action: "train", label: "Train" }, { action: "edit", label: "Open" },
      { action: "rename", label: "Rename...", group: 1 },
      { action: "share", label: "Share...", group: 1 },
      { action: "export", label: "Export PGN", group: 1 },
      { action: "toggle-active", label: isActive ? "Disable" : "Enable", group: 1 },
      { action: "delete", label: "Delete", danger: true, group: 2 },
    ],
    onPick: (action) => handleRepertoireContextAction(action, repertoireId, isActive),
  });
}

// One Share dialog for teams, people and the link (views/share-dialog.js).
async function openShareDialog(repertoireId) {
  const { createShareDialogUi, runShareDialog } = await import("./views/share-dialog.js");
  const changed = await runShareDialog(repertoireId, {
    name: ownRepertoire(repertoireId)?.name || "Repertoire",
    api,
    postJson,
    origin: window.location.origin,
    copyText: (text) => navigator.clipboard.writeText(text),
    confirm: showConfirmModal,
    setStatusError,
    loadTeams: async () => {
      if (!teamsState.teams.length) teamsState.teams = (await api("/api/teams")).teams || [];
      return teamsState.teams;
    },
    ui: createShareDialogUi(),
  });
  if (changed) await refreshDashboardRepertoires();
}

async function handleRepertoireContextAction(action, repertoireId, isActive) {
  closeRepertoireContextMenu();
  try {
    if (action === "train") {
      await trainRepertoire(repertoireId);
      return;
    }
    if (action === "edit") {
      await editRepertoire(repertoireId);
      return;
    }
    if (action === "rename") {
      const meta = ownRepertoire(repertoireId);
      await promptRenameRepertoire({
        repertoireId, name: meta?.name || "", afterSave: refreshDashboardRepertoires,
      });
      return;
    }
    if (action === "share") {
      await openShareDialog(repertoireId);
      return;
    }
    if (action === "export") return await (await import("./controllers/build-session.js")).exportBuild(repertoireId);
    if (action === "toggle-active") {
      await postJson("/api/repertoires/set-active", {
        repertoire_id: repertoireId, active: !isActive,
      });
      announceRepertoireChanged({ repertoireId });
      await refreshDashboardRepertoires();
      setStatus(sharedWithMe(repertoireId) ? (isActive ? "Taken out of training" : "Added to training")
        : `${isActive ? "Disabled" : "Enabled"} repertoire`);
      return;
    }
    if (action === "delete") {
      // Undo-toast model (no type-to-confirm): hide the repertoire everywhere
      // immediately; the server delete only fires once the undo window closes.
      const repKey = String(repertoireId);
      if (appState.pendingRepDeletes.has(repKey)) return;
      // One shared with the player leaves their Library; its owner keeps it.
      const shared = sharedWithMe(repertoireId);
      const meta = shared || ownRepertoire(repertoireId);
      const failed = () => {
        setStatusError(shared ? "Couldn't remove it. It is back in your Library." : "Couldn't delete it. It is back in your Library.");
        refreshDashboardRepertoires();
      };
      appState.pendingRepDeletes.add(repKey);
      announceRepertoireChanged({ repertoireId: repKey });
      if (String(trainState.trainingRepertoireId) === repKey) {
        trainState.trainingRepertoireId = null;
      }
      const wasOpen = !!buildState.build && String(buildState.build.repertoire_id) === repKey;
      if (wasOpen) closeOpenBuild();
      await refreshDashboardRepertoires();
      if (wasOpen && appState.currentView === "build") void openBuildRepertoire();
      showUndoToast({
        title: shared ? "Repertoire removed" : "Repertoire deleted",
        message: shared ? meta.name : `Removed "${meta?.name || "Repertoire"}" and every move in it.`,
        onUndo: () => {
          appState.pendingRepDeletes.delete(repKey);
          setStatus("Delete undone");
          refreshDashboardRepertoires();
          if (wasOpen && appState.currentView === "build") void editRepertoire(repertoireId);
        },
        onCommit: () => {
          // keepalive so a commit forced by beforeunload still reaches the server.
          appState.repDeleteSent = fetch(shared ? "/api/repertoires/access/leave" : "/api/repertoires/delete", {
            method: "POST",
            credentials: "same-origin",
            keepalive: true,
            headers: keepaliveHeaders(),
            body: JSON.stringify({ repertoire_id: repertoireId }),
          })
            .then((response) => {
              // Gone on the server: the cached listing and the count drop it as
              // the pending mark that hid it is lifted.
              finishRepertoireDelete(appState, repKey, { committed: response.ok });
              // Its unsaved edits wait until now, so Undo brings those back too.
              if (response.ok) void Promise.all([discardBuildOps(repKey), refreshDashboardRepertoires()]);
              else failed();
            })
            .catch(() => {
              appState.pendingRepDeletes.delete(repKey);
              failed();
            });
        },
      });
      return;
    }
  } catch (error) {
    setStatusError(error.message);
  }
}

// Deleted on another device, or its owner stopped sharing it.
function leaveGoneBuild() {
  const { name } = buildState.build, owned = buildRole(buildState.build) === "owner";
  closeOpenBuild();
  switchView("dashboard");
  void refreshDashboardRepertoires();
  setStatusError(`${name} ${owned ? "was deleted" : "is no longer shared with you"}`);
}

// The open repertoire went away (deleted): Build shows the empty start position,
// not the deleted tree's name, board and legal moves under "No repertoire".
function closeOpenBuild() {
  buildState.buildUndoCard?.();
  buildState.buildSyncState = "saved";
  buildState.build = null;
  buildState.buildNodeById = new Map();
  buildState.buildCurrentNodeId = null;
  if (boards.build) {
    boards.build.setPosition({ fen: START_FEN, legalMoves: localBoardInfo(START_FEN).legal_moves, lastMove: null });
    boards.build.setAnnotations([], []);
  }
  showBuildNodeLabel(null);
  renderBuildRepHeader();
  renderBuilderTree();
  renderBuildSync();
  syncViewHeads();
  syncWorkspaceUrl();
  if (engineWidget) engineWidget.onBoardChanged();
  scheduleExplorerRefresh();
}

// Analyze (runs, move list, position coach) lives in controllers/analyze-session.js,
// loaded with the Analyze view. Once loaded the wrappers below call straight through;
// before that they wait for it.
const analyzeLazy = lazyModule(() => import("./controllers/analyze-session.js").then((mod) => mod.createAnalyzeSession()));
const loadAnalyzeSession = analyzeLazy.load;
const viaAnalyzeSession = analyzeLazy.via;
const analysisTreeNav = viaAnalyzeSession("analysisTreeNav");
const reviewNav = viaAnalyzeSession("reviewNav");
const discardAnalyzeCheckpoint = viaAnalyzeSession("discardAnalyzeCheckpoint");
const loadPgnIntoAnalyze = viaAnalyzeSession("loadPgnIntoAnalyze");
const onAnalysisBoardMove = viaAnalyzeSession("onAnalysisBoardMove");
const playHumanPick = viaAnalyzeSession("playHumanPick");
const resetAnalysisVariations = viaAnalyzeSession("resetAnalysisVariations");
const retryAnalyzeSave = viaAnalyzeSession("retryAnalyzeSave");
const revealAnalysisResults = viaAnalyzeSession("revealAnalysisResults");
const runAnalysis = viaAnalyzeSession("runAnalysis");
const selectAnalysisNode = viaAnalyzeSession("selectAnalysisNode");
const selectAnalysisNodePath = viaAnalyzeSession("selectAnalysisNodePath");
const selectedNodePath = viaAnalyzeSession("selectedNodePath");
const showAnalysisPly = viaAnalyzeSession("showAnalysisPly");
const resumeAnalysis = viaAnalyzeSession("resumeAnalysis");

// Restoring the Analyze position a link or session names lives in its own module
// (controllers/analyze-restore.js); this binds it to the session's entry points.
const { restoreAnalyzeSession, restoreAnalysisNodePath } = createAnalyzeRestore({
  analysisState, loadReturnState, loadPgnIntoAnalyze, showAnalysisPly,
  selectAnalysisNodePath, setStatus, orientAnalysisFromPgn, recallAnalysis: viaAnalyzeEntry("recallAnalysis"),
  rebuildAnalysisVariations: viaAnalyzeSession("rebuildAnalysisVariations"),
});

export let appReadyPromise = null;

// The Analyze view chunk and its move tree (views/analyze-loader.js).
let analyzeLoader = null;


let buildModule = null;

function preloadBuildView() {
  if (!buildModule) {
    buildModule = import("./views/build.js").catch((err) => {
      buildModule = null;
      throw err;
    });
  }
  loadBuildSession().catch(() => {});
  return buildModule;
}

async function ensureBuildView() {
  // The editor module comes with the view, so its handlers call straight through.
  const [mod] = await Promise.all([preloadBuildView(), loadBuildSession()]);
  if (!buildView) {
    setBuildView(mod.createBuildView({
      appState, buildState,
      boards,
      getMoveTreeRenderer: () => analyzeLoader.moveTreeRenderer,
      ensureMoveTreeRenderer,
      selectBuildNode, openNodeContextMenu,
      onTrainBranch: (id) => buildLazy.current.handleNodeContextAction("train_branch", id),
      buildBranchContext, onScanCoverage: runCoverageScanUI,
      isReadOnly: isBuildReadOnly,
      onTreeRendered: syncViewHeads,
      boardRenderers: { parseFenBoard, pieceSvg },
      collaborationApi: { api, postJson, hydrateBuild, showInputModal },
    }));
  }
  return buildView;
}

// The sidebar's repertoire identity line: which repertoire is open and for which
// colour. The ⋯ button next to it carries the repertoire-scoped actions. The view
// repaints Generate's visibility alongside the name.
function renderBuildRepHeader() {
  const nameEl = document.getElementById("build-rep-name");
  if (!nameEl) return;
  paintBuildEmpty();
  if (buildView) return buildView.renderBuildRepHeader();
  void ensureBuildView().then((view) => view.renderBuildRepHeader()).catch(() => {});
}

// The opening start replaces the panel while no repertoire is open: the same
// screen the Library shows ([data-start], opening-start.css). An attribute says
// so, not a `:has(#build-empty:not([hidden]))` rule: that re-styled the page on
// every navigation (95 ms per step at 10,000 moves). Every place that shows or
// hides the empty state goes through here.
function paintBuildEmpty() {
  const empty = document.getElementById("build-empty");
  if (empty) empty.hidden = !!buildState.build || buildState.buildLoading;
  const nothingOpen = !buildState.build && !buildState.buildLoading;
  if (appState.currentView !== "build") buildState.deadLink = false;
  document.getElementById("view-build")?.toggleAttribute("data-start", nothingOpen);
  void libraryEntry?.showBuildStart(nothingOpen && !(appState.signedIn && buildState.buildFailed) && !buildState.deadLink && repertoiresKnown() && appState.currentView === "build", boards.build);
}

// New repertoire, wherever it is asked for: the opening start, on Repertoire's own board.
function newRepertoire() {
  if (repertoireLimitMessage()) return void setStatusError(repertoireLimitMessage());
  buildLoadSeq += 1;
  buildState.buildLoadRequest?.abort();
  appState.sharedToken = null;
  setBuildLoading(false, { restore: false });
  buildState.buildFailed = buildState.deadLink = false;
  // Closed first, so the address pushed for the start names no repertoire.
  buildState.buildUndoCard?.();
  buildState.build = trainState.trainingRepertoireId = null;
  switchView("build", { blank: true });
  closeOpenBuild();
}

// What the lazy controllers ask of the shell and of each other (core/app-context.js).
provideApp({
  shell: { switchView, syncWorkspaceUrl, syncViewHeads, openSettingsSection },
  persistence: { scheduleBuildFlush, hardFlushBuild, flushTrainSync, queueTrainAttempt, markTrainPositionDirty },
  handoffs: { openAnalyzeGame, repertoiresChanged, defaultRepertoireNameFromPgn, importRepertoireFromPgnText, openTrain: (...args) => openTrain(...args), editRepertoire: (...args) => editRepertoire(...args), newRepertoire, createRepertoirePrompt: (...args) => createRepertoirePrompt(...args), selectBuildNode: (...args) => selectBuildNode(...args) },
});


// Train sessions (smart queue, rehearsal, practice games, Feeling Lucky) live in
// controllers/train-session.js, loaded the first time Train is used. The wrappers
// below wait for it, so a click that lands before the chunk does is not lost.
let trainSessionLoading = null;
function loadTrainSession() {
  trainSessionLoading ||= import("./controllers/train-session.js").then((mod) => mod.createTrainSession()).catch((error) => {
    trainSessionLoading = null;
    throw error;
  });
  return trainSessionLoading;
}
function cancelActiveTrainStart() {
  const canceledLucky = cancelLuckyDiscovery(trainState); if (trainState.play?.active) return;
  trainState.playStartToken = (trainState.playStartToken || 0) + 1; if (!canceledLucky && !trainState.trainStarting && !trainState.playStarting) return;
  if (trainState.playStarting) { trainState.playStarting = null; boards.train?.setPremove(null); } trainState.trainStarting = false; trainState.trainStartToken = null; setTrainBanner("move", "", "");
  void trainSessionLoading?.then((train) => train.syncTrainControls()).catch(() => {});
}
const viaTrainSession = (name) => (...args) => loadTrainSession().then((train) => train[name](...args));
const loadTrainRepertoireOptions = viaTrainSession("loadTrainRepertoireOptions");
const onFeelingLucky = viaTrainSession("onFeelingLucky");
const openTrain = (options = {}) => { invalidateTrainEntries(); const seq = trainState.trainEntryVersion, mode = options.mode || "smart", intent = mode === "smart" || mode === "all_lines" ? { repertoireId: options.repertoireId || null, trainMode: mode } : null; if (intent) trainState.trainPendingRoute = intent; const args = { ...options, isCurrent: options.isCurrent ? () => options.isCurrent() && trainState.trainEntryVersion === seq : () => trainState.trainEntryVersion === seq }; return loadTrainSession().then((train) => (args.isCurrent() ? train.openTrain(args) : Promise.resolve(false)).finally(() => { if (intent && trainState.trainPendingRoute === intent) delete trainState.trainPendingRoute; })); };
const submitTrainingMove = viaTrainSession("submitTrainingMove");

// ----- Sync indicator (Google-Docs style chip by the Build board label) -------
// The "N to train" counts come from the repertoire listing, which a finished
// training session made stale: drop the cached list and repaint every reader
// (Library rows, palette, the Repertoire header) once the fresh list lands.
async function refreshRepertoireHead() {
  const view = libraryEntry?.dashboardView;
  if (view) {
    // Also re-reads the active repertoire's tree: spaced repetition moved its
    // moves from "to train" to learned, so the header's count is stale too.
    // hydrateBuild takes the /api/build/load PAYLOAD, not an id (an id made it
    // overwrite appState.build with a string, and the very next paint of the
    // header read build.nodes.filter → "Cannot read properties of undefined").
    await Promise.all([
      view.loadDashboardRepertoires(),
      reloadOpenBuildTree(),
    ]);
  } else if (appState.signedIn) {
    const listing = refreshRepertoireListing(api, currentOwnerId(), appState.ownerGeneration || 0);
    const payload = await listing;
    if (payload && acceptRepertoireListing(listing, currentOwnerId(), appState.ownerGeneration || 0)) Object.assign(appState, {
      repertoireList: payload.repertoires || [], sharedRepertoireList: payload.shared || [], repertoireListGeneration: appState.ownerGeneration || 0,
    });
  }
  renderBuildRepHeader();
  syncViewHeads();
}

// The handoff a feature sends after it changed what the repertoire listing shows
// (a new repertoire, trained moves): every reader repaints from a fresh list.
function repertoiresChanged({ trained = false } = {}) {
  return trained ? refreshRepertoireHead() : refreshDashboardRepertoires();
}

function bindDropZone(element, onFile) {
  if (!element) return;
  const stop = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  ["dragenter", "dragover"].forEach((type) =>
    element.addEventListener(type, (event) => {
      stop(event);
      element.classList.add("file-over");
    })
  );
  ["dragleave", "dragend"].forEach((type) =>
    element.addEventListener(type, (event) => {
      stop(event);
      element.classList.remove("file-over");
    })
  );
  element.addEventListener("drop", (event) => {
    stop(event);
    element.classList.remove("file-over");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) onFile(file);
  });
}

// A pasted, dropped or opened game loads and is reviewed (analyze-pgn-open.js).
const pgnOpenDeps = {
  invalidateAnalysisSource, currentOwnerId, sourceIsCurrent: (seq) => seq === analysisRecallSeq,
  loadPgnIntoAnalyze, orientAnalysisFromPgn, setStatusError, runAnalysis: (options) => runAnalysis(options), hasMoves: () => Boolean(analysisState.analysis?.moves.length),
};

async function fillPgnInputFromFile(file) {
  const sourceSeq = invalidateAnalysisSource();
  const ownerId = currentOwnerId();
  analysisState.analysisFileSeq = sourceSeq;
  const isCurrent = () => analysisState.analysisFileSeq === sourceSeq && ownerId === currentOwnerId();
  try {
    const text = await readTextFile(file);
    if (!isCurrent()) return;
    document.getElementById("pgn-input").value = text;
    await openPgnInput(pgnOpenDeps);
  } catch (error) {
    if (isCurrent()) setStatusError(`Could not load file: ${error.message}`);
  }
}

function captureBuildContext() {
  const repertoireId = buildState.build?.repertoire_id;
  const seq = buildLoadSeq;
  const owner = currentOwnerId();
  return () => repertoireId === buildState.build?.repertoire_id && seq === buildLoadSeq && owner === currentOwnerId();
}

// Apply one button's gated state: disable + greyed style + explanatory title,
// or restore its original title when enabled.

// NOTE: server-side engine install (Stockfish/Maia3) and the first-run install
// prompt were removed — the public flow runs Stockfish in the browser and never
// installs or runs an engine on the server. Server install endpoints remain in
// server.py for a future admin mode (gated by PREPFORGE_SERVER_ENGINE_ENABLED).

function bindEvents() {
  // A mouse click leaves focus on the rail button; the next key press (e.g. →
  // to step the board) then rings it as :focus-visible. Drop pointer focus so
  // only real keyboard navigation (Tab) shows the ring.
  document.getElementById("app-rail")?.addEventListener("click", (event) => {
    if (event.detail === 0) return; // keyboard activation keeps its focus
    const control = event.target.closest("button, a");
    if (control && control.id !== "account-chip") control.blur();
  });
  document.querySelectorAll(".tab[data-view]").forEach((button) => {
    button.addEventListener("click", (event) => {
      if (opensElsewhere(event)) return;
      event.preventDefault();
      dismissTransientOverlays();
      // Picking Analyze or Settings while it is shown only scrolls it back to the
      // top; switchView would read the history list or the settings again.
      if (button.classList.contains("is-active") && ["analyze", "settings"].includes(button.dataset.view)) return void resetViewScroll();
      activateWorkspaceTab(button.dataset, { setReplaySection, switchView });
    });
  });
  bindPhoneChrome({ onAccountChipClick, toggleTheme, isAccountMenuOpen });

  // Teams view actions.
  const teamsNewBtn = document.getElementById("teams-new");
  if (teamsNewBtn) teamsNewBtn.addEventListener("click", createTeam);
  document.getElementById("team-empty-new")?.addEventListener("click", createTeam);
  const teamDetailClose = document.getElementById("team-detail-close");
  if (teamDetailClose) teamDetailClose.addEventListener("click", hideTeamDetail);

  // Local-first sync (Build edits + Train SR deltas): persist pending state
  // when the tab is backgrounded (best-effort flush) and on unload (keepalive
  // fetch — sendBeacon can't carry the CSRF header the API needs). The next
  // load re-hydrates from server truth regardless, so all paths are best-effort.
  // Backgrounding also arms the Maia idle-teardown timer (see above); returning to
  // the foreground cancels it so an active session is never torn down under the user.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      // Only what is ready: an open Undo card keeps its time.
      settleBuildOutbox();
      flushTrainSync().catch(() => {});
      scheduleMaiaIdleTeardown();
    } else {
      clearMaiaIdleTeardown();
    }
  });
  watchAccountDeletion(appState, async owner => (await import("./account-cleanup.js")).eraseAccountData(owner));
  window.addEventListener("beforeunload", () => {
    if (wasDeleted(appState.accountUserId)) return;
    beaconFlushBuild();
    beaconFlushTrain();
  });
  startBuildLive({ onGone: leaveGoneBuild });
  settleEntrances();

  // Account chip (folds in the old standalone Sign out button as a menu action)
  document.getElementById("account-chip").addEventListener("click", () => onAccountChipClick());
  document.getElementById("theme-toggle")?.addEventListener("click", toggleTheme);

  // Replay tab
  document.getElementById("lichess-compare-btn").addEventListener("click", runLichessCompare);
  bindGamesSource();
  bindScoutSource();
  // Static host in the Build panel, so one binding at init covers both states.
  document.getElementById("shared-fork-btn")?.addEventListener("click", forkReadableRepertoire);
  document.getElementById("shared-train-btn")?.addEventListener("click",
    () => { if (buildState.build?.repertoire_id) void trainRepertoire(buildState.build.repertoire_id); });
  // Start is data-only. The view and its stylesheet are already loading because
  // the Scout section is on screen; this guard covers the click that lands in the
  // few ms before bindControls() attaches the real handler, so Start is never
  // dead and never runs twice.
  document.getElementById("scout-btn")?.addEventListener("click", () => {
    if (document.getElementById("scout-btn").dataset.scoutBound) return;
    preloadScoutUi()
      .then((view) => view.runScout())
      .catch((err) => setStatusError(err.message));
  });

  // F-03: retry just the save from the on-device checkpoint (no re-analysis).
  document.getElementById("analysis-retry-save-btn")?.addEventListener("click", () => void retryAnalyzeSave());
  document.getElementById("analysis-retry-save-discard")?.addEventListener("click", discardAnalyzeCheckpoint);
  const fetchMyGameBtn = document.getElementById("fetch-my-game");
  if (fetchMyGameBtn) {
    fetchMyGameBtn.addEventListener("click", () => void fetchMyLichessGame());
  }
  // Opening the history drawer reads the list only when it has none for this
  // account yet, or a save has landed since (see loadAnalysisHistory).
  const historyDrawer = document.getElementById("history-drawer");
  if (historyDrawer) {
    historyDrawer.addEventListener("toggle", () => {
      if (historyDrawer.open && appState.signedIn) loadAnalysisHistory({ ifStale: true });
    });
  }
  // Scope and horizon live in the inspector's header, so a change made before the
  // lazy Coverage controller loads is still the one it scans with.
  const invalidateCoverage = () => { coverageEntry?.coverageView?.invalidate(); };
  document.querySelectorAll("#coverage-scope [data-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.classList.contains("is-active")) return;
      document.querySelectorAll("#coverage-scope [data-scope]").forEach((b) => {
        b.classList.toggle("is-active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
      invalidateCoverage();
      paintInspectorScope();
    });
  });
  document.getElementById("coverage-depth")?.addEventListener("change", () => { invalidateCoverage(); paintInspectorScope(); });

  // Explorer and Coverage share one compact header row: the tabs, the options
  // button (its popover holds the database, scope and horizon) and the tab's
  // action (the Engine switch, Scan).
  const inspectorDbs = document.getElementById("inspector-dbs");
  if (inspectorDbs) {
    inspectorDbs.querySelectorAll(".explorer-db").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        // Mouse clicks drop focus so stepping moves with ← / → never draws a
        // focus ring on the toggle.
        if (event.detail !== 0) btn.blur();
        setExplorerDb(btn.dataset.db);
        inspectorDbs.querySelectorAll(".explorer-db").forEach((b) => {
          b.classList.toggle("is-active", b === btn);
          b.setAttribute("aria-pressed", String(b === btn));
        });
        paintInspectorScope();
        refreshExplorerPanel();
      });
    });
  }
  document.getElementById("build-dock-opts")?.addEventListener("click", openDockOptions);
  // Phones show one of the line tree, Explorer or Coverage under the board.
  const panes = document.getElementById("build-panes");
  bindSheet(document.getElementById("view-build"), panes, document.getElementById("build-sheet-grab"));
  const selectBuildPane = (button) => {
    const pane = button.dataset.pane;
    const view = document.getElementById("view-build");
    const changed = view.dataset.pane !== pane;
    view.dataset.pane = pane;
    panes.querySelectorAll("[data-pane]").forEach((b) => b.setAttribute("aria-selected", String(b === button)));
    // The Explorer and Coverage panes are the inspector: a folded dock (its
    // default) would show them empty. Unfolding is not remembered for desktop.
    if (pane !== "moves") setBuildDockFolded(false, { remember: false });
    if (pane !== "moves" && buildDockTab !== pane) setBuildInspector(pane);
    if (changed) enterOnce(view.querySelector(pane === "moves" ? ".build-tree-region" : "#build-inspector"));
    try { localStorage.setItem(BUILD_PANE_KEY, pane); } catch { /* not remembered */ }
  };
  panes?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pane]");
    if (!button) return;
    // The open Explorer's tab, tapped again, picks its database.
    if (button.dataset.pane === "explorer" && button.getAttribute("aria-selected") === "true") return void openDockOptions();
    selectBuildPane(button);
  });
  const dockTabs ={ explorer: "build-tool-explorer", coverage: "build-tool-coverage" };
  Object.entries(dockTabs).forEach(([name, id]) => {
    const tab = document.getElementById(id);
    if (!tab) return;
    tab.addEventListener("click", (event) => {
      // A tab on a folded dock opens the dock on that tab.
      if (buildDockFolded()) setBuildDockFolded(false);
      if (buildDockTab !== name) setBuildInspector(name);
      // A mouse click shouldn't leave a focus ring that lights up the moment
      // the user steps moves with the arrow keys.
      if (event.detail !== 0) tab.blur();
    });
    tab.addEventListener("keydown", (event) => {
      // ← / → are reserved for stepping the board everywhere in Build (a
      // clicked tab keeps focus, so a tablist arrow handler here would switch
      // Explorer → Coverage while the user is stepping moves).
      const next = event.key === "Home" ? 0 : event.key === "End" ? BUILD_DOCK_TABS.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault();
      setBuildInspector(BUILD_DOCK_TABS[next]);
      document.getElementById(dockTabs[BUILD_DOCK_TABS[next]])?.focus();
    });
  });

  // Build opens where the user left it: the inspector's tab and database, and
  // on a phone the pane under the board.
  document.querySelectorAll("#inspector-dbs .explorer-db").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.db === explorerDb);
    b.setAttribute("aria-pressed", String(b.dataset.db === explorerDb));
  });
  paintDockOptions({ tab: buildDockTab, db: explorerDb, scopeText: "" });
  if (storedBuildDockTab() === "coverage") setBuildInspector("coverage", { remember: false });
  let storedPane = null;
  try { storedPane = localStorage.getItem(BUILD_PANE_KEY); } catch { /* blocked storage */ }
  const onPhone = globalThis.matchMedia?.("(max-width: 760px)").matches;
  const paneButton = onPhone && BUILD_DOCK_TABS.includes(storedPane) && panes?.querySelector(`[data-pane="${storedPane}"]`);
  if (paneButton) selectBuildPane(paneButton);

  // Drag-and-drop: a PGN onto the Analyze box loads it; a PGN/JSON onto the
  // dashboard repertoires card imports it.
  bindDropZone(document.getElementById("pgn-input"), fillPgnInputFromFile);
  analyzeEntry.bindAnalyzePgnInput();
  document
    .getElementById("open-engine-widget")
    .addEventListener("click", () => setEngineOn("analyze", !engineWantedIn("analyze")));
  for (const id of ["explorer-engine-toggle", "build-engine-toggle"]) {
    document.getElementById(id)?.addEventListener("click", () => setEngineOn("build", !engineWantedIn("build")));
  }
  bindEvalChart();
  document.getElementById("analysis-start").addEventListener("click", () => {
    void analysisTreeNav("start").catch(() => {});
  });
  document.getElementById("analysis-prev").addEventListener("click", () => {
    void analysisTreeNav("prev").catch(() => {});
  });
  document.getElementById("analysis-next").addEventListener("click", () => {
    void analysisTreeNav("next").catch(() => {});
  });
  document.getElementById("analysis-end").addEventListener("click", () => {
    void analysisTreeNav("end").catch(() => {});
  });

  document.getElementById("build-root").addEventListener("click", buildGoRoot);
  document.getElementById("build-parent").addEventListener("click", buildGoBack);
  document.getElementById("build-next").addEventListener("click", buildGoForward);
  document.getElementById("build-end").addEventListener("click", buildGoToEnd);
  document.getElementById("build-menu").addEventListener("click", openBuildMenu);

  createPalette({ switchView, setReplaySection, loadSettings, editRepertoire, newRepertoire,
    openTrain, onFeelingLucky, toggleTheme,
    editBuildNote: (id) => buildLazy.current?.handleNodeContextAction("add_comment", id) });
  bindCommandPalette();
  installMoveLinks({ selectBuildNode, selectAnalysisNode, playAnalysisLine: viaAnalyzeSession("playAnalysisLine") });
  closeOverlayOnBack();
  window.addEventListener("popstate", (event) => {
    if (!lowerSheetOnBack(event.state)) void handleWorkspacePopstate();
  });
  // Analyze takes a PGN file as well as a paste (Library imports from a file too).
  bindPgnInput(pgnOpenDeps);
  const pgnFileBtn = document.getElementById("pgn-file-btn");
  const pgnFileInput = document.getElementById("pgn-file-input");
  if (pgnFileBtn && pgnFileInput) {
    pgnFileBtn.addEventListener("click", () => {
      pgnFileInput.value = "";
      pgnFileInput.click();
    });
    pgnFileInput.addEventListener("change", async () => {
      const file = pgnFileInput.files && pgnFileInput.files[0];
      if (!file) return;
      await fillPgnInputFromFile(file);
    });
  }

  // Board flip + skip
  document.getElementById("analysis-flip").addEventListener("click", () => flipBoard(boards.analysis));
  document.getElementById("build-flip").addEventListener("click", () => boards.build.flip());
  document.getElementById("train-flip").addEventListener("click", () => boards.train.flip());

  // How the current focus arrived: a pointer press, or the keyboard (Tab).
  let focusFromPointer = false;
  document.addEventListener("pointerdown", () => { focusFromPointer = true; }, true);
  document.addEventListener("keydown", (event) => { if (event.key === "Tab") focusFromPointer = false; }, true);
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === "k") {
      event.preventDefault();
      if (paletteIsOpen()) closePalette();
      else openPalette();
      return;
    }
    // A dialog or menu owns its keys: Escape there is the browser's close.
    if (event.target.closest?.("dialog[open], :popover-open") || document.querySelector("dialog:is([open], :popover-open)")) return;
    const active = document.activeElement;
    const inEditable = !!active && (["TEXTAREA", "INPUT", "SELECT"].includes(active.tagName) ||
      active.isContentEditable === true);
    if (inEditable) return;
    const view = activeViewName();
    // Ctrl/Cmd+Z takes back the last change made here.
    if (view === "build" && (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
      event.preventDefault();
      return void (buildState.build ? undoBuildEdit() : hooks.startKey?.(view, "takeBack"));
    }
    // Every key below is a bare (or Shift) press. With Ctrl, Cmd or Alt held it is
    // the browser's: Ctrl/Cmd+F finds in the page, Alt+← goes back. AltGr (which
    // reports Ctrl+Alt) types characters such as ? on some layouts, so it passes.
    if ((event.ctrlKey || event.metaKey || event.altKey) && !event.getModifierState?.("AltGraph")) return;
    // Arrow keys navigate the board of the view that is on screen, and only
    // there. This handler lives on the document, so it cannot be
    // released with a view; the view name is the guard instead.
    // The New screen has a line of its own to walk.
    if ((view === "build" && !buildState.build && !buildState.buildLoading) || (view === "dashboard" && document.getElementById("view-dashboard").hasAttribute("data-start"))) {
      const key = { ArrowLeft: "stepBack", ArrowRight: "stepForward" }[event.key];
      if (key) {
        event.preventDefault();
        hooks.startKey?.(view, key);
      }
      if (view === "dashboard" || key) return;
    }
    // Shift+← / Shift+→ in Analyze: the previous / next key moment (the review bar).
    if (view === "analyze" && event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      void reviewNav(event.key === "ArrowLeft" ? "prev" : "next").catch(() => {});
      return;
    }
    if (event.key === "?") return void import("./shortcuts-help.js").then((m) => m.toggleShortcutsHelp(view));
    const inBuild = view === "build";
    const stepsBoard = inBuild || view === "analyze";
    if (view === "replay" && stepSmallBoard(event, document.getElementById("view-replay"), focusFromPointer)) return;
    const arrows = event.key === "ArrowLeft" || event.key === "ArrowRight";
    // A control the mouse focused (Engine, the review switch) would otherwise take
    // the focus ring on the first arrow press, though the arrows drive the board.
    if (stepsBoard && arrows && focusFromPointer && active && active !== document.body) active.blur();
    if (stepsBoard && arrows) {
      event.preventDefault();
      const back = event.key === "ArrowLeft";
      if (inBuild) back ? buildGoBack() : buildGoForward();
      else void analysisTreeNav(back ? "prev" : "next").catch(() => {});
    }
    // Home/End: the ends of the line. A held key repeats keydown, so one hold
    // steps the whole game instead of one move per press. In Analyze ↑/↓ are
    // the same ends, as on Lichess (Build keeps them for the fork pick below).
    const end = { Home: "start", End: "end", ...(inBuild ? {} : { ArrowUp: "start", ArrowDown: "end" }) }[event.key];
    if (stepsBoard && end) {
      event.preventDefault();
      if (inBuild) end === "start" ? buildGoRoot() : buildGoToEnd();
      else void analysisTreeNav(end).catch(() => {});
    }
    // Up/Down (and j/k) move the fork pick — which prepared continuation → will
    // play next. The on-screen fork bar and the board arrows mirror the pick.
    // With no fork at the current position they do nothing (← → step the line).
    if (inBuild && (event.key === "ArrowDown" || event.key === "j")) {
      event.preventDefault();
      buildBranchKey(1);
    }
    if (inBuild && (event.key === "ArrowUp" || event.key === "k")) {
      event.preventDefault();
      buildBranchKey(-1);
    }
    if (inBuild && event.key === "Enter" && !active?.closest?.("button, a, [role='button']") && !document.getElementById("build-branches")?.hidden) { event.preventDefault(); buildGoForward(); }
    // F flips the active tab's board (Analyze / Build / Train all have one).
    if (event.key === "f" || event.key === "F") {
      const board = activeBoardController();
      if (board) {
        event.preventDefault();
        flipBoard(board);
      }
    }
  });
}

// Turning an Analyze game round can also say whose side the reader is on.
function flipBoard(board) {
  board.flip();
  const drilling = document.getElementById("view-analyze").hasAttribute("data-review-replay");
  if (board === boards.analysis && !drilling && claimAnalysisSide(board.orientation)) void repaintAnalysisSide().catch(() => {});
}

async function init() {
  // First thing: set the boot hold so nothing auth-dependent paints a guess
  // while the session is being read (and so a deep link's route is never
  // replaced by the static markup's dashboard default in anything the user sees).
  holdBootView();
  if (storedSession()) document.getElementById("view-dashboard").removeAttribute("data-boot");
  paintShape("library", LIBRARY_REGIONS);
  document.querySelector("#view-dashboard .lib").toggleAttribute("data-many", document.querySelectorAll("#dashboard-repertoires .lib-row").length >= FILTERS_FROM);
  appState.prefs = loadPrefs();
  installSoundUnlock();
  bindUnlocks();
  // The account entry and the Analyze entry points are needed before the first
  // paint (the chip, the auth gate, the PGN drawer), so both binds happen here.
  accountEntry = createAccountEntry({
    switchView, loadSettings, loadSignedInWorkspace, openSettingsSection, flushAllPendingForSignOut, persistOutbox, moveOutbox, loadTeams,
    clearCoverage: () => coverageEntry?.coverageView?.clear(),
    get dashboardView() { return libraryEntry?.dashboardView; },
    get scoutController() { return scoutLazy.current; },
    paintGamesSource, paintScoutSource,
    // The watch saw another newest game: an open Games page takes it in.
    onLichessBaseline: () => { if (activeViewName() === "replay") refreshGamesIfBehind(); },
    get teamsController() { return teamsLazy.current; },
    get appReadyPromise() { return appReadyPromise; },
    get hideTeamDetail() { return hideTeamDetail; },
    get runAnalysis() { return runAnalysis; },
    hideAnalysisRetrySave, showUndoToast,
  });
  accountEntry.initAccountController();
  analyzeEntry = createAnalyzeEntry({
    loadPgnIntoAnalyze, resetAnalysisVariations, revealAnalysisResults, runAnalysis, showAnalysisPly,
  });

  accountEntry.bindAnalyzeEntry(analyzeEntry);
  createBook({ editRepertoire, analysisSelfSide, onBookReady: () => refreshReportFromBook(true) });
  analyzeLoader = createAnalyzeView({
    loadSession: loadAnalyzeSession, showPly: showAnalysisPly,
    selectNode: selectAnalysisNode, reveal: revealAnalysisResults, selfSide: analysisSelfSide,
    gradeAttempt: viaAnalyzeSession("gradeReviewPosition"), rerun: () => runAnalysis(), onSavePrepLine: (ply, repId) =>
      viaAnalyzeSession("saveAnalysisLineToRepertoire")({ targetPly: ply, preferredRepId: repId }),
  });
  libraryEntry = createLibrary({
    switchView, hydrateBuild, syncViewHeads, openTrain, editRepertoire,
    openRepertoireContextMenu, newRepertoire, ensureSession, openAuthModal,
    parseFenBoard, pieceSvg, createBoard: (config) => new BoardController(config),
  });
  coverageEntry = createCoverage({
    selectBuildNode, hardFlushBuild, captureBuildContext, hydrateBuild, trainRepertoire,
    preloadBuildGen,
  });
  sharedViewer = createSharedViewer({
    ensureSession, requireAccount, editRepertoire, refreshDashboardRepertoires, switchView, loadTeams, showBuildError: libraryEntry.showBuildError,
    hydrateBuild, removeReadOnlyBanner, syncCoverageReadOnlyState, syncViewHeads,
  });
  installE2eHooks({
    switchView, ensureScoutView, whenSettingsReady, lichessAccounts, syncReplayControls,
    fetchMyLichessGame, notices, revealAnalysisResults, showAnalysisPly, ensureAnalyzeView,
    get appReadyPromise() { return appReadyPromise; },
  });
  hooks.build = {
    get view() { return buildView; },
    selectBuildNode, onBuildBoardMove, scheduleBuildFlush, setBuildSync,
    get session() { return buildLazy.current; },
    get coverageView() { return coverageEntry?.coverageView; },
    ensureBuildView, paintExplorerEvals, paintInspectorScope, refreshExplorerPanel,
    ensureCoverageView: () => coverageEntry.ensureCoverageView(),
    syncViewHeads,
  };
  // First paint reads the stored appearance preferences; it never writes, so
  // opening the app does not fabricate a pref blob.
  applyAllAppearancePrefs();
  try {
    const systemTheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    systemTheme?.addEventListener?.("change", () => {
      if (pref("theme") === "system") {
        applyTheme("system");
        syncThemeToggle();
      }
    });
  } catch (_) {
    /* matchMedia is optional in embedded/test environments */
  }
  try {
    const storedStyle = localStorage.getItem(PIECE_STYLE_KEY);
    if (storedStyle && PIECE_SETS[storedStyle]) appState.pieceStyle = storedStyle;
  } catch (_) {
    // ignore storage errors
  }
  boards.analysis = new BoardController({
    boardId: "analysis-board",
    overlayId: "analysis-annotations",
    onMove: onAnalysisBoardMove,
    onOrientationChange: () => analyzeView?.syncOrientation(),
  });
  boards.build = new BoardController({
    boardId: "build-board",
    overlayId: "build-annotations",
    onMove: onBuildBoardMove,
    onAnnotate: saveBuildAnnotations,
  });
  boards.train = new BoardController({
    boardId: "train-board",
    overlayId: "train-annotations",
    onMove: (moveUci) => submitTrainingMove(moveUci),
    onCancel: () => { if (trainState.play) trainState.play.premove = null; },
  });
  notices.bind();
  reloadOnReconnect(notices);
  document.getElementById("coach-maia")?.addEventListener("click", (event) => {
    const pill = event.target.closest(".hp[data-uci]");
    if (!pill) return;
    pill.blur();
    void playHumanPick(pill.dataset.uci).catch(() => {});
  });
  bindEvents();
  renderPieceStylePicker();
  renderPrefsToggles();
  // Paint the starting position on every board up front — board state is now
  // browser-computed (chess.js), so a signed-out visitor sees real pieces and can
  // explore freely instead of staring at an empty grid waiting on a 401'd /api/board.
  try {
    const startInfo = await boardInfo(START_FEN);
    boards.analysis.setPosition({ fen: START_FEN, legalMoves: startInfo.legal_moves });
    boards.build.setPosition({ fen: START_FEN, legalMoves: startInfo.legal_moves });
    boards.train.setPosition({ fen: START_FEN, legalMoves: startInfo.legal_moves });
  } catch (_) {
    /* board init is best-effort */
  }
  renderAnalysisTree();
  paintEngineBanners();

  // Learn the auth state BEFORE any owner-scoped calls. A signed-out visitor must
  // not fire /api/settings, /api/dashboard, /api/board, /api/lichess — they 401 and
  // spam the console. Gate that whole workspace load behind a real session.
  // A remembered session opens at once and is confirmed in the background; only
  // a browser with none waits for the server's answer. The hold is already up
  // (see the top of init), so a signed-in reload never shows the signed-out
  // shell. The Library is the default route and has its own skeleton, so it
  // shows as soon as the session is known; other routes hold until restored.
  const providers = refreshAuthProviders();
  if (accountService().useStoredSession()) void refreshAuthStatus();
  else await Promise.all([providers, refreshAuthStatus()]);
  setHandoffOwner(currentOwnerId());
  if (parseWorkspaceLocation(window.location.href).view === "dashboard") releaseBootView();
  if (appState.signedIn) {
    await loadSignedInWorkspace();
  } else {
    renderBuilderTree();
    void loadDashboard();
  }
  // Back from a sign-in (password reload or Google redirect): clean the URL,
  // put the user back on the page they were on, and pick up the action the
  // sign-in gate interrupted (after the workspace has loaded).
  const signInReturn = prepareSignInReturn();
  // The Games tray shows a sign-in chip for guests; repaint only when already loaded or on Replay.
  if (gamesLazy.current || activeViewName() === "replay") paintGamesSource();
  if (scoutLazy.current || activeViewName() === "replay") paintScoutSource();
  workspaceUrlReady = true;
  await restoreWorkspaceLocation();
  // A share URL opens the read-only viewer last, so it lands on top of whatever
  // workspace state loaded — and works for signed-out visitors too.
  await sharedViewer.maybeOpenSharedView();
  // Whatever the route was still waiting for, the hold does not outlive it.
  releaseBootView();
  prefetchViews();
  // A join URL (/?join=<code>) redeems a team invite (requires sign-in).
  await sharedViewer.maybeHandleJoinLink();
  // A password-reset link (/?reset_password=<token>) opens the reset form.
  accountService().openResetFromUrl();
  handleOAuthErrorFromUrl();
  syncWorkspaceUrl();
  await resumeAfterSignIn(signInReturn);
}

function handleOAuthErrorFromUrl() {
  const failure = oauthErrorFromUrl(window.location.href);
  if (!failure) return false;
  try {
    window.history.replaceState(window.history.state, "", failure.cleanHref);
  } catch (_) {
    /* the notice still explains the failure */
  }
  notices.show(failure.message, {
    tone: "error",
    key: `oauth-error:${failure.code}`,
    actions: [{
      label: "Try again",
      primary: true,
      onClick: () => {
        if (failure.provider === "google") {
          openAuthModal("login", { notice: failure.message });
        } else {
          startLichessOAuth();
        }
      },
    }],
  });
  return true;
}

// Phase 1 of the sign-in return (before the route is restored). Strips
// ?signed_in=1, restores the hash route / ?join= the Google redirect dropped,
// and takes (read-and-remove) the allowlisted pending action.
function prepareSignInReturn() {
  const notice = signInNotice(window.location.href);
  if (notice) notices.show(notice, { key: "sign-in", duration: 0 });
  try {
    const cleaned = stripSignedInParam(window.location.href);
    if (cleaned) window.history.replaceState(window.history.state, "", cleaned);
  } catch (_) {
    /* cosmetic */
  }
  if (!appState.signedIn) return { pending: null };
  const authReturn = takeAuthReturn();
  const pending = takePendingAction();
  try {
    const restored = restoredAuthHref(window.location.href, {
      route: (authReturn && authReturn.route) || (pending && pending.route) || null,
      join: authReturn ? authReturn.join : null,
    });
    if (restored) window.history.replaceState(window.history.state, "", restored);
  } catch (_) {
    /* cosmetic */
  }
  return { pending };
}

// Resume handlers for the allowlisted pending actions (auth-gate.js). Each
// re-opens the step the guest was stopped at; nothing here runs stored code.
// Popups and file pickers need a fresh click, so those only lead the user to
// the right control instead of firing it unprompted.
const PENDING_ACTION_HANDLERS = {
  "new-team": () => {
    switchView("teams");
    return createTeam();
  },
};

// Phase 2: the workspace is loaded — run the interrupted action.
async function resumeAfterSignIn({ pending } = {}) {
  if (!appState.signedIn) return;
  if (!pending || !isPendingActionId(pending.id)) return;
  const handler = Object.prototype.hasOwnProperty.call(PENDING_ACTION_HANDLERS, pending.id)
    ? PENDING_ACTION_HANDLERS[pending.id]
    : null;
  if (!handler) return;
  try {
    await handler(pending);
  } catch (error) {
    setStatusError(error.message);
  }
}

// Everything that needs an authenticated session. Called from init only when
// signed in, and after a successful sign-in.
async function loadSignedInWorkspace() {
  const owner = currentOwnerId();
  const generation = appState.ownerGeneration;
  const isCurrent = () => owner === currentOwnerId() && generation === appState.ownerGeneration;
  // The settings carry the Games/Scout sources: repaint their chips, and the
  // last Check's ledger for those sources, once they land.
  appState.sourcesPending = generation;
  settingsLazy.load().then((settings) =>
    isCurrent() ? settings.loadSettingsOnce({ render: false }) : null
  ).catch((error) => { if (isCurrent()) setStatusError(error.message); }).then(() => {
    if (!isCurrent()) return;
    delete appState.sourcesPending;
    paintGamesSource();
    paintScoutSource();
    if (activeViewName() === "replay") refreshGamesIfBehind();
    if (typedNameLanded(viaAnalyzeEntry("refreshAnalysisHistoryIfOpen"))) void repaintAnalysisSide().catch(() => {});
  });
  // The Library paints itself when its read lands (and shows its own failure);
  // the route restore must not wait for it.
  loadDashboard().catch(() => {});
  try {
    const stored = getStoredLichessUsername();
    if (stored) setLichessUsername(stored);
  } catch (_) {
    /* ignore storage errors */
  }
  // The Play opponent book depends on a linked Lichess account.
  refreshLichessStatus()
    .then(() => trainSessionLoading?.then((train) => train.syncTrainControls()))
    .catch(() => {});
  syncReplayControls();
  syncAnalysisHistoryDrawer();
  // Boards are already seeded with the start position in init() (browser-computed),
  // so signing in doesn't need to re-fetch them.
  renderBuilderTree();
  // R-03/R-04: this OWNER's durable outbox comes back after a reload or an
  // earlier sign-out, and any flush paused waiting for sign-in re-arms.
  appState.syncPausedForAuth = false;
  await restoreOutbox();
  if (!isCurrent()) return;
  if (buildState.buildOps.length) {
    setBuildSync("dirty");
    scheduleBuildFlush();
  }
  // The recovery check, like the settings read above, lands in the background:
  // neither holds the route.
  void refreshAnalyzeRecovery().then(() => { if (isCurrent() && analysisState.analysisRetryCheckpoint) return retryAnalyzeSave(); }).catch(() => {});
  scheduleReplyMeasure(10000);
}

// The seams the core modules use to reach the views and the lazily loaded
// sessions they must not import: each one is a live read of the shell's own
// binding, so it is registered once here, after every binding exists.
hooks.saveSettings = viaSettings("saveSettings");
hooks.settingsPainted = () => settingsLazy.current?.renderThemeControl();
hooks.strengthPainted = () => settingsLazy.current?.renderStrengthControls();
// The handler lives on the account service, not on the entry object: calling
// it on the entry threw on every 401 and the sign-in dialog never opened.
hooks.authRequired = () => accountEntry && accountService().handleAuthRequired();
hooks.explorerEvals = explorerEvalEngine;
hooks.analyzeSession = () => analyzeLazy.current;
// Coverage only shows in the inspector, and repainting it re-reads the Maia gate.
hooks.prefApplied = (name) => {
  if (name === "stockfishDepth") void engineWidget.onDepthSettingChanged().catch(() => {});
  if (name !== "maiaAnalysis") return;
  if (buildDockTab === "coverage") setBuildInspector("coverage");
  // The coach re-reads the position on the board with Maia in place.
  const coach = analyzeLazy.current?.positionCoach;
  if (coach && activeViewName() === "analyze" && coach.fen) { coach.cancel(); coach.update(coach.fen, coach.ctx); }
};

// The Lichess link popup's landing reports to the tab that opened it and closes
// instead of booting a second app.
appReadyPromise = (reportLichessLink() ? Promise.resolve() : init())
  .then(() => {
    document.documentElement.dataset.appReady = "true";
    if (import.meta.env.PROD && "serviceWorker" in navigator && location.pathname === "/") {
      // A waiting worker needs nothing from the player: pages come from the network
      // first, so the next reload already runs the new release.
      navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {}); // Storage can be disabled.
    }
  })
  // A boot failure must not leave the hold up for good: the views underneath are
  // the honest state, and the status line names the failure.
  .catch((error) => {
    releaseBootView();
    return setStatusError(error.message);
  });
