from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Dict, Iterable, List, Optional

from prepforge_chess.core import pgn as pgn_format
from prepforge_chess.core.board import STARTING_FEN, Board
from prepforge_chess.core.models import (
    Color,
    Game,
    GameResult,
    MoveRecord,
    MoveSource,
)


def game_result_from_header(value: str) -> GameResult:
    for result in GameResult:
        if result.value == value:
            return result
    return GameResult.UNKNOWN


def lichess_game_id(site: Optional[str]) -> Optional[str]:
    match = re.fullmatch(
        r"(?:https?://)?(?:www\.)?lichess\.org/([A-Za-z0-9_-]+)(?:/(?:black|white))?/?(?:[?#].*)?",
        (site or "").strip(), re.IGNORECASE,
    )
    return match[1] if match and match[1].lower() not in {"study", "analysis", "training", "editor"} else None


class ChessCore:
    """Shared chess rules, PGN, FEN, UCI, and SAN adapter over ``core.board`` and
    ``core.pgn``. Moves cross this boundary as UCI strings."""

    def board(self, fen: str = STARTING_FEN) -> Board:
        return Board(fen)

    def normalize_fen(self, fen: str) -> str:
        return Board(fen).fen()

    def side_to_move(self, fen: str) -> Color:
        return Color.WHITE if Board(fen).turn else Color.BLACK

    def legal_moves(self, fen: str) -> List[str]:
        return Board(fen).legal_moves()

    def apply_uci(
        self,
        fen: str,
        move_uci: str,
        *,
        source: MoveSource = MoveSource.MANUAL,
        ply: Optional[int] = None,
        comment: Optional[str] = None,
        tags: Optional[List[str]] = None,
    ) -> MoveRecord:
        return self._record_and_push(
            board=Board(fen), move=move_uci, source=source, ply=ply, comment=comment, tags=tags,
        )

    def apply_uci_sequence(
        self,
        fen: str,
        moves_uci: Iterable[str],
        *,
        source: MoveSource = MoveSource.MANUAL,
    ) -> List[MoveRecord]:
        board = Board(fen)
        records: List[MoveRecord] = []
        for index, move_uci in enumerate(moves_uci, start=1):
            records.append(self._record_and_push(board=board, move=move_uci, source=source, ply=index))
        return records

    def import_pgn_games(
        self,
        pgn_text: str,
        *,
        source: MoveSource = MoveSource.IMPORTED_PGN,
    ) -> List[Game]:
        games: List[Game] = []
        for index, parsed in enumerate(pgn_format.read_games(pgn_text)):
            if parsed.errors:
                raise ValueError(
                    "PGN game {0} has parse errors: {1}".format(index + 1, parsed.errors[0])
                )
            games.append(self.game_from_pgn(parsed, source=source))
        return games

    def import_single_pgn(
        self,
        pgn_text: str,
        *,
        source: MoveSource = MoveSource.IMPORTED_PGN,
    ) -> Game:
        games = self.import_pgn_games(pgn_text, source=source)
        if len(games) != 1:
            raise ValueError(f"expected exactly one PGN game, found {len(games)}")
        return games[0]

    def game_from_pgn(
        self, parsed: pgn_format.Game, *, source: MoveSource, pgn: Optional[str] = None
    ) -> Game:
        """A ``Game`` from an already parsed, error-free PGN game.

        ``pgn`` is ``str(parsed)`` when the caller already exported it; the
        export walks the whole game again, so it is not worth doing twice."""
        board = parsed.board()
        initial_fen = board.fen()
        moves: List[MoveRecord] = []

        # Walk the mainline nodes (not just the moves) so PGN comments survive
        # import into ``MoveRecord.comment`` — the original/user note that the
        # analysis's generated explanation must never overwrite (A-04).
        fen = initial_fen
        for ply, node in enumerate(parsed.mainline(), start=1):
            record = self._record_and_push(
                board=board,
                move=node.move,
                source=source,
                ply=ply,
                comment=node.comment or None,
                fen_before=fen,
            )
            moves.append(record)
            fen = record.fen_after

        headers: Dict[str, str] = dict(parsed.headers)
        played_at = self._parse_pgn_date(headers.get("UTCDate") or headers.get("Date"))

        return Game(
            id=str(uuid.uuid4()),
            source=source,
            initial_fen=initial_fen,
            moves=moves,
            white=headers.get("White"),
            black=headers.get("Black"),
            result=game_result_from_header(headers.get("Result", "*")),
            event=headers.get("Event"),
            site=headers.get("Site"),
            played_at=played_at,
            pgn=str(parsed) if pgn is None else pgn,
            lichess_id=lichess_game_id(headers.get("Site")),
            tags=headers,
        )

    def _record_and_push(
        self,
        *,
        board: Board,
        move: str,
        source: MoveSource,
        ply: Optional[int],
        comment: Optional[str] = None,
        tags: Optional[List[str]] = None,
        fen_before: Optional[str] = None,
    ) -> MoveRecord:
        """Record ``move`` and leave it pushed. A caller that already holds the
        current position's FEN (the previous move's ``fen_after``) passes it as
        ``fen_before`` to skip serializing the same position twice."""
        if not board.is_legal(move):
            raise ValueError(f"illegal move {move} for FEN {board.fen()}")
        if fen_before is None:
            fen_before = board.fen()
        side = Color.WHITE if board.turn else Color.BLACK
        move_number = board.fullmove_number
        record_ply = ply if ply is not None else board.ply() + 1
        san = board.san_and_push(move)
        return MoveRecord(
            uci=move,
            san=san,
            fen_before=fen_before,
            fen_after=board.fen(),
            move_number=move_number,
            ply=record_ply,
            side_to_move=side,
            source=source,
            comment=comment,
            tags=tags or [],
        )

    def _parse_pgn_date(self, value: Optional[str]) -> Optional[datetime]:
        if not value or "?" in value:
            return None
        for fmt in ("%Y.%m.%d", "%Y-%m-%d"):
            try:
                return datetime.strptime(value, fmt).replace(tzinfo=timezone.utc)
            except ValueError:
                continue
        return None
