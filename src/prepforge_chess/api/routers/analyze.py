"""PGN imports, browser review storage and owner-scoped history."""
from __future__ import annotations

from collections import Counter
from datetime import datetime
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
from prepforge_chess.services.app_settings import owner_stockfish_depth
from prepforge_chess.services.browser_compute import (
    PositionPayloadError,
    review_snapshot,
    validate_position_payload,
)
from prepforge_chess.services.pgn_import import PgnImportService
from prepforge_chess.services.browser_compute import MissingEvaluationError
from prepforge_chess.core.models import MoveClassification
from prepforge_chess.storage.ports import AnalyzeRoutes, GameStore, UnitOfWork
from prepforge_chess.storage.prep_trees import active_prep_trees, active_prep_trees_version

router = APIRouter(prefix="/api", tags=["analyze"])




def _read_pgn_for_analysis(
    repo: GameStore,
    pgn_text: str,
    owner: str,
    *,
    mode: str = "single",
    select_index: int | None = None,
) -> tuple[str | None, dict[str, Any], str]:
    """Read the pasted PGN with explicit multi-game semantics (F-04); nothing is stored.

    Each game reports its own outcome (new / already present / failed), and the game
    selected for analysis is always named. Returns ``(game_id, import_summary,
    selected_game_pgn)``: the id only when the owner has the game, and the selected
    game's own text, the only PGN a caller may parse as that game. Raises ValueError
    (→ 400) with a readable message otherwise.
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
    statuses = service.look_up(parsed, owner)
    games_summary = [
        {
            "index": s.index,
            "pgn": parsed[s.index].text if mode == "multi" and s.status != "failed" else None,
            "game_id": s.game_id,
            "status": s.status,
            "white": s.white,
            "black": s.black,
            "error": s.error,
            "left_out": parsed[s.index].game.cut if parsed[s.index].game else [],
        }
        for s in statuses
    ]
    if mode == "single":
        selected = statuses[0]
    else:
        if select_index is None:
            select_index = next((s.index for s in statuses if s.status != "failed"), 0)
        if select_index < 0 or select_index >= len(statuses):
            raise ValueError(
                "select_index {0} is out of range ({1} games).".format(
                    select_index, len(statuses)
                )
            )
        selected = statuses[select_index]
    selected_pgn = parsed[selected.index].text or ""
    if selected.status == "failed":
        raise ValueError("Game {0} could not be read: {1}".format(selected.index + 1, selected.error))
    counts = Counter(s.status for s in statuses)
    import_summary = {
        "mode": mode,
        "total_games": total,
        "new_count": counts["new"],
        "existing_count": counts["existing"],
        "failed_count": counts["failed"],
        "selected_index": selected.index,
        "selected_game_id": selected.game_id,
        "games": games_summary,
    }
    return selected.game_id, import_summary, selected_pgn


@router.get("/analyze/book", response_model=dict[str, Any])
def analyze_book(
    request: Request,
    response: Response,
    owner: str = Depends(current_owner),
    repo: UnitOfWork = Depends(get_repository),
) -> Any:
    """The book Analyze walks a game against: every repertoire in the caller’s
    mixed training queue, as ``{id, parent_id, uci, depth, is_enabled, is_mainline}`` nodes. No
    SAN, FEN, evaluations or training state: the coach names a book move from the
    position it already holds. A 304 when the browser already holds this book."""
    version = active_prep_trees_version(repo.engine, owner, shared=True)
    return conditional_get(request, response, "book", owner, version) or {
        "repertoires": active_prep_trees(repo.engine, owner, shared=True)
    }


class PreparePayload(BaseModel):
    pgn: str = Field(default="", max_length=PGN_LIMITS.max_chars)
    # F-04: "single" (default) rejects multi-game pastes; "multi" reads every game
    # with per-game status and analyzes the one named by ``select_index``.
    mode: Literal["single", "multi"] = "single"
    select_index: int | None = Field(default=None, ge=0, le=PGN_LIMITS.max_analysis_games)


@router.post("/analyze/prepare")
@limiter.limit("10/minute")
def analyze_prepare(
    request: Request,
    body: PreparePayload,
    owner: str = Depends(current_owner),
    repo: AnalyzeRoutes = Depends(get_repository),
) -> dict[str, Any]:
    """Read a PGN, and say which of its games this account has and what was saved of
    the selected one."""
    try:
        game_id, import_summary, game_pgn = _read_pgn_for_analysis(
            repo, body.pgn, owner, mode=body.mode, select_index=body.select_index
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    return {
        "game_id": game_id,
        # The analyzed game alone, so the client can re-parse ITS branches without
        # splitting the paste itself (and without ever parsing the other games).
        "pgn": game_pgn,
        "import_summary": import_summary,
        # The latest saved analysis of this game (engine, depth, whether Maia ran),
        # or null. The browser reopens it instead of searching the whole game again
        # when it already covers this run. One row from the latest-analysis index.
        "saved_analysis": game_id and _saved_analysis_meta(repo, game_id, owner),
    }


def _saved_analysis_meta(repo: GameStore, game_id: str, owner: str) -> dict[str, Any] | None:
    meta = repo.latest_analysis_meta(game_id, owner)
    if meta is None:
        return None
    analyzed_at = meta["analyzed_at"]
    return {**meta, "analyzed_at": analyzed_at.isoformat() if analyzed_at else None}


class ReviewGrade(BaseModel):
    uci: str = Field(max_length=5)
    classification: MoveClassification
    generated_comment: str = Field(max_length=1024)


class ReviewMaia(BaseModel):
    available: bool
    rating: int | None = Field(default=None, ge=0, le=4000)


class ReviewSavePayload(BaseModel):
    grades: list[ReviewGrade] = Field(default_factory=list, max_length=MAX_ANALYSIS_POSITIONS)
    maia: ReviewMaia = ReviewMaia(available=False)
    # The reviewed game: its id when the account has it, and its PGN, which stores it if not.
    game_id: str | None = None
    pgn: str = Field(default="", max_length=PGN_LIMITS.max_chars)
    request_id: UUID = Field(default_factory=uuid4)
    # The browser engine's identity and search settings (ENGINE_ID in stockfish-provider.js).
    engine: str = Field(min_length=1, max_length=120)
    depth: int | None = None
    positions: list[dict[str, Any]] | None = Field(default=None, max_length=MAX_ANALYSIS_POSITIONS)


@router.post("/analyze/save")
@limiter.limit(f"{PGN_LIMITS.max_analysis_games}/minute")
def save_review(
    request: Request,
    body: ReviewSavePayload,
    owner: str = Depends(current_owner),
    repo: AnalyzeRoutes = Depends(get_repository),
) -> dict[str, Any]:
    """Validate the browser's grades against the archived mainline and store one snapshot."""
    archive = PgnImportService(repo)
    game_id = body.game_id if body.game_id and repo.claim_or_verify_game(body.game_id, owner) else None
    unstored = None
    if game_id is None:
        if not body.pgn:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="game not found")
        try:
            (read,) = archive.look_up(archive.parse_text(body.pgn), owner)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="pgn must hold one game") from exc
        if read.error:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=read.error)
        game_id, unstored = read.game_id, read.game
    saved = repo.load_analysis_save(game_id, str(body.request_id)) if game_id else None
    if saved is not None:
        return analysis_result_to_payload(saved)
    if not isinstance(body.positions, list):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="positions must be a list"
        )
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

    engine_name = body.engine.strip()
    resolved_depth = (
        int(body.depth)
        if body.depth is not None
        else owner_stockfish_depth(repo, owner)
    )
    resolved_depth = max(1, min(resolved_depth, 60))

    game = repo.load_game(game_id, owner_user_id=owner) if game_id else unstored
    if game is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="game not found")

    try:
        result = review_snapshot(
            game,
            position_map,
            engine_name=engine_name,
            depth=resolved_depth,
            grades=body.grades,
            maia_available=body.maia.available,
            maia_rating=body.maia.rating,
        )
    except MissingEvaluationError as exc:
        # Incomplete client payload (a position was never evaluated).
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except PositionPayloadError as exc:
        # Conflicting duplicate evaluations and other payload faults: same
        # readable-4xx contract (D-03).
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if game_id is None:  # kept with its first review
        game.id = result.game_id = archive.keep(game, owner)
    result.save_id = str(body.request_id)
    repo.save_game(game, result, owner_user_id=owner)

    payload = analysis_result_to_payload(result)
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
    """Delete one of this owner's analyzed games with every saved analysis of it.
    A foreign or unanalyzed game is 404, so a stale row in the UI reports rather
    than silently lying about what it removed."""
    removed = repo.delete_analyzed_game(game_id, owner)
    if not removed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="no saved analysis for that game",
        )
    return {"deleted": True, "removed": removed}
