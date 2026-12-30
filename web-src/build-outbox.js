// Build's slice of the durable outbox: queued edits in the order they were made
// (build-ops.js), the tmp -> real id map, and tombstones for settled edits. An
// edit is never changed once stored; a newer one that replaces it settles it.

import { asArray, mergeById, tombstones } from "./outbox-state.js";

const opId = (op) => String(op?.id || "");

function mergeBuildOutbox(stored, incoming, settled) {
  const done = tombstones(stored?.settled, incoming?.settled, settled);
  const open = (ops) => ops.filter((op) => !done.has(opId(op)));
  return {
    ops: mergeById(open(asArray(stored?.ops)), open(asArray(incoming?.ops)), opId),
    // tmp -> real ids are additive facts: a later flush's mapping always wins.
    idMap: { ...(stored?.idMap || {}), ...(incoming?.idMap || {}) },
    settled: [...done],
  };
}

export const buildOutbox = { key: "build", merge: mergeBuildOutbox };
