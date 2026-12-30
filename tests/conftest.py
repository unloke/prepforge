"""Shared fixtures for the SaaS API tests.

Each test gets an isolated SQLite file and a fresh app wired to it. Rate limiting
is disabled by default (so functional tests aren't throttled) and re-enabled only
by the dedicated rate-limit test.
"""
from __future__ import annotations
from prepforge_chess.storage import sa_tables

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_file = tmp_path / "api_test.sqlite3"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file.as_posix()}")
    monkeypatch.setenv("PREPFORGE_SECRET_KEY", "test-secret-not-for-prod")
    monkeypatch.setenv("PREPFORGE_TOKEN_KEY", "test-token-key-not-for-prod")
    monkeypatch.setenv("PREPFORGE_ENV", "development")

    from prepforge_chess.api import config, db, main
    from prepforge_chess.api.ratelimit import limiter

    config.get_settings.cache_clear()
    db._engine = None
    db._SessionLocal = None
    limiter.enabled = False
    if hasattr(limiter, "reset"):
        limiter.reset()

    # All throwaway tables come from the canonical Core metadata.
    sa_tables.metadata.create_all(db.make_engine())
    return TestClient(main.app)


@pytest.fixture
def revoked_tokens(monkeypatch):
    """The tokens ended at Lichess, without asking it."""
    ended: list[str] = []
    monkeypatch.setattr("prepforge_chess.api.routers.lichess.revoke_token", ended.append)
    return ended


@pytest.fixture
def mock_lichess(monkeypatch, revoked_tokens):
    monkeypatch.setattr(
        "prepforge_chess.api.routers.lichess.exchange_code",
        lambda **kw: {"access_token": "lichess-tok", "token_type": "Bearer"},
    )
    monkeypatch.setattr(
        "prepforge_chess.api.routers.lichess.fetch_username",
        lambda token, **kw: "TestUser",
    )
