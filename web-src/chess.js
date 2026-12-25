// chess.js plus Chess960 castling, which it does not know. A position is
// Chess960 when a castling right belongs to a king or rook off its standard
// square; every other position runs on chess.js untouched. In a Chess960
// position castling is the king taking its own rook (c1b1), as Stockfish and the
// server write it, and the FEN is X-FEN: K/Q name the outermost rook on that side,
// a file letter one with another rook further out.
import { Chess as Standard } from "chess.js";

const KINGSIDE = 32, QUEENSIDE = 64, NULL_MOVE = 128;
const SIDES = [KINGSIDE, QUEENSIDE];
const HOME = { w: 112, b: 0 }; // 0x88 index of a1 and a8
const FILES = "abcdefgh";
const other = (color) => (color === "w" ? "b" : "w");
const expand = (rank) => rank.replace(/\d/g, (n) => ".".repeat(Number(n)));

// The rook file behind each castling right, or null when all are standard.
function castlingFiles(fen) {
  const [placement = "", , rights = "-"] = String(fen).trim().split(/\s+/);
  if (rights === "-") return null;
  const files = { w: {}, b: {} };
  let standard = true;
  for (const letter of rights) {
    const color = letter < "a" ? "w" : "b", name = letter.toLowerCase();
    const row = expand(color === "w" ? placement.slice(placement.lastIndexOf("/") + 1) : placement.split("/", 1)[0]);
    const king = row.indexOf(color === "w" ? "K" : "k"), rook = color === "w" ? "R" : "r";
    let file = name === "k" ? row.lastIndexOf(rook) : name === "q" ? row.indexOf(rook) : FILES.indexOf(name);
    const kingside = name === "k" || name !== "q" && file > king;
    if (king < 0 || row[file] !== rook || kingside !== file > king) file = -1;
    if (file >= 0) files[color][kingside ? KINGSIDE : QUEENSIDE] = file;
    if (king !== 4 || file !== (kingside ? 7 : 0)) standard = false;
  }
  return standard ? null : files;
}

export function isChess960(fen) {
  const files = castlingFiles(fen);
  return !!files && ["w", "b"].some((color) => SIDES.some((side) => side in files[color]));
}

export class Chess extends Standard {
  load(fen, options) {
    const files = castlingFiles(fen);
    if (!files) {
      this._rooks = null;
      super.load(fen, options);
      return;
    }
    const parts = fen.trim().split(/\s+/);
    parts[2] = ["w", "b"].map((color) => SIDES.filter((side) => side in files[color])
      .map((side) => (side === KINGSIDE ? "k" : "q")).join("")).map((letters, i) => (i ? letters : letters.toUpperCase())).join("") || "-";
    super.load(parts.join(" "), options);
    this._rooks = { w: {}, b: {} };
    for (const color of ["w", "b"]) for (const side of SIDES) this._rooks[color][side] = HOME[color] + files[color][side];
  }

  // A right on a non-standard king or rook is left in this position.
  get chess960() {
    return !!this._rooks && ["w", "b"].some((color) => SIDES.some((side) => this._castling[color] & side
      && (this._kings[color] !== HOME[color] + 4 || this._rooks[color][side] !== HOME[color] + (side === KINGSIDE ? 7 : 0))));
  }

  fen(options) {
    const fen = super.fen(options);
    if (!this.chess960) return fen;
    const parts = fen.split(" ");
    parts[2] = ["w", "b"].flatMap((color) => SIDES.filter((side) => this._castling[color] & side).map((side) => {
      const rook = this._rooks[color][side], step = side === KINGSIDE ? 1 : -1;
      let letter = side === KINGSIDE ? "k" : "q";
      for (let sq = rook + step; !(sq & 0x88); sq += step) {
        if (this._board[sq]?.type === "r" && this._board[sq].color === color) letter = FILES[rook & 7];
      }
      return color === "w" ? letter.toUpperCase() : letter;
    })).join("");
    return parts.join(" ");
  }

  _setCastling(w, b) {
    this._hash ^= this._castlingKey();
    this._castling = { w, b };
    this._hash ^= this._castlingKey();
  }

  _updateCastlingRights() {
    if (!this.chess960) return super._updateCastlingRights();
    const keep = (color) => SIDES.reduce((rights, side) => {
      const rook = this._board[this._rooks[color][side]];
      return this._kings[color] >= 0 && rook?.type === "r" && rook.color === color ? rights : rights & ~side;
    }, this._castling[color]);
    this._setCastling(keep("w"), keep("b"));
  }

  _moves(options = {}) {
    if (!this.chess960) return super._moves(options);
    const us = this._turn, rights = this._castling[us], king = this._kings[us];
    this._castling[us] = 0;
    const moves = super._moves(options);
    this._castling[us] = rights;
    const { piece, square } = options;
    if ((piece && piece !== "k") || (square && square !== FILES[king & 7] + (8 - (king >> 4)))) return moves;
    for (const side of SIDES) if (rights & side) {
      const move = this._castle(us, side);
      if (move) moves.push(move);
    }
    return moves;
  }

  _castle(us, side) {
    const king = this._kings[us], rook = this._rooks[us][side];
    const kingTo = HOME[us] + (side === KINGSIDE ? 6 : 2), rookTo = kingTo + (side === KINGSIDE ? -1 : 1);
    for (let sq = Math.min(king, rook, kingTo, rookTo); sq <= Math.max(king, rook, kingTo, rookTo); sq++) {
      if (sq !== king && sq !== rook && this._board[sq]) return null;
    }
    for (let sq = Math.min(king, kingTo); sq <= Math.max(king, kingTo); sq++) if (this._attacked(other(us), sq)) return null;
    const move = { color: us, from: king, to: rook, piece: "k", flags: side, kingTo, rookTo };
    // The rook may have been shielding the king along the back rank.
    this._makeMove(move);
    const safe = !this._isKingAttacked(us);
    this._undoMove();
    return safe ? move : null;
  }

  _makeMove(move) {
    if (move.kingTo === undefined) {
      if (move.flags & NULL_MOVE || !this.chess960) return super._makeMove(move);
      const before = { ...this._castling };
      super._makeMove(move);
      const left = (color) => (move.piece === "k" && move.color === color ? 0 : SIDES.reduce((rights, side) =>
        (move.from === this._rooks[color][side] || move.to === this._rooks[color][side] ? rights & ~side : rights), before[color]));
      return this._setCastling(left("w"), left("b"));
    }
    const { color, from, to, kingTo, rookTo } = move;
    this._push(move);
    this._place(color, [from, to], kingTo, rookTo);
    this._castling[color] = 0;
    this._epSquare = -1;
    this._halfMoves++;
    if (color === "b") this._moveNumber++;
    this._turn = other(color);
    this._hash = this._computeHash();
  }

  _undoMove() {
    const last = this._history.at(-1);
    if (last?.move.kingTo === undefined) return super._undoMove();
    const { move, kings, turn, castling, epSquare, halfMoves, moveNumber } = this._history.pop();
    this._place(move.color, [move.kingTo, move.rookTo], move.from, move.to);
    Object.assign(this, { _kings: kings, _turn: turn, _castling: castling, _epSquare: epSquare, _halfMoves: halfMoves, _moveNumber: moveNumber });
    this._hash = this._computeHash();
    return move;
  }

  _place(color, cleared, king, rook) {
    for (const sq of cleared) delete this._board[sq];
    this._board[king] = { type: "k", color };
    this._board[rook] = { type: "r", color };
    this._kings[color] = king;
  }
}
