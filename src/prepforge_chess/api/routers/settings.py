"""Per-owner analysis preferences.

The only persistent user preferences in the browser-compute model are the
Stockfish **depth** the browser runs its analysis at and the Maia3 rating pin;
``/api/analyze/prepare`` echoes them back as hints the SPA's WASM engines use.
They live per owner in ``user_settings`` (one row per key), so one tenant's
preference never changes another's analysis.

The Games and Scout source pickers live there too: an account's sources follow
it to another device and never pass to the next account in the same browser.
"""
from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints

from prepforge_chess.api.deps import current_owner, get_repository
from prepforge_chess.services.app_settings import (
    MAIA_RATING_KEY,
    MAIA_RATING_MAX,
    MAIA_RATING_MIN,
    STOCKFISH_DEPTH_DEFAULT,
    STOCKFISH_DEPTH_KEY,
    STOCKFISH_DEPTH_MAX,
    STOCKFISH_DEPTH_MIN,
    clamp_maia_rating,
    clamp_stockfish_depth,
    owner_maia_rating,
    owner_stockfish_depth,
)
from prepforge_chess.storage.ports import SettingsStore

router = APIRouter(prefix="/api", tags=["settings"])

_DEPTH_RANGE = {
    "min": STOCKFISH_DEPTH_MIN,
    "max": STOCKFISH_DEPTH_MAX,
    "default": STOCKFISH_DEPTH_DEFAULT,
}

_MAIA_RATING_RANGE = {"min": MAIA_RATING_MIN, "max": MAIA_RATING_MAX}

# One picker's selection, as the SPA's source composer models it: linked accounts
# (all, a subset by id, or none) plus added Lichess usernames.
_SOURCE_KEYS = {"games_source": "sources.games", "scout_source": "sources.scout"}
_SourceName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]


class SourceSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    linkedMode: Literal["all", "subset", "none"]
    accountIds: list[_SourceName] = Field(default_factory=list, max_length=20)
    external: list[_SourceName] = Field(default_factory=list, max_length=20)


def _settings_payload(repo: SettingsStore, owner: str) -> dict[str, Any]:
    sources = repo.get_user_settings(owner, tuple(_SOURCE_KEYS.values()))
    return {
        "stockfish_depth": owner_stockfish_depth(repo, owner),
        "stockfish_depth_range": dict(_DEPTH_RANGE),
        # Maia3's rating conditioning: ``None`` = AUTO (the browser matches the
        # player's linked Lichess rating, falling back to its own default).
        "maia_rating": owner_maia_rating(repo, owner),
        "maia_rating_range": dict(_MAIA_RATING_RANGE),
        # ``None`` = never picked: the SPA applies its per-page default.
        **{field: sources.get(key) for field, key in _SOURCE_KEYS.items()},
        # Engines run in the user's browser (WASM); the server stores data, never
        # computes chess — so there is no server-side engine to report on.
        "compute": "browser",
    }


@router.get("/settings")
def get_settings(
    owner: str = Depends(current_owner),
    repo: SettingsStore = Depends(get_repository),
) -> dict[str, Any]:
    """This owner's analysis preferences (read-only)."""
    return _settings_payload(repo, owner)


class UpdateSettingsBody(BaseModel):
    # StrictInt so a JSON bool/float/string is a 422 request error rather than being
    # silently coerced (``true`` -> depth 1, ``16.5`` -> 16). An out-of-range *integer*
    # is clamped (not rejected).
    stockfish_depth: StrictInt | None = None
    # An integer pins Maia3 to that rating (clamped to the model's range); the literal
    # ``"auto"`` clears the pin back to match-the-player. ``None`` = field omitted.
    maia_rating: StrictInt | Literal["auto"] | None = None
    games_source: SourceSelection | None = None
    scout_source: SourceSelection | None = None


@router.post("/settings")
def update_settings(
    body: UpdateSettingsBody,
    owner: str = Depends(current_owner),
    repo: SettingsStore = Depends(get_repository),
) -> dict[str, Any]:
    """Persist this owner's analysis preferences and return the refreshed payload."""
    with repo.engine.begin() as conn:
        if body.stockfish_depth is not None:
            repo.write_user_setting(
                conn, owner, STOCKFISH_DEPTH_KEY, clamp_stockfish_depth(body.stockfish_depth)
            )
        if body.maia_rating is not None:
            rating = None if body.maia_rating == "auto" else clamp_maia_rating(body.maia_rating)
            repo.write_user_setting(conn, owner, MAIA_RATING_KEY, rating)
        for field, key in _SOURCE_KEYS.items():
            selection = getattr(body, field)
            if selection is not None:
                repo.write_user_setting(conn, owner, key, selection.model_dump())
    return _settings_payload(repo, owner)
