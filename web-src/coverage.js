import { positionOutcome } from "./chess-local.js";
import { Chess } from "chess.js";
import { prepKey as fenPosKey } from "./prep-match.js";

export const COVERAGE_ALGORITHM_VERSION = "coverage-first-gap-v5";
export const DEFAULT_MAX_DEPTH = 16;
export const DEFAULT_MAX_NODES = 200;
export const DEFAULT_MIN_REACH = 0.005;
const COVERAGE_MAIA_BATCH = 12;

export function buildWalk(nodes, scopeId = null) {
  const byId = new Map();
  const children = new Map();
  const byPosKey = new Map();
  let rootId = null;
  for (const node of nodes || []) {
    if (node.is_enabled === false) continue;
    if (byId.has(node.id)) throw new Error("Duplicate repertoire node");
    byId.set(node.id, node);
    if (node.depth === 0) {
      if (rootId !== null) throw new Error("Multiple repertoire roots");
      rootId = node.id;
    } else {
      if (!children.has(node.parent_id)) children.set(node.parent_id, []);
      children.get(node.parent_id).push(node);
    }
  }
  const seen = new Set();
  if (rootId !== null) {
    // Keep ancestors for the editor path, but only borrow moves inside the scan.
    const stack = [scopeId ?? rootId];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      const node = byId.get(id);
      if (!node) continue;
      seen.add(id);
      if (typeof node.fen === "string") {
        const pk = fenPosKey(node.fen);
        const list = byPosKey.get(pk);
        if (list) list.push(node); else byPosKey.set(pk, [node]);
      }
      const kids = children.get(id);
      if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i].id);
    }
  }
  return { rootId, byId, children, byPosKey, reachable: seen };
}

function abortError() {
  return new DOMException("Coverage stopped", "AbortError");
}

// Cancels this wait, not the shared provider. Late replies remain observed.
export function waitForCoverageRead(read, signal) {
  if (!signal) return Promise.resolve(read);
  if (signal.aborted) {
    Promise.resolve(read).catch(() => {});
    return Promise.reject(abortError());
  }
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(abortError()); };
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(read).then(
      (value) => { cleanup(); resolve(value); },
      (error) => { cleanup(); reject(error); },
    );
  });
}

function validateChild(parent, child, validatedEdges = null) {
  const edgeKey = validatedEdges ? `${parent.id}>${child.id}` : null;
  if (edgeKey && validatedEdges.has(edgeKey)) return;
  const chess = new Chess(parent.fen);
  const uci = String(child.uci || "");
  try {
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch (_) { throw new Error("Repertoire contains an illegal move"); }
  const expectedFen = chess.fen();
  const childFen = String(child.fen || "").trim();
  if (childFen !== expectedFen && new Chess(childFen).fen() !== expectedFen) {
    throw new Error("Repertoire move and position disagree");
  }
  if (edgeKey) validatedEdges.add(edgeKey);
}

function ownReplies(walk, nodeId, validatedEdges) {
  const node = walk.byId.get(nodeId);
  const at = (parent) => {
    const replies = (walk.children.get(parent.id) || []).filter(n => n.is_prepared === true);
    for (const reply of replies) validateChild(parent, reply, validatedEdges);
    return replies;
  };
  const direct = at(node);
  if (direct.length) return direct;
  for (const alt of walk.byPosKey.get(fenPosKey(node.fen)) || []) {
    if (alt.id === nodeId) continue;
    const replies = at(alt);
    if (replies.length) return replies;
  }
  return [];
}

function opponentChild(walk, node, uci) {
  const direct = (walk.children.get(node.id) || []).find((n) => n.uci === uci);
  if (direct) return { parent: node, child: direct, viaTransposition: false };
  if (!node?.fen || !walk.byPosKey) return null;
  for (const alt of walk.byPosKey.get(fenPosKey(node.fen)) || []) {
    if (alt.id === node.id) continue;
    const found = (walk.children.get(alt.id) || []).find((n) => n.uci === uci);
    if (found) return { parent: alt, child: found, viaTransposition: true };
  }
  return null;
}

function pathTo(walk, nodeId) {
  const path = [];
  const seen = new Set();
  let node = walk.byId.get(nodeId);
  while (node) {
    if (seen.has(node.id)) throw new Error("Repertoire contains a cycle");
    seen.add(node.id);
    if (node.uci) path.push(node);
    node = walk.byId.get(node.parent_id);
  }
  return path.reverse();
}

// Structural identity includes optimistic edits, not just the server revision.
// Mastery, comments and arrows do not change chess coverage.
export function coverageTreeKey(nodes) {
  return JSON.stringify((nodes || []).map((n) => [
    n.id, n.parent_id, n.uci, n.fen, n.is_enabled, n.is_prepared, n.is_mainline,
  ]));
}

export async function runCoverageScan({
  nodes, myColor, rating, provider, onProgress, signal, rootNodeId = null,
  maxDepth = DEFAULT_MAX_DEPTH, maxNodes = DEFAULT_MAX_NODES,
  minReach = DEFAULT_MIN_REACH, maxGaps = 50,
  // fenPosKey -> predictions[]. Maia's read of a position depends on the model
  // and rating alone, so a caller that scans the same tree again after an edit
  // passes the same map and only the positions new to it are inferred.
  predictions: predCache = new Map(),
  // Only Generate reuses these within its append-only plan. Edited trees
  // must validate every edge again, even when a node ID survives an edit.
  facts = null,
}) {
  const walk = buildWalk(nodes, rootNodeId);
  const root = walk.byId.get(rootNodeId ?? walk.rootId);
  if (!root) throw new Error("Repertoire has no enabled scan root");
  // Verify the scope is reachable, including every ancestor.
  let ancestor = root;
  const ancestors = new Set();
  while (ancestor.parent_id != null) {
    if (ancestors.has(ancestor.id)) throw new Error("Repertoire contains a cycle");
    ancestors.add(ancestor.id);
    ancestor = walk.byId.get(ancestor.parent_id);
    if (!ancestor) throw new Error("Scan root is in a disabled or disconnected branch");
  }

  const queue = [{ nodeId: root.id, reach: 1, ply: 0, transposed: false }];
  const enqueue = (nodeId, reach, ply, transposed = false) => {
    const existing = queue.find((q) => q.nodeId === nodeId && q.ply === ply);
    if (existing) {
      existing.reach += reach;
      existing.transposed = existing.transposed && transposed;
      return;
    }
    queue.push({ nodeId, reach, ply, transposed });
  };
  const gaps = [];
  const gapByPosMove = new Map();
  const reasons = new Set();
  let coveredMass = 0;
  let checkmatedMass = 0;
  function recordTerminal(outcome, mass) {
    if (!outcome) return false;
    if (outcome.winner && outcome.winner !== myColor) checkmatedMass += mass;
    else coveredMass += mass;
    return true;
  }
  let unknownMass = 0;
  let gapMass = 0;
  let scannedNodes = 0;
  const visitedDirect = new Set();
  const validatedEdges = facts?.edges ?? new Set();
  function position(fen) {
    const known = facts?.positions.get(fen);
    if (known) return known;
    const chess = new Chess(fen);
    const info = { terminal: positionOutcome(chess), side: chess.turn() === "w" ? "white" : "black" };
    facts?.positions.set(fen, info);
    return info;
  }
  const canBatch = typeof provider.batch === "function";

  const popBest = () => {
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].reach > queue[bestIdx].reach) bestIdx = i;
    return queue.splice(bestIdx, 1)[0];
  };

  function processOpponentPredictions(item, node, info, predictions) {
    const { nodeId, reach, ply, transposed } = item;
    const legal = info.legal ??= new Map(new Chess(node.fen).moves({ verbose: true }).map(m => [m.lan, m]));
    const probabilities = new Map();
    let total = 0;
    for (const p of predictions || []) {
      const prob = p.probability;
      if (!legal.has(p.move_uci) || probabilities.has(p.move_uci) ||
          typeof prob !== "number" || !Number.isFinite(prob) || prob < 0 || prob > 1) {
        throw new Error("Maia returned an invalid probability distribution");
      }
      probabilities.set(p.move_uci, prob);
      total += prob;
    }
    if (total > 1.00001) throw new Error("Maia probabilities exceed 100%");
    // Tiny floating-point excess is normalized; missing probability is unknown.
    const scale = total > 1 ? 1 / total : 1;
    unknownMass += reach * Math.max(0, 1 - total);
    if (total < 0.99999) reasons.add("model-mass");
    const posKey = fenPosKey(node.fen);
    const path = pathTo(walk, nodeId);
    for (const [uci, rawProb] of probabilities) {
      const prob = rawProb * scale;
      if (!prob) continue;
      const found = opponentChild(walk, node, uci);
      const child = found?.child || null;
      if (child) validateChild(found.parent, child, validatedEdges);
      const impact = reach * prob;
      // The played edge determines the clocks, even for a transposed child.
      if (recordTerminal(position(legal.get(uci).after).terminal, impact)) continue;
      if (!child || !ownReplies(walk, child.id, validatedEdges).length) {
        gapMass += impact;
        const posMoveKey = `${posKey}:${uci}`;
        const existingGap = gapByPosMove.get(posMoveKey);
        if (existingGap) {
          existingGap.reach += reach;
          existingGap.impact += impact;
        } else {
          const gapId = `${nodeId}:${uci}`;
          const gap = {
            gapId, nodeId, scopeId: rootNodeId, fen: node.fen, depth: node.depth || 0,
            existingOpponentNodeId: child?.id ?? null,
            kind: child ? "missing_reply" : "missing_branch",
            reach, prob, impact, moveUci: uci, moveSan: legal.get(uci).san,
            pathUcis: path.map((n) => n.uci), pathSans: path.map((n) => n.san || n.uci),
          };
          gapByPosMove.set(posMoveKey, gap);
          gaps.push(gap);
        }
      } else {
        enqueue(child.id, impact, ply + 1, transposed || found.viaTransposition);
      }
    }
    scannedNodes += 1;
    onProgress?.({ scanned: scannedNodes, max: maxNodes });
  }

  while (queue.length) {
    if (signal?.aborted) throw abortError();
    const pendingBatch = [];
    const batchTarget = canBatch ? Math.min(COVERAGE_MAIA_BATCH, Math.max(1, maxNodes - scannedNodes)) : 1;

    while (queue.length && pendingBatch.length < batchTarget) {
      if (signal?.aborted) throw abortError();
      const item = popBest();
      const { nodeId, reach, ply, transposed } = item;
      if (!transposed) {
        if (visitedDirect.has(nodeId)) throw new Error("Repertoire contains repeated or cyclic branches");
        visitedDirect.add(nodeId);
      }
      const node = walk.byId.get(nodeId);
      const info = position(node.fen);
      if (recordTerminal(info.terminal, reach)) continue;
      if (ply >= maxDepth) {
        coveredMass += reach;
        continue;
      }
      if (reach < minReach) {
        unknownMass += reach;
        reasons.add("reach");
        continue;
      }
      if (info.side === myColor) {
        const replies = ownReplies(walk, nodeId, validatedEdges);
        if (replies.length) {
          const main = replies.find(reply => reply.is_mainline);
          const share = reach / (replies.length + Number(!!main));
          for (const reply of replies) {
            enqueue(reply.id, reply === main ? 2 * share : share, ply + 1, transposed || reply.parent_id !== nodeId);
          }
        } else {
          unknownMass += reach;
          reasons.add("no-own-policy");
        }
        continue;
      }
      if (scannedNodes + pendingBatch.length >= maxNodes) {
        unknownMass += reach;
        reasons.add("nodes");
        continue;
      }
      const pk = fenPosKey(node.fen);
      pendingBatch.push({ item, node, info, pk });
    }

    // Freeze the frontier before expanding even cached positions so a warm
    // scan spends the same node budget on the same branches as a cold scan.
    const missing = new Map();
    for (const { pk, node } of pendingBatch) {
      if (!predCache.has(pk)) missing.set(pk, node.fen);
    }
    const fens = [...missing.values()];
    if (fens.length > 1) {
      const reads = await waitForCoverageRead(provider.batch("positionReadBatch", { fens, rating }), signal);
      if (!Array.isArray(reads) || reads.length !== fens.length) throw new Error("Incomplete Maia batch");
      let i = 0;
      for (const pk of missing.keys()) missing.set(pk, reads[i++]?.predictions);
    } else if (fens.length) {
      const predictions = await waitForCoverageRead(provider.predictions({ fen: fens[0], rating }), signal);
      missing.set(missing.keys().next().value, predictions);
    }
    for (const { item, node, info, pk } of pendingBatch) {
      if (signal?.aborted) throw abortError();
      const predictions = missing.has(pk) ? missing.get(pk) : predCache.get(pk);
      if (!Array.isArray(predictions)) throw new Error("Missing Maia predictions");
      processOpponentPredictions(item, node, info, predictions);
      if (missing.has(pk)) predCache.set(pk, predictions);
    }
  }
  gaps.sort((a, b) => b.impact - a.impact ||
    Number(b.kind === "missing_reply") - Number(a.kind === "missing_reply") ||
    a.depth - b.depth || a.gapId.localeCompare(b.gapId));
  return {
    algorithmVersion: COVERAGE_ALGORITHM_VERSION,
    ownPolicy: "prepared-weighted", rootNodeId: root.id, maxDepth,
    coverage: coveredMass, coveredMass, checkmatedMass, gapMass, unknownMass, scannedNodes,
    truncated: unknownMass > 0.00001, stopReasons: [...reasons],
    totalGapCount: gaps.length, omittedGapCount: Math.max(0, gaps.length - maxGaps),
    gaps: gaps.slice(0, maxGaps),
  };
}
