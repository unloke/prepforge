import "./library.css";
import "../phone/library.css";
import "./library-stage.css";
import { rememberShape } from "../shape.js";
import { LIBRARY_REGIONS } from "./library-regions.js";
import { createLibraryNext } from "./library-next.js";
import { html } from "../html.js";
export { mountOpeningStart } from "../opening-start.js";
import { repertoireLimitMessage } from "../repertoire-limit.js";
import { loadTeamDirectory } from "../team-directory.js";
import { reveal } from "../list-enter.js";
import { readTextFile } from "../read-text-file.js";
import { createLibraryRows } from "./library-rows.js";
import { acceptRepertoireListing, fetchRepertoireListing, refreshRepertoireListing } from "../repertoire-listing.js";
// Dashboard tab rendering (lazy-loaded from app.js).

import {
  isPackageJsonFilename,
  MALFORMED_JSON_IMPORT_ERROR,
  repertoirePackages,
} from "./import-format.js";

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
    }),
  );
  ["dragleave", "dragend"].forEach((type) =>
    element.addEventListener(type, (event) => {
      stop(event);
      element.classList.remove("file-over");
    }),
  );
  element.addEventListener("drop", (event) => {
    stop(event);
    element.classList.remove("file-over");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) onFile(file);
  });
}

// Library filter bar (prototype All / White / Black / Shared / Disabled plus a
// repertoire name search): a pure client-side predicate over the cached
// /api/repertoires listing. Own rows match on their production fields (name,
// color, shared, is_active); received shared rows carry `sharedRow`. Filtering never refetches or reshapes a row.
// "caro kann" finds "Caro-Kann", "grunfeld" finds "Grünfeld".
const foldText = (text) => String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function filterLibraryRows(rows, { filter = "all", query = "" } = {}) {
  const q = foldText(query);
  return (rows || []).filter((item) => {
    if (q && !foldText(item.name).includes(q)) return false;
    if (filter === "all") return true;
    if (filter === "shared") return item.sharedRow === true || item.shared === true;
    if (filter === "disabled") return item.is_active === false;
    return String(item.color || "") === filter;
  });
}

const GUEST_NOTE_KEY = "prepforge.guest_note_closed";

export function createDashboardView({
  appState, buildState, teamsState, trainState,
  api,
  postJson,
  setStatus,
  setStatusError = (message) => setStatus(message),
  localDateString,
  openTrain,
  editRepertoire,
  openRepertoireContextMenu,
  createRepertoirePrompt,
  hydrateBuild,
  showInputModal,
  promptImportRepertoireFromPgn,
  ensureSession, openAuthModal,
  onLibraryStateChange = null,
  goToView,
  previewRenderers = null,
  showStart = () => {},
}) {
  let eventsBound = false;
  const next = createLibraryNext({ api, localDateString, editRepertoire, renderers: previewRenderers });

  // Library preview selection. The prototype's preview pane is driven by real
  // listing data only: root_fen draws the mini board and the cached health
  // badge fills the mastery mix. One click previews; double-click (or Enter on
  // a selected row) opens the workspace — the full production action.
  let selectedRepId = null;

  // Library filter state (client-side — see filterLibraryRows). Kept across
  // listings so an import or delete doesn't reset the user's filter.
  let libraryFilter = "all";
  let libraryQuery = "";
  let repListCache = { own: [], shared: [] };
  let repListLoaded = false;

  // ---- Painting only what changed -----------------------------------------
  // One load renders each surface twice: the cached team names arrive first
  // (they are already in state), then the fresh /api/repertoires listing. Both
  // writes replaced every node with the same content, which replayed the row
  // entrance over the whole table and rebuilt the Today strip's Train button.
  // Remember the markup each element was given and skip an identical rewrite;
  // the callers that repaint bind their listeners only when a write happened.
  const paintedMarkup = new WeakMap();
  function paint(element, markup) {
    if (!element) return false;
    const next = String(markup ?? "");
    if (paintedMarkup.get(element) === next) return false;
    paintedMarkup.set(element, next);
    element.innerHTML = next;
    return true;
  }
  // A surface written by something other than paint() (the row reconciliation
  // owns its own nodes) drops its note, so the next paint cannot mistake a
  // stale string for what is on screen.
  function forget(element) {
    if (element) paintedMarkup.delete(element);
  }

  // Full loads and mutation refreshes share ownership of the same list/cache.
  let loadSeq = 0;
  function currentLoad(seq) {
    const owner = appState.accountUserId;
    const generation = appState.ownerGeneration;
    return () => seq === loadSeq && owner === appState.accountUserId && generation === appState.ownerGeneration;
  }
  function reportListFailure(message) {
    if (!repListLoaded) renderLibraryListError(message);
    else {
      const status = document.getElementById("library-refresh-status");
      if (status) {
        status.hidden = false;
        status.innerHTML = html`${message} <button class="btn sm" type="button" data-reload>Retry</button>`;
        status.querySelector("button")?.addEventListener("click", loadDashboardRepertoires);
      }
    }
  }

  // The colour dot already shows White/Black on list rows, so the subline
  // carries only the move count (detail previews keep the colour word).
  function repSubline(item, { detail = false } = {}) {
    const bits = detail ? [String(item.color || "") === "black" ? "Black" : "White"] : [];
    if (item.health && item.health.trainable) {
      bits.push(`${item.health.trainable} move${item.health.trainable === 1 ? "" : "s"}`);
    }
    if (!detail) return bits.join(" · ");
    if (item.is_active === false) bits.push("disabled");
    if (item.shared) bits.push("shared");
    return bits.join(" · ");
  }

  function countBadge(n) {
    const el = document.getElementById("dashboard-rep-count");
    if (!el) return;
    // Signed-in libraries always show their real count (0 included, as in the
    // prototype); null hides it while signed out.
    el.hidden = n == null;
    el.textContent = n == null ? "" : String(n);
  }

  // The listing is the live source for the repertoire count: create, import,
  // delete and set-active all refresh it, and none of them re-read
  // /api/dashboard. Same rows the Library table shows (pending deletes gone).
  function ownRepertoireCount() {
    return repListLoaded ? repListCache.own.length : null;
  }

  // Never-trained moves across the caller's active repertoires, from the
  // listing's per-repertoire health. null until the listing has loaded.
  function newMovesToLearn() {
    if (!repListLoaded) return null;
    return repListCache.own.reduce((sum, item) => {
      if (item.is_active === false || !item.health) return sum;
      return sum + (Number(item.health.untrained) || 0);
    }, 0);
  }

  // Weak moves across the caller's active repertoires. The Smart queue trains
  // them as reviews ("1 review move ready"), so the Today strip must not call
  // reviews clear while one is waiting (UX walkthrough 2026-10-01 P1-1).
  function weakMovesToReview() {
    if (!repListLoaded) return 0;
    return repListCache.own.reduce((sum, item) => {
      if (item.is_active === false || !item.health) return sum;
      return sum + (Number(item.health.weak) || 0);
    }, 0);
  }

  // Active repertoires the listing knows nothing about yet: the coverage badge
  // is written the first time a repertoire is opened or trained, so until then
  // its new and weak moves are unknown, not zero. The strip must not report a
  // clear queue while a repertoire's size is still unknown.
  function unopenedRepertoireCount() {
    if (!repListLoaded) return 0;
    return repListCache.own.filter((item) => item.is_active !== false && !item.health).length;
  }

  // Queue line for the Today strip. "Queue is clear" next to a "41 new" row
  // read as a contradiction (UX walkthrough P1-4): reviews and never-trained
  // moves are reported separately.
  //
  // The strip answers one question — what to study next — so the queue's first
  // fact is its headline and the rest is one quieter line under it. Run as a
  // single 13px sentence, the fact the Train button turns on was the third item
  // in a list of four.
  function todayQueue(due, soon, newMoves, weak = 0, unopened = 0) {
    let primary;
    if (due > 0) primary = `${due} due now`;
    else if (weak > 0) primary = `${weak} weak spot${weak === 1 ? "" : "s"} to review`;
    else if (unopened > 0) primary = `${unopened} repertoire${unopened === 1 ? "" : "s"} not opened yet`;
    else if (newMoves > 0) primary = `${newMoves} new move${newMoves === 1 ? "" : "s"} to learn`;
    else primary = "Reviews clear";
    const more = [];
    if (newMoves > 0 && !primary.endsWith("to learn")) more.push(`${newMoves} new move${newMoves === 1 ? "" : "s"}`);
    if (soon > 0) more.push(`${soon} coming up in 24h`);
    if (!more.length && primary === "Reviews clear") primary = "Queue is clear";
    return { primary, more };
  }

  let lastTodayPayload = null;
  let todayWaits = false; // Today failed along with the list, whose retry reads both

  // A failed statistics read owns the strip's slot: the message once, with the
  // retry that fixes it. Re-entering the Library (boot starts two reads) must
  // not wipe this card, so it is only replaced by success or another failure.
  function retryDashboard() {
    setStatus("Ready");
    return loadDashboard().catch(() => {}); // the page shows the new failure
  }

  function renderTodayError(message) {
    const card = document.getElementById("dashboard-today");
    if (!card) return;
    reveal(card);
    const written = paint(card, html`<div class="today-error" role="alert" data-testid="today-error"><span>Today is unavailable: ${message}</span><button type="button" class="btn sm" data-today-retry data-reload title="Reload today's counts">Try again</button></div>`);
    lastTodayPayload = null;
    if (written) card.querySelector("[data-today-retry]")?.addEventListener("click", retryDashboard);
  }

  function renderDashboardToday(payload) {
    const card = document.getElementById("dashboard-today");
    if (!card) return;
    lastTodayPayload = payload;
    // An account with no repertoire gets the opening start, not a strip of zeros.
    if (ownRepertoireCount() === 0) return void (card.hidden = true);
    const streak = payload.streak || { current: 0, best: 0, trained_today: false };
    const due = payload.due_reviews || 0;
    const soon = payload.due_soon || 0;
    // A streak-at-risk notice is the one line here that asks for something
    // now, so it takes the strip's second line in place of the week's summary.
    // "Train today to keep your 5-day streak" is not that: it restates the
    // figure beside it and the button under it.
    let warningHtml = "";
    if (!streak.trained_today && streak.current > 0) {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const msLeft = midnight - now;
      if (msLeft < 5 * 60 * 60 * 1000) {
        const h = Math.floor(msLeft / 3600000);
        const m = Math.floor((msLeft % 3600000) / 60000);
        const left = h > 0 ? `${h}h ${m}m` : `${m}m`;
        warningHtml = html`<p class="today-warning" role="alert">${left} left to keep your ${streak.current}-day streak</p>`;
      }
    }
    const best = streak.best > 1 ? html`<small>best ${streak.best}</small>` : "";
    const newMoves = newMovesToLearn();
    const weak = weakMovesToReview();
    const unopened = unopenedRepertoireCount();
    const queuePending = ownRepertoireCount() === null;
    const queue = todayQueue(due, soon, newMoves, weak, unopened);
    // Nothing due but new moves waiting: the smart queue teaches them, so say so.
    const learnNew = due === 0 && weak === 0 && newMoves > 0;
    const recap = payload.recap || null;
    let recapHtml = "";
    if (recap && (recap.moves_reviewed_7d > 0 || recap.mastered_now > 0)) {
      const delta = recap.mastered_delta;
      const bits = [
        html`<b>${recap.moves_reviewed_7d}</b> this week`,
        html`<b>${recap.mastered_now}</b> mastered${delta ? html` <span class="${delta > 0 ? "up" : "down"}">${delta > 0 ? "+" : "−"}${Math.abs(delta)}</span>` : ""}`,
      ];
      recapHtml = html`<p class="today-recap">${bits.map((bit, i) => html`${i ? html` &middot; ` : ""}${bit}`)}</p>`;
    }
    // Before the first training day there is no streak to show.
    const written = paint(card, html`${streak.current || streak.best ? html`
    <div class="today-streak" data-lit="${streak.trained_today ? "1" : "0"}" data-count="${streak.current}">
      <span class="today-count">${streak.current}</span>
      <span class="today-unit"><svg class="today-flame" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.5 3.5c.6 3.2-1.8 5-1.8 7.5 0 1.4 1 2.4 2.2 2.4 1.5 0 2.5-1.3 2.5-3.1 2.1 1.7 3.1 4 3.1 6.2A6.5 6.5 0 0 1 12 22a6.5 6.5 0 0 1-6.5-6.5c0-4 2.9-7.1 7-12Z"/></svg>day streak</span>
    </div>` : ""}
    <div class="today-body">
      ${queuePending
        ? html`<p class="today-queue skeleton-text" aria-hidden="true">Loading queue</p>`
        : queue.primary ? html`<p class="today-queue">${queue.primary}</p>` : ""}
      ${warningHtml || (queue.more.length
        ? html`<p class="today-more">${queue.more.map((bit, i) => html`${i ? html` &middot; ` : ""}${bit}`)}</p>`
        : best || html`<p class="today-more" aria-hidden="true"></p>`)}
    </div>
    <div class="today-aside">${recapHtml}</div>
    <button class="btn primary onward" id="dashboard-train-now" data-testid="dashboard-train-now"${learnNew ? html` aria-label="Learn new moves"` : ""}>${learnNew ? "Learn" : "Train"}</button>
  `);
    reveal(card);
    if (!written) return;
    document.getElementById("dashboard-train-now").addEventListener("click", () => openTrain({ mode: "smart" }));
  }

  // ---- Library list rendering ----------------------------------------------
  // The list renders from `repListCache` (the /api/repertoires listing: own
  // repertoires + received team shares) so the filter bar can re-render
  // client-side without another round trip. The rows themselves are painted by
  // `libraryRows`, which reconciles them against what is already on screen
  // instead of rewriting the table (see that module for why).

  const libraryRows = createLibraryRows({
    // Clicking an own row selects it, then opens its workspace; a received
    // share opens at the caller's role without claiming the local selection.
    openOwn: (repId) => {
      selectedRepId = repId;
      editRepertoire(repId);
    },
    openShared: (repId) => editRepertoire(repId),
    openRepertoireContextMenu,
    repSubline,
    // The row starts or resumes this repertoire's smart queue.
    trainRepertoire: (repId) => openTrain && openTrain({ mode: "smart", repertoireId: repId }),
  });

  // An empty library (signed out, or no repertoires yet) is the prototype's
  // onboarding card: no filter chips, column header or row hint over nothing.
  // A failed load (/api/dashboard or /api/repertoires) uses the same empty
  // layout plus is-error, which also hides the search over an unknown list.
  function setLibraryEmpty(empty, { error = false } = {}) {
    const card = document.querySelector("#view-dashboard .lib-list");
    if (card) {
      card.classList.toggle("is-loading", false);
      card.classList.toggle("is-empty", empty || error);
      card.classList.toggle("is-error", error);
    }
    if (onLibraryStateChange) onLibraryStateChange();
  }

  // First listing failure offers a scoped Retry; refresh keeps usable rows.
  function renderLibraryListError(message) {
    const container = document.getElementById("dashboard-repertoires");
    if (!container) return;
    repListCache = { own: [], shared: [] };
    repListLoaded = false;
    countBadge(null);
    setListboxRole(container, false);
    setLibraryEmpty(true, { error: true });
    showStart(false);
    paint(container, html`
      <div class="empty-state is-error" role="alert" data-testid="library-list-error">
        <h3>Could not refresh your repertoires.</h3>
        <p>${String(message || "The server did not respond.")}</p>
        <div class="row gap">
          <button type="button" class="btn primary" data-lib-action="retry-list" data-reload>Try again</button>
        </div>
      </div>`);
    selectedRepId = null;
  }

  function renderRepertoireList() {
    const container = document.getElementById("dashboard-repertoires");
    if (!container) return;
    const focused = document.activeElement;
    const focusedRow = focused?.closest?.(".lib-row");
    const focusedId = focusedRow && container.contains(focusedRow) ? focusedRow.dataset.repertoireId : null;
    const focusedMenu = focusedId && focused.matches(".row-menu-btn");
    const universe = [...repListCache.own, ...repListCache.shared];
    setLibraryEmpty(!universe.length);
    const shown = filterLibraryRows(universe, {
      filter: libraryFilter,
      query: libraryQuery,
    });
    if (!universe.length) {
      selectedRepId = null;
      showStart(true);
      return;
    }
    showStart(false);
    if (!shown.length) {
      // Non-empty list narrowed to nothing by the filter/search. On phones the
      // filter chips are hidden in this state, so the card carries the way back.
      const q = libraryQuery.trim();
      setListboxRole(container, false);
      paint(container, html`<div class="empty-state lib-no-match" data-testid="library-no-match">
        <p>No repertoires match ${q ? "this search" : "this filter"}.</p>
        <button type="button" class="btn sm" data-lib-action="clear-filter">Clear filter</button>
      </div>`);
      selectedRepId = null;
      return;
    }
    setListboxRole(container, true);
    // Selection follows the visible list: narrowing the table moves the
    // selection to the first shown row when the old one is filtered out — the
    // same rule the unfiltered table has for a row that disappears.
    const shownOwn = shown
      .filter((item) => !item.sharedRow)
      .sort((a, b) => (a.is_active === false ? 1 : 0) - (b.is_active === false ? 1 : 0));
    // The repertoire open in Build is the selected row: one created or opened
    // elsewhere (Build's New repertoire, the palette, a link) is the one to mark.
    const openId = buildState.build?.repertoire_id ? String(buildState.build.repertoire_id) : null;
    if (openId && shownOwn.some((item) => String(item.id) === openId)) selectedRepId = openId;
    if (!selectedRepId || !shownOwn.some((item) => String(item.id) === selectedRepId)) {
      selectedRepId = shownOwn.length ? String(shownOwn[0].id) : null;
    }
    // A filter or search keeps the rows it still shows: they are already
    // settled on screen, so narrowing the table does not replay the entrance.
    const painted = libraryRows.render(
      container,
      shownOwn,
      shown.filter((item) => item.sharedRow),
      { selectedRepId },
    );
    // The row painter owns the nodes, so the note paint() keeps for the empty
    // states in this same container no longer describes what is there.
    forget(container);
    // Focus follows the repertoire, not its node: a kept row usually keeps its
    // focus for free, and one that was rebuilt (the row changed) or moved (the
    // server reordered the list) is put back on the same repertoire. Search,
    // menus and other views keep whatever they had.
    if (focusedId) {
      const row = [...painted].find((el) => el.dataset.repertoireId === focusedId);
      const target = focusedMenu ? row?.querySelector(".row-menu-btn") : row;
      if (target && globalThis.document.activeElement !== target) target.focus({ preventScroll: true });
    }
  }

  // Semantic list of repertoire rows (each row carries interactive queue chips
  // and an actions menu, so listbox/option semantics would violate ARIA).
  function setListboxRole(container, on) {
    const cols = document.getElementById("lib-cols");
    if (cols) cols.hidden = !on;
    if (on) {
      container.setAttribute("role", "list");
      container.setAttribute("aria-label", "Repertoires");
    } else {
      container.removeAttribute("role");
      container.removeAttribute("aria-label");
    }
  }

  function updateLibraryFilterChips() {
    document.querySelectorAll("[data-lib-filter]").forEach((btn) => {
      const on = (btn.dataset.libFilter || "all") === libraryFilter;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  function setLibraryFilter(filter) {
    libraryFilter = filter || "all";
    updateLibraryFilterChips();
    renderRepertoireList();
  }

  function setLibraryQuery(query) {
    libraryQuery = String(query ?? "");
    renderRepertoireList();
  }

  // The query lives in the input element, so clearing it clears both.
  function clearLibraryFilter() {
    libraryQuery = "";
    const search = document.getElementById("lib-filter-search");
    if (search) search.value = "";
    setLibraryFilter("all");
  }

  // Fetches and renders the listing; throws on failure so each caller picks
  // its own error composition.
  async function fetchDashboardRepertoires(seq, isCurrent = currentLoad(seq), authoritativeRefresh = false) {
    // Team names are optional and never block usable repertoire rows.
    if (appState.signedIn) {
      void loadTeamDirectory(appState, teamsState, api).then((teams) => {
        if (teams !== null && isCurrent() && repListLoaded) renderRepertoireList();
      }).catch(() => {});
    }
    const read = authoritativeRefresh ? refreshRepertoireListing : fetchRepertoireListing;
    const listing = read(api, appState.accountUserId, appState.ownerGeneration || 0);
    let payload = await listing;
    if (!isCurrent()) return false;
    if (!payload || !acceptRepertoireListing(listing, appState.accountUserId, appState.ownerGeneration || 0)) {
      if (appState.repertoireListGeneration !== (appState.ownerGeneration || 0)) return false;
      payload = { repertoires: appState.repertoireList || [], shared: appState.sharedRepertoireList || [] };
    }
    const status = document.getElementById("library-refresh-status");
    if (status) status.hidden = true;
    appState.repertoireList = payload.repertoires || [];
    appState.sharedRepertoireList = payload.shared || [];
    appState.repertoireListGeneration = appState.ownerGeneration || 0;
    if (appState.account) appState.account.repertoireCount = appState.repertoireList.length;
    const visible = (payload.repertoires || []).filter(
      (item) => !appState.pendingRepDeletes.has(String(item.id)),
    );
    const sharedRows = (Array.isArray(payload.shared) ? payload.shared : []).map(
      (item) => ({ ...item, sharedRow: true }),
    );
    // The count badge counts the full listing — never the filtered view.
    countBadge(visible.length + sharedRows.length);
    repListCache = { own: visible, shared: sharedRows };
    repListLoaded = true;
    renderRepertoireList();
    // The Today strip's "new moves" depends on this listing.
    const today = document.getElementById("dashboard-today");
    if (lastTodayPayload && today) renderDashboardToday(lastTodayPayload);
    // A first-run strip (no dashboard read yet) still learns it has none.
    else refreshFirstRunAction();
    return true;
  }

  // Background refresh (after CRUD elsewhere): a failure only replaces the
  // list with a scoped error card — Today stays as it was —
  // and is reported through setStatusError. Resolves to false on failure.
  async function loadDashboardRepertoires() {
    const seq = ++loadSeq;
    const isCurrent = currentLoad(seq);
    try {
      return await fetchDashboardRepertoires(seq, isCurrent, true);
    } catch (error) {
      if (!isCurrent()) return false;
      reportListFailure(error.message);
      return false;
    }
  }

  // The one reminder that a guest's work lives in this browser. Closed, it
  // stays closed.
  function paintGuestNote() {
    const note = document.getElementById("guest-note");
    if (note) note.hidden = !appState.guest || !!localStorage.getItem(GUEST_NOTE_KEY);
  }

  // Signed out there is nothing to list: the opening start is the page. No
  // owner-scoped API calls.
  function renderSignedOut() {
    loadSeq += 1;
    repListCache = { own: [], shared: [] };
    repListLoaded = false;
    selectedRepId = null;
    lastTodayPayload = null;
    next.clear();
    document.getElementById("dashboard-today").hidden = true;
    showStart(true);
  }

  // A listing refresh can land before the first dashboard read; a first-run
  // strip only follows the count once it is known.
  function refreshFirstRunAction() {
    const card = document.getElementById("dashboard-today");
    if (!card || card.hidden) return;
    const train = card.querySelector('[data-testid="dashboard-train-now"]');
    if (!train || !ownRepertoireCount()) return;
    if (lastTodayPayload) renderDashboardToday(lastTodayPayload);
  }

  // Either endpoint failing leaves its error card and rethrows. Both failing is
  // one failure, told once: the list names it and its retry reads both again.
  async function loadDashboard() {
    paintGuestNote();
    const seq = ++loadSeq;
    const isCurrent = currentLoad(seq);
    const today = document.getElementById("dashboard-today");
    const list = document.getElementById("dashboard-repertoires");
    if (!repListLoaded && today && !today.innerHTML && list && !list.innerHTML) {
      today.hidden = false;
      today.innerHTML = html`<div class="today-streak is-skeleton" aria-hidden="true"><span class="today-count skeleton-text">0</span><span class="today-unit skeleton-text">day streak</span></div><div class="today-body is-skeleton" aria-hidden="true"><p class="today-queue skeleton-text">Today's queue</p></div>`;
      list.innerHTML = html`<div class="lib-row is-skeleton" inert aria-hidden="true"><span class="lib-opt"><span class="lib-cell-rep"><span class="color-dot skeleton-dot"></span><span class="lib-name"><span class="lib-name-line"><b class="name skeleton-text">Opening repertoire</b></span><small class="rep-sub skeleton-text">Moves</small></span></span></span></div>`;
    }
    const statistics = (async () => {
      try {
        const payload = await api(`/api/dashboard?local_date=${localDateString()}`);
        if (!isCurrent()) return;
        if (payload.streak) appState.dayStreak = payload.streak;
        renderDashboardToday(payload);
      } catch (error) {
        if (!isCurrent()) return;
        throw error;
      }
    })();
    const listing = fetchDashboardRepertoires(seq, isCurrent).catch((error) => {
      if (isCurrent()) reportListFailure(error.message);
      throw error;
    });
    const results = await Promise.allSettled([statistics, listing]);
    if (!isCurrent()) return;
    const [stats, reps] = results;
    todayWaits = stats.status === "rejected" && reps.status === "rejected";
    if (todayWaits) today.hidden = !lastTodayPayload;
    else if (stats.status === "rejected") renderTodayError(stats.reason.message);
    if (reps.status === "rejected") {
      if (!lastTodayPayload) next.clear();
    } else if (repListCache.own.length) {
      void next.load(isCurrent, () => rememberShape("library", LIBRARY_REGIONS));
    } else next.clear();
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  async function dashboardImportPgn() {
    const full = repertoireLimitMessage();
    if (full) {
      setStatusError(full);
      return;
    }
    try {
      await promptImportRepertoireFromPgn("");
    } catch (_) {
      /* status already set */
    }
  }

  async function handleImportPgnFile(file) {
    if (!file) return;
    const full = repertoireLimitMessage();
    if (full) {
      setStatusError(full);
      return;
    }
    let text;
    try {
      text = await readTextFile(file);
    } catch (_) {
      setStatus("Could not read file");
      return;
    }
    // Route by EXTENSION only: a .pgn whose text begins with a brace comment ({…})
    // must stay a PGN import, and a .json that isn't a valid PrepForge package must
    // fail with a clear package-import error instead of a JSON parse detail.
    if (isPackageJsonFilename(file.name)) {
      try {
        let pkg;
        try {
          pkg = JSON.parse(text);
        } catch (_) {
          throw new Error(MALFORMED_JSON_IMPORT_ERROR);
        }
        if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
          throw new Error(MALFORMED_JSON_IMPORT_ERROR);
        }
        if (!(await ensureSession())) return;
        const packages = repertoirePackages(pkg);
        if (!packages.length) throw new Error("No repertoires in this file.");
        let payload;
        for (const [done, one] of packages.entries()) {
          try {
            payload = await postJson("/api/repertoires/import", { package_json: JSON.stringify(one) });
          } catch (error) {
            if (!done) throw error;
            await loadDashboardRepertoires();
            throw new Error(`Imported ${done} of ${packages.length} repertoires. ${error.message}`);
          }
        }
        await hydrateBuild(payload, payload.selected_node_id);
        trainState.trainingRepertoireId = payload.repertoire_id;
        await loadDashboardRepertoires();
        setStatus(packages.length > 1 ? `Imported ${packages.length} repertoires` : `Imported ${payload.name}`);
      } catch (error) {
        setStatus(error.message);
      }
      return;
    }
    try {
      await promptImportRepertoireFromPgn(text, {
        defaultName: file.name.replace(/\.[^.]+$/, ""),
      });
    } catch (_) {
      /* status already set */
    }
  }

  function bind() {
    if (eventsBound) return;
    eventsBound = true;

    const newRep = () => createRepertoirePrompt({ title: "New repertoire" });
    const importPgn = () => dashboardImportPgn().catch(() => {});
    const libAction = (action) => {
      if (action === "new") newRep();
      else if (action === "import") importPgn();
      else if (action === "clear-filter") {
        clearLibraryFilter();
      } else if (action === "retry") {
        void retryDashboard();
      } else if (action === "retry-list") {
        if (todayWaits) return void retryDashboard();
        loadDashboardRepertoires().then((ok) => {
          if (ok) setStatus("Ready");
        });
      } else if (action === "analyze" && goToView) goToView("analyze");
      else if (action === "train" && openTrain) openTrain({ mode: "smart" });
    };
    const newRepBtn = document.getElementById("dashboard-new-rep");
    if (newRepBtn) newRepBtn.addEventListener("click", newRep);
    const importBtn = document.getElementById("dashboard-import-pgn");
    if (importBtn) importBtn.addEventListener("click", importPgn);
    // The empty state repeats the two header actions (re-rendered with the
    // list, so delegated from the stable container).
    const listEl = document.getElementById("dashboard-repertoires");
    if (listEl) {
      listEl.addEventListener("click", (event) => {
        const btn = event.target.closest && event.target.closest("[data-lib-action]");
        if (btn) libAction(btn.dataset.libAction);
      });
    }
    const importInput = document.getElementById("dashboard-import-input");
    if (importInput) {
      importInput.addEventListener("change", (event) => {
        handleImportPgnFile(event.target.files && event.target.files[0]).catch(() => {});
      });
    }

    // Library filter bar (segmented filters + repertoire search) — client-side.
    document.querySelectorAll("[data-lib-filter]").forEach((btn) => {
      btn.addEventListener("click", () => setLibraryFilter(btn.dataset.libFilter));
    });
    document.getElementById("guest-note-signup")?.addEventListener("click", () => openAuthModal("register"));
    document.getElementById("guest-note-x")?.addEventListener("click", () => {
      localStorage.setItem(GUEST_NOTE_KEY, "1");
      paintGuestNote();
    });
    const libSearch = document.getElementById("lib-filter-search");
    if (libSearch) {
      libSearch.addEventListener("input", () => setLibraryQuery(libSearch.value));
    }

    const dashCard = document.getElementById("dashboard-repertoires");
    bindDropZone(dashCard && dashCard.closest(".card"), (file) => {
      handleImportPgnFile(file).catch(() => {});
    });
  }

  return {
    bind,
    loadDashboard,
    loadDashboardRepertoires,
    renderDashboardToday,
    renderSignedOut,
    setLibraryFilter,
    setLibraryQuery,
  };
}
