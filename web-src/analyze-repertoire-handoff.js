// Analyze → Build: write a line of the reviewed game into a repertoire.
//
// The line is the path from the standard start to the position being looked at
// (or the mainline's opening when nothing is picked). Where the target tree
// already plays a different move of yours at your own turn, writing the line
// would put a second move of yours beside it, so that is asked before anything
// is written — the same rule Scout's prep writer follows.

import { ownMoveDivergence, bestCoveringRepertoireId, divergenceNote, sameDivergence } from "./scout-prep-divergence.js";
import { repertoireChildLookup, lineCoverage } from "./scout.js";
import { resolveBuildId } from "./build-ops.js";

const STANDARD_PLACEMENT = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

// "1. e4 c5 2. Nf3 d6" — the line always starts at the initial position, so
// white's odd plies open a numbered pair and black's answer follows bare.
export function formatLineLabel(sans) {
  return (sans || []).map((san, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ${san}` : san)).join(" ");
}

function mainlineChild(node) {
  return (node?.children || []).find((child) => child.isMainline) || node?.children?.[0] || null;
}

function pathFromRoot(node) {
  const moves = [];
  for (let current = node; current && current.parent; current = current.parent) {
    moves.unshift({ uci: current.uci, san: current.san });
  }
  return moves;
}

/**
 * The line to save: the root-to-current path, or the mainline to `targetPly`,
 * or (at the root, nothing picked) the opening of the mainline. Null when there
 * is nothing to save or the game does not start from the standard position (a
 * custom start's moves cannot be written into a repertoire's tree).
 */
export function extractAnalysisLine(analysisState, { targetPly = null, fallbackPlies = 16 } = {}) {
  const tree = analysisState?.analysisTree;
  const root = tree?.root || tree?.byId?.get("root");
  if (!root) return null;
  const startFen = root.fenAfter || "";
  if (String(startFen).split(" ")[0] !== STANDARD_PLACEMENT) return null;
  let moves = [];
  if (targetPly != null) {
    let current = root;
    while (current && current.ply < targetPly) {
      const next = mainlineChild(current);
      if (!next) break;
      moves.push({ uci: next.uci, san: next.san });
      current = next;
    }
  } else {
    const current = tree?.byId?.get(analysisState?.analysisCurrentNodeId || "root") || root;
    if ((current.ply || 0) === 0) {
      let node = root;
      while (moves.length < fallbackPlies) {
        const next = mainlineChild(node);
        if (!next) break;
        moves.push({ uci: next.uci, san: next.san });
        node = next;
      }
    } else {
      moves = pathFromRoot(current);
    }
  }
  moves = moves.filter((move) => move.uci);
  if (!moves.length) return null;
  const sans = moves.map((move) => move.san || move.uci);
  return { ucis: moves.map((move) => move.uci), sans, label: formatLineLabel(sans) };
}

/**
 * Ask which repertoire the line goes into (or whether a new one is made), then
 * write the part of it the tree lacks and open Build at its end. Resolves true
 * when something was written or the line was already there, false/null when
 * cancelled or impossible.
 */
export async function saveAnalysisLineToRepertoire({ line, preferredRepId = null, selfSide = null, pgn = "", deps }) {
  const {
    api, showInputModal, createRepertoirePrompt, editRepertoire, defaultRepertoireNameFromPgn,
    boardAfterMove, buildProvisionalNode, hardFlushBuild, selectBuildNode,
    queueBuildAdd, getBuildState, switchView, setStatus, setStatusError,
  } = deps;
  if (!line?.ucis?.length) return null;

  let reps = [];
  try {
    const payload = await api("/api/repertoires");
    reps = (payload?.repertoires || []).filter((rep) => rep.is_active !== false);
  } catch (error) {
    setStatusError(error.message);
    return null;
  }
  if (selfSide === "white" || selfSide === "black") {
    const own = reps.filter((rep) => rep.color === selfSide);
    if (own.length) reps = own;
  }

  // The repertoire already following this line furthest is the likely target.
  // The slim trees read is the same one Scout makes; without it there is simply
  // no pre-pick.
  let bestId = null;
  let treeById = new Map();
  try {
    const trees = (await api("/api/scout/trees"))?.repertoires;
    if (Array.isArray(trees)) {
      treeById = new Map(trees.map((tree) => [String(tree.id), tree]));
      const lookups = reps.map((rep) => ({ rep, lookup: treeById.has(String(rep.id)) ? repertoireChildLookup(treeById.get(String(rep.id)).nodes || []) : null }))
        .filter((entry) => entry.lookup);
      bestId = bestCoveringRepertoireId(reps, lookups, [line]);
    }
  } catch { /* no pre-pick */ }

  const options = [
    ...reps.map((rep) => ({ value: rep.id, label: `${rep.name} (${rep.color})` })),
    { value: "__new__", label: "Create new repertoire…" },
  ];
  const preferredValid = preferredRepId && reps.some((rep) => String(rep.id) === String(preferredRepId));
  const picked = await showInputModal({
    title: "Add line to repertoire",
    okLabel: "Add",
    fields: [
      { type: "note", name: "preview", label: line.label },
      { name: "repertoire", label: "Target repertoire", type: "select",
        default: preferredValid ? preferredRepId : bestId || reps[0]?.id || "__new__", options },
    ],
  });
  if (!picked?.repertoire) return null;

  let repId = picked.repertoire;
  if (repId === "__new__") {
    const created = await createRepertoirePrompt({
      title: "New repertoire",
      defaultName: defaultRepertoireNameFromPgn(pgn) || "From analysis",
      defaultColor: selfSide || "white",
      openAfter: false,
    });
    repId = created?.repertoire_id || null;
    if (!repId) return null;
  }

  const confirmAlternative = (divergence) => showInputModal({
    title: "Add as an alternative move?",
    okLabel: "Add as alternative",
    fields: [{ type: "note", name: "divergence", label: `This line ${divergenceNote(divergence)} as an alternative move.` }],
  });
  let confirmedDivergence = null;
  const preTree = treeById.get(String(repId));
  if (preTree && Array.isArray(preTree.nodes)) {
    const preRep = reps.find((entry) => String(entry.id) === String(repId));
    const preSide = preTree.color || preRep?.color || "white";
    const preDivergence = ownMoveDivergence(repertoireChildLookup(preTree.nodes), line.ucis, preSide);
    if (preDivergence) {
      if (!(await confirmAlternative(preDivergence))) return null;
      confirmedDivergence = preDivergence;
    }
  }

  await editRepertoire(repId);
  const build = getBuildState();
  if (!build || String(build.repertoire_id) !== String(repId) || !Array.isArray(build.nodes)) return null;
  const rep = reps.find((entry) => String(entry.id) === String(repId)) || { name: build.name, color: build.color };
  const side = build.color || rep.color || "white";

  const lookup = repertoireChildLookup(build.nodes);
  // The tree may have changed while the picker or earlier confirmation was open.
  const divergence = ownMoveDivergence(lookup, line.ucis, side);
  if (divergence && !sameDivergence(divergence, confirmedDivergence)) {
    if (!(await confirmAlternative(divergence))) return null;
  }

  const { covered, deepestNodeId } = lineCoverage(lookup, line.ucis);
  const remaining = line.ucis.slice(covered);
  const alreadyPresent = !remaining.length;
  let parentId = deepestNodeId;
  const byId = new Map(build.nodes.map((node) => [node.id, node]));
  let parent = byId.get(parentId);
  let lastNodeId = parentId;
  let complete = true;
  for (const uci of remaining) {
    const existing = build.nodes.find((node) => node.parent_id === parentId && node.uci === uci);
    if (existing) {
      parentId = existing.id;
      parent = existing;
      lastNodeId = parentId;
      continue;
    }
    if (!parent) { complete = false; break; }
    let after;
    try { after = await boardAfterMove(parent.fen, uci); } catch { complete = false; break; }
    const node = buildProvisionalNode(parent, uci, after);
    queueBuildAdd(node);
    if (!build.nodes.includes(node)) build.nodes.push(node);
    byId.set(node.id, node);
    parentId = node.id;
    parent = node;
    lastNodeId = node.id;
  }
  if (!complete) {
    setStatusError("Couldn't add the whole line");
    return null;
  }
  try {
    await hardFlushBuild();
  } catch (error) {
    setStatusError(error.message);
    return null;
  }
  await selectBuildNode(resolveBuildId(lastNodeId));
  switchView("build");
  const name = build.name || rep.name || "repertoire";
  if (alreadyPresent) {
    setStatus(`Already in “${name}”`, { severity: "success" });
  } else {
    setStatus(`Added line to “${name}”`, { severity: "success" });
  }
  return true;
}
