// The running review, kept on this device while it runs: which game, and every position
// already searched. A tab the phone closed, a reload or a stopped engine loses nothing:
// the next visit to Analyze goes on with the game, and a review that was stopped starts
// from what it had when the same game is reviewed again.
//
// One slot per account, in the checkpoint store. A Web Lock marks the tab that is
// running it, so a second tab neither resumes the same review nor writes over it.
import { clearCheckpoint, evalMapFrom, loadCheckpoint, RUNNING_SLOT, saveCheckpoint } from "./analyze-checkpoint.js";
import { savedEvalUsable } from "./engine/stockfish-provider.js";

const WRITE_EVERY_MS = 1000;
// A review that keeps dying before it finishes one more position is not started a fourth time.
const MAX_STALLS = 2;
const lockName = (ownerId) => `prepforge-analysis:${ownerId || ""}`;

// Resolves to a release function, or null when another tab holds the slot.
function takeLock(ownerId) {
  const locks = globalThis.navigator?.locks;
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    locks.request(lockName(ownerId), { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);
      return new Promise((release) => resolve(release));
    }).catch(() => resolve(() => {}));
  });
}

const stallsOf = (record) => record.evals.length > (record.resumedAt ?? -1) ? 0 : (record.stalls || 0) + 1;

/** The review that was running when its page went away, or null. */
export async function interruptedRun(ownerId) {
  const record = await loadCheckpoint(RUNNING_SLOT, ownerId);
  if (!record?.running || !record.pgn || stallsOf(record) > MAX_STALLS) return null;
  const release = await takeLock(ownerId);
  release?.();
  return release ? record : null;
}

/**
 * Keep the review of `pgn` as it runs. `reads` holds what an earlier run of these
 * positions finished; `add` takes each new one; `end` says how the run went: "done"
 * empties the slot, "stopped" keeps the positions, "interrupted" also has the next
 * visit go on with it.
 */
export async function keepRun({ ownerId, pgn, mode = "single", depth, positions }) {
  const [release, earlier] = await Promise.all([takeLock(ownerId), loadCheckpoint(RUNNING_SLOT, ownerId)]);
  const reads = new Map();
  const wanted = new Set(positions);
  for (const [fen, ev] of evalMapFrom(earlier)) {
    if (wanted.has(fen) && savedEvalUsable(ev.engine) && ev.target >= depth) reads.set(fen, ev);
  }
  if (!release) return { reads, add() {}, async end() {} };
  const resumed = earlier?.running && earlier.pgn === pgn;
  const record = {
    gameId: RUNNING_SLOT, ownerId, requestId: crypto.randomUUID(), pgn, mode, running: true,
    evals: [...reads], resumedAt: resumed ? reads.size : -1, stalls: resumed ? stallsOf(earlier) : 0,
  };
  let timer = null, ended = false;
  let writing = Promise.resolve();
  const write = () => {
    clearTimeout(timer);
    timer = null;
    const snapshot = { ...record, evals: record.evals.slice(), savedAt: Date.now() };
    writing = writing.then(() => saveCheckpoint(snapshot));
    return writing;
  };
  // A phone may close a hidden tab without another word.
  const onHide = () => { if (timer) void write(); };
  globalThis.document?.addEventListener?.("visibilitychange", onHide);
  await write();
  return {
    reads,
    add(fen, ev, engine, target = depth) {
      if (ended || reads.get(fen)?.target >= target) return;
      reads.set(fen, { ...ev, target });
      record.evals.push([fen, {
        score_cp: ev.score_cp ?? null, mate_in: ev.mate_in ?? null, best_move_uci: ev.best_move_uci ?? null,
        pv: ev.pv || [], depth: ev.depth, nodes: ev.nodes ?? null, engine: ev.engine || engine,
        // A search that met its node budget first reports less than the depth it was asked for.
        target,
      }]);
      timer ??= setTimeout(write, WRITE_EVERY_MS);
    },
    async end(how) {
      if (ended) return;
      ended = true;
      globalThis.document?.removeEventListener?.("visibilitychange", onHide);
      clearTimeout(timer);
      record.running = how === "interrupted";
      if (how === "done") {
        await writing;
        await clearCheckpoint(RUNNING_SLOT, ownerId, record.requestId);
      } else await write();
      release();
    },
  };
}
