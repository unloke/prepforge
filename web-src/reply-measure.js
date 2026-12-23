import { appState, buildState, notices } from "./core/state.js";
import { api, currentOwnerId, postJson } from "./core/api.js";
import { effectiveMaiaRating, maiaRatingKnown } from "./core/prefs.js";
import { MAX_PLAN_CHANGES } from "./generated/shared-constants.js";
import { classifySyncError } from "./sync-errors.js";
import { indexBuildNodes } from "./build-tree.js";
import { positionKey } from "./board/move-motion.js";
import { isHandheld } from "./engine/engine-ladder.js";
import { downloadState, refreshDownloads, subscribeDownloads } from "./engine/engine-downloads.js";
import { getSharedMaia3Provider, peekSharedMaia3Provider } from "./engine/maia3-provider.js";

// How often opponents play each prepared reply decides what Train teaches first
// and how well a move must be known. Generate records it; this fills it in for
// moves that were imported or added by hand, once Maia is on the device.

const BATCH = 12;
const SAVE_EVERY = 20 * BATCH; // positions: a long tree keeps what it has read so far
const RETRY_MS = 15000;

// The positions whose replies have no odds yet (`again`: every position with a
// reply), nearest the root first.
export function unmeasuredPositions(nodes, color, { skip = () => false, again = false } = {}) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const positions = new Map();
  for (const node of [...nodes].sort((a, b) => a.depth - b.depth)) {
    const parent = byId.get(node.parent_id);
    if (!parent || node.is_enabled === false || (!again && node.maia_probability != null) || skip(node.id)) continue;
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

// The strength to read a tree at: the player's own, unless the tree was read close
// to it. A rating that moves with every game must not read a whole library again.
const RATING_GAP = 200;
export function oddsRating(stored) {
  const own = effectiveMaiaRating();
  const near = stored != null && (!maiaRatingKnown() || Math.abs(stored - own) < RATING_GAP);
  return near ? stored : own;
}

const read = new Set(); // "rating:node id" Maia has answered and the server has seen
let running = false;
let failedProvider = null;
let watchingDownload = false;

// Reads the odds every active repertoire is missing, the open one first.
// `hasPending(repertoireId)`: edits not yet saved. `retry(ms)`: call this again later.
export async function fillReplyOdds({ hasPending, retry }) {
  if (running || !currentOwnerId()) return;
  const generation = appState.ownerGeneration;
  const idle = () => appState.ownerGeneration === generation && !document.hidden && !notices.isBusy();
  running = true;
  let done = false, delay = RETRY_MS;
  try {
    if (!idle()) return;
    const provider = await readyProvider();
    if (!provider && !isHandheld(navigator) && !watchingDownload) {
      watchingDownload = true;
      const stop = subscribeDownloads(() => {
        if (downloadState("maia").phase !== "ready") return;
        stop();
        retry();
      });
    }
    if (!provider || provider === failedProvider) { done = true; return; }
    const open = buildState.build?.repertoire_id;
    const { repertoires } = await api("/api/build/reply-odds");
    const due = repertoires.filter((rep) => rep.missing || oddsRating(rep.rating) !== rep.rating)
      .sort((a, b) => (b.id === open) - (a.id === open));
    for (const rep of due) {
      if (!await fillTree(rep, provider, idle, hasPending)) return;
      if (provider === failedProvider) break;
    }
    done = true;
  } catch (error) {
    const failure = classifySyncError(error);
    done = !failure.retriable || failure.pauseForAuth;
    delay = Math.max(RETRY_MS, failure.retryAfterMs || 0);
  } finally {
    running = false;
    // An edit, a job or a hidden tab interrupted it: carry on once that is over.
    if (!done) retry(delay);
  }
}

// False when something interrupted it.
async function fillTree(rep, provider, idle, hasPending) {
  const opened = buildState.build?.repertoire_id === rep.id ? buildState.build : null;
  const tree = opened || await api(`/api/build/load?repertoire_id=${encodeURIComponent(rep.id)}`);
  if (!opened) indexBuildNodes(tree.nodes);
  const { revision } = tree;
  const current = () => idle() && !hasPending(rep.id)
    && (!opened || (buildState.build === opened && opened.revision === revision));
  if (!current()) return false;
  const rating = oddsRating(rep.rating);
  const positions = unmeasuredPositions(tree.nodes, tree.color, {
    skip: (id) => read.has(`${rating}:${id}`), again: rating !== rep.rating,
  });
  let answers = [];
  for (let i = 0; i < positions.length; i += BATCH) {
    if (!current()) return false;
    const batch = positions.slice(i, i + BATCH);
    let reads;
    try {
      reads = await provider.batch("positionReadBatch", { fens: batch.map((p) => p.fen), rating });
    } catch {
      failedProvider = provider;
      return true;
    }
    batch.forEach(({ replies }, slot) => {
      const byMove = new Map(reads[slot]?.predictions.map((p) => [p.move_uci, p.probability]));
      for (const { id, uci } of replies) answers.push([id, byMove.get(uci)]);
    });
    if ((i + BATCH) % SAVE_EVERY && i + BATCH < positions.length) continue;
    if (!await save(rep, revision, rating, answers, current)) return false;
    answers = [];
  }
  return true;
}

// False when the tree moved on: those replies are read again for the new revision.
async function save(rep, revision, rating, answers, current) {
  const known = answers.filter(([, odds]) => odds !== undefined);
  for (let i = 0; i < known.length; i += MAX_PLAN_CHANGES) {
    if (!current()) return false;
    const probabilities = Object.fromEntries(known.slice(i, i + MAX_PLAN_CHANGES).map(([id, odds]) => [id, Math.min(1, odds)]));
    const { probabilities: saved } = await postJson("/api/build/reply-probabilities", {
      repertoire_id: rep.id, revision, rating, probabilities,
    });
    const nodes = buildState.build?.repertoire_id === rep.id ? buildState.build.nodes : [];
    // The server dropped the odds of the other strength; so does the open tree.
    if (rating !== rep.rating) for (const node of nodes) node.maia_probability = null;
    rep.rating = rating;
    for (const node of nodes) if (node.id in saved) node.maia_probability = saved[node.id];
    if (!current()) return false;
  }
  for (const [id] of answers) read.add(`${rating}:${id}`);
  return true;
}
