"""Scout's read of the caller's own repertoire trees: the preparation book
(``storage.prep_trees``), one request for every active repertoire."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request, Response

from prepforge_chess.api.conditional import conditional_get
from prepforge_chess.api.deps import current_owner, get_repository
from prepforge_chess.storage.ports import UnitOfWork
from prepforge_chess.storage.prep_trees import active_prep_trees, active_prep_trees_version

router = APIRouter(prefix="/api/scout", tags=["scout"])


@router.get("/trees", response_model=dict[str, Any])
def scout_trees(
    request: Request,
    response: Response,
    owner: str = Depends(current_owner),
    repo: UnitOfWork = Depends(get_repository),
) -> Any:
    """Every active repertoire the caller owns, with its tree as
    ``{id, parent_id, uci, depth, is_enabled, is_mainline}`` nodes; a 304 when
    the browser already holds this book."""
    version = active_prep_trees_version(repo.engine, owner)
    return conditional_get(request, response, "book", owner, version) or {
        "repertoires": active_prep_trees(repo.engine, owner)
    }
