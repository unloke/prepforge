"""SQL counts across auth, ownership, mutation, and Build response serialization."""
from __future__ import annotations
from prepforge_chess.storage import sa_tables

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from api_helpers import csrf_headers
from prepforge_chess.api import config, db, main
from prepforge_chess.api.ratelimit import limiter
from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.models import MoveSource, OpeningNode
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository


def _measured(engine, request):
    statements = []

    def collect(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", collect)
    try:
        response = request()
    finally:
        event.remove(engine, "before_cursor_execute", collect)
    assert response.status_code == 200, response.text
    tree_reads = sum(
        statement.lstrip().upper().startswith("SELECT") and "opening_nodes.uci" in statement
        and "opening_nodes.id IN" not in statement and "opening_nodes.parent_id IN" not in statement
        for statement in statements
    )
    return len(statements), tree_reads, response.json()


def _seed_tree(engine, repertoire_id, size=100):
    repo = WorkspaceRepository(engine)
    repertoire = repo.load_repertoire(repertoire_id)
    core = ChessCore()
    queue = [repertoire.root_node]
    count = 1
    while queue and count < size:
        parent = queue.pop(0)
        for move in core.legal_moves(parent.fen)[:4]:
            if count >= size:
                break
            record = core.apply_uci(parent.fen, move, source=MoveSource.MANUAL)
            child = OpeningNode(
                id=str(uuid.uuid4()), repertoire_id=repertoire_id, parent_id=parent.id,
                move=record, fen=record.fen_after,
                side_to_move=core.side_to_move(record.fen_after), source=MoveSource.MANUAL,
            )
            parent.children.append(child)
            queue.append(child)
            count += 1
    repo.save_repertoire(repertoire)


def _exercise_routes(client):
    email = f"sql-route-{uuid.uuid4()}@example.com"
    registered = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert registered.status_code == 201, registered.text
    created = client.post(
        "/api/repertoires/create",
        json={"name": "Route SQL", "color": "white"},
        headers=csrf_headers(client),
    )
    assert created.status_code == 200, created.text
    rep_id = created.json()["repertoire_id"]
    node_id = created.json()["selected_node_id"]
    engine = db.get_engine()
    _seed_tree(engine, rep_id)
    load = _measured(engine, lambda: client.get(
        "/api/build/load", params={"repertoire_id": rep_id}
    ))
    second_id = [n["id"] for n in load[2]["nodes"] if n["parent_id"] == node_id][1]
    mainline = _measured(engine, lambda: client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": second_id, "action": "set_mainline"},
        headers=csrf_headers(client),
    ))
    annotations = _measured(engine, lambda: client.post(
        "/api/build/annotations",
        json={"repertoire_id": rep_id, "node_id": node_id,
              "arrows": ["Ge2e4"], "circles": ["Rd4"]},
        headers=csrf_headers(client),
    ))
    branch = _measured(engine, lambda: client.post(
        "/api/build/action",
        json={"repertoire_id": rep_id, "node_id": second_id, "action": "disable_branch"},
        headers=csrf_headers(client),
    ))
    assert annotations[1] == 0  # an edit never hydrates the opening tree
    for count, reads, _payload in [load, mainline, branch]:
        assert reads == 1, (count, reads)
    assert next(n for n in mainline[2]["nodes"] if n["id"] == second_id)["is_mainline"]
    assert not next(n for n in branch[2]["nodes"] if n["id"] == second_id)["is_enabled"]
    child_id = next(n["id"] for n in load[2]["nodes"] if n["parent_id"] == node_id)
    deleted = _measured(engine, lambda: client.post(
        "/api/build/delete-nodes",
        json={"repertoire_id": rep_id, "node_ids": [child_id]},
        headers=csrf_headers(client),
    ))
    assert deleted[1] == 1, deleted[:2]
    assert all(n["id"] != child_id for n in deleted[2]["nodes"])
    return {"load": load[0], "set_mainline": mainline[0],
            "annotations": annotations[0], "disable_branch": branch[0]}


def test_build_route_sql_counts_sqlite(client):
    counts = _exercise_routes(client)
    if os.getenv("BUILD_SQL_BENCHMARK"):
        print(f"SQLite route SQL counts: {counts}")
    assert counts["load"] <= 12, counts
    assert counts["set_mainline"] <= 15, counts
    # An edit reads the lines it touches, the rows as they were for Activity, and
    # the receipts of earlier requests: point reads, never the complete tree.
    assert counts["annotations"] <= 13, counts
    assert counts["disable_branch"] <= 15, counts


def test_build_route_sql_counts_postgres(monkeypatch):
    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL is not configured")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("PREPFORGE_SECRET_KEY", "test-secret-not-for-prod")
    monkeypatch.setenv("PREPFORGE_TOKEN_KEY", "test-token-key-not-for-prod")
    monkeypatch.setenv("PREPFORGE_ENV", "development")
    config.get_settings.cache_clear()
    db._engine = None
    db._SessionLocal = None
    limiter.enabled = False
    sa_tables.metadata.create_all(db.make_engine())
    with TestClient(main.app) as client:
        counts = _exercise_routes(client)
    if os.getenv("BUILD_SQL_BENCHMARK"):
        print(f"PostgreSQL route SQL counts: {counts}")
    assert counts["load"] <= 12, counts
    assert counts["set_mainline"] <= 15, counts
    # An edit reads the lines it touches, the rows as they were for Activity, and
    # the receipts of earlier requests: point reads, never the complete tree.
    assert counts["annotations"] <= 13, counts
    assert counts["disable_branch"] <= 15, counts
