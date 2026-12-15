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

# Failed sign-ins per account, from any number of addresses.
LOGIN_FAILURES = parse("10/15minutes")


def login_blocked(email: str) -> bool:
    return limiter.enabled and not limiter.limiter.test(LOGIN_FAILURES, "login-failures", email)


def record_login_failure(email: str) -> None:
    if limiter.enabled:
        limiter.limiter.hit(LOGIN_FAILURES, "login-failures", email)
