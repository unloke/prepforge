// Build's adapter on the durable outbox (outbox.js): sends the edit queue
// (build-ops.js) in order, one repertoire at a time, and lands the answer on the
// open tree. The server answers every edit by its id, so a refused one is told
// once and dropped without holding the others back.

import { appState, buildState } from "../core/state.js";
import { hooks } from "../core/hooks.js";
import { reportGivenUp } from "../core/problem-report.js";
import { currentOwnerId, keepaliveHeaders, setStatus, setStatusError } from "../core/api.js";
import { classifySyncError, describeSyncError } from "../sync-errors.js";
import { commitPendingUndos } from "../undo.js";
import { reloadOpenBuildTree, setBuildSync } from "../build-entry.js";
import { buildOpMatchesRepertoire, dropBuildOps, hasPendingBuildOpsFor, readyBuildOps, releaseBuildDelete, wireBuildOp } from "../build-ops.js";
import { scheduleReplyMeasure } from "../coverage-entry.js";
import { applyFlushReply, flushSince, NO_TREE_SINCE } from "../build-flush.js";
import { buildOutbox } from "../build-outbox.js";
import { postBuildWrite } from "../build-write.js";
import { MAX_BUILD_EDITS } from "../generated/shared-constants.js";
import { countOf } from "../plural.js";

// Set once the outbox attaches this domain.
let buildQueue, persistBuildOutbox;
// The Build session's hydrate and its load-generation check, handed in by the
// shell through createSyncController.
let captureBuildContext, hydrateBuild;
// How many edits go in one request. A request refused as a whole is sent again one
// edit at a time, so only the edit at fault is given up.
let batchSize = MAX_BUILD_EDITS;

export function bindBuildSession(build) {
  ({ captureBuildContext, hydrateBuild } = build);
}

const buildQueueState = {
  get timer() { return buildState.buildFlushTimer; },
  set timer(value) { buildState.buildFlushTimer = value; },
  get flushing() { return buildState.buildFlushing; },
  set flushing(value) { buildState.buildFlushing = value; },
  get retry() { return buildState.buildSyncRetry; },
  set retry(value) { buildState.buildSyncRetry = value; },
};

export const buildSync = {
  ...buildOutbox,
  idleMs: 2000,
  state: () => buildQueueState,
  hasWork: () => readyBuildOps().length > 0,
  pendingCount: () => buildState.buildOps.length,
  flush: flushBuildOps,
  snapshot: () => ({ ops: buildState.buildOps, idMap: buildState.buildIdMap, settled: buildState.buildSettled }),
  restore(stored) {
    const here = new Set(buildState.buildOps.map((op) => op.id));
    const back = stored.ops.filter((op) => !here.has(op.id));
    // The card that held a delete is gone, or open in another tab until ``until``.
    for (const op of back) delete op.held;
    buildState.buildOps = back.concat(buildState.buildOps);
    Object.assign(buildState.buildIdMap, stored.idMap);
    const waits = Math.max(0, ...back.map((op) => (op.until || 0) - Date.now()));
    if (waits) setTimeout(scheduleBuildFlush, waits);
    return buildState.buildOps.length;
  },
  attach({ queue, persist }) {
    buildQueue = queue;
    persistBuildOutbox = persist;
  },
};

export function syncBuildNow() {
  return buildQueue.flush();
}

// A deleted repertoire's queued edits go with it.
export function discardBuildOps(repertoireId) {
  dropBuildOps(buildState.buildOps.filter((op) => buildOpMatchesRepertoire(op, repertoireId)));
  return persistBuildOutbox();
}

export function scheduleBuildFlush() {
  buildQueue.schedule();
}

// Nothing left, or more to send: a delete whose Undo card is still open reads as
// unsaved without being sent.
function settleSyncState() {
  if (!buildState.buildOps.length) {
    setBuildSync("saved");
    scheduleReplyMeasure();
    return;
  }
  setBuildSync("dirty");
  if (readyBuildOps().length) scheduleBuildFlush();
}

async function flushBuildOps(durableCheckpoint, ownsQueue) {
  // The open tree first, then any other repertoire's queued edits, which save
  // without being shown. Edits stay in the queue until the server has them.
  const ready = readyBuildOps();
  const open = buildState.build?.repertoire_id;
  const repertoireId = (ready.find((op) => buildOpMatchesRepertoire(op, open)) || ready[0]).repertoire_id;
  const batch = ready.filter((op) => buildOpMatchesRepertoire(op, repertoireId)).slice(0, batchSize);
  const buildCurrent = captureBuildContext();
  const isCurrent = () => ownsQueue() && buildCurrent() && buildState.build?.repertoire_id === repertoireId;
  buildState.buildSending = new Set(batch.map((op) => op.id));
  setBuildSync("syncing");
  const since = flushSince(repertoireId);
  let saved = false;
  try {
    await durableCheckpoint;
    if (!ownsQueue()) return false;
    const reply = await postBuildWrite("/api/build/edits", { repertoire_id: repertoireId, since, ops: batch.map(wireBuildOp) });
    // Another account took over meanwhile: its queue is not this one's to change.
    if (!ownsQueue()) return false;
    saved = true;
    Object.assign(buildState.buildIdMap, reply.id_map);
    Object.assign(buildState.buildRevisions, reply.revisions);
    dropBuildOps(batch);
    buildQueue.resetRetry();
    batchSize = MAX_BUILD_EDITS;
    await persistBuildOutbox();
    if (!ownsQueue()) return false;
    const failed = [...reply.dropped, ...reply.rejected.map((entry) => entry.op)];
    if (isCurrent()) {
      // An edit that did not land still shows here: read the tree as it is. A
      // provisional move goes by itself.
      if (batch.some((op) => op.do !== "add" && failed.includes(op.id))) await reloadOpenBuildTree();
      else await applyFlushReply(reply, hydrateBuild);
    }
    if (!ownsQueue()) return false;
    if (reply.rejected.length) giveUp(reply.rejected, reply.rejected[0].message);
    else if (reply.dropped.length) {
      setStatus(`${countOf(reply.dropped.length, "edit")} not saved: line deleted elsewhere`, { severity: "warning" });
    }
    settleSyncState();
    return true;
  } catch (error) {
    if (!ownsQueue()) return false;
    if (saved) {
      // Only showing it failed. Never send it again or call it unsaved.
      setStatusError(`Edits saved. Reload the repertoire to refresh it: ${error.message}`);
      settleSyncState();
      return true;
    }
    return refusedOrLater(error, batch, isCurrent);
  } finally {
    if (ownsQueue()) buildState.buildSending = new Set();
  }
}

function giveUp(refused, message) {
  reportGivenUp("edit-refused", new Error(message), { count: refused.length });
  setStatusError(`${countOf(refused.length, "edit")} could not be saved: ${message}`);
}

async function refusedOrLater(error, batch, isCurrent) {
  const info = classifySyncError(error);
  if (info.retriable) {
    void persistBuildOutbox();
    setStatus(describeSyncError(info, { count: batch.length }));
    if (info.pauseForAuth) {
      // R-04: 401 needs a sign-in, not a backoff timer. Stop sending until
      // loadSignedInWorkspace re-arms the flush after sign-in.
      appState.syncPausedForAuth = true;
      setBuildSync("blocked");
      hooks.authRequired?.();
      return false;
    }
    setBuildSync("error");
    buildQueue.retry(info);
    return false;
  }
  // Lost edit rights, or the repertoire is gone: none of its edits can land.
  const all = info.kind === "forbidden" || info.status === 404;
  if (batch.length > 1 && !all) {
    batchSize = 1;
    settleSyncState();
    return false;
  }
  const refused = all ? buildState.buildOps.filter((op) => buildOpMatchesRepertoire(op, batch[0].repertoire_id)) : batch;
  dropBuildOps(refused);
  await persistBuildOutbox();
  giveUp(refused, error.message);
  if (isCurrent()) await reloadOpenBuildTree();
  settleSyncState();
  return false;
}

export async function settleBuildOutbox() {
  try {
    if (buildState.buildFlushing) await buildState.buildFlushing;
    if (readyBuildOps().length) await buildQueue.flush();
  } catch (_) {
    // the outbox retries on its own; the Library just shows server truth
  }
}

// Everything done to the open repertoire is on the server when this resolves, an
// open Undo card included: what follows (Export, Generate, Train) reads it there.
export async function hardFlushBuild() {
  commitPendingUndos();
  if (!buildState.build) return;
  const repId = buildState.build.repertoire_id;
  const ownerId = currentOwnerId();
  if (buildState.buildFlushing) await buildState.buildFlushing.catch(() => {});
  while (hasPendingBuildOpsFor(repId)) {
    if (ownerId !== currentOwnerId() || buildState.build?.repertoire_id !== repId) {
      throw new Error("Repertoire changed. Reopen it and try again.");
    }
    const ok = await buildQueue.flush();
    if (buildState.buildFlushing) await buildState.buildFlushing.catch(() => {});
    if (!ok && batchSize > 1) throw new Error("Moves not synced. Check your connection.");
  }
}

// The page is going away: everything queued goes in one last request per repertoire,
// deletes still open to Undo too. What does not arrive is on the device.
export function beaconFlushBuild() {
  commitPendingUndos();
  for (const op of buildState.buildOps) if (op.held) releaseBuildDelete(op);
  void persistBuildOutbox();
  for (const repertoireId of new Set(buildState.buildOps.map((op) => op.repertoire_id))) {
    const ops = buildState.buildOps.filter((op) => op.repertoire_id === repertoireId).slice(0, MAX_BUILD_EDITS);
    try {
      fetch("/api/build/edits", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: keepaliveHeaders(),
        body: JSON.stringify({ repertoire_id: repertoireId, since: NO_TREE_SINCE, ops: ops.map(wireBuildOp) }),
      }).catch(() => {});
    } catch (_) {
      /* best-effort */
    }
  }
}
