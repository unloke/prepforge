import { prepKey } from "./prep-match.js";
// Opponent-reply picker for Practice game. Pure: explorer rows / repertoire
// children / Maia policy + legal UCIs in, one UCI out. No DOM, no network.

export const EXPLORER_THIN_SAMPLE = 8;

// A failed Explorer read is not a thin sample: after 1.e4 the Lichess database
// has millions of games, so "sample too thin" for a 401 misreports why Maia is
// playing (UX walkthrough 2026-10-01 P0-2). Keep the failure kind instead.
export function explorerFailureKind(error) {
  if (!error) return "error";
  if (error.name === "ExplorerRateLimited") return "rate-limit";
  const message = String(error.message || "");
  if (/\b401\b/.test(message)) return "sign-in";
  if (/\blink\b|\blichess\b/i.test(message) && !/responded/i.test(message)) return "link";
  return "error";
}

export function unavailableExplorer(error) {
  return { totalGames: 0, moves: [], unavailable: explorerFailureKind(error) };
}

const UNAVAILABLE_NOTES = {
  "sign-in": "the explorer needs sign-in and a linked Lichess account",
  link: "the explorer needs a linked Lichess account",
  "rate-limit": "Lichess explorer is busy",
  error: "Lichess explorer unavailable",
};

// The " · …" suffix after "<source> played <san>" in the Play panel. The
// source already reads "Maia played …", so the note says only why.
export function replyReasonNote(reply) {
  const reason = reply && reply.reason;
  if (reason === "thin-sample") return " · explorer sample too thin here";
  if (reason === "explorer-unavailable") {
    const note = UNAVAILABLE_NOTES[reply.explorerUnavailable] || UNAVAILABLE_NOTES.error;
    return ` · ${note}`;
  }
  if (reason === "out-of-book") return " · out of book";
  return "";
}

function legalSet(legalUcis) {
  return new Set((legalUcis || []).map((uci) => String(uci).toLowerCase()));
}

function roll(rng) {
  const value = typeof rng === "function" ? rng() : Math.random();
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999, Math.max(0, value));
}

function pickWeighted(items, weightOf, rng) {
  const scored = [];
  let total = 0;
  for (const item of items || []) {
    const weight = Number(weightOf(item));
    if (!Number.isFinite(weight) || weight <= 0) continue;
    scored.push({ item, weight });
    total += weight;
  }
  if (!scored.length || total <= 0) return null;
  let cursor = roll(rng) * total;
  for (const row of scored) {
    cursor -= row.weight;
    if (cursor <= 0) return row.item;
  }
  return scored[scored.length - 1].item;
}

export function pickExplorerReply(explorer, legalUcis, rng = Math.random) {
  const legal = legalSet(legalUcis);
  const moves = ((explorer && explorer.moves) || []).filter((move) =>
    legal.has(String(move.uci || "").toLowerCase()),
  );
  const picked = pickWeighted(moves, (move) => Number(move.share) || Number(move.total) || 0, rng);
  return picked ? picked.uci : null;
}

export function pickMaiaReply(predictions, legalUcis, rng = Math.random) {
  const legal = legalSet(legalUcis);
  const moves = (predictions || []).filter((row) =>
    legal.has(String(row && row.move_uci ? row.move_uci : "").toLowerCase()),
  );
  const picked = pickWeighted(moves, (row) => Number(row.probability) || 0, rng);
  return picked ? picked.move_uci : null;
}

/**
 * Merge legal children from every active repertoire by UCI.
 *
 * The returned rows retain the source repertoire names/ids so the Play UI can
 * explain which preparation answered. Every deduplicated UCI is one equally
 * likely coverage candidate: a move appearing in several repertoires does not
 * gain extra tickets.
 */
export function mergeRepertoireReplies(children, legalUcis) {
  const legal = legalSet(legalUcis);
  const merged = new Map();
  for (const child of children || []) {
    const rawUci = typeof child === "string" ? child : child && child.uci;
    const uci = String(rawUci || "").toLowerCase();
    if (!uci || !legal.has(uci)) continue;
    const row = typeof child === "string" ? {} : child || {};
    const source = {
      id: row.repertoireId ?? row.repertoire_id ?? row.id ?? null,
      name: row.repertoireName ?? row.repertoire_name ?? row.name ?? null,
      color: row.color ?? null,
    };
    let item = merged.get(uci);
    if (!item) {
      item = { uci, weight: 1, repertoires: [] };
      merged.set(uci, item);
    }
    // A caller may pass more than one node from the same repertoire (for
    // example a transposition). Keep the source list readable and deterministic.
    const duplicate = item.repertoires.some(
      (rep) =>
        (rep.id && source.id && rep.id === source.id) ||
        (!rep.id && !source.id && rep.name && source.name && rep.name === source.name),
    );
    if (!duplicate) item.repertoires.push(source);
  }
  return [...merged.values()];
}

function pickRepertoireReplyDetail(children, legalUcis, rng = Math.random) {
  const merged = mergeRepertoireReplies(children, legalUcis);
  if (!merged.length) return null;
  const index = Math.min(merged.length - 1, Math.floor(roll(rng) * merged.length));
  return merged[index] || merged[0];
}

/**
 * Choose the opponent's next move.
 * book: "repertoire" | "explorer" | "maia"
 * Explorer below EXPLORER_THIN_SAMPLE games yields Maia; the session keeps that
 * handoff until takeback or restart.
 * My repertoire treats all active repertoires as one equally likely coverage
 * book. When the merged book has no legal reply, Explorer gets the next
 * chance; Maia is the final fallback when Explorer is thin/unavailable.
 */
export function pickOpponentReply({
  book = "maia",
  legalUcis = [],
  explorer = null,
  repertoireChildren = [],
  repertoireReplies = [],
  maiaPredictions = [],
  twinPredictions = [],
  rng = Math.random,
} = {}) {
  const maiaOrNone = (reason) => {
    const uci = pickMaiaReply(maiaPredictions, legalUcis, rng);
    if (uci) return { uci, source: "maia", reason: reason || null };
    return { uci: null, source: "none", reason: reason || "no-move" };
  };

  if (book === "twin") {
    const uci = pickMaiaReply(twinPredictions, legalUcis, rng);
    if (uci) return { uci, source: "twin", reason: null };
    return maiaOrNone(null);
  }

  if (book === "repertoire") {
    const detail = pickRepertoireReplyDetail(
      repertoireReplies.length ? repertoireReplies : repertoireChildren,
      legalUcis,
      rng,
    );
    if (detail) {
      const names = detail.repertoires.map((rep) => rep.name).filter(Boolean);
      const ids = detail.repertoires.map((rep) => rep.id).filter(Boolean);
      return {
        uci: detail.uci,
        source: "repertoire",
        reason: null,
        repertoireId: ids[0] || null,
        repertoireName: names[0] || null,
        repertoireNames: names,
      };
    }
    if (explorer && explorer.unavailable) {
      return { ...maiaOrNone("explorer-unavailable"), explorerUnavailable: explorer.unavailable };
    }
    const total = Number(explorer && explorer.totalGames) || 0;
    if (total >= EXPLORER_THIN_SAMPLE) {
      const uci = pickExplorerReply(explorer, legalUcis, rng);
      if (uci) return { uci, source: "explorer", reason: "out-of-book" };
    }
    return maiaOrNone("out-of-book");
  }

  if (book === "explorer") {
    if (explorer && explorer.unavailable) {
      return { ...maiaOrNone("explorer-unavailable"), explorerUnavailable: explorer.unavailable };
    }
    const total = Number(explorer && explorer.totalGames) || 0;
    if (total < EXPLORER_THIN_SAMPLE) return maiaOrNone("thin-sample");
    const uci = pickExplorerReply(explorer, legalUcis, rng);
    if (uci) return { uci, source: "explorer", reason: null };
    return maiaOrNone("no-legal-explorer-move");
  }

  return maiaOrNone(null);
}

/** After an opponent UCI is applied, decide whether the play session is over. */
function repeatedPosition(play, fen) {
  if (!play?.startFen || !(play.history?.length >= 8)) return false;
  const key = prepKey(fen);
  let visits = prepKey(play.startFen) === key ? 1 : 0;
  for (const ply of play.history) if (prepKey(ply.fenAfter) === key && ++visits === 3) return true;
  return false;
}

export function playPositionAfterReply(board, play) {
  const status = (board && board.status) || {};
  const mate = !!status.is_checkmate;
  if (mate || status.is_draw || status.is_stalemate || repeatedPosition(play, board.fen)) {
    return {
      terminal: true,
      active: false,
      legalMoves: [],
      banner: mate ? "Checkmate" : "Draw",
      // The side to move is the one mated.
      result: !mate ? "1/2-1/2" : String(board.fen || "").split(" ")[1] === "b" ? "1-0" : "0-1",
    };
  }
  return {
    terminal: false,
    active: true,
    legalMoves: (board && board.legal_moves) || [],
    banner: null,
  };
}
