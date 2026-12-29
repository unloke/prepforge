import { html } from "../html.js";
import { toolFace } from "../glyph.js";
import { modalDialog, openModal } from "../core/dialog.js";
import { startAtlasPreparation } from "../atlas-preparation-client.js";
import { indexTree } from "../build-tree.js";
import { isLearned, masteryOf, onMasteryLanded } from "../build-mastery.js";
import { nounOf } from "../plural.js";
import { prepKey } from "../prep-match.js";
import { openingBook, positionOf } from "../opening-start.js";

export function subtreeNodes(root, children) {
  const result = [], stack = [root];
  while (stack.length) {
    const node = stack.pop();
    result.push(node);
    stack.push(...(children.get(node.id) || []).slice().reverse());
  }
  return result;
}

const MAX_GLYPH_NODES = 300;

// One combined path per ink colour keeps even a large tree a small SVG DOM.
export function routeGlyph(nodes, rootId, currentId, indexes = null) {
  let byId = indexes?.byId;
  if (!byId) {
    byId = new Map();
    for (const node of nodes) byId.set(node.id, node);
  }
  const root = byId.get(rootId);
  if (!root) return "";
  const fullChildren = indexes?.children ?? indexTree(nodes), positions = new Map(), path = new Set();
  let current = byId.get(currentId), leaf = 0, deepest = 1;
  while (current) { path.add(current.id); current = byId.get(current.parent_id); }
  let children = fullChildren;
  if (nodes.length > MAX_GLYPH_NODES) {
    const kept = new Set(path);
    for (const id of path) {
      for (const kid of fullChildren.get(id) || []) kept.add(kid.id);
    }
    const queue = [root];
    for (let i = 0; i < queue.length && kept.size < MAX_GLYPH_NODES; i += 1) {
      kept.add(queue[i].id);
      for (const kid of fullChildren.get(queue[i].id) || []) queue.push(kid);
    }
    const trimmed = new Map();
    for (const id of kept) {
      const kids = (fullChildren.get(id) || []).filter((kid) => kept.has(kid.id));
      if (kids.length) trimmed.set(id, kids);
    }
    children = trimmed;
  }
  const place = (node, depth) => {
    const kids = children.get(node.id) || [];
    const ys = kids.map((kid) => place(kid, depth + 1));
    const y = ys.length ? ys.reduce((sum, value) => sum + value, 0) / ys.length : leaf++;
    deepest = Math.max(deepest, depth);
    positions.set(node.id, { x: depth, y });
    return y;
  };
  place(root, 0);
  const at = (id) => {
    const p = positions.get(id);
    return { x: Number((10 + p.x / deepest * 300).toFixed(2)), y: Number((10 + (leaf > 1 ? p.y / (leaf - 1) : 0.5) * 76).toFixed(2)) };
  };
  const ordinary = [], active = [], ordinaryDots = [], activeDots = [];
  for (const [id] of positions) {
    const node = byId.get(id), p = at(id);
    if (positions.has(node.parent_id)) {
      const parent = at(node.parent_id);
      (path.has(id) ? active : ordinary).push(`M${parent.x},${parent.y}C${(parent.x + p.x) / 2},${parent.y} ${(parent.x + p.x) / 2},${p.y} ${p.x},${p.y}`);
    }
    if ((children.get(id)?.length || 0) !== 1 || id === currentId) {
      const radius = id === currentId ? 3.2 : 1.8;
      (path.has(id) ? activeDots : ordinaryDots).push(`M${p.x - radius},${p.y}a${radius},${radius} 0 1,0 ${radius * 2},0a${radius},${radius} 0 1,0 -${radius * 2},0Z`);
    }
  }
  const ink = html`<path d="${ordinary.join("")}"/><path class="route-active" d="${active.join("")}"/><path class="route-dots" d="${ordinaryDots.join("")}"/><path class="route-dots route-active" d="${activeDots.join("")}"/>`;
  return html`<svg class="route-glyph" viewBox="0 0 320 96" aria-hidden="true">${ink}</svg>`;
}

// Own-side training only; disabled ancestors exclude their entire subtree. Like the
// Library, one move in one position counts once however many lines reach it.
// `practised(id)` and `learned(id)` are the owner's (build-mastery.js).
export function atlasAnalysis(nodes, color, { practised, learned }) {
  const children = indexTree(nodes), byId = new Map(nodes.map((n) => [n.id, n]));
  const cards = new Map(), enabled = [], leaves = [];
  const stack = nodes.filter((n) => !byId.has(n.parent_id));
  while (stack.length) {
    const node = stack.pop();
    if (node.is_enabled === false) continue;
    enabled.push(node);
    const kids = (children.get(node.id) || []).filter((n) => n.is_enabled !== false);
    if (node.parent_id && !kids.length) leaves.push(node);
    stack.push(...kids);
    if (node.parent_id && node.move_side === color) {
      const from = byId.get(node.parent_id)?.fen;
      cards.set(from ? `${prepKey(from)} ${node.uci}` : node.id, node.id);
    }
  }
  const mine = [...cards.values()], trainable = mine.length;
  const depths = new Map();
  for (const node of leaves) { const move = Math.ceil(node.ply / 2); depths.set(move, (depths.get(move) || 0) + 1); }
  return { trainable, score: mine.some(practised) ? Math.round(mine.filter(learned).length / trainable * 100) : null,
    nodes: enabled, leaves,
    deepest: Math.max(0, ...depths.keys()) };
}

// The few lines most of the tree hangs from: the heaviest branch is split at
// its next choice until there are enough to name and none is most of the tree.
export function mainBranches(root, children, limit = 5) {
  const enabled = (id) => (children.get(id) || []).filter((n) => n.is_enabled !== false);
  const sizes = new Map(), order = [root];
  for (let i = 0; i < order.length; i += 1) order.push(...enabled(order[i].id));
  for (const { id } of order.reverse()) sizes.set(id, enabled(id).reduce((sum, kid) => sum + sizes.get(kid.id), 1));
  const branch = (node) => {
    let end = node, kids = enabled(node.id);
    while (kids.length === 1) { end = kids[0]; kids = enabled(end.id); }
    return { node, end, kids, size: sizes.get(node.id) };
  };
  const branches = [branch(root)];
  while (branches.length < limit || branches[0].size > sizes.get(root.id) / 2) {
    const at = branches.findIndex(({ kids }) => kids.length);
    if (at < 0) break;
    branches.splice(at, 1, ...branches[at].kids.map(branch));
    branches.sort((a, b) => b.size - a.size);
  }
  return branches[0].node === root ? [] : branches.slice(0, limit);
}

// A branch goes by the opening its moves have reached; two in one opening are
// told apart by the move that parts them.
function branchNames(branches, byId) {
  const names = branches.map(({ end }) => {
    for (let n = end; n?.parent_id; n = byId.get(n.parent_id)) {
      const name = openingBook().names.get(positionOf(n.fen || ""));
      if (name) return name;
    }
    return "";
  });
  return branches.map(({ node }, i) => !names[i] ? moveLabel(node)
    : names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : `${names[i]}, ${node.san}`);
}
const moveLabel = (node) => `${node.move_number}${node.move_side === "black" ? "…" : "."} ${node.san}`;

const facetLabels = ["Replies", "Reach", "Depth", "Consistency", "Ease"];

// Each measure is lettered at its own point of the shape, and leads to the
// position that decides it.
export function profileGlyph(facets, targetOf = () => "") {
  const point = (i, scale) => {
    const angle = (i * 360 / facets.length - 90) * Math.PI / 180;
    return `${(150 + Math.cos(angle) * 100 * scale).toFixed(2)},${(150 + Math.sin(angle) * 100 * scale).toFixed(2)}`;
  };
  const known = facets.map(({ value }, i) => value == null ? null : point(i, value / 100)).filter(Boolean);
  return html`<svg class="atlas-fingerprint" viewBox="-10 -2 320 284">${[0.5, 1].map((s) => html`<polygon class="atlas-grid" points="${facets.map((_, i) => point(i, s)).join(" ")}"/>`)}<path class="atlas-grid" d="${facets.map((_, i) => `M150,150L${point(i, 1)}`).join("")}"/>${known.length >= 3 ? html`<polygon class="atlas-envelope" points="${known.join(" ")}"/>` : ""}${known.map((p) => { const [cx, cy] = p.split(","); return html`<circle class="atlas-vertex" cx="${cx}" cy="${cy}" r="3.5"/>`; })}${facets.map((facet, i) => { const [x, y] = point(i, 1.3).split(","); return html`<g class="atlas-facet"${targetOf(facet)}><circle cx="${x}" cy="${y}" r="28"/><text class="atlas-facet-value" x="${x}" y="${Number(y) + 3}" text-anchor="middle">${percent(facet.value)}</text> <text x="${x}" y="${Number(y) + 20}" text-anchor="middle">${facet.label}</text></g>`; })}</svg>`;
}

const percent = (value) => value == null ? "—" : String(Math.round(value));

export function atlasScoreText(result) {
  return result?.score == null ? "—" : percent(result.score);
}

export function openBuildAtlas({ appState, buildState, selectBuildNode = null, onScanCoverage = null, onTrain = null }) {
  const build = buildState.build;
  if (!build) return;
  const root = build.nodes.find((node) => !node.parent_id);
  if (!root) return;
  const dialog = modalDialog("lineage-modal atlas-modal");
  const canScope = buildState.buildCurrentNodeId && buildState.buildCurrentNodeId !== root.id;
  dialog.innerHTML = html`<header class="modal-header"><span class="color-dot ${build.color === "black" ? "black" : "white"}"></span><h2 class="modal-title">${build.name}</h2><button type="button" class="btn icon" data-close aria-label="Close">×</button></header><div class="lineage-body"></div>`;
  let cancelCalculation = () => {};
  let stopLearned = () => {};
  let scopeMode = "all";
  dialog.addEventListener("close", () => { cancelCalculation(); stopLearned(); }, { once: true });
  const close = openModal(dialog);
  dialog.querySelector("[data-close]").onclick = () => close();
  const body = dialog.querySelector(".lineage-body");
  const children = indexTree(build.nodes);
  const personal = !appState.sharedToken && !build.shared;
  body.innerHTML = html`${canScope ? html`<div class="seg atlas-scope" role="group" aria-label="Atlas scope"><button type="button" class="seg-btn is-active" data-atlas-scope="all" aria-pressed="true">Whole repertoire</button><button type="button" class="seg-btn" data-atlas-scope="branch" aria-pressed="false">Current position</button></div>` : ""}
    <div data-atlas-content></div>`;
  (canScope ? body.querySelectorAll("[data-atlas-scope]") : []).forEach((button) => {
    button.addEventListener("click", () => {
      if (scopeMode === button.dataset.atlasScope) return;
      scopeMode = button.dataset.atlasScope;
      body.querySelectorAll("[data-atlas-scope]").forEach((other) => {
        const active = other.dataset.atlasScope === scopeMode;
        other.classList.toggle("is-active", active);
        other.setAttribute("aria-pressed", String(active));
      });
      paint();
    });
  });
  const paint = () => {
    cancelCalculation();
    const scope = scopeMode === "branch" && canScope ? buildState.buildCurrentNodeId : root.id;
    const start = scopeMode === "branch" && canScope ? buildState.buildNodeById.get(scope) || root : root;
    const scoped = subtreeNodes(start, children);
    const training = { practised: (id) => ![null, "untrained"].includes(masteryOf(buildState, id)), learned: (id) => isLearned(buildState, id) };
    const data = atlasAnalysis(scoped, build.color, training);
    // What is learned is read when painted, not when opened: the owner's colour is
    // its own read and can land while the Atlas is open.
    const learned = () => {
      const { score } = atlasAnalysis(scoped, build.color, training);
      return score == null ? "—" : `${score}%`;
    };
    const branches = mainBranches(start, children), names = branchNames(branches, buildState.buildNodeById);
    const moveCount = data.nodes.filter((node) => node.id !== scope).length;
    const content = body.querySelector("[data-atlas-content]");
    const render = (result, error = null) => {
      const pending = !result && !error;
      const facets = result?.facets || facetLabels.map((label) => ({ label, value: null }));
      const canScan = onScanCoverage && !appState.sharedToken;
      const targetOf = ({ key, label, value, nodeId }) => key === "replies" && canScan ? html` data-facet="replies" tabindex="0" role="button" aria-label="${percent(value)} ${label}"`
        : nodeId && selectBuildNode ? html` data-node-id="${nodeId}" tabindex="0" role="button" aria-label="${percent(value)} ${label}"` : "";
      content.setAttribute("aria-busy", String(pending));
      content.innerHTML = html`<div class="atlas-portrait"><div class="atlas-seal"><section class="atlas-index" aria-label="Preparation"><strong>${atlasScoreText(result)}</strong><span${error ? html` role="alert"` : ""}>${error || "Preparation"}</span></section>
      ${profileGlyph(facets, targetOf)}</div>
      <ol class="atlas-branches" aria-label="Main lines">${branches.map(({ node, size }, i) => html`<li><button type="button" data-node-id="${node.id}"${selectBuildNode ? "" : html` disabled`} style="--fill:${size / branches[0].size * 100}%"><span>${names[i]}</span><b>${size}</b></button></li>`)}</ol></div>
      <footer class="atlas-foot"><span><b>${data.leaves.length}</b> ${nounOf(data.leaves.length, "route")}</span><span><b>${moveCount}</b> ${nounOf(moveCount, "move")}</span><span><b>${data.deepest}</b> deep</span>${personal ? html`<span class="atlas-learned"><b>${learned()}</b> learned</span>` : ""}<span class="atlas-actions">${canScan ? html`<button type="button" class="btn tool" data-atlas-coverage>${toolFace("scan", "Scan coverage")}</button>` : ""}${onTrain && data.trainable > 0 && !appState.sharedToken ? html`<button type="button" class="btn primary onward" data-atlas-train>Train</button>` : ""}</span></footer>`;
      content.querySelector("[data-atlas-coverage]")?.addEventListener("click", () => {
        close();
        onScanCoverage({ scope: scopeMode === "branch" ? "branch" : "repertoire" });
      });
      content.querySelector("[data-atlas-train]")?.addEventListener("click", () => {
        close();
        onTrain({ branchNodeId: scopeMode === "branch" ? scope : null });
      });
    };
    render(null);
    if (personal) {
      stopLearned();
      stopLearned = onMasteryLanded(() => {
        const shown = dialog.open && content.querySelector(".atlas-learned b");
        if (shown) shown.textContent = String(learned());
      });
    }
    cancelCalculation = startAtlasPreparation({ nodes: build.nodes, myColor: build.color, rootNodeId: scope }, {
      onResult: (result) => { if (dialog.open) render(result); },
      onError: (error) => { if (dialog.open) render(null, error.message); },
    });
  };
  const activate = (target) => {
    const hit = target.closest?.("[data-node-id], [data-facet]");
    if (!hit || !dialog.contains(hit)) return;
    if (hit.dataset.facet) { body.querySelector("[data-atlas-coverage]").click(); return; }
    close();
    selectBuildNode(hit.dataset.nodeId);
  };
  body.addEventListener("click", (event) => activate(event.target));
  body.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.matches?.("[data-node-id], [data-facet]")) {
      event.preventDefault();
      activate(event.target);
    }
  });
  paint();
}
