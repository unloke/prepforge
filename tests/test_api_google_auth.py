"""Google OAuth sign-in flow (network calls mocked)."""
from __future__ import annotations
from prepforge_chess.storage import sa_tables

from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient

from prepforge_chess.services.google_oauth import GoogleOAuthError


@pytest.fixture()
def google_client(tmp_path, monkeypatch):
    """Like the shared ``client`` fixture but with Google OAuth configured."""
    db_file = tmp_path / "g_test.sqlite3"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file.as_posix()}")
    monkeypatch.setenv("PREPFORGE_SECRET_KEY", "test-secret-not-for-prod")
    monkeypatch.setenv("PREPFORGE_TOKEN_KEY", "test-token-key-not-for-prod")
    monkeypatch.setenv("PREPFORGE_ENV", "development")
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-google-client")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "test-google-secret")

    from prepforge_chess.api import config, db, main
    from prepforge_chess.api.ratelimit import limiter

    config.get_settings.cache_clear()
    db._engine = None
    db._SessionLocal = None
    limiter.enabled = False
    sa_tables.metadata.create_all(db.make_engine())
    return TestClient(main.app)


@pytest.fixture(autouse=True)
def _mock_google(monkeypatch):
    monkeypatch.setattr(
        "prepforge_chess.api.routers.google_auth.exchange_code",
        lambda **kw: {"access_token": "google-tok", "token_type": "Bearer"},
    )
    monkeypatch.setattr(
        "prepforge_chess.api.routers.google_auth.fetch_userinfo",
        lambda token, **kw: {"email": "Player@Gmail.com", "email_verified": True, "name": "Player One"},
    )


def _run_login_flow(client):
    r = client.get("/api/auth/google/login", follow_redirects=False)
    assert r.status_code == 307
    location = r.headers["location"]
    assert location.startswith("https://accounts.google.com/o/oauth2/v2/auth")
    state = parse_qs(urlparse(location).query)["state"][0]
    return client.get(
        f"/api/auth/google/callback?code=abc&state={state}", follow_redirects=False
    )


def test_providers_disabled_without_creds(client):
    # Shared client has no Google creds -> google disabled, password always on.
    assert client.get("/api/auth/providers").json() == {
        "google": False, "password": True, "password_reset": True,
    }


def test_providers_enabled_with_creds(google_client):
    assert google_client.get("/api/auth/providers").json() == {
        "google": True,
        "password": True,
        "password_reset": True,
    }


def test_login_503_when_unconfigured(client):
    r = client.get("/api/auth/google/login", follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "/?oauth_error=google_not_configured"


def test_login_redirects_with_pkce_and_flow_cookie(google_client):
    r = google_client.get("/api/auth/google/login", follow_redirects=False)
    assert r.status_code == 307
    query = parse_qs(urlparse(r.headers["location"]).query)
    assert query["client_id"] == ["test-google-client"]
    assert query["code_challenge_method"] == ["S256"]
    assert "code_challenge" in query
    assert "pf_google_oauth" in r.cookies


def test_callback_creates_user_and_signs_in(google_client):
    r = _run_login_flow(google_client)
    assert r.status_code == 303
    assert r.headers["location"] == "/?signed_in=1"

    status = google_client.get("/api/auth/me").json()
    assert status["email"] == "player@gmail.com"
    # display_name from Google's name claim is shown.
    assert status["display_name"] == "Player One"

    # The user was created with the lowercased email and no password.
    from prepforge_chess.api import db

    with db.make_engine().connect() as conn:
        row = conn.exec_driver_sql(
            "SELECT email, password_hash FROM users"
        ).fetchone()
    assert row[0] == "player@gmail.com"
    assert row[1] is None


def test_callback_state_mismatch_rejected(google_client):
    # Start a flow to set the cookie, then submit a different state.
    google_client.get("/api/auth/google/login", follow_redirects=False)
    r = google_client.get(
        "/api/auth/google/callback?code=abc&state=WRONG", follow_redirects=False
    )
    assert r.status_code == 303
    assert r.headers["location"] == "/?oauth_error=google_state_mismatch"
    assert any(
        c.startswith("pf_google_oauth=") and "Max-Age=0" in c
        for c in r.headers.get_list("set-cookie")
    )


def test_cancelling_at_google_is_a_cancel_not_a_failed_check(google_client):
    google_client.get("/api/auth/google/login", follow_redirects=False)
    r = google_client.get("/api/auth/google/callback?error=access_denied&state=x", follow_redirects=False)
    assert r.headers["location"] == "/?oauth_error=google_cancelled"


def test_callback_provider_failure_redirects_without_raw_error(google_client, monkeypatch):
    def fail(**kwargs):
        raise GoogleOAuthError("upstream secret detail")

    monkeypatch.setattr(
        "prepforge_chess.api.routers.google_auth.exchange_code", fail
    )
    r = _run_login_flow(google_client)
    assert r.status_code == 303
    assert r.headers["location"] == "/?oauth_error=google_provider_error"
    assert "upstream" not in r.headers["location"]


def test_callback_binds_to_existing_email_account(google_client, monkeypatch):
    # Pre-create a password account with the same email Google will return.
    from api_helpers import csrf_headers

    google_client.post(
        "/api/auth/register",
        json={"email": "player@gmail.com", "password": "longpassword1"},
        headers=csrf_headers(google_client),
    )
    google_client.post("/api/auth/logout", headers=csrf_headers(google_client))

    _run_login_flow(google_client)

    # Still exactly one user row (bound, not duplicated).
    from prepforge_chess.api import db

    with db.make_engine().connect() as conn:
        count = conn.exec_driver_sql("SELECT COUNT(*) FROM users").fetchone()[0]
    assert count == 1


def test_binding_a_password_account_ends_its_password_and_sessions(google_client):
    """Sign-up never proves the address: whoever registered this email with a
    password must not keep a way in once its Google owner signs in."""
    from api_helpers import csrf_headers
    from prepforge_chess.api import main

    squatter = TestClient(main.app)
    r = squatter.post(
        "/api/auth/register",
        json={"email": "player@gmail.com", "password": "squatterpw1"},
        headers=csrf_headers(squatter),
    )
    assert r.status_code == 201
    assert squatter.get("/api/auth/me").status_code == 200

    # The app tells the owner that the password no longer works.
    assert _run_login_flow(google_client).headers["location"] == "/?signed_in=password_ended"
    me = google_client.get("/api/auth/me").json()
    assert me["has_password"] is False
    assert me["display_name"] == "Player One"

    assert squatter.get("/api/auth/me").status_code == 401
    r = squatter.post(
        "/api/auth/login",
        json={"email": "player@gmail.com", "password": "squatterpw1"},
        headers=csrf_headers(squatter),
    )
    assert r.status_code == 401


def test_unverified_google_email_is_refused(google_client, monkeypatch):
    monkeypatch.setattr(
        "prepforge_chess.api.routers.google_auth.fetch_userinfo",
        lambda token, **kw: {"email": "player@gmail.com", "email_verified": False},
    )
    r = _run_login_flow(google_client)
    assert r.headers["location"] == "/?oauth_error=google_email_unverified"
    assert google_client.get("/api/auth/me").status_code == 401


def test_google_sign_up_keeps_the_guest(google_client):
    from api_helpers import csrf_headers

    guest = google_client.post("/api/auth/guest", headers=csrf_headers(google_client)).json()
    assert _run_login_flow(google_client).status_code == 303
    me = google_client.get("/api/auth/me").json()
    assert (me["id"], me["email"]) == (guest["id"], "player@gmail.com")
