"""What the probes say when the database is slow or gone: /healthz keeps answering
(the process is fine), /readyz reports it."""
from __future__ import annotations

import asyncio
import threading

import anyio
import httpx
from sqlalchemy.exc import OperationalError


def test_readyz_follows_the_database(client, monkeypatch):
    from prepforge_chess.api import db

    assert (client.get("/readyz").status_code, client.get("/readyz").json()) == (200, {"status": "ok"})

    def refused():
        raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    monkeypatch.setattr(db, "ping", refused)
    assert client.get("/readyz").status_code == 503
    assert client.get("/healthz").json() == {"status": "ok"}
    assert client.head("/healthz").status_code == client.head("/").status_code == 200


def test_probes_answer_while_every_worker_thread_waits(client, monkeypatch):
    from prepforge_chess.api import db, main

    stalled = threading.Event()
    checks = []
    monkeypatch.setattr(db, "ping", lambda: (checks.append(1), stalled.wait(10)))
    monkeypatch.setattr(main, "READY_SECONDS", 0.2)

    async def probe():
        anyio.to_thread.current_default_thread_limiter().total_tokens = 1
        waiting = asyncio.ensure_future(anyio.to_thread.run_sync(stalled.wait))
        await asyncio.sleep(0.05)
        transport = httpx.ASGITransport(app=main.app)
        try:
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as http:
                async with asyncio.timeout(3):
                    replies = [await http.get(path) for path in ("/healthz", "/api/csrf", "/readyz", "/readyz")]
        finally:
            stalled.set()
            await waiting
        return [r.status_code for r in replies]

    assert asyncio.run(probe()) == [200, 200, 503, 503]
    assert len(checks) == 1  # a stalled check is shared, not piled up
