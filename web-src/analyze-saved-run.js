// Running Analyze again on a game the library already reviewed.
//
// `prepare` names the game's latest saved review (engine, depth, whether Maia ran).
// When that review may cover this run, its per-position Stockfish reads are fetched
// and handed to the whole-game pass, which takes each one instead of searching it.
// Grading, Maia and the save still run, so the new review uses today's classifier on
// the same reads.
//
// Each read is judged on its own: only one searched at least as deep as this run asks
// is taken (a review can hold shallower reads, and the latest review can change between
// `prepare` and this read). The reads go to the pass as a map of their own, not into
// the store's bounded cache, so a game longer than that cache keeps all of them. Each
// keeps its `engine`, so the save records the net that actually searched it.
//
// A review from either Stockfish net this app ships counts (savedEvalUsable). The
// extra GET of the saved review happens only on this path.

import { savedEvalUsable } from "./engine/stockfish-provider.js";

export function savedRunCovers(prep) {
  const saved = prep?.saved_analysis;
  return !!(saved && prep.game_id && savedEvalUsable(saved.engine) && Number(saved.depth) >= Number(prep.depth));
}

// The saved review's usable reads of this run's positions (fen -> eval), or null when
// there is no review to use or it cannot be read: the pass then searches as before.
export async function savedRunReads(prep, fetchJson, inMemory = null) {
  if (!savedRunCovers(prep)) return null;
  let saved = inMemory && inMemory.game_id === prep.game_id && inMemory.position_evals ? inMemory : null;
  if (!saved) {
    try {
      saved = await fetchJson(`/api/analyses/${encodeURIComponent(prep.game_id)}`);
    } catch {
      return null;
    }
  }
  const evals = saved?.position_evals || {};
  const reads = new Map();
  for (const fen of prep.positions || []) {
    const ev = evals[fen];
    if (!ev || !savedEvalUsable(ev.engine) || (ev.score_cp == null && ev.mate_in == null)) continue;
    if (!(Number(ev.depth) >= Number(prep.depth))) continue;
    reads.set(fen, { ...ev, pv: ev.pv || [] });
  }
  return reads.size ? reads : null;
}

// A single game can start before archive import. Batches already imported in
// order to show per-game status. Only saving waits for the game id.
export function startReviewArchive(prep, request, owner, current, post, fetchJson, analysis) {
  const savedReads = new Map();
  const archive = owner && request.mode === "single"
    ? post("/api/analyze/prepare", request).then(({ game_id, saved_analysis }) => {
      if (current()) Object.assign(prep, { game_id, saved_analysis });
    }).catch(error => error)
    : Promise.resolve();
  void archive.then(async () => {
    if (!prep.game_id || !current()) return;
    const reads = await savedRunReads(prep, fetchJson, analysis);
    if (current() && reads) for (const [fen, ev] of reads) savedReads.set(fen, ev);
  });
  return { archive, savedReads };
}
