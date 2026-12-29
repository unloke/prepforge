"""Phase 2b-2e: the last SPA Build/import/board endpoints ported off web/server.py.

Covers ``POST /api/build/{action,annotations,export}``,
and ``POST /api/repertoires/{import,import-pgn}``. All are pure data ops (no
server-side engine), owner-gated where they touch stored repertoires.
"""
from __future__ import annotations

from fastapi.testclient import TestClient
import pytest

from api_helpers import csrf_headers


def _register(client: TestClient, email: str, *, display_name: str | None = None) -> str:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1", "display_name": display_name},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _client() -> TestClient:
    from prepforge_chess.api import main

    return TestClient(main.app)


def _create_with_move(client: TestClient, name: str = "White e4") -> tuple[str, str, str]:
    """Create a White repertoire and play 1.e4, returning (rep_id, root_id, move_node_id)."""
    create = client.post(
        "/api/repertoires/create",
        json={"name": name, "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    root_id = create["selected_node_id"]
    moved = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep_id, "parent_node_id": root_id, "move_uci": "e2e4"},
        headers=csrf_headers(client),
    ).json()
    return rep_id, root_id, moved["selected_node_id"]


# ---- build/action -----------------------------------------------------------


def test_action_requires_csrf(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    r = client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "mark_critical"},
    )
    assert r.status_code == 403


def test_action_add_tag_and_comment(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)

    tagged = client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "add_tag", "value": "sharp"},
        headers=csrf_headers(client),
    )
    assert tagged.status_code == 200, tagged.text
    node = next(n for n in tagged.json()["nodes"] if n["id"] == node_id)
    assert "sharp" in node["tags"]

    commented = client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "add_comment", "value": "key move"},
        headers=csrf_headers(client),
    )
    assert commented.status_code == 200
    node = next(n for n in commented.json()["nodes"] if n["id"] == node_id)
    assert node["comment"] == "key move"


def test_action_add_tag_without_value_is_400(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    r = client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "add_tag"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_action_delete_removes_node(client):
    _register(client, "a@example.com")
    rep_id, root_id, node_id = _create_with_move(client)
    r = client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "delete"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["nodes_total"] == 1  # only root remains
    assert all(n["id"] != node_id for n in body["nodes"])
    assert body["selected_node_id"] == root_id


# ---- build/delete-nodes (local-first delete flush) ---------------------------


def _add_move(client: TestClient, rep_id: str, parent_id: str, uci: str) -> str:
    body = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep_id, "parent_node_id": parent_id, "move_uci": uci},
        headers=csrf_headers(client),
    ).json()
    return body["selected_node_id"]


def _delete_nodes(client: TestClient, rep_id: str, node_ids: list[str]):
    return client.post(
        "/api/build/delete-nodes",
        json={"repertoire_id": rep_id, "node_ids": node_ids},
        headers=csrf_headers(client),
    )


def test_delete_nodes_requires_csrf(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    r = client.post(
        "/api/build/delete-nodes",
        json={"repertoire_id": rep_id, "node_ids": [node_id]},
    )
    assert r.status_code == 403


def test_delete_nodes_removes_whole_subtree(client):
    """Deleting a subtree root removes every descendant; the payload and the
    removed_node_ids echo agree."""
    _register(client, "a@example.com")
    rep_id, _root, e4 = _create_with_move(client)
    e5 = _add_move(client, rep_id, e4, "e7e5")
    nf3 = _add_move(client, rep_id, e5, "g1f3")
    r = _delete_nodes(client, rep_id, [e4])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["nodes_total"] == 1  # only root remains
    assert set(body["removed_node_ids"]) == {e4, e5, nf3}


def test_delete_nodes_is_idempotent_per_id(client):
    """An id already removed (by an earlier subtree in the same batch, or by a
    previous flush) is skipped, not an error — the client over-deletes freely."""
    _register(client, "a@example.com")
    rep_id, _root, e4 = _create_with_move(client)
    e5 = _add_move(client, rep_id, e4, "e7e5")
    # e5 dies twice: as e4's descendant and by its own id; plus a bogus id.
    r = _delete_nodes(client, rep_id, [e4, e5, "no-such-node"])
    assert r.status_code == 200, r.text
    assert set(r.json()["removed_node_ids"]) == {e4, e5}
    # A second flush of the same batch is a no-op.
    again = _delete_nodes(client, rep_id, [e4, e5])
    assert again.status_code == 200
    assert again.json()["removed_node_ids"] == []


def test_delete_nodes_rejects_the_root(client):
    _register(client, "a@example.com")
    rep_id, root_id, _node = _create_with_move(client)
    assert _delete_nodes(client, rep_id, [root_id]).status_code == 400


def test_delete_nodes_caps_batch_size(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client)
    too_many = [f"id-{i}" for i in range(201)]
    assert _delete_nodes(client, rep_id, too_many).status_code == 422


def test_delete_nodes_is_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    rep_id, _root, node_id = _create_with_move(client)
    other = _client()
    _register(other, "b@example.com", display_name="B")
    assert _delete_nodes(other, rep_id, [node_id]).status_code == 404


def test_delete_then_readd_creates_a_fresh_node(client):
    """The client flushes deletes before adds so a replayed move lands as a new
    node instead of deduping against the dying one."""
    _register(client, "a@example.com")
    rep_id, root_id, e4 = _create_with_move(client)
    assert _delete_nodes(client, rep_id, [e4]).status_code == 200
    r = client.post(
        "/api/build/add-moves",
        json={
            "repertoire_id": rep_id,
            "moves": [{"tempId": "tmp-1", "parentRef": root_id, "uci": "e2e4"}],
        },
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    new_id = body["id_map"]["tmp-1"]
    assert new_id != e4
    assert any(n["id"] == new_id and n["uci"] == "e2e4" for n in body["nodes"])


def test_action_unknown_is_400(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    r = client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "frobnicate"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


def test_action_is_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    rep_id, _root, node_id = _create_with_move(client)

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = other.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": node_id, "action": "mark_critical"},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


# ---- build/annotations ------------------------------------------------------


def test_annotations_persist_and_echo(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    r = client.post(
        "/api/build/annotations",
        json={"repertoire_id": rep_id, "node_id": node_id, "arrows": ["e2e4"], "circles": ["d4"]},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["node_id"] == node_id
    assert body["arrows"] == ["e2e4"]
    assert body["circles"] == ["d4"]
    # D-02: mutations report the fresh revision so clients can track it.
    assert body["revision"] >= 1

    # Persisted: the Build payload now carries the annotations.
    load = client.get("/api/build/load", params={"repertoire_id": rep_id}).json()
    node = next(n for n in load["nodes"] if n["id"] == node_id)
    assert node["arrows"] == ["e2e4"]
    assert node["circles"] == ["d4"]


def test_a_drawing_no_board_can_show_is_not_stored(client):
    _register(client, "a@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    drawn = client.post("/api/build/annotations", headers=csrf_headers(client), json={
        "repertoire_id": rep_id, "node_id": node_id,
        "arrows": ["Gzz", "G<img src=x>", "Re2e4"], "circles": ["Gz9", "Yd4"]}).json()
    assert (drawn["arrows"], drawn["circles"]) == (["Re2e4"], ["Yd4"])
    node = next(n for n in client.get("/api/build/load", params={"repertoire_id": rep_id}).json()["nodes"] if n["id"] == node_id)
    assert (node["arrows"], node["circles"]) == (["Re2e4"], ["Yd4"])


def test_annotations_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    rep_id, _root, node_id = _create_with_move(client)

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = other.post(
        "/api/build/annotations",
        json={"repertoire_id": rep_id, "node_id": node_id, "arrows": [], "circles": []},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


def test_annotations_cap_arrows_and_circles(client):
    _register(client, "annotation-cap@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    for field in ("arrows", "circles"):
        payload = {
            "repertoire_id": rep_id,
            "node_id": node_id,
            "arrows": [],
            "circles": [],
        }
        payload[field] = ["e2e4"] * 65
        response = client.post(
            "/api/build/annotations",
            json=payload,
            headers=csrf_headers(client),
        )
        assert response.status_code == 422


# ---- build/export -----------------------------------------------------------


def test_export_json_and_pgn(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client, name="My Sicilian!")

    js = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "json"},
        headers=csrf_headers(client),
    )
    assert js.status_code == 200, js.text
    body = js.json()
    assert body["filename"] == "my-sicilian.prepforge.json"
    assert body["mime"] == "application/json"
    assert body["content"].strip().startswith("{")

    pgn = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "pgn"},
        headers=csrf_headers(client),
    )
    assert pgn.status_code == 200, pgn.text
    assert pgn.json()["filename"] == "my-sicilian.pgn"
    assert "e4" in pgn.json()["content"]


def test_export_bad_format_is_400(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client)
    r = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "docx"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


def test_export_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    rep_id, _root, _node = _create_with_move(client)

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = other.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "json"},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


def test_export_tree_pgn(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client, name="Tree Rep")
    r = client.get("/api/repertoires/export-pgn", params={"repertoire_id": rep_id})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["filename"] == "tree-rep.pgn"
    assert body["mime"] == "application/x-chess-pgn"
    assert "e4" in body["content"]


def test_export_line_of_an_unknown_node_is_400_not_500(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client)
    r = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "pgn", "node_id": "tmp-not-saved"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400, r.text


def test_tree_pgn_round_trip_keeps_disabled_lines_and_tags(client):
    """Export PGN then Import PGN: a disabled branch stays disabled and tags stay
    tags, instead of turning into comment text."""
    _register(client, "a@example.com")
    rep_id, _root, node = _create_with_move(client, name="Round Trip")
    post = lambda path, body: client.post(path, json=body, headers=csrf_headers(client))  # noqa: E731
    assert post("/api/build/action", {"repertoire_id": rep_id, "node_id": node, "action": "add_comment",
                                      "value": "Main idea"}).status_code == 200
    assert post("/api/build/action", {"repertoire_id": rep_id, "node_id": node, "action": "add_tag",
                                      "value": "critical"}).status_code == 200
    assert post("/api/build/action", {"repertoire_id": rep_id, "node_id": node,
                                      "action": "disable_branch"}).status_code == 200
    exported = client.get("/api/repertoires/export-pgn", params={"repertoire_id": rep_id}).json()["content"]
    assert "[%pf-disabled]" in exported and "[%pf-tags " in exported and "critical" in exported
    back = post("/api/repertoires/import-pgn", {"pgn": exported, "name": "Back", "color": "white"})
    assert back.status_code == 200, back.text
    (first,) = [n for n in back.json()["nodes"] if n["depth"] == 1]
    assert first["comment"] == "Main idea"
    assert first["is_enabled"] is False
    assert "critical" in first["tags"]


def test_tree_pgn_round_trip_keeps_a_comment_that_looks_like_a_marker(client):
    """Review of #325: an enabled move whose own note ends in "[disabled]" (or in
    a bracket that reads like a tag) came back disabled, with the end of the
    note gone. The exported markers are now told apart from the note's text."""
    _register(client, "a@example.com")
    rep_id, _root, node = _create_with_move(client, name="Lookalike")
    post = lambda path, body: client.post(path, json=body, headers=csrf_headers(client))  # noqa: E731
    note = "Recall this line [disabled]"
    assert post("/api/build/action", {"repertoire_id": rep_id, "node_id": node, "action": "add_comment",
                                      "value": note}).status_code == 200
    exported = client.get("/api/repertoires/export-pgn", params={"repertoire_id": rep_id}).json()["content"]
    back = post("/api/repertoires/import-pgn", {"pgn": exported, "name": "Back", "color": "white"})
    assert back.status_code == 200, back.text
    (first,) = [n for n in back.json()["nodes"] if n["depth"] == 1]
    assert first["comment"] == note
    assert first["is_enabled"] is True


def test_import_pgn_from_elsewhere_keeps_bracketed_comments(client):
    _register(client, "a@example.com")
    r = client.post("/api/repertoires/import-pgn", json={
        "pgn": "1. e4 { Best by test [disabled] } e5 *", "name": "Plain", "color": "white"},
        headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    (first,) = [n for n in r.json()["nodes"] if n["depth"] == 1]
    assert first["comment"] == "Best by test [disabled]"
    assert first["is_enabled"] is True


def test_export_tree_pgn_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    rep_id, _root, _node = _create_with_move(client)

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = other.get("/api/repertoires/export-pgn", params={"repertoire_id": rep_id})
    assert r.status_code == 404


# ---- repertoires/import (package json) --------------------------------------


def test_import_json_round_trip_and_claims_owner(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client, name="Export Me")
    package = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "json"},
        headers=csrf_headers(client),
    ).json()["content"]

    r = client.post(
        "/api/repertoires/import",
        json={"package_json": package},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "Export Me"
    assert body["nodes_total"] == 2  # root + e4
    assert body["summary"]["added_nodes"] == 2


def test_import_empty_package_is_400(client):
    _register(client, "a@example.com")
    r = client.post(
        "/api/repertoires/import",
        json={"package_json": "   "},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_import_package_rejects_oversized_payload(client):
    _register(client, "large-package@example.com")
    response = client.post(
        "/api/repertoires/import",
        json={"package_json": "x" * 5_000_001},
        headers=csrf_headers(client),
    )
    assert response.status_code == 422


def test_import_package_obeys_free_repertoire_quota(client):
    _register(client, "quota-package@example.com")
    rep_id, _root, _node = _create_with_move(client, name="Export Me")
    package = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "json"},
        headers=csrf_headers(client),
    ).json()["content"]
    for index in range(4):
        response = client.post(
            "/api/repertoires/create",
            json={"name": f"Quota {index}", "color": "white"},
            headers=csrf_headers(client),
        )
        assert response.status_code == 200, response.text

    response = client.post(
        "/api/repertoires/import",
        json={"package_json": package},
        headers=csrf_headers(client),
    )
    assert response.status_code == 402
    assert "Delete one to add another" in response.json()["detail"]


def test_imported_repertoire_is_owner_isolated(client):
    _register(client, "a@example.com")
    rep_id, _root, _node = _create_with_move(client, name="Mine")
    package = client.post(
        "/api/build/export",
        json={"repertoire_id": rep_id, "format": "json"},
        headers=csrf_headers(client),
    ).json()["content"]

    other = _client()
    _register(other, "b@example.com")
    imported = other.post(
        "/api/repertoires/import",
        json={"package_json": package},
        headers=csrf_headers(other),
    ).json()

    # B's import is B's; A does not see it in their list.
    a_reps = {r["id"] for r in client.get("/api/repertoires").json()["repertoires"]}
    assert imported["repertoire_id"] not in a_reps
    b_reps = {r["id"] for r in other.get("/api/repertoires").json()["repertoires"]}
    assert imported["repertoire_id"] in b_reps


# ---- repertoires/import-pgn -------------------------------------------------


def test_import_pgn_creates_repertoire(client):
    _register(client, "a@example.com")
    r = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": "1. e4 e5 2. Nf3 *", "name": "King Pawn", "color": "white"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "King Pawn"
    assert body["color"] == "white"
    assert body["nodes_total"] >= 3  # root + e4 + e5 + Nf3


def test_import_pgn_rejects_bad_color(client):
    _register(client, "a@example.com")
    r = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": "1. e4 *", "name": "X", "color": "green"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


@pytest.mark.parametrize("pgn", ["this is not chess PGN 123", '[Event "Headers only"]\n\n*', "*", " ", "1. e4 e5 2. Ke3 *"])
def test_import_pgn_rejects_invalid_or_zero_moves_without_persisting(client, pgn):
    _register(client, "invalid-pgn@example.com")
    before = client.get("/api/repertoires").json()
    response = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": pgn, "name": "Invalid", "color": "white"},
        headers=csrf_headers(client),
    )
    assert response.status_code == 400, response.text
    assert "PGN" in response.json()["detail"]
    assert client.get("/api/repertoires").json() == before


def test_import_pgn_preserves_branches(client):
    _register(client, "branched-pgn@example.com")
    response = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": "1. e4 e5 (1... c5) 2. Nf3 *", "name": "Branches", "color": "white"},
        headers=csrf_headers(client),
    )
    assert response.status_code == 200, response.text
    assert response.json()["nodes_total"] == 5
    assert {n["uci"] for n in response.json()["nodes"]} >= {"e2e4", "e7e5", "c7c5", "g1f3"}


def test_import_pgn_rejects_oversized_payload(client):
    _register(client, "large-pgn@example.com")
    response = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": "x" * 1_000_001, "name": "Too large", "color": "white"},
        headers=csrf_headers(client),
    )
    assert response.status_code == 422


def test_import_pgn_obeys_free_repertoire_quota(client):
    _register(client, "quota-pgn@example.com")
    assert client.get("/api/auth/me").json()["repertoire_count"] == 0
    for index in range(5):
        response = client.post(
            "/api/repertoires/create",
            json={"name": f"Quota {index}", "color": "white"},
            headers=csrf_headers(client),
        )
        assert response.status_code == 200, response.text
    me = client.get("/api/auth/me").json()
    assert me["repertoire_limit"] == 5
    assert me["repertoire_count"] == 5

    response = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": "1. e4 *", "name": "Over quota", "color": "white"},
        headers=csrf_headers(client),
    )
    assert response.status_code == 402
    assert "Delete one to add another" in response.json()["detail"]


def test_build_response_lost_retries_recover_add_ids_and_delete_receipt(client):
    _register(client, "recovery@example.com")
    rep, root, e4 = _create_with_move(client)
    body = {"repertoire_id": rep,
            "moves": [{"tempId": "tmp-recovery", "parentRef": e4, "uci": "e7e5"}]}
    first = client.post("/api/build/add-moves", json=body, headers=csrf_headers(client))
    assert first.status_code == 200
    retry = client.post("/api/build/add-moves", json=body, headers=csrf_headers(client))
    assert retry.status_code == 200, retry.text
    assert retry.json()["id_map"] == first.json()["id_map"]
    assert retry.json()["revision"] == first.json()["revision"]
    deletion = {"repertoire_id": rep, "node_ids": [e4]}
    first_delete = client.post("/api/build/delete-nodes", json=deletion, headers=csrf_headers(client))
    assert first_delete.status_code == 200
    again = client.post("/api/build/delete-nodes", json=deletion, headers=csrf_headers(client))
    assert again.status_code == 200, again.text
    assert again.json()["removed_node_ids"] == first_delete.json()["removed_node_ids"]
    assert again.json()["revision"] == first_delete.json()["revision"]


def test_build_receipt_failure_rolls_back_the_tree_and_revision(client, monkeypatch):
    import pytest
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
    _register(client, "atomic-receipt@example.com")
    rep, root, e4 = _create_with_move(client)
    before = client.get(f"/api/build/load?repertoire_id={rep}").json()
    body = {"repertoire_id": rep,
            "moves": [{"tempId": "tmp-atomic", "parentRef": e4, "uci": "e7e5"}]}
    write = WorkspaceRepository.write_user_setting
    def fail_receipt(repo, conn, owner, key, value):
        if key.startswith("build-receipt:"):
            raise RuntimeError("receipt failed")
        return write(repo, conn, owner, key, value)
    with monkeypatch.context() as patch:
        patch.setattr(WorkspaceRepository, "write_user_setting", fail_receipt)
        with pytest.raises(RuntimeError, match="receipt failed"):
            client.post("/api/build/add-moves", json=body, headers=csrf_headers(client))
    after = client.get(f"/api/build/load?repertoire_id={rep}").json()
    assert after["revision"] == before["revision"]
    assert after["nodes"] == before["nodes"]
    retry = client.post("/api/build/add-moves", json=body, headers=csrf_headers(client))
    assert retry.status_code == 200, retry.text
    assert "tmp-atomic" in retry.json()["id_map"]

def test_annotations_foreign_node_is_gone_and_concurrent_drawings_are_last_writer_wins(client):
    _register(client, "annotation-check@example.com")
    rep_id, _root, node_id = _create_with_move(client)
    _other_rep, _other_root, other_node = _create_with_move(client)
    revision = client.get("/api/build/load", params={"repertoire_id": rep_id}).json()["revision"]
    foreign = client.post("/api/build/annotations", json={"repertoire_id": rep_id,
        "node_id": other_node, "arrows": ["Ga1a2"]}, headers=csrf_headers(client))
    assert foreign.status_code == 409
    assert foreign.json()["detail"]["error"] == "node_deleted"
    assert client.get("/api/build/load", params={"repertoire_id": rep_id}).json()["revision"] == revision
    for arrows in (["Ga1a2"], ["Ga1a3"]):
        saved = client.post("/api/build/annotations", json={"repertoire_id": rep_id,
            "node_id": node_id, "arrows": arrows}, headers=csrf_headers(client))
        assert saved.status_code == 200
    nodes = client.get("/api/build/load", params={"repertoire_id": rep_id}).json()["nodes"]
    assert next(n for n in nodes if n["id"] == node_id)["arrows"] == ["Ga1a3"]
