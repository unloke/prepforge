"""Analyze endpoints — the browser-compute analysis flow.

The Analyze view runs Stockfish (and optionally Maia) **in the browser**; the server
only orchestrates and persists, never computing chess. Two POSTs carry the flow:

* ``/api/analyze/prepare`` imports a PGN (owner-scoped) and returns every position
  the browser must evaluate, plus a move skeleton.
* ``/api/analyze/classify-save`` takes the browser's per-position evals (and optional
  Maia move assessments for Brilliant detection), classifies them directly, and persists
  the classified game.

Two GETs read it back: ``/api/analyses`` (history list) and ``/api/analyses/{id}``
(recall the latest saved analysis).

A DELETE removes them: ``/api/analyses/{id}`` drops the saved results for one
game, so the Analyze "History" list can offer a delete on every row.
"""
from __future__ import annotations

from datetime import datetime
import math
import time
from uuid import UUID, uuid4
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from prepforge_chess.core.limits import (
    MAX_ANALYSIS_POSITIONS,
    PGN_LIMITS,
)
from prepforge_chess.api.conditional import conditional_get
from prepforge_chess.api.deps import current_owner, get_repository
from prepforge_chess.api.ratelimit import limiter
from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.services.analysis_view import analysis_result_to_payload
from prepforge_chess.services.app_settings import owner_maia_rating, owner_stockfish_depth
from prepforge_chess.services.brilliant import BrilliantAnalyzer, BrilliantConfig
from prepforge_chess.services.browser_compute import (
    PositionPayloadError,
    classify_precomputed_game,
    validate_position_payload,
)
from prepforge_chess.services.pgn_import import PgnImportOptions, PgnImportService
from prepforge_chess.services.browser_compute import MissingEvaluationError
from prepforge_chess.services.replay_maia import ReplayMaia
from prepforge_chess.storage.ports import AnalyzeRoutes, GameStore, UnitOfWork
from prepforge_chess.storage.prep_trees import active_prep_trees, active_prep_trees_version

router = APIRouter(prefix="/api", tags=["analyze"])




def _import_pgn_for_analysis(
    repo: GameStore,
    pgn_text: str,
    owner: str,
    *,
    mode: str = "single",
    select_index: int = 0,
) -> tuple[str, dict[str, Any], str]:
    """Import the pasted PGN with explicit multi-game semantics (F-04).

    Parse FIRST, store after — so single mode can reject a multi-game paste
    before anything lands. Each game reports its own outcome (imported /
    already present / failed), a partial success is never dressed up as total
    failure, and the game actually selected for analysis is always named.
    Returns ``(game_id, import_summary, selected_game_pgn)`` — the last one is the
    selected game's own text, the only PGN a caller may parse as that game.
    Raises ValueError (→ 400) with a readable message otherwise.
    """
    if not pgn_text.strip():
        raise ValueError("PGN text is empty")
    service = PgnImportService(repo)
    parsed = service.parse_text(pgn_text)
    total = len(parsed)
    if total == 0:
        raise ValueError("No PGN games found.")
    if total > PGN_LIMITS.max_analysis_games:
        raise ValueError(
            "Too many games in one paste ({0}; max {1}).".format(
                total, PGN_LIMITS.max_analysis_games
            )
        )
    if mode == "single" and total != 1:
        # Validated BEFORE storing anything: no silent import of the extras.
        raise ValueError(
            "Found {0} games in the PGN — this flow analyzes one game at a time. "
            "Remove the extra games, or use multi-game mode.".format(total)
        )
    statuses = service.import_parsed(
        parsed, PgnImportOptions(skip_duplicate_lichess_games=True), owner_user_id=owner
    )
    games_summary = [
        {
            "index": s.index,
            "game_id": s.game_id,
            "status": s.status,
            "white": s.white,
            "black": s.black,
            "error": s.error,
        }
        for s in statuses
    ]
    if mode == "single":
        selected = statuses[0]
    else:
        if select_index < 0 or select_index >= len(statuses):
            raise ValueError(
                "select_index {0} is out of range ({1} games).".format(
                    select_index, len(statuses)
                )
            )
        selected = statuses[select_index]
    selected_pgn = parsed[selected.index].text or ""
    if selected.status == "failed" or not selected.game_id:
        raise ValueError(
            "Game {0} could not be imported: {1}".format(
                selected.index + 1, selected.error or "no game id"
            )
        )
    imported = [s.game_id for s in statuses if s.status == "imported" and s.game_id]
    existing = [s.game_id for s in statuses if s.status == "existing" and s.game_id]
    failed = [s for s in statuses if s.status == "failed"]
    import_summary = {
        "mode": mode,
        "total_games": total,
        "imported_count": len(imported),
        "existing_count": len(existing),
        "failed_count": len(failed),
        "selected_index": selected.index,
        "selected_game_id": selected.game_id,
        "games": games_summary,
    }
    return selected.game_id, import_summary, selected_pgn


def _brilliant_analyzer_from_client(
    maia_assessments: list[dict[str, Any]] | None,
) -> BrilliantAnalyzer | None:
    """Build a BrilliantAnalyzer over browser-supplied Maia move assessments, or None.

    Validates the untrusted payload: each item needs a FEN + UCI string and finite
    ``human_probability`` / ``win_chance_after`` in [0, 1], plus an OPTIONAL finite
    ``trap_gap``, ``only_move_gap`` and ``two_move_gap`` in [-1, 1] (the
    browser-computed trap, decisive and Great layers). A malformed item raises
    ValueError (→ 400). Empty/omitted → None (no Brilliant detection — the browser
    has no Maia)."""
    if not maia_assessments:
        return None
    if not isinstance(maia_assessments, list):
        raise ValueError("maia_assessments must be a list")
    # Limit the payload to one assessment per ply of even a very long game.
    if len(maia_assessments) > 1000:
        raise ValueError("too many maia_assessments (max 1000)")
    cleaned: list[dict[str, Any]] = []
    for item in maia_assessments:
        if not isinstance(item, dict):
            raise ValueError("each maia_assessment must be an object")
        fen = item.get("fen")
        uci = item.get("uci")
        if not fen or not isinstance(fen, str):
            raise ValueError("each maia_assessment requires a fen string")
        if not uci or not isinstance(uci, str):
            raise ValueError("each maia_assessment requires a uci string")
        for key in ("human_probability", "win_chance_after"):
            value = item.get(key)
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                raise ValueError("maia_assessment {0} must be a number".format(key))
            if not math.isfinite(value) or value < 0.0 or value > 1.0:
                raise ValueError("maia_assessment {0} must be in [0, 1]".format(key))
        # trap_gap is optional (only the browser's eligible/unintuitive moves carry one):
        # validate it when present, leave it absent otherwise. It is a difference of two
        # win chances, so it ranges over [-1, 1] rather than [0, 1].
        for key in ("trap_gap", "only_move_gap", "two_move_gap"):
            gap = item.get(key)
            if gap is None:
                continue
            if not isinstance(gap, (int, float)) or isinstance(gap, bool):
                raise ValueError("maia_assessment {0} must be a number".format(key))
            if not math.isfinite(gap) or gap < -1.0 or gap > 1.0:
                raise ValueError("maia_assessment {0} must be in [-1, 1]".format(key))
        cleaned.append(item)
    # No engine is wired here (Stockfish + Maia3 run in the browser), so the trap layer's
    # extra eval can't run server-side. Instead the browser computes each eligible move's
    # trap_gap locally and ships it in the assessment; ReplayMaia replays it
    # (precomputed_trap_gap) and BrilliantAnalyzer uses that value, so the public flow
    # flags brilliancies with zero server compute. A move with no trap_gap (the browser
    # had no Maia, or the move wasn't unintuitive) simply isn't flagged.
    return BrilliantAnalyzer(maia=ReplayMaia(cleaned))


# ---- Browser-compute flow --------------------------------------------------


@router.get("/analyze/book", response_model=dict[str, Any])
def analyze_book(
    request: Request,
    response: Response,
    owner: str = Depends(current_owner),
    repo: UnitOfWork = Depends(get_repository),
) -> Any:
    """The book Analyze walks a game against: every active repertoire the caller
    owns, as ``{id, parent_id, uci, depth, is_enabled, is_mainline}`` nodes. No
    SAN, FEN, evaluations or training state: the coach names a book move from the
    position it already holds. A 304 when the browser already holds this book."""
    version = active_prep_trees_version(repo.engine, owner)
    return conditional_get(request, response, "book", owner, version) or {
        "repertoires": active_prep_trees(repo.engine, owner)
    }


class PreparePayload(BaseModel):
    pgn: str = Field(default="", max_length=PGN_LIMITS.max_chars)
    # F-04: "single" (default) rejects multi-game pastes BEFORE storing any of
    # them; "multi" imports every game with per-game status and analyzes the
    # one named by ``select_index``.
    mode: Literal["single", "multi"] = "single"
    select_index: int = Field(default=0, ge=0, le=PGN_LIMITS.max_analysis_games)


@router.post("/analyze/prepare")
@limiter.limit("10/minute")
def analyze_prepare(
    request: Request,
    body: PreparePayload,
    owner: str = Depends(current_owner),
    repo: AnalyzeRoutes = Depends(get_repository),
) -> dict[str, Any]:
    """Import a PGN and return the positions the browser must evaluate.

    ``positions`` is every distinct ``fen_before`` plus the final ``fen_after`` — the
    complete set the classifier needs, since ``fen_after(N) == fen_before(N+1)``.
    ``pgn`` is the SELECTED game's own PGN text: a multi-game paste is analyzed one
    game at a time, and its other games' movetext must never be parsed as this one
    (their branches would hang off this game's moves).
    ``import_summary`` names every stored/failed game and which one is analyzed."""
    try:
        game_id, import_summary, game_pgn = _import_pgn_for_analysis(
            repo, body.pgn, owner, mode=body.mode, select_index=body.select_index
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    # The freshly-imported game is unowned; claim it for the caller.
    repo.claim_or_verify_game(game_id, owner)
    game = repo.load_game(game_id)
    if game is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="game not found after import: {0}".format(game_id),
        )

    positions: list[str] = []
    seen: set[str] = set()

    def _add(fen: str) -> None:
        if fen and fen not in seen:
            seen.add(fen)
            positions.append(fen)

    moves_skeleton: list[dict[str, Any]] = []
    for move in game.moves:
        _add(move.fen_before)
        moves_skeleton.append(
            {
                "ply": move.ply,
                "move_number": move.move_number,
                "side": move.side_to_move.value,
                "san": move.san,
                "uci": move.uci,
                "fen_before": move.fen_before,
                "fen_after": move.fen_after,
            }
        )
    if game.moves:
        _add(game.moves[-1].fen_after)

    return {
        "game_id": game_id,
        # The analyzed game alone, so the client can re-parse ITS branches without
        # splitting the paste itself (and without ever parsing the other games).
        "pgn": game_pgn,
        "import_summary": import_summary,
        "depth": owner_stockfish_depth(repo, owner),
        "positions": positions,
        "moves": moves_skeleton,
        # Brilliant detection toggle. The Maia3 strength used for the move
        # assessments is resolved CLIENT-side (effectiveMaiaRating: Settings-pinned,
        # else AUTO from the linked Lichess account, else default) so the read is
        # personalized and matches the live coach. ``rating`` is echoed only as the
        # owner's pinned preference (null = AUTO); ReplayMaia ignores it server-side.
        "brilliant": {
            "enabled": BrilliantConfig().enabled,
            "rating": owner_maia_rating(repo, owner),
        },
        # The latest saved analysis of this game (engine, depth, whether Maia ran),
        # or null. The browser reopens it instead of searching the whole game again
        # when it already covers this run. One row from the latest-analysis index.
        "saved_analysis": _saved_analysis_meta(repo, game_id, owner),
    }


def _saved_analysis_meta(repo: GameStore, game_id: str, owner: str) -> dict[str, Any] | None:
    meta = repo.latest_analysis_meta(game_id, owner)
    if meta is None:
        return None
    analyzed_at = meta["analyzed_at"]
    return {**meta, "analyzed_at": analyzed_at.isoformat() if analyzed_at else None}


class ClassifySavePayload(BaseModel):
    game_id: str = ""
    request_id: UUID = Field(default_factory=uuid4)
    # The browser engine's identity and search settings (ENGINE_ID in stockfish-provider.js).
    engine: str = Field(min_length=1, max_length=120)
    depth: int | None = None
    positions: list[dict[str, Any]] | None = Field(default=None, max_length=MAX_ANALYSIS_POSITIONS)
    maia_assessments: list[dict[str, Any]] | None = Field(
        default=None, max_length=MAX_ANALYSIS_POSITIONS
    )


@router.post("/analyze/classify-save")
@limiter.limit("10/minute")
def analyze_classify_save(
    request: Request,
    body: ClassifySavePayload,
    owner: str = Depends(current_owner),
    repo: AnalyzeRoutes = Depends(get_repository),
) -> dict[str, Any]:
    """Classify + persist a game from browser-computed per-position evals.

    Browser-compute fast path: the browser already ran Stockfish (per-position
    evals) and optionally Maia3 (move assessments), so the server only
    validates the payload, applies the precomputed evals, classifies each move
    once (``classify_move`` stays the single source of truth, via the shared
    ``classify_precomputed_game`` helper), persists with batched writes, and
    serializes. No engine or model compute runs here.

    Per-phase server timings ride back as ``server_timings_ms`` so the UI can
    show classifying vs saving honestly instead of one "classifying" label."""
    if not body.game_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="game_id is required")
    # Persisting analysis writes to the game; gate on ownership so a browser can't
    # classify-save into another profile's game by passing its id.
    timings_ms: dict[str, int] = {}
    mark = time.perf_counter()
    owned = repo.claim_or_verify_game(body.game_id, owner)
    timings_ms["ownership_ms"] = int((time.perf_counter() - mark) * 1000)
    if not owned:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="game not found")
    saved = repo.load_analysis_save(body.game_id, str(body.request_id))
    if saved is not None:
        return analysis_result_to_payload(saved)
    if not isinstance(body.positions, list):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="positions must be a list"
        )
    mark = time.perf_counter()
    # D-03: bounded typed contract over the untrusted per-position payload.
    # A non-numeric score, malformed PV/UCI, out-of-range depth/nodes/mate, or
    # a non-object item is a readable 400 with the offending field — never a
    # 500, and always before any write (no partial saves).
    try:
        validated = validate_position_payload(body.positions)
    except PositionPayloadError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    position_map: dict[str, dict[str, Any]] = {}
    for item in validated:
        if item["fen"] in position_map and position_map[item["fen"]] != item:
            raise HTTPException(status_code=400, detail="conflicting evaluations for the same position")
        position_map[item["fen"]] = item
    if not position_map:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="positions are required"
        )
    timings_ms["validate_ms"] = int((time.perf_counter() - mark) * 1000)

    engine_name = body.engine.strip()
    resolved_depth = (
        int(body.depth)
        if body.depth is not None
        else owner_stockfish_depth(repo, owner)
    )
    resolved_depth = max(1, min(resolved_depth, 60))

    mark = time.perf_counter()
    try:
        brilliant_analyzer = _brilliant_analyzer_from_client(body.maia_assessments)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    timings_ms["maia_validate_ms"] = int((time.perf_counter() - mark) * 1000)

    mark = time.perf_counter()
    game = repo.load_game(body.game_id, owner_user_id=owner)
    timings_ms["load_game_ms"] = int((time.perf_counter() - mark) * 1000)
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="game not found")

    mark = time.perf_counter()
    try:
        result = classify_precomputed_game(
            game,
            position_map,
            engine_name=engine_name,
            depth=resolved_depth,
            brilliant_analyzer=brilliant_analyzer,
            maia_rating=owner_maia_rating(repo, owner),
        )
    except MissingEvaluationError as exc:
        # Incomplete client payload (a position was never evaluated).
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except PositionPayloadError as exc:
        # Conflicting duplicate evaluations and other payload faults: same
        # readable-4xx contract (D-03).
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    timings_ms["classify_ms"] = int((time.perf_counter() - mark) * 1000)

    mark = time.perf_counter()
    result.save_id = str(body.request_id)
    repo.save_game(game, result, owner_user_id=owner)
    timings_ms["save_game_ms"] = int((time.perf_counter() - mark) * 1000)

    mark = time.perf_counter()
    payload = analysis_result_to_payload(result)
    timings_ms["serialize_ms"] = int((time.perf_counter() - mark) * 1000)
    payload["server_timings_ms"] = timings_ms
    return payload


# ---- History reads ---------------------------------------------------------


def _parse_cursor(cursor: str | None) -> tuple[datetime, str] | None:
    if not cursor:
        return None
    analyzed_at, sep, game_id = cursor.partition("|")
    if not sep or not analyzed_at or not game_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="invalid cursor"
        )
    try:
        instant = datetime.fromisoformat(analyzed_at.replace("Z", "+00:00"))
        if instant.tzinfo is None or instant.utcoffset() is None:
            raise ValueError("cursor timestamp must be timezone-aware")
    except ValueError:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="invalid cursor")
    return instant, game_id


@router.get("/analyses")
def list_analyses(
    owner: str = Depends(current_owner),
    repo: GameStore = Depends(get_repository),
    limit: int = 50,
    cursor: str | None = None,
    lichess_id: str | None = None,
) -> dict[str, Any]:
    """This owner's analyzed games (latest analysis per game, newest first).

    D-05: fixed page size with a stable keyset cursor — pass the returned
    ``next_cursor`` to fetch the next page (no gaps or repeats at equal
    timestamps). ``limit`` is clamped server-side (1–200)."""
    analyses, next_cursor = repo.list_analyzed_games(
        owner_user_id=owner, limit=limit, cursor=_parse_cursor(cursor), lichess_id=lichess_id
    )
    return {
        "analyses": analyses,
        "next_cursor": (
            "{0}|{1}".format(next_cursor[0].isoformat().replace("+00:00", "Z"), next_cursor[1]) if next_cursor is not None else None
        ),
    }


@router.get("/analyses/{game_id}/saves/{request_id}/status")
def analysis_save_status(
    game_id: str,
    request_id: UUID,
    owner: str = Depends(current_owner),
    repo: GameStore = Depends(get_repository),
) -> dict[str, bool]:
    return {"saved": repo.has_analysis_save(game_id, str(request_id), owner)}


@router.get("/analyses/{game_id}")
def recall_analysis(
    game_id: str,
    owner: str = Depends(current_owner),
    repo: GameStore = Depends(get_repository),
) -> dict[str, Any]:
    """Recall the latest saved analysis for one of this owner's games. A foreign or
    unanalyzed game is 404 (the owner-scoped load returns None either way)."""
    result = repo.load_latest_analysis_result(game_id, owner_user_id=owner)
    if result is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="no saved analysis for that game"
        )
    if result.quality and result.quality.get("move_snapshot_missing"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail="Saved analysis has no move snapshot. Analyze this game again.")
    return {**analysis_result_to_payload(result), "pgn": repo.load_analysis_pgn(game_id, owner)}


class AnalysisStudyPayload(BaseModel):
    pgn: str = Field(min_length=1, max_length=PGN_LIMITS.max_chars)


@router.put("/analyses/{game_id}/pgn")
def save_analysis_study(
    game_id: str,
    body: AnalysisStudyPayload,
    owner: str = Depends(current_owner),
    repo: GameStore = Depends(get_repository),
) -> dict[str, bool]:
    # The game's start and mainline only: the moves' evaluations and the analysis
    # snapshot are not needed to check that the study keeps the analyzed game.
    mainline = repo.analyzed_mainline(game_id, owner)
    if mainline is None:
        raise HTTPException(status_code=404, detail="no saved analysis for that game")
    initial_fen, game_ucis = mainline
    try:
        study = ChessCore().import_single_pgn(body.pgn)
        if (study.initial_fen != initial_fen or
                [m.uci for m in study.moves[:len(game_ucis)]] != game_ucis):
            raise ValueError("Study PGN must keep the analyzed game's mainline")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"saved": repo.save_analysis_pgn(game_id, body.pgn, owner)}


@router.delete("/analyses/{game_id}")
@limiter.limit("60/minute")
def delete_analyses(
    request: Request,
    game_id: str,
    owner: str = Depends(current_owner),
    repo: GameStore = Depends(get_repository),
) -> dict[str, bool]:
    """Delete every saved analysis for one of this owner's games. A foreign or
    unanalyzed game is 404, so a stale row in the UI reports rather than
    silently lying about what it removed. The game row itself is kept."""
    removed = repo.delete_analysis_results(game_id, owner_user_id=owner)
    if not removed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="no saved analysis for that game",
        )
    return {"deleted": True, "removed": removed}
