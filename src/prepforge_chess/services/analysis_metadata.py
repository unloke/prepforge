"""Pure output metadata shared by engine-driven and browser-compute analysis."""
from typing import Any, Dict, List, Optional

from prepforge_chess.core.models import Game

EXPLANATION_ALGORITHM_VERSION = "explain-v1"
CLASSIFICATION_ALGORITHM_VERSION = "classify-v1"


def build_analysis_quality(
    game: Game,
    *,
    target_depth: Optional[int],
    engine_name: str,
    maia_available: bool,
    maia_rating: Optional[int],
) -> Dict[str, Any]:
    """A-05: search/model quality of this run, so the report can say what was
    actually analysed instead of implying uniform full-depth coverage.

    "depth" per move is the ACTUAL search depth the browser reached (0 =
    terminal); anything below the requested target is "shallow" and counted.
"""
    # One depth per position: a move's "after" is the next move's "before",
    # so counting per move would count most positions twice.
    depth_by_fen: Dict[str, int] = {}
    for move in game.moves:
        for fen, evaluation in ((move.fen_before, move.engine_eval_before),
                                (move.fen_after, move.engine_eval_after)):
            if evaluation is not None and evaluation.depth is not None:
                depth_by_fen.setdefault(fen, int(evaluation.depth))
    actual_depths: List[int] = list(depth_by_fen.values())
    floor = target_depth
    shallow = sum(1 for d in actual_depths if floor is not None and 0 < d < floor)
    terminal = sum(1 for d in actual_depths if d == 0)
    search = "full" if actual_depths and shallow == 0 else (
        "partial-shallow" if actual_depths else "none"
    )
    issues: List[str] = []
    if shallow:
        issues.append("partial-shallow")
    if not maia_available:
        issues.append("no-maia")
    return {
        "target_depth": target_depth,
        "actual_depth_min": min(actual_depths) if actual_depths else None,
        "actual_depth_max": max(actual_depths) if actual_depths else None,
        "actual_depth_avg": (
            # Match Math.round in local-review.js at half tenths (10.25 -> 10.3).
            int(sum(actual_depths) * 10 / len(actual_depths) + 0.5) / 10 if actual_depths else None
        ),
        "shallow_positions": shallow,
        "terminal_positions": terminal,
        "search": search,
        "maia": {
            "available": bool(maia_available),
            "model": "maia3" if maia_available else None,
            "rating": maia_rating,
        },
        # "complete" only when every position met the target depth AND the
        # human model ran; otherwise the labelled issues list what is missing.
        "completeness": "complete" if not issues else ",".join(issues),
        "engine": engine_name,
        "classification_version": CLASSIFICATION_ALGORITHM_VERSION,
        "explanation_version": EXPLANATION_ALGORITHM_VERSION,
    }
