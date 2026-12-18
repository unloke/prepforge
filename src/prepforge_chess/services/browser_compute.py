"""Validate browser evaluations and assemble the stored review snapshot."""
from __future__ import annotations

import math
import re
from collections import Counter
from copy import deepcopy
from typing import Any, Dict, List, Optional

from prepforge_chess.core.limits import (
    MAX_EVAL_PV_LENGTH,
    MAX_EVAL_MATE_IN,
    MAX_EVAL_DEPTH,
    MAX_EVAL_NODES,
    MAX_EVAL_SCORE_CP,
)
from prepforge_chess.core.models import (
    AnalysisResult,
    EngineEvaluation,
    Game,
    MoveClassification,
    utc_now,
)
from prepforge_chess.core.chess_core import ChessCore


from prepforge_chess.services.analysis_metadata import (
    build_analysis_quality,
)

# Bounded shapes for the untrusted per-position payload (D-03).
_UCI_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
# Same bound as the run's own ``engine`` field on save.
MAX_EVAL_ENGINE_LENGTH = 120


class MissingEvaluationError(ValueError):
    """The browser did not supply a required position evaluation."""


_core = ChessCore()


def position_key(fen: str) -> str:
    try:
        return _core.normalize_fen(fen)
    except ValueError:
        return fen.strip()


class PositionPayloadError(ValueError):
    """A malformed position payload item. Carries a field-level message; routes
    translate it to a 400 so a bad client payload is a readable 4xx, never a
    500 and never a partial write."""


def validate_int(
    value: Any, field: str, *, lo: int, hi: int, required: bool = False
) -> Optional[int]:
    if value is None:
        if required:
            raise PositionPayloadError("{0} is required".format(field))
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PositionPayloadError("{0} must be a number".format(field))
    if not math.isfinite(value) or int(value) != value:
        raise PositionPayloadError("{0} must be a whole number".format(field))
    value = int(value)
    if value < lo or value > hi:
        raise PositionPayloadError(
            "{0} must be between {1} and {2}".format(field, lo, hi)
        )
    return value


def _validate_uci(value: Any, field: str) -> Optional[str]:
    if value is None or value == "":
        return None
    if not isinstance(value, str) or not _UCI_RE.match(value):
        raise PositionPayloadError("{0} must be a UCI move".format(field))
    return value


def validate_position_item(item: Any, index: int) -> Dict[str, Any]:
    """Validate one untrusted position payload item (D-03).

    Raises :class:`PositionPayloadError` with a field-level message on anything
    the classifier cannot safely coerce — non-numeric scores, out-of-range
    depths/nodes/mate distances, malformed PVs. Returns the item unchanged so
    the caller can keep the existing lookup keys.
    """
    field = "positions[{0}]".format(index)
    if not isinstance(item, dict):
        raise PositionPayloadError("{0} must be an object".format(field))
    fen = item.get("fen")
    if not fen or not isinstance(fen, str):
        raise PositionPayloadError("{0}.fen must be a non-empty string".format(field))
    score_cp = item.get("score_cp")
    if score_cp is not None:
        validate_int(score_cp, "{0}.score_cp".format(field), lo=-MAX_EVAL_SCORE_CP, hi=MAX_EVAL_SCORE_CP)
    mate_in = item.get("mate_in")
    if mate_in is not None:
        validate_int(mate_in, "{0}.mate_in".format(field), lo=-MAX_EVAL_MATE_IN, hi=MAX_EVAL_MATE_IN)
    # depth 0 is legitimate: a terminal position needs no search.
    validate_int(item.get("depth"), "{0}.depth".format(field), lo=0, hi=MAX_EVAL_DEPTH, required=True)
    validate_int(item.get("nodes"), "{0}.nodes".format(field), lo=0, hi=MAX_EVAL_NODES)
    validate_int(item.get("time_ms"), "{0}.time_ms".format(field), lo=0, hi=10**10)
    _validate_uci(item.get("best_move_uci"), "{0}.best_move_uci".format(field))
    # A read reused from a saved review names the engine that searched it; a fresh
    # read leaves it out and takes the run's engine (see _evaluation_from_client).
    engine = item.get("engine")
    if engine is not None and (
        not isinstance(engine, str) or not engine.strip() or len(engine) > MAX_EVAL_ENGINE_LENGTH
    ):
        raise PositionPayloadError(
            "{0}.engine must be a string of at most {1} characters".format(
                field, MAX_EVAL_ENGINE_LENGTH
            )
        )
    pv = item.get("pv")
    if pv is not None:
        if not isinstance(pv, list):
            raise PositionPayloadError("{0}.pv must be a list of UCI moves".format(field))
        if len(pv) > MAX_EVAL_PV_LENGTH:
            raise PositionPayloadError(
                "{0}.pv must have at most {1} moves".format(field, MAX_EVAL_PV_LENGTH)
            )
        for i, ply in enumerate(pv):
            _validate_uci(ply, "{0}.pv[{1}]".format(field, i))
    return item


def validate_position_payload(positions: Any) -> List[Dict[str, Any]]:
    """Validate the whole ``positions`` list; returns the items unchanged."""
    if not isinstance(positions, list):
        raise PositionPayloadError("positions must be a list")
    return [validate_position_item(item, i) for i, item in enumerate(positions)]


def _evaluation_from_client(
    data: Dict[str, Any], *, engine_name: str
) -> EngineEvaluation:
    score_cp = data.get("score_cp")
    mate_in = data.get("mate_in")
    try:
        score_cp = int(score_cp) if score_cp is not None else None
        mate_in = int(mate_in) if mate_in is not None else None
    except (TypeError, ValueError) as exc:
        # validate_position_payload should have caught this; keep the same
        # readable-4xx semantics as a last line of defence (never a 500).
        raise PositionPayloadError("score_cp/mate_in must be numbers") from exc
    return EngineEvaluation(
        engine=(data.get("engine") or "").strip() or engine_name,
        depth=int(data["depth"]),
        nodes=int(data["nodes"]) if data.get("nodes") is not None else None,
        score_cp=score_cp,
        mate_in=mate_in,
        best_move_uci=data.get("best_move_uci") or None,
        pv=list(data.get("pv") or []),
    )


def review_snapshot(
    game: Game,
    position_map: Dict[str, Dict[str, Any]],
    *,
    engine_name: str,
    depth: int,
    grades,
    maia_available: bool = False,
    maia_rating: Optional[int] = None,
) -> AnalysisResult:
    normalized = {fen: position_key(fen) for fen in position_map}
    by_normalized: Dict[str, Dict[str, Any]] = {}
    for fen, data in position_map.items():
        key = normalized[fen]
        data = {name: value for name, value in data.items() if name != "fen"}
        existing = by_normalized.get(key)
        if existing is not None and existing != data:
            # Two spellings of one position carrying DIFFERENT evals: the
            # result would depend on dict order (D-03 "duplicate conflicts").
            raise PositionPayloadError(
                "conflicting evaluations for the same position: {0}".format(fen)
            )
        by_normalized.setdefault(key, data)

    def _lookup(fen: str) -> Dict[str, Any]:
        data = by_normalized.get(normalized.get(fen, fen))
        if data is None:
            raise MissingEvaluationError("no client evaluation for position: {0}".format(fen))
        return data

    if len(grades) != len(game.moves):
        raise PositionPayloadError("one grade is required for each move")
    for move, grade in zip(game.moves, grades):
        if grade.uci != move.uci:
            raise PositionPayloadError("grade does not match game move")
        before = _lookup(move.fen_before)
        after = _lookup(move.fen_after)
        eval_before = _evaluation_from_client(before, engine_name=engine_name)
        # At multipv 1 the position eval under best play equals the eval after
        # the best move (negamax) —;
        # best_move_eval reuses eval_before instead of a second lookup.
        eval_after = _evaluation_from_client(after, engine_name=engine_name)
        best_move_uci = before.get("best_move_uci") or None
        best_eval_after = eval_before

        move.engine_eval_before = deepcopy(eval_before)
        move.engine_eval_after = deepcopy(eval_after)
        move.best_move_uci = best_move_uci
        move.best_move_eval = deepcopy(best_eval_after)

        move.classification = grade.classification
        move.generated_comment = grade.generated_comment

    critical = [
        move.ply
        for move in game.moves
        if move.classification
        in {
            MoveClassification.BRILLIANT,
            MoveClassification.GREAT,
            MoveClassification.MISTAKE,
            MoveClassification.BLUNDER,
            MoveClassification.MISSED_WIN,
            MoveClassification.MISSED_TACTIC,
        }
    ]
    summary = Counter(move.classification.value for move in game.moves)
    return AnalysisResult(
        game_id=game.id,
        analyzed_at=utc_now(),
        engine=engine_name,
        depth=depth,
        move_results=game.moves,
        summary=dict(summary),
        critical_ply=critical,
        quality=build_analysis_quality(
            game,
            target_depth=depth,
            engine_name=engine_name,
            maia_available=maia_available,
            maia_rating=maia_rating,
        ),
    )
