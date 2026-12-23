import { html } from "../html.js";
import { enterOnce } from "../list-enter.js";
import { countOf } from "../plural.js";
import { animateView } from "../view-swap.js";
import { closeTrainPicker, openTrainPicker, trainRepertoireItems } from "../train-picker.js";
import { recentRuns } from "../train-history.js";
import { loadRehearsal } from "../train-rehearsal.js";
import { distinctTails } from "../views/train.js";
import { bindTrainPhone, trainBotsHtml } from "./train-bots.js";
import { createTrainPreview, paintTrainHomeLoading, paintTrainListingLoading, paintTrainStartLoading, paintTrainPreviewLoading, readTrainPreviewShape, rememberTrainPreviewShape } from "./train-preview.js";
import { dueMeta, dueStartState, outlookHtml, outlookShape } from "./train-due.js";
export { dueIn, dueMeta, dueStartState, outlookHtml, outlookShape } from "./train-due.js";
import { appState, trainState, boards } from "../core/state.js";
import { api, currentOwnerId, localDateString, setStatusError } from "../core/api.js";
import { showConfirmModal } from "../core/modals.js";
import { acceptRepertoireListing, fetchRepertoireListing } from "../repertoire-listing.js";
import { lichessAccounts, requireSignIn } from "../account-entry.js";
import { setTrainBanner } from "../train-banner.js";
import { persistence, shell } from "../core/app-context.js";
import { confirmAbandonGame } from "../train-play.js";
import { cancelLuckyDiscovery, cancelLuckyPractice } from "../train-lucky-control.js";
import { applyPlayBookPick, buildPlayBookPickerItems, refreshCachedOpponentTwins } from "../train-twin.js";

const { switchView, syncWorkspaceUrl } = shell;
const { flushTrainSync } = persistence;

// Train is one loop, Home → Session → Result, shared by the Due queue, line
// rehearsal and practice games. This module owns the loop's chrome: which
// screen is up (data-train-screen on #view-train), the Home rows and their
// pickers, the session header with its scope chip, the shared Result card, the
// board bar's action slot, and the in-Train view transitions. The sessions
// themselves run in train-session.js.

// The session's entry points (train-session.js), handed in by the session when it
// creates Home: the session owns this module, so Home never imports it back.
let session = null;

export const PLAY_COLOR_KEY = "prepforge.play_color";

const MODE_NAMES = { smart: "Due queue", all_lines: "Rehearse", play: "Practice" };
const BOOK_NAMES = { explorer: "Lichess explorer", maia: "Maia", repertoire: "my repertoires", twin: "scouted opponent" };
let cachedOpponentTwins = [];
const KIND_NAMES = { weak: "Weak spot", due: "Due review", new: "New move", polish: "Polish" };
let preview;
const ROW_ERROR_IDS = { smart: "train-due-error", all_lines: "train-rehearse-error", play: "train-play-error" };
const rowErrors = {};

// A Start that could not open its session says why in its own row.
export function trainRowError(mode, text) {
  rowErrors[mode] = text || "";
  paintRowErrors();
}

function isSignedIn() {
  return !!appState.signedIn && !appState.sessionExpired;
}

function repertoireListingKnown(state = appState) {
  return state.repertoireListGeneration === (state.ownerGeneration || 0);
}

function paintRowErrors() {
  for (const [mode, id] of Object.entries(ROW_ERROR_IDS)) {
    const el = document.getElementById(id);
    const optionsError = mode === "smart" && isSignedIn() && !repertoireListingKnown() && trainState.trainRepertoireOptionsError ? "Couldn't load your repertoires." : "";
    const text = rowErrors[mode] || optionsError || (mode === "smart" && isSignedIn() && allTrainable().length > 0 && preview?.failed(previewUrl()) ? "Couldn't load the queue. Start still works." : "");
    el.hidden = !text;
    el.textContent = text;
  }
  const retry = document.getElementById("train-due-retry"); if (retry) retry.hidden = !(isSignedIn() && !repertoireListingKnown() && trainState.trainRepertoireOptionsError);
}

export function createTrainHome(sessionEntries) {
  session = sessionEntries;
  preview = createTrainPreview(api);
  bind();
  return { openTrain, paintTrainHome, syncTrainScreen, showTrainResult, leaveToHome };
}

// ---------------------------------------------------------------- screen

export function trainScreenOf(state) {
  const mode = state.trainMode || "smart";
  if (state.trainResult && state.trainResult.mode === mode) return "result";
  if (mode === "play") return state.play ? (state.play.active ? "session" : "result") : state.playStarting || state.trainStarting ? "session" : "home";
  if (state.trainStarting || state.smart?.prompt || state.trainBusy && state.smart) return "session";
  return "home";
}

export function syncTrainScreen() {
  const view = document.getElementById("view-train");
  if (!view) return;
  const screen = trainScreenOf(trainState);
  const mode = trainState.trainMode || "smart";
  const before = view.dataset.trainScreen;
  const apply = () => {
    view.dataset.trainScreen = screen;
    view.dataset.trainMode = mode;
    view.dataset.playBook = playBook();
    document.getElementById("train-home").hidden = screen !== "home";
    document.getElementById("train-progress-panel").hidden = screen !== "session";
    document.getElementById("train-summary").hidden = screen !== "result";
    // A finished game's move trail belongs to that game only.
    if (mode !== "play" || !trainState.play) document.getElementById("train-play-trail").hidden = true;
    paintHead(screen, mode);
    paintActions(screen, mode);
    if (screen === "home") void paintTrainHome();
  };
  // Starting is one state change. A route fade already carries its content;
  // another panel entrance during async setup makes it enter twice.
  if (!before || before === screen || trainState.trainStarting || trainState.playStarting ||
      document.documentElement.classList.contains?.("view-swap")) {
    apply();
    return;
  }
  animateView(view, apply, { target: view.querySelector(".panel-scroll") });
}

export function trainScopeLabel(state = trainState) {
  const mode = state.trainMode || "smart";
  if (mode === "play") {
    const play = state.play;
    if (play?.luckyReason) return luckyLabel(play);
    const book = play?.book || playBook();
    const color = (play?.userColor || playPickerColor()) === "black" ? "Black" : "White";
    const oppName = book === "twin" ? (play?.twinUsername || state.playTwin?.username || BOOK_NAMES.twin) : BOOK_NAMES[book];
    return `vs ${oppName} · ${color}`;
  }
  if (mode === "all_lines") return state.smart?.repertoireName || repertoireName(state.trainingRepertoireId) || "";
  if (state.smart) return state.smart.scopeLabel;
  return state.trainScope?.label || dueScopeLabel();
}

function luckyLabel(play) {
  const phase = play.luckyPhase || "critical";
  return play.luckyReason === "db-critical" ? `Master game · ${phase}` : play.luckyReason === "titled-game" ? `Live Lichess game · ${phase}` : play.luckyReason;
}

function paintHead(screen, mode) {
  document.getElementById("train-head-mode").textContent = MODE_NAMES[mode];
  document.getElementById("train-scope-chip").textContent = screen === "home" ? "" : trainScopeLabel();
  if (screen !== "session" || mode === "play") document.getElementById("train-line-label").textContent = "";
}

// The board bar's action slot: buttons exist only where they work.
function paintActions(screen, mode) {
  const drill = screen === "session" && mode !== "play", game = screen === "session" && mode === "play";
  for (const id of ["train-hint", "train-skip"]) document.getElementById(id).hidden = !drill;
  for (const id of ["play-takeback", "play-resign"]) document.getElementById(id).hidden = !game;
  document.getElementById("play-analyze").hidden = !(screen === "result" && mode === "play" && trainState.play?.history?.length);
  const missedBtn = document.getElementById("train-summary-missed"), missedCount = screen === "result" ? trainState.trainResult?.missedDrill?.targets?.length || 0 : 0;
  if (missedBtn) { missedBtn.hidden = !missedCount; if (missedCount) missedBtn.textContent = `Drill missed (${missedCount})`; }
}

// ---------------------------------------------------------------- entries

// Every way into Train lands here: nav, Library's Train, "Train this
// repertoire", a picked move, the palette. The scope is set explicitly, so a
// one-repertoire queue is never served from "all repertoires".
export async function openTrain({ mode = "smart", repertoireId = null, targets = [], onlyTargetNodes = false, branchNodeId = null, autostart = true, fresh = false, isCurrent = null } = {}) {
  const state = appState, wasInTrain = state.currentView === "train", entryToken = {}, entrySeq = isCurrent ? trainState.trainEntryVersion : (trainState.trainEntryVersion = (trainState.trainEntryVersion || 0) + 1), current = isCurrent || (() => trainState.trainEntryVersion === entrySeq && (!wasInTrain || state.currentView === "train"));
  if (!current() || !(await confirmAbandonGame(trainState.play, showConfirmModal, "Leave this game?", "Leave game")) || !current()) return false;
  closeTrainPicker(); if (trainState.smart) await flushTrainSync(); if (!current()) return false;
  resetSessions();
  for (const key of Object.keys(rowErrors)) rowErrors[key] = "";
  trainState.trainMode = mode;
  if (mode === "smart") setDueScope(repertoireId);
  if (mode === "all_lines" && repertoireId) trainState.trainingRepertoireId = String(repertoireId);
  if (autostart) { trainState.trainStarting = true; trainState.trainStartToken = entryToken; }
  const enter = () => {
    if (state.currentView !== "train") { trainState.trainEntering = true; try { switchView("train"); } finally { delete trainState.trainEntering; } }
    syncTrainScreen();
  };
  enter();
  syncWorkspaceUrl();
  if (!autostart) return true;
  if (mode === "play") await session.startPlaySessionTracked(); else await session.startTraining(mode, { fresh: fresh || !!targets.length, repertoireId, targetNodeIds: targets, ...(branchNodeId ? { branchNodeId } : {}), ...(onlyTargetNodes ? { onlyTargetNodes } : {}), entryToken, ...(isCurrent || wasInTrain ? { isCurrent: current } : {}) });
  return true;
}

function resetSessions() {
  cancelLuckyDiscovery(trainState);
  trainState.playStartToken = (trainState.playStartToken || 0) + 1;
  trainState.playStarting = null;
  boards.train?.setPremove(null);
  trainState.play = null;
  trainState.smart = null;
  trainState.trainResult = null;
  trainState.trainBusy = false;
  trainState.trainStarting = false; trainState.trainStartToken = null;
  session.clearBlitzTimer();
  session.setBlitzBarVisible(false);
}

// "‹ Train": drills keep their progress (Home then offers "Resume"), a live
// game asks first.
export async function leaveToHome() {
  const state = appState, entrySeq = trainState.trainEntryVersion || 0, current = () => (trainState.trainEntryVersion || 0) === entrySeq && state.currentView === "train";
  if (!current() || !(await confirmAbandonGame(trainState.play, showConfirmModal, "Leave this game?", "Leave game")) || !current()) return;
  // Progress that did not save keeps the session open, and says so: a silent
  // no-op read as a dead back button.
  const saved = !trainState.smart || await flushTrainSync();
  if (!saved && current()) setStatusError("Couldn't save your progress yet. Try again in a moment.");
  if (!saved || !current()) return;
  trainState.trainEntryVersion = entrySeq + 1; delete trainState.trainPendingRoute;
  resetSessions(); setTrainBanner("move", "", "");
  syncWorkspaceUrl(); invalidateTrainPreview();
  syncTrainScreen(); void session.resetTrainBoardIdle("");
}

// ---------------------------------------------------------------- Home

function ownActive() {
  const pending = appState.pendingRepDeletes || new Set();
  return (appState.repertoireList || []).filter((r) => r.is_active !== false && !pending.has(String(r.id)));
}

function allTrainable() {
  return [...ownActive(), ...(appState.sharedRepertoireList || [])];
}

function repertoireName(id) {
  return allTrainable().find((r) => String(r.id) === String(id))?.name || "";
}

function dueScopeLabel() {
  const id = trainState.trainScope?.repertoireId;
  return id ? repertoireName(id) || "Repertoire" : "All repertoires";
}

function setDueScope(repertoireId) {
  trainState.trainScope = { repertoireId: repertoireId ? String(repertoireId) : null };
  trainState.trainScope.label = dueScopeLabel();
  invalidateTrainPreview();
}

export function invalidateTrainPreview() {
  preview?.invalidate();
}

function previewUrl() {
  const id = trainState.trainScope?.repertoireId;
  const scope = id ? `repertoire_id=${encodeURIComponent(id)}` : "mixed=true";
  return `/api/train/smart/summary?${scope}&preview=true&local_date=${encodeURIComponent(localDateString())}&utc_offset=${-new Date().getTimezoneOffset()}`;
}

function setChip(id, text, disabled = false) {
  const chip = document.getElementById(id);
  chip.querySelector("span").textContent = text;
  chip.disabled = disabled;
}

// The last few finished runs, as one list. Home and Result both show it.
// An empty list shows its one sentence only where one is given (Home); the
// Result card hides the list until there is an earlier run to show.
function paintRecent(el, runs, emptyText = "") {
  el.hidden = !runs.length && !emptyText;
  el.innerHTML = el.hidden ? "" : html`<span class="faint">Recent</span>${runs.length
    ? runs.map((run) => html`<div class="train-recent-row"><span>${MODE_NAMES[run.mode]}${run.blitz ? " · Blitz" : ""}</span><span class="train-recent-name">${run.repertoires.join(" · ")}</span><b>${run.summary}</b></div>`)
    : html`<span class="faint">${emptyText}</span>`}`;
}

// The first due cards, each a row that narrows the Due queue to its repertoire
// (the Start button then serves that narrowed queue).
function paintDueNext(upcoming) {
  const list = document.getElementById("train-due-next");
  const rows = upcoming || [];
  list.hidden = !rows.length;
  // One repertoire's name on every row says nothing; it shows only when the rows differ.
  const mixed = new Set(rows.map((row) => row.repertoire_id)).size > 1;
  const tails = distinctTails(rows.map((row) => row.line));
  list.innerHTML = rows.map((row, i) => html`<li><button type="button" class="train-due-line" data-repertoire-id="${row.repertoire_id}" title="Narrow the due queue to ${row.repertoire_name}"><span class="un-kind">${KIND_NAMES[row.kind] || row.kind}</span>${mixed ? html`<span class="train-due-rep"><span class="color-dot ${row.color === "black" ? "black" : "white"}"></span>${row.repertoire_name}</span>` : ""}<span class="train-due-pos">${row.line ? tails[i] : row.line === "" ? "Start position" : ""}</span></button></li>`).join("");
}

export async function paintTrainHome() {
  const state = appState;
  const signedIn = isSignedIn();
  if (!signedIn) {
    delete rowErrors.smart;
    delete rowErrors.all_lines;
  }
  const reps = allTrainable();
  paintRecent(document.getElementById("train-recent-home"), signedIn ? recentRuns(currentOwnerId(), 3) : []);
  const listingKnown = repertoireListingKnown(state);
  const optionsFailed = signedIn && !listingKnown && trainState.trainRepertoireOptionsError;
  if (signedIn && !listingKnown && !optionsFailed) {
    paintTrainListingLoading(currentOwnerId(), trainState.trainScope?.repertoireId, trainState.trainHomeReady, playBook() === "maia");
    return;
  }
  // Due queue
  setChip("train-due-scope", dueScopeLabel(), !signedIn || !ownActive().length && !reps.length);
  const due = document.getElementById("start-train");
  const paintDue = (next) => {
    const activeAuth = isSignedIn();
    const start = dueStartState(next, { signedIn: activeAuth, hasRepertoire: reps.length > 0 });
    due.textContent = start.label;
    due.dataset.action = start.action;
    due.disabled = false;
    document.getElementById("train-due-meta").textContent = activeAuth ? dueMeta(next) : "";
    paintRowErrors();
  };
  const url = previewUrl();
  const currentPreview = preview.dataFor(url);
  paintDue(currentPreview?.next_session);
  // Rehearse
  const rehearse = trainState.trainingRepertoireId && reps.some((r) => String(r.id) === String(trainState.trainingRepertoireId))
    ? trainState.trainingRepertoireId : reps.find((r) => !(r.health && Number(r.health.trainable) === 0))?.id || null;
  trainState.trainingRepertoireId = rehearse ? String(rehearse) : null;
  const rep = reps.find((r) => String(r.id) === String(rehearse));
  setChip("train-rehearse-scope", rep ? rep.name : signedIn ? "No repertoire" : "Your repertoires", !signedIn || !reps.length);
  document.getElementById("train-rehearse-meta").textContent = rep?.health ? countOf(Number(rep.health.trainable) || 0, "move") : "";
  const rehearseBtn = document.getElementById("start-rehearse");
  const paused = signedIn && rep ? loadRehearsal(currentOwnerId(), rep.id) : null;
  rehearseBtn.textContent = !signedIn ? "Sign in to train" : rep ? paused ? "Resume" : "Start" : "Open Library";
  document.getElementById("restart-rehearse").hidden = !paused;
  if (paused) document.getElementById("train-rehearse-meta").textContent = `${paused.done + 1} / ${paused.total}`;
  rehearseBtn.dataset.action = !signedIn ? "signin" : rep ? "start" : "library";
  rehearseBtn.disabled = false;
  // With no repertoire the Due row already leads to Library; a second
  // Open Library one row down is the same button twice.
  rehearseBtn.hidden = signedIn && !rep;
  // No repertoire at all: the Due row's Open Library is the page's one ask,
  // and a Rehearse row naming "No repertoire" only repeats it.
  const rehearseRow = document.querySelector('#train-home .train-row[data-row="all_lines"]');
  if (rehearseRow) rehearseRow.hidden = signedIn && !reps.length;
  // Practice
  const book = playBook();
  setChip("train-play-book", `vs ${book === "twin" ? (trainState.playTwin?.username || BOOK_NAMES.twin) : BOOK_NAMES[book]}`);
  void refreshCachedOpponentTwins().then((list) => { cachedOpponentTwins = list; });
  document.getElementById("train-bots").innerHTML = html`${trainBotsHtml({ usable: usableBooks(), selected: book, reasons: { explorer: "Link Lichess", repertoire: "Sign in" } })}`;
  const repsChip = document.getElementById("train-play-reps");
  repsChip.hidden = book !== "repertoire";
  const picked = selectedTrainRepertoireIds();
  if (book === "repertoire") {
    const own = ownActive();
    setChip("train-play-reps", picked.length === own.length && own.length > 1 ? `All ${own.length}` : picked.length === 1 ? repertoireName(picked[0]) : picked.length ? `${picked.length} of ${own.length}` : "Pick repertoires");
  }
  document.getElementById("start-play").disabled = book === "repertoire" && !picked.length;
  document.getElementById("view-train").dataset.playBook = book;
  syncPlayColorLock();
  // Outlook + Due counts (network): repaint when they land.
  const outlook = document.getElementById("train-outlook");
  if (optionsFailed) {
    paintTrainPreviewLoading(false);
    outlook.innerHTML = ""; outlook.hidden = true; paintDueNext(null);
    trainState.trainHomeReady = true; paintTrainHomeLoading(false);
    for (const id of ["start-train", "start-rehearse", "train-due-scope", "train-rehearse-scope"]) document.getElementById(id).disabled = true;
    paintRowErrors();
    return;
  }
  if (!signedIn || !reps.length) {
    paintTrainPreviewLoading(false);
    outlook.hidden = true;
    paintDueNext(null);
    if (signedIn) rememberTrainPreviewShape(currentOwnerId(), trainState.trainScope?.repertoireId, { outlook: "none", upcoming: 0 });
    trainState.trainHomeReady = true;
    paintTrainHomeLoading(false);
    return;
  }
  const owner = currentOwnerId();
  const scope = trainState.trainScope?.repertoireId;
  paintTrainHomeLoading(false);
  paintTrainStartLoading(!currentPreview);
  paintTrainPreviewLoading(!currentPreview, readTrainPreviewShape(owner, scope));
  await preview.load(url);
  if (trainScreenOf(trainState) !== "home" || previewUrl() !== url || !preview.current(url)) return;
  paintTrainPreviewLoading(false);
  if (preview.authFailed?.(url)) { due.textContent = "Sign in to train"; due.dataset.action = "signin"; due.disabled = false; document.getElementById("train-due-meta").textContent = ""; outlook.innerHTML = ""; outlook.hidden = true; paintDueNext(null); trainState.trainHomeReady = true; paintTrainHomeLoading(false); return; }
  if (!isSignedIn()) {
    rehearseBtn.textContent = "Sign in to train";
    rehearseBtn.dataset.action = "signin";
    rehearseBtn.hidden = false;
  }
  const resolved = preview.dataFor(url);
  paintDue(resolved?.next_session);
  const outlookFromSkeleton = Boolean(outlook.querySelector?.(".skeleton-text"));
  const nextEl = document.getElementById("train-due-next"), nextFromSkeleton = Boolean(nextEl?.querySelector?.(".skeleton-text"));
  paintDueNext(resolved?.next_session?.upcoming);
  const forecast = outlookHtml(resolved?.outlook);
  outlook.innerHTML = forecast ? html`<details><summary>Schedule</summary>${forecast}</details>` : "";
  outlook.hidden = !outlook.innerHTML;
  if (outlookFromSkeleton && !outlook.hidden) enterOnce(outlook);
  if (nextFromSkeleton && !nextEl.hidden) enterOnce(nextEl);
  if (resolved) rememberTrainPreviewShape(owner, scope, { outlook: outlookShape(resolved.outlook), upcoming: resolved.next_session?.upcoming?.length || 0 });
  trainState.trainHomeReady = true;
  paintTrainHomeLoading(false);
}

// ---------------------------------------------------------------- practice setup

const PLAY_BOOKS = ["explorer", "maia", "repertoire"];

function usableBooks() {
  const state = appState;
  const linked = state.signedIn && (!!state.lichessUsername || lichessAccounts().length > 0);
  return { explorer: linked, repertoire: !!state.signedIn, maia: true, twin: Boolean(trainState.playTwin?.key) };
}

// The opponent the next game uses: the picked one when it can play here, else Maia.
export function playBook() {
  const want = trainState.playBook || "explorer";
  return usableBooks()[want] ? want : "maia";
}

export function playPickerColor() {
  const active = document.querySelector("#train-play-color .seg-btn.is-active");
  return active?.dataset.color === "black" ? "black" : "white";
}

export function setPlayPickerColor(color, { persist = true } = {}) {
  const want = color === "black" ? "black" : "white";
  if (persist) { try { localStorage.setItem(PLAY_COLOR_KEY, want); } catch { /* private mode */ } }
  document.querySelectorAll("#train-play-color .seg-btn").forEach((btn) => {
    const on = btn.dataset.color === want;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
}

// A repertoire opponent plays the other side of your repertoires: one colour
// among the picked ones locks the colour switch to it.
function syncPlayColorLock() {
  const colors = [...new Set(playRepertoireMeta().map((rep) => (rep.color === "black" ? "black" : "white")))];
  const lock = playBook() === "repertoire" && colors.length === 1;
  if (lock) setPlayPickerColor(colors[0], { persist: false });
  else {
    try {
      const stored = localStorage.getItem(PLAY_COLOR_KEY);
      if (stored === "black" || stored === "white") setPlayPickerColor(stored, { persist: false });
    } catch { /* private mode */ }
  }
  document.querySelectorAll("#train-play-color .seg-btn").forEach((btn) => {
    btn.disabled = lock;
    btn.title = lock ? `Locked to your ${colors[0]} repertoire` : "";
  });
}

function playRepertoireStorageKey() {
  const identity = appState.accountUsername || appState.accountUserId || "guest";
  const safe = String(identity).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "_") || "guest";
  return `prepforge.play_repertoires.${safe}`;
}

function persistPlayRepertoireIds() {
  try { localStorage.setItem(playRepertoireStorageKey(), JSON.stringify(trainState.playRepertoireIds || [])); } catch { /* private mode */ }
}

export function selectedTrainRepertoireIds() {
  const active = new Set(ownActive().map((r) => String(r.id)));
  return (Array.isArray(trainState.playRepertoireIds) ? trainState.playRepertoireIds : []).map(String).filter((id) => active.has(id));
}

export function playRepertoireMeta(ids = selectedTrainRepertoireIds()) {
  const wanted = new Set(ids.map(String));
  return (appState.repertoireList || []).filter((rep) => wanted.has(String(rep.id)));
}

// The listing every row reads: own + shared repertoires, then the Home repaint.
export async function loadTrainRepertoireOptions() {
  const state = appState, owner = currentOwnerId(), generation = state.ownerGeneration || 0;
  const current = () => currentOwnerId() === owner && (state.ownerGeneration || 0) === generation;
  if (state.signedIn) { trainState.trainRepertoireOptionsError = ""; paintRowErrors(); }
  if (state.signedIn && !repertoireListingKnown(state)) paintTrainListingLoading(owner, trainState.trainScope?.repertoireId, trainState.trainHomeReady);
  if (state.signedIn) {
    try {
      const listing = fetchRepertoireListing(api, owner, generation);
      const payload = await listing;
      if (payload && current() && acceptRepertoireListing(listing, owner, generation)) {
        state.repertoireList = payload.repertoires || [];
        state.sharedRepertoireList = payload.shared || [];
        state.repertoireListGeneration = generation;
      }
    } catch (error) {
      if (current() && !repertoireListingKnown(state)) trainState.trainRepertoireOptionsError = error.message || "Could not load repertoires";
      if (current()) setStatusError(error.message);
    }
  }
  if (!current()) return; const key = playRepertoireStorageKey();
  if (trainState.playRepertoirePreferenceKey !== key) {
    trainState.playRepertoirePreferenceKey = key; let stored = null;
    try { stored = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* malformed */ }
    trainState.playRepertoireIds = Array.isArray(stored) ? stored.map(String) : ownActive().map((r) => String(r.id));
  }
  trainState.playRepertoireIds = selectedTrainRepertoireIds();
  if (trainState.trainScope?.repertoireId && !allTrainable().some((r) => String(r.id) === trainState.trainScope.repertoireId)) setDueScope(null);
  syncTrainScreen();
}

// ---------------------------------------------------------------- Result

// The one Result card: cells, an optional what-changed list, one line of
// outlook, and the latest runs of any mode.
export function showTrainResult(result) {
  trainState.trainResult = result;
  document.getElementById("train-summary-title").textContent = result.title;
  document.getElementById("train-summary-stats").innerHTML =
    html`${result.cells.map(([value, label], i) => html`${i ? html`<span class="sum-sep">·</span>` : ""}<span><b>${value}</b> ${label}</span>`)}`;
  const delta = document.getElementById("train-summary-delta"), recap = document.getElementById("train-summary-recap");
  delta.hidden = !result.delta; delta.innerHTML = result.delta || "";
  if (recap) { recap.hidden = !result.recapHtml; recap.innerHTML = result.recapHtml || ""; }
  document.getElementById("train-summary-foot").textContent = result.foot || "";
  document.getElementById("train-summary-new").textContent = result.mode === "play" ? "Play again" : "Again";
  // The run just finished is the card above; Recent is what came before it.
  paintRecent(document.getElementById("train-recent"), recentRuns(currentOwnerId(), 4).filter((run) => run.id !== result.runId).slice(0, 3));
  syncTrainScreen();
  syncWorkspaceUrl();
}

// ---------------------------------------------------------------- wiring

function rowAction(button, start) {
  const action = button.dataset.action || "start";
  if (action === "signin") return requireSignIn("Sign in to start training", "train");
  return action === "library" ? switchView("dashboard") : action === "build" ? switchView("build") : start();
}

function bind() {
  const $ = (id) => document.getElementById(id);
  $("start-train").addEventListener("click", (e) => rowAction(e.currentTarget, () => openTrain({ mode: "smart", repertoireId: trainState.trainScope?.repertoireId || null })));
  $("start-rehearse").addEventListener("click", (e) => rowAction(e.currentTarget, () => openTrain({ mode: "all_lines", repertoireId: trainState.trainingRepertoireId })));
  $("restart-rehearse").addEventListener("click", () => openTrain({ mode: "all_lines", repertoireId: trainState.trainingRepertoireId, fresh: true }));
  $("start-play").addEventListener("click", () => openTrain({ mode: "play" }));
  $("train-due-retry").addEventListener("click", () => void loadTrainRepertoireOptions());
  $("train-due-next").addEventListener("click", (e) => {
    const line = e.target.closest(".train-due-line");
    if (line) { setDueScope(line.dataset.repertoireId); void paintTrainHome(); }
  });
  $("feeling-lucky").addEventListener("click", async () => { if (await openTrain({ mode: "play", autostart: false })) void session.onFeelingLucky(); });
  $("train-back").addEventListener("click", () => void leaveToHome());
  $("train-summary-home").addEventListener("click", () => void leaveToHome());
  $("train-summary-new").addEventListener("click", () => {
    const mode = trainState.trainMode || "smart";
    void openTrain({ mode, repertoireId: mode === "smart" ? trainState.trainScope?.repertoireId : trainState.trainingRepertoireId });
  });
  $("train-summary-missed").addEventListener("click", () => {
    const drill = trainState.trainResult?.missedDrill;
    if (drill?.targets?.length) void openTrain({ mode: "smart", repertoireId: drill.repertoireId, targets: drill.targets, onlyTargetNodes: true, fresh: true });
  });
  $("train-summary-recap")?.addEventListener("click", (e) => {
    const row = e.target.closest?.("[data-missed-index]"), item = row && trainState.trainResult?.missedItems?.[Number(row.dataset.missedIndex)];
    if (item && (item.fenAfter || item.fenBefore)) boards.train?.setPosition({ fen: item.fenAfter || item.fenBefore, legalMoves: [], lastMove: item.fenAfter ? item.uci : null, cue: false });
  });
  $("train-due-scope").addEventListener("click", (e) => openTrainPicker(e.currentTarget, {
    label: "Due queue from",
    items: [{ id: "", label: "All repertoires" }, ...trainRepertoireItems(appState)],
    selected: [trainState.trainScope?.repertoireId || ""],
    onChange: ([id]) => { setDueScope(id || null); void paintTrainHome(); },
  }));
  $("train-rehearse-scope").addEventListener("click", (e) => openTrainPicker(e.currentTarget, {
    label: "Rehearse",
    items: trainRepertoireItems(appState),
    selected: [trainState.trainingRepertoireId || ""],
    onChange: ([id]) => { trainState.trainingRepertoireId = id; void paintTrainHome(); },
  }));
  $("train-play-book").addEventListener("click", async (e) => {
    const anchor = e.currentTarget; cachedOpponentTwins = await refreshCachedOpponentTwins();
    openTrainPicker(anchor, { label: "Opponent", items: buildPlayBookPickerItems(PLAY_BOOKS, BOOK_NAMES, usableBooks(), cachedOpponentTwins), selected: [playBook() === "twin" && trainState.playTwin?.key ? `twin:${trainState.playTwin.key}` : playBook()], onChange: ([id]) => { applyPlayBookPick(id, cachedOpponentTwins, trainState); void paintTrainHome(); } });
  });
  // A Random-position discovery is the Practice pane's own work: leaving the
  // pane cancels it, so a late position cannot open its game over the Drill
  // rows, and the freed button retries at once back on Practice. Retapping
  // the current tab is not a switch and cancels nothing.
  bindTrainPhone((book) => { trainState.playBook = book; void paintTrainHome(); }, (from) => from === "play" && cancelLuckyPractice(trainState));
  $("train-play-reps").addEventListener("click", (e) => openTrainPicker(e.currentTarget, {
    label: "Opponent plays from",
    items: trainRepertoireItems(appState, { shared: false }),
    selected: selectedTrainRepertoireIds(),
    multi: true,
    onChange: (ids) => { trainState.playRepertoireIds = ids; persistPlayRepertoireIds(); void paintTrainHome(); },
  }));
  document.querySelectorAll("#train-play-color .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => { if (!btn.disabled) setPlayPickerColor(btn.dataset.color); });
  });
  try {
    if (localStorage.getItem(PLAY_COLOR_KEY) === "black") setPlayPickerColor("black", { persist: false });
  } catch { /* private mode */ }
  $("train-blitz-toggle").addEventListener("click", (e) => {
    const next = !session.blitzEnabled();
    session.setBlitzEnabled(next);
    e.currentTarget.classList.toggle("is-on", next);
    e.currentTarget.setAttribute("aria-checked", String(next));
  });
  $("train-blitz-toggle").classList.toggle("is-on", session.blitzEnabled());
  $("train-blitz-toggle").setAttribute("aria-checked", String(session.blitzEnabled()));
  $("train-history-open").addEventListener("click", async () => {
    if (!requireSignIn("Sign in to view your training history", "train-history")) return;
    const owner = currentOwnerId();
    try {
      const { openTrainingHistory } = await import("../views/train-history.js");
      if (currentOwnerId() === owner) openTrainingHistory(owner, run => currentOwnerId() === owner && session.openPlayInAnalyze(run));
    } catch { setStatusError("Could not open History. Reload and try again."); }
  });
  $("train-hint").addEventListener("click", () => session.trainHint());
  $("train-skip").addEventListener("click", () => session.skipTrainingLine());
  $("play-takeback").addEventListener("click", () => session.takebackPlaySession());
  $("play-resign").addEventListener("click", async () => {
    const ok = await showConfirmModal({ title: "Resign this game?", okLabel: "Resign", cancelLabel: "Keep playing", tone: "danger" });
    if (ok) session.resignPlaySession();
  });
  $("play-analyze").addEventListener("click", () => session.openPlayInAnalyze());
}
