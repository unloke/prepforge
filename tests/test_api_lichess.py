"""Lichess account-linking flow (OAuth network calls mocked)."""
from __future__ import annotations

from urllib.parse import parse_qs, urlparse

import pytest

from api_helpers import csrf_headers, register_user, run_lichess_link
from prepforge_chess.services.lichess_oauth import LichessOAuthError


pytestmark = pytest.mark.usefixtures("mock_lichess")


def test_link_status_and_unlink(client):
    register_user(client, "coach@example.com")

    assert client.get("/api/lichess").json() == {"linked": False, "username": None, "accounts": []}

    r = run_lichess_link(client)
    assert r.status_code == 303
    assert "lichess=linked" in r.headers["location"]

    status = client.get("/api/lichess").json()
    link_id = status["accounts"][0]["id"]
    assert link_id
    assert status == {
        "linked": True,
        "username": "TestUser",
        "accounts": [{"id": link_id, "username": "TestUser", "is_primary": True}],
    }

    # Token is stored encrypted, never plaintext.
    from prepforge_chess.api import db

    with db.make_engine().connect() as conn:
        row = conn.exec_driver_sql("SELECT encrypted_token FROM linked_accounts").fetchone()
    assert row is not None
    assert "lichess-tok" not in row[0]  # ciphertext, not the raw token

    # Unlink.
    assert client.delete("/api/lichess", headers=csrf_headers(client)).status_code == 204
    assert client.get("/api/lichess").json()["linked"] is False


def test_callback_rejects_state_mismatch(client):
    register_user(client, "coach@example.com")
    client.get("/api/lichess/login", follow_redirects=False)
    r = client.get("/api/lichess/callback?code=abc&state=wrong", follow_redirects=False)
    assert r.status_code == 303
    assert r.headers["location"] == "/?oauth_error=lichess_state_mismatch"
    assert any(
        c.startswith("pf_lichess_oauth=") and "Max-Age=0" in c
        for c in r.headers.get_list("set-cookie")
    )


def test_callback_provider_failure_redirects_without_raw_error(client, monkeypatch):
    register_user(client, "provider-error@example.com")
    start = client.get("/api/lichess/login", follow_redirects=False)
    state = parse_qs(
        urlparse(start.headers["location"]).query
    )["state"][0]

    def fail(**kwargs):
        raise LichessOAuthError("upstream secret detail")

    monkeypatch.setattr("prepforge_chess.api.routers.lichess.exchange_code", fail)
    r = client.get(
        f"/api/lichess/callback?code=abc&state={state}", follow_redirects=False
    )
    assert r.status_code == 303
    assert r.headers["location"] == "/?oauth_error=lichess_provider_error"
    assert "upstream" not in r.headers["location"]


def test_cannot_link_account_owned_by_another_user(client):
    # User A links TestUser.
    register_user(client, "a@example.com")
    assert run_lichess_link(client).status_code == 303
    client.post("/api/auth/logout", headers=csrf_headers(client))

    # User B tries to link the same Lichess identity -> 409.
    register_user(client, "b@example.com")
    r = run_lichess_link(client)
    assert r.status_code == 303
    assert r.headers["location"] == "/?oauth_error=lichess_account_taken"


def _lichess_name(monkeypatch, name):
    monkeypatch.setattr(
        "prepforge_chess.api.routers.lichess.fetch_username", lambda token, **kw: name
    )


def test_the_same_account_in_other_capitals_is_not_a_second_identity(client, monkeypatch):
    register_user(client, "a@example.com")
    run_lichess_link(client)
    _lichess_name(monkeypatch, "TESTUSER")
    assert run_lichess_link(client).headers["location"] == "/?lichess=linked"
    accounts = client.get("/api/lichess").json()["accounts"]
    assert [a["username"] for a in accounts] == ["TESTUSER"]

    client.post("/api/auth/logout", headers=csrf_headers(client))
    register_user(client, "b@example.com")
    _lichess_name(monkeypatch, "testuser")
    r = run_lichess_link(client)
    assert r.headers["location"] == "/?oauth_error=lichess_account_taken"


def test_cancelling_on_lichess_is_not_an_error(client):
    register_user(client, "coach@example.com")
    client.get("/api/lichess/login", follow_redirects=False)
    r = client.get(
        "/api/lichess/callback?error=access_denied&state=x", follow_redirects=False
    )
    assert r.headers["location"] == "/?lichess=cancelled"
    assert client.get("/api/lichess").json()["linked"] is False


def test_link_requires_auth(client):
    assert client.get("/api/lichess").status_code == 401
    # A page, not a request: it goes back to the app, which says why.
    for path in ("login", "callback?code=abc&state=x"):
        r = client.get(f"/api/lichess/{path}", follow_redirects=False)
        assert (r.status_code, r.headers["location"]) == (303, "/?oauth_error=lichess_signed_out")


def test_declining_at_lichess_is_a_cancel_not_a_failed_check(client):
    register_user(client, "coach@example.com")
    client.get("/api/lichess/login", follow_redirects=False)
    r = client.get("/api/lichess/callback?error=access_denied&state=x", follow_redirects=False)
    assert r.headers["location"] == "/?oauth_error=lichess_cancelled"


def test_unlinking_and_deleting_the_account_end_the_token_at_lichess(client, revoked_tokens):
    register_user(client, "coach@example.com")
    run_lichess_link(client)
    link = client.get("/api/lichess").json()["accounts"][0]["id"]
    assert client.delete(f"/api/lichess/{link}", headers=csrf_headers(client)).status_code == 204
    assert revoked_tokens == ["lichess-tok"]
    run_lichess_link(client)
    client.delete("/api/lichess", headers=csrf_headers(client))
    assert len(revoked_tokens) == 2
    run_lichess_link(client)
    me = client.get("/api/auth/me").json()["id"]
    gone = client.request("DELETE", "/api/account", json={"account_id": me, "confirm": "DELETE"}, headers=csrf_headers(client))
    assert gone.status_code == 200
    assert len(revoked_tokens) == 3


def test_an_unreachable_lichess_does_not_stop_an_unlink(monkeypatch):
    from prepforge_chess.services import lichess_oauth

    asked = []

    def refuse(request, timeout):
        asked.append((request.get_method(), request.full_url, request.headers["Authorization"]))
        raise OSError("down")

    monkeypatch.setattr(lichess_oauth.urllib.request, "urlopen", refuse)
    lichess_oauth.revoke_token("tok")
    assert asked == [("DELETE", "https://lichess.org/api/token", "Bearer tok")]


def test_second_identity_links_alongside_first_and_can_become_primary(client, monkeypatch):
    register_user(client, "multi@example.com")
    assert run_lichess_link(client).status_code == 303

    monkeypatch.setattr(
        "prepforge_chess.api.routers.lichess.fetch_username",
        lambda token, **kw: "SecondUser",
    )
    assert run_lichess_link(client).status_code == 303

    status = client.get("/api/lichess").json()
    assert status["linked"] is True
    assert status["username"] == "TestUser"
    assert {a["username"] for a in status["accounts"]} == {"TestUser", "SecondUser"}
    primaries = [a for a in status["accounts"] if a["is_primary"]]
    assert len(primaries) == 1 and primaries[0]["username"] == "TestUser"

    second = next(a for a in status["accounts"] if a["username"] == "SecondUser")
    r = client.post(
        "/api/lichess/primary",
        json={"account_id": second["id"]},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200
    status = r.json()
    assert status["username"] == "SecondUser"
    assert [a["username"] for a in status["accounts"] if a["is_primary"]] == ["SecondUser"]


def test_same_user_relinking_same_identity_refreshes_token_and_primary(client):
    register_user(client, "relink@example.com")
    assert run_lichess_link(client).status_code == 303
    first = client.get("/api/lichess").json()
    assert len(first["accounts"]) == 1

    assert run_lichess_link(client).status_code == 303
    second = client.get("/api/lichess").json()
    assert len(second["accounts"]) == 1
    assert second["accounts"][0]["is_primary"] is True


def test_unlink_one_promotes_oldest_remaining_to_primary(client, monkeypatch):
    register_user(client, "unlinkone@example.com")
    assert run_lichess_link(client).status_code == 303

    monkeypatch.setattr(
        "prepforge_chess.api.routers.lichess.fetch_username",
        lambda token, **kw: "SecondUser",
    )
    assert run_lichess_link(client).status_code == 303

    status = client.get("/api/lichess").json()
    primary = next(a for a in status["accounts"] if a["is_primary"])
    other = next(a for a in status["accounts"] if not a["is_primary"])
    assert (
        client.delete(f"/api/lichess/{primary['id']}", headers=csrf_headers(client)).status_code
        == 204
    )
    status = client.get("/api/lichess").json()
    assert status["username"] == other["username"]
    assert [a["username"] for a in status["accounts"] if a["is_primary"]] == [other["username"]]


def test_primary_and_unlink_reject_unknown_account(client):
    register_user(client, "unknown@example.com")
    assert run_lichess_link(client).status_code == 303
    assert (
        client.post(
            "/api/lichess/primary",
            json={"account_id": "nope"},
            headers=csrf_headers(client),
        ).status_code
        == 404
    )
    assert (
        client.delete("/api/lichess/nope", headers=csrf_headers(client)).status_code == 404
    )


def test_a_guest_links_and_signing_in_brings_the_link_along(client):
    body = {"email": "coach@example.com", "password": "supersecret123"}
    client.post("/api/auth/register", json=body, headers=csrf_headers(client))
    client.post("/api/auth/logout", headers=csrf_headers(client))
    client.post("/api/auth/guest", headers=csrf_headers(client))
    assert run_lichess_link(client).headers["location"] == "/?lichess=linked"
    client.post("/api/auth/login", json=body, headers=csrf_headers(client))
    assert client.get("/api/lichess").json()["username"] == "TestUser"


def test_a_lost_guest_does_not_hold_a_lichess_identity(client):
    client.post("/api/auth/guest", headers=csrf_headers(client))
    run_lichess_link(client)
    client.cookies.clear()
    register_user(client, "coach@example.com")
    assert run_lichess_link(client).headers["location"] == "/?lichess=linked"
    assert client.get("/api/lichess").json()["linked"] is True
