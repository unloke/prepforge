"""A page writes only into the account it was opened for: two tabs of one browser
share the session cookie, so each request names its page's account."""
from __future__ import annotations

from api_helpers import csrf_headers, register_user
from build_edit import build_edit

PGN = '[White "a"]\n[Black "b"]\n[Result "*"]\n\n1. e4 e5 *\n'


def signed_up(client, email):
    register_user(client, email)
    return client.get("/api/auth/me").json()["id"]


def page_of(client, user_id):
    return {**csrf_headers(client), "X-PF-Account": user_id}


def test_a_page_of_another_account_is_asked_to_sign_in_and_changes_nothing(client):
    ann = signed_up(client, "ann@example.com")
    signed_up(client, "bob@example.com")  # the other tab signs Bob in: the browser's cookie is his now

    refused = client.post("/api/settings", json={"stockfish_depth": 27}, headers=page_of(client, ann))
    assert (refused.status_code, refused.json()["detail"]) == (401, "not authenticated")
    assert client.get("/api/settings").json()["stockfish_depth"] != 27
    # Not 404: an edit of Ann's repertoire is kept until she signs in again.
    missing = {"repertoire_id": "00000000-0000-4000-8000-000000000000", "moves": []}
    assert build_edit(client, "add-moves", json=missing, headers=page_of(client, ann)).status_code == 401
    assert client.get("/api/auth/me", headers={"X-PF-Account": ann}).status_code == 401


def test_the_pages_own_account_and_requests_that_name_none_go_through(client):
    ann = signed_up(client, "ann@example.com")
    assert client.post("/api/settings", json={"stockfish_depth": 20}, headers=page_of(client, ann)).status_code == 200
    assert client.post("/api/settings", json={"stockfish_depth": 21}, headers=csrf_headers(client)).status_code == 200


def test_signing_in_from_that_page_still_works(client):
    ann = signed_up(client, "ann@example.com")
    signed_up(client, "bob@example.com")
    r = client.post("/api/auth/login", json={"email": "ann@example.com", "password": "longpassword1"},
                    headers=page_of(client, ann))
    assert (r.status_code, r.json()["id"]) == (200, ann)


def test_a_guest_page_follows_its_work_into_the_account(client):
    register_user(client, "ann@example.com")
    client.post("/api/auth/logout", headers=csrf_headers(client))
    guest = client.post("/api/auth/guest", headers=csrf_headers(client)).json()["id"]
    page = page_of(client, guest)
    assert client.post("/api/repertoires/import-pgn", headers=page,
                       json={"name": "Mine", "color": "white", "pgn": PGN}).status_code == 200
    client.post("/api/auth/login", json={"email": "ann@example.com", "password": "longpassword1"}, headers=page)
    # The guest row is gone, merged into Ann: the other guest tab goes on with the same work.
    assert [r["name"] for r in client.get("/api/repertoires", headers=page).json()["repertoires"]] == ["Mine"]
