import { queueBuildOp } from "../build-ops.js";
import { appState, buildState, notices, replayState } from "../core/state.js";
import { activeViewName, api, currentOwnerId, setStatus } from "../core/api.js";
import { shell } from "../core/app-context.js";
import { showInputModal } from "../core/modals.js";
import { effectiveMaiaRating, effectiveStockfishDepth } from "../core/prefs.js";
import { boardAfterMove, parseFenBoard, pieceSvg } from "../board/ui.js";
import { rememberHandoff } from "../handoff-context.js";
import { paintFirstState } from "./shared/first-state.js";
import { resolveFetchUsernames, sameFetchSources } from "./shared/source-composer.js";
import { createScoutList, scoutListHtml } from "./scout-list.js";
import { readSourceStore, writeSourceStore } from "./shared/source-store.js";
import { scoutHistory } from "../scout-history.js";
import { html } from "../html.js";
import { glyph } from "../glyph.js";
import { createScoutHistoryUi } from "./scout-history-ui.js";

// Scout: who to scout, the report, and the Start guard that covers the few
// milliseconds before the report chunk is bound. The question is here because it
// and the report are one concern; the shell paints it at boot through the lazy
// wrappers below. Until a run starts the page is the question; a report's toolbar
// names its player, and pressing the name opens the question again.

let ensureSession, switchView, editRepertoire, createRepertoirePrompt, buildProvisionalNode,
  hardFlushBuild, selectBuildNode, resolveBuildId, setBuildSync, queueBuildAdd, openAnalyzeGame,
  startLichessOAuth, lichessAccounts, openTrainPlayTwin;

export function createScoutController(deps) {
  ({ ensureSession, switchView, editRepertoire, createRepertoirePrompt, buildProvisionalNode,
    hardFlushBuild, selectBuildNode, resolveBuildId, setBuildSync, queueBuildAdd, openAnalyzeGame,
    startLichessOAuth, lichessAccounts, openTrainPlayTwin } = deps);

const panel = () => document.querySelector(".scout-panel");
const colorSelect = () => document.getElementById("scout-color");

function scoutNames() {
  return resolveFetchUsernames({
    selection: readSourceStore("scout", { linkedMode: "none", accountIds: [], external: [] }),
    linkedAccounts: lichessAccounts(),
  });
}

function setScoutNames(names) {
  const before = scoutNames();
  writeSourceStore("scout", { linkedMode: "none", accountIds: [], external: names });
  // A report scouted from other accounts would sit under names that no longer
  // describe it; drop it so the next Start reads the list.
  if (scoutView && !sameFetchSources(before, scoutNames())) scoutView.discardReport();
}

let list = null;

let historyUi = null;

// The report's players. One whose games are missing says so beside its name.
const SOURCE_NOTE = { empty: "no games", failed: "didn’t load" };
function sourceNamesHtml(names) {
  const status = scoutView?.sourceStatus() || {};
  return html`${glyph("back")}<span class="scout-source-names">${names.map((name, i) => {
    const state = status[name]?.status;
    return html`${i ? ", " : ""}<span class="scout-source-name" data-state="${state || ""}">${name}${SOURCE_NOTE[state] ? html` <small>${SOURCE_NOTE[state]}</small>` : ""}</span>`;
  })}</span>`;
}

// The address names the open report, so a reload, Back and a bookmark find it again.
let asked = false, opening = false;
function nameReport() {
  const open = panel().classList.contains("has-report");
  if (asked || (opening && !open) || activeViewName() !== "replay" || replayState.replaySection !== "scout") return;
  const report = open ? { usernames: scoutNames(), color: colorSelect().value } : null;
  if (JSON.stringify(report) === JSON.stringify(replayState.scoutReport)) return;
  replayState.scoutReport = report;
  shell.syncWorkspaceUrl({ push: open });
}

// The report an address asks for, or the list: opened once the saved names are in.
function showReport(report) {
  replayState.scoutReport = report;
  asked = true;
  paintScoutSource();
}

async function openAsked() {
  asked = false;
  const report = replayState.scoutReport;
  if (!report || !appState.signedIn) {
    panel().classList.remove("has-report");
    return paintScoutSource();
  }
  if (report.color === colorSelect().value && sameFetchSources(report.usernames, scoutNames()) && scoutView?.showReport()) return;
  opening = true;
  try {
    await openSavedRun(report);
  } finally {
    opening = false;
  }
}

function paintScoutSource() {
  const tray = document.getElementById("scout-source");
  if (!tray) return;
  const names = scoutNames();
  tray.innerHTML = sourceNamesHtml(names);
  paintFirstState(panel(), appState.authKnown ? "list" : "", { page: "scout", body: scoutListHtml });
  // Saved runs open from the list and from the report's toolbar: one menu that
  // goes where the page is.
  const history = document.getElementById("scout-history");
  const ask = panel()?.querySelector(".scout-ask");
  if (ask) ask.inert = appState.signedIn && appState.sourcesPending === appState.ownerGeneration;
  const foot = ask?.querySelector(".scout-list-foot");
  if (history && foot) (panel().classList.contains("has-report") ? panel().querySelector(".toolbar") : foot).append(history);
  list?.paint();
  void historyUi?.refresh();
  if (asked && !ask?.inert && appState.authKnown && list) void openAsked();
  else nameReport();
}

function bindScoutSource() {
  const host = panel()?.querySelector(".first-state");
  if (!host) return;
  list = createScoutList({
    host, names: scoutNames, setNames: setScoutNames, ensureSession,
    color: () => colorSelect().value,
    setColor: (side) => {
      if (side === colorSelect().value) return;
      colorSelect().value = side;
      scoutView?.discardReport();
    },
    onStart: async () => {
      const view = await ensureScoutUi();
      // Back to a report still on screen, or off with the list.
      if (!view.showReport()) await view.startScout();
    },
  });
  historyUi = createScoutHistoryUi({
    root: document.getElementById("scout-history"), history: scoutHistory, owner: currentOwnerId,
    onOpen: (entry) => { void openSavedRun(entry); },
  });
  document.getElementById("scout-source").addEventListener("click", () => {
    panel().classList.remove("has-report");
    paintScoutSource();
    host.querySelector("input").select();
  });
  paintScoutSource();
}


// ----- Opponent scouting (Replay tab) — lazy view chunk -----------------------
let scoutModulePromise = null;
let scoutView = null;

function preloadScoutView() {
  if (!scoutModulePromise) {
    scoutModulePromise = import("./scout.js").catch((err) => {
      scoutModulePromise = null;
      throw err;
    });
  }
  return scoutModulePromise;
}

async function ensureScoutView() {
  const mod = await preloadScoutView();
  if (!scoutView) {
    scoutView = mod.createScoutView({
      setStatus,
      switchView,
      api,
      showInputModal,
      createRepertoirePrompt,
      editRepertoire,
      boardAfterMove,
      buildProvisionalNode,
      hardFlushBuild,
      selectBuildNode,
      resolveBuildId,
      setBuildSync,
      notices,
      parseFenBoard,
      pieceSvg,
      getBuildState: () => buildState.build,
      getBuildNodeById: (id) => buildState.buildNodeById.get(id),
      queueBuildAdd,
      queueBuildOp,
      connectLichess: startLichessOAuth,
      openAnalyzeGame,
      openTrainPlayTwin,
      rememberHandoff,
      effectiveMaiaRating,
      scoutPickedUsernames: scoutNames,
      onPage: paintScoutSource,
      ensureSession,
      getLichessUsername: () => appState.lichessUsername,
      getLichessAccounts: () => lichessAccounts(),
      effectiveStockfishDepth,
    });
  }
  return scoutView;
}

// The saved run's players become the list, then its colour, then a Start, which
// opens the saved report and reads only the games played since.
async function openSavedRun(entry) {
  setScoutNames(entry.usernames || []);
  colorSelect().value = entry.color || "both";
  paintScoutSource();
  const view = await ensureScoutUi();
  await view.startScout();
}


// Bind the view and let it paint the section's current state. The chunk is
// already in flight by the time Scout is shown, so this only resolves it.
async function ensureScoutUi() {
  const view = await ensureScoutView();
  view.useHistory?.({ scoutHistory, currentOwnerId, onScoutHistorySaved: () => historyUi?.refresh() });
  view.bindControls();
  view.onShow?.();
  return view;
}

let scoutUiPromise = null;
function preloadScoutUi() {
  if (!scoutUiPromise) {
    scoutUiPromise = ensureScoutUi().catch((err) => {
      scoutUiPromise = null;
      throw err;
    });
  }
  return scoutUiPromise;
}

  return {
    paintScoutSource, bindScoutSource, showReport,
    ensureScoutView, preloadScoutUi,
    // The linked-account list changed: the open report re-reads its sources.
    syncSources: () => scoutView?.syncSources(),
  };
}
