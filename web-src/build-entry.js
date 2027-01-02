import { readLayoutPref, writeLayoutPref } from "./build-layout-prefs.js";
import { html } from "./html.js";
import { appState, buildState, boards } from "./core/state.js";
import { OUTBOX_TAB_ID, activeViewName, api, currentOwnerId, setStatus, setStatusError } from "./core/api.js";
import { effectiveStockfishDepth } from "./core/prefs.js";
import { createEngineProvider } from "./engine/stockfish-provider.js";
import { stockfishBudget } from "./engine/compute-budget.js";
import { EXPLORER_EVAL_MAX_LINES, engineWantedIn, engineWidget } from "./core/engine.js";
import { hooks } from "./core/hooks.js";
import { renderSyncChip } from "./sync-chip.js";
import { UNDO_TOAST_MS, showUndoToast } from "./undo.js";
import { buildOpMatchesRepertoire, cancelBuildDelete, queueBuildOp, releaseBuildDelete, resolveBuildId } from "./build-ops.js";
import { postBuildWrite } from "./build-write.js";
import { createBuildLive } from "./build-live.js";
import { enterOnce } from "./list-enter.js";

// The sync controller and the Build session are created by the shell after this
// module binds; both arrive through hooks.build. selectBuildNode and
// scheduleBuildFlush are the shell's lazy wrappers, so they come as getters too.

// Repertoire: the opening Explorer panel and its row-eval worker, the inspector
// (Explorer / Coverage), the move tree and the local-first Build queue (temp
// ids, provisional nodes, undo-parked deletes). The editor itself is
// controllers/build-session.js; this module is what the shell, the sync
// controller and the views share, and it is loaded at boot because saving an
// edit runs before any view chunk.
// ----- Opening explorer (Build sidebar) ---------------------------------------
// Real-game stats for the current Build position, fetched straight from Lichess's
// public CORS-open explorer — the PrepForge server never proxies a byte. The
// module is dynamically imported on first open so its code stays out of the boot
// bundle; the client inside it handles caching, request dedup, and 429 cooldown
// (see explorer.js). Here we only debounce navigation and skip work while closed.

// The board's caption is the position: "12... Bb7", or nothing while none is open.
export function showBuildNodeLabel(node) {
  const label = !node ? "" : node.depth === 0 ? "Start"
    : `${node.move_number}${node.move_side === "black" ? "..." : "."} ${node.san}`;
  for (const id of ["build-board-label", "build-head-ply"]) document.getElementById(id).textContent = label;
}

// The Build view, created by the shell on the first visit (app.js ensureBuildView).
export let buildView = null;
export function setBuildView(view) { buildView = view; }

export function isBuildReadOnly() {
  return !!(
    appState.sharedToken || (buildState.build && buildState.build.writable === false)
  );
}

// The repertoire save chip (sync-chip.js draws it).
export function setBuildSync(state) {
  buildState.buildSyncState = state;
  renderBuildSync();
}

export function renderBuildSync() {
  // Two hosts, one state: the board bar's chip on desktop, and the same chip in
  // the inspector tools row on phones, where the board bar sits at the screen's
  // bottom out of reach of an edit made above. Only one is ever visible.
  let shown = false;
  for (const id of ["build-sync", "build-sync-head"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    // Nothing to show without an editable repertoire (read-only shared view =
    // no local edits ever happen).
    if (!buildState.build || isBuildReadOnly()) {
      el.hidden = true;
      continue;
    }
    renderSyncChip(el, buildState.buildSyncState);
    shown = true;
  }
  return shown;
}

// The inspector's tab and database are a per-browser habit: the next visit opens
// where the user left them, like the dock's height and fold.
const EXPLORER_DB_KEY = "pf.explorer.db";
const BUILD_DOCK_TAB_KEY = "pf.buildDock.tab";
export let explorerDb = readLayoutPref(EXPLORER_DB_KEY) === "lichess" ? "lichess" : "masters";

export function explorerDrawerOpen() {
  const panel = document.getElementById("explorer-drawer");
  return !!(panel && !panel.hidden && !buildDockFolded() && activeViewName() === "build");
}

export const BUILD_DOCK_TABS = ["explorer", "coverage"];
export let buildDockTab = "explorer";
export const storedBuildDockTab = () => {
  const saved = readLayoutPref(BUILD_DOCK_TAB_KEY);
  return BUILD_DOCK_TABS.includes(saved) ? saved : null;
};

export function setExplorerDb(next) {
  explorerDb = next === "lichess" ? "lichess" : "masters";
  writeLayoutPref(EXPLORER_DB_KEY, explorerDb);
}

export function buildDockFolded() {
  const dock = document.getElementById("build-inspector");
  return !!(dock && dock.classList.contains("is-folded"));
}

// ---- Explorer row evals ------------------------------------------------------
// A second Stockfish worker, separate from the live engine lines: it searches the
// same position at the same depth, restricted (UCI `searchmoves`) to exactly the
// Explorer's candidate moves with one PV per candidate. The main widget keeps its
// own line count, so its best line reaches full depth as fast as a single-PV
// search; the row evals cost one extra worker, only while Build's Explorer is
// showing with the engine on. A device that runs one engine (a phone) has no
// second worker to give: this one would hold the only engine and the lines would
// never start. Its Explorer has no Eval column; the lines above it are the evals.
const oneEngine = () => stockfishBudget.snapshot().limit < 2;

class ExplorerEvalEngine {
  constructor() {
    this.engine = null;
    this.engineDepth = null;
    this.key = null; // fen + candidate moves of the running search
    this.snapshot = null;
    this.cache = new Map(); // bounded LRU of completed Explorer eval snapshots
  }

  wanted() {
    return (
      !oneEngine() &&
      activeViewName() === "build" &&
      engineWantedIn("build") &&
      buildDockTab === "explorer" &&
      explorerDrawerOpen()
    );
  }

  // Candidate moves on screen for the current node, most-played first.
  _candidates() {
    const rows = document.getElementById("explorer-rows");
    const node = buildState.buildNodeById.get(buildState.buildCurrentNodeId);
    const fen = (node && node.fen) || null;
    if (!rows || !fen || !sameFenPosition(rows.dataset.fen, fen)) return null;
    const moves = [];
    rows.querySelectorAll(".explorer-row").forEach((row) => {
      const uci = normalizeUci(row.dataset.uci);
      if (uci && !moves.includes(uci)) moves.push(uci);
    });
    return moves.length ? { fen, moves: moves.slice(0, EXPLORER_EVAL_MAX_LINES) } : null;
  }

  _ensureEngine() {
    const depth = effectiveStockfishDepth();
    if (this.engine && this.engineDepth === depth) return;
    this.stop();
    this.engine = createEngineProvider({ maxDepth: depth, maxMultipv: EXPLORER_EVAL_MAX_LINES, priority: "interactive" });
    this.engineDepth = depth;
  }

  // Start, retarget or stop the search to match what the Explorer shows now.
  async sync() {
    if (!this.wanted()) {
      this.stop();
      this.repaint();
      return;
    }
    const want = this._candidates();
    if (!want) {
      // No rows belong to a live position (mid-fetch, empty, or failed). The search
      // on the old position must actually STOP, not just be forgotten — otherwise it
      // burns a core at full depth on an off-screen position with nothing left to
      // read it. Park it (worker stays warm; `_ensureEngine` rebuilds if it is gone).
      this.key = null;
      this.snapshot = null;
      this._stopFollowing();
      if (this.engine) {
        try {
          this.engine.stopSearch();
        } catch {
          /* best-effort */
        }
      }
      this.repaint();
      return;
    }
    this._ensureEngine();
    const key = `${want.fen}|${want.moves.join(",")}|${this.engineDepth}`;
    if (key === this.key) return;
    this.key = key;
    this._stopFollowing();
    if (this.cache.has(key)) {
      const hit = this.cache.get(key);
      this.cache.delete(key); this.cache.set(key, hit);
      this.snapshot = hit;
      if (this.engine) { try { this.engine.stopSearch(); } catch { /* best-effort */ } }
      return void this.repaint();
    }
    this.snapshot = null;
    this.repaint();
    const engine = this.engine;
    try {
      const snapshot = await engine.update({
        fen: want.fen,
        multipv: want.moves.length,
        searchmoves: want.moves,
      });
      if (engine !== this.engine || key !== this.key) return;
      this._accept(snapshot);
      if (snapshot.running !== false) this._follow();
    } catch (error) {
      if (engine !== this.engine || key !== this.key) return;
      this.snapshot = { error: error.message };
      this.repaint();
    }
  }

  _accept(snapshot) {
    this.snapshot = snapshot;
    this.repaint();
    if (snapshot?.running !== false) return;
    const ready = !snapshot.error && snapshot.pvs?.length && (!this.engineDepth || (snapshot.current_depth ?? 0) >= this.engineDepth || snapshot.pvs.every((pv) => pv.mate_in != null));
    if (this.key && ready) {
      this.cache.delete(this.key); this.cache.set(this.key, snapshot);
      if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
    }
    this._stopFollowing();
  }

  // The provider reports every parsed depth and its bestmove: paint on that,
  // not on a timer that lags the search and keeps reading after it ends.
  _follow() {
    const engine = this.engine;
    const key = this.key;
    engine.watch?.(() => {
      if (engine !== this.engine || key !== this.key) return;
      this._accept(engine.snapshot());
    });
  }

  _stopFollowing() {
    this.engine?.watch?.(null);
  }

  stop() {
    this._stopFollowing();
    this.key = null;
    this.snapshot = null;
    if (this.engine) {
      const engine = this.engine;
      this.engine = null;
      this.engineDepth = null;
      Promise.resolve()
        .then(() => engine.close())
        .catch(() => {});
    }
  }

  // The Eval column stands only while an engine fills it.
  repaint() {
    document.getElementById("explorer-rows")?.classList.toggle("has-eval", engineWantedIn("build") && !oneEngine());
    // The Explorer rows exist only once the Build editor has loaded.
    if (hooks.build?.session) hooks.build.paintExplorerEvals(this.snapshot, engineWidget.isOpen() ? engineWidget.lastSnapshot : null);
  }
}
export const explorerEvalEngine = new ExplorerEvalEngine();

// Explorer reports castling king-to-rook (e1h1); Stockfish king-two-squares.
const CASTLE_UCI = { e1h1: "e1g1", e1a1: "e1c1", e8h8: "e8g8", e8a8: "e8c8" };
export function normalizeUci(uci) {
  const key = String(uci || "").toLowerCase();
  return CASTLE_UCI[key] || key;
}

export function sameFenPosition(a, b) {
  if (!a || !b) return false;
  return a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");
}

export function setBuildInspector(tool, { remember = true } = {}) {
  const tab = BUILD_DOCK_TABS.includes(tool) ? tool : buildDockTab;
  const changed = tab !== buildDockTab;
  const panels = {
    explorer: document.getElementById("explorer-drawer"),
    coverage: document.getElementById("coverage-drawer"),
  };
  const buttons = {
    explorer: document.getElementById("build-tool-explorer"),
    coverage: document.getElementById("build-tool-coverage"),
  };
  buildDockTab = tab;
  if (changed && remember) writeLayoutPref(BUILD_DOCK_TAB_KEY, tab);
  BUILD_DOCK_TABS.forEach((name) => {
    const on = name === tab;
    if (panels[name]) panels[name].hidden = !on;
    const button = buttons[name];
    if (!button) return;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-selected", String(on));
    button.tabIndex = on ? 0 : -1;
  });
  if (changed && globalThis.matchMedia?.("(min-width: 761px)").matches) enterOnce(panels[tab]);
  const dbs = document.getElementById("inspector-dbs");
  if (dbs) dbs.hidden = tab !== "explorer";
  for (const id of ["coverage-scope", "coverage-depth"]) {
    const el = document.getElementById(id);
    if (el) el.hidden = tab !== "coverage";
  }
  hooks.build?.paintInspectorScope();
  if (tab === "explorer") {
    hooks.build?.coverageView?.stopAutomatic();
    hooks.build?.refreshExplorerPanel();
  }
  if (tab === "coverage") void hooks.build?.ensureCoverageView().then((view) => { view.sync(); view.paint(); if (changed && remember) view.scanIfWarm(); }).catch((error) => setStatusError(error.message));
  void explorerEvalEngine.sync();
}

export function renderBuilderTreeEmptyState() {
  const container = document.getElementById("builder-tree");
  const branchBar = document.getElementById("build-branchbar");
  if (!container) return;
  container.innerHTML =
    html`<div class="tree-empty">No repertoire open</div>`;
  if (branchBar) branchBar.hidden = true;
  if (boards.build) boards.build.setBranchArrows([]);
  hooks.build?.syncViewHeads();
}

export function renderBuilderTree(options) {
  hooks.build?.coverageView?.sync();
  if (!buildState.build) {
    renderBuilderTreeEmptyState();
    return;
  }
  if (hooks.build?.view) return hooks.build.view.renderBuilderTree(options);
  void hooks.build?.ensureBuildView().then((view) => view.renderBuilderTree(options)).catch(() => {});
}

// ===== Local-first Build sync ================================================
// Local-first Build sync, Phase 1. A played move mutates the local tree
// immediately and is queued; a debounced batch flush reconciles with the server,
// which owns id assignment + flag recomputation. The client never waits on the
// network to render a move (降延遲) and writes are batched (降消耗).

// R-04: the temp id is the outbox's operation identity — mergeById dedupes adds
// and tombstones settle by it. A bare per-tab counter would restart at 1 in
// EVERY tab, so two tabs of the same account mint the same "tmp-1" for different
// moves; the merge would then treat the second tab's new move as the first
// tab's already-settled op and drop it from the durable queue (silent data
// loss on close). The tab id keeps ids unique per tab while still matching the
// server's 'tmp-' prefix rule.
export function mintBuildTmpId() {
  return `tmp-${OUTBOX_TAB_ID}-${++buildState.buildTmpCounter}`;
}

// True when the parent already has at least one enabled child — used to decide a
// provisional move's display-only `is_mainline` (first move wins). The server
// recomputes the authoritative value on reconcile.
export function someEnabledChildOf(parentId) {
  if (!buildState.build) return false;
  return buildState.build.nodes.some((n) => n.parent_id === parentId && n.is_enabled);
}

// Show a provisional move and queue its add under its own temporary id.
export function queueBuildAdd(node) {
  return queueBuildOp({ id: node.id, do: "add", parent: node.parent_id, uci: node.uci, shown: node });
}

// Re-read the open repertoire's tree from the server. This is the one hydrateBuild
// entry point that is not a user navigation (a finished Train session changed
// spaced-repetition state, so the Repertoire head's "to train" count is stale).
//
// hydrateBuild takes the /api/build/load PAYLOAD and assigns it to appState.build.
// Handing it a repertoire id put a string in appState.build, and the next paint of
// the header read build.nodes.filter — "Cannot read properties of undefined".
//
// The round-trip is a window in which the world can move: another repertoire can be
// opened, the account can change, or a queued edit can be acknowledged (which
// re-hydrates the tree and advances its revision). Adopting the older payload then
// would paint a tree the user already left and drop the edit that just landed, so
// any of those changes abandons the read. A failed read leaves the current tree
// alone: a stale count beats a half-loaded builder.
export async function reloadOpenBuildTree() {
  const build = buildState.build;
  const repertoireId = build && build.repertoire_id;
  if (!repertoireId || !appState.signedIn || !hooks.build?.session) return false;
  const revision = build.revision;
  const owner = currentOwnerId();
  const generation = appState.ownerGeneration;
  try {
    const payload = await api(`/api/build/load?repertoire_id=${encodeURIComponent(repertoireId)}`);
    const unchanged =
      appState.signedIn &&
      owner === currentOwnerId() &&
      generation === appState.ownerGeneration &&
      // Same tree object AND same revision: a confirmed edit both replaces the
      // object and moves the revision, and the payload predates either.
      buildState.build === build &&
      build.revision === revision &&
      build.repertoire_id === repertoireId;
    if (!unchanged) return false;
    const selection = buildState.buildCurrentNodeId;
    await hooks.build.session.hydrateBuild(payload, selection);
    return true;
  } catch {
    return false;
  }
}

// The open repertoire follows edits made on other devices and tabs.
export function startBuildLive({ onGone }) {
  createBuildLive({
    api, appState, onGone, buildState, reload: reloadOpenBuildTree, activeView: activeViewName, notify: setStatus, tabId: OUTBOX_TAB_ID,
    hydrate: (payload, selection) => hooks.build.session.hydrateBuild(payload, selection),
  }).start();
}

// Build a provisional Build node matching the serializer shape (workspace_view.py
// opening_item_to_json) so it renders and is selectable exactly like a real one.
// Flags here are display-only; the server overwrites them on reconcile.
export function buildProvisionalNode(parent, uci, after) {
  const parts = String(parent.fen || "").split(" ");
  const moveSide = parts[1] === "b" ? "black" : "white";
  const moveNumber = Number(parts[5]) || parent.move_number || 1;
  const repColor = buildState.build && buildState.build.color === "black" ? "black" : "white";
  return {
    id: mintBuildTmpId(),
    parent_id: parent.id,
    depth: (parent.depth || 0) + 1,
    san: after.move.san,
    uci,
    fen: after.board.fen,
    fen_before: parent.fen,
    fen_after: after.board.fen,
    move_number: moveNumber,
    ply: (parent.ply || 0) + 1,
    move_side: moveSide,
    side_to_move: after.move.side_to_move,
    source: "manual",
    is_mainline: !someEnabledChildOf(parent.id),
    is_prepared: moveSide === repColor,
    is_enabled: true,
    maia_probability: null,
    engine_evaluation: null,
    tags: [],
    comment: "",
    arrows: [],
    circles: [],
  };
}

// ``also``: the other moves one action added, taken back with the first.
export function pushBuildEdit(edit) {
  buildState.buildEdits.push(edit);
  if (buildState.buildEdits.length > 100) buildState.buildEdits.shift();
}

// An edit the player made here: shown, saved with the next flush, and first in line
// for Ctrl/Cmd+Z. ``inverse`` are the edits that take it back; an add and a delete
// need none.
export function editBuild(fields, inverse = []) {
  const op = fields.do === "add" ? queueBuildAdd(fields.shown) : queueBuildOp(fields);
  pushBuildEdit({ op, inverse });
  setBuildSync("dirty");
  hooks.build.scheduleBuildFlush();
  return op;
}

// ``was`` is the text the player started from.
export function noteBuildNode(node, text, was) {
  // No database keeps a NUL or half of a surrogate pair, and one refuses the save.
  const value = text.replaceAll("\0", "").replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");
  if (value === was) return;
  editBuild({ do: "note", node: node.id, value, was }, [{ do: "note", node: node.id, value: was, was: value }]);
}

export function drawOnBuildNode(node, arrows, circles) {
  editBuild({ do: "draw", node: node.id, arrows, circles },
    [{ do: "draw", node: node.id, arrows: node.arrows || [], circles: node.circles || [] }]);
}

export function enableBuildNode(node, on) {
  const undo = [];
  if (!on) undo.push({ do: "enable", node: node.id, on: true });
  else for (let n = node; n; n = buildState.buildNodeById.get(n.parent_id)) {
    if (n.is_enabled === false) undo.push({ do: "enable", node: n.id, on: false });
  }
  editBuild({ do: "enable", node: node.id, on }, undo);
}

export function makeBuildMainline(node) {
  const before = buildState.build.nodes.find((n) => n.parent_id === node.parent_id && n.is_mainline);
  editBuild({ do: "mainline", node: node.id }, before ? [{ do: "mainline", node: before.id }] : []);
}

// Ctrl/Cmd+Z in Repertoire: take back the last change made here to the open
// repertoire, whatever it was. Changes that are gone are skipped; another tree's wait
// for it.
export async function undoBuildEdit() {
  if (!buildState.build || isBuildReadOnly()) return;
  const edits = buildState.buildEdits;
  for (let at = edits.length - 1; at >= 0; at -= 1) {
    if (!buildOpMatchesRepertoire(edits[at].op, buildState.build.repertoire_id)) continue;
    const [{ op, inverse, also = [] }] = edits.splice(at, 1);
    if (op.do === "generate") return revertBuildEdit(op.repertoire_id, op.revision);
    if (op.do === "delete") {
      if (await undoBuildDelete(op)) return;
      continue;
    }
    if (op.do === "add") {
      const added = [op.id, ...also].map(resolveBuildId).filter((id) => buildState.buildNodeById.has(id));
      if (added.length) return deleteBuildNodeLocal(added, { isUndo: true });
      continue;
    }
    const node = buildState.buildNodeById.get(resolveBuildId(op.node));
    if (!node) continue;
    if (!inverse.length) continue;
    for (const fields of inverse) queueBuildOp(fields);
    setBuildSync("dirty");
    hooks.build.scheduleBuildFlush();
    renderBuilderTree();
    await hooks.build.selectBuildNode(node.id);
    return;
  }
  setStatus("Nothing to undo");
}

// While the Undo card shows, Ctrl+Z is that button. A delete waiting for a connection
// is simply not sent; a saved one is restored by the server, as Activity does it.
async function undoBuildDelete(op) {
  if (op.held) {
    document.querySelector("#build-undo [data-inline-undo]")?.click();
    return true;
  }
  await buildState.buildFlushing?.catch(() => {});
  if (cancelBuildDelete(op)) {
    renderBuilderTree();
    hooks.build.syncViewHeads();
    return true;
  }
  const revision = buildState.buildRevisions[op.id];
  if (!revision) return false;
  await revertBuildEdit(op.repertoire_id, revision);
  return true;
}

async function revertBuildEdit(repertoire_id, revision) {
  try {
    const payload = await postBuildWrite("/api/build/activity/revert", { repertoire_id, revision });
    if (buildState.build?.repertoire_id === repertoire_id) await hooks.build.session.hydrateBuild(payload, buildState.buildCurrentNodeId);
  } catch (error) {
    setStatusError(error.message);
  }
}

// A move taken back before it was sent leaves nothing to save.
function flushOrSettle() {
  hooks.build.scheduleBuildFlush();
  if (!buildState.buildOps.length) setBuildSync("saved");
}

// The delete whose card is open, and the one its card took the place of.
let shownDelete = null;
const deleteTitle = (san) => `${san || "Move"} deleted`;

// Delete a move and its line at once, without a question: the card offers Undo, and
// the delete waits in the queue until that card closes. Leaving the tab, opening
// another repertoire or losing the connection does not close it early or forget it.
// A list takes back what one action added (Ctrl/Cmd+Z after lines from a PGN).
export async function deleteBuildNodeLocal(nodeIds, { isUndo = false } = {}) {
  const ids = [].concat(nodeIds), node = buildState.buildNodeById.get(ids[0]);
  if (!node || !buildState.build) return;
  if (!node.parent_id) {
    setStatus("Can't delete the starting position");
    return;
  }
  const before = { selection: buildState.buildCurrentNodeId, branch: buildState.buildBranchChoiceId };
  const earlier = buildState.buildUndoCard ? shownDelete : null;
  buildState.buildUndoCard?.();
  const ops = [];
  for (const id of ids) if (buildState.buildNodeById.has(id)) ops.push(queueBuildOp({ do: "delete", node: id, held: true, until: Date.now() + UNDO_TOAST_MS }));
  const [op] = ops;
  if (!isUndo) pushBuildEdit({ op, inverse: [] });
  const moves = ops.reduce((sum, { id }) => sum + (buildState.buildCuts.get(id)?.length || 1), 0);
  shownDelete = isUndo ? null : { op, title: deleteTitle(node.san), earlier };
  if (!buildState.buildNodeById.has(buildState.buildBranchChoiceId)) buildState.buildBranchChoiceId = null;
  setBuildSync("dirty");
  hooks.build.scheduleBuildFlush();
  // Rebuild before selecting: selection only moves the existing mark, and its board
  // lookup can yield to a save's answer.
  renderBuilderTree();
  hooks.build.syncViewHeads();
  if (!buildState.buildNodeById.has(buildState.buildCurrentNodeId)) await hooks.build.selectBuildNode(node.parent_id);
  buildState.buildUndoCard = showUndoToast({
    host: document.getElementById("build-undo"),
    title: isUndo ? (ids.length > 1 ? "Undid the added lines" : `Undid ${node.san || "move"}`) : deleteTitle(node.san),
    message: moves > 1 ? `${moves} moves` : "",
    label: isUndo ? "Redo" : "Undo",
    onCommit: () => {
      buildState.buildUndoCard = null;
      for (const each of ops) releaseBuildDelete(each);
      flushOrSettle();
    },
    onUndo: async () => {
      buildState.buildUndoCard = null;
      buildState.buildEdits = buildState.buildEdits.filter((edit) => edit.op !== op);
      if (isUndo) pushBuildEdit({ op: { ...op, id: ids[0], do: "add" }, inverse: [], also: ids.slice(1) });
      const back = ops.reverse().map(cancelBuildDelete).every(Boolean);
      flushOrSettle();
      if (!back) return;
      if (buildState.buildNodeById.has(before.branch)) buildState.buildBranchChoiceId ||= before.branch;
      renderBuilderTree();
      hooks.build.syncViewHeads();
      if (buildState.buildNodeById.has(before.selection)) await hooks.build.selectBuildNode(before.selection);
      offerDeleteBefore(earlier);
    },
  });
}

// The delete made just before the one taken back was mistaken too, perhaps: its card
// had to make room, so it gets its turn again. It is saved by now.
function offerDeleteBefore(past) {
  if (!past || !buildState.buildEdits.some((edit) => edit.op === past.op)) return;
  shownDelete = past;
  buildState.buildUndoCard = showUndoToast({
    host: document.getElementById("build-undo"), title: past.title, message: "",
    onCommit: () => { buildState.buildUndoCard = null; },
    onUndo: async () => {
      buildState.buildUndoCard = null;
      buildState.buildEdits = buildState.buildEdits.filter((edit) => edit.op !== past.op);
      await undoBuildDelete(past.op);
      offerDeleteBefore(past.earlier);
    },
  });
}
