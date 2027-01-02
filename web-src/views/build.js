import { openingBook, positionOf } from "../opening-draft.js";
import { continuedElsewhere, isBuildNodeOff } from "../build-ops.js";
import { html } from "../html.js";
import { buildRole } from "../share-roles.js";
import { finishPreviewEntrance } from "./build-preview-entrance.js";
import { enterOnce, reveal } from "../list-enter.js";
import { openingBook, positionOf } from "../opening-draft.js";
import { countOf } from "../plural.js";
import { splitMarks } from "../pgn-symbols.js";
import { encodeLine, moveTextHtml, plyOfFen } from "../move-text.js";
import { getBuildTree } from "../build-tree.js";
import { openBuildAtlas, routeGlyph } from "./build-atlas.js";
import { positionThumbnail } from "./shared/position-thumbnail.js";
import { handoffs } from "../core/app-context.js";
import { masteryOf } from "../build-mastery.js";
import { createBuildCollaboration } from "./build-collaboration.js";
import "./build.css";
import "../phone/build.css";
import "./build-lineage.css";
// Build tab tree/header rendering (lazy-loaded from app.js).

// A trained move's status, said the way a person says it. The tree paints only
// the two that ask for something (due, weak) — a bar under every own move made
// the list a heatmap nobody could read — and this is what the tooltip and the
// screen-reader label carry for every status.
const MASTERY_WORDS = {
  due: "Due for review",
  weak: "Weak — missed often",
  learning: "Learning",
  mastered: "Mastered",
  untrained: "Not trained yet",
};

// A fork in a wide repertoire can hold thirty continuations (a generated tree
// leaves one chip per reply). Painted whole it took six rows of the panel and
// pushed the move tree to its 90px floor at 1024x768. The bar now paints a
// window of chips that always contains the pick (↑/↓ slides the window with
// it) and opens the full list on request — inside a capped, scrolling block,
// so even then the tree keeps its floor. A phone's chips are wider (a thumb's
// target), so its window is shorter: two rows above the line, not three.
const FORK_WINDOW = 8;
const FORK_WINDOW_PHONE = 6;
const AUTO_COLLAPSE_THRESHOLD = 250;
const NO_CHILDREN = [];

function forkWindowSize() {
  try {
    return window.matchMedia?.("(max-width: 760px)")?.matches ? FORK_WINDOW_PHONE : FORK_WINDOW;
  } catch {
    return FORK_WINDOW;
  }
}

// The slice to paint: the pick stays inside, and the window only slides far
// enough for it (the first option keeps the left edge until the pick passes the
// middle of the window).
function forkWindow(list, pickedIndex, size) {
  if (list.length <= size) return list;
  const start = Math.max(0, Math.min(pickedIndex - Math.floor(size / 2), list.length - size));
  return list.slice(start, start + size);
}

export function createBuildView({
  appState, buildState,
  boards,
  getMoveTreeRenderer,
  ensureMoveTreeRenderer,
  selectBuildNode,
  openNodeContextMenu,
  onTrainBranch,
  onScanCoverage: scanCoverage = () => {},
  buildBranchContext,
  isReadOnly = () => false,
  onTreeRendered = () => {},
  collaborationApi = null,
  boardRenderers = null,
}) {
  let focusId = null, focusRepertoire = null;
  let collapseState = null;
  let collapseOwner = appState.ownerGeneration;
  const collapseByRepertoire = new Map();
  const boundContainers = new WeakSet();
  const miniBoard = (fen) => positionThumbnail(fen, buildState.build?.color, boardRenderers);
  const collaboration = collaborationApi ? createBuildCollaboration({
    appState, buildState, selectBuildNode, miniBoard, ...collaborationApi,
  }) : null;
  const atlasOptions = () => ({
    appState, buildState,
    selectBuildNode,
    onScanCoverage: ({ scope }) => {
      document.getElementById("build-tool-coverage")?.click();
      document.querySelector(`#coverage-scope [data-scope="${scope}"]`)?.click();
      void scanCoverage();
    },
    onTrain: ({ branchNodeId }) => branchNodeId
      ? onTrainBranch(branchNodeId)
      : handoffs.openTrain({ mode: "smart", repertoireId: buildState.build.repertoire_id }),
  });
  document.getElementById("build-train")?.addEventListener("click", () => void handoffs.openTrain({ mode: "smart", repertoireId: buildState.build.repertoire_id }));
  const atlasButton = document.getElementById("build-atlas");
  if (atlasButton && !atlasButton.dataset.bound) {
    atlasButton.dataset.bound = "1";
    atlasButton.addEventListener("click", () => openBuildAtlas(atlasOptions()));
  }

  function focusLine(id) {
    focusId = id;
    focusRepertoire = buildState.build?.repertoire_id;
    renderBuilderTree();
  }

  function renderTools() {
    collaboration?.sync();
    if (!buildState.build) return;
    const crumb = document.getElementById("build-focus");
    if (focusRepertoire !== buildState.build.repertoire_id || !buildState.buildNodeById.has(focusId)) focusId = null;
    if (crumb) {
      crumb.hidden = !focusId;
      crumb.innerHTML = focusId ? html`<button type="button" class="btn sm" data-unfocus>All lines</button><span aria-hidden="true">›</span><b>${buildPath(focusId).filter((n) => n.parent_id).map((n) => n.san).join(" ")}</b>` : "";
      crumb.querySelector("[data-unfocus]")?.addEventListener("click", () => focusLine(null));
    }
  }
  function buildPath(nodeId) {
    const path = [];
    let current = buildState.buildNodeById.get(nodeId);
    while (current) {
      path.push(current);
      current = current.parent_id ? buildState.buildNodeById.get(current.parent_id) : null;
    }
    return path.reverse();
  }

  function renderBuildRepHeader() {
    const nameEl = document.getElementById("build-rep-name");
    if (!nameEl) return;
    const train = document.getElementById("build-train");
    if (!buildState.build) {
      train.hidden = true;
      nameEl.textContent = "No repertoire open";
      if (atlasButton) {
        atlasButton.innerHTML = "";
        atlasButton.hidden = true;
      }
      renderTools();
      return;
    }
    const { nodes, root, children } = getBuildTree(buildState.build);
    // A share is trained from the Library, once it is added to training there.
    train.hidden = isReadOnly() || buildRole(buildState.build) !== "owner"
      || !nodes.some((n) => n.parent_id && n.move_side === buildState.build.color && n.is_enabled !== false);
    const glyph = routeGlyph(nodes, root?.id, buildState.buildCurrentNodeId, { byId: buildState.buildNodeById, children });
    const colorLabel = buildState.build.color === "black" ? "Black repertoire" : "White repertoire";
    nameEl.innerHTML =
      html`<span class="color-dot ${buildState.build.color}" title="${colorLabel}" aria-hidden="true"></span><b>${buildState.build.name}</b><span class="rep-color-sub"> · ${buildState.build.color}</span>`;
    if (atlasButton) {
      atlasButton.innerHTML = glyph;
      atlasButton.hidden = !glyph;
    }
    renderTools();
  }

  // Which fork is showing its whole list. Opening it is a request for this
  // position only: stepping to another line closes it again, because the reason
  // to look at all thirty moves is the position you are standing on.
  let forkExpandedFor = null;
  let forkDismissedFor = null;
  // Notes opened past their first line, by node id.
  const openNotes = new Set();

  function renderBuildBranchBar({ reopen = false } = {}) {
    const bar = document.getElementById("build-branchbar");
    if (!bar) return;
    const ctx = buildBranchContext();
    if (!ctx) {
      bar.hidden = true;
      bar.innerHTML = "";
      forkExpandedFor = null;
      forkDismissedFor = null;
      if (boards.build) boards.build.setBranchArrows([]);
      return;
    }
    const picked = ctx.options.find((n) => n.id === ctx.choiceId) || ctx.options[0];
    if (reopen || forkDismissedFor !== buildState.buildCurrentNodeId) forkDismissedFor = null;
    const pickedIndex = ctx.options.indexOf(picked);
    const size = forkWindowSize();
    const expanded = forkExpandedFor === buildState.buildCurrentNodeId && ctx.options.length > size;
    const shown = expanded ? ctx.options : forkWindow(ctx.options, pickedIndex, size);
    const chips = shown
      .map((n) => {
        const isWhite = n.move_side === "white";
        const num = `${n.move_number}${isWhite ? "." : "…"}`;
        const cls = [
          "fork-chip",
          n.id === picked.id ? "is-active" : "",
          n.is_mainline ? "is-main" : "",
        ]
          .filter(Boolean)
          .join(" ");
        // Mainline is a weight, as it is in the tree — not a glyph. The star
        // that used to sit here was an emoji and borrowed the "due" mastery
        // colour, so the chip read as a training prompt it was not.
        // Practical share: the server's real Maia probability for this move
        // (human-likeness at the repertoire's rating). Manual/imported moves have
        // none — show nothing rather than a made-up number.
        const share =
          typeof n.maia_probability === "number" && n.maia_probability > 0
            ? html`<small>${Math.round(n.maia_probability * 100)}%</small>`
            : "";
        const title = n.is_mainline ? `Play ${n.san} — main line` : `Play ${n.san}`;
        // The chip names its move as a line from here, so pointing at it shows
        // the move on the board (line-preview.js, peek).
        const from = buildState.buildNodeById.get(n.parent_id)?.fen;
        const peek = from && n.uci ? html` data-mt="${encodeLine(from, [n.uci])}" data-p="0"` : "";
        return (
          html`<button class="${cls}" type="button" data-node-id="${String(n.id)}" title="${title}"${peek}><span class="mtree-num">${num}</span>${n.san}${share}</button>`
        );
      });
    // Over the window, "Show all" opens the whole list (and caps it again).
    const more =
      ctx.options.length > size
        ? html`<button class="fork-more" type="button" aria-expanded="${expanded ? "true" : "false"}">${expanded ? "Show fewer" : "Show all"}</button>`
        : "";
    reveal(bar);
    if (forkDismissedFor) bar.hidden = true;
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Fork — pick the next move");
    bar.innerHTML =
      html`<div class="fork-head" title="↑/↓ pick · → play · ← back"><b>Next move</b><span class="count">${countOf(ctx.options.length, "option")}</span>${more}<button class="fork-close" type="button" aria-label="Hide move choices" title="Hide · ↑/↓ to reopen">×</button></div><div class="fork-chips${expanded ? " is-all" : ""}">${chips}</div>`;
    bar.querySelector(".fork-close")?.addEventListener("click", () => {
      forkDismissedFor = buildState.buildCurrentNodeId;
      bar.hidden = true;
      document.getElementById("build-root")?.focus();
    });
    // The disclosure: opens the whole list for this position, closes it again.
    const moreBtn = bar.querySelector(".fork-more");
    if (moreBtn) {
      moreBtn.addEventListener("click", () => {
        forkExpandedFor = expanded ? null : buildState.buildCurrentNodeId;
        renderBuildBranchBar();
        document.querySelector("#build-branchbar .fork-more")?.focus();
      });
    }
    bar.querySelectorAll(".fork-chip[data-node-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void selectBuildNode(btn.dataset.nodeId).catch(() => {});
        btn.blur();
      });
    });
    if (boards.build) {
      boards.build.setBranchArrows(
        ctx.options.map((n) => n.uci).filter(Boolean),
        picked ? picked.uci : null
      );
    }
  }

  // A note's moves are read from the note's own position, and a numbered move
  // ("4.Nc3" on move 9) from that ply on the path that led here.
  // It reads one line until it is opened.
  function noteHtml(node) {
    const { body } = splitMarks(node.comment);
    if (!body) return "";
    const path = buildPath(node.id), open = openNotes.has(String(node.id));
    return html`<div class="mtree-comment${open ? " is-open" : ""}" data-note-for="${String(node.id)}" role="button" tabindex="0" aria-expanded="${String(open)}">${moveTextHtml(body, { fen: node.fen, at: (ply) => path.find((n) => plyOfFen(n.fen) === ply)?.fen })}</div>`;
  }

  // The named opening of the shown line: the deepest position on the path that the
  // Explorer ("B20 Sicilian Defense") or the app's own book has named, so the name is
  // there at once, and stepping past the last named move keeps it.
  function openingName() {
    const named = buildState.buildOpeningByFen, { names } = openingBook();
    const path = buildPath(buildState.buildCurrentNodeId);
    for (let i = path.length - 1; i >= 0; i -= 1) {
      const fen = String(path[i].fen || "");
      const name = named.get(fen.split(" ").slice(0, 4).join(" ")) || names.get(positionOf(fen));
      if (name) return name;
    }
    return "";
  }

  function nameOpening(fen, name) {
    buildState.buildOpeningByFen.set(String(fen).split(" ").slice(0, 4).join(" "), name);
    renderBuildOpening();
  }

  function renderBuildOpening() {
    const el = document.getElementById("build-opening");
    if (!el) return;
    const name = buildState.build ? openingName() : "", bare = name.replace(/^[A-E]\d\d /, "");
    el.hidden = !name || bare === buildState.build.name; // the title says it already
    el.textContent = bare;
    el.title = name;
  }

  // The tree payload the container was last painted from. A re-read (hydrate
  // after training, sync, reload) swaps appState.build for a new object, so a
  // step that lands on the new payload must repaint, not move the mark.
  let paintedTree = null, paintedSelectionId = null;

  function treeNode(id) {
    return buildState.buildNodeById.get(id) || buildState.buildGenerationPreview?.node(id);
  }

  function moveTreeOptions(children, continues = continuedElsewhere(children)) {
    const preview = buildState.buildGenerationPreview;
    const orderedChildren = (node) => {
      if (node.children) return node.children;
      const saved = children.get(node.id) || NO_CHILDREN;
      return preview?.childrenOf(node.id, saved) || saved;
    };
    return {
      currentId: buildState.buildCurrentNodeId,
      orderedChildren,
      moveNumberOf: (node) => node.move_number,
      sideOf: (node) => node.move_side,
      collapsible: true,
      isCollapsed: (node) => variationIsCollapsed(node.id),
      decorate: (b) => {
        if (b.preview) return {
          classes: b.previewEntering ? ["is-preview", "is-preview-entering"] : ["is-preview"],
          disabled: true,
          title: "Pending save",
        };
        const classes = [];
        const mastery = masteryOf(buildState, b.id);
        if (mastery) classes.push(`m-${mastery}`);
        if (isBuildNodeOff(b)) classes.push("is-disabled");
        const opp = b.move_side !== buildState.build.color;
        if (opp) classes.push("is-opp");
        // The one gap the tree marks: the opponent has just moved here and
        // no answer is recorded. A line that ends on our own move is finished.
        const gap = opp && !children.has(b.id) && !continues(b);
        if (gap) classes.push("is-gap");
        // The move this session just made: one rise, once, so a line the user
        // added is distinguishable from the seventy already there.
        if (b.id === buildState.buildJustAddedId) classes.push("is-added");
        // One quiet mark per move and one sentence behind it. The tree used to
        // carry four signals at once — a mastery bar, a "prepared" underline,
        // the accent fill on every move of the path, and a bold mainline — so
        // every token was decorated and the eye had nowhere to rest. The tree
        // now paints only the two states that ask for something (due, weak);
        // every own move names its real status in the tooltip, which is where
        // detail belongs, and the path is read from the trail above.
        const status = MASTERY_WORDS[mastery] || "";
        const marks = splitMarks(b.comment).marks.join("");
        return {
          classes,
          title: [status, gap ? "No answer recorded here" : "", "Right-click for move options"].filter(Boolean).join(" · "),
          ...(status ? { label: status } : {}),
          suffix: marks ? html`<i class="mtree-glyph">${marks}</i>` : "",
          after: noteHtml(b),
        };
      },
      moveMenu: !isReadOnly(),
    };
  }

  function variationIsCollapsed(id) {
    return collapseState.byDefault !== collapseState.overrides.has(id);
  }

  function revealCurrentPath(children) {
    for (const node of buildPath(buildState.buildCurrentNodeId)) {
      if (!node.parent_id || children.get(node.parent_id)?.[0] === node) continue;
      if (collapseState.byDefault) collapseState.overrides.add(node.id);
      else collapseState.overrides.delete(node.id);
    }
  }

  function bindContainerEvents(container) {
    if (boundContainers.has(container) || typeof container.addEventListener !== "function") return;
    boundContainers.add(container);
    container.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const note = event.target?.closest?.(".mtree-comment[data-note-for]");
      if (!note || event.target.closest("[data-mt]")) return;
      event.preventDefault();
      note.click();
    });
    container.addEventListener("click", (event) => {
      const note = event.target?.closest?.(".mtree-comment[data-note-for]");
      if (note && !event.target.closest("[data-mt]")) {
        const id = note.dataset.noteFor;
        if (openNotes.has(id)) openNotes.delete(id);
        else openNotes.add(id);
        const isOpen = openNotes.has(id);
        note.classList.toggle("is-open", isOpen);
        note.setAttribute("aria-expanded", String(isOpen));
        return;
      }
      const toggle = event.target?.closest?.(".mtree-collapse[data-collapse-id]");
      if (!toggle) return;
      event.stopPropagation();
      const id = toggle.dataset.collapseId;
      const { overrides } = collapseState;
      if (!overrides.delete(id)) overrides.add(id);
      const renderer = getMoveTreeRenderer();
      const varNode = treeNode(id);
      const varEl = toggle.closest?.(".mtree-var");
      if (renderer?.renderMoveVariation && varNode && varEl && "outerHTML" in varEl) {
        const restoreFocus = document.activeElement === toggle;
        const { children } = getBuildTree(buildState.build);
        varEl.outerHTML = String(renderer.renderMoveVariation(varNode, moveTreeOptions(children)));
        if (restoreFocus) {
          container.querySelector(`[data-collapse-id="${id}"]`)?.focus({ preventScroll: true });
        }
        finishPreviewEntrance(container, buildState.buildGenerationPreview);
        collaboration?.markMoves();
        return;
      }
      renderBuilderTree();
    });
  }

  function renderBuilderTree({ revealSelection = false } = {}) {
    paintedTree = null;
    renderTools();
    const container = document.getElementById("builder-tree");
    const branchBar = document.getElementById("build-branchbar");
    if (collapseOwner !== appState.ownerGeneration) {
      collapseOwner = appState.ownerGeneration;
      collapseByRepertoire.clear();
      collapseState = null;
      openNotes.clear();
    }
    if (!buildState.build) {
      collapseState = null;
      paintedSelectionId = null;
      renderBuildOpening();
      container.innerHTML =
        html`<div class="tree-empty">No repertoire open</div>`;
      if (branchBar) branchBar.hidden = true;
      if (boards.build) boards.build.setBranchArrows([]);
      onTreeRendered();
      return;
    }
    const { root, children, length } = getBuildTree(buildState.build);
    const focused = buildState.buildNodeById.get(focusId);
    const treeRoot = focused?.parent_id ? { children: [focused] } : root;
    const options = moveTreeOptions(children);
    if (!treeRoot || !options.orderedChildren(treeRoot).length) {
      renderBuildOpening();
      container.innerHTML = html`<div class="tree-empty">No moves yet</div>`;
      if (branchBar) branchBar.hidden = true;
      if (boards.build) boards.build.setBranchArrows([]);
      onTreeRendered();
      return;
    }
    const moveTreeRenderer = getMoveTreeRenderer();
    if (!moveTreeRenderer) {
      void ensureMoveTreeRenderer()
        .then(() => renderBuilderTree({ revealSelection }))
        .catch(() => {});
      return;
    }
    const repId = buildState.build.repertoire_id;
    let nextCollapseState = collapseByRepertoire.get(repId);
    if (!nextCollapseState) {
      nextCollapseState = { byDefault: false, overrides: new Set() };
      collapseByRepertoire.set(repId, nextCollapseState);
    }
    if (collapseState !== nextCollapseState) {
      collapseState = nextCollapseState;
      openNotes.clear();
      // Another repertoire opens at its top, not as far down as the last one was.
      const box = container.closest?.(".tree-wrap");
      if (box) box.scrollTop = 0;
    }
    // Store only deviations from the default, not every hidden variation.
    if (!collapseState.byDefault && length > AUTO_COLLAPSE_THRESHOLD) {
      collapseState.byDefault = true;
      collapseState.overrides.clear();
      revealSelection = true;
    }
    // A rename keeps the same selection; a save may replace a selected
    // provisional ID, and a fresh open can explicitly land on a hidden move.
    const selectedId = buildState.buildCurrentNodeId;
    if (revealSelection || selectedId !== paintedSelectionId) revealCurrentPath(children);
    const treeHtml = moveTreeRenderer.renderMoveTree(treeRoot, options);
    renderBuildOpening();
    const fromSkeleton = Boolean(container.querySelector?.(".is-skeleton"));
    // What the repertoire says before its first move stands above it.
    container.innerHTML = focused?.parent_id ? treeHtml : html`${noteHtml(root)}${treeHtml}`;
    collaboration?.markMoves();
    // The arrival is over once the token has landed: drop the flag now so no
    // later render replays it, and drop the class on animationend so nothing
    // is left carrying an entrance that already happened.
    const el = buildState.buildJustAddedId ? container.querySelector(".mtree-move.is-added") : null;
    buildState.buildJustAddedId = null;
    if (el?.addEventListener) el.addEventListener("animationend", () => el.classList.remove("is-added"), { once: true });
    if (fromSkeleton) enterOnce(container.firstElementChild);
    finishPreviewEntrance(container, buildState.buildGenerationPreview);
    paintedTree = buildState.build;
    paintedSelectionId = selectedId;
    bindContainerEvents(container);
    moveTreeRenderer.bindMoveTreeClicks(
      container,
      (id) => void selectBuildNode(id).catch(() => {}),
      (event, id) => openNodeContextMenu(event, id)
    );
    // The fork bar and the dock fit change the tree's height: scroll after them.
    renderBuildBranchBar();
    onTreeRendered();
    followCurrentMove(container, moveTreeRenderer);
  }

  function renderGeneratePreview(parents) {
    const container = document.getElementById("builder-tree");
    const renderer = getMoveTreeRenderer();
    const { children } = getBuildTree(buildState.build);
    const options = moveTreeOptions(children);
    const variations = new Set();
    for (const id of parents) {
      let ancestor = treeNode(id), move = null;
      while (ancestor && !move) {
        move = container.querySelector(`[data-node-id="${CSS.escape(String(ancestor.id))}"]`);
        ancestor = treeNode(ancestor.parent_id);
      }
      const variation = move?.closest(".mtree-var");
      if (!variation || !renderer?.renderMoveVariation) return renderBuilderTree();
      variations.add(variation);
    }
    for (const variation of variations) {
      if ([...variations].some((other) => other !== variation && other.contains(variation))) continue;
      const id = variation.querySelector("[data-collapse-id]")?.dataset.collapseId;
      const node = treeNode(id);
      if (!node) return renderBuilderTree();
      variation.outerHTML = String(renderer.renderMoveVariation(node, options));
    }
    finishPreviewEntrance(container, buildState.buildGenerationPreview);
    collaboration?.markMoves();
    onTreeRendered();
  }

  // The tree keeps the current move in view, read in the next frame, as Analyze
  // does: read during the step, the geometry forced a full layout that the fork
  // bar and the Explorer then dirtied again (two layouts per tap on a phone).
  let followFrame = 0;
  function followCurrentMove(container, renderer) {
    const follow = () => {
      const current = container.querySelector(".mtree .mtree-move.is-current");
      if (current) renderer.scrollIntoViewWithin(container, current, 76); // the next three rows stay in sight
    };
    if (typeof requestAnimationFrame !== "function") return follow();
    cancelAnimationFrame(followFrame);
    followFrame = requestAnimationFrame(follow);
  }

  // Stepping through the tree changes which move is current and nothing else
  // the tree draws: same nodes, same classes on every other move. Repainting
  // the whole list for that cost a full innerHTML swap and 6 listeners per move
  // on every click. This moves the mark and leaves the markup alone. Anything
  // structural (add, delete, collapse, note, grade, import) still calls
  // renderBuilderTree, which is the only path that writes the container.
  function updateBuildTreeSelection({ revealSelection = false } = {}) {
    const container = document.getElementById("builder-tree");
    const renderer = getMoveTreeRenderer();
    if (focusId && !buildPath(buildState.buildCurrentNodeId).some((n) => n.id === focusId)) {
      focusId = null;
      renderBuilderTree({ revealSelection });
      return;
    }
    // The tree renderer chunk is still loading: the first paint of this tree is
    // a render, not a mark move (renderBuilderTree waits for the chunk itself).
    if (!container || !renderer || paintedTree !== buildState.build) {
      renderBuilderTree({ revealSelection });
      return;
    }
    // Not on screen (inside a collapsed branch, or the tree has not been
    // painted since it changed): only a render can put the mark there. The
    // start position is not a move, so there it marks nothing — like a render.
    const node = buildState.buildNodeById.get(buildState.buildCurrentNodeId);
    const currentId = node && node.parent_id ? node.id : null;
    if (!renderer.updateMoveTreeSelection(container, { currentId })) {
      renderBuilderTree({ revealSelection: true });
      return;
    }
    paintedSelectionId = buildState.buildCurrentNodeId;
    renderTools();
    renderBuildOpening();
    renderBuildBranchBar();
    onTreeRendered();
    followCurrentMove(container, renderer);
  }

  return {
    openActivity: () => collaboration?.openActivity(),
    openDiscussion: () => collaboration?.openDiscussion(),
    activityLabel: () => collaboration?.activityLabel() || "Activity",
    discussionLabel: () => collaboration?.discussionLabel() || "Discuss position",
    renderBuildRepHeader,
    renderBuilderTree,
    renderGeneratePreview,
    updateBuildTreeSelection,
    renderBuildBranchBar,
    renderBuildOpening,
    nameOpening,
  };
}
