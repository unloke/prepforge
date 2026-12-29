"""What the server log says about itself: its format, which release runs, and the
requests that took too long. Crash reports from browsers: routers/clientlog.py."""
from __future__ import annotations

import logging
import os
import re
import time

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from prepforge_chess.api.config import Settings
from prepforge_chess.api.static import STATIC_DIR

_LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"
SLOW_SECONDS = 3.0

_log = logging.getLogger("prepforge.ops")


def configure_logging(settings: Settings) -> None:
    """Set a consistent root log level/format once at app startup."""
    level = getattr(logging, settings.log_level.upper(), logging.INFO)
    logging.basicConfig(level=level, format=_LOG_FORMAT)


def log_release() -> None:
    """Pair this release's commit with the entry script it serves. A browser's report
    names the script its page runs, so this line leads from a report to the code."""
    try:
        entry = re.search(r"/assets/(index-[^\"']+\.js)", (STATIC_DIR / "index.html").read_text(encoding="utf-8"))
    except OSError:
        entry = None
    # Render sets RENDER_GIT_COMMIT on every deploy.
    _log.info("release: commit %s serves %s", os.getenv("RENDER_GIT_COMMIT", "unknown"), entry and entry[1])


class SlowRequestLog:
    """Logs an answer that took ``SLOW_SECONDS`` or more to start. It names the route,
    not the address: some addresses carry a share link's or an invite's secret."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = time.monotonic()

        async def timed(message: Message) -> None:
            if message["type"] == "http.response.start":
                took = time.monotonic() - started
                if took >= SLOW_SECONDS:
                    route = getattr(scope.get("route"), "path", "(no route)")
                    _log.warning("slow request: %s %s %s took %.1f s", scope["method"], route, message["status"], took)
            await send(message)

        await self.app(scope, receive, timed)
