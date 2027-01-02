"""Phase 2b-2d-v: ported Train endpoints (spaced-repetition trainer).

``TrainingService`` walks the stored repertoire tree with the server board only (no
Stockfish/Maia), so the Train surface is a straight port onto the ``current_owner``
bridge. These tests cover gating (auth/CSRF), the start->move->hint->skip round-trip,
input validation, and multi-tenant isolation. The unauthenticated demo
(``/api/train/demo/start``) is intentionally dropped, so there is no test for it.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi.testclient import TestClient

from api_helpers import csrf_headers
from build_edit import build_edit
from ids import tid
from prepforge_chess.core import pgn as pgn_format


def _answered_now() -> str:
    return datetime.now(timezone.utc).isoformat()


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
    build_edit(client, "add-move",
        json={
            "repertoire_id": created["repertoire_id"],
            "parent_node_id": created["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    )
    return created["repertoire_id"]


def _white_repertoire_with_e4_then_nf3(client: TestClient, ucis=("e2e4", "e7e5", "g1f3")) -> str:
    """White repertoire 1.e4 e5 2.Nf3: two own moves, so a graded correct answer
    advances the session to a second prompt."""
    created = client.post(
        "/api/repertoires/create",
        json={"name": "Two Moves", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    parent = created["selected_node_id"]
    for uci in ucis:
        added = build_edit(client, "add-move",
            json={
                "repertoire_id": created["repertoire_id"],
                "parent_node_id": parent,
                "move_uci": uci,
            },
            headers=csrf_headers(client),
        )
        parent = added.json()["selected_node_id"]
    return created["repertoire_id"]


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
               "session_size": 4}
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

    # Coverage submits the saved replies explicitly. Do not drop any, add
    # the branching move or resume the previous branch in its place.
    replies = expected - {branch_id}
    response = client.post("/api/train/smart/start", json={
        "repertoire_id": repertoire["repertoire_id"], "target_node_ids": sorted(replies),
        "only_target_nodes": True, "fresh": True,
    }, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    targets = [t["node_id"] for card in response.json()["cards"] for t in card["targets"]]
    assert sorted(targets) == sorted(replies)

    for bad_options in (
        {**options, "branch_node_id": "missing"},
        {**options, "target_node_ids": [outside_id]},
        {**options, "mixed": True},
    ):
        response = client.post("/api/train/smart/start", json=bad_options, headers=csrf_headers(client))
        assert response.status_code == 400, response.text


def _reviews(node_id):
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    from sqlalchemy import select
    with db.get_engine().connect() as conn:
        key = conn.scalar(select(t.opening_nodes.c.card_key).where(t.opening_nodes.c.id == node_id))
        return list(conn.scalars(
            select(t.train_reviews.c.rating).where(t.train_reviews.c.card_key == key)
            .order_by(t.train_reviews.c.id)
        ))


def test_smart_summary_preview_counts_the_next_queue(client):
    _register(client, "a@example.com")
    _white_repertoire_with_e4(client)
    body = client.get("/api/train/smart/summary?mixed=true&preview=true").json()
    counts = {k: v for k, v in body["next_session"].items() if k != "upcoming"}
    assert counts == {
        "weak": 0, "due": 0, "new": 1, "polish": 0, "cards": 1, "resumed": 0, "targets": 1,
    }
    assert body["outlook"] == {"now": 0, "today": 0, "tomorrow": 0, "week": 0, "next": None}
    # Home lists the queue's first cards: the move each one asks for, its kind.
    [first] = body["next_session"]["upcoming"]
    assert (first["kind"], first["color"]) == ("new", "white")
    assert set(first) == {"kind", "repertoire_id", "repertoire_name", "color", "line", "fen", "last_move", "node_id"}
    plain = client.get("/api/train/smart/summary?mixed=true").json()
    assert "next_session" not in plain and plain["outlook"] == body["outlook"]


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
        "attempts": [{"node_id": node, "correct": False, "answered_at": _answered_now(), "attempt_uuid": "o-1"}],
    }, headers=csrf_headers(client))
    assert synced.status_code == 200
    utc = datetime.now(timezone.utc)
    noon = 720 - (utc.hour * 60 + utc.minute)  # the player's clock reads ~noon
    outlook = client.get(
        f"/api/train/smart/summary?repertoire_id={rep}&preview=true&utc_offset={noon}"
    ).json()["outlook"]
    # A miss relearns within minutes: due today and this week, not yet now, and
    # not "tomorrow", which the Result once called it.
    assert {k: outlook[k] for k in ("now", "today", "tomorrow", "week")} == {
        "now": 0, "today": 1, "tomorrow": 0, "week": 1}
    soon = datetime.fromisoformat(outlook["next"]) - utc
    assert 0 < soon.total_seconds() < 3600


def test_outlook_keeps_the_players_day_after_midnight(client):
    """At one in the morning "later today" meant the next day's reviews, while the
    Library still counted down the evening's streak."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    utc = datetime.now(timezone.utc)
    one_am = 60 - (utc.hour * 60 + utc.minute)
    one_am += 1440 if one_am < -720 else 0
    start = _smart_start(client, rep).json()
    synced = client.post("/api/train/smart/sync", json={
        "session_id": start["session_id"], "session_generation": start["session_generation"],
        "attempts": [{"node_id": start["cards"][0]["targets"][0]["node_id"], "correct": True,
                      "answered_at": _answered_now(), "utc_offset": one_am, "attempt_uuid": "late"}],
    }, headers=csrf_headers(client))
    assert synced.status_code == 200
    outlook = client.get(f"/api/train/smart/summary?repertoire_id={rep}&utc_offset={one_am}").json()["outlook"]
    assert outlook["today"] == 0


def _smart_start(client: TestClient, repertoire_id: str, **extra):
    return client.post(
        "/api/train/smart/start",
        json={"repertoire_id": repertoire_id, **extra},
        headers=csrf_headers(client),
    )


def test_a_round_is_resumed_by_its_id_else_the_named_one_starts(client):
    """A reload during "Train this branch" drilled the whole repertoire."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4_then_nf3(client)
    nodes = [t["node_id"] for c in _smart_start(client, rep).json()["cards"] for t in c["targets"]]
    picked = _smart_start(client, rep, target_node_ids=nodes[-1:], only_target_nodes=True, fresh=True).json()
    back = _smart_start(client, rep, session_id=picked["session_id"]).json()
    assert back["resumed"] and back["scope"] == "targets" and back["session_id"] == picked["session_id"]
    assert [c["encoded"] for c in back["cards"]] == [c["encoded"] for c in picked["cards"]]
    assert _smart_start(client, rep, session_id=str(uuid.uuid4())).json()["scope"] == "repertoire"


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
        {"key": "polish", "label": "Extra", "title": "Not due yet"},
    ]
    prompt = body["prompt"]
    assert prompt["kind"] == "new"
    assert prompt["expected_uci"] == "e2e4"
    assert prompt["run_in"] == []  # first move: nothing to animate in
    assert prompt["hint"]["piece"] == "Move the pawn"
    assert prompt["hint"]["strategy"] == ""  # no note on this node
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


def test_smart_start_ships_health_snapshot(client):
    """The start payload carries the pre-session health so
    the client can diff it against /smart/summary at the end."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    body = _smart_start(client, rep, seed=5).json()
    assert body["health"]["trainable"] == 1
    assert body["health"]["untrained"] == 1


def test_smart_summary_reflects_graded_session(client):
    """After a graded correct answer the node leaves "untrained". Every game
    reaches the first move, so it is checked again within a day."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    _smart_answer(client, _smart_start(client, rep, seed=5).json())
    r = client.get(f"/api/train/smart/summary?repertoire_id={rep}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["health"]["untrained"] == 0
    assert body["health"]["learning"] == 1
    assert body["outlook"]["tomorrow"] == 1


def test_library_listing_counts_learning_moves(client):
    """The Library row's trained bar adds learning moves to mastered/due/weak:
    a move just answered right must show there, not vanish from every bucket."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    _smart_answer(client, _smart_start(client, rep, seed=5).json())
    client.get(f"/api/train/smart/summary?repertoire_id={rep}")
    listed = client.get("/api/repertoires").json()["repertoires"][0]["health"]
    assert listed["learning"] == 1
    assert listed["untrained"] == 0


def test_smart_summary_requires_auth(client):
    assert client.get("/api/train/smart/summary?repertoire_id=x").status_code == 401


def test_smart_summary_foreign_repertoire_is_404(client):
    _register(client, "a@example.com")
    assert client.get("/api/train/smart/summary?repertoire_id=nope").status_code == 404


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
    assert target["hint"]["strategy"] == ""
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
    e5 = build_edit(client, "add-move",
        json={"repertoire_id": rep, "parent_node_id": e4, "move_uci": "e7e5"},
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    build_edit(client, "add-move",
        json={"repertoire_id": rep, "parent_node_id": e5, "move_uci": "g1f3"},
        headers=csrf_headers(client),
    )
    fresh = _smart_start(client, rep, fresh=True, seed=5).json()
    assert fresh["card_index"] == 0
    targets = {t["uci"] for c in fresh["cards"] for t in c["targets"]}
    assert "g1f3" in targets


def test_smart_sync_replays_graded_attempts(client):
    """A synced correct attempt writes spaced-repetition progress: the node
    leaves untrained, due tomorrow. The batch also touches the day streak exactly once."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node_id = start["cards"][0]["targets"][0]["node_id"]
    r = _smart_sync(
        client,
        start["session_id"],
        attempts=[{"node_id": node_id, "correct": True, "answered_at": _answered_now(), "attempt_uuid": "u-" + node_id}],
        card_index=1,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["synced"] == 1
    assert body["day_streak"] == {"current": 1, "best": 1, "trained_today": True}
    summary = client.get(f"/api/train/smart/summary?repertoire_id={rep}").json()
    assert summary["health"]["untrained"] == 0
    assert summary["health"]["learning"] == 1
    assert summary["outlook"]["tomorrow"] == 1
    assert _reviews(node_id) == [3]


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
                        attempts=[{"node_id": node_id, "answered_at": _answered_now(), "attempt_uuid": uuid, **attempt}])
        assert r.status_code == 200, r.text
        return repo.load_training_progress(rep, node_id, owner_user_id=owner)

    hard = answer("u1", correct=True, hinted=True)
    assert (hard.state, hard.correct_attempts) == (1, 0)
    good = answer("u2", correct=True)
    assert (good.state, good.correct_attempts, good.lapses) == (2, 1, 0)
    again = answer("u3", correct=False)
    assert (again.state, again.lapses, again.attempts) == (3, 1, 3)
    assert again.stability < good.stability
    assert _reviews(node_id) == [2, 3, 1]


def test_smart_sync_skips_unknown_nodes_and_spares_the_streak(client):
    """Attempts on nodes edited out of the tree are clamped away, and a batch
    that grades nothing leaves the streak untouched."""
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    session_id = _smart_start(client, rep, seed=5).json()["session_id"]
    body = _smart_sync(
        client,
        session_id,
        attempts=[{"node_id": tid("edited-away"), "correct": True, "answered_at": _answered_now(), "attempt_uuid": "u-edited"}],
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
        {"node_id": "n", "correct": True, "answered_at": _answered_now(), "attempt_uuid": "u-{0}".format(i)}
        for i in range(501)
    ]
    assert _smart_sync(client, session_id, attempts=too_many).status_code == 400
    huge_queue = ["new:a:b"] * 2001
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
    attempt = {"node_id": node_id, "correct": True, "answered_at": _answered_now(), "attempt_uuid": "retry-1"}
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
        attempts=[{"node_id": node_id, "correct": True, "answered_at": _answered_now(), "attempt_uuid": "dup-1"}],
    )
    assert r.status_code == 200
    r = _smart_sync(
        client,
        start["session_id"],
        attempts=[{"node_id": node_id, "correct": False, "answered_at": _answered_now(), "attempt_uuid": "dup-1"}],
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
        attempts=[{"node_id": node_id, "correct": True, "answered_at": _answered_now(), "attempt_uuid": "mix-a"}],
    )
    assert r.json()["synced"] == 1
    r = _smart_sync(
        client,
        second["session_id"],
        attempts=[{"node_id": node_id, "correct": False, "answered_at": _answered_now(), "attempt_uuid": "mix-b"}],
    )
    assert r.json()["synced"] == 1
    r = _smart_sync(
        client,
        second["session_id"],
        attempts=[{"node_id": node_id, "correct": False, "answered_at": _answered_now(), "attempt_uuid": "mix-b"}],
    )
    assert r.json()["synced"] == 0


# ---- daily streak (Train v2 Phase 3) ----------------------------------------


def _smart_answer(client: TestClient, start: dict, *, correct: bool = True, **extra):
    """One graded answer to the session's first card, flushed as the client does."""
    target = start["cards"][0]["targets"][0]
    attempt = {"node_id": target["node_id"], "correct": correct, "answered_at": _answered_now(), "attempt_uuid": uuid.uuid4().hex}
    return client.post(
        "/api/train/smart/sync",
        json={"session_id": start["session_id"], "session_generation": start["session_generation"],
              "attempts": [attempt], **extra},
        headers=csrf_headers(client),
    ).json()


def test_first_move_of_the_day_starts_the_streak(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    body = _smart_answer(client, _smart_start(client, rep, seed=5).json())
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
    start = _smart_start(client, rep, seed=5).json()
    first = _smart_answer(client, start, correct=False, local_date=yesterday)
    assert first["day_streak"]["current"] == 1
    again = _smart_answer(client, start, correct=False, local_date=yesterday)
    assert again["day_streak"]["current"] == 1  # same day: no double count
    next_day = _smart_answer(client, start, local_date=today.isoformat())
    assert next_day["day_streak"] == {
        "current": 2,
        "best": 2,
        "trained_today": True,
    }


def _answer_on(client: TestClient, session: dict, at, *, offset: int, synced=None):
    """One answer given at ``at`` on a clock ``offset`` minutes east of UTC."""
    from datetime import timedelta
    from uuid import uuid4

    node = session["cards"][0]["targets"][0]["node_id"]
    today = (synced or at) - timedelta(hours=4)  # the player's day starts at 04:00
    return _smart_sync(client, session["session_id"], local_date=today.date().isoformat(), attempts=[
        {"node_id": node, "correct": True, "attempt_uuid": str(uuid4()), "answered_at": at.isoformat(), "utc_offset": offset},
    ]).json()["day_streak"]


def test_an_answer_counts_for_the_day_it_was_given_not_the_day_it_synced(client):
    """Four days in a row; the fifth played offline and synced a day later."""
    from datetime import datetime, timedelta, timezone

    _register(client, "a@example.com")
    session = _smart_start(client, _white_repertoire_with_e4(client), seed=5).json()
    now = datetime.now(timezone.utc)
    for ago in (5, 4, 3, 2):
        _answer_on(client, session, now - timedelta(days=ago), offset=0)
    late = _answer_on(client, session, now - timedelta(days=1), offset=0, synced=now)
    assert late == {"current": 5, "best": 5, "trained_today": False}
    today = _answer_on(client, session, now, offset=0)
    assert today == {"current": 6, "best": 6, "trained_today": True}


def test_one_sync_counts_both_sides_of_the_turn_of_the_day(client):
    from datetime import datetime, timedelta, timezone

    _register(client, "a@example.com")
    session = _smart_start(client, _white_repertoire_with_e4(client), seed=5).json()
    node = session["cards"][0]["targets"][0]["node_id"]
    now = datetime.now(timezone.utc)
    # The player's clock reads 04:00, west or east of UTC.
    minutes = (now.hour * 60 + now.minute - 240) % 1440
    offset = -minutes if minutes < 720 else 1440 - minutes
    today = (now + timedelta(minutes=offset - 240)).date()
    answers = [{"node_id": node, "correct": True, "attempt_uuid": f"m-{back}", "utc_offset": offset,
                "answered_at": (now - timedelta(minutes=back)).isoformat()} for back in (5, 0)]
    body = _smart_sync(client, session["session_id"], attempts=answers,
                       local_date=today.isoformat()).json()
    assert body["day_streak"] == {"current": 2, "best": 2, "trained_today": True}


def test_streak_falls_back_to_utc_on_garbage_local_date(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    body = _smart_answer(client, _smart_start(client, rep, seed=5).json(), local_date="3000-01-01")
    assert body["day_streak"]["trained_today"] is True


def test_streak_is_per_user(client):
    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    _smart_answer(client, _smart_start(client, rep, seed=5).json())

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
    _smart_answer(client, _smart_start(client, rep, seed=5).json(), correct=False)
    dash = client.get("/api/dashboard").json()
    assert dash["streak"] == {"current": 1, "best": 1, "trained_today": True}
    assert dash["due_reviews"] == 0
    assert dash["due_soon"] == 1


# ---- multi-tenant isolation ------------------------------------------------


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
    from datetime import datetime, timezone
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
        repo.save_training_progress(rep, replace(TrainingProgress(node_id=node), attempts=1, state=1, stability=1.0, difficulty=5.0,
                                                 last_reviewed_at=datetime(2026, 1, 1, tzinfo=timezone.utc), due_at=datetime(2026, 1, 2, tzinfo=timezone.utc)), owner_user_id=owner)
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


def test_smart_sync_generation_is_required_and_old_one_grades_without_moving_rebuild(client):
    _register(client, "generation@example.com")
    rep = client.post("/api/repertoires/import-pgn", json={"pgn": "1. e4 e5 2. Nf3 *", "name": "KP", "color": "white"},
                      headers=csrf_headers(client)).json()["repertoire_id"]
    old = _smart_start(client, rep).json()
    rebuilt = _smart_start(client, rep, fresh=True).json()
    assert old["session_id"] == rebuilt["session_id"]
    node = old["cards"][0]["targets"][0]["node_id"]
    body = {"session_id": old["session_id"], "card_index": 999, "queue": [],
            "state_version": old["state_version"],
            "attempts": [{"node_id": node, "correct": True, "answered_at": _answered_now(), "attempt_uuid": "offline-1"}]}
    assert client.post("/api/train/smart/sync", json=body, headers=csrf_headers(client)).status_code == 410
    body["session_generation"] = old["session_generation"]
    synced = client.post("/api/train/smart/sync", json=body, headers=csrf_headers(client))
    assert synced.status_code == 200, synced.text
    assert synced.json()["synced"] == 1
    assert synced.json()["state_applied"] is False
    assert client.get(f"/api/train/smart/summary?repertoire_id={rep}").json()["health"]["untrained"] == 1
    resumed = _smart_start(client, rep).json()
    assert resumed["session_generation"] == rebuilt["session_generation"]
    assert resumed["total_cards"] == rebuilt["total_cards"]
    assert resumed["card_index"] == 0


def _black_repertoire(client: TestClient, name: str, pgn: str) -> str:
    r = client.post(
        "/api/repertoires/import-pgn", json={"pgn": pgn, "name": name, "color": "black"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    return r.json()["repertoire_id"]


def test_mixed_cards_accept_another_same_colour_repertoires_answer(client):
    """Two Black repertoires meet 1.c4 with different answers. Across all
    repertoires, either answer is prep: each card names the other as an
    alternative, with the repertoire it comes from, so it is not a miss."""
    _register(client, "mixed-alternatives@example.com")
    main = _black_repertoire(client, "Black main", "1. c4 e5 2. Nc3 Nf6 *")
    backup = _black_repertoire(client, "Black backup", "1. c4 c5 2. Nf3 Nc6 *")
    white = _white_repertoire_with_e4(client)
    body = _smart_start(client, main, mixed=True, fresh=True).json()
    after_c4 = {
        card["repertoire_name"]: target
        for card in body["cards"] for target in card["targets"]
        if target["line"] == "1.c4"
    }
    assert set(after_c4) == {"Black main", "Black backup"}
    assert after_c4["Black main"]["alternatives"] == [
        {"uci": "c7c5", "san": "c5", "repertoire_name": "Black backup"}]
    assert after_c4["Black backup"]["alternatives"] == [
        {"uci": "e7e5", "san": "e5", "repertoire_name": "Black main"}]
    # A one-repertoire session drills that tree alone.
    single = _smart_start(client, main, fresh=True).json()
    assert all(not t["alternatives"] for c in single["cards"] for t in c["targets"])
    assert white and backup


def _pause_mixed_on_its_second_move(client, repertoire: str) -> dict:
    """An "All repertoires" session left standing inside ``repertoire``'s line."""
    started = client.post("/api/train/smart/start", json={"mixed": True, "seed": 5}, headers=csrf_headers(client)).json()
    at = next(i for i, card in enumerate(started["cards"])
              if card["repertoire_id"] == repertoire and len(card["targets"]) > 1)
    synced = _smart_sync(client, started["session_id"], state_version=started["state_version"], card_index=at,
                         target_index=1, queue=[card["encoded"] for card in started["cards"]])
    assert synced.json()["state_applied"], synced.text
    return started


def test_deleting_a_repertoire_releases_an_all_repertoires_session_paused_in_it(client):
    _register(client, "a@example.com")
    # The session is filed under the smallest id; the other one goes.
    kept, going = sorted(
        _white_repertoire_with_e4_then_nf3(client, line)
        for line in (("e2e4", "e7e5", "g1f3"), ("d2d4", "d7d5", "c2c4")))
    _pause_mixed_on_its_second_move(client, going)
    deleted = client.post("/api/repertoires/delete", json={"repertoire_id": going}, headers=csrf_headers(client))
    assert deleted.status_code == 200, deleted.text
    left = {rep["id"] for rep in client.get("/api/repertoires").json()["repertoires"]}
    assert left == {kept}
    assert client.post("/api/train/smart/start", json={"mixed": True}, headers=csrf_headers(client)).status_code == 200


def test_a_line_deleted_while_an_answer_syncs_is_skipped_not_an_error(client, monkeypatch):
    from prepforge_chess.api import db
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    _register(client, "a@example.com")
    rep = _white_repertoire_with_e4(client)
    start = _smart_start(client, rep, seed=5).json()
    node = start["cards"][0]["targets"][0]["node_id"]
    lookup, calls = WorkspaceRepository.node_repertoire_ids, []

    def deleted_between_the_two_reads(repo, *args, **kwargs):
        calls.append(kwargs)
        if len(calls) == 2:  # the check before the batch has passed
            args[0].exec_driver_sql("DELETE FROM opening_nodes WHERE parent_id IS NOT NULL")
        return lookup(repo, *args, **kwargs)

    monkeypatch.setattr(WorkspaceRepository, "node_repertoire_ids", deleted_between_the_two_reads)
    synced = _smart_sync(client, start["session_id"], attempts=[
        {"node_id": node, "correct": True, "attempt_uuid": "gone", "answered_at": _answered_now()}])
    assert (synced.status_code, synced.json()["synced"]) == (200, 0), synced.text
    assert db.get_engine() is not None and calls[1]["keep"]
