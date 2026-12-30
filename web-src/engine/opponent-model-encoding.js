// Canonical 8-board history encoding & dataset extraction for the client Opponent Model.
// Matches Maia3-5M and better-maia policy input contracts (8x64 int8 canonical STM boards,
// 4352-move mirrored policy vocab, 4-field canonical position keys, pawn-file keys).
import { Chess } from "chess.js";
import { MOVE_TO_INDEX, INDEX_TO_MOVE, mirrorMove } from "./maia3-tokenizer.js";

export const HISTORY_LEN = 8;
export const NUM_SQUARES = 64;
export const BOARD_STRIDE = HISTORY_LEN * NUM_SQUARES; // 512 int8s per position
export const VOCAB_SIZE = INDEX_TO_MOVE.length; // 4352

const PIECE_ID = { p: 1, n: 2, b: 3, r: 4, q: 5, k: 6 };
const FILES = "abcdefgh";

function squareName(file, rank) {
  return FILES[file] + (rank + 1);
}

/** Encode a chess.js position into 64 int8 piece codes in side-to-move canonical frame (0=empty, 1..6=own, 7..12=opp). */
export function encodeBoardInt8(chess) {
  const black = chess.turn() === "b";
  const out = new Int8Array(NUM_SQUARES);
  for (let sq = 0; sq < NUM_SQUARES; sq++) {
    const piece = chess.get(squareName(sq % 8, sq >> 3));
    if (!piece) continue;
    const dst = black ? (sq ^ 56) : sq;
    const isOpp = black ? piece.color === "w" : piece.color === "b";
    out[dst] = PIECE_ID[piece.type] + (isOpp ? 6 : 0);
  }
  return out;
}

/** Pack up to 8 most-recent Int8Array(64) frames into Int8Array(512), left-padded with oldest frame. */
export function packHistory8(frames) {
  const n = frames.length;
  const out = new Int8Array(BOARD_STRIDE);
  if (!n) return out;
  const start = Math.max(0, n - HISTORY_LEN);
  const count = n - start;
  const pad = HISTORY_LEN - count;
  for (let h = 0; h < HISTORY_LEN; h++) {
    const src = frames[h < pad ? start : start + (h - pad)];
    out.set(src, h * NUM_SQUARES);
  }
  return out;
}

/** Shift a packed 8x64 board history forward by pushing one new 64-byte frame. */
export function pushBoardHistory8(parentPacked, nextBoardInt8) {
  const out = new Int8Array(BOARD_STRIDE);
  out.set(parentPacked.subarray(NUM_SQUARES), 0);
  out.set(nextBoardInt8, (HISTORY_LEN - 1) * NUM_SQUARES);
  return out;
}

/** 4-field canonical FEN key (ignoring halfmove/fullmove counters, normalizing non-legal EP to "-"). */
export function posKey(chess) {
  const parts = chess.fen().split(" ");
  const ep = parts[3] && parts[3] !== "-" && hasLegalEnPassant(chess) ? parts[3] : "-";
  return `${parts[0]} ${parts[1]} ${parts[2]} ${ep}`;
}

function hasLegalEnPassant(chess) {
  for (const mv of chess.moves({ verbose: true })) {
    if (mv.flags && mv.flags.includes("e")) return true;
  }
  return false;
}

/** Pawn-file structure key (side-to-move POV): 16 counts (own, opp pawns on files a..h). */
export function pawnFileKey(chess) {
  const me = chess.turn();
  const counts = new Uint8Array(16);
  for (let file = 0; file < 8; file++) {
    let own = 0;
    let opp = 0;
    for (let rank = 0; rank < 8; rank++) {
      const pc = chess.get(squareName(file, rank));
      if (pc && pc.type === "p") {
        if (pc.color === me) own += 1;
        else opp += 1;
      }
    }
    counts[file * 2] = own;
    counts[file * 2 + 1] = opp;
  }
  return counts.join(",");
}

/** Legal moves of `chess` returning parallel arrays { cols: Int32Array, ucis: string[] }. */
export function legalColsAndUcis(chess) {
  const black = chess.turn() === "b";
  const moves = chess.moves({ verbose: true });
  const ucis = new Array(moves.length);
  const cols = new Int32Array(moves.length);
  let n = 0;
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    const uci = mv.from + mv.to + (mv.promotion || "");
    const mUci = black ? mirrorMove(uci) : uci;
    const idx = MOVE_TO_INDEX.get(mUci);
    if (idx === undefined) continue;
    ucis[n] = uci;
    cols[n] = idx;
    n += 1;
  }
  return {
    ucis: n === ucis.length ? ucis : ucis.slice(0, n),
    cols: n === cols.length ? cols : cols.subarray(0, n),
  };
}

export function applyUciMove(chess, uci) {
  if (!uci || uci.length < 4) return null;
  try {
    return chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
  } catch {
    return null;
  }
}

/** Replay a UCI line from start position and return the last <=8 FENs (for 8-board Maia history). */
export function historyFensForLine(ucis) {
  const chess = new Chess();
  const fens = [chess.fen()];
  for (const uci of ucis || []) {
    if (!applyUciMove(chess, uci)) break;
    fens.push(chess.fen());
  }
  return fens.slice(-HISTORY_LEN);
}

/** Replay a UCI line from start position and return packed Int8Array(512) + final Chess instance. */
export function historyBoardsForLine(ucis) {
  const chess = new Chess();
  const frames = [encodeBoardInt8(chess)];
  for (const uci of ucis || []) {
    if (!applyUciMove(chess, uci)) break;
    frames.push(encodeBoardInt8(chess));
  }
  return { chess, boards: packHistory8(frames) };
}

/**
 * Extract training moves (all plies across both colours of the scouted opponent, chronological,
 * capped to latest `maxMoves` = 3200) and opening context rows (ply <= 24) for HPOS / Bayesian EMP.
 *
 * Games are expected in PrepForge Scout format: { color: "white"|"black", ucis: string[], rating, opponentRating?, datestamp? }.
 */
export function extractOpponentDataset(games, { maxMoves = 3200, openingPly = 24, speedFilter = "all", openingOnly = false, halfLifeDays = 90 } = {}) {
  const filtered = (games || [])
    .filter((g) => g?.ucis?.length && (g.color === "white" || g.color === "black"))
    .filter((g) => speedFilter === "all" || g.speed === speedFilter)
    // Chronological order (oldest -> newest) so truncation keeps the most recent M<=3200 moves.
    .slice()
    .sort((a, b) => (a.datestamp || 0) - (b.datestamp || 0));

  const ratings = filtered.map((g) => Number(g.rating)).filter((r) => Number.isFinite(r) && r > 0).sort((a, b) => a - b);
  const medianElo = ratings.length ? ratings[Math.floor(ratings.length / 2)] : 1500;
  const newestTs = filtered.reduce((m, g) => (g.datestamp > m ? g.datestamp : m), 0);
  const RECENCY_HALF_LIFE_MS = halfLifeDays * 86_400_000;

  const rawMoves = [];
  const openingRows = { white: [], black: [] };
  let estimatedTotalMoves = 0;

  for (const game of filtered) {
    const oppTurn = game.color === "white" ? "w" : "b";
    const oElo = Number.isFinite(Number(game.opponentRating)) && Number(game.opponentRating) > 0
      ? Number(game.opponentRating)
      : (Number.isFinite(Number(game.rating)) && Number(game.rating) > 0 ? Number(game.rating) : medianElo);
    const w = newestTs > 0 && game.datestamp > 0
      ? Math.pow(0.5, Math.max(0, newestTs - game.datestamp) / RECENCY_HALF_LIFE_MS)
      : 1;
    if (openingOnly) {
      estimatedTotalMoves += game.color === "white" ? Math.ceil(game.ucis.length / 2) : Math.floor(game.ucis.length / 2);
    }

    const chess = new Chess();
    const frames = [encodeBoardInt8(chess)];
    const prev = { w: null, b: null };
    const limit = openingOnly ? Math.min(game.ucis.length, openingPly + 1) : game.ucis.length;

    for (let ply = 0; ply < limit; ply++) {
      const uci = game.ucis[ply];
      const turn = chess.turn();
      const black = turn === "b";
      const mUci = black ? mirrorMove(uci) : uci;
      const playedId = MOVE_TO_INDEX.get(mUci);

      if (turn === oppTurn && playedId !== undefined) {
        const { cols } = legalColsAndUcis(chess);
        if (cols.length > 0 && cols.includes(playedId)) {
          const packed = packHistory8(frames);
          if (!openingOnly) rawMoves.push({ boards: packed, move: playedId, oppoElo: oElo, cols });
          if (ply <= openingPly) {
            openingRows[game.color].push({
              ply,
              key: posKey(chess),
              boards: packed,
              played: playedId,
              uci,
              line: game.ucis,
              cols,
              own: prev[turn],
              opp: prev[turn === "w" ? "b" : "w"],
              kpf: pawnFileKey(chess),
              w,
            });
          }
        }
      }

      if (!applyUciMove(chess, uci)) break;
      prev[turn] = mUci;
      frames.push(encodeBoardInt8(chess));
    }
  }

  if (openingOnly) {
    // No training tensors: callers that train (prepareTwin) must re-extract without openingOnly.
    return {
      openingOnly: true,
      n: Math.min(maxMoves, estimatedTotalMoves),
      totalMoves: estimatedTotalMoves,
      gameCount: filtered.length,
      medianElo,
      boards: new Int8Array(0),
      moves: new Int32Array(0),
      oppoElos: new Float32Array(0),
      legalIdx: new Int32Array(0),
      legalOff: new Int32Array(1),
      openingRows,
    };
  }

  const kept = rawMoves.length > maxMoves ? rawMoves.slice(rawMoves.length - maxMoves) : rawMoves;
  const n = kept.length;
  const boards = new Int8Array(n * BOARD_STRIDE);
  const moves = new Int32Array(n);
  const oppoElos = new Float32Array(n);
  let totalLegal = 0;
  for (let i = 0; i < n; i++) totalLegal += kept[i].cols.length;
  const legalIdx = new Int32Array(totalLegal);
  const legalOff = new Int32Array(n + 1);

  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const r = kept[i];
    boards.set(r.boards, i * BOARD_STRIDE);
    moves[i] = r.move;
    oppoElos[i] = r.oppoElo;
    legalOff[i] = cursor;
    legalIdx.set(r.cols, cursor);
    cursor += r.cols.length;
  }
  legalOff[n] = cursor;

  return {
    n,
    medianElo,
    gameCount: filtered.length,
    boards,
    moves,
    oppoElos,
    legalIdx,
    legalOff,
    openingRows,
  };
}
