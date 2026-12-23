import { appState, buildState, notices } from "./core/state.js";
import { currentOwnerId, postJson } from "./core/api.js";
import { effectiveMaiaRating } from "./core/prefs.js";
import { MAX_PLAN_CHANGES } from "./generated/shared-constants.js";
import { buildRole } from "./share-roles.js";
import { positionKey } from "./board/move-motion.js";
import { isHandheld } from "./engine/engine-ladder.js";
import { downloadState, refreshDownloads } from "./engine/engine-downloads.js";
import { getSharedMaia3Provider, peekSharedMaia3Provider } from "./engine/maia3-provider.js";

// How often opponents play each prepared reply decides what Train teaches first
// and how well a move must be known. Generate records it; this fills it in for
// moves that were imported or added by hand, once Maia is on the device.

const BATCH = 12;
const SAVE_EVERY = 20 * BATCH; // positions: a long tree keeps what it has read so far
const RETRY_MS = 15000;

// The positions whose replies have no odds yet, nearest the root first.
export function unmeasuredPositions(nodes, color, skip = new Set()) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const positions = new Map();
  for (const node of [...nodes].sort((a, b) => a.depth - b.depth)) {
    const parent = byId.get(node.parent_id);
    if (!parent || node.is_enabled === false || node.maia_probability != null || skip.has(node.id)) continue;
    if ((parent.fen.split(" ")[1] === "b" ? "black" : "white") === color) continue;
    const key = positionKey(parent.fen);
    if (!positions.has(key)) positions.set(key, { fen: parent.fen, replies: [] });
    positions.get(key).replies.push(node);
  }
  return [...positions.values()];
}

// Never downloads: a phone uses only a Maia it is already running, since loading
// one beside the board can exhaust its memory.
async function readyProvider() {
  if (peekSharedMaia3Provider()?.isAvailable()) return peekSharedMaia3Provider();
  if (isHandheld(navigator)) return null;
  await refreshDownloads();
  return downloadState("maia").phase === "ready" ? getSharedMaia3Provider() : null;
}

const read = new Set(); // node ids Maia has answered and the server has seen
let running = false;
let unavailable = false;

// `hasPending(repertoireId)`: edits not yet saved. `retry(ms)`: call this again later.
export async function fillReplyOdds({ hasPending, retry }) {
  const build = buildState.build;
  if (running || unavailable || !build || !currentOwnerId() || buildRole(build) !== "owner") return;
  const { revision, repertoire_id: repertoireId } = build;
  const generation = appState.ownerGeneration;
  const current = () => buildState.build === build && build.revision === revision
    && appState.ownerGeneration === generation && !document.hidden && !notices.isBusy()
    && !hasPending(repertoireId);
  const positions = unmeasuredPositions(build.nodes, build.color, read);
  if (!positions.length) return;
  running = true;
  let done = false;
  try {
    const provider = current() && await readyProvider();
    if (provider === null) { done = true; return; }
    const rating = effectiveMaiaRating();
    let answers = [];
    for (let i = 0; i < positions.length; i += BATCH) {
      if (!current()) return;
      const batch = positions.slice(i, i + BATCH);
      const reads = await provider.batch("positionReadBatch", { fens: batch.map((p) => p.fen), rating });
      batch.forEach(({ replies }, slot) => {
        const byMove = new Map(reads[slot]?.predictions.map((p) => [p.move_uci, p.probability]));
        for (const { id, uci } of replies) answers.push([id, byMove.get(uci)]);
      });
      if ((i + BATCH) % SAVE_EVERY && i + BATCH < positions.length) continue;
      if (!await save(repertoireId, revision, answers, current)) return;
      answers = [];
    }
    done = true;
  } catch {
    // The odds are a refinement, not something the user asked for.
    unavailable = true;
    done = true;
  } finally {
    running = false;
    // An edit, a job or a hidden tab interrupted it: carry on once that is over.
    if (!done) retry(RETRY_MS);
  }
}

// False when the tree moved on: those replies are read again for the new revision.
async function save(repertoireId, revision, answers, current) {
  const known = answers.filter(([, odds]) => odds !== undefined);
  for (let i = 0; i < known.length; i += MAX_PLAN_CHANGES) {
    if (!current()) return false;
    const probabilities = Object.fromEntries(known.slice(i, i + MAX_PLAN_CHANGES).map(([id, odds]) => [id, Math.min(1, odds)]));
    const { saved } = await postJson("/api/build/reply-probabilities", {
      repertoire_id: repertoireId, revision, probabilities,
    });
    if (!saved.length) return false;
    for (const id of saved) {
      const node = buildState.buildNodeById.get(id);
      if (node) node.maia_probability = probabilities[id];
    }
  }
  for (const [id] of answers) read.add(id);
  return true;
}
