"""Scout's one-request read of the caller's active repertoire trees."""
from __future__ import annotations

from api_helpers import csrf_headers
from build_edit import build_edit
from fastapi.testclient import TestClient


def _register(client: TestClient, email: str) -> None:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1", "display_name": email.split("@")[0]},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text


def _create(client: TestClient, name: str, color: str) -> dict:
    r = client.post("/api/repertoires/create", json={"name": name, "color": color}, headers=csrf_headers(client))
    assert r.status_code < 300, r.text
    return r.json()


def _add(client: TestClient, rep_id: str, parent_id: str, uci: str) -> str:
    r = build_edit(client, "add-move",
        json={"repertoire_id": rep_id, "parent_node_id": parent_id, "move_uci": uci},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    return r.json()["selected_node_id"]


def test_scout_trees_requires_auth(client):
    assert client.get("/api/scout/trees").status_code == 401


def test_scout_trees_returns_slim_trees_matching_build_load(client):
    _register(client, "a@example.com")
    white = _create(client, "KP", "white")
    root = white["selected_node_id"]
    e4 = _add(client, white["repertoire_id"], root, "e2e4")
    _add(client, white["repertoire_id"], e4, "e7e5")
    _add(client, white["repertoire_id"], root, "d2d4")
    black = _create(client, "Sicilian", "black")
    off = _create(client, "Old", "black")
    assert client.post(
        "/api/repertoires/set-active", json={"repertoire_id": off["repertoire_id"], "active": False},
        headers=csrf_headers(client),
    ).status_code == 200

    r = client.get("/api/scout/trees")
    assert r.status_code == 200, r.text
    reps = {rep["id"]: rep for rep in r.json()["repertoires"]}
    # Inactive repertoires are left out, as Scout's start-up leaves them out.
    assert set(reps) == {white["repertoire_id"], black["repertoire_id"]}
    assert reps[black["repertoire_id"]]["color"] == "black"
    assert reps[white["repertoire_id"]]["name"] == "KP"

    slim = reps[white["repertoire_id"]]["nodes"]
    assert all(set(node) == {"id", "parent_id", "uci", "depth", "is_enabled", "is_mainline"} for node in slim)
    full = client.get(f"/api/build/load?repertoire_id={white['repertoire_id']}").json()["nodes"]
    keys = ("id", "parent_id", "uci", "depth", "is_enabled", "is_mainline")
    # The same tree, in the same order, as the Build payload carries.
    assert slim == [{k: node[k] for k in keys} for node in full]
    assert slim[0]["depth"] == 0
    assert {(n["uci"], n["depth"]) for n in slim[1:]} == {("e2e4", 1), ("e7e5", 2), ("d2d4", 1)}


def test_scout_trees_is_owner_scoped(client):
    _register(client, "a@example.com")
    _create(client, "Mine", "white")
    from prepforge_chess.api import main

    other = TestClient(main.app)
    _register(other, "b@example.com")
    assert other.get("/api/scout/trees").json() == {"repertoires": []}


def test_tree_reads_answer_304_until_the_tree_changes(client):
    _register(client, "a@example.com")
    rep = _create(client, "KP", "white")
    rid, root = rep["repertoire_id"], rep["selected_node_id"]
    urls = ["/api/scout/trees", "/api/analyze/book", f"/api/build/load?repertoire_id={rid}"]
    tags = {}
    for url in urls:
        first = client.get(url)
        assert first.status_code == 200
        assert first.headers["cache-control"] == "private, no-cache"
        tags[url] = first.headers["etag"]
        again = client.get(url, headers={"If-None-Match": tags[url]})
        assert again.status_code == 304 and again.content == b""
        assert again.headers["etag"] == tags[url]

    _add(client, rid, root, "e2e4")  # a tree write bumps the revision
    for url in urls:
        fresh = client.get(url, headers={"If-None-Match": tags[url]})
        assert fresh.status_code == 200
        assert fresh.headers["etag"] != tags[url]
        tags[url] = fresh.headers["etag"]

    # Switching a repertoire off changes the book but not its own Build tree.
    assert client.post(
        "/api/repertoires/set-active", json={"repertoire_id": rid, "active": False},
        headers=csrf_headers(client),
    ).status_code == 200
    for url in urls[:2]:
        assert client.get(url, headers={"If-None-Match": tags[url]}).json() == {"repertoires": []}

    # Another account never matches this one's tag.
    from prepforge_chess.api import main

    other = TestClient(main.app)
    _register(other, "b@example.com")
    assert other.get(urls[0], headers={"If-None-Match": tags[urls[0]]}).status_code == 200
