"""Shared rate limiter (slowapi).

Defined in its own module so routers can apply ``@limiter.limit(...)`` without a
circular import on main. In-memory storage is fine for a single instance; move
to a shared store (Redis) only if we scale horizontally.

Keyed by client IP. Production sits behind Cloudflare (Render's edge), which
appends to ``X-Forwarded-For`` and keeps whatever the client wrote in front, so
the address uvicorn derives from it is the client's own choice. Cloudflare sets
``CF-Connecting-IP`` itself and overwrites a client-sent one, so production keys
on that instead.
"""
from __future__ import annotations

from limits import parse
from slowapi import Limiter
from slowapi.util import get_remote_address
from starlette.requests import Request

from prepforge_chess.api.config import get_settings


def client_ip(request: Request) -> str:
    if get_settings().is_production:
        edge = request.headers.get("cf-connecting-ip", "").strip()
        if edge:
            return edge
    return get_remote_address(request)


limiter = Limiter(key_func=client_ip, storage_uri="memory://")

# Failed sign-ins per account from one address, and per account from every
# address together. The first stops a guesser; the second bounds one spread over
# many addresses, high enough that locking the owner out takes hours of steady
# requests instead of ten.
LOGIN_FAILURES = parse("10/15minutes")
ACCOUNT_LOGIN_FAILURES = parse("200/day")


def login_blocked(email: str, address: str) -> bool:
    return limiter.enabled and not (
        limiter.limiter.test(LOGIN_FAILURES, "login-failures", email, address)
        and limiter.limiter.test(ACCOUNT_LOGIN_FAILURES, "account-login-failures", email)
    )


def record_login_failure(email: str, address: str) -> None:
    if limiter.enabled:
        limiter.limiter.hit(LOGIN_FAILURES, "login-failures", email, address)
        limiter.limiter.hit(ACCOUNT_LOGIN_FAILURES, "account-login-failures", email)


def clear_account_login_failures(email: str) -> None:
    """A completed password reset proves the owner: guesses against the old
    password stop counting against the account."""
    if limiter.enabled:
        limiter.limiter.clear(ACCOUNT_LOGIN_FAILURES, "account-login-failures", email)
