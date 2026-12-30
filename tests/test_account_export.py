"""The account export: every kind of thing the account owns, and a file Import takes back."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from api_helpers import csrf_headers, register_user
from build_edit import build_edit
from prepforge_chess.storage import sa_tables as t
from test_api_analyze import _classify_save, _prepare

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

# Where each table's rows show in the export, or why they don't. A new table fails the
# test below until someone decides.
EXPORTED = {
    "users": "account", "linked_accounts": "linked_accounts", "user_settings": "settings",
    "teams": "teams", "team_members": "teams", "games": "games", "analysis_results": "games",
    "repertoires": "repertoires", "opening_nodes": "repertoires", "repertoire_access": "shares",
    "position_threads": "messages", "position_messages": "messages",
    "training_progress": "training_progress", "train_reviews": "train_reviews",
    "training_sessions": "training_sessions",
}
NOT_EXPORTED = {
    "auth_sessions": "a key to the account", "password_reset_tokens": "a key to the account",
    "team_invites": "a key to a team", "train_attempt_receipts": "dedupes retries",
    "trained_shares": "a choice about other people's repertoires",
    "repertoire_ops": "catches other devices up", "positions": "shared by every account",
    "engine_evaluations": "shared by every account", "moves": "the games' PGN and analysis",
}


def test_every_table_is_exported_or_has_a_reason():
    assert {**EXPORTED, **NOT_EXPORTED}.keys() == t.metadata.tables.keys()
    assert not EXPORTED.keys() & NOT_EXPORTED.keys()


@pytest.fixture
def bundle(client):
    def post(path, **body):
        reply = client.post(path, json=body, headers=csrf_headers(client))
        assert reply.status_code < 300, reply.text
        return reply.json()

    with TestClient(client.app) as friend:
        register_user(friend, "friend@example.com")
    register_user(client, "me@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    rep = post("/api/repertoires/create", name="Mine", color="white")
    build_edit(client, "add-move", {
        "repertoire_id": rep["repertoire_id"], "parent_node_id": rep["selected_node_id"], "move_uci": "e2e4"})
    team = post("/api/teams", name="Club")
    post("/api/repertoires/access", repertoire_id=rep["repertoire_id"], team_id=team["id"], role="view")
    post("/api/repertoires/access", repertoire_id=rep["repertoire_id"], person="friend@example.com", role="edit")
    post("/api/build/discussions", repertoire_id=rep["repertoire_id"], fen=START, body="My note")
    return client.get("/api/account/export").json()


def test_the_export_holds_every_kind_of_thing_the_account_owns(bundle):
    assert set(EXPORTED.values()) <= bundle.keys()
    analysis = bundle["games"][0]["analysis"]
    assert analysis["engine"] and [move["san"] for move in analysis["moves"]] == ["e4", "e5", "Nf3", "Nc6"]
    assert all(move["classification"] for move in analysis["moves"])
    assert [(team["name"], team["role"]) for team in bundle["teams"]] == [("Club", "owner")]
    assert [(m["repertoire"], m["body"]) for m in bundle["messages"]] == [("Mine", "My note")]
    (share,) = bundle["shares"]
    assert share["repertoire_id"] == bundle["repertoires"][0]["repertoire"]["id"]
    assert sorted(w["role"] for w in share["with"]) == ["edit", "view"]


def test_its_repertoires_import_as_they_are(client, bundle):
    package = json.dumps(bundle["repertoires"][0])
    again = client.post("/api/repertoires/import", json={"package_json": package}, headers=csrf_headers(client))
    assert again.status_code == 200, again.text
    assert again.json()["name"] == "Mine"
