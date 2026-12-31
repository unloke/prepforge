"""Phase 2b-2d-i: ported analyze endpoints (browser-compute flow).

The Analyze view computes evals in the browser; these endpoints only orchestrate
(``prepare``), persist replayed evals (``save``), and read history back
(``/api/analyses``). Same strangler wiring as
the workspace tests: FastAPI user -> ``current_owner`` bridge -> SQLAlchemy repo.
"""
from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import func, select
from review_fixture import review_inputs

from api_helpers import csrf_headers
from prepforge_chess.api.db import make_engine
from prepforge_chess.core import pgn as pgn_format
from prepforge_chess.storage import sa_tables as t


def test_analyze_prepare_rejects_oversized_pgn(client):
    _register(client, "large-pgn@example.com")
    response = client.post(
        "/api/analyze/prepare",
        json={"pgn": "x" * 1_000_001},
        headers=csrf_headers(client),
    )
    assert response.status_code == 422


def test_analyze_classify_rejects_too_many_positions(client):
    _register(client, "many-positions@example.com")
    response = client.post(
        "/api/analyze/save",
        json={"game_id": "unused", "positions": [{}] * 1_001},
        headers=csrf_headers(client),
    )
    assert response.status_code == 422

_PGN = """[Event "Test"]
[White "Alice"]
[Black "Bob"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 *
"""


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


def _prepare(client: TestClient, pgn: str = _PGN) -> dict:
    r = client.post("/api/analyze/prepare", json={"pgn": pgn}, headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    return review_inputs(r.json())


def _grades(prepared):
    return [{"uci": m["uci"], "classification": "excellent", "generated_comment": "small win-chance loss"}
            for m in prepared["moves"]]


def _classify_save(client: TestClient, prepared: dict, **overrides) -> "object":
    """Submit one trivial eval per prepared position (a slight White edge), so the
    browser classifier has a complete payload."""
    positions = [{"depth": 10, "fen": f, "score_cp": 20} for f in prepared["positions"]]
    body = {"engine": "sf-test", "game_id": prepared["game_id"], "pgn": prepared["pgn"], "positions": positions}
    body["grades"] = _grades(prepared)
    body.update(overrides)
    saved = client.post("/api/analyze/save", json=body, headers=csrf_headers(client))
    if saved.status_code == 200:
        prepared["game_id"] = saved.json()["game_id"]
    return saved


# ---- prepare: gating + happy path ------------------------------------------


def test_prepare_requires_csrf(client):
    _register(client, "a@example.com")
    r = client.post("/api/analyze/prepare", json={"pgn": _PGN})
    assert r.status_code == 403


def test_prepare_requires_auth(client):
    r = client.post("/api/analyze/prepare", json={"pgn": _PGN}, headers=csrf_headers(client))
    assert r.status_code == 401


def test_prepare_returns_archive_metadata_without_engine_inputs(client):
    _register(client, "a@example.com")
    body = client.post("/api/analyze/prepare", json={"pgn": _PGN}, headers=csrf_headers(client)).json()
    assert set(body) == {"game_id", "import_summary", "pgn", "saved_analysis"}
    assert body["game_id"] is None  # nothing is stored until it has a review
    assert client.get("/api/account/export").json()["games"] == []
    assert body["pgn"].strip().endswith("1. e4 e5 2. Nf3 Nc6 *")
    assert '[White "Alice"]' in body["pgn"]


def test_a_batch_names_the_word_it_cannot_read_and_stores_only_whole_games(client):
    _register(client, "a@example.com")
    r = client.post("/api/analyze/prepare", headers=csrf_headers(client), json={"mode": "multi", "pgn": (
        '[White "A"]\n\n1. e4 e5 2. Sf3 *\n\n[White "B"]\n\n1. e4 e5 (1... c5 2. --) 2. Nf3 *')})
    assert r.status_code == 200, r.text
    first, second = r.json()["import_summary"]["games"]
    assert (first["status"], first["error"]) == ("failed", "Unreadable move 2. Sf3")
    assert (second["status"], second["left_out"]) == ("new", ["2. --"])


def test_a_repeat_review_takes_the_place_of_the_one_before(client):
    from sqlalchemy import func, select

    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t

    _register(client, "again@example.com")
    first = _prepare(client)
    for depth in (10, 12, 14):
        assert _classify_save(client, dict(first), depth=depth).status_code == 200
    with db.get_engine().connect() as conn:
        assert conn.execute(select(func.count(), func.max(t.analysis_results.c.depth))).one() == (1, 14)
        assert conn.scalar(select(func.count()).select_from(t.games)) == 1


def test_prepare_names_the_saved_analysis_a_repeat_run_can_reopen(client):
    _register(client, "repeat@example.com")
    first = _prepare(client)
    assert first["saved_analysis"] is None
    assert _classify_save(client, first, depth=14).status_code == 200
    again = _prepare(client)
    assert again["game_id"] == first["game_id"]
    saved = again["saved_analysis"]
    assert saved["engine"] == "sf-test" and saved["depth"] == 14
    assert saved["maia"] is False and saved["analyzed_at"]
    # Another account importing the same PGN does not see this owner's analysis.
    other = _client()
    _register(other, "other-repeat@example.com")
    assert _prepare(other)["saved_analysis"] is None


def test_prepare_does_not_offer_an_unreadable_snapshot(client):
    from sqlalchemy import update

    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables

    _register(client, "unreadable@example.com")
    first = _prepare(client)
    assert _classify_save(client, first).status_code == 200
    with db.get_engine().begin() as conn:
        conn.execute(update(sa_tables.analysis_results).values(move_results=None))
    assert _prepare(client)["saved_analysis"] is None


def test_prepare_rejects_empty_pgn(client):
    _register(client, "a@example.com")
    r = client.post("/api/analyze/prepare", json={"pgn": "   "}, headers=csrf_headers(client))
    assert r.status_code == 400


# ---- save: persist + read back ------------------------------------


def test_analysis_study_saves_headers_and_variations_for_recall(client):
    _register(client, "study@example.com")
    prepared = _prepare(client)
    classified = _classify_save(client, prepared).json()
    game_id = prepared["game_id"]
    pgn = _PGN.replace('[Event "Test"]', '[Event "Test"]\n[Site "Paris"]\n[Date "1858.11.02"]\n[Round "1"]')
    pgn = pgn.replace("Nc6 *", "Nc6 (2... d6) *")
    response = client.put(f"/api/analyses/{game_id}/pgn", json={"pgn": pgn}, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    assert response.json() == {"saved": True}
    recalled = client.get(f"/api/analyses/{game_id}").json()
    assert recalled["pgn"] == pgn
    assert recalled["moves"] == classified["moves"]
    # A study edit must not change the source identity used for re-import.
    assert _prepare(client)["game_id"] == game_id
    assert client.get(f"/api/analyses/{game_id}").json()["pgn"] == pgn


def test_analysis_study_rejects_mainline_mismatch_without_changing_saved_pgn(client):
    _register(client, "mismatch@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    url = f"/api/analyses/{prepared['game_id']}"
    original = client.get(url).json()["pgn"]
    response = client.put(url + "/pgn", json={"pgn": "1. d4 d5 *"}, headers=csrf_headers(client))
    assert response.status_code == 400
    assert "mainline" in response.json()["detail"]
    assert client.get(url).json()["pgn"] == original


def test_account_export_keeps_saved_analysis_continuations_and_variations(client):
    _register(client, "study-export@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    pgn = _PGN.replace("e5", "e5 (1... c5 {Sicilian})").replace(
        "Nc6 *", "Nc6 (2... d6) 3. Bb5 $1 {Continuation} (3. Bc4) a6 *"
    )
    url = f"/api/analyses/{prepared['game_id']}"
    response = client.put(url + "/pgn", json={"pgn": pgn}, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    exported = client.get("/api/account/export")
    assert exported.status_code == 200, exported.text
    saved = next(game for game in exported.json()["games"] if game["id"] == prepared["game_id"])
    tree = pgn_format.read_game(saved["pgn"])
    assert tree.mainline_moves() == [
        "e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6",
    ]
    assert tree.variations[0].variations[1].comment == "Sicilian"
    nodes = list(tree.mainline())
    assert nodes[2].board().san(nodes[2].variations[1].move) == "d6"
    assert nodes[3].board().san(nodes[3].variations[1].move) == "Bc4"
    assert nodes[4].comment == "Continuation"
    assert nodes[4].nags == [1]
    assert len(client.get(url).json()["moves"]) == 4


def test_analysis_study_rejects_empty_pgn_and_requires_owner_and_csrf(client):
    _register(client, "owner-study@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    url = f"/api/analyses/{prepared['game_id']}/pgn"
    assert client.put(url, json={"pgn": ""}, headers=csrf_headers(client)).status_code == 422
    assert client.put(url, json={"pgn": _PGN}).status_code == 403
    client.post("/api/auth/logout", headers=csrf_headers(client))
    _register(client, "foreign-study@example.com")
    assert client.put(url, json={"pgn": _PGN}, headers=csrf_headers(client)).status_code == 404


def test_recall_of_an_unreadable_snapshot_asks_for_a_new_analysis(client):
    from sqlalchemy import update

    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables

    _register(client, "old@example.com")
    prepared = _prepare(client)
    assert _classify_save(client, prepared).status_code == 200
    with db.get_engine().begin() as conn:
        conn.execute(update(sa_tables.analysis_results).values(
            move_results=b"not zlib"))
    recall = client.get(f"/api/analyses/{prepared['game_id']}")
    assert recall.status_code == 409
    assert "Analyze this game again" in recall.json()["detail"]


def test_classify_save_persists_and_is_recallable(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)

    r = _classify_save(client, prepared)
    assert r.status_code == 200, r.text
    payload = r.json()
    assert payload["game_id"] == prepared["game_id"]
    assert len(payload["eval_graph"]) == len(payload["moves"]) == 4
    assert [m["san"] for m in payload["moves"]] == ["e4", "e5", "Nf3", "Nc6"]
    assert "summary" in payload and "eval_graph" in payload
    assert set(payload["position_evals"]) == set(prepared["positions"])
    assert payload["position_evals"][prepared["positions"][0]]["score_cp"] == 20

    # History list shows the one analyzed game.
    analyses = client.get("/api/analyses").json()["analyses"]
    assert [a["game_id"] for a in analyses] == [prepared["game_id"]]

    # Recall round-trips through the latest-analysis read.
    recall = client.get(f"/api/analyses/{prepared['game_id']}")
    assert recall.status_code == 200
    assert recall.json()["game_id"] == prepared["game_id"]
    assert recall.json()["eval_graph"] == payload["eval_graph"]
    assert set(recall.json()["position_evals"]) == set(prepared["positions"])


def test_analysis_lookup_by_lichess_id_filters_before_paging_and_is_owner_scoped(client):
    _register(client, "saved-game@example.com")
    pgn = _PGN.replace('[Event "Test"]', '[Event "Test"]\n[Site "https://lichess.org/A1b2C3d4"]')
    prepared = _prepare(client, pgn)
    assert _classify_save(client, prepared).status_code == 200
    unrelated = _prepare(client, pgn.replace("A1b2C3d4", "E5f6G7h8"))
    assert _classify_save(client, unrelated).status_code == 200

    query = "/api/analyses?lichess_id=A1b2C3d4&limit=1"
    result = client.get(query).json()
    assert [row["game_id"] for row in result["analyses"]] == [prepared["game_id"]]
    assert result["next_cursor"] is None
    assert client.get("/api/analyses?lichess_id=unknown").json()["analyses"] == []

    with _client() as other:
        _register(other, "other-saved-game@example.com")
        assert other.get(query).json()["analyses"] == []
        other_game = _prepare(other, pgn)
        assert _classify_save(other, other_game).status_code == 200
        assert [row["game_id"] for row in other.get(query).json()["analyses"]] == [other_game["game_id"]]
    assert [row["game_id"] for row in client.get(query).json()["analyses"]] == [prepared["game_id"]]


def test_a_game_that_runs_past_move_fifty_without_a_capture_is_saved(client):
    # The browser counts the halfmove clock on past 100; the server's board stops there.
    _register(client, "fifty@x.com")
    shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"]
    prepared = _prepare(client, " ".join(shuffle[i % 4] for i in range(110)))
    assert len(prepared["positions"]) == 111
    prepared["positions"] = [" ".join([*fen.split()[:4], str(ply), fen.split()[5]])
                             for ply, fen in enumerate(prepared["positions"])]
    saved = _classify_save(client, prepared)
    assert saved.status_code == 200, saved.text
    assert len(saved.json()["moves"]) == 110


def test_a_failed_insert_never_shows_its_statement(client, monkeypatch):
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    def fail(*_args, **_kwargs):
        raise RuntimeError("INSERT INTO games (id, white) VALUES (...)")

    monkeypatch.setattr(WorkspaceRepository, "_save_analysis", fail)
    monkeypatch.setattr(client._transport, "raise_server_exceptions", False)
    _register(client, "insert@example.com")
    r = _classify_save(client, _prepare(client))
    assert r.status_code == 500 and "INSERT" not in r.text
    assert client.get("/api/account/export").json()["games"] == []


def test_classify_save_needs_a_game(client):
    _register(client, "a@example.com")
    r = client.post(
        "/api/analyze/save",
        json={"engine": "sf-test", "positions": [{"fen": "x"}]},
        headers=csrf_headers(client),
    )
    assert r.status_code == 404
    for pgn in ("not a game", "1. e4 *\n\n[White \"b\"]\n\n1. d4 *"):
        assert client.post("/api/analyze/save", headers=csrf_headers(client), json={
            "engine": "sf-test", "pgn": pgn, "positions": [{"fen": "x"}]}).status_code == 400
    assert client.get("/api/account/export").json()["games"] == []


# ---- delete: saved analyses can be removed ---------------------------------


def test_delete_analysis_removes_it_from_history_and_recall(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    assert _classify_save(client, prepared).status_code == 200

    r = client.delete(
        f"/api/analyses/{prepared['game_id']}", headers=csrf_headers(client)
    )
    assert r.status_code == 200, r.text
    assert r.json()["deleted"] is True

    # Gone from the history list...
    assert client.get("/api/analyses").json()["analyses"] == []
    # ...and from recall, which now 404s.
    assert client.get(f"/api/analyses/{prepared['game_id']}").status_code == 404
    # Deleting again is a 404, not a silent success on nothing.
    assert (
        client.delete(
            f"/api/analyses/{prepared['game_id']}", headers=csrf_headers(client)
        ).status_code
        == 404
    )
    # Nothing of the game stays behind in the database.
    with make_engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(t.games)) == 0


def test_delete_analysis_requires_csrf(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    r = client.delete(f"/api/analyses/{prepared['game_id']}")
    assert r.status_code == 403
    # The analysis survived the rejected delete.
    assert client.get(f"/api/analyses/{prepared['game_id']}").status_code == 200


def test_delete_analysis_is_owner_scoped(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    _register(client, "b@example.com")
    # Another owner cannot delete it, and cannot tell it exists.
    r = client.delete(
        f"/api/analyses/{prepared['game_id']}", headers=csrf_headers(client)
    )
    assert r.status_code == 404
    assert client.get("/api/analyses").json()["analyses"] == []


def test_a_deleted_game_can_be_analyzed_again(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    _classify_save(client, prepared)
    client.delete(f"/api/analyses/{prepared['game_id']}", headers=csrf_headers(client))
    again = _prepare(client)
    assert _classify_save(client, again).status_code == 200
    assert [a["game_id"] for a in client.get("/api/analyses").json()["analyses"]] == [again["game_id"]]


def test_classify_save_rejects_empty_positions(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    r = client.post(
        "/api/analyze/save",
        json={"engine": "sf-test", "game_id": prepared["game_id"], "pgn": prepared["pgn"], "positions": []},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_classify_save_incomplete_payload_is_400(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    # Include valid grades so only the missing evaluations can cause rejection.
    positions = [{"depth": 10, "fen": f, "score_cp": 20} for f in prepared["positions"][:-2]]
    r = client.post(
        "/api/analyze/save",
        json={"engine": "sf-test", "game_id": prepared["game_id"], "pgn": prepared["pgn"], "positions": positions,
              "grades": _grades(prepared)},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_saved_depth_average_rounds_like_browser(client):
    _register(client, "a@example.com")
    prepared = _prepare(client, "1. e4 e5 2. Nf3 *")
    positions = [{"depth": depth, "fen": fen, "score_cp": 20}
                 for fen, depth in zip(prepared["positions"], [10, 10, 10, 11], strict=True)]
    response = _classify_save(client, prepared, positions=positions)
    assert response.status_code == 200, response.text
    assert response.json()["quality"]["actual_depth_avg"] == 10.3


def test_save_requires_matching_browser_grades(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    grades = _grades(prepared)
    assert _classify_save(client, prepared, grades=[]).status_code == 400
    grades[0]["uci"] = "d2d4"
    assert _classify_save(client, prepared, grades=grades).status_code == 400
    assert client.get("/api/analyses").json()["analyses"] == []


def test_save_preserves_the_browser_grade_without_reclassifying(client):
    _register(client, "a@example.com")
    prepared = _prepare(client)
    grades = _grades(prepared)
    grades[0].update(classification="brilliant", generated_comment="browser evidence")
    r = _classify_save(client, prepared, grades=grades, maia={"available": True, "rating": 1700})
    assert r.status_code == 200, r.text
    saved = client.get("/api/analyses/" + prepared["game_id"]).json()
    assert saved["moves"][0]["classification"] == "brilliant"
    assert saved["moves"][0]["generated_comment"] == "browser evidence"
    assert saved["summary"]["brilliant"] == 1
    assert saved["quality"]["maia"]["rating"] == 1700


def test_classify_save_is_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    prepared = _prepare(client)
    assert _classify_save(client, prepared, depth=10).status_code == 200  # A's game

    other = _client()
    _register(other, "b@example.com", display_name="B")
    assert _classify_save(other, dict(prepared), pgn="").status_code == 404
    # With the game itself, B gets a copy of their own and A's stays as it was.
    theirs = dict(prepared)
    assert _classify_save(other, theirs, depth=22).status_code == 200
    assert theirs["game_id"] != prepared["game_id"]
    assert client.get(f"/api/analyses/{prepared['game_id']}").json()["depth"] == 10


def test_analyses_isolated_between_users(client):
    _register(client, "a@example.com", display_name="A")
    prepared = _prepare(client)
    assert _classify_save(client, prepared).status_code == 200

    other = _client()
    _register(other, "b@example.com", display_name="B")
    assert other.get("/api/analyses").json() == {"analyses": [], "next_cursor": None}
    # B cannot recall A's analysis.
    assert other.get(f"/api/analyses/{prepared['game_id']}").status_code == 404


def test_recall_unknown_game_is_404(client):
    _register(client, "a@example.com")
    assert client.get("/api/analyses/does-not-exist").status_code == 404


def test_recall_legacy_snapshot_requests_reanalysis(client):
    from sqlalchemy import update
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t

    _register(client, "legacy-report@example.com")
    prepared = _prepare(client)
    assert _classify_save(client, prepared).status_code == 200
    with db.get_engine().begin() as conn:
        conn.execute(update(t.analysis_results).where(
            t.analysis_results.c.game_id == prepared["game_id"]
        ).values(move_results=None))
    response = client.get(f"/api/analyses/{prepared['game_id']}")
    assert response.status_code == 409
    assert "Analyze this game again" in response.json()["detail"]
    assert _classify_save(client, prepared).status_code == 200
    assert client.get(f"/api/analyses/{prepared['game_id']}").status_code == 200


def test_classify_save_retry_reuses_the_same_snapshot(client):
    from uuid import uuid4
    from sqlalchemy import select, func
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    _register(client, "retry-save@example.com")
    prepared = _prepare(client)
    request_id = str(uuid4())
    first = _classify_save(client, prepared, request_id=request_id)
    second = _classify_save(client, prepared, request_id=request_id)
    assert first.status_code == second.status_code == 200
    assert first.json()["moves"] == second.json()["moves"]
    assert first.json()["summary"] == second.json()["summary"]
    with db.get_engine().connect() as conn:
        count = conn.execute(select(func.count()).select_from(t.analysis_results).where(t.analysis_results.c.game_id == prepared["game_id"])).scalar_one()
    assert count == 1
    assert _classify_save(client, prepared, request_id=str(uuid4())).status_code == 200
    with db.get_engine().connect() as conn:
        assert conn.execute(select(func.count()).select_from(t.analysis_results).where(t.analysis_results.c.game_id == prepared["game_id"])).scalar_one() == 1


def test_analysis_save_status_is_receipt_and_owner_scoped(client):
    from uuid import uuid4
    _register(client, "status@example.com")
    prepared = _prepare(client)
    assert _classify_save(client, prepared).status_code == 200
    request_id = str(uuid4())
    path = f"/api/analyses/{prepared['game_id']}/saves/{request_id}/status"
    assert client.get(path).json() == {"saved": False}
    assert _classify_save(client, prepared, request_id=request_id).status_code == 200
    assert client.get(path).json() == {"saved": True}
    client.post("/api/auth/logout")
    _register(client, "other-status@example.com")
    assert client.get(path).json() == {"saved": False}


def test_classify_requires_actual_depth_for_each_position(client):
    _register(client, "actual-depth@example.com")
    prepared = _prepare(client)
    positions = [{"fen": fen, "score_cp": 20} for fen in prepared["positions"]]
    response = _classify_save(client, prepared, depth=16, positions=positions)
    assert response.status_code == 400
    assert "depth is required" in response.json()["detail"]


def test_classify_save_keeps_each_reused_eval_engine(client):
    # A lite-net re-run of a full-net review reuses the saved full-net reads: each one
    # keeps the engine that searched it, and only the fresh reads take the run's engine.
    _register(client, "engine-source@example.com")
    prepared = _prepare(client)
    first, *rest = prepared["positions"]
    positions = [{"depth": 16, "fen": first, "score_cp": 20, "engine": "sf-big t1 h16"}]
    positions += [{"depth": 16, "fen": f, "score_cp": 20, "engine": None} for f in rest]
    r = _classify_save(client, prepared, engine="sf-lite t1 h16", positions=positions)
    assert r.status_code == 200, r.text
    recall = client.get(f"/api/analyses/{prepared['game_id']}").json()["position_evals"]
    assert recall[first]["engine"] == "sf-big t1 h16"
    assert {recall[f]["engine"] for f in rest} == {"sf-lite t1 h16"}


def test_classify_save_rejects_a_malformed_eval_engine(client):
    _register(client, "engine-bad@example.com")
    prepared = _prepare(client)
    positions = [{"depth": 10, "fen": f, "score_cp": 20, "engine": 7} for f in prepared["positions"]]
    assert _classify_save(client, prepared, positions=positions).status_code == 400
    positions = [{"depth": 10, "fen": f, "score_cp": 20, "engine": "x" * 121} for f in prepared["positions"]]
    assert _classify_save(client, prepared, positions=positions).status_code == 400
