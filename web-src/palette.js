import { appState, buildState } from "./core/state.js";
import { activeViewName, api, currentOwnerId } from "./core/api.js";
import { acceptRepertoireListing, fetchRepertoireListing } from "./repertoire-listing.js";
import { isBuildReadOnly } from "./build-entry.js";
import { openModal } from "./core/dialog.js";
import { isSubmitEnter } from "./enter-key.js";
import { buildPaletteItems, filterPaletteItems, paletteScrollTop, renderPaletteItems } from "./command-palette.js";

// The command palette (Ctrl/Cmd-K): the item list, its highlight and scrolling,
// and the actions an item runs. The shell opens it from the keyboard and from
// the phone sheet, so every entry point is exported.

let paletteItems = [];
let paletteActive = 0;
let closePaletteDialog = null;

// What an item runs: navigation, a repertoire, a training start, the theme.
// These are the shell's (and its views'), so they arrive once at bind time.
let switchView, setReplaySection, loadSettings, editRepertoire, createRepertoirePrompt,
  openTrain, onFeelingLucky, toggleTheme, editBuildNote;

export function createPalette(deps) {
  ({ switchView, setReplaySection, loadSettings, editRepertoire, createRepertoirePrompt,
    openTrain, onFeelingLucky, toggleTheme, editBuildNote } = deps);
  return { paletteIsOpen, closePalette, openPalette, bindCommandPalette };
}
// "Add note" acts on the shown move of a repertoire open for editing in Repertoire.
function noteTarget() {
  if (activeViewName() !== "build" || isBuildReadOnly()) return null;
  const node = buildState.buildNodeById.get(buildState.buildCurrentNodeId);
  return node?.parent_id ? node : null;
}

function paletteItemsNow() {
  return buildPaletteItems({
    repertoires: [...(appState.repertoireList || []), ...(appState.sharedRepertoireList || [])], noteMove: noteTarget(),
  });
}

export function paletteIsOpen() {
  return !!document.getElementById("command-palette")?.open;
}

export function closePalette() {
  document.getElementById("palette-input")?.setAttribute("aria-expanded", "false");
  const close = closePaletteDialog;
  closePaletteDialog = null;
  close?.();
}

function syncPaletteSelection(box) {
  const items = box.querySelectorAll("[role='option']");
  let active = null;
  items.forEach((el, i) => {
    const isSel = i === paletteActive;
    el.setAttribute("aria-selected", String(isSel));
    el.classList.toggle("is-active", isSel);
    if (isSel) active = el;
  });
  const input = document.getElementById("palette-input");
  if (input) {
    if (active) input.setAttribute("aria-activedescendant", active.id);
    else input.removeAttribute("aria-activedescendant");
  }
  // Arrow keys move the highlight; the list must follow it.
  if (active) {
    const boxRect = box.getBoundingClientRect();
    const itemRect = active.getBoundingClientRect();
    box.scrollTop = paletteScrollTop({
      boxTop: boxRect.top,
      boxHeight: boxRect.height,
      itemTop: itemRect.top,
      itemHeight: itemRect.height,
      scrollTop: box.scrollTop,
    });
  }
}

function paintPalette({ selectionOnly = false } = {}) {
  const box = document.getElementById("palette-results");
  if (!box) return;
  if (selectionOnly && box.querySelector("[role='option']")) {
    syncPaletteSelection(box);
    return;
  }
  box.innerHTML = renderPaletteItems(paletteItems, paletteActive);
  syncPaletteSelection(box);
}

export function openPalette() {
  const el = document.getElementById("command-palette");
  if (!el || el.open) return;
  // Open from what is already here: the keypress must not wait on a network
  // round trip. Repertoires arrive (or stay missing) behind it.
  paletteItems = filterPaletteItems(paletteItemsNow(), "");
  paletteActive = 0;
  const input = document.getElementById("palette-input");
  if (input) {
    input.value = "";
    input.setAttribute("aria-expanded", "true");
  }
  closePaletteDialog = openModal(el, { initialFocus: input, keep: true, onDismiss: closePalette });
  paintPalette();
  void refreshPaletteRepertoires();
}

// The palette opens with whatever the library cache holds. A signed-in user's
// list is refreshed in the background once; a slower response only means the
// repertoire rows appear a beat later, never that Ctrl+K waited for them.
async function refreshPaletteRepertoires() {
  if (!appState.signedIn) return;
  try {
    const listing = fetchRepertoireListing(api, currentOwnerId(), appState.ownerGeneration || 0);
    const payload = await listing;
    if (!payload || !acceptRepertoireListing(listing, currentOwnerId(), appState.ownerGeneration || 0)) return;
    appState.repertoireList = payload.repertoires || [];
    appState.sharedRepertoireList = payload.shared || [];
    appState.repertoireListGeneration = appState.ownerGeneration || 0;
    if (!paletteIsOpen()) return;
    // What was typed and chosen while the fetch was in flight must survive it.
    const input = document.getElementById("palette-input");
    const query = input?.value || "";
    const chosen = paletteItems[paletteActive]?.id;
    paletteItems = filterPaletteItems(paletteItemsNow(), query);
    paletteActive = Math.max(0, paletteItems.findIndex((item) => item.id === chosen));
    paintPalette();
  } catch (_) {
    /* keep the last cached list */
  }
}

export function dismissTransientOverlays() {
  // Tab/command-palette navigation always wins over transient overlays: the
  // overlay click / Escape paths share this teardown so no orphaned keydown
  // listener survives a navigation-driven dismissal.
  const overlay = document.querySelector("dialog.auth-modal");
  if (overlay) {
    if (typeof overlay._closeAuthModal === "function") overlay._closeAuthModal();
    else overlay.remove();
  }
  if (paletteIsOpen()) closePalette();
}

// The page that opened takes the focus the palette gave back to nothing.
function focusWorkspace() {
  if (document.activeElement === document.body) document.getElementById("workspace-main")?.focus({ preventScroll: true });
}

async function runPaletteItem(item) {
  closePalette();
  if (!item) return;
  if (item.kind === "view") {
    dismissTransientOverlays();
    switchView(item.view);
    if (item.section) setReplaySection(item.section);
    if (item.view === "settings") loadSettings();
    focusWorkspace();
    return;
  }
  if (item.kind === "repertoire" && item.repertoireId) {
    editRepertoire(item.repertoireId);
    focusWorkspace();
    return;
  }
  if (item.action === "add-note") {
    // The palette's "Add note": the move menu's note dialog, for the shown move.
    const node = noteTarget();
    if (node) await editBuildNote(node.id);
    return;
  }
  if (item.action === "new-repertoire") {
    createRepertoirePrompt();
    return;
  }
  // Library owns the import: its button opens the file picker.
  if (item.action === "import-pgn") {
    document.getElementById("dashboard-import-pgn")?.click();
    return;
  }
  // The same three starts as Train Home's rows; openTrain asks before
  // abandoning a live game.
  if (item.action === "start-training") {
    await openTrain({ mode: "smart" });
    return;
  }
  if (item.action === "play-human") {
    await openTrain({ mode: "play" });
    return;
  }
  if (item.action === "feeling-lucky") {
    dismissTransientOverlays();
    if (await openTrain({ mode: "play", autostart: false })) onFeelingLucky();
    return;
  }
  if (item.action === "analyze") {
    switchView("analyze");
    focusWorkspace();
    return;
  }
  if (item.action === "toggle-theme") toggleTheme();
}

export function bindCommandPalette() {
  const input = document.getElementById("palette-input");
  const results = document.getElementById("palette-results");
  const opener = document.getElementById("open-palette");
  if (opener) opener.addEventListener("click", () => openPalette());
  if (input) {
    input.addEventListener("input", () => {
      paletteItems = filterPaletteItems(
        paletteItemsNow(),
        input.value,
      );
      paletteActive = 0;
      paintPalette();
    });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return; // the arrows and Enter pick characters
      if (event.key === "ArrowDown") {
        event.preventDefault();
        paletteActive = Math.min(paletteItems.length - 1, paletteActive + 1);
        paintPalette({ selectionOnly: true });
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        paletteActive = Math.max(0, paletteActive - 1);
        paintPalette({ selectionOnly: true });
      } else if (isSubmitEnter(event)) {
        event.preventDefault();
        // The item may open a dialog with its own document keydown handler
        // (sign-in submits on Enter); this keystroke must not reach it.
        event.stopPropagation();
        runPaletteItem(paletteItems[paletteActive]);
      }
    });
  }
  if (results) {
    results.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-index]");
      if (!btn) return;
      runPaletteItem(paletteItems[Number(btn.dataset.index)]);
    });
  }
}

