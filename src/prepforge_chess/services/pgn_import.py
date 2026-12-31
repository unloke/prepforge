from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional

from prepforge_chess.core import pgn as pgn_format
from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.models import AnalysisResult, Game, MoveSource
from prepforge_chess.storage import codec
from prepforge_chess.storage.ports import GameStore


@dataclass
class ParsedGame:
    """One game parsed out of a multi-game PGN, with its own parse status.

    Parse failures are isolated per game (F-04): one broken game must not make
    the whole paste look like a total failure.
    """

    index: int  # 0-based position in the text
    text: str = ""
    white: Optional[str] = None
    black: Optional[str] = None
    error: Optional[str] = None
    # The parsed game itself, so importing it never parses ``text`` again.
    game: Optional[pgn_format.Game] = field(default=None, repr=False, compare=False)


@dataclass
class GameStatus:
    """What an archive says of one game (F-04): new to it, already there (with its
    id), or unreadable, with the reason."""

    index: int
    status: str  # "new" | "existing" | "failed"
    game_id: Optional[str] = None
    white: Optional[str] = None
    black: Optional[str] = None
    error: Optional[str] = None
    game: Optional[Game] = field(default=None, repr=False, compare=False)


class PgnImportService:
    """Reads pasted PGN and finds its games in an owner's archive. Two people who
    import the same game keep independent copies."""

    def __init__(self, repository: GameStore, chess_core: Optional[ChessCore] = None):
        self.repository = repository
        self.chess_core = chess_core or ChessCore()

    def parse_text(self, pgn_text: str) -> List[ParsedGame]:
        """Split a (possibly multi-game) PGN into per-game texts, isolating parse
        errors per game."""
        return [
            ParsedGame(index=index, white=game.headers.get("White"), black=game.headers.get("Black"),
                       **({"error": game.errors[0]} if game.errors else {"text": str(game), "game": game}))
            for index, game in enumerate(pgn_format.read_games(pgn_text))
        ]

    def look_up(self, parsed_games: List[ParsedGame], owner_user_id: Optional[str] = None) -> List[GameStatus]:
        """Each parsed game's place in the owner's archive. Stores nothing: a game is
        kept with its first review (``keep``)."""
        out = [self._read(parsed) for parsed in parsed_games]
        signatures = {status.index: codec.import_signature(status.game) for status in out if status.game}
        known = self.repository.existing_move_signature_ids(owner_user_id, signatures=signatures.values())
        for status in out:
            status.game_id = known.get(signatures.get(status.index))
            if status.game_id:
                status.status = "existing"
        return out

    def _read(self, parsed: ParsedGame) -> GameStatus:
        status = GameStatus(parsed.index, "failed", white=parsed.white, black=parsed.black, error=parsed.error)
        if parsed.game is None:
            return status
        try:
            game = self.chess_core.game_from_pgn(parsed.game, source=MoveSource.IMPORTED_PGN, pgn=parsed.text)
        except ValueError as exc:
            status.error = str(exc)
            return status
        # A header block with no movetext reads as a game with no moves.
        if game.moves:
            status.status, status.game = "new", game
        else:
            status.error = "No moves found. It doesn't look like a valid PGN."
        return status

    def keep(self, game: Game, owner_user_id: Optional[str], result: Optional[AnalysisResult] = None) -> str:
        """Store a game and return its id, which is the stored one's when the owner
        has it already."""
        return self.repository.save_imported_game(game, owner_user_id, codec.import_signature(game), result)
