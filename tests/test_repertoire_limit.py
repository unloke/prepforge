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


def test_size_is_counted_in_moves_and_text_wherever_a_repertoire_is_written(client, monkeypatch):
    from prepforge_chess.core import limits, pgn
    from prepforge_chess.storage.repositories import repertoires

    client.post(
        "/api/auth/register", json={"email": "size@example.com", "password": "longpassword1"},
        headers=csrf_headers(client),
    )

    def post(path, body):
        return client.post(path, json=body, headers=csrf_headers(client))

    for reply in (_create(client, "x" * 201), post("/api/repertoires/import-pgn", {"pgn": "1. e4 *", "name": "x" * 201})):
        assert (reply.status_code, reply.json()["detail"]) == (400, "A name can hold up to 200 characters.")
    made = _create(client, "Mine").json()
    rep, root = made["repertoire_id"], made["selected_node_id"]
    assert post("/api/build/rename", {"repertoire_id": rep, "name": "x" * 201}).status_code == 400

    def edit(*ops):
        reply = post("/api/build/edits", {"repertoire_id": rep, "since": 0, "ops": list(ops)})
        assert reply.status_code == 200, reply.text
        return reply.json()

    long = "n" * (limits.MAX_NOTE_CHARS + 1)
    reply = edit({"id": "n1", "do": "note", "node": root, "value": long}, {"id": "n2", "do": "note", "node": root, "value": "ok"})
    assert reply["rejected"] == [{"op": "n1", "message": "A note can hold up to 50,000 characters."}]

    for module in (pgn, repertoires):
        monkeypatch.setattr(module, "MAX_MOVES", 3)
    reply = post("/api/repertoires/import-pgn", {"pgn": "1. e4 e5 2. Nf3 Nc6 *"})
    assert (reply.status_code, reply.json()["detail"]) == (400, "A PGN can hold up to 3 moves.")
    assert not edit(*({"id": f"tmp-{i}", "do": "add", "parent": root, "uci": uci}
                      for i, uci in enumerate(("e2e4", "d2d4", "c2c4"))))["rejected"]
    reply = edit({"id": "tmp-9", "do": "add", "parent": root, "uci": "g1f3"},
                 {"id": "n3", "do": "note", "node": root, "value": "still saved"})
    assert reply["rejected"] == [{"op": "tmp-9", "message": "A repertoire can hold up to 3 moves."}]
    nodes = client.get("/api/build/load", params={"repertoire_id": rep}).json()["nodes"]
    assert len(nodes) == 4 and nodes[0]["comment"] == "still saved"
