"""Phase 6 ops: session cap + expired-session purge, and the legal pages.

The session-management items were deferred from Phase 1b; these prove the cap prunes
the oldest sessions and that long-idle sessions are purged opportunistically on the
next login.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from api_helpers import csrf_headers


def _register(client: TestClient, email: str = "a@example.com") -> str:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _login(client: TestClient, email: str = "a@example.com") -> None:
    # A sign-in replaces the session this browser already holds, so drop it:
    # each login here stands for another device.
    client.cookies.delete("pf_session")
    r = client.post(
        "/api/auth/login",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text


def _session_count(user_id: str) -> int:
    from sqlalchemy import func, select
    from sqlalchemy.orm import Session

    from prepforge_chess.api import db
    from prepforge_chess.api.models import AuthSession

    with Session(db.get_engine()) as s:
        return int(
            s.execute(
                select(func.count()).select_from(AuthSession).where(
                    AuthSession.user_id == user_id
                )
            ).scalar_one()
        )


def _set_session_max(monkeypatch, n: int) -> None:
    monkeypatch.setenv("PREPFORGE_SESSION_MAX_PER_USER", str(n))
    from prepforge_chess.api import config

    config.get_settings.cache_clear()


# ---- session cap -----------------------------------------------------------


def test_session_cap_prunes_oldest(client, monkeypatch):
    _set_session_max(monkeypatch, 3)
    user_id = _register(client)  # session #1
    for _ in range(5):
        _login(client)  # each opens a new session
    assert _session_count(user_id) == 3


def test_session_cap_zero_disables(client, monkeypatch):
    _set_session_max(monkeypatch, 0)
    user_id = _register(client)
    for _ in range(4):
        _login(client)
    assert _session_count(user_id) == 5  # 1 register + 4 logins, none pruned


# ---- expired-session purge -------------------------------------------------


def test_idle_sessions_purged_on_next_login(client, monkeypatch):
    user_id = _register(client)
    # Back-date the registration session well past the 30-day TTL.
    from sqlalchemy import select, update
    from sqlalchemy.orm import Session

    from prepforge_chess.api import db
    from prepforge_chess.api.models import AuthSession

    old = datetime.now(timezone.utc) - timedelta(days=99)
    with Session(db.get_engine()) as s:
        s.execute(update(AuthSession).where(AuthSession.user_id == user_id).values(
            last_seen_at=old, created_at=old
        ))
        s.commit()
        before = s.scalars(select(AuthSession.token_hash)).all()
    assert len(before) == 1

    _login(client)  # _open_session runs _purge_expired

    # The stale session is gone; only the fresh login session remains.
    with Session(db.get_engine()) as s:
        after = s.scalars(select(AuthSession.token_hash)).all()
    assert len(after) == 1
    assert after[0] not in before


# ---- legal pages -----------------------------------------------------------


def test_terms_page_served(client):
    r = client.get("/terms")
    assert r.status_code == 200
    assert "Terms of Service" in r.text


def test_privacy_page_served(client):
    r = client.get("/privacy")
    assert r.status_code == 200
    assert "Privacy Policy" in r.text
    assert "Template" in r.text
    # Every outside service the browser or the server hands something to.
    for service in ("Google", "Lichess", "Hugging Face"):
        assert service in r.text


def test_the_app_offers_the_source_it_runs(client, monkeypatch):
    monkeypatch.setenv("RENDER_GIT_COMMIT", "abc123")
    page = client.get("/source").text
    assert "/tree/abc123" in page and "/blob/abc123/LICENSE" in page
    assert "Template" not in page
    notices = client.get("/static/third-party-notices.txt")
    assert notices.headers["content-type"].startswith("text/plain")
    assert "Maia3 (AGPL-3.0)" in notices.text and "psycopg" in notices.text


# ---- client error beacon (stability plan #1) -------------------------------


def test_clientlog_accepts_beacon_without_csrf(client, caplog):
    # sendBeacon can't set a CSRF header; the endpoint is exempt and logs the error.
    import logging

    with caplog.at_level(logging.WARNING, logger="prepforge.clientlog"):
        r = client.post(
            "/api/clientlog",
            json={"kind": "error", "message": "boom", "line": 42},
        )
    assert r.status_code == 204
    assert "boom" in caplog.text


def test_clientlog_keeps_what_was_given_up_and_by_which_build(client, caplog):
    import logging

    with caplog.at_level(logging.WARNING, logger="prepforge.clientlog"):
        client.post("/api/clientlog", json={
            "kind": "edit-refused", "message": "Illegal move.", "status": 422, "count": 2, "build": "index-Ab12.js"})
    for part in ('"kind": "edit-refused"', '"status": 422', '"count": 2', '"build": "index-Ab12.js"'):
        assert part in caplog.text


def test_a_slow_answer_is_logged_by_route_without_its_secrets(client, caplog, monkeypatch):
    import logging

    from prepforge_chess.api import observability

    with caplog.at_level(logging.WARNING, logger="prepforge.ops"):
        client.get("/api/teams/join/secret-code")
        assert "slow request" not in caplog.text
        monkeypatch.setattr(observability, "SLOW_SECONDS", 0)
        client.get("/api/teams/join/secret-code")
    assert "slow request: GET /api/teams/join/{code} 401 took" in caplog.text
    assert "secret-code" not in caplog.text.split("prepforge.ops")[-1]


def test_clientlog_drops_oversized_body(client):
    # A body past the 8KB cap is dropped silently (still 204, nothing logged).
    huge = {"kind": "error", "message": "x" * (9 * 1024)}
    r = client.post("/api/clientlog", json=huge)
    assert r.status_code == 204


def test_clientlog_tolerates_garbage_body(client):
    r = client.post(
        "/api/clientlog",
        content=b"not json at all",
        headers={"Content-Type": "application/json"},
    )
    assert r.status_code == 204
