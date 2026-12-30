"""Lichess account linking.

Lichess is NOT a login here -- an authenticated (email) user links their Lichess
account so their games can feed their training. The browser fetches the games;
this server talks to Lichess only to complete the link. The OAuth2 PKCE flow reuses the existing
``services.lichess_oauth`` helpers; the resulting token is stored **encrypted at
rest** in ``linked_accounts``.

The short-lived PKCE state/verifier is carried across the redirect in an
encrypted, HttpOnly cookie (``pf_lichess_oauth``) rather than server-side state,
so the flow works across multiple workers without a shared store.
"""
from __future__ import annotations

import json
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from prepforge_chess.core.limits import MAX_FETCH, MAX_IDENTITIES
from prepforge_chess.api.config import Settings, get_settings
from prepforge_chess.api.db import get_db
from prepforge_chess.api.deps import current_owner, current_user, current_user_optional, get_repository
from prepforge_chess.api.models import LinkedAccount, User
from prepforge_chess.api.ratelimit import limiter
from prepforge_chess.api.security import decrypt_token, encrypt_token
from prepforge_chess.services import lichess_games, workflows
from prepforge_chess.services.lichess_oauth import (
    LichessOAuthError,
    build_authorize_url,
    code_challenge_for,
    exchange_code,
    fetch_username,
    generate_code_verifier,
    generate_state,
    revoke_token,
)
from prepforge_chess.storage.ports import CompareRoutes, SettingsStore

# Per-owner key for the "you just finished a game" watcher's de-dup marker.
_LAST_SEEN_KEY = "lichess.last_seen_game_id"

router = APIRouter(prefix="/api/lichess", tags=["lichess"])

PROVIDER = "lichess"
_FLOW_COOKIE = "pf_lichess_oauth"


class LinkedAccountOut(BaseModel):
    id: str
    username: str
    is_primary: bool


class LinkStatus(BaseModel):
    linked: bool
    username: str | None = None
    accounts: list[LinkedAccountOut] = []


def _redirect_uri(request: Request) -> str:
    base = str(request.base_url).rstrip("/")
    return f"{base}/api/lichess/callback"


def _end_flow(url: str) -> RedirectResponse:
    """Redirect back to the app and drop the one-shot PKCE flow cookie."""
    response = RedirectResponse(url, status_code=status.HTTP_303_SEE_OTHER)
    response.delete_cookie(_FLOW_COOKIE, path="/")
    return response


def _oauth_failure(error: str) -> RedirectResponse:
    return _end_flow(f"/?oauth_error={error}")


def _access_token(link: LinkedAccount) -> str | None:
    if not link.encrypted_token:
        return None
    try:
        return json.loads(decrypt_token(link.encrypted_token)).get("access_token")
    except Exception:  # noqa: BLE001 - a rotated key: this token is unusable
        return None


def revoke_later(tasks: BackgroundTasks, link: LinkedAccount) -> None:
    """Forgetting a token leaves it working at Lichess, so end it there too, after the reply."""
    token = _access_token(link)
    if token:
        tasks.add_task(revoke_token, token)


def _links_for(db: Session, user_id: str) -> list[LinkedAccount]:
    return list(
        db.scalars(
            select(LinkedAccount)
            .where(LinkedAccount.user_id == user_id, LinkedAccount.provider == PROVIDER)
            .order_by(LinkedAccount.created_at, LinkedAccount.id)
        )
    )


def _self_links(db: Session, user_id: str) -> list[LinkedAccount]:
    """Every linked identity, primary first ("self")."""
    return sorted(_links_for(db, user_id), key=lambda link: not link.is_primary)


def _link_for(db: Session, user_id: str) -> LinkedAccount | None:
    return next(iter(_self_links(db, user_id)), None)


def _owned_link(db: Session, user_id: str, account_id: str) -> LinkedAccount:
    link = db.scalar(
        select(LinkedAccount).where(
            LinkedAccount.id == account_id,
            LinkedAccount.user_id == user_id,
            LinkedAccount.provider == PROVIDER,
        )
    )
    if link is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="unknown linked account")
    return link


def _link_status(db: Session, user_id: str) -> LinkStatus:
    links = _links_for(db, user_id)
    if not links:
        return LinkStatus(linked=False, username=None, accounts=[])
    primary = next((link for link in links if link.is_primary), links[0])
    return LinkStatus(
        linked=True,
        username=primary.provider_user_id,
        accounts=[
            LinkedAccountOut(id=a.id, username=a.provider_user_id, is_primary=bool(a.is_primary))
            for a in links
        ],
    )


def _lock_linked_accounts(db: Session, user_id: str) -> None:
    """Serialize primary/link/unlink mutations on their common owner row.

    A no-op UPDATE takes a SQLite write lock and a PostgreSQL row lock.
    Queries after it must reload objects possibly cached before waiting.
    """
    db.execute(update(User).where(User.id == user_id).values(id=User.id))
    db.expire_all()


def _demote_others(db: Session, user_id: str, keep_id: str) -> None:
    for link in _links_for(db, user_id):
        if link.id != keep_id and link.is_primary:
            link.is_primary = False


@router.get("")
def status_(user: User = Depends(current_user), db: Session = Depends(get_db)) -> LinkStatus:
    return _link_status(db, user.id)


class SetPrimaryBody(BaseModel):
    account_id: str


@router.post("/primary")
def set_primary(
    body: SetPrimaryBody,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> LinkStatus:
    _lock_linked_accounts(db, user.id)
    link = _owned_link(db, user.id, body.account_id)
    link.is_primary = True
    _demote_others(db, user.id, link.id)
    db.commit()
    return _link_status(db, user.id)


@router.get("/login")
def login(
    request: Request,
    user: User | None = Depends(current_user_optional),
    settings: Settings = Depends(get_settings),
) -> Response:
    if user is None:
        return _oauth_failure("lichess_signed_out")
    verifier = generate_code_verifier()
    state = generate_state()
    url = build_authorize_url(
        redirect_uri=_redirect_uri(request),
        state=state,
        code_challenge=code_challenge_for(verifier),
    )
    response = RedirectResponse(url, status_code=status.HTTP_307_TEMPORARY_REDIRECT)
    flow = encrypt_token(json.dumps({"state": state, "verifier": verifier, "uid": user.id}))
    response.set_cookie(
        key=_FLOW_COOKIE,
        value=flow,
        max_age=600,  # 10 min: the user has to approve on lichess.org
        httponly=True,
        secure=settings.is_production,
        samesite="lax",
        path="/",
    )
    return response


@router.get("/callback")
def callback(
    request: Request,
    code: str = "",
    state: str = "",
    error: str = "",
    user: User | None = Depends(current_user_optional),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    if error == "access_denied":
        return _end_flow("/?lichess=cancelled")
    if user is None:
        return _oauth_failure("lichess_signed_out")
    raw = request.cookies.get(_FLOW_COOKIE)
    if not raw:
        return _oauth_failure("lichess_flow_expired")
    try:
        flow = json.loads(decrypt_token(raw))
    except Exception:  # noqa: BLE001 - any tamper/expiry -> reject
        return _oauth_failure("lichess_flow_invalid")

    # Bind the flow to this session: state must match and the flow must belong to
    # the logged-in user (it was minted for them).
    if not code or not state or state != flow.get("state") or flow.get("uid") != user.id:
        return _oauth_failure("lichess_state_mismatch")

    try:
        token = exchange_code(
            code=code, code_verifier=flow["verifier"], redirect_uri=_redirect_uri(request)
        )
        username = fetch_username(token["access_token"])
    except LichessOAuthError:
        return _oauth_failure("lichess_provider_error")

    # External requests finish before taking the database mutation lock.
    _lock_linked_accounts(db, user.id)
    # Lichess names are one account in any capitalisation, and Lichess lets a player
    # change theirs.
    same_name = (
        LinkedAccount.provider == PROVIDER,
        func.lower(LinkedAccount.provider_user_id) == username.lower(),
    )
    # Refuse to attach a Lichess identity already linked to a different account.
    # A guest's hold on it gives way: that browser may never come back.
    others = db.scalars(
        select(LinkedAccount).where(*same_name, LinkedAccount.user_id != user.id)
    ).all()
    if any(db.get(User, other.user_id).email is not None for other in others):
        return _oauth_failure("lichess_account_taken")
    for other in others:
        db.delete(other)
    db.flush()

    encrypted = encrypt_token(json.dumps(token))
    same_identity = db.scalar(
        select(LinkedAccount).where(*same_name, LinkedAccount.user_id == user.id)
    )
    if same_identity is not None:
        # Relinking an identity refreshes its token and makes it primary.
        link = same_identity
        link.provider_user_id = username
        link.encrypted_token = encrypted
        link.is_primary = True
    else:
        link = LinkedAccount(
            user_id=user.id,
            provider=PROVIDER,
            provider_user_id=username,
            encrypted_token=encrypted,
            is_primary=not _links_for(db, user.id),
        )
        db.add(link)
    try:
        db.flush()
        if link.is_primary:
            _demote_others(db, user.id, link.id)
        db.commit()
    except IntegrityError:
        # Another user linked this identity between our check and the commit
        # (the lock above is per user, the identity index is global).
        db.rollback()
        return _oauth_failure("lichess_account_taken")
    return _end_flow("/?lichess=linked")


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
def unlink_one(
    account_id: str, tasks: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> Response:
    _lock_linked_accounts(db, user.id)
    link = _owned_link(db, user.id, account_id)
    was_primary = bool(link.is_primary)
    revoke_later(tasks, link)
    db.delete(link)
    db.flush()
    if was_primary:
        remaining = _links_for(db, user.id)
        if remaining:
            remaining[0].is_primary = True
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def unlink(
    tasks: BackgroundTasks, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> Response:
    _lock_linked_accounts(db, user.id)
    link = _link_for(db, user.id)
    if link is not None:
        revoke_later(tasks, link)
        db.delete(link)
        db.flush()
        remaining = _links_for(db, user.id)
        if remaining and not any(r.is_primary for r in remaining):
            remaining[0].is_primary = True
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---- Opening explorer token --------------------------------------------------
# explorer.lichess.ovh dropped anonymous access in early 2026 (DDoS mitigation). The
# browser calls it directly with the caller's own linked-account token: this server
# never requests Lichess data. The token carries no scopes, so it reads nothing a
# signed-out visitor could not.


@router.get("/explorer-token")
def explorer_token(
    response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)
) -> dict:
    """The first usable OAuth token across ALL linked identities, primary first.

    The explorer only needs *a* token, so one account whose token can no longer
    be decrypted (key rotation) must not disable the explorer while
    another linked account still has a working one."""
    response.headers["Cache-Control"] = "no-store"
    links = _self_links(db, user.id)
    for link in links:
        token = _access_token(link)
        if token:
            return {"token": token}
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail=(
            "your Lichess connection expired - reconnect it in Settings to use the opening explorer"
            if links
            else "link your Lichess account to use the opening explorer"
        ),
    )


# ---- Game compare ------------------------------------------------------------
# The browser fetches public games from Lichess and posts their PGN here; linked
# and external usernames are both accepted. Only games posted for a server-verified
# linked identity may become automatic training evidence. Comparison matches the
# caller's own repertoires, and the "you just finished a game" marker lives per-owner.

# One identity's export: 50 games of PGN stay far below this.
_MAX_SOURCE_PGN_CHARS = 2 * 1024 * 1024


class CompareSource(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    pgn: str = Field(max_length=_MAX_SOURCE_PGN_CHARS)


class CompareBody(BaseModel):
    purpose: Literal["check", "catch_up", "refresh"] = "check"
    count: int = 10
    sources: list[CompareSource] = Field(min_length=1, max_length=2 * MAX_IDENTITIES)


@router.post("/compare")
@limiter.limit("30/minute")
def compare(
    request: Request,
    body: CompareBody,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    repo: CompareRoutes = Depends(get_repository),
) -> dict:
    """Match the posted games against THIS owner's repertoires: the newest
    ``count`` across every source, deduped by game id; each game carries
    ``source_account``. A game where a linked identity left its own prep becomes
    a recall miss on the forgotten node, so it leads the next smart session."""
    owner = user.id
    count = max(1, min(MAX_FETCH, body.count))
    verified_usernames = frozenset(
        link.provider_user_id for link in _links_for(db, owner) if link.provider_user_id
    )
    # End the link read's transaction before the trees load on the repository.
    db.commit()
    pairs = lichess_games.compare_games(
        repo, [(source.username.strip(), source.pgn) for source in body.sources], count,
        owner_user_id=owner, verified_usernames=verified_usernames, per_source=body.purpose == "catch_up",
    )
    summaries = [s for s, _ in pairs]
    misses_recorded = workflows.record_game_training_evidence(
        repo, summaries, owner_user_id=owner, verified_usernames=verified_usernames, read_only=body.purpose == "refresh",
    )
    return {
        "count": len(summaries),
        "misses_recorded": misses_recorded,
        "sources": sorted({source for _, source in pairs}),
        "games": [
            {
                "lichess_id": s.lichess_id,
                "white": s.white,
                "black": s.black,
                "result": s.result,
                "user_color": s.user_color,
                "in_repertoire": s.in_repertoire,
                "matched_plies": s.matched_plies,
                "departure_ply": s.departure_ply,
                "departure_move_uci": s.departure_move_uci,
                "departure_reason": s.departure_reason,
                "repertoire_id": s.repertoire_id,
                "repertoire_name": s.repertoire_name,
                "shared": s.shared,
                "move_san_history": s.move_san_history,
                "expected_move_uci": s.expected_move_uci,
                "expected_move_san": s.expected_move_san,
                "expected_node_id": s.expected_node_id,
                "last_matched_node_id": s.last_matched_node_id,
                "reentry_ply": s.reentry_ply,
                "reentry_node_ids": list(s.reentry_node_ids),
                "training_recorded": s.training_recorded,
                "training_queued": s.training_queued,
                "reviewed_since": s.reviewed_since,
                "source_account": source,
                "finished_at": s.finished_at,
            }
            for (s, source) in pairs
        ],
    }


class MarkSeenBody(BaseModel):
    lichess_id: str | None = None


@router.get("/seen")
def last_seen(
    owner: str = Depends(current_owner), repo: SettingsStore = Depends(get_repository)
) -> dict:
    """The latest game this owner has acknowledged (None before the first)."""
    return {"lichess_id": repo.get_user_setting(owner, _LAST_SEEN_KEY)}


@router.post("/seen")
def mark_seen(
    body: MarkSeenBody,
    owner: str = Depends(current_owner),
    repo: SettingsStore = Depends(get_repository),
) -> dict:
    """Record the latest game this owner has acknowledged, so the watcher stops
    re-surfacing it as new."""
    if body.lichess_id:
        repo.set_user_setting(owner, _LAST_SEEN_KEY, body.lichess_id)
    return {"ok": True}
