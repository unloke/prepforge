// Every change to a repertoire tree is one edit in one queue, in the order the
// player made them (buildState.buildOps). An edit shows in the open tree at once,
// is kept on the device, and is sent when the player pauses (controllers/
// build-sync.js). The fields are the server's (services/build_edits.py):
//
//   { id, repertoire_id, do: "add" | "delete" | "note" | "draw" | "enable" | "mainline", ... }
//
// Three more stay here: ``shown``, the provisional node of an add; ``held``, a delete
// whose Undo card is open; and ``until``, when that card closes, for another tab that
// reads the edit from the device meanwhile.

import { buildState } from "./core/state.js";
import { positionKey } from "./board/move-motion.js";
import { OUTBOX_TAB_ID } from "./core/api.js";
import { getBuildTree, invalidateBuildTree } from "./build-tree.js";

let minted = 0;
const mintOpId = () => `op-${OUTBOX_TAB_ID}-${++minted}`;

// Resolve a possibly-stale `tmp-` id to its real id once a save has named it.
export function resolveBuildId(id) {
  return (id && buildState.buildIdMap[id]) || id;
}

export const buildOpMatchesRepertoire = (op, repertoireId) => String(op.repertoire_id) === String(repertoireId);

export const hasPendingBuildOpsFor = (repertoireId) =>
  buildState.buildOps.some((op) => buildOpMatchesRepertoire(op, repertoireId));

const targetOf = (op) => resolveBuildId(op.do === "add" ? op.parent : op.node);

// ---- The queue --------------------------------------------------------------

// Queue an edit of the open repertoire and show it. Returns the edit.
export function queueBuildOp(fields) {
  const op = { id: mintOpId(), repertoire_id: buildState.build.repertoire_id, ...fields };
  if (op.do === "note" || op.do === "draw") replaceUnsent(op);
  if (op.do === "add") releaseDeleteOf(op);
  buildState.buildOps.push(op);
  applyBuildOp(op);
  return op;
}

// Typing a note twice or drawing five arrows is one edit once it is sent: the newer
// one takes the unsent one's place, and keeps the text that one started from.
function replaceUnsent(op) {
  const older = buildState.buildOps.find((other) => other.do === op.do && !buildState.buildSending.has(other.id)
    && buildOpMatchesRepertoire(other, op.repertoire_id) && targetOf(other) === targetOf(op));
  if (!older) return;
  if (op.do === "note") op.was = older.was;
  dropBuildOps([older]);
}

// Playing a deleted move again keeps both: the old line goes, the new move stays.
function releaseDeleteOf(add) {
  const parent = resolveBuildId(add.parent);
  for (const [opId, nodes] of buildState.buildCuts) {
    const op = buildState.buildOps.find((other) => other.id === opId);
    if (op?.held && nodes[0].uci === add.uci && resolveBuildId(nodes[0].parent_id) === parent) buildState.buildUndoCard?.();
  }
}

// Take edits off the queue. ``buildState.buildSettled`` carries their ids to the
// durable outbox, so neither a reload nor another tab brings them back.
export function dropBuildOps(ops) {
  const ids = new Set(ops.map((op) => op.id));
  if (!ids.size) return;
  buildState.buildOps = buildState.buildOps.filter((op) => !ids.has(op.id));
  for (const id of ids) buildState.buildCuts.delete(id);
  buildState.buildSettled.push(...ids);
}

// The edits that can go out now. A delete still open to Undo waits, and so does
// anything under it: with the line gone nobody needs it.
export function readyBuildOps(now = Date.now()) {
  const waiting = (op) => op.held || op.until > now;
  const under = new Set(buildState.buildOps.filter(waiting)
    .flatMap((op) => [resolveBuildId(op.node), ...(buildState.buildCuts.get(op.id) || []).map((node) => node.id)]));
  return buildState.buildOps.filter((op) => !waiting(op) && !under.has(op.id) && !under.has(targetOf(op)));
}

// The Undo card of a delete closed: it goes out, or, when the server never heard of
// the move, the move and everything done under it are simply forgotten.
export function releaseBuildDelete(op) {
  delete op.held;
  delete op.until;
  const line = new Set((buildState.buildCuts.get(op.id) || []).map((node) => node.id));
  const add = buildState.buildOps.find((other) => other.id === op.node && !buildState.buildSending.has(other.id));
  if (add) dropBuildOps(buildState.buildOps.filter((other) => other === op || line.has(other.id) || line.has(targetOf(other))));
}

// Take back a delete that has not been sent. True when its line is in the tree again.
export function cancelBuildDelete(op) {
  if (!buildState.buildOps.includes(op) || buildState.buildSending.has(op.id)) return false;
  const nodes = buildState.buildCuts.get(op.id) || [];
  dropBuildOps([op]);
  if (!buildState.build || !buildOpMatchesRepertoire(op, buildState.build.repertoire_id)) return false;
  for (const node of nodes) insertNode(node);
  invalidateBuildTree(buildState.build);
  return true;
}

// What travels: ids the server knows, and none of the fields that stay here.
export function wireBuildOp({ id, do: kind, parent, node, uci, value, was, arrows, circles, on, alone }) {
  return { id, do: kind, parent: resolveBuildId(parent), node: resolveBuildId(node), uci, value, was, arrows, circles, on, alone };
}

// ---- The open tree ----------------------------------------------------------

// The open tree with the lines its queued deletes took out put back: what the server
// has, as far as this tab knows, for a change feed to be applied to.
export function uncutBuild(build) {
  const cut = [...buildState.buildCuts.values()].flat();
  return cut.length ? { ...build, nodes: [...build.nodes, ...cut] } : build;
}

// Show the queued edits again on a tree that was just read from the server.
export function reapplyBuildOps() {
  buildState.buildCuts.clear();
  for (const op of buildState.buildOps) {
    if (buildOpMatchesRepertoire(op, buildState.build.repertoire_id)) applyBuildOp(op);
  }
}

function applyBuildOp(op) {
  const node = buildState.buildNodeById.get(targetOf(op));
  if (!node) return;
  SHOW[op.do](op, node);
  invalidateBuildTree(buildState.build);
}

const SHOW = {
  add(op, parent) {
    const node = op.shown;
    if (!node || buildState.buildNodeById.has(node.id)) return;
    // The server may hold this move already: then its node is this one.
    const twin = buildState.build.nodes.find((child) => child.parent_id === parent.id && child.uci === node.uci);
    if (twin) {
      buildState.buildIdMap[node.id] = twin.id;
      return;
    }
    node.parent_id = parent.id;
    node.depth = (parent.depth || 0) + 1;
    buildState.build.nodes.push(node);
    buildState.buildNodeById.set(node.id, node);
  },
  delete(op, node) {
    const doomed = new Set();
    const stack = [node.id];
    while (stack.length) {
      const id = stack.pop();
      if (doomed.has(id)) continue;
      doomed.add(id);
      stack.push(...childrenOf(id).map((child) => child.id));
    }
    const { nodes } = buildState.build;
    buildState.buildCuts.set(op.id, [node, ...nodes.filter((n) => n !== node && doomed.has(n.id))]);
    buildState.build.nodes = nodes.filter((n) => !doomed.has(n.id));
    for (const id of doomed) buildState.buildNodeById.delete(id);
  },
  note(op, node) { node.comment = op.value; },
  draw(op, node) { Object.assign(node, { arrows: op.arrows, circles: op.circles }); },
  enable(op, node) {
    if (!op.on) {
      node.is_enabled = false;
      return;
    }
    const line = op.alone ? [] : lineUnder(node);
    // An earlier release switched a line off by marking every move of it.
    if (!line.some((n) => n.is_enabled)) for (const n of line) n.is_enabled = true;
    for (let n = node; n; n = buildState.buildNodeById.get(n.parent_id)) n.is_enabled = true;
  },
  mainline(op, node) {
    for (const child of childrenOf(node.parent_id)) child.is_mainline = child === node;
  },
};

const childrenOf = (id) => getBuildTree(buildState.build).children.get(id) || [];

function lineUnder(node) {
  const line = [];
  const stack = [node];
  while (stack.length) {
    const next = stack.pop();
    line.push(next);
    stack.push(...childrenOf(next.id));
  }
  return line;
}

function insertNode(node) {
  if (buildState.buildNodeById.has(node.id) || !buildState.buildNodeById.has(resolveBuildId(node.parent_id))) return;
  node.parent_id = resolveBuildId(node.parent_id);
  buildState.build.nodes.push(node);
  buildState.buildNodeById.set(node.id, node);
}

// Off itself, or under a move that is: Train, Analyze and Scout leave it out.
export function isBuildNodeOff(node) {
  for (let n = node; n; n = buildState.buildNodeById.get(n.parent_id)) if (n.is_enabled === false) return true;
  return false;
}

// Whether some line goes on from the node's position, whatever order of moves
// reached it. The positions are read once, at the first question.
export function continuedElsewhere(children) {
  let keys = null;
  const read = () => new Set([...children].flatMap(([id, moves]) => {
    const node = moves.some((move) => !isBuildNodeOff(move)) && buildState.buildNodeById.get(id);
    return node ? [positionKey(node.fen)] : [];
  }));
  return (node) => (keys ??= read()).has(positionKey(node.fen));
}
