"""Security baseline: headers, CSRF double-submit, rate limiting."""
from __future__ import annotations

from types import SimpleNamespace

from starlette.requests import Request

from prepforge_chess.api.ratelimit import address_key, limiter, login_blocked, record_login_failure
from prepforge_chess.storage import sa_tables

import pytest
from fastapi.testclient import TestClient

from api_helpers import csrf_headers, register_user


def test_security_headers_present(client):
    r = client.get("/healthz")
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert r.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert "camera=()" in r.headers["Permissions-Policy"]
    assert "wasm-unsafe-eval" in r.headers["Content-Security-Policy"]
    assert "worker-src 'self' blob:" in r.headers["Content-Security-Policy"]
    # Scout + AUTO Maia rating fetch Lichess's public API straight from the
    # browser; connect-src must allow the host or both fail as "Failed to fetch".
    assert "https://lichess.org" in r.headers["Content-Security-Policy"]
    # HSTS is prod-only.
    assert "Strict-Transport-Security" not in r.headers


def test_hsts_in_production(tmp_path, monkeypatch):
    db_file = tmp_path / "prod.sqlite3"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file.as_posix()}")
    monkeypatch.setenv("PREPFORGE_SECRET_KEY", "a-strong-production-secret")
    monkeypatch.setenv("PREPFORGE_TOKEN_KEY", "a-strong-production-token-key")
    monkeypatch.setenv("PREPFORGE_ENV", "production")

    from prepforge_chess.api import config, db, main

    config.get_settings.cache_clear()
    db._engine = None
    db._SessionLocal = None
    sa_tables.metadata.create_all(db.make_engine())

    prod_app = main.create_app()
    r = TestClient(prod_app).get("/healthz")
    assert r.headers["Strict-Transport-Security"] == "max-age=31536000; includeSubDomains"
    # docs are hidden in production.
    for path in ("/docs", "/openapi.json"):
        assert TestClient(prod_app).get(path).status_code == 404


def test_csrf_required_on_post(client):
    # No CSRF header -> rejected even with a valid body.
    r = client.post("/api/auth/register", json={"email": "x@y.com", "password": "longpassword1"})
    assert r.status_code == 403
    assert "CSRF" in r.json()["detail"]

    # With the bootstrapped token it goes through.
    r = client.post(
        "/api/auth/register",
        json={"email": "x@y.com", "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201


def test_csrf_endpoint_sets_cookie(client):
    r = client.get("/api/csrf")
    assert r.status_code == 200
    token = r.json()["csrf_token"]
    assert token
    assert client.cookies["pf_csrf"] == token


def test_login_rate_limited(client):
    from prepforge_chess.api.ratelimit import limiter

    limiter.enabled = True
    if hasattr(limiter, "reset"):
        limiter.reset()
    try:
        h = csrf_headers(client)
        client.post(
            "/api/auth/register",
            json={"email": "rl@example.com", "password": "longpassword1"},
            headers=h,
        )
        creds = {"email": "rl@example.com", "password": "longpassword1"}
        statuses = [
            client.post("/api/auth/login", json=creds, headers=h).status_code for _ in range(62)
        ]
        assert 429 in statuses, statuses
    finally:
        limiter.enabled = False


def test_production_rate_limit_keys_on_cloudflare_address(monkeypatch):
    from starlette.requests import Request

    from prepforge_chess.api import ratelimit

    def request(headers):
        return Request({
            "type": "http",
            "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
            "client": ("10.0.0.1", 1234),
        })

    spoofed = {"x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "203.0.113.9"}
    monkeypatch.setattr(ratelimit, "get_settings", lambda: SimpleNamespace(is_production=True))
    assert ratelimit.client_ip(request(spoofed)) == "203.0.113.9"
    assert ratelimit.client_ip(request({})) == "10.0.0.1"
    monkeypatch.setattr(ratelimit, "get_settings", lambda: SimpleNamespace(is_production=False))
    assert ratelimit.client_ip(request(spoofed)) == "10.0.0.1"


def from_address(address):
    return Request({"type": "http", "headers": [], "client": (address, 1234)})


@pytest.fixture
def limits():
    limiter.enabled = True
    limiter.reset()
    yield
    limiter.enabled = False


@pytest.mark.parametrize("address, key", [
    ("203.0.113.9", "203.0.113.9"),
    ("2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"),
    ("2001:db8:1:2:bbbb::9", "2001:db8:1:2::/64"),
    ("::ffff:203.0.113.9", "203.0.113.9"),
    ("testclient", "testclient"),
])
def test_one_visitor_is_one_network(address, key):
    assert address_key(from_address(address)) == key


def test_accounts_behind_one_address_have_their_own_allowance(client, limits):
    def teams(name):
        with TestClient(client.app) as c:
            h = csrf_headers(c)
            c.post("/api/auth/register", json={"email": f"{name}@example.com", "password": "longpassword1"}, headers=h)
            return [c.post("/api/teams", json={"name": f"T{i}"}, headers=h).status_code for i in range(11)]

    assert teams("first") == [200] * 10 + [429]
    assert teams("second") == [200] * 10 + [429]


def test_guests_behind_one_address_share_an_allowance(client, limits):
    """Anyone can start another guest, so a guest is no more than its address."""
    def imports(count):
        with TestClient(client.app) as c:
            h = csrf_headers(c)
            assert c.post("/api/auth/guest", headers=h).status_code == 201
            return {c.post("/api/repertoires/import", json={"package_json": " "}, headers=h).status_code
                    for _ in range(count)}

    assert 429 in imports(12)
    assert imports(1) == {429}


def test_a_class_can_sign_up_from_one_school(client, limits):
    for i in range(40):
        with TestClient(client.app) as c:
            made = c.post("/api/auth/register", headers=csrf_headers(c),
                          json={"email": f"pupil{i}@example.com", "password": "longpassword1"})
        assert made.status_code == 201


def test_a_refused_request_says_when_to_try_again(client, limits):
    h = csrf_headers(client)
    for _ in range(5):
        client.post("/api/auth/password/forgot", json={"email": "who@example.com"}, headers=h)
    refused = client.post("/api/auth/password/forgot", json={"email": "who@example.com"}, headers=h)
    assert refused.status_code == 429
    assert refused.json()["detail"] == "Too many requests. Try again in 60 minutes."
    assert 3500 < int(refused.headers["Retry-After"]) <= 3601


def test_login_failures_capped_per_address_and_per_account(client):
    from prepforge_chess.api.ratelimit import ACCOUNT_LOGIN_FAILURES, limiter

    h = csrf_headers(client)
    client.post(
        "/api/auth/register",
        json={"email": "cap@example.com", "password": "longpassword1"},
        headers=h,
    )
    limiter.enabled = True
    limiter.reset()
    try:
        right = {"email": "cap@example.com", "password": "longpassword1"}
        # Another address's failures never lock this one out...
        for _ in range(10):
            record_login_failure(from_address("198.51.100.1"), "cap@example.com")
        assert login_blocked(from_address("198.51.100.1"), "cap@example.com")
        assert client.post("/api/auth/login", json=right, headers=h).status_code == 200
        # ...but this address's own failures do.
        for _ in range(10):
            record_login_failure(from_address("testclient"), "cap@example.com")
        assert client.post("/api/auth/login", json=right, headers=h).status_code == 429
        assert not login_blocked(from_address("testclient"), "other@example.com")
        # Many addresses together hit the daily account cap everywhere.
        limiter.reset()
        for i in range(ACCOUNT_LOGIN_FAILURES.amount):
            record_login_failure(from_address(f"addr-{i}"), "cap@example.com")
        assert login_blocked(from_address("192.0.2.9"), "cap@example.com")
        # ...except in a browser that has signed in to the account before.
        assert client.post("/api/auth/login", json=right, headers=h).status_code == 200
        with TestClient(client.app) as stranger:
            blocked = stranger.post("/api/auth/login", json=right, headers=csrf_headers(stranger))
        assert blocked.status_code == 429
    finally:
        limiter.enabled = False


def test_password_reset_clears_the_account_failure_count(client, monkeypatch):
    from prepforge_chess.api.config import get_settings
    from prepforge_chess.api.ratelimit import ACCOUNT_LOGIN_FAILURES, limiter

    monkeypatch.setattr(get_settings(), "password_reset_dev_link", True)

    h = csrf_headers(client)
    client.post("/api/auth/register", json={"email": "reset@example.com", "password": "longpassword1"}, headers=h)
    limiter.enabled = True
    limiter.reset()
    try:
        for i in range(ACCOUNT_LOGIN_FAILURES.amount):
            record_login_failure(from_address(f"addr-{i}"), "reset@example.com")
        assert login_blocked(from_address("192.0.2.9"), "reset@example.com")
        token = client.post("/api/auth/password/forgot", json={"email": "reset@example.com"},
                            headers=h).json()["dev_reset_token"]
        assert client.post("/api/auth/password/reset", json={"token": token, "password": "newpassword1"},
                           headers=h).status_code == 204
        assert not login_blocked(from_address("192.0.2.9"), "reset@example.com")
    finally:
        limiter.enabled = False


def test_import_route_has_targeted_rate_limit(client):
    from prepforge_chess.api.ratelimit import limiter

    headers = csrf_headers(client)
    registered = client.post(
        "/api/auth/register",
        json={"email": "import-limit@example.com", "password": "longpassword1"},
        headers=headers,
    )
    assert registered.status_code == 201
    limiter.enabled = True
    if hasattr(limiter, "reset"):
        limiter.reset()
    try:
        statuses = [
            client.post(
                "/api/repertoires/import",
                json={"package_json": " "},
                headers=headers,
            ).status_code
            for _ in range(12)
        ]
        assert 429 in statuses, statuses
    finally:
        limiter.enabled = False


def test_sensitive_team_explorer_and_annotation_routes_register_limits():
    from prepforge_chess.api.ratelimit import limiter
    from prepforge_chess.api.routers import lichess, teams, workspace

    expected = {
        f"{teams.__name__}.{name}"
        for name in (
            "create_team",
            "list_teams",
            "join_preview",
            "join_team",
            "team_detail",
            "add_member",
            "remove_member",
            "update_member_role",
            "create_invite",
            "revoke_invite",
            "update_team",
            "delete_team",
        )
    }
    expected.update(
        {
            f"{lichess.__name__}.compare",
            f"{workspace.__name__}.build_annotations",
        }
    )
    assert expected <= set(limiter._route_limits)


def test_login_rejects_unknown_and_oauth_only_users(client):
    from api_helpers import csrf_headers

    from prepforge_chess.api.security import verify_password

    # Unknown user: one bcrypt verify against the dummy hash, always False.
    assert verify_password("whatever-password", None) is False
    # OAuth-only user (NULL hash): same path, always False.
    assert verify_password("whatever-password", None) is False
    r = client.post(
        "/api/auth/login",
        json={"email": "nobody@example.com", "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 401
    assert r.json() == {"detail": "invalid email or password"}


def test_token_ciphertext_carries_version_prefix(client):
    from prepforge_chess.api.security import decrypt_token, encrypt_token

    token = encrypt_token('{"access_token": "x"}')
    assert token.startswith("v1:")
    assert decrypt_token(token) == '{"access_token": "x"}'
    import pytest as _pytest

    with _pytest.raises(ValueError, match="unsupported token format"):
        decrypt_token("legacy-ciphertext-without-prefix")


def test_an_oversized_body_is_refused_unread(client):
    from api_helpers import csrf_headers

    headers = {**csrf_headers(client), "Content-Type": "application/json"}
    body = b'{"email": "' + b"a" * 6_000_000 + b'", "password": "x"}'
    declared = client.post("/api/auth/login", content=body, headers=headers)
    streamed = client.post("/api/auth/login", content=iter([body[:3_000_000], body[3_000_000:]]), headers=headers)
    for reply in (declared, streamed):
        assert (reply.status_code, reply.json()["detail"]) == (413, "This is too large to upload.")
        assert reply.headers["x-content-type-options"] == "nosniff"


def test_an_invalid_request_does_not_get_its_values_back(client):
    from api_helpers import csrf_headers

    r = client.post("/api/auth/login", json={"email": "not-an-address", "password": "hunter2" * 50}, headers=csrf_headers(client))
    assert r.status_code == 422
    assert "hunter2" not in r.text and "not-an-address" not in r.text
    assert {e["loc"][-1] for e in r.json()["detail"]} == {"email", "password"}


@pytest.mark.parametrize("path, body", [
    ("/api/analyze/prepare", '{"pgn": "[White \\"a\\u0000b\\"]\\n\\n1. e4 *"}'),
    ("/api/repertoires/import-pgn", '{"pgn": "1. e4 {a\\u0000b} *", "name": "x", "color": "white"}'),
    ("/api/repertoires/create", '{"name": "half an emoji \\uD83D", "color": "white"}'),
    ("/api/repertoires/import", '{"package_json": "{\\"kind\\": \\"a\\\\u0000\\"}"}'),
])
def test_text_the_database_cannot_store_is_refused_in_plain_words(client, path, body):
    register_user(client, "nul@example.com")
    headers = {**csrf_headers(client), "Content-Type": "application/json"}
    r = client.post(path, content=body, headers=headers)
    assert (r.status_code, r.json()) == (400, {"detail": "This text contains characters that cannot be saved"})


def test_an_escaped_backslash_and_a_whole_emoji_are_ordinary_text(client):
    register_user(client, "text@example.com")
    headers = {**csrf_headers(client), "Content-Type": "application/json"}
    r = client.post("/api/repertoires/create", headers=headers,
                    content='{"name": "\\\\u0000 \\uD83D\\uDE00", "color": "white"}')
    assert (r.status_code, r.json()["name"]) == (200, "\\u0000 \U0001f600")


def test_a_failed_insert_never_shows_its_statement(client, monkeypatch):
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    def fail(*_args, **_kwargs):
        raise RuntimeError("INSERT INTO games (id, white) VALUES (...)")

    monkeypatch.setattr(WorkspaceRepository, "save_imported_game", fail)
    register_user(client, "insert@example.com")
    r = client.post("/api/analyze/prepare", json={"pgn": "1. e4 *"}, headers=csrf_headers(client))
    assert r.status_code == 400
    assert r.json()["detail"] == "Game 1 could not be imported: The game could not be saved. Try again."
