from types import SimpleNamespace

from prepforge_chess.core.models import MoveClassification
from prepforge_chess.services.browser_compute import review_snapshot


def sample_review(game, positions, **options):
    grades = [
        SimpleNamespace(uci=m.uci, classification=MoveClassification.EXCELLENT,
                        generated_comment="small win-chance loss")
        for m in game.moves
    ]
    return review_snapshot(game, positions, grades=grades, **options)
