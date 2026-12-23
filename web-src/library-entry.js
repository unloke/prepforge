import { html } from "./html.js";
import { appState, buildState, teamsState, trainState } from "./core/state.js";
import { api, postJson, setStatus, setStatusError } from "./core/api.js";
import { normalizeRepertoireColor, repertoireColorField } from "./repertoire-color.js";
import { repertoireLimitMessage } from "./repertoire-limit.js";
import { showInputModal } from "./core/modals.js";
import { localDateString } from "./core/api.js";
import { leftOutNote } from "./plural.js";

// The Library (dashboard) page: its lazy chunk, the listing load, and importing
// a PGN as a repertoire. The view itself is views/dashboard.js.

let switchView, hydrateBuild, syncViewHeads, openTrain,
  editRepertoire, openRepertoireContextMenu, createRepertoirePrompt, requireSignIn,
  openAuthModal, openSettingsSection, parseFenBoard, pieceSvg;

export let dashboardView = null;

export function createLibrary(deps) {
  ({ switchView, hydrateBuild, syncViewHeads, openTrain,
    editRepertoire, openRepertoireContextMenu, createRepertoirePrompt, requireSignIn,
    openAuthModal, openSettingsSection, parseFenBoard, pieceSvg } = deps);
  return { preloadDashboardView, ensureDashboardView, loadDashboard, refreshDashboardRepertoires,
    defaultRepertoireNameFromPgn, importRepertoireFromPgnText, promptImportRepertoireFromPgn,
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
      localDateString,
      openTrain,
      editRepertoire,
      openRepertoireContextMenu,
      createRepertoirePrompt,
      hydrateBuild,
      showInputModal,
      promptImportRepertoireFromPgn,
      requireSignIn,
      openSignIn: () => openAuthModal("login"),
      onLibraryStateChange: syncViewHeads,
      goToView: switchView,
      openSettingsSection,
      // Library preview mini-board: FEN decode + the product's piece SVGs over
      // the real listing root_fen. Pure DOM helpers — no engine, no board.
      previewRenderers: { parseFenBoard, pieceSvg },
    });
    dashboardView.bind();
  }
  return dashboardView;
}

export async function loadDashboard() {
  let view;
  try {
    view = await ensureDashboardView();
    if (appState.signedIn) await view.loadDashboard();
    else view.renderSignedOut();
  } catch (error) {
    // An import failure happens before the view can clear the initial spinner.
    if (!view) {
      const card = document.querySelector("#view-dashboard .lib-list");
      for (const name of ["is-loading", "is-empty", "is-error"]) {
        card?.classList.toggle(name, name !== "is-loading");
      }
      const host = document.getElementById("dashboard-repertoires");
      if (host) {
        host.innerHTML = html`<div class="empty-state" role="alert"><h3>Could not load your library.</h3><p>${error.message}</p><button type="button" class="btn" data-library-retry>Try again</button></div>`;
        host.querySelector("[data-library-retry]")?.addEventListener("click", loadDashboard);
      }
    }
    setStatusError(error.message);
  }
}

// Refresh the repertoire list only when the dashboard chunk is already loaded —
// never pull the chunk just to update invisible DOM after CRUD elsewhere.
export function refreshDashboardRepertoires() {
  if (!dashboardView) return Promise.resolve();
  return dashboardView.loadDashboardRepertoires();
}

export function defaultRepertoireNameFromPgn(pgnText) {
  const pgn = String(pgnText || "");
  const study = pgn.match(/\[StudyName\s+"([^"]+)"/i);
  if (study) return study[1].trim().slice(0, 80);
  const event = pgn.match(/\[Event\s+"([^"]+)"/i);
  if (event) return event[1].trim().slice(0, 80);
  const white = pgn.match(/\[White\s+"([^"]+)"/i);
  const black = pgn.match(/\[Black\s+"([^"]+)"/i);
  if (white && black) return `${white[1].trim()} vs ${black[1].trim()}`.slice(0, 80);
  return "Imported game";
}

export async function importRepertoireFromPgnText(pgnText, { name, color, selectEnd = false }) {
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
  await hydrateBuild(payload, end?.id || payload.selected_node_id, { revealSelection: selectEnd });
  trainState.trainingRepertoireId = payload.repertoire_id;
  await refreshDashboardRepertoires();
  return payload;
}

export async function promptImportRepertoireFromPgn(pgnText = "", {
  defaultName = "Imported game", defaultColor = "white", switchToBuild = false, fromGame = false,
} = {}) {
  const initialPgn = String(pgnText || "");
  const full = repertoireLimitMessage();
  let customName = false;
  return showInputModal({
    title: fromGame ? "Create repertoire from game" : "Import PGN as repertoire",
    okLabel: fromGame ? "Create" : "Import",
    disabled: Boolean(full),
    error: full || "",
    onSubmit: async (values, close) => {
      const rawPgn = (initialPgn || values.pgn || "").trim();
      if (!rawPgn) throw new Error("Paste a PGN or choose a file to import.");
      const name = (values.name || "").trim() || "Imported game";
      const color = normalizeRepertoireColor(values.color);
      const payload = await importRepertoireFromPgnText(rawPgn, { name, color, selectEnd: fromGame });
      close(payload);
      if (switchToBuild) switchView("build");
      setStatus(
        switchToBuild
          ? `Repertoire “${payload.name}” created — edit it in Repertoire`
          : `Imported “${payload.name}”${leftOutNote(payload.left_out)}`,
      );
    },
    fields: [
      { name: "name", label: "Name", default: defaultName },
      repertoireColorField(defaultColor),
      ...(fromGame ? [{ type: "note", name: "position", label: initialPgn.slice(0, -1).trim() || "Starting position" }] : []),
      ...(initialPgn ? [] : [{ name: "pgn", label: "PGN", type: "textarea", default: "" }]),
    ],
    onInput: initialPgn ? null : (values, overlay) => {
      const nameInput = overlay.querySelector('[name="name"]');
      if (nameInput && !nameInput.dataset.boundName) {
        nameInput.dataset.boundName = "1";
        nameInput.addEventListener("input", () => { customName = true; });
      }
      if (!customName && nameInput && values.pgn?.trim()) {
        const guessed = defaultRepertoireNameFromPgn(values.pgn);
        if (guessed !== "Imported game") nameInput.value = guessed;
      }
      const input = typeof document !== "undefined" ? document.getElementById("dashboard-import-input") : null;
      const footer = overlay.querySelector(".modal-footer");
      if (input && footer && !footer.querySelector('[data-action="choose-file"]')) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn ghost";
        btn.dataset.action = "choose-file";
        btn.textContent = "Choose file…";
        btn.addEventListener("click", () => {
          overlay.querySelector('[data-action="cancel"]')?.click();
          input.value = "";
          input.click();
        });
        footer.prepend(btn);
      }
    },
  });
}
