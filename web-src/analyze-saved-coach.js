import { analysisState } from "./core/state.js";
import { sanLineFromUci, savedPvSan } from "./core/engine.js";
import { savedEvalUsable } from "./engine/stockfish-provider.js";
import { isReviewedMove } from "./analyze-orient.js";

// The saved full-game analysis move matching an exact (fen_before, played move, fen_after),
// or null. Lets the coach reuse Analyze's persisted verdict on a mainline ply instead of
// recomputing it. A free-exploration variation never matches (its fen/uci aren't on the saved
// mainline), so the coach still computes those live. Cheap linear scan — a game is well under
// a few hundred plies and this runs once per (debounced) position change.
function savedAnalysisMove(prevFen, uci, fen) {
  const analysis = analysisState.analysis;
  const moves = analysis && analysis.moves;
  if (!Array.isArray(moves) || !prevFen || !uci || !fen) return null;
  // Index lazily, memoised on the analysis object and rebuilt only when its `moves` array is
  // replaced (a new analysis run). Move objects are upgraded in place (markBrilliant) without
  // changing their fen/uci, so the index stays valid across those mutations. Keep first-match
  // semantics (a repeated position keeps its earliest ply) to mirror the old linear scan exactly.
  if (analysis._moveIndexSrc !== moves) {
    const index = new Map();
    for (const m of moves) {
      const key = `${m.fen_before}|${m.uci}|${m.fen_after}`;
      if (!index.has(key)) index.set(key, m);
    }
    analysis._moveIndex = index;
    analysis._moveIndexSrc = moves;
  }
  return analysis._moveIndex.get(`${prevFen}|${uci}|${fen}`) || null;
}

// The saved move for the position the coach is showing. On the analysed MAINLINE we know the
// exact `ply`, so we index straight into `moves[ply - 1]` — O(1), and immune to any future where
// a verdict stops being a pure function of the (fen_before, uci, fen_after) transition (today it
// is, so the fen-key path can't return a *wrong* verdict, but ply is the more direct, more
// robust lookup). We still verify the transition matches before trusting the index, then fall
// back to the fen-key scan for free-exploration variations (no ply) or any mismatch.
export function savedMainlineMove(ply, prevFen, uci, fen) {
  const moves = analysisState.analysis && analysisState.analysis.moves;
  if (Array.isArray(moves) && Number.isInteger(ply) && ply >= 1 && ply <= moves.length) {
    const m = moves[ply - 1];
    if (m && m.fen_before === prevFen && m.uci === uci && m.fen_after === fen) return m;
  }
  return savedAnalysisMove(prevFen, uci, fen);
}

export function savedPositionEvalRead(fen, depth) {
  const positionEvals = analysisState.analysis && analysisState.analysis.position_evals;
  const ev = positionEvals && positionEvals[fen];
  if (!ev || !savedEvalUsable(analysisState.analysis.engine)) return null;
  if (Number.isFinite(Number(ev.depth)) && Number(depth) > 0 && Number(ev.depth) < Number(depth)) return null;
  const pvUci = Array.isArray(ev.pv) ? ev.pv.slice() : [];
  const firstUci = ev.best_move_uci || pvUci[0] || null;
  if (!firstUci && ev.score_cp == null && ev.mate_in == null) return null;
  let pvSan = savedPvSan.get(ev);
  if (!pvSan) {
    pvSan = sanLineFromUci(fen, pvUci);
    savedPvSan.set(ev, pvSan);
  }
  return {
    fen,
    depth: ev.depth ?? depth ?? 0,
    lines: [
      {
        uci: firstUci,
        san: pvSan[0] || firstUci || "",
        cp: ev.score_cp ?? null,
        mate: ev.mate_in ?? null,
        pvUci,
        pvSan: pvSan.slice(),
      },
    ],
  };
}

// Grades whose better move is drawn on the Analyze board.
export const BETTER_ARROW_GRADES = new Set(["inaccuracy", "mistake", "blunder", "missed_win", "missed_tactic"]);

// The better move a saved analysis already names for an error the user made, so the
// arrow lands with the badge instead of waiting for the engine.
export function savedBetterMove(ctx, selfSide) {
  if (!ctx || !ctx.prevFen || !ctx.lastUci || !ctx.fen) return null;
  const mover = ctx.fen.split(" ")[1] === "b" ? "white" : "black";
  if (!isReviewedMove({ mover, selfSide, mainline: Number.isInteger(ctx.ply) })) return null;
  const saved = savedMainlineMove(ctx.ply, ctx.prevFen, ctx.lastUci, ctx.fen);
  if (!saved || !BETTER_ARROW_GRADES.has(String(saved.classification || "").toLowerCase())) return null;
  const ev = analysisState.analysis && analysisState.analysis.position_evals && analysisState.analysis.position_evals[ctx.prevFen];
  const best = ev && (ev.best_move_uci || (Array.isArray(ev.pv) ? ev.pv[0] : null));
  return best && best !== ctx.lastUci ? best : null;
}

// The saved whole-game verdict on the move the coach is reading, when it has one.
export function savedCoachQuality(ctx) {
  if (!ctx || !ctx.prevFen || !ctx.lastUci) return null;
  const saved = savedMainlineMove(ctx.ply, ctx.prevFen, ctx.lastUci, ctx.fen);
  return saved ? saved.classification || null : null;
}

// The game phase at the position on the board; a game that reached the endgame stays there.
export function monotonicPhaseForCurrentNode(gamePhaseFn) {
  const tree = analysisState.analysisTree;
  const nodeId = analysisState.analysisCurrentNodeId;
  if (!tree?.byId || !nodeId || typeof gamePhaseFn !== "function") return null;
  const order = ["opening", "middlegame", "endgame"];
  const chain = [];
  let cur = tree.byId.get(nodeId);
  while (cur) {
    chain.push(cur);
    cur = cur.parentId ? tree.byId.get(cur.parentId) : null;
  }
  let at = 0;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const f = chain[i].fenAfter;
    if (!f) continue;
    const idx = order.indexOf(gamePhaseFn(f));
    if (idx > at) at = idx;
  }
  return order[at];
}
