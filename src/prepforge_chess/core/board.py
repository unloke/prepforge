"""Chess rules: FEN, legal moves, SAN, on the MIT-licensed cozy-chess engine.

Moves cross this module's boundary as UCI strings. Castling is the king's two-square
step (``e1g1``), except in a position where a castling right belongs to a king or rook
off its standard square: there it is king-onto-rook (``f1h1``), the only unambiguous
form. The browser reads the same rule off the FEN (web-src/chess.js). A FEN names an
en-passant square only when a pawn can actually capture there, so equal positions
have equal FENs.
"""
from __future__ import annotations

import copy
import re
from typing import Dict, FrozenSet, Iterator, List, Optional, Tuple

import cozy_chess as _cz

STARTING_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
WHITE = True
BLACK = False
FILES = "abcdefgh"
SQUARE_NAMES = tuple(file + rank for rank in "12345678" for file in FILES)
SQUARES = {name: index for index, name in enumerate(SQUARE_NAMES)}
# Index = piece type (pawn 1 .. king 6), the numbering packed rows store.
PIECE_SYMBOLS = ("", "p", "n", "b", "r", "q", "k")
PIECE_NAMES = ("", "pawn", "knight", "bishop", "rook", "queen", "king")
PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING = range(1, 7)

_CZ_PIECES = (
    _cz.Piece.Pawn, _cz.Piece.Knight, _cz.Piece.Bishop, _cz.Piece.Rook, _cz.Piece.Queen, _cz.Piece.King,
)
_TYPE = {piece: index for index, piece in enumerate(_CZ_PIECES, start=1)}
_SAN_LETTER = ("", "", "N", "B", "R", "Q", "K")
_SAN_RE = re.compile(r"^([NBRQK])?([a-h])?([1-8])?x?-?([a-h][1-8])(?:=?([nbrqNBRQ]))?$")
_CASTLE_SAN = {"O-O": True, "0-0": True, "O-O-O": False, "0-0-0": False}
_UCI_RE = re.compile(r"^[a-h][1-8][a-h][1-8][nbrq]?$")
_WHITE = _cz.Color.White
# Legal moves by (Zobrist hash, Chess960): importing a game walks each position
# three times (parse, replay, export), and a repertoire revisits its own tree.
# When full, the older half goes; entries are never mutated.
_LEGAL_CACHE: Dict[Tuple[int, bool], Tuple[Dict[str, _cz.Move], FrozenSet[str]]] = {}
_LEGAL_CACHE_SIZE = 1024


def square_file(square: int) -> int:
    return square & 7


def parse_square(name: str) -> int:
    try:
        return SQUARES[name]
    except KeyError:
        raise ValueError("invalid square: {0!r}".format(name)) from None


def _expand_rank(row: str) -> str:
    return "".join("." * int(char) if char.isdigit() else char for char in row)


def _back_ranks(placement: str) -> Tuple[str, str]:
    ranks = placement.split("/")
    if len(ranks) != 8:
        raise ValueError("invalid FEN placement: {0!r}".format(placement))
    return _expand_rank(ranks[7]), _expand_rank(ranks[0])


_STANDARD_RIGHTS = str.maketrans("HAha", "KQkq")


def _castling(placement: str, rights: str) -> Tuple[str, bool]:
    """Castling rights, and whether they are Chess960's: one belongs to a king or rook
    off its standard square. They are then rook files (``HAha``), else ``KQkq``. Read
    from X-FEN, where ``K``/``Q`` name the outermost rook on that side of the king.
    Rights whose rook is not on its back rank are dropped."""
    if rights == "-":
        return rights, False
    out = ""
    chess960 = False
    for row, white in zip(_back_ranks(placement), (True, False)):
        king, rook = ("K", "R") if white else ("k", "r")
        if len(row) != 8 or king not in row:
            continue
        king_file = row.index(king)
        files = set()
        for char in rights:
            if char.isupper() != white:
                continue
            char = char.lower()
            if char == "k":
                found = [file for file in range(king_file + 1, 8) if row[file] == rook][-1:]
            elif char == "q":
                found = [file for file in range(king_file) if row[file] == rook][:1]
            else:
                found = [FILES.index(char)] if char in FILES and row[FILES.index(char)] == rook else []
            files.update(found)
        chess960 = chess960 or bool(files) and (king_file != 4 or not files <= {0, 7})
        out += "".join((FILES[file].upper() if white else FILES[file]) for file in sorted(files, reverse=True))
    if not chess960:
        out = out.translate(_STANDARD_RIGHTS)
    return out or "-", chess960


class Board:
    """A position plus the moves played on it (``push``/``pop``)."""

    __slots__ = ("_board", "_stack", "chess960", "_moves", "_castling")

    def __init__(self, fen: str = STARTING_FEN) -> None:
        self.chess960 = False
        self._stack: List[_cz.Board] = []
        self._moves: Optional[Dict[str, _cz.Move]] = None
        self._castling: FrozenSet[str] = frozenset()  # castling UCIs among ``_moves``
        self._board = self._parse(fen)

    def _parse(self, fen: str) -> _cz.Board:
        parts = fen.split()
        if not parts or len(parts) > 6:
            raise ValueError("invalid FEN: {0!r}".format(fen))
        parts += ["w", "-", "-", "0", "1"][len(parts) - 1:]
        if parts[1] not in ("w", "b"):
            raise ValueError("invalid FEN turn: {0!r}".format(fen))
        # cozy_chess counts the halfmove clock up to 100 and refuses to read more; a game
        # can run on past move fifty, and the browser then writes the real number.
        if parts[4].isdigit() and int(parts[4]) > 100:
            parts[4] = "100"
        parts[2], self.chess960 = _castling(parts[0], parts[2])
        try:
            board = _cz.Board.from_fen(" ".join(parts), self.chess960)
        except ValueError:
            if parts[3] == "-":
                raise ValueError("invalid FEN: {0!r}".format(fen)) from None
            parts[3] = "-"
            try:
                board = _cz.Board.from_fen(" ".join(parts), self.chess960)
            except ValueError:
                raise ValueError("invalid FEN: {0!r}".format(fen)) from None
        return board

    # -- reading the position --------------------------------------------------

    def copy(self) -> "Board":
        """The current position, without the move stack."""
        other = Board.__new__(Board)
        other.chess960 = self.chess960
        other._board = copy.copy(self._board)
        other._stack = []
        other._moves = self._moves
        other._castling = self._castling
        return other

    @property
    def turn(self) -> bool:
        return self._board.side_to_move() == _WHITE

    @property
    def fullmove_number(self) -> int:
        return self._board.fullmove_number

    @property
    def halfmove_clock(self) -> int:
        return self._board.halfmove_clock

    def ply(self) -> int:
        """Half-moves played since the game's first position, from the clocks."""
        return 2 * (self.fullmove_number - 1) + (0 if self.turn else 1)

    def fen(self) -> str:
        fen = self._board.fen()
        no_ep = self._board.en_passant() is not None and not self.has_legal_en_passant()
        if no_ep or self.chess960:
            parts = fen.split(" ")
            if no_ep:
                parts[3] = "-"
            if self.chess960:
                parts[2] = self._xfen_castling()
            fen = " ".join(parts)
        return fen

    def _xfen_castling(self) -> str:
        """Chess960 castling as X-FEN: ``K``/``Q`` for the outermost rook on that
        side, the rook's file where another rook stands further out."""
        out = ""
        for color, rank, white in ((_cz.Color.White, 0, True), (_cz.Color.Black, 56, False)):
            rights = self._board.castle_rights(color)
            rooks = [file for file in range(8) if self.piece_at(rank + file) == (ROOK, white)]
            for file, a_side in ((rights.short, False), (rights.long, True)):
                if file is None:
                    continue
                file = FILES.index(str(file))
                outer = any((other < file) == a_side for other in rooks if other != file)
                char = FILES[file] if outer else ("q" if a_side else "k")
                out += char.upper() if white else char
        return out or "-"

    def ep_square(self) -> Optional[int]:
        """The en-passant target square, only when a capture there is legal."""
        file = self._board.en_passant()
        if file is None:
            return None
        square = SQUARES[str(file) + ("6" if self.turn else "3")]
        return square if self.has_legal_en_passant() else None

    def has_legal_en_passant(self) -> bool:
        file = self._board.en_passant()
        if file is None:
            return False
        target = str(file) + ("6" if self.turn else "3")
        return any(
            uci[2:4] == target and self._board.piece_on(move.from_square) == _cz.Piece.Pawn
            for uci, move in self._legal().items()
        )

    def piece_at(self, square: int) -> Optional[Tuple[int, bool]]:
        """``(piece type, is white)`` on ``square``, or None."""
        sq = _cz.Square.from_index(square)
        piece = self._board.piece_on(sq)
        if piece is None:
            return None
        return _TYPE[piece], self._board.color_on(sq) == _WHITE

    def piece_map(self) -> Iterator[Tuple[int, int, bool]]:
        """``(square, piece type, is white)`` for every occupied square."""
        board = self._board
        for color, white in ((_cz.Color.White, True), (_cz.Color.Black, False)):
            mine = board.colors(color)
            for piece, kind in _TYPE.items():
                for sq in board.pieces(piece) & mine:
                    yield int(sq), kind, white

    @property
    def occupied(self) -> int:
        return int(self._board.occupied())

    def castling_rooks(self) -> int:
        """Bitmask of the rook squares that still carry castling rights."""
        mask = 0
        for color, rank in ((_cz.Color.White, 0), (_cz.Color.Black, 56)):
            rights = self._board.castle_rights(color)
            for file in (rights.short, rights.long):
                if file is not None:
                    mask |= 1 << (rank + FILES.index(str(file)))
        return mask

    def is_check(self) -> bool:
        return bool(int(self._board.checkers()))

    def is_checkmate(self) -> bool:
        return not self._legal() and self.is_check()

    def is_stalemate(self) -> bool:
        return not self._legal() and not self.is_check()

    # -- moves ----------------------------------------------------------------

    def _castles_onto_rook(self) -> bool:
        if not self.chess960:
            return False
        board = self._board
        return any(
            file is not None and (str(board.king(color))[0] != "e" or str(file).lower() != corner)
            for color in (_cz.Color.White, _cz.Color.Black)
            for file, corner in ((board.castle_rights(color).short, "h"), (board.castle_rights(color).long, "a"))
        )

    def _legal(self) -> Dict[str, _cz.Move]:
        if self._moves is None:
            board = self._board
            key = (board.hash(), self.chess960)
            hit = _LEGAL_CACHE.get(key)
            if hit is not None:
                self._moves, self._castling = hit
                return hit[0]
            side = board.side_to_move()
            king = str(board.king(side))
            moves: Dict[str, _cz.Move] = {}
            castling = []
            onto_rook = self._castles_onto_rook()
            for move in board.generate_moves():
                uci = str(move)
                if uci[:2] == king and board.color_on(move.to_square) == side:
                    if not onto_rook:
                        uci = uci[:2] + ("g" if uci[2] > uci[0] else "c") + uci[1]
                    castling.append(uci)
                moves[uci] = move
            self._moves = moves
            self._castling = frozenset(castling)
            if len(_LEGAL_CACHE) >= _LEGAL_CACHE_SIZE:
                for old in list(_LEGAL_CACHE)[:_LEGAL_CACHE_SIZE // 2]:
                    _LEGAL_CACHE.pop(old, None)
            _LEGAL_CACHE[key] = (moves, self._castling)
        return self._moves

    def legal_moves(self) -> List[str]:
        return list(self._legal())

    def is_legal(self, uci: str) -> bool:
        return uci in self._legal()

    def is_capture(self, uci: str) -> bool:
        move = self._legal().get(uci)
        if move is None:
            return False
        board = self._board
        target = board.color_on(move.to_square)
        if target is not None:
            return target != board.side_to_move()
        return board.piece_on(move.from_square) == _cz.Piece.Pawn and uci[0] != uci[2]

    def push(self, uci: str) -> None:
        move = self._legal().get(uci)
        if move is None:
            raise ValueError("illegal move {0} for FEN {1}".format(uci, self.fen()))
        self._stack.append(copy.copy(self._board))
        self._board.play_unchecked(move)
        self._moves = None

    def push_known(self, uci: str) -> None:
        """Play a move already known to be legal here (a stored repertoire move)
        without generating the legal moves, for replays of whole trees."""
        board = self._board
        if uci[0] == "e" and abs(FILES.index(uci[2]) - 4) == 2 \
                and board.piece_on(_cz.Square.from_str(uci[:2])) == _cz.Piece.King \
                and not self._castles_onto_rook():
            uci = uci[:2] + ("h" if uci[2] == "g" else "a") + uci[1]
        self._stack.append(copy.copy(board))
        board.play_unchecked(_cz.Move.from_str(uci))
        self._moves = None

    def before_last(self) -> "Board":
        """The position before the last pushed move, without the move stack."""
        other = self.copy()
        other._board = copy.copy(self._stack[-1])
        other._moves = None
        return other

    def pop(self) -> None:
        self._board = self._stack.pop()
        self._moves = None

    def san(self, uci: str) -> str:
        """SAN for a legal move, with ``+``/``#``."""
        legal = self._legal()
        move = legal.get(uci)
        if move is None:
            raise ValueError("illegal move {0} for FEN {1}".format(uci, self.fen()))
        board = self._board
        if uci in self._castling:
            san = "O-O" if FILES.index(str(move.to_square)[0]) > FILES.index(uci[0]) else "O-O-O"
        else:
            kind = _TYPE[board.piece_on(move.from_square)]
            capture = self.is_capture(uci)
            if kind == PAWN:
                san = (uci[0] + "x" if capture else "") + uci[2:4]
                if len(uci) == 5:
                    san += "=" + uci[4].upper()
            else:
                san = _SAN_LETTER[kind]
                rivals = [
                    other for other, cand in legal.items()
                    if other[2:4] == uci[2:4] and other[:2] != uci[:2]
                    and board.piece_on(cand.from_square) == board.piece_on(move.from_square)
                    and other not in self._castling
                ]
                if rivals:
                    if all(other[0] != uci[0] for other in rivals):
                        san += uci[0]
                    elif all(other[1] != uci[1] for other in rivals):
                        san += uci[1]
                    else:
                        san += uci[:2]
                san += ("x" if capture else "") + uci[2:4]
        after = copy.copy(board)
        after.play_unchecked(move)
        if int(after.checkers()):
            san += "#" if not after.generate_moves() else "+"
        return san

    def san_and_push(self, uci: str) -> str:
        san = self.san(uci)
        self.push(uci)
        return san

    def parse_san(self, san: str) -> str:
        """The UCI of the one legal move ``san`` names (UCI text is accepted too)."""
        text = san.rstrip("+#!?")
        if text in _CASTLE_SAN:
            short = _CASTLE_SAN[text]
            for uci, move in self._legal().items():
                if uci in self._castling and (
                    FILES.index(str(move.to_square)[0]) > FILES.index(uci[0])
                ) == short:
                    return uci
            raise ValueError("illegal san: {0!r} in {1}".format(san, self.fen()))
        if _UCI_RE.match(text) and text in self._legal():
            return text
        match = _SAN_RE.match(text)
        if not match:
            raise ValueError("invalid san: {0!r}".format(san))
        letter, from_file, from_rank, to, promotion = match.groups()
        kind = _SAN_LETTER.index(letter) if letter else PAWN
        promotion = promotion.lower() if promotion else ""
        board = self._board
        found = [
            uci for uci, move in self._legal().items()
            if uci[2:4] == to and uci[4:] == promotion
            and _TYPE[board.piece_on(move.from_square)] == kind
            and uci not in self._castling
            and (from_file is None or uci[0] == from_file)
            and (from_rank is None or uci[1] == from_rank)
        ]
        if len(found) != 1:
            kind_of = "ambiguous" if found else "illegal"
            raise ValueError("{0} san: {1!r} in {2}".format(kind_of, san, self.fen()))
        return found[0]


def legal_moves(fen: str) -> List[str]:
    return Board(fen).legal_moves()
