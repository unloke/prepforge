// Build's slice of the durable outbox: queued adds (identified by their
// tab-unique temp id), queued deletes (by node id), the tmp -> real id map,
// and tombstones for settled adds and deletes. Settling is ``{ adds, deletes }``.
// Rejected Build edits are reported once and dropped, so none are stored.

import { asArray, mergeById, tombstones } from "./outbox-state.js";

export function buildAddId(entry) {
  return String(entry?.tempId || "");
}

export function buildDeleteId(entry) {
  return String(entry?.id || "");
}

function mergeBuildOutbox(stored, incoming, settled) {
  const base = stored || {};
  const next = incoming || {};
  const adds = tombstones(base.settled?.adds, settled?.adds);
  const deletes = tombstones(base.settled?.deletes, settled?.deletes);
  const keepAdd = (entry) => !adds.has(buildAddId(entry));
  const keepDelete = (entry) => !deletes.has(buildDeleteId(entry));
  return {
    pending: mergeById(asArray(base.pending).filter(keepAdd), asArray(next.pending).filter(keepAdd), buildAddId),
    pendingDeletes: mergeById(
      asArray(base.pendingDeletes).filter(keepDelete),
      asArray(next.pendingDeletes).filter(keepDelete),
      buildDeleteId,
    ),
    // tmp -> real ids are additive facts: a later flush's mapping always wins.
    idMap: { ...(base.idMap || {}), ...(next.idMap || {}) },
    settled: { adds: [...adds], deletes: [...deletes] },
  };
}

export const buildOutbox = { key: "build", merge: mergeBuildOutbox };

// Parents before children, however the queue was assembled: a move whose
// parent is another queued move can only be sent once that parent has its real id.
export function orderPendingBuildAdds(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length <= 1) return list.slice();
  const pendingIds = new Set();
  for (const e of list) if (e?.tempId) pendingIds.add(e.tempId);
  const children = new Map();
  const ready = [];
  const inDegree = new Map();
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const p = e?.parentRef;
    if (p && p !== e.tempId && pendingIds.has(p)) {
      inDegree.set(i, 1);
      const arr = children.get(p);
      if (arr) arr.push(i); else children.set(p, [i]);
    } else {
      ready.push(i);
    }
  }
  const ordered = [];
  const emitted = new Set();
  for (let head = 0; head < ready.length; head++) {
    const idx = ready[head];
    const e = list[idx];
    ordered.push(e);
    emitted.add(idx);
    const kids = e?.tempId && children.get(e.tempId);
    if (kids) {
      for (const k of kids) {
        const rem = (inDegree.get(k) || 1) - 1;
        inDegree.set(k, rem);
        if (rem <= 0) ready.push(k);
      }
    }
  }
  if (ordered.length < list.length) {
    for (let i = 0; i < list.length; i++) if (!emitted.has(i)) ordered.push(list[i]);
  }
  return ordered;
}
