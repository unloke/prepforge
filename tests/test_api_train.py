"""Phase 2b-2d-v: ported Train endpoints (spaced-repetition trainer).

``TrainingService`` walks the stored repertoire tree with the server board only (no
Stockfish/Maia), so the Train surface is a straight port onto the ``current_owner``
bridge. These tests cover gating (auth/CSRF), the start->move->hint->skip round-trip,
input validation, and multi-tenant isolation. The unauthenticated demo
(``/api/train/demo/start``) is intentionally dropped, so there is no test for it.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api_helpers import csrf_headers
from ids import tid
from prepforge_chess.core import pgn as pgn_format


def _register(client: TestClient, email: str) -> str:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _white_repertoire_with_e4(client: TestClient) -> str:
    """Create a white repertoire whose only own move is 1.e4, so the trainer has
    exactly one prompt (start position, expected e2e4)."""
    created = client.post(
        "/api/repertoires/create",
        json={"name": "King's Pawn", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    client.post(
        "/api/build/add-move",
        json={
            "repertoire_id": created["repertoire_id"],
            "parent_node_id": created["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    )
    return created["repertoire_id"]


def _white_repertoire_with_e4_then_nf3(client: TestClient) -> str:
    """White repertoire 1.e4 e5 2.Nf3: two own moves, so a graded correct answer
    advances the session to a second prompt."""
    created = client.post(
        "/api/repertoires/create",
        json={"name": "Two Moves", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    parent = created["selected_node_id"]
    for uci in ("e2e4", "e7e5", "g1f3"):
        added = client.post(
            "/api/build/add-move",
            json={
                "repertoire_id": created["repertoire_id"],
                "parent_node_id": parent,
                "move_uci": uci,
            },
            headers=csrf_headers(client),
        )
        parent = added.json()["selected_node_id"]
    return created["repertoire_id"]


def _start(client: TestClient, repertoire_id: str):
    return client.post(
        "/api/train/start",
        json={"repertoire_id": repertoire_id},
        headers=csrf_headers(client),
    )


# ---- gating ----------------------------------------------------------------


def test_start_requires_auth(client):
    assert client.post(
        "/api/train/start", json={"repertoire_id": "x"}, headers=csrf_headers(client)
    ).status_code == 401


def test_start_requires_csrf(client):
    _register(client, "a@example.com")
    assert client.post("/api/train/start", json={"repertoire_id": "x"}).status_code == 403


def test_move_requires_csrf(client):
    _register(client, "a@example.com")
    assert client.post(
        "/api/train/move", json={"session_id": "x", "played_uci": "e2e4"}
    ).status_code == 403


def test_start_foreign_repertoire_is_404(client):
    _register(client, "a@example.com")
    assert _start(client, "does-not-exist").status_code == 404


def test_start_rejects_bad_mode(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    r = client.post(
        "/api/train/start",
        json={"repertoire_id": rep, "mode": "not-a-mode"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


# ---- start -> move -> hint -> skip round-trip ------------------------------


def test_start_returns_first_prompt(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    body = _start(client, rep).json()
    assert body["repertoire_id"] == rep
    assert body["color"] == "white"
    assert body["session_id"]
    assert body["mode"] == "all_lines"
    assert body["resumed"] is False
    prompt = body["prompt"]
    # First prompt is the start position; e2e4 is among the offered legal moves.
    assert prompt["current_index"] == 0
    assert "e2e4" in prompt["legal_moves"]


def test_correct_move_grades_and_completes_line(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    r = client.post(
        "/api/train/move",
        json={"session_id": session_id, "played_uci": "e2e4"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["correct"] is True
    assert body["expected_uci"] == "e2e4"
    assert body["played_san"] == "e4"
    # Only one own move in the line -> the line is complete, no next prompt.
    assert body["completed_line"] is True
    assert body["prompt"] is None
    assert body["progress"]["attempts"] == 1


def test_prompt_carries_what_the_client_grades_with(client):
    """The rehearsal prompt ships its answer, the line's reply and the other
    repertoire moves at the position, matching what /move then records."""
    _register(client, "a@example.com")
    created = client.post(
        "/api/repertoires/create",
        json={"name": "Two Firsts", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep, root = created["repertoire_id"], created["selected_node_id"]
    parent = root
    for uci in ("e2e4", "e7e5", "g1f3"):
        parent = client.post(
            "/api/build/add-move",
            json={"repertoire_id": rep, "parent_node_id": parent, "move_uci": uci},
            headers=csrf_headers(client),
        ).json()["selected_node_id"]
    client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep, "parent_node_id": root, "move_uci": "d2d4"},
        headers=csrf_headers(client),
    )
    body = _start(client, rep).json()
    answer = body["prompt"]["answer"]
    first = answer["uci"]
    other = "d2d4" if first == "e2e4" else "e2e4"
    assert [alt["uci"] for alt in answer["alternatives"]] == [other]
    assert answer["alternatives"][0]["san"] in ("d4", "e4")
    if first == "e2e4":
        assert answer["san"] == "e4"
        assert answer["reply"]["uci"] == "e7e5"
        assert answer["reply"]["fen_after"]
    moved = client.post(
        "/api/train/move",
        json={"session_id": body["session_id"], "played_uci": other},
        headers=csrf_headers(client),
    ).json()
    assert moved["alternative"] is True
    played = client.post(
        "/api/train/move",
        json={"session_id": body["session_id"], "played_uci": first},
        headers=csrf_headers(client),
    ).json()
    assert played["correct"] is True
    assert played["fen_after_player"] == answer["fen_after"]
    assert played["reply_uci"] == (answer["reply"] or {}).get("uci")


def test_wrong_move_is_marked_incorrect(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    body = client.post(
        "/api/train/move",
        json={"session_id": session_id, "played_uci": "d2d4"},
        headers=csrf_headers(client),
    ).json()
    assert body["correct"] is False
    assert body["expected_uci"] == "e2e4"
    # The expected node is now recorded as an open mistake (mistakes are node ids).
    assert body["mistakes"]


def test_rehearsal_miss_reveals_the_author_note_and_target(client):
    _register(client, "a@example.com")
    imported = client.post(
        "/api/repertoires/import-pgn",
        json={"name": "Center", "color": "white", "pgn": "1. e4 {Claim the center.} *"},
        headers=csrf_headers(client),
    ).json()
    expected = next(node["id"] for node in imported["nodes"] if node["uci"] == "e2e4")
    session = _start(client, imported["repertoire_id"]).json()
    hidden = {"annotation", "expected_node_id", "expected_uci"}
    assert hidden.isdisjoint(session["prompt"])
    response = client.post(
        "/api/train/move",
        json={"session_id": session["session_id"], "played_uci": "d2d4"},
        headers=csrf_headers(client),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["missed_node_id"] == expected
    assert body["annotation"] == "Claim the center."
    assert hidden.isdisjoint(body["prompt"])


def test_missed_drill_includes_all_and_only_the_requested_targets(client):
    _register(client, "a@example.com")
    imported = client.post(
        "/api/repertoires/import-pgn",
        json={"name": "Center", "color": "white", "pgn": "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O *"},
        headers=csrf_headers(client),
    ).json()
    ids = {node["uci"]: node["id"] for node in imported["nodes"]}
    selected = {ids[uci] for uci in ("e2e4", "g1f3", "f1b5", "b5a4")}
    options = {"repertoire_id": imported["repertoire_id"], "only_target_nodes": True,
               "session_size": 4, "new_cap": 0}
    response = client.post("/api/train/smart/start", json=options, headers=csrf_headers(client))
    assert response.status_code == 400, response.text
    response = client.post(
        "/api/train/smart/start",
        json={**options, "target_node_ids": sorted(selected)},
        headers=csrf_headers(client),
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["scope"] == "targets"
    assert {target["node_id"] for card in body["cards"] for target in card["targets"]} == selected


def test_smart_branch_resolves_all_targets_from_the_requested_node(client):
    _register(client, "branch@example.com")
    game = pgn_format.Game()
    branch = game.add_variation("d2d4")
    game.add_variation("e2e4")
    for black_move in branch.board().legal_moves():
        reply = branch.add_variation(black_move)
        for white_move in reply.board().legal_moves():
            reply.add_variation(white_move)
    imported = client.post(
        "/api/repertoires/import-pgn",
        json={"name": "Large branch", "color": "white", "pgn": str(game)},
        headers=csrf_headers(client),
    )
    assert imported.status_code == 200, imported.text
    repertoire = imported.json()
    roots = {node["id"] for node in repertoire["nodes"] if node["parent_id"] is None}
    first_moves = {node["uci"]: node["id"] for node in repertoire["nodes"] if node["parent_id"] in roots}
    branch_id, outside_id = first_moves["d2d4"], first_moves["e2e4"]
    expected = {
        node["id"] for node in repertoire["nodes"]
        if node["move_side"] == "white" and node["id"] != outside_id
    }
    assert len(expected) > 200
    options = {"repertoire_id": repertoire["repertoire_id"], "branch_node_id": branch_id}
    response = client.post("/api/train/smart/start", json=options, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    started = response.json()
    assert started["scope"] == "targets"
    assert {target["node_id"] for card in started["cards"] for target in card["targets"]} == expected

    for bad_options in (
        {**options, "branch_node_id": "missing"},
        {**options, "target_node_ids": [outside_id]},
        {**options, "mixed": True},
    ):
        response = client.post("/api/train/smart/start", json=bad_options, headers=csrf_headers(client))
        assert response.status_code == 400, response.text


def _reviews():
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    from sqlalchemy import select
    with db.get_engine().connect() as conn:
        return [tuple(row) for row in conn.execute(
            select(t.train_reviews.c.node_id, t.train_reviews.c.rating).order_by(t.train_reviews.c.id)
        )]


def test_hinted_correct_move_advances_and_grades_hard(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    body = client.post(
        "/api/train/move",
        json={"session_id": session_id, "played_uci": "e2e4", "hinted": True},
        headers=csrf_headers(client),
    ).json()
    assert body["correct"] is True
    assert body["completed_line"] is True
    assert body["progress"]["attempts"] == 1
    assert body["progress"]["correct_attempts"] == 0
    assert body["progress"]["stability"] == pytest.approx(1.2931)  # FSRS w1: first Hard
    assert _reviews() == [(body["progress"]["node_id"], 2)]


def test_smart_summary_preview_counts_the_next_queue(client):
    _register(client, "a@example.com")
    _white_repertoire_with_e4(client)
    body = client.get("/api/train/smart/summary?mixed=true&preview=true").json()
    counts = {k: v for k, v in body["next_session"].items() if k != "upcoming"}
    assert counts == {
        "weak": 0, "due": 0, "new": 1, "polish": 0, "cards": 1, "resumed": 0, "left": 1,
    }
    assert body["outlook"] == {"now": 0, "today": 0, "week": 0, "next": None}
    # Home lists the queue's first cards: the move each one asks for, its kind.
    [first] = body["next_session"]["upcoming"]
    assert (first["kind"], first["color"]) == ("new", "white")
    assert set(first) == {"kind", "repertoire_id", "repertoire_name", "color", "line"}
    plain = client.get("/api/train/smart/summary?mixed=true").json()
    assert "next_session" not in plain and "outlook" not in plain


def test_smart_summary_preview_is_per_scope(client):
    """Home's Due row reads the scope it will start: a started one-repertoire
    queue resumes there, while the all-repertoires preview still plans afresh."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    started = client.post(
        "/api/train/smart/start", json={"repertoire_id": rep, "seed": 3},
        headers=csrf_headers(client),
    ).json()
    assert started["scope"] == "repertoire"
    one = client.get(f"/api/train/smart/summary?repertoire_id={rep}&preview=true").json()
    assert one["next_session"]["resumed"] == 1
    every = client.get("/api/train/smart/summary?mixed=true&preview=true").json()
    assert every["next_session"]["resumed"] == 0
    mixed = client.post(
        "/api/train/smart/start", json={"mixed": True, "seed": 4}, headers=csrf_headers(client),
    ).json()
    assert mixed["scope"] == "all" and mixed["resumed"] is False
    assert mixed["session_id"] != started["session_id"]


def test_outlook_counts_reviews_due_now_today_and_this_week(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = client.post(
        "/api/train/smart/start", json={"repertoire_id": rep, "seed": 3},
        headers=csrf_headers(client),
    ).json()
    node = start["cards"][0]["targets"][0]["node_id"]
    synced = client.post("/api/train/smart/sync", json={
        "session_id": start["session_id"], "session_generation": start["session_generation"],
        "attempts": [{"node_id": node, "correct": False, "attempt_uuid": "o-1"}],
    }, headers=csrf_headers(client))
    assert synced.status_code == 200
    from datetime import datetime, timezone

    utc = datetime.now(timezone.utc)
    noon = 720 - (utc.hour * 60 + utc.minute)  # the player's clock reads ~noon
    outlook = client.get(
        f"/api/train/smart/summary?repertoire_id={rep}&preview=true&utc_offset={noon}"
    ).json()["outlook"]
    # A miss relearns within minutes: due today and this week, not yet now.
    assert {k: outlook[k] for k in ("now", "today", "week")} == {"now": 0, "today": 1, "week": 1}
    soon = datetime.fromisoformat(outlook["next"]) - utc
    assert 0 < soon.total_seconds() < 3600


def test_hint_reveals_expected_move(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    body = client.post(
        "/api/train/hint", json={"session_id": session_id}, headers=csrf_headers(client)
    ).json()
    assert body["expected_uci"] == "e2e4"
    assert body["expected_san"] == "e4"
    assert body["piece"] == "Move the pawn"
    assert isinstance(body["strategy"], str) and body["strategy"]


# ---- reconciliation read (lost rehearsal response) --------------------------


def _session_read(client: TestClient, session_id: str):
    return client.get(f"/api/train/session/{session_id}")


def test_session_read_requires_auth(client):
    assert _session_read(client, "x").status_code == 401


def test_session_read_matches_the_start_prompt(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _start(client, rep).json()
    body = _session_read(client, start["session_id"]).json()
    assert body["session_id"] == start["session_id"]
    assert body["current_index"] == 0
    assert body["total_lines"] == len(start["line_order"])
    assert body["prompt"] == start["prompt"]


def test_start_ships_the_prompt_and_its_run_in_but_not_the_line_table(client):
    # The whole line table was ~630 KB on a 1,400-node tree and only its length
    # was read; line_order already says how many lines the run has.
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _start(client, rep).json()
    assert "lines" not in start
    assert {"target_index", "start_fen", "run_in"} <= set(start["prompt"])


def test_session_read_reports_the_advanced_prompt_without_grading(client):
    """After a correct answer the read names the next own move — the whole point
    of reconciling instead of replaying the old one — and writes nothing."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4_then_nf3(client)
    start = _start(client, rep).json()
    graded = client.post(
        "/api/train/move",
        json={"session_id": start["session_id"], "played_uci": "e2e4"},
        headers=csrf_headers(client),
    ).json()
    assert graded["correct"] is True
    body = _session_read(client, start["session_id"]).json()
    assert body["prompt"]["fen_before"] == graded["prompt"]["fen_before"]
    assert "g1f3" in body["prompt"]["legal_moves"]
    assert body["prompt"]["fen_before"] != start["prompt"]["fen_before"]
    # Read-only: the e4 progress row still has exactly the one graded attempt.
    assert graded["progress"]["attempts"] == 1
    again = _session_read(client, start["session_id"]).json()
    assert again["prompt"] == body["prompt"]
    assert again["current_index"] == body["current_index"]


def test_session_read_returns_no_prompt_for_a_finished_session(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    client.post(
        "/api/train/move",
        json={"session_id": session_id, "played_uci": "e2e4"},
        headers=csrf_headers(client),
    )
    body = _session_read(client, session_id).json()
    assert body["prompt"] is None
    assert body["current_index"] == 1


def test_session_read_ignores_smart_sessions(client):
    """Smart sessions store encoded cards, not node ids: the rehearsal read has
    no contract for them and must not try to walk one as a line."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    assert _session_read(client, session_id).status_code == 404


def test_session_read_is_owner_gated(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]

    from prepforge_chess.api import main

    other = TestClient(main.app)
    _register(other, "b@example.com")
    assert _session_read(other, session_id).status_code == 404


def test_skip_advances_past_the_line(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    body = client.post(
        "/api/train/skip", json={"session_id": session_id}, headers=csrf_headers(client)
    ).json()
    # Only one line -> skipping it leaves no further prompt.
    assert body["prompt"] is None


# ---- smart queue (Train v2) -------------------------------------------------


def _smart_start(client: TestClient, repertoire_id: str, **extra):
    return client.post(
        "/api/train/smart/start",
        json={"repertoire_id": repertoire_id, **extra},
        headers=csrf_headers(client),
    )


def test_smart_start_requires_auth(client):
    assert _smart_start(client, "x").status_code == 401


def test_smart_start_returns_queue_and_prompt(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    r = _smart_start(client, rep, seed=5)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["mode"] == "smart"
    assert body["resumed"] is False
    assert body["total_cards"] == 1
    assert body["counts"]["new"] == 1  # untrained repertoire -> a new card
    from prepforge_chess.services.training_smart import REQUEUE_GAP
    assert body["requeue_gap"] == REQUEUE_GAP
    assert body["card_kinds"] == [
        {"key": "weak", "label": "Weak spot", "title": "Missed recently"},
        {"key": "due", "label": "Due review", "title": "Spaced repetition says now"},
        {"key": "new", "label": "New move", "title": "Shown once, then tested"},
        {"key": "polish", "label": "Polish", "title": "Kept warm with an occasional rep"},
    ]
    prompt = body["prompt"]
    assert prompt["kind"] == "new"
    assert prompt["expected_uci"] == "e2e4"
    assert prompt["run_in"] == []  # first move: nothing to animate in
    assert prompt["hint"]["piece"] == "Move the pawn"
    # No author annotation on this node -> the strategy is a heuristic, flagged so
    # the client can swap in its board-derived explanation.
    assert prompt["hint"]["annotated"] is False
    assert "e2e4" in prompt["legal_moves"]


def test_smart_resume_at_card_zero_and_rebuild_generation(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    first = _smart_start(client, rep, seed=5).json()
    resumed = _smart_start(client, rep).json()
    assert resumed["card_index"] == 0
    assert resumed["resumed"] is True
    assert resumed["session_generation"] == first["session_generation"]
    # Even the same seed/cards and reused DB row are a new logical session.
    fresh = _smart_start(client, rep, fresh=True, seed=5).json()
    assert fresh["resumed"] is False
    assert fresh["session_generation"] != first["session_generation"]
    # The rebuilt row must persist its new generation, so resuming it later
    # still matches the memo saved under the fresh start.
    again = _smart_start(client, rep).json()
    assert again["resumed"] is True
    assert again["session_generation"] == fresh["session_generation"]


def test_mixed_smart_resume_at_card_zero(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    _white_repertoire_with_e4(client)
    first = _smart_start(client, rep, mixed=True, seed=5).json()
    resumed = _smart_start(client, rep, mixed=True).json()
    assert resumed["card_index"] == 0
    assert resumed["resumed"] is True
    assert resumed["session_generation"] == first["session_generation"]


def test_smart_start_loads_each_tree_once(client, monkeypatch):
    """Regression guard: /smart/start reads each repertoire tree from the DB at
    most once. The pre-cache path loaded the anchor tree three times (the plan,
    the router's label/bundle load, and current_prompt) — the per-request
    repertoire cache collapses those to a single load."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)

    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    calls: list[str] = []
    original = WorkspaceRepository.load_repertoire

    def counting(self, repertoire_id, *args, **kwargs):
        calls.append(repertoire_id)
        return original(self, repertoire_id, *args, **kwargs)

    monkeypatch.setattr(WorkspaceRepository, "load_repertoire", counting)

    r = _smart_start(client, rep, seed=5)
    assert r.status_code == 200, r.text
    assert calls == [rep], f"expected a single tree load, got {calls}"


def test_smart_start_on_empty_repertoire_is_400(client):
    _register(client, "a@example.com")
    created = client.post(
        "/api/repertoires/create",
        json={"name": "Empty", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    assert _smart_start(client, created["repertoire_id"]).status_code == 400


def test_smart_correct_move_completes_card(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    body = client.post(
        "/api/train/smart/move",
        json={"session_id": session_id, "played_uci": "e2e4"},
        headers=csrf_headers(client),
    ).json()
    assert body["correct"] is True
    assert body["sr_written"] is True
    assert body["card_completed"] is True
    assert body["session_completed"] is True
    assert body["prompt"] is None
    assert body["progress"]["attempts"] == 1


def test_smart_retry_attempt_is_not_graded(client):
    """attempt >= 2 never writes spaced-repetition progress; a second wrong
    attempt re-queues the card within the session."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]

    def move(uci, attempt):
        return client.post(
            "/api/train/smart/move",
            json={"session_id": session_id, "played_uci": uci, "attempt": attempt},
            headers=csrf_headers(client),
        ).json()

    first = move("d2d4", 1)
    assert first["correct"] is False and first["sr_written"] is True
    second = move("d2d4", 2)
    assert second["sr_written"] is False
    assert second["progress"] is None
    assert second["requeued"] is True
    assert second["total_cards"] == 2
    # Play-after-reveal advances but stays ungraded.
    third = move("e2e4", 3)
    assert third["correct"] is True and third["sr_written"] is False


def test_smart_start_ships_health_snapshot(client):
    """The start payload carries the pre-session health + tomorrow forecast so
    the client can diff them against /smart/summary at the end."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    body = _smart_start(client, rep, seed=5).json()
    assert body["health"]["trainable"] == 1
    assert body["health"]["untrained"] == 1
    assert body["due_tomorrow"] == 0


def test_smart_summary_reflects_graded_session(client):
    """After a graded correct answer the node leaves "untrained"; FSRS puts a
    new move's first Good two days out, past the tomorrow forecast."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    client.post(
        "/api/train/smart/move",
        json={"session_id": session_id, "played_uci": "e2e4"},
        headers=csrf_headers(client),
    )
    r = client.get(f"/api/train/smart/summary?repertoire_id={rep}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["health"]["untrained"] == 0
    assert body["health"]["learning"] == 1
    assert body["due_tomorrow"] == 0


def test_smart_summary_requires_auth(client):
    assert client.get("/api/train/smart/summary?repertoire_id=x").status_code == 401


def test_smart_summary_foreign_repertoire_is_404(client):
    _register(client, "a@example.com")
    assert client.get("/api/train/smart/summary?repertoire_id=nope").status_code == 404


def test_smart_skip_advances_past_the_card(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    body = client.post(
        "/api/train/smart/skip",
        json={"session_id": session_id},
        headers=csrf_headers(client),
    ).json()
    assert body["prompt"] is None  # only card skipped -> session over


# ---- smart card bundle + sync (local-first Train) ----------------------------


def _smart_sync(client: TestClient, session_id: str, **extra):
    from prepforge_chess.api import db
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
    session = WorkspaceRepository(db.get_engine()).load_training_session(session_id)
    generation = session.created_at.isoformat() if session else "unknown"
    return client.post(
        "/api/train/smart/sync",
        json={"session_id": session_id, "session_generation": generation, **extra},
        headers=csrf_headers(client),
    )


def test_smart_start_ships_card_bundle(client):
    """The start payload expands the whole queue so the client can run the
    session locally: per target — expected move, run-in, hint, reply."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    body = _smart_start(client, rep, seed=5).json()
    cards = body["cards"]
    assert len(cards) == body["total_cards"] == 1
    card = cards[0]
    assert card["kind"] == "new"
    assert card["encoded"].startswith("new:")
    target = card["targets"][0]
    assert target["uci"] == "e2e4"
    assert target["san"] == "e4"
    assert target["fen_before"].startswith("rnbqkbnr/pppppppp")
    assert target["run_in"] == []  # first move: nothing to animate in
    assert target["hint"]["piece"] == "Move the pawn"
    assert target["hint"]["annotated"] is False
    assert target["reply"] is None  # no opponent move stored after 1.e4


def test_smart_start_fresh_rebuilds_from_current_tree(client):
    """fresh=true always rebuilds the queue, so a move added in Build after the
    previous session shows up immediately — the desync the local-first client
    avoids by never resuming."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    first = _smart_start(client, rep, seed=5).json()
    assert first["total_cards"] == 1
    # Grow the tree: 1.e4 e5 2.Nf3 adds a second own move.
    e4 = first["cards"][0]["targets"][0]["node_id"]
    e5 = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep, "parent_node_id": e4, "move_uci": "e7e5"},
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep, "parent_node_id": e5, "move_uci": "g1f3"},
        headers=csrf_headers(client),
    )
    fresh = _smart_start(client, rep, fresh=True, seed=5).json()
    assert fresh["card_index"] == 0
    targets = {t["uci"] for c in fresh["cards"] for t in c["targets"]}
    assert "g1f3" in targets


def test_smart_sync_replays_graded_attempts(client):
    """A synced correct attempt writes the same spaced-repetition progress a
    per-move /smart/move would have: the node leaves untrained, two days out
    (FSRS first Good). The batch also touches the day streak exactly once."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node_id = start["cards"][0]["targets"][0]["node_id"]
    r = _smart_sync(
        client,
        start["session_id"],
        attempts=[{"node_id": node_id, "correct": True, "attempt_uuid": "u-" + node_id}],
        card_index=1,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["synced"] == 1
    assert body["day_streak"] == {"current": 1, "best": 1, "trained_today": True}
    summary = client.get(f"/api/train/smart/summary?repertoire_id={rep}").json()
    assert summary["health"]["untrained"] == 0
    assert summary["health"]["learning"] == 1
    assert summary["due_tomorrow"] == 0
    assert _reviews() == [(node_id, 3)]


def test_smart_sync_grades_each_answer_into_fsrs(client):
    """Hinted-correct = Hard (stays learning), unaided = Good (graduates),
    wrong = Again (lapses back to relearning); every answer is logged."""
    from prepforge_chess.api import db
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    owner = _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node_id = start["cards"][0]["targets"][0]["node_id"]
    repo = WorkspaceRepository(db.get_engine())

    def answer(uuid, **attempt):
        r = _smart_sync(client, start["session_id"],
                        attempts=[{"node_id": node_id, "attempt_uuid": uuid, **attempt}])
        assert r.status_code == 200, r.text
        return repo.load_training_progress(rep, node_id, owner_user_id=owner)

    hard = answer("u1", correct=True, hinted=True)
    assert (hard.state, hard.correct_attempts) == (1, 0)
    good = answer("u2", correct=True)
    assert (good.state, good.correct_attempts, good.lapses) == (2, 1, 0)
    again = answer("u3", correct=False)
    assert (again.state, again.lapses, again.attempts) == (3, 1, 3)
    assert again.stability < good.stability
    assert _reviews() == [(node_id, 2), (node_id, 3), (node_id, 1)]


def test_smart_sync_skips_unknown_nodes_and_spares_the_streak(client):
    """Attempts on nodes edited out of the tree are clamped away, and a batch
    that grades nothing leaves the streak untouched."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    body = _smart_sync(
        client,
        session_id,
        attempts=[{"node_id": tid("edited-away"), "correct": True, "attempt_uuid": "u-edited"}],
    ).json()
    assert body["synced"] == 0
    assert body["day_streak"] is None
    dash = client.get("/api/dashboard").json()
    assert dash["streak"]["trained_today"] is False


def test_smart_sync_persists_position_for_resume(client):
    """card_index + queue land on the stored session, so a non-fresh start can
    resume where the local session stood (e.g. after a mid-session reload)."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    encoded = start["cards"][0]["encoded"]
    # The local session requeued the card once (two copies) and sits on card 1.
    r = _smart_sync(
        client,
        start["session_id"],
        attempts=[],
        card_index=1,
        queue=[encoded, encoded, "garbage-entry"],
        state_version=start["state_version"],
    )
    assert r.status_code == 200, r.text
    resumed = _smart_start(client, rep).json()  # no fresh -> resume
    assert resumed["session_id"] == start["session_id"]
    assert resumed["total_cards"] == 2  # malformed entry dropped
    assert resumed["card_index"] == 1
    assert resumed["resumed"] is True
    fresh = _smart_start(client, rep, fresh=True, seed=5).json()
    assert fresh["resumed"] is False
    assert fresh["card_index"] == 0


def test_smart_sync_caps_batch_sizes(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    too_many = [
        {"node_id": "n", "correct": True, "attempt_uuid": "u-{0}".format(i)}
        for i in range(501)
    ]
    assert _smart_sync(client, session_id, attempts=too_many).status_code == 400
    huge_queue = ["new:a:b"] * 501
    assert _smart_sync(client, session_id, queue=huge_queue).status_code == 400


def test_smart_sync_requires_csrf(client):
    _register(client, "a@example.com")
    assert client.post(
        "/api/train/smart/sync", json={"session_id": "x"}
    ).status_code == 403


def test_smart_sync_is_owner_gated(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]

    from prepforge_chess.api import main

    other = TestClient(main.app)
    _register(other, "b@example.com")
    r = other.post(
        "/api/train/smart/sync",
        json={"session_id": session_id, "attempts": []},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


# ---- exactly-once (attempt_uuid receipts) ------------------------------------


def test_smart_sync_requires_attempt_uuid(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node_id = start["cards"][0]["targets"][0]["node_id"]
    r = client.post(
        "/api/train/smart/sync",
        json={
            "session_id": start["session_id"],
            "attempts": [{"node_id": node_id, "correct": True}],
        },
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


def test_smart_sync_retry_is_noop_and_spares_streak(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node_id = start["cards"][0]["targets"][0]["node_id"]
    attempt = {"node_id": node_id, "correct": True, "attempt_uuid": "retry-1"}
    first = _smart_sync(client, start["session_id"], attempts=[attempt]).json()
    assert first["synced"] == 1
    assert first["day_streak"] == {"current": 1, "best": 1, "trained_today": True}
    second = _smart_sync(client, start["session_id"], attempts=[attempt]).json()
    assert second["synced"] == 0
    assert second["day_streak"] is None
    progress = client.get(f"/api/train/smart/summary?repertoire_id={rep}").json()
    assert progress["health"]["learning"] == 1


def test_smart_sync_uuid_collision_is_rejected(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node_id = start["cards"][0]["targets"][0]["node_id"]
    r = _smart_sync(
        client,
        start["session_id"],
        attempts=[{"node_id": node_id, "correct": True, "attempt_uuid": "dup-1"}],
    )
    assert r.status_code == 200
    r = _smart_sync(
        client,
        start["session_id"],
        attempts=[{"node_id": node_id, "correct": False, "attempt_uuid": "dup-1"}],
    )
    assert r.status_code == 409


def test_smart_sync_reconnect_mixed_session(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    first = _smart_start(client, rep, seed=5).json()
    node_id = first["cards"][0]["targets"][0]["node_id"]
    second = _smart_start(client, rep, fresh=True, seed=6).json()
    r = _smart_sync(
        client,
        first["session_id"],
        attempts=[{"node_id": node_id, "correct": True, "attempt_uuid": "mix-a"}],
    )
    assert r.json()["synced"] == 1
    r = _smart_sync(
        client,
        second["session_id"],
        attempts=[{"node_id": node_id, "correct": False, "attempt_uuid": "mix-b"}],
    )
    assert r.json()["synced"] == 1
    r = _smart_sync(
        client,
        second["session_id"],
        attempts=[{"node_id": node_id, "correct": False, "attempt_uuid": "mix-b"}],
    )
    assert r.json()["synced"] == 0


# ---- daily streak (Train v2 Phase 3) ----------------------------------------


def _smart_move(client: TestClient, session_id: str, uci: str, **extra):
    return client.post(
        "/api/train/smart/move",
        json={"session_id": session_id, "played_uci": uci, **extra},
        headers=csrf_headers(client),
    ).json()


def test_first_move_of_the_day_starts_the_streak(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    body = _smart_move(client, session_id, "e2e4")
    assert body["day_streak"] == {"current": 1, "best": 1, "trained_today": True}


def test_streak_is_idempotent_within_a_day_and_extends_next_day(client):
    """Two moves on one day count once; training again the next (client) day
    extends the streak. Uses real-clock-relative dates: resolve_day clamps
    anything further than a day from UTC today."""
    from datetime import datetime, timedelta, timezone

    today = datetime.now(timezone.utc).date()
    yesterday = (today - timedelta(days=1)).isoformat()

    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    first = _smart_move(client, session_id, "d2d4", local_date=yesterday)
    assert first["day_streak"]["current"] == 1
    again = _smart_move(client, session_id, "c2c4", attempt=2, local_date=yesterday)
    assert again["day_streak"]["current"] == 1  # same day: no double count
    next_day = _smart_move(
        client, session_id, "e2e4", attempt=3, local_date=today.isoformat()
    )
    assert next_day["day_streak"] == {
        "current": 2,
        "best": 2,
        "trained_today": True,
    }


def test_streak_falls_back_to_utc_on_garbage_local_date(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    body = _smart_move(client, session_id, "e2e4", local_date="3000-01-01")
    assert body["day_streak"]["trained_today"] is True


def test_legacy_rehearsal_move_also_counts_for_the_streak(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]
    body = client.post(
        "/api/train/move",
        json={"session_id": session_id, "played_uci": "e2e4"},
        headers=csrf_headers(client),
    ).json()
    assert body["day_streak"]["current"] == 1


def test_streak_is_per_user(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    _smart_move(client, session_id, "e2e4")

    from prepforge_chess.api import main

    other = TestClient(main.app)
    _register(other, "b@example.com")
    dash = other.get("/api/dashboard").json()
    assert dash["streak"] == {"current": 0, "best": 0, "trained_today": False}


def test_dashboard_reports_streak_and_due_soon(client):
    """After a graded miss the dashboard shows today's streak and the retry
    that lands within 24h (FSRS learning step, 10 minutes) as due_soon."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    _smart_move(client, session_id, "d2d4")
    dash = client.get("/api/dashboard").json()
    assert dash["streak"] == {"current": 1, "best": 1, "trained_today": True}
    assert dash["due_reviews"] == 0
    assert dash["due_soon"] == 1


# ---- multi-tenant isolation ------------------------------------------------


def test_session_is_not_reachable_by_another_owner(client):
    """B must not be able to drive A's training session (IDOR -> 404)."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _start(client, rep).json()["session_id"]

    from prepforge_chess.api import main

    other = TestClient(main.app)
    _register(other, "b@example.com")
    for path, extra in (
        ("/api/train/move", {"played_uci": "e2e4"}),
        ("/api/train/hint", {}),
        ("/api/train/skip", {}),
        ("/api/train/smart/move", {"played_uci": "e2e4"}),
        ("/api/train/smart/skip", {}),
    ):
        r = other.post(
            path, json={"session_id": session_id, **extra}, headers=csrf_headers(other)
        )
        assert r.status_code == 404, f"{path}: {r.status_code}"


# ---- auth logout -----------------------------------------------------------


def test_logout_clears_session(client):
    _register(client, "a@example.com")
    assert client.get("/api/auth/me").status_code == 200
    r = client.post("/api/auth/logout", headers=csrf_headers(client))
    assert r.status_code == 204
    assert client.get("/api/auth/me").status_code == 401


def test_logout_requires_csrf(client):
    _register(client, "a@example.com")
    assert client.post("/api/auth/logout").status_code == 403


def test_analyze_train_it_merges_a_competing_progress_update(client, monkeypatch):
    from dataclasses import replace
    from prepforge_chess.core.models import TrainingProgress
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
    _register(client, "miss-race@example.com")
    rep = _white_repertoire_with_e4(client)
    node = next(n["id"] for n in client.get(f"/api/build/load?repertoire_id={rep}").json()["nodes"] if n.get("uci") == "e2e4")
    read = WorkspaceRepository.load_training_progress
    lock = WorkspaceRepository.lock_training_progress
    raced = False
    def competitor(repo, owner):
        nonlocal raced
        if raced:
            return
        raced = True
        repo.save_training_progress(rep, replace(TrainingProgress(node_id=node), attempts=1), owner_user_id=owner)
    def stale_read(repo, repertoire_id, node_id, *, owner_user_id):
        before = read(repo, repertoire_id, node_id, owner_user_id=owner_user_id)
        competitor(repo, owner_user_id)
        return before
    def locked_read(repo, conn, *, repertoire_id, node_id, owner_user_id):
        competitor(repo, owner_user_id)
        return lock(repo, conn, repertoire_id=repertoire_id, node_id=node_id, owner_user_id=owner_user_id)
    monkeypatch.setattr(WorkspaceRepository, "load_training_progress", stale_read)
    monkeypatch.setattr(WorkspaceRepository, "lock_training_progress", locked_read)
    response = client.post("/api/train/record-miss", json={"repertoire_id": rep, "node_id": node}, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    assert raced
    from prepforge_chess.api import db
    repo = WorkspaceRepository(db.get_engine())
    owner = client.get("/api/auth/me").json()["id"]
    assert read(repo, rep, node, owner_user_id=owner).attempts == 2


def test_smart_sync_generation_is_required_and_old_rebuild_is_gone(client):
    _register(client, "generation@example.com")
    rep = _white_repertoire_with_e4(client)
    old = _smart_start(client, rep).json()
    rebuilt = _smart_start(client, rep, fresh=True).json()
    assert old["session_id"] == rebuilt["session_id"]
    body = {"session_id": old["session_id"], "card_index": 999, "queue": []}
    assert client.post("/api/train/smart/sync", json=body, headers=csrf_headers(client)).status_code == 410
    body["session_generation"] = old["session_generation"]
    assert client.post("/api/train/smart/sync", json=body, headers=csrf_headers(client)).status_code == 410
    resumed = _smart_start(client, rep).json()
    assert resumed["session_generation"] == rebuilt["session_generation"]
    assert resumed["total_cards"] == rebuilt["total_cards"]
