from types import SimpleNamespace

from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.models import MoveClassification
from prepforge_chess.services.browser_compute import review_snapshot


def sample_review(game, positions, **options):
    grades = [
        SimpleNamespace(uci=m.uci, classification=MoveClassification.EXCELLENT,
                        generated_comment="small win-chance loss")
        for m in game.moves
    ]
    return review_snapshot(game, positions, grades=grades, **options)


def review_inputs(archive):
    """Supply the client side of the save contract for API tests."""
    game = ChessCore().import_single_pgn(archive["pgn"])
    fens = [move.fen_before for move in game.moves] + [game.moves[-1].fen_after]
    return {**archive, "positions": list(dict.fromkeys(fens)),
            "moves": [{"uci": move.uci, "san": move.san} for move in game.moves]}
