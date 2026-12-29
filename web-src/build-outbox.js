// Build's slice of the durable outbox: queued edits in the order they were made
// (build-ops.js), the tmp -> real id map, and tombstones for settled edits. An
// edit is never changed once stored; a newer one that replaces it settles it.

import { asArray, mergeById, tombstones } from "./outbox-state.js";

const opId = (op) => String(op?.id || "");

// What earlier releases stored: moves and deletes in two lists of their own.
function storedOps(slice) {
  if (!slice?.pending && !slice?.pendingDeletes) return asArray(slice?.ops);
  return [
    ...asArray(slice.pendingDeletes).map((entry) => ({
      id: `del-${entry.id}`, repertoire_id: entry.repertoire_id, do: "delete", node: entry.id })),
    ...asArray(slice.pending).map((entry) => ({
      id: entry.tempId, repertoire_id: entry.repertoire_id, do: "add",
      parent: entry.parentRef, uci: entry.uci, shown: entry.node })),
    ...asArray(slice.ops),
  ];
}

const settledIds = (settled) => (Array.isArray(settled) || !settled ? asArray(settled)
  : [...asArray(settled.adds), ...asArray(settled.deletes).map((id) => `del-${id}`)]);

function mergeBuildOutbox(stored, incoming, settled) {
  const done = tombstones(settledIds(stored?.settled), settledIds(incoming?.settled), settledIds(settled));
  const open = (ops) => ops.filter((op) => !done.has(opId(op)));
  return {
    ops: mergeById(open(storedOps(stored)), open(storedOps(incoming)), opId),
    // tmp -> real ids are additive facts: a later flush's mapping always wins.
    idMap: { ...(stored?.idMap || {}), ...(incoming?.idMap || {}) },
    settled: [...done],
  };
}

export const buildOutbox = { key: "build", merge: mergeBuildOutbox };
