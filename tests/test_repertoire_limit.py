"""One account may own at most ``PREPFORGE_REPERTOIRE_LIMIT`` repertoires."""
from __future__ import annotations

from api_helpers import csrf_headers


def _create(client, name):
    return client.post(
        "/api/repertoires/create", json={"name": name, "color": "white"}, headers=csrf_headers(client),
    )


def test_repertoire_limit_blocks_with_402_naming_the_limit(client, monkeypatch):
    from prepforge_chess.api import config

    registered = client.post(
        "/api/auth/register",
        json={"email": "limit@example.com", "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert registered.status_code == 201, registered.text
    monkeypatch.setenv("PREPFORGE_REPERTOIRE_LIMIT", "2")
    config.get_settings.cache_clear()
    try:
        assert _create(client, "one").status_code == 200
        assert _create(client, "two").status_code == 200
        r = _create(client, "three")
        assert r.status_code == 402
        assert "up to 2 repertoires" in r.json()["detail"]
        assert "Delete one to add another" in r.json()["detail"]
        me = client.get("/api/auth/me").json()
        assert (me["repertoire_limit"], me["repertoire_count"]) == (2, 2)
    finally:
        monkeypatch.delenv("PREPFORGE_REPERTOIRE_LIMIT")
        config.get_settings.cache_clear()
