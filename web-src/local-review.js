import { MAX_ANALYSIS_GAMES, MAX_PGN_CHARS } from "./generated/shared-constants.js";
import { parsePgn } from "./analyze-pgn.js";
import { liveGrade } from "./analyze-live-grades.js";
import { gradeByMaia, materialInvested, moverWinChanceAfter, sanityExclusion } from "./coach/features.js";

function splitGames(text) {
  if (text.length > MAX_PGN_CHARS) throw new Error("PGN is too large");
  const blocks = [];
  let start = 0, moves = false, finished = false, depth = 0;
  // Only a top-level result ends movetext. Keep trailing comments with it.
  const tokens = /^[ \t]*\[\w+[ \t]+"[^\r\n]*\]|\{[^}]*(?:\}|(?![\s\S]))|;[^\r\n]*|[()]|[^\s{}();]+/gm;
  for (const match of text.matchAll(tokens)) {
    const token = match[0].trim();
    if (/^[{;]/.test(token)) continue;
    if (token === "(") { depth++; continue; }
    if (token === ")") { depth = Math.max(0, depth - 1); continue; }
    if (depth) continue;
    const tag = token.startsWith("[");
    if (moves && (tag || finished)) {
      blocks.push(text.slice(start, match.index).trim());
      if (blocks.length >= MAX_ANALYSIS_GAMES) throw new Error("Review up to " + MAX_ANALYSIS_GAMES + " games at once");
      start = match.index;
      finished = moves = false;
    }
    if (!tag) {
      moves = true;
      finished = /(?:\*|1-0|0-1|1\/2-1\/2)$/.test(token);
    }
  }
  if (moves || text.slice(start).trim()) blocks.push(text.slice(start).trim());
  return blocks;
}

export function prepareLocalReview(text, mode, index, depth) {
  const blocks = splitGames(text);
  if (mode !== "multi" && blocks.length > 1) {
    throw Object.assign(new Error(blocks.length + " games in the PGN."), { status: 400 });
  }
  let selected;
  const games = blocks.map((pgn, i) => {
    const parsed = parsePgn(pgn);
    if (index === i) selected = parsed;
    return { index: i, white: parsed.headers?.White, black: parsed.headers?.Black,
      status: parsed.root?.children.length ? "local" : "failed", error: parsed.error };
  });
  if (!selected?.root?.children.length) throw new Error(selected?.error || "No moves to review");
  const moves = [];
  for (let n = selected.root.children[0]; n; n = n.children[0]) {
    moves.push({ ply: moves.length + 1, move_number: n.moveNumber, side: n.side, san: n.san, uci: n.uci,
      fen_before: n.fenBefore, fen_after: n.fenAfter,
      comment: (n.annotations || []).filter(t => /^[{;]/.test(t)).map(t => t.replace(/^[{;]|\}$/g, "").trim()).join(" ") });
  }
  return { pgn: blocks[index], game_id: null, depth, moves,
    positions: [...new Set([moves[0].fen_before, ...moves.map(m => m.fen_after)])],
    import_summary: { local: true, games, total_games: games.length, selected_index: index } };
}

const reasons = {
  best: "matched Stockfish first choice", excellent: "small win-chance loss",
  good: "acceptable win-chance loss", inaccuracy: "noticeable but recoverable drop",
  mistake: "large practical drop", blunder: "decisive practical drop",
};
const chance = (ev, side) => moverWinChanceAfter({ cp: ev.score_cp, mate: ev.mate_in }, side);
const points = value => Number.isFinite(value) ? value * 100 : null;

function grade(move, prev, before, after, read) {
  let code = liveGrade(move, before, after);
  let comment = reasons[code];
  if (read && (code === "best" || code === "excellent") && !sanityExclusion({
    fenBefore: move.fen_before, uci: move.uci, prevFenBefore: prev?.fen_before, prevUci: prev?.uci,
  })) {
    const winBeforeMover = chance(before, move.side) * 100;
    const winAfterMover = chance(after, move.side) * 100;
    const sacrifice = materialInvested(move.fen_before, move.uci, after.pv?.[0]);
    const upgrade = gradeByMaia({ brilliantCandidate: true, winBeforeMover, winAfterMover, sacrifice,
      onlyMoveGap: points(read.only_move_gap) }, {
      maiaHumanProb: read.human_probability, maiaWinAfter: read.win_chance_after,
      trapGap: read.trap_gap, twoMoveGap: points(read.two_move_gap),
    });
    if (upgrade) {
      code = upgrade;
      comment += " (" + code + ", Maia " + Math.round(read.human_probability * 100) +
        "%, trap " + read.trap_gap.toFixed(2) + ", sacrifice " + sacrifice + ")";
    }
  }
  return { classification: code, generated_comment: comment };
}

export function reviewGame(prep, evals, assessments, engine, rating) {
  const reads = new Map(assessments.map(a => [a.fen + ":" + a.uci, a]));
  const summary = {}, eval_graph = [], position_evals = {};
  for (const fen of prep.positions) {
    const ev = evals.get(fen);
    if (!ev || (ev.score_cp == null && ev.mate_in == null)) throw new Error("Incomplete engine analysis");
    position_evals[fen] = { ...ev, engine: ev.engine || engine };
  }
  const moves = prep.moves.map((move, i) => {
    const before = position_evals[move.fen_before], after = position_evals[move.fen_after];
    const result = grade(move, prep.moves[i - 1], before, after, reads.get(move.fen_before + ":" + move.uci));
    const { classification } = result;
    summary[classification] = (summary[classification] || 0) + 1;
    const { score_cp = null, mate_in = null } = after;
    const bounded_score_cp = mate_in == null ? Math.max(-1000, Math.min(1000, score_cp)) : Math.sign(mate_in) * 1000;
    eval_graph.push({ ply: move.ply, san: move.san, score_cp, mate_in, bounded_score_cp, classification });
    return { ...move, ...result, best_move_uci: before.best_move_uci ?? null, score_cp };
  });
  const depths = Object.values(position_evals).map(ev => ev.depth).filter(Number.isFinite);
  const shallow = depths.filter(d => d > 0 && d < prep.depth).length;
  const issues = [shallow && "partial-shallow", !reads.size && "no-maia"].filter(Boolean);
  const quality = { target_depth: prep.depth, actual_depth_min: depths.length ? Math.min(...depths) : null,
    actual_depth_max: depths.length ? Math.max(...depths) : null,
    actual_depth_avg: depths.length ? Math.round(depths.reduce((a,b) => a+b, 0) * 10 / depths.length) / 10 : null,
    shallow_positions: shallow, terminal_positions: depths.filter(d => d === 0).length,
    search: !depths.length ? "none" : shallow ? "partial-shallow" : "full",
    maia: { available: !!reads.size, model: reads.size ? "maia3" : null, rating },
    completeness: issues.join(",") || "complete", engine, classification_version: "classify-v1", explanation_version: "explain-v1" };
  return { game_id: prep.game_id, depth: prep.depth, engine, summary, quality, moves, eval_graph, position_evals };
}

export async function prepareReview(request, owner, depth, post, isAuthError) {
  const { pgn, mode, select_index: index } = request;
  if (owner && mode === "multi") {
    let batch;
    try {
      batch = await post("/api/analyze/prepare", request);
    } catch (error) {
      if (error.status || isAuthError(error)) throw error;
    }
    if (batch) {
      const local = prepareLocalReview(batch.pgn, "single", 0, depth);
      return { ...local, game_id: batch.game_id, saved_analysis: batch.saved_analysis, import_summary: batch.import_summary };
    }
  }
  return prepareLocalReview(pgn, mode, index, depth);
}
