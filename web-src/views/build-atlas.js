import { html } from "../html.js";
import { modalDialog, openModal } from "../core/dialog.js";
import { startAtlasPreparation } from "../atlas-preparation-client.js";
import { indexTree } from "../build-tree.js";
import { masteryOf, onMasteryLanded } from "../build-mastery.js";
import { nounOf } from "../plural.js";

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
export function routeGlyph(nodes, rootId, currentId, indexes = null, { interactive = false } = {}) {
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
  if (!interactive) return html`<svg class="route-glyph" viewBox="0 0 320 96" aria-hidden="true">${ink}</svg>`;
  const hits = [...positions.keys()].map((id) => {
    const n = byId.get(id), p = at(id);
    const label = n.parent_id ? `${n.move_number}${n.move_side === "black" ? "…" : "."} ${n.san}` : "Start";
    return html`<circle class="route-hit" data-node-id="${id}" cx="${p.x}" cy="${p.y}" r="7" tabindex="0" role="button" aria-label="${label}"><title>${label}</title></circle>`;
  });
  return html`<svg class="route-glyph" viewBox="0 0 320 96">${ink}${hits}</svg>`;
}

export function positionThumbnail(fen, orientation, renderers) {
  if (!renderers) return "";
  const pieces = renderers.parseFenBoard(fen), squares = [];
  const ranks = orientation === "black" ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
  const files = orientation === "black" ? "hgfedcba" : "abcdefgh";
  for (const rank of ranks) for (const file of files) {
    const piece = pieces[`${file}${rank}`];
    squares.push(html`<span class="${(rank + "abcdefgh".indexOf(file)) % 2 === 1 ? "dark" : "light"}">${piece ? renderers.pieceSvg(piece) : ""}</span>`);
  }
  return html`<div class="position-thumbnail" aria-hidden="true">${squares}</div>`;
}

// Own-side training only; disabled ancestors exclude their entire subtree.
// `stateOf(id)` is the owner's mastery of a node (build-mastery.js); none is untrained.
export function atlasAnalysis(nodes, color, stateOf) {
  const children = indexTree(nodes), ids = new Set(nodes.map((n) => n.id));
  const counts = { mastered: 0, learning: 0, due: 0, weak: 0, untrained: 0 }, enabled = [], leaves = [];
  const stack = nodes.filter((n) => !ids.has(n.parent_id));
  while (stack.length) {
    const node = stack.pop();
    if (node.is_enabled === false) continue;
    enabled.push(node);
    const kids = (children.get(node.id) || []).filter((n) => n.is_enabled !== false);
    if (node.parent_id && !kids.length) leaves.push(node);
    stack.push(...kids);
    if (node.parent_id && node.move_side === color) { const state = stateOf(node.id); counts[Object.hasOwn(counts, state) ? state : "untrained"]++; }
  }
  const trainable = Object.values(counts).reduce((a, b) => a + b, 0), trained = trainable - counts.untrained;
  const depths = new Map();
  for (const node of leaves) { const move = Math.ceil(node.ply / 2); depths.set(move, (depths.get(move) || 0) + 1); }
  return { counts, trainable, trained, score: trained ? Math.round(counts.mastered / trainable * 100) : null,
    review: counts.due + counts.weak, nodes: enabled, leaves, depths,
    forks: enabled.filter((n) => (children.get(n.id) || []).filter((c) => c.is_enabled !== false).length > 1).length,
    deepest: Math.max(0, ...depths.keys()) };
}

const facetLabels = ["Replies", "Reach", "Depth", "Consistency", "Ease"];

export function profileGlyph(scores) {
  const point = (i, scale) => {
    const angle = (i * 360 / scores.length - 90) * Math.PI / 180;
    return `${(150 + Math.cos(angle) * 100 * scale).toFixed(2)},${(150 + Math.sin(angle) * 100 * scale).toFixed(2)}`;
  };
  const known = scores.map((value, i) => value == null ? null : { i, value }).filter(Boolean);
  return html`<svg class="atlas-fingerprint" viewBox="-15 -6 330 312" aria-hidden="true"><circle class="atlas-orbit" cx="150" cy="150" r="126"/>${[0.25, 0.5, 0.75, 1].map((s) => html`<polygon class="atlas-grid" points="${scores.map((_, i) => point(i, s)).join(" ")}"/>`)}<path class="atlas-axis" d="${scores.map((_, i) => `M150,150L${point(i, 1.26)}`).join("")}"/>${known.length >= 3 ? html`<polygon class="atlas-envelope" points="${known.map(({ i, value }) => point(i, value / 100)).join(" ")}"/>` : ""}${known.map(({ i, value }) => { const [cx, cy] = point(i, value / 100).split(","); return html`<circle class="atlas-vertex" cx="${cx}" cy="${cy}" r="3"/>`; })}${scores.map((_, i) => { const [x, y] = point(i, 1.4).split(","); return html`<text x="${x}" y="${Number(y) + 4}" text-anchor="middle">${facetLabels[i]}</text>`; })}</svg>`;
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
  dialog.innerHTML = html`<header class="modal-header"><h2 class="modal-title">Repertoire atlas</h2><button type="button" class="btn icon" data-close aria-label="Close">×</button></header><div class="lineage-body"></div>`;
  let cancelCalculation = () => {};
  let stopImprint = () => {};
  let scopeMode = "all";
  dialog.addEventListener("close", () => { cancelCalculation(); stopImprint(); }, { once: true });
  const close = openModal(dialog);
  dialog.querySelector("[data-close]").onclick = () => close();
  const body = dialog.querySelector(".lineage-body");
  const children = indexTree(build.nodes);
  const personal = !appState.sharedToken && !build.shared;
  const canScope = buildState.buildCurrentNodeId && buildState.buildCurrentNodeId !== root.id;
  body.innerHTML = html`<div class="atlas-identity"><h3>${build.name}</h3><span class="atlas-side"><i class="${build.color === "black" ? "is-black" : ""}"></i>${build.color === "black" ? "Black" : "White"}</span>${canScope ? html`<div class="seg atlas-scope" role="group" aria-label="Atlas scope"><button type="button" class="seg-btn is-active" data-atlas-scope="all" aria-pressed="true">Whole repertoire</button><button type="button" class="seg-btn" data-atlas-scope="branch" aria-pressed="false">Current position</button></div>` : ""}</div>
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
    const data = atlasAnalysis(scoped, build.color, (id) => masteryOf(buildState, id));
    // The imprint is read when painted, not when opened: the owner's colour is
    // its own read and can land while the Atlas is open.
    const imprint = () => atlasAnalysis(scoped, build.color, (id) => masteryOf(buildState, id)).score ?? "—";
    const moveCount = data.nodes.filter((node) => node.id !== scope).length;
    const content = body.querySelector("[data-atlas-content]");
    const render = (result, error = null) => {
      const pending = !result && !error;
      const profile = result || { score: null, facets: facetLabels.map((label) => ({ label, value: null, numerator: 0, denominator: 0, definition: error || "Calculating" })) };
      content.setAttribute("aria-busy", String(pending));
      content.innerHTML = html`<div class="atlas-portrait"><section class="atlas-index" aria-label="Atlas preparation index" title="${error || "Calibrated estimate of supported opponent plans and opening handover, based on move-content review of 38 studies. Consistency and Ease describe learning load. Unrecorded moves and author intent remain unknown; this is not engine strength."}"><span class="atlas-kicker" role="status">${pending ? "Calculating…" : error ? "Unavailable" : "Preparation"}</span><div class="atlas-index-number"><strong>${atlasScoreText(profile)}</strong><span>/ 100</span></div><div class="atlas-index-rule"><i style="--value:${profile.score ?? 0}%"></i></div></section>
      <div class="atlas-seal">${profileGlyph(profile.facets.map((facet) => facet.value))}</div>
      <section class="atlas-facets" aria-label="Preparation profile">${profile.facets.map((facet, i) => {
        const scan = facet.key === "replies" && onScanCoverage && !appState.sharedToken;
        const enabled = scan || (facet.nodeId && selectBuildNode);
        return html`<button type="button" class="atlas-facet" data-facet="${i}" title="${facet.definition}"${enabled ? "" : html` disabled`}>
          <span>${facet.label}</span><b>${percent(facet.value)}</b>
          <span class="atlas-facet-track"><i style="--value:${facet.value ?? 0}%;--delay:${i * 70}ms"></i></span>
        </button>`;
      })}</section></div>
      <section class="atlas-map" aria-label="Repertoire routes"><div class="atlas-section-head"><h4>Lineage</h4><span>${String(data.leaves.length).padStart(2, "0")} ${data.leaves.length === 1 ? "route" : "routes"}</span></div>${routeGlyph(data.nodes, scope, buildState.buildCurrentNodeId, null, { interactive: Boolean(selectBuildNode) })}</section>
      <footer class="atlas-foot"><span><b>${moveCount}</b> ${nounOf(moveCount, "move")}</span><span><b>${data.forks}</b> ${nounOf(data.forks, "fork")}</span><span><b>${data.deepest}</b> depth</span>${personal ? html`<span class="atlas-imprint" title="Personal training imprint"><span>Imprint</span><b>${imprint()}</b></span>` : ""}<span class="atlas-actions">${onScanCoverage && !appState.sharedToken ? html`<button type="button" class="btn sm" data-atlas-coverage>Scan coverage</button>` : ""}${onTrain && data.trainable > 0 && !appState.sharedToken ? html`<button type="button" class="btn sm primary" data-atlas-train>Train</button>` : ""}</span></footer>`;
      content.querySelector("[data-atlas-coverage]")?.addEventListener("click", () => {
        close();
        onScanCoverage({ scope: scopeMode === "branch" ? "branch" : "repertoire" });
      });
      for (const button of content.querySelectorAll("[data-facet]:enabled")) {
        button.addEventListener("click", () => {
          const facet = profile.facets[Number(button.dataset.facet)];
          if (facet.key === "replies") content.querySelector("[data-atlas-coverage]").click();
          else { close(); selectBuildNode(facet.nodeId); }
        });
      }
      content.querySelector("[data-atlas-train]")?.addEventListener("click", () => {
        close();
        onTrain({ branchNodeId: scopeMode === "branch" ? scope : null });
      });
    };
    render(null);
    if (personal) {
      stopImprint();
      stopImprint = onMasteryLanded(() => {
        const shown = dialog.open && content.querySelector(".atlas-imprint b");
        if (shown) shown.textContent = String(imprint());
      });
    }
    cancelCalculation = startAtlasPreparation({ nodes: build.nodes, myColor: build.color, rootNodeId: scope }, {
      onResult: (result) => { if (dialog.open) render(result); },
      onError: (error) => { if (dialog.open) render(null, `${error.message}. Reopen Atlas to retry.`); },
    });
  };
  if (selectBuildNode) {
    const activate = (target) => {
      const hit = target.closest?.(".route-hit[data-node-id]");
      if (!hit || !dialog.contains(hit)) return;
      close();
      selectBuildNode(hit.dataset.nodeId);
    };
    body.addEventListener("click", (event) => activate(event.target));
    body.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target.matches?.(".route-hit[data-node-id]")) {
        event.preventDefault();
        activate(event.target);
      }
    });
  }
  paint();
}
