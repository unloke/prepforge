import { onLongAway } from "./long-away.js";
import { html } from "./html.js";
import { appState, boards, buildState, teamsState, trainState } from "./core/state.js";
import { api, postJson, setStatus, setStatusError } from "./core/api.js";
import { normalizeRepertoireColor, repertoireColorField } from "./repertoire-color.js";
import { exportedSide, pgnSide } from "./pgn-side.js";
import { repertoireLimitMessage } from "./repertoire-limit.js";
import { hooks } from "./core/hooks.js";
import { plainError } from "./api-errors.js";
import { showInputModal } from "./core/modals.js";
import { playerDayQuery } from "./core/api.js";
import { leftOutNote } from "./plural.js";
import { MAX_PGN_CHARS } from "./generated/shared-constants.js";
import { localBoardInfo } from "./chess-local.js";
import { createWelcome } from "./library-welcome.js";
import { keepStartDraft } from "./build-layout-prefs.js";

// The Library (dashboard) page: its lazy chunk, the listing load, and importing
// a PGN as a repertoire. The view itself is views/dashboard.js.

let switchView, hydrateBuild, syncViewHeads, openTrain,
  editRepertoire, openRepertoireContextMenu, newRepertoire, ensureSession,
  openAuthModal, parseFenBoard, pieceSvg;

export let dashboardView = null;

export function createLibrary(deps) {
  ({ switchView, hydrateBuild, syncViewHeads, openTrain,
    editRepertoire, openRepertoireContextMenu, newRepertoire, ensureSession,
    openAuthModal, parseFenBoard, pieceSvg } = deps);
  // Kept with the others, so the piece and board settings reach it too.
  hooks.createBoard = (config) => (boards[config.boardId] = deps.createBoard(config));
  return { preloadDashboardView, ensureDashboardView, loadDashboard, refreshDashboardRepertoires,
    startOpening, followView, showBuildStart, showBuildError, defaultRepertoireNameFromPgn, importRepertoireFromPgnText, promptImportRepertoireFromPgn,
    get dashboardView() { return dashboardView; } };
}

let dashboardModulePromise = null;


export function preloadDashboardView() {
  if (!dashboardModulePromise) {
    dashboardModulePromise = import("./views/dashboard.js").catch((err) => {
      dashboardModulePromise = null;
      throw err;
    });
  }
  return dashboardModulePromise;
}

export async function ensureDashboardView() {
  const mod = await preloadDashboardView();
  if (!dashboardView) {
    dashboardView = mod.createDashboardView({
      appState, buildState, teamsState, trainState,
      api,
      postJson,
      setStatus,
      setStatusError,
      playerDayQuery,
      openTrain,
      editRepertoire,
      openRepertoireContextMenu,
      newRepertoire,
      hydrateBuild,
      showInputModal,
      promptImportRepertoireFromPgn,
      ensureSession, openAuthModal,
      onLibraryStateChange: syncViewHeads,
      goToView: switchView,
      // Library preview mini-board: FEN decode + the product's piece SVGs over
      // the real listing root_fen. Pure DOM helpers — no engine, no board.
      previewRenderers: { parseFenBoard, pieceSvg },
      showStart: (on) => showLibraryStart(on, mod.mountOpeningStart),
    });
    dashboardView.bind();
    onLongAway(() => { if (appState.signedIn && appState.currentView === "dashboard") void loadDashboard(); });
  }
  return dashboardView;
}

// ---- The opening start (opening-start.js) ----------------------------------

const drawOn = (board) => ({
  show({ fen, lastMove, side, back, heard }) {
    board.setOrientation(side);
    board.setPosition({ fen, lastMove, legalMoves: localBoardInfo(fen).legal_moves, back, cue: heard ? undefined : false });
  },
  point: (ucis, pick) => board.setBranchArrows(ucis, pick),
});

const startActions = {
  go: startOpening,
  import: ({ name, color } = {}) => {
    const full = repertoireLimitMessage();
    if (full) return void setStatusError(full);
    void promptImportRepertoireFromPgn("", { name, defaultColor: color }).catch(() => {});
  },
};

// Whatever it begins with, a new repertoire opens on Repertoire: the moves that went
// in, the name, and Train beside it.
let starting = false;
export async function startOpening({ name, color, sans }) {
  if (starting) return;
  const full = repertoireLimitMessage();
  if (full) return void setStatusError(full);
  try {
    starting = true;
    const called = name || "New repertoire";
    if (sans.length) await importRepertoireFromPgnText(`${sans.join(" ")} *`, { name: called, color, selectEnd: true, open: true });
    else {
      if (!(await ensureSession())) throw new Error("Could not save. Try again.");
      await openCreated(await postJson("/api/repertoires/create", { name: called, color }), undefined, { open: true });
    }
  } catch (error) {
    setStatusError(error.message);
  } finally {
    starting = false;
  }
}

// `open` goes to it at once: the Library catches up behind.
async function openCreated(payload, nodeId = payload.selected_node_id, { revealSelection = false, open = false } = {}) {
  if (open) keepStartDraft(null);
  await hydrateBuild(payload, nodeId, { revealSelection });
  if (open) switchView("build");
  trainState.trainingRepertoireId = payload.repertoire_id;
  await refreshDashboardRepertoires();
}

let libraryStart = null;
const welcome = createWelcome({ start: () => libraryStart });
function showLibraryStart(on, mount) {
  const view = document.getElementById("view-dashboard");
  if (!view) return;
  view.removeAttribute("data-boot");
  if (view.hasAttribute("data-start") === on) return void (libraryStart && welcome.want(on && !appState.signedIn));
  view.toggleAttribute("data-start", on);
  if (!on) {
    if (libraryStart) welcome.want(false);
    return void libraryStart?.stop();
  }
  if (!libraryStart) {
    view.insertAdjacentHTML("beforeend", html`<div class="study start-stage" data-testid="library-start"><div class="board-area"><div class="board-stack"><div class="chessboard" id="start-board" role="group" aria-label="Chessboard" aria-describedby="board-keys"></div><svg class="annotations" id="start-annotations"></svg></div></div><section class="opening-start"></section></div>`);
    const board = hooks.createBoard({ boardId: "start-board", overlayId: "start-annotations", onMove: (uci) => libraryStart.play(uci) });
    libraryStart = mount(view.querySelector(".opening-start"), {
      ...drawOn(board), actions: startActions, active: () => appState.currentView === "dashboard" && !welcome.covered,
    });
    document.getElementById("start-board").addEventListener("pointerdown", libraryStart.stop);
  }
  welcome.want(!appState.signedIn);
  libraryStart.open();
}

// The Library loads behind whatever page the address names: its opening plays
// while the Library is on screen, and stops when the visitor goes elsewhere.
function followView(name, again = false) {
  if (!document.getElementById("view-dashboard")?.hasAttribute("data-start")) return;
  if (libraryStart) welcome.follow(name, again);
  if (name === "dashboard") libraryStart?.resume();
  else libraryStart?.stop();
}

// Repertoire with nothing open: the same list, drawing on Repertoire's board. A
// visitor who has not signed in gets a game to play instead (repertoire-setup.js).
const buildStarts = {
  list: async (host, board) => (await import("./opening-start.js")).mountOpeningStart(host, {
    ...drawOn(board), actions: startActions,
  }),
  setup: async (host, board) => (await import("./views/shared/repertoire-setup.js")).mountRepertoireSetup(host, { board, actions: startActions }),
};
const builtStarts = {};
let buildStart = null, buildStartShown = "";
export async function showBuildStart(on, board) {
  const kind = on ? (appState.signedIn ? "list" : "setup") : "";
  if (kind === buildStartShown) return;
  buildStartShown = kind;
  buildStart?.stop();
  buildStart = null;
  board.setBranchArrows([]);
  if (!kind) return;
  // Each has a panel of its own, so neither hears the other's buttons.
  const start = builtStarts[kind] ||= { host: document.getElementById("build-empty").cloneNode(false) };
  const view = await (start.view ||= buildStarts[kind](start.host, board).catch((error) => { start.view = null; throw error; }));
  if (buildStartShown !== kind || buildStart) return;
  const panel = document.getElementById("build-empty");
  start.host.hidden = panel.hidden;
  if (panel !== start.host) panel.replaceWith(start.host);
  buildStart = view;
  buildStart.open();
}
// The account's repertoires, or the one being opened, could not be read:
// Repertoire says so and asks again. Without `retry` it is not there to read:
// deleted, or its share was withdrawn.
export function showBuildError(retry, { text = "This repertoire was deleted, or isn't shared with you." } = {}) {
  // In a panel of its own: the opening start keeps the one it draws in.
  const panel = document.getElementById("build-empty"), host = panel.cloneNode(false);
  panel.replaceWith(host);
  if (!retry) {
    host.innerHTML = html`<div class="empty-state" role="alert"><p>${text}</p><button type="button" class="btn">Library</button></div>`;
    return void host.querySelector("button").addEventListener("click", () => switchView("dashboard"));
  }
  host.innerHTML = html`<div class="empty-state" role="alert"><p>Could not load your repertoire.</p><button type="button" class="btn" data-reload>Try again</button></div>`;
  host.querySelector("button").addEventListener("click", () => retry());
}
// A move on Repertoire's board while a start is up belongs to it.
hooks.startMove = (uci) => buildStart?.play(uci);
// And so do the arrow keys and Ctrl/Cmd+Z, on either page that shows one.
hooks.startKey = (view, key) => (view === "build" ? buildStart : libraryStart)?.[key]?.();

export async function loadDashboard() {
  let view;
  try {
    view = await ensureDashboardView();
    if (appState.signedIn) await view.loadDashboard();
    else view.renderSignedOut();
  } catch (error) {
    // An import failure happens before the view can clear the initial spinner.
    if (!view) {
      document.getElementById("view-dashboard").removeAttribute("data-boot");
      const card = document.querySelector("#view-dashboard .lib-list");
      for (const name of ["is-loading", "is-empty", "is-error"]) {
        card?.classList.toggle(name, name !== "is-loading");
      }
      const host = document.getElementById("dashboard-repertoires");
      if (host) {
        host.innerHTML = html`<div class="empty-state" role="alert"><h3>Could not load your library.</h3><p>${plainError(error.message)}</p><button type="button" class="btn" data-library-retry data-reload>Try again</button></div>`;
        host.querySelector("[data-library-retry]")?.addEventListener("click", loadDashboard);
      }
    }
    // The page shows the failure itself; an ended session needs the sign-in dialog.
    if (error.authRequired) setStatusError(error.message);
  }
}

// Refresh the repertoire list only when the dashboard chunk is already loaded —
// never pull the chunk just to update invisible DOM after CRUD elsewhere.
export function refreshDashboardRepertoires() {
  if (!dashboardView) return Promise.resolve();
  return dashboardView.loadDashboardRepertoires();
}

const pgnTag = (pgn, name) => new RegExp(`^\\[${name}\\s+"([^"]+)"`, "im").exec(pgn)?.[1].trim();
// The name a study or this app's own export carries, null for other PGNs.
function titleFromPgn(pgn) {
  const color = exportedSide(pgn);
  // A whole tree names it in the player's tag, a single line in the event.
  const own = color && [pgnTag(pgn, "Event"), pgnTag(pgn, color)].find((tag) => tag && !/^(?:PrepForge )?Repertoire$/.test(tag));
  return (pgnTag(pgn, "StudyName") || own)?.slice(0, 80) || null;
}

export function defaultRepertoireNameFromPgn(pgnText) {
  const pgn = String(pgnText || "");
  const title = titleFromPgn(pgn);
  if (title) return title;
  // A study's chapters each carry "Study: Chapter"; together they are the study.
  const events = [...pgn.matchAll(/^\[Event\s+"([^"]+)"/gim)].map(([, event]) => event.trim());
  const study = events[0]?.split(": ")[0];
  if (events.length > 1 && events.every((event) => event.startsWith(`${study}: `))) return study.slice(0, 80);
  if (events.length) return events[0].slice(0, 80);
  const white = pgn.match(/\[White\s+"([^"]+)"/i);
  const black = pgn.match(/\[Black\s+"([^"]+)"/i);
  if (white && black) return `${white[1].trim()} vs ${black[1].trim()}`.slice(0, 80);
  return "Imported game";
}

export async function importRepertoireFromPgnText(pgnText, { name, color, selectEnd = false, open = false }) {
  if (pgnText.length > MAX_PGN_CHARS) throw new Error(`This PGN is over ${MAX_PGN_CHARS / 1e6} MB. Split it.`);
  if (!(await ensureSession())) throw new Error("Could not save. Try again.");
  const payload = await postJson("/api/repertoires/import-pgn", {
    pgn: pgnText,
    name,
    color,
  });
  const selected = selectEnd ? payload.nodes.find((node) => node.id === payload.selected_node_id) : null;
  let end = selected;
  if (end) {
    const children = new Map(payload.nodes.filter((node) => node.parent_id != null).map((node) => [node.parent_id, node]));
    while (children.has(end.id)) end = children.get(end.id);
  }
  await openCreated(payload, end?.id || payload.selected_node_id, { revealSelection: selectEnd, open });
  return payload;
}

let fileAnswers = null; // what the dialog said already when it gave way to the file picker
export async function promptImportRepertoireFromPgn(pgnText = "", {
  name: written = "", defaultName = "Imported game", defaultColor = "white", fromGame = false,
} = {}) {
  const initialPgn = String(pgnText || "");
  const said = (initialPgn && fileAnswers) || {};
  fileAnswers = null;
  const full = repertoireLimitMessage();
  let { name = written, color: side = null } = said; // both follow the PGN until they are set by hand
  let customName = Boolean(name);
  return showInputModal({
    title: fromGame ? "Create repertoire from game" : "Import PGN",
    okLabel: fromGame ? "Create" : "Import",
    disabled: Boolean(full),
    error: full || "",
    onSubmit: async (values, close) => {
      const rawPgn = (initialPgn || values.pgn || "").trim();
      if (!rawPgn) throw new Error("Paste a PGN or choose a file to import.");
      const name = (values.name || "").trim() || "Imported game";
      const color = normalizeRepertoireColor(values.color);
      const payload = await importRepertoireFromPgnText(rawPgn, { name, color, selectEnd: fromGame, open: true });
      close(payload);
      setStatus(`${fromGame ? "Created" : "Imported"} “${payload.name}”${leftOutNote(payload.left_out)}`);
    },
    fields: [
      ...(initialPgn ? [] : [{ name: "pgn", label: "PGN", type: "textarea", default: "" }]),
      { name: "name", label: "Name", default: name || titleFromPgn(initialPgn) || defaultName },
      repertoireColorField(side || (!fromGame && pgnSide(initialPgn)) || defaultColor),
      ...(fromGame ? [{ type: "note", name: "position", label: initialPgn.slice(0, -1).trim() || "Starting position" }] : []),
    ],
    onInput: initialPgn ? null : (values, overlay) => {
      const nameInput = overlay.querySelector('[name="name"]'), colorInput = overlay.querySelector('[name="color"]');
      if (nameInput && !nameInput.dataset.bound) {
        nameInput.dataset.bound = "1";
        nameInput.addEventListener("input", () => { customName = true; });
        colorInput?.addEventListener("change", () => { side = colorInput.value; });
      }
      if (!customName && nameInput && values.pgn?.trim()) {
        const guessed = defaultRepertoireNameFromPgn(values.pgn);
        if (guessed !== "Imported game") nameInput.value = guessed;
      }
      if (colorInput && !side && values.pgn?.trim()) colorInput.value = pgnSide(values.pgn) || normalizeRepertoireColor(defaultColor);
      const input = typeof document !== "undefined" ? document.getElementById("dashboard-import-input") : null;
      const footer = overlay.querySelector(".modal-footer");
      if (input && footer && !footer.querySelector('[data-action="choose-file"]')) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn";
        btn.dataset.action = "choose-file";
        btn.textContent = "Choose file…";
        btn.addEventListener("click", () => {
          fileAnswers = { ...(customName && { name: nameInput.value.trim() }), ...(side && { color: side }) };
          input.addEventListener("cancel", () => { fileAnswers = null; }, { once: true });
          overlay.querySelector('[data-action="cancel"]')?.click();
          input.value = "";
          input.click();
        });
        footer.prepend(btn);
      }
    },
  });
}
