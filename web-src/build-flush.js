// What a Build autosave sends and how its answer lands on the open tree.
//
// The open tree already shows its own edits, so a flush sends ``since`` (the
// revision that tree is at) and the server answers with only what changed after
// it: the written nodes, the removed ids, the id map and the new revision. That
// is about a kilobyte where the whole tree was megabytes on a big repertoire.
// A flush for a repertoire this tab is not showing asks for no tree at all.

import { buildState } from "./core/state.js";
import { applyBuildChanges } from "./build-live.js";
import { buildRole } from "./share-roles.js";
import { reloadOpenBuildTree } from "./build-entry.js";
import { uncutBuild } from "./build-ops.js";

// Past any real revision: the server answers with the revision and role only.
export const NO_TREE_SINCE = Number.MAX_SAFE_INTEGER;

// The ``since`` to send for a flush of this repertoire.
export function flushSince(repertoireId) {
  const build = buildState.build;
  if (!build || build.repertoire_id !== repertoireId || build.optimistic) return NO_TREE_SINCE;
  return Number.isInteger(build.revision) ? build.revision : NO_TREE_SINCE;
}

// Land a flush answer on the open tree: the delta is patched in; one the tree
// can't take (the log no longer reaches back, or this caller's role changed)
// re-reads the tree.
export async function applyFlushReply(reply, hydrate) {
  const build = buildState.build;
  if (!reply || !build) return;
  const selected = buildState.buildCurrentNodeId;
  if (reply.reset || (reply.role && reply.role !== buildRole(build))) {
    await reloadOpenBuildTree();
    return;
  }
  const { payload, selection } = applyBuildChanges(uncutBuild(build), reply, selected);
  // A selected unsynced move keeps its temp id: hydrate resolves it.
  await hydrate(payload, String(selected).startsWith("tmp-") ? selected : selection);
}
