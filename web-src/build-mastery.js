// The owner's per-node mastery over the open Build tree. It is Train's read
// (GET /api/train/mastery), kept beside the tree payload instead of inside it:
// the tree is the same for everyone who can open it, the colour is the owner's
// training progress. Shared and linked trees carry none.
import { buildRole } from "./share-roles.js";

// A move Train drills: one of ours, on a line with no disabled move above it.
function trainable(buildState, nodeId) {
  const byId = buildState.buildNodeById;
  let node = byId.get(nodeId);
  if (!node?.parent_id || node.move_side !== buildState.build.color) return false;
  for (; node; node = byId.get(node.parent_id)) if (node.is_enabled === false) return false;
  return true;
}

// The mastery state of one node of the open tree, or null when uncoloured. The
// read lists practised moves only; any other trainable move is untrained.
export function masteryOf(buildState, nodeId) {
  const held = buildState.buildMastery;
  if (!held || held.repertoireId !== buildState.build?.repertoire_id) return null;
  if (!trainable(buildState, nodeId)) return null;
  return held.byNode.get(nodeId) || "untrained";
}

// Whether a move is learned: mastered, also when its next review is due.
export function isLearned(buildState, nodeId) {
  return masteryOf(buildState, nodeId) === "mastered" || !!buildState.buildMastery?.solid.has(nodeId);
}

// Views beside the tree that read the colour (the Atlas) hear when new colour
// lands. Returns the unsubscribe.
const listeners = new Set();
export function onMasteryLanded(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// deps: api, appState, buildState, repaint() (called once new colour lands).
// refresh() asks for the colour of the tree buildState.build holds, at most one
// request at a time: a refresh during a request asks once more after it. Every
// re-read asks, even at the same revision: a finished Train session moves the
// colour without moving the tree.
export function createBuildMastery({ api, appState, buildState, repaint }) {
  let inflight = null;
  let again = false;

  const coloured = (build) => !!build && !appState.sharedToken && buildRole(build) === "owner";

  // A read the tree has moved past paints nothing: its colour is for an older
  // tree, and the read the move asked for is the one to keep.
  const behind = (reply, build) =>
    Number.isFinite(reply.revision) && Number.isFinite(build.revision) && reply.revision < build.revision;

  async function run() {
    do {
      again = false;
      const build = buildState.build;
      if (!coloured(build)) break;
      let reply;
      try {
        reply = await api(`/api/train/mastery?repertoire_id=${encodeURIComponent(build.repertoire_id)}`);
      } catch {
        // The tree stays as last coloured; a refresh asked meanwhile (another
        // tree, a newer revision) still goes out, and the next hydrate asks again.
        continue;
      }
      // The view moved on (another repertoire, or the account changed) while
      // this was in flight: its own refresh asks for its own colour.
      const now = buildState.build;
      if (!coloured(now) || now.repertoire_id !== reply.repertoire_id || behind(reply, now)) continue;
      const held = buildState.buildMastery;
      if (held?.repertoireId === reply.repertoire_id && held.revision > reply.revision) continue;
      const nextEntries = Object.entries(reply.mastery || {});
      const prevMap = held?.repertoireId === reply.repertoire_id ? held.byNode : null;
      const changed = !prevMap || prevMap.size !== nextEntries.length
        || nextEntries.some(([id, val]) => prevMap.get(id) !== val);
      buildState.buildMastery = {
        repertoireId: reply.repertoire_id,
        revision: reply.revision,
        byNode: new Map(nextEntries),
        solid: new Set(reply.solid),
      };
      if (changed) repaint();
      for (const listener of [...listeners]) listener();
    } while (again);
  }

  function refresh() {
    const build = buildState.build;
    if (!coloured(build)) {
      buildState.buildMastery = null;
      return Promise.resolve();
    }
    if (buildState.buildMastery && buildState.buildMastery.repertoireId !== build.repertoire_id) {
      buildState.buildMastery = null;
    }
    if (inflight) {
      again = true;
      return inflight;
    }
    inflight = run().finally(() => { inflight = null; });
    return inflight;
  }

  return { refresh };
}
