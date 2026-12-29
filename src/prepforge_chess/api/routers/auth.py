"""Email/password authentication.

A guest is a ``users`` row without an email: made on the first thing worth
keeping, it becomes an account when it registers, and signing in to an existing
account brings its work along.

Register / login mint a server-side session and set an HttpOnly cookie. The
cookie carries an opaque token; the DB stores only its hash. In production the
cookie is Secure + SameSite=Lax (set in session_cookie.set_session_cookie).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
import logging
import smtplib
import ssl

# F-02: password recovery lives here next to login/logout so the auth contract
# (hashing, session lifetime, enumeration safety) stays in one file.

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator
from sqlalchemy import delete, exists, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from prepforge_chess.api.config import Settings, get_settings
from prepforge_chess.api.db import get_db
from prepforge_chess.api.deps import current_user, current_user_optional
from prepforge_chess.api.middleware import CSRF_COOKIE
from prepforge_chess.api.models import AuthSession, LinkedAccount, PasswordResetToken, User
from prepforge_chess.api.session_cookie import set_session_cookie
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.lifecycle import adopt_owner_data
from prepforge_chess.api.ratelimit import (
    KNOWN_DEVICE_COOKIE,
    address_key,
    clear_account_login_failures,
    known_device,
    limiter,
    login_blocked,
    record_login_failure,
)
from prepforge_chess.api.security import (
    hash_password,
    hash_session_token,
    new_session_token,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=200)
    display_name: str | None = Field(default=None, max_length=120)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=200)


class UserOut(BaseModel):
    id: str
    email: str | None  # None: a guest
    display_name: str | None
    # Whether the account has a password (email sign-up) or signs in with an
    # OAuth provider only. The Account settings offer "Change password" only
    # when there is one to change. The hash itself never leaves the server.
    has_password: bool = False

    model_config = {"from_attributes": True}

    @model_validator(mode="before")
    @classmethod
    def _derive_has_password(cls, data):
        if isinstance(data, User):
            return {
                "id": data.id,
                "email": data.email,
                "display_name": data.display_name,
                "has_password": data.password_hash is not None,
            }
        return data


def _purge_expired(db: Session, settings: Settings) -> int:
    """Delete sessions idle longer than ``session_ttl_days``. Does NOT commit — the
    caller owns the transaction (called inside ``_open_session``)."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=settings.session_ttl_days)
    result = db.execute(
        delete(AuthSession)
        .where(AuthSession.last_seen_at < cutoff)
        .execution_options(synchronize_session=False)
    )
    return result.rowcount


def _enforce_session_cap(db: Session, settings: Settings, user_id: str) -> None:
    """Keep at most ``session_max_per_user`` live sessions per user — prune the least
    recently used so a stolen-then-rotated cookie or an unbounded device list can't
    accumulate forever, without signing out the device in daily use because it
    signed in first. ``0`` disables the cap."""
    cap = settings.session_max_per_user
    if cap <= 0:
        return
    sessions = db.scalars(
        select(AuthSession)
        .where(AuthSession.user_id == user_id)
        .order_by(AuthSession.last_seen_at.desc(), AuthSession.created_at.desc())
    ).all()
    for stale in sessions[cap:]:
        db.delete(stale)


def _purge_spent_reset_tokens(db: Session) -> None:
    """Delete reset links that can no longer be redeemed — used, or expired with
    a grace day so a clock-skewed client is never cut off early. A spent token
    row is otherwise unreachable forever: redemption rejects it, and minting a
    new link never touches it. Does NOT commit (the caller owns the transaction)."""
    db.execute(
        delete(PasswordResetToken)
        .where(
            or_(
                PasswordResetToken.used_at.is_not(None),
                PasswordResetToken.expires_at < datetime.now(timezone.utc) - timedelta(days=1),
            )
        )
        .execution_options(synchronize_session=False)
    )


def _purge_lost_guests(db: Session) -> None:
    """Delete guests nobody can come back to: no email and no session left. What
    they owned goes with the row (foreign keys). Does NOT commit."""
    db.execute(
        delete(User)
        .where(User.email.is_(None), ~exists().where(AuthSession.user_id == User.id))
        .execution_options(synchronize_session=False)
    )


def adopt_guest(db: Session, guest: User | None, user: User) -> None:
    """Signing in to an existing account from a guest session keeps the guest's
    work: it moves to the account. Does NOT commit."""
    if guest is None or guest.email is not None:
        return
    adopt_owner_data(db.connection(), guest.id, user.id)
    main = db.scalar(select(LinkedAccount.id).where(LinkedAccount.user_id == user.id, LinkedAccount.is_primary))
    links = update(LinkedAccount).where(LinkedAccount.user_id == guest.id)
    db.execute(links.values(user_id=user.id, **({"is_primary": False} if main else {})))
    db.expunge(guest)
    db.execute(delete(User).where(User.id == guest.id).execution_options(synchronize_session=False))


def _open_session(
    db: Session, request: Request, response: Response, settings: Settings, user: User
) -> None:
    # A browser holds one session: signing in again replaces the cookie it
    # sends, so its old row must go too or repeated sign-ins fill the cap and
    # evict the user's other devices.
    previous = request.cookies.get(settings.session_cookie_name)
    if previous:
        db.execute(
            delete(AuthSession)
            .where(AuthSession.token_hash == hash_session_token(previous))
            .execution_options(synchronize_session=False)
        )
    token = new_session_token()
    db.add(AuthSession(token_hash=hash_session_token(token), user_id=user.id))
    db.flush()
    _enforce_session_cap(db, settings, user.id)
    # Opportunistic global cleanup (no scheduler needed): long-idle sessions and
    # reset links nobody can redeem any more.
    _purge_expired(db, settings)
    _purge_spent_reset_tokens(db)
    _purge_lost_guests(db)
    db.commit()
    set_session_cookie(response, settings, token)
    if user.email is not None:
        _remember_device(response, settings, user.email)


def _remember_device(response: Response, settings: Settings, email: str) -> None:
    response.set_cookie(
        key=KNOWN_DEVICE_COOKIE, value=known_device(email), max_age=365 * 24 * 3600,
        httponly=True, secure=settings.is_production, samesite="lax", path="/api/auth",
    )


# A school shares one address: a class signs up within one lesson.
@router.post("/guest", response_model=UserOut, status_code=status.HTTP_201_CREATED)
@limiter.limit("100/hour", key_func=address_key)
def start_guest(
    request: Request,
    response: Response,
    user: User | None = Depends(current_user_optional),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    """Give this browser somewhere to keep its work, with nothing to fill in."""
    if user is None:
        user = User()
        db.add(user)
        db.flush()
        _open_session(db, request, response, settings, user)
    return user


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
@limiter.limit("100/hour", key_func=address_key)
def register(
    request: Request,
    body: RegisterRequest,
    response: Response,
    current: User | None = Depends(current_user_optional),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    email = body.email.lower()
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="email already registered")
    # A guest who registers keeps everything: the same row gets its email.
    user = current if current is not None and current.email is None else User()
    user.email = email
    user.password_hash = hash_password(body.password)
    user.display_name = body.display_name
    db.add(user)
    try:
        db.commit()
    except IntegrityError as exc:
        # A concurrent registration of the same email won the unique index.
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="email already registered") from exc
    db.refresh(user)
    _open_session(db, request, response, settings, user)
    return user


@router.post("/login", response_model=UserOut)
@limiter.limit("60/minute", key_func=address_key)
def login(
    request: Request,
    body: LoginRequest,
    response: Response,
    current: User | None = Depends(current_user_optional),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    email = body.email.lower()
    if login_blocked(request, email):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="too many failed sign-ins for this account; try again later",
        )
    user = db.scalar(select(User).where(User.email == email))
    # One bcrypt verify on every path (unknown user and OAuth-only NULL hash go
    # through the dummy hash inside verify_password); the message never leaks
    # which half failed.
    valid = verify_password(body.password, user.password_hash if user else None)
    if user is None or not valid:
        record_login_failure(request, email)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid email or password"
        )
    adopt_guest(db, current, user)
    _open_session(db, request, response, settings, user)
    return user


def _close_session(request: Request, db: Session, settings: Settings) -> None:
    """Delete the current session row (if any). The caller clears the cookie."""
    token = request.cookies.get(settings.session_cookie_name)
    if token:
        session = db.get(AuthSession, hash_session_token(token))
        if session is not None:
            db.delete(session)
            db.commit()


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    _close_session(request, db, settings)
    response.delete_cookie(settings.session_cookie_name, path="/")
    response.delete_cookie(CSRF_COOKIE, path="/")
    # Returning the injected `response` (rather than a fresh Response) is required
    # for the delete_cookie headers above to actually reach the client — FastAPI
    # discards the injected response's headers if the handler returns a new object.
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


class MeOut(UserOut):
    # How many repertoires the account may keep, and how many it currently
    # holds, so the app can say so before a create instead of after it.
    repertoire_limit: int
    repertoire_count: int = 0


@router.get("/me", response_model=MeOut)
def me(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    count = db.scalar(
        select(func.count()).select_from(t.repertoires).where(t.repertoires.c.owner_user_id == user.id)
    ) or 0
    return {
        **UserOut.model_validate(user).model_dump(),
        "repertoire_limit": settings.repertoire_limit,
        "repertoire_count": count,
    }


class ProfileUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=120)

    @field_validator("display_name")
    @classmethod
    def _reject_control_chars(cls, value: str | None) -> str | None:
        # PostgreSQL text columns cannot store NUL: the insert fails at the
        # driver and surfaces as a 500. SQLite accepts it, so a SQLite-only
        # suite never caught this. Reject NUL outright and drop the other C0
        # controls, which are never intentional in a displayed name.
        if value is None:
            return None
        if "\x00" in value:
            raise ValueError("display_name cannot contain NUL characters")
        return "".join(ch for ch in value if ch >= " " or ch == "\t")


@router.patch("/me", response_model=UserOut)
def update_me(
    body: ProfileUpdate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> User:
    """Edit the profile fields the account owns (the display name). Blank clears
    it, so the app falls back to the email.

    A PATCH that omits `display_name` entirely must not clear it: an absent
    field means leave-as-is, while an explicit blank string still clears it.
    """
    if "display_name" not in body.model_fields_set:
        return user
    name = (body.display_name or "").strip()
    user.display_name = name or None
    db.commit()
    db.refresh(user)
    return user


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=8, max_length=200)


@router.post("/password/change", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("10/hour")
def change_password(
    request: Request,
    body: ChangePasswordRequest,
    response: Response,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    """Change the password of a signed-in email/password account.

    Requires the current password (a borrowed session alone cannot take the
    account over). Every OTHER session of the account ends and outstanding
    reset links are consumed; this browser stays signed in. OAuth-only
    accounts have no password to change."""
    if user.password_hash is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="this account signs in with Google and has no password",
        )
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="current password is incorrect"
        )
    now = datetime.now(timezone.utc)
    user.password_hash = hash_password(body.new_password)
    token = request.cookies.get(settings.session_cookie_name)
    keep = hash_session_token(token) if token else None
    for session in db.scalars(select(AuthSession).where(AuthSession.user_id == user.id)):
        if session.token_hash != keep:
            db.delete(session)
    _spend_reset_links(db, user.id, now)
    db.commit()
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


def _spend_reset_links(db: Session, user_id: str, now: datetime) -> None:
    db.execute(update(PasswordResetToken).where(
        PasswordResetToken.user_id == user_id, PasswordResetToken.used_at.is_(None),
    ).values(used_at=now).execution_options(synchronize_session=False))


class ChangeEmailRequest(BaseModel):
    email: EmailStr
    current_password: str = Field(min_length=1, max_length=200)


@router.post("/email", response_model=UserOut)
@limiter.limit("10/hour")
def change_email(
    request: Request,
    body: ChangeEmailRequest,
    response: Response,
    tasks: BackgroundTasks,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    """Correct the address an email/password account signs in with, or a typo at
    sign-up could never be recovered. A Google account's address is Google's."""
    if user.password_hash is None:
        raise HTTPException(status_code=400, detail="this account signs in with Google")
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status_code=400, detail="current password is incorrect")
    email, previous = body.email.lower(), user.email
    if email == previous:
        return user
    # Reset links went to the old address.
    _spend_reset_links(db, user.id, datetime.now(timezone.utc))
    user.email = email
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="email already registered") from exc
    db.refresh(user)
    _remember_device(response, settings, email)
    tasks.add_task(_deliver_mail, previous, "Your PrepForge email changed",
                   "Your PrepForge account no longer uses this address.", settings)
    return user


class AuthProviders(BaseModel):
    google: bool
    password: bool = True
    password_reset: bool = True


@router.get("/providers", response_model=AuthProviders)
def providers(settings: Settings = Depends(get_settings)) -> AuthProviders:
    """Public: which sign-in methods the deployment offers, so the SPA can show the
    right buttons (Google when configured; email/password always available)."""
    return AuthProviders(google=settings.google_oauth_enabled, password_reset=settings.password_reset_enabled)


# ---- Password recovery (F-02) ----------------------------------------------
# Email/password accounts get a self-service recovery path: a single-use,
# expiring token delivered to the account's own email. OAuth-only accounts
# (password_hash NULL) receive "you sign in with Google" instead of a reset
# link, so nobody is sent down a path that cannot work for them.


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=16, max_length=400)
    password: str = Field(min_length=8, max_length=200)


def _deliver_mail(to: str, subject: str, body: str, settings: Settings) -> None:
    """SMTP with STARTTLS; development can instead expose the link in its response."""
    if not settings.smtp_host:
        return  # Development responses can expose the link; never log a reset token.
    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = to
    message["Subject"] = subject
    message.set_content(body)
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
            smtp.ehlo()
            smtp.starttls(context=ssl.create_default_context())
            smtp.ehlo()
            if settings.smtp_username:
                smtp.login(settings.smtp_username, settings.smtp_password)
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException):
        # Keep the public response identical for known and unknown addresses.
        # Log no message body, token, address, or provider exception text.
        logging.getLogger(__name__).error("Account mail delivery failed")


@router.post("/password/forgot")
@limiter.limit("5/hour", key_func=address_key)
def forgot_password(
    request: Request,
    body: ForgotPasswordRequest,
    tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    """Start password recovery. Always 200 with the same body — whether or not
    the address has an account — so the endpoint cannot be used to enumerate
    users. What the account OWNER receives differs honestly: a reset link for
    email/password accounts, a "you use Google sign-in" note for OAuth-only
    accounts. The mail goes out after the reply, or the wait would tell."""
    now = datetime.now(timezone.utc)
    email = body.email.lower()
    if not settings.password_reset_enabled:
        raise HTTPException(status_code=503, detail="Password recovery is unavailable. Try again later.")
    user = db.scalar(select(User).where(User.email == email))
    response: dict = {"status": "sent"}
    if user is not None:
        if user.password_hash is None:
            tasks.add_task(
                _deliver_mail,
                user.email,
                "How you sign in",
                "This account signs in with Google — no password to reset. "
                "Use the Google button on the login page.",
                settings,
            )
            if settings.password_reset_dev_link and not settings.is_production:
                response["dev_delivery"] = "oauth_only"
        else:
            raw = new_session_token()
            db.add(
                PasswordResetToken(
                    user_id=user.id,
                    token_hash=hash_session_token(raw),
                    expires_at=now + timedelta(minutes=settings.password_reset_ttl_minutes),
                )
            )
            db.commit()
            link = "{0}/?reset_password={1}".format(settings.public_base_url.rstrip("/"), raw)
            tasks.add_task(
                _deliver_mail,
                user.email,
                "Reset your PrepForge password",
                "Open {0} within {1} minutes to choose a new password. "
                "The link works once.".format(link, settings.password_reset_ttl_minutes),
                settings,
            )
            if settings.password_reset_dev_link and not settings.is_production:
                # Dev/test convenience only (never in production): the SPA can
                # complete the flow without a mail inbox.
                response["dev_delivery"] = "reset_link"
                response["dev_reset_token"] = raw
    return response


def _live_reset_link(db: Session, token: str) -> PasswordResetToken:
    """One answer for a wrong, used and expired link."""
    row = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hash_session_token(token)))
    if row is None or row.used_at is not None or row.expires_at <= datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="this reset link is invalid or has expired")
    return row


class ResetLink(BaseModel):
    token: str = Field(min_length=1, max_length=400)


@router.post("/password/reset/check", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/hour", key_func=address_key)
def check_reset_link(request: Request, body: ResetLink, db: Session = Depends(get_db)) -> None:
    """Whether a link still works, asked before its owner types a new password twice."""
    _live_reset_link(db, body.token)


@router.post("/password/reset", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("10/hour", key_func=address_key)
def reset_password(
    request: Request,
    body: ResetPasswordRequest,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    """Consume a reset token and set the new password.

    The token is single-use and expiring; one message covers bad/used/expired.
    A successful reset invalidates EVERY session of the account (a password
    change is a session-invalidation event) and consumes any other outstanding
    reset tokens, so recovery ends with a clean, explicit re-login."""
    now = datetime.now(timezone.utc)
    row = _live_reset_link(db, body.token)
    user = db.get(User, row.user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="this reset link is invalid or has expired",
        )
    hashed = hash_password(body.password)
    # Serialize links for one account on both SQLite and PostgreSQL before
    # claiming a token. Different links must not overwrite each other's reset.
    db.execute(update(User).where(User.id == user.id).values(password_hash=User.password_hash))
    claimed = db.execute(update(PasswordResetToken).where(
        PasswordResetToken.token_hash == row.token_hash,
        PasswordResetToken.used_at.is_(None),
        PasswordResetToken.expires_at > now,
    ).values(used_at=now).execution_options(synchronize_session=False))
    if claimed.rowcount != 1:
        db.rollback()
        raise HTTPException(status_code=400, detail="this reset link is invalid or has expired")
    user.password_hash = hashed
    _spend_reset_links(db, user.id, now)
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    db.commit()
    clear_account_login_failures(user.email)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response
