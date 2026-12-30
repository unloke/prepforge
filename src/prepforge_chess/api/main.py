"""FastAPI application factory for the PrepForge API: every route, the security
middleware (headers, CSRF, rate limiting) and the built SPA. Run locally with::

    uvicorn prepforge_chess.api.main:app --reload
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from sqlalchemy.exc import SQLAlchemyError, StatementError
from starlette.types import ASGIApp, Receive, Scope, Send

from prepforge_chess.api import db
from prepforge_chess.api.config import get_settings
from prepforge_chess.api.deps import storable_text
from prepforge_chess.api.middleware import BodySizeLimitMiddleware, CSRFMiddleware, SecurityHeadersMiddleware
from prepforge_chess.api.observability import SlowRequestLog, configure_logging, log_release
from prepforge_chess.api.ratelimit import limiter, too_many_requests
from prepforge_chess.api.session_sliding import SlidingSessionMiddleware
from prepforge_chess.api.routers import (
    account,
    analyze,
    auth,
    clientlog,
    google_auth,
    legal,
    lichess,
    scout,
    teams,
    train,
    workspace,
    activity,
    discussions,
)
from prepforge_chess.api.routers import settings as settings_router
from prepforge_chess.api.static import GZIP_SKIP_EXT, register_static
from prepforge_chess.core.limits import TooLarge
from prepforge_chess.storage.id_type import UnknownId
from prepforge_chess.storage.repositories.repertoires import NodeGone, RepertoireQuotaExceeded, RevisionConflict


READY_SECONDS = 5


class _TextGZipMiddleware(GZipMiddleware):
    """GZip that leaves engine/model binaries alone: compressing the 99 MB Stockfish
    wasm on every request took 11.8 s (0.2 s plain) and serialized parallel engine loads.
    Their build-time brotli twins (api/static.py) are the compressed form instead.

    Level 6 (zlib's default), not Starlette's 9: on the 1.6 MB Scout/Analyze book
    level 9 took 75 ms against 28 ms for a body 1.6% larger, and the trees and
    the Build load are what the app's big reads are made of."""

    def __init__(self, app: ASGIApp, minimum_size: int) -> None:
        super().__init__(app, minimum_size=minimum_size, compresslevel=6)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"].endswith(GZIP_SKIP_EXT):
            await self.app(scope, receive, send)
            return
        await super().__call__(scope, receive, send)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    # Startup: the engine builds lazily on first request.
    log_release()
    yield
    # Graceful shutdown: dispose the SQLAlchemy pool so in-flight connections close
    # cleanly when uvicorn receives SIGTERM (Render sends it on deploy/scale-down).
    if db._engine is not None:
        db._engine.dispose()


def create_app() -> FastAPI:
    settings = get_settings()
    settings.require_production_secret()
    configure_logging(settings)

    app = FastAPI(
        title="PrepForge Chess API",
        version="0.1.0",
        # Hide interactive docs and the schema behind them in production; keep them in dev.
        docs_url=None if settings.is_production else "/docs",
        openapi_url=None if settings.is_production else "/openapi.json",
        redoc_url=None,
        lifespan=_lifespan,
        dependencies=[Depends(storable_text)],
    )

    # Rate limiting (slowapi): the limiter lives on app.state and raises
    # RateLimitExceeded, which this handler turns into a 429.
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, too_many_requests)

    @app.exception_handler(RevisionConflict)
    async def revision_conflict(request: Request, exc: RevisionConflict):
        # Writes kept racing this one past every server-side rebase: retry soon.
        return JSONResponse(status_code=503, headers={"Retry-After": "1"}, content={
            "detail": "This repertoire is busy with other edits. Retrying."})

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        # Say what is wrong, not the whole value back: it may be megabytes or a password.
        return JSONResponse(status_code=422, content={"detail": jsonable_encoder(
            [{key: value for key, value in error.items() if key != "input"} for error in exc.errors()])})

    @app.exception_handler(StatementError)
    async def unknown_id(request: Request, exc: StatementError):
        # An id that is not a UUID names no row (ids are native uuid columns).
        if isinstance(exc.orig, UnknownId):
            return JSONResponse(status_code=404, content={"detail": "Not found."})
        raise exc

    @app.exception_handler(NodeGone)
    async def node_gone(request: Request, exc: NodeGone):
        return JSONResponse(status_code=409, content={"detail": {
            "error": "node_deleted", "node_id": str(exc.args[0]) if exc.args else None,
            "message": "Line deleted elsewhere.",
        }})

    @app.exception_handler(TooLarge)
    async def too_large(request: Request, exc: TooLarge):
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.exception_handler(RepertoireQuotaExceeded)
    async def repertoire_quota(request: Request, exc: RepertoireQuotaExceeded):
        return JSONResponse(status_code=402, content={"detail": (
            # A storage limit: say what it is and what clears it.
            "You can keep up to {0} repertoires. Delete one to add another.".format(exc.limit)
        )})

    # Middleware order: last added is outermost. We want CORS outermost so even
    # CSRF/rate-limit rejections carry CORS headers (so the browser can read
    # them), then CSRF, then security headers, then gzip innermost.
    #
    # GZip is added first (innermost) so it compresses the route/static response
    # body before the outer header middlewares wrap it. Render's free tier has no
    # CDN, so on-the-fly compression here cuts the first-load text payload
    # (index JS ~280 KB, CSS ~61 KB) by ~70%. Engine/model binaries are skipped.
    app.add_middleware(_TextGZipMiddleware, minimum_size=1024)
    # Authenticated responses re-arm the cookie's browser lifetime. The server
    # still enforces idle expiry from last_seen_at, so this cannot extend a
    # session the user has abandoned.
    app.add_middleware(SlidingSessionMiddleware)
    # The largest ordinary body is a 1M-character PGN; a repertoire package may hold
    # 5M characters, and its quotes and accents each take more than a byte.
    app.add_middleware(BodySizeLimitMiddleware, limit=6_000_000, paths={"/api/repertoires/import": 12_000_000})
    app.add_middleware(SecurityHeadersMiddleware)
    # The client-error beacon can't set a CSRF header (sendBeacon) and only
    # writes a log line, so it is exempt. Inject exempt paths here rather than
    # mutating a global.
    app.add_middleware(CSRFMiddleware, exempt_paths={clientlog.CLIENTLOG_PATH})
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.add_middleware(SlowRequestLog)

    app.include_router(auth.router)
    app.include_router(account.router)
    app.include_router(google_auth.router)
    app.include_router(lichess.router)
    app.include_router(workspace.router)
    app.include_router(scout.router)
    app.include_router(activity.router)
    app.include_router(discussions.router)
    app.include_router(analyze.router)
    app.include_router(train.router)
    app.include_router(settings_router.router)
    app.include_router(teams.router)
    app.include_router(legal.router)
    app.include_router(clientlog.router)

    # Async, so it needs no worker thread: requests waiting on a slow database can
    # hold every one of those, and an answer that never comes gets a server that
    # only waits restarted.
    @app.api_route("/healthz", methods=["GET", "HEAD"], tags=["ops"])
    async def healthz() -> dict[str, str]:
        """Liveness probe for the load balancer / Render health check: the process
        runs. It says nothing about the database (``/readyz`` does)."""
        return {"status": "ok"}

    app.state.database_check = None

    @app.get("/readyz", tags=["ops"])
    async def readyz() -> JSONResponse:
        """For the monitor that alerts: 503 when the database does not answer within
        ``READY_SECONDS``. Callers share one check, so this costs one ``SELECT 1``
        however often it is asked."""
        check = app.state.database_check
        if check is None or check.done():
            check = app.state.database_check = asyncio.ensure_future(asyncio.to_thread(db.ping))
        try:
            await asyncio.wait_for(asyncio.shield(check), READY_SECONDS)
        except (SQLAlchemyError, asyncio.TimeoutError):
            return JSONResponse({"status": "database unavailable"}, status_code=503)
        return JSONResponse({"status": "ok"})

    @app.get("/api/csrf", tags=["auth"])
    async def csrf(request: Request) -> dict[str, str]:
        """Bootstrap endpoint: ensures the pf_csrf cookie is set and returns the
        token so the SPA can send it back in the X-CSRF-Token header."""
        return {"csrf_token": request.state.csrf_token}

    # Serve the built SPA shell + engine assets. Registered last so the API
    # routers above take precedence over the catch-all /static path.
    register_static(app)

    return app


app = create_app()
