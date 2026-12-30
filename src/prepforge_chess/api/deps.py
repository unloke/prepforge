"""Request dependencies: resolve the current user from the session cookie."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from prepforge_chess.api.config import Settings, get_settings
from prepforge_chess.api.db import get_db, get_engine
from prepforge_chess.api.models import AuthSession, User
from prepforge_chess.api.security import hash_session_token
from prepforge_chess.core.text import UNSTORABLE_TEXT, is_storable
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

# Only refresh a session's last_seen_at at most this often. Without it, every
# authenticated request issues a write transaction (a real Postgres bottleneck
# under load); the field only needs minute-granularity for idle-expiry.
_LAST_SEEN_REFRESH = timedelta(minutes=5)


async def storable_text(request: Request) -> None:
    """Every route's text rule: a character PostgreSQL cannot store is the caller's
    400, not a failed INSERT. JSON can only spell one as an escape, so a body
    without ``\\u0000`` or ``\\ud`` is not decoded a second time."""
    if "\x00" in "".join(request.query_params.values()):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=UNSTORABLE_TEXT)
    body = (await request.body()).lower()
    if b"\\u0000" in body or b"\\ud" in body:
        try:
            stored = is_storable(await request.json())
        except ValueError:
            return  # not JSON: the route answers that
        if not stored:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=UNSTORABLE_TEXT)


def current_user_optional(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User | None:
    token = request.cookies.get(settings.session_cookie_name)
    if not token:
        return None
    session = db.get(AuthSession, hash_session_token(token))
    if session is None:
        return None
    now = datetime.now(timezone.utc)
    last_seen = session.last_seen_at
    if last_seen is None or now - last_seen >= timedelta(days=settings.session_ttl_days):
        db.delete(session)
        db.commit()
        return None
    if last_seen is None or now - last_seen >= _LAST_SEEN_REFRESH:
        session.last_seen_at = now
        db.commit()
    user = db.get(User, session.user_id)
    # Release the auth read's pooled connection now. Left open, it stays checked
    # out for the whole request while the route borrows more connections, and
    # enough concurrent requests then exhaust the pool waiting on each other.
    db.commit()
    request.state.user = user
    return user


# The account the page was opened for. Tabs share the session cookie, so after a
# sign-in in another tab a page still showing Ann would act as Bob.
PAGE_ACCOUNT_HEADER = "X-PF-Account"


def current_user(
    request: Request,
    user: User | None = Depends(current_user_optional),
    db: Session = Depends(get_db),
) -> User:
    if user is None or _another_accounts_page(request, user, db):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="not authenticated")
    return user


def _another_accounts_page(request: Request, user: User, db: Session) -> bool:
    page = request.headers.get(PAGE_ACCOUNT_HEADER)
    if not page or page == user.id:
        return False
    # An id with no row is a guest that has since signed in: its work moved to
    # the account, and its other tabs go on with it there.
    exists = db.scalar(select(User.id).where(User.id == page)) is not None
    db.commit()
    return exists


def registered_user(user: User = Depends(current_user)) -> User:
    """For what ties people together: teams, sharing with someone, a linked
    Lichess identity. A guest has no email, so nobody could find or reach them."""
    if user.email is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Create an account to do this.")
    return user


# Each browser tab sends its id, so a write's repertoire_ops row says which
# client made it and that client can recognise its own edits in the feed.
CLIENT_ID_HEADER = "X-PF-Client"


def get_repository(request: Request) -> WorkspaceRepository:
    """The request's single unit of work, bound to the app's shared engine.

    Routes annotate it with the narrow port they use (``storage.ports``); every
    port is a view of this one instance, so one request still shares one
    revision fence and can run one transaction across domains."""
    repo = WorkspaceRepository(get_engine())
    repo.op_client = (request.headers.get(CLIENT_ID_HEADER) or "")[:64] or None
    return repo


def current_owner(user: User = Depends(current_user)) -> str:
    """Canonical owner id for all SaaS/domain data: ``users.id``.

    No bridge row is materialized — the repository scopes games, repertoires,
    training progress, and settings directly off this id.
    """
    return user.id


def member_name(display_name: str | None, email: str | None) -> str:
    """How another member sees a user: the chosen name, else the email's name
    part. Only a deleted account (no user row) is a former member."""
    if display_name:
        return display_name
    return email.split("@")[0] if email else "Former member"
