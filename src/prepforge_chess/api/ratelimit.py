"""Shared rate limiter (slowapi).

Defined in its own module so routers can apply ``@limiter.limit(...)`` without a
circular import on main. In-memory storage is fine for a single instance; move
to a shared store (Redis) only if we scale horizontally.

A signed-in account is counted by its id, so a class behind one school address does
not share one allowance. Everyone else, guests included (anyone can start one), is
counted by address, and so is everything that signs in or up.

Production sits behind Cloudflare (Render's edge), which appends to
``X-Forwarded-For`` and keeps whatever the client wrote in front, so the address
uvicorn derives from it is the client's own choice. Cloudflare sets
``CF-Connecting-IP`` itself and overwrites a client-sent one, so production uses
that instead.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import time
from ipaddress import ip_address, ip_network

from limits import parse
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.requests import Request
from starlette.responses import JSONResponse

from prepforge_chess.api.config import get_settings


def client_ip(request: Request) -> str:
    if get_settings().is_production:
        edge = request.headers.get("cf-connecting-ip", "").strip()
        if edge:
            return edge
    return get_remote_address(request)


def address_key(request: Request) -> str:
    """One visitor's address. An IPv6 connection holds a whole /64, which it can walk
    through at will, so that network is what counts as one."""
    address = client_ip(request)
    try:
        parsed = ip_address(address)
    except ValueError:
        return address
    if parsed.version == 4:
        return address
    if parsed.ipv4_mapped is not None:
        return str(parsed.ipv4_mapped)
    return str(ip_network((parsed, 64), strict=False))


def visitor_key(request: Request) -> str:
    """The account the auth dependency found before the route ran, else the address."""
    user = getattr(request.state, "user", None)
    return f"user:{user.id}" if user is not None and user.email is not None else address_key(request)


limiter = Limiter(key_func=visitor_key, storage_uri="memory://")


async def too_many_requests(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    """The 429 the client shows and obeys: slowapi's own names no time to wait, in a
    field nobody reads."""
    item, key = request.state.view_rate_limit[0], request.state.view_rate_limit[1]
    wait = max(1, math.ceil(limiter.limiter.get_window_stats(item, *key).reset_time - time.time()))
    after = f"{wait} seconds" if wait < 120 else f"{math.ceil(wait / 60)} minutes"
    return JSONResponse({"detail": f"Too many requests. Try again in {after}."}, status_code=429,
                        headers={"Retry-After": str(wait)})


# Failed sign-ins per account from one address, and per account from every
# address together. The first stops a guesser; the second bounds one spread over
# many addresses. It would lock the owner out too, so a browser that has signed in to
# the account before (KNOWN_DEVICE_COOKIE) is not held to it.
LOGIN_FAILURES = parse("10/15minutes")
ACCOUNT_LOGIN_FAILURES = parse("200/day")

# Names the account by a keyed hash. It opens nothing; it only tells the owner's
# browser from a stranger's while someone is guessing.
KNOWN_DEVICE_COOKIE = "pf_device"


def known_device(email: str) -> str:
    return hmac.new(get_settings().secret_key.encode(), f"device:{email}".encode(), hashlib.sha256).hexdigest()[:32]


def login_blocked(request: Request, email: str) -> bool:
    known = hmac.compare_digest(request.cookies.get(KNOWN_DEVICE_COOKIE, "").encode(), known_device(email).encode())
    return limiter.enabled and not (
        limiter.limiter.test(LOGIN_FAILURES, "login-failures", email, address_key(request))
        and (known or limiter.limiter.test(ACCOUNT_LOGIN_FAILURES, "account-login-failures", email))
    )


def record_login_failure(request: Request, email: str) -> None:
    if limiter.enabled:
        limiter.limiter.hit(LOGIN_FAILURES, "login-failures", email, address_key(request))
        limiter.limiter.hit(ACCOUNT_LOGIN_FAILURES, "account-login-failures", email)


def clear_account_login_failures(email: str) -> None:
    """A completed password reset proves the owner: guesses against the old
    password stop counting against the account."""
    if limiter.enabled:
        limiter.limiter.clear(ACCOUNT_LOGIN_FAILURES, "account-login-failures", email)
