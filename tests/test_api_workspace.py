"""Phase 2b: ported read-only workspace endpoints + the identity bridge.

Proves the strangler wiring end-to-end: a FastAPI email/password ``User`` ->
``current_owner`` bridge (profile id == user id) -> SQLAlchemy repository ->
owner-scoped data, with no legacy ``request_lock``.
"""
from __future__ import annotations

from fastapi.testclient import TestClient

from api_helpers import csrf_headers, store_node
from build_edit import build_edit


def _answered_now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()


def _register(client: TestClient, email: str, *, display_name: str | None = None) -> str:
    """Register a user on ``client`` (leaving it logged in) and return the user id."""
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1", "display_name": display_name},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _sync_correct(client: TestClient, start: dict) -> None:
    """A correct graded answer to the first card, flushed as the client does."""
    import uuid

    target = start["cards"][0]["targets"][0]
    r = client.post("/api/train/smart/sync", json={
        "session_id": start["session_id"],
        "session_generation": start["session_generation"],
        "attempts": [{"node_id": target["node_id"], "correct": True, "answered_at": _answered_now(), "attempt_uuid": uuid.uuid4().hex}],
        "card_index": 1,
        "state_version": start["state_version"],
    }, headers=csrf_headers(client))
    assert r.status_code == 200, r.text


def _client() -> TestClient:
    from prepforge_chess.api import main

    return TestClient(main.app)


def _seed_repertoire(owner_user_id: str, name: str) -> str:
    """Persist one repertoire owned by ``owner_user_id`` on the app's shared engine
    (the repertoire-create endpoint is a later write-path slice; this stands in)."""
    import uuid

    from prepforge_chess.api.db import get_engine
    from prepforge_chess.core.models import Color, OpeningNode, Repertoire
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    rep_id = str(uuid.uuid4())
    start_fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    rep = Repertoire(
        id=rep_id,
        name=name,
        color=Color.WHITE,
        root_fen=start_fen,
        root_node=OpeningNode(
            id=str(uuid.uuid4()),
            repertoire_id=rep_id,
            fen=start_fen,
            side_to_move=Color.WHITE,
            is_mainline=True,
        ),
    )
    repo = WorkspaceRepository(get_engine())
    repo.save_repertoire(rep, owner_user_id=owner_user_id)
    return rep.id


# ---- Auth gating -----------------------------------------------------------


def test_workspace_reads_require_auth(client):
    assert client.get("/api/dashboard").status_code == 401
    assert client.get("/api/repertoires").status_code == 401


def test_auth_me_anonymous(client):
    assert client.get("/api/auth/me").status_code == 401


# ---- Happy path ------------------------------------------------------------


def test_new_user_sees_empty_owner_scoped_workspace(client):
    _register(client, "coach@example.com", display_name="Coach")

    dash = client.get("/api/dashboard")
    assert dash.status_code == 200, dash.text
    body = dash.json()
    assert body["games"] == 0
    assert body["repertoires"] == 0
    assert body["training_sessions"] == 0
    assert body["due_reviews"] == 0
    assert "recommendations" not in body and "open_mistakes" not in body
    # Weekly recap: empty but well-formed for a brand-new user.
    recap = body["recap"]
    assert recap["moves_reviewed_7d"] == 0
    assert recap["mastered_now"] == 0 and recap["mastered_delta"] == 0
    assert recap["weak_now"] == 0 and recap["weak_delta"] == 0
    assert recap["week_start"]

    reps = client.get("/api/repertoires")
    assert reps.status_code == 200
    assert reps.json() == {"repertoires": [], "shared": []}


def test_repertoire_listing_carries_only_what_a_row_draws(client):
    """The listing is the most-fetched API response (several times per boot), so
    it ships the row's fields and nothing else. root_fen/notes/tags were never
    read by the app; the health badge is its counts and nothing
    bookkeeping (computed_at/revision) or the undrawn shallow-line count."""
    _register(client, "trim@example.com", display_name="Trim")
    client.post(
        "/api/repertoires/create",
        json={"name": "KP", "color": "white"},
        headers=csrf_headers(client),
    )
    rep = client.get("/api/repertoires").json()["repertoires"][0]
    assert set(rep) == {"id", "name", "color", "health", "recall_pct", "is_active", "shared", "unread"}
    health = rep["health"]
    if health is not None:
        assert set(health) == {"trainable", "untrained", "learning", "weak", "due", "mastered"}


def test_dashboard_recap_counts_this_weeks_reviews(client):
    """The recap counts progress rows touched in the last 7 days; the week-start
    snapshot keeps deltas at zero until mastery actually moves."""
    _register(client, "coach@example.com", display_name="Coach")
    client.get("/api/dashboard")  # snapshot at zero

    created = client.post(
        "/api/repertoires/create",
        json={"name": "KP", "color": "white"},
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
    start = client.post(
        "/api/train/smart/start",
        json={"repertoire_id": created["repertoire_id"], "seed": 5},
        headers=csrf_headers(client),
    ).json()
    _sync_correct(client, start)

    recap = client.get("/api/dashboard").json()["recap"]
    assert recap["moves_reviewed_7d"] == 1
    # One correct attempt is not mastery yet; nothing weak either.
    assert recap["mastered_now"] == 0 and recap["mastered_delta"] == 0
    assert recap["weak_now"] == 0 and recap["weak_delta"] == 0


def test_dashboard_recap_uses_library_mastery_buckets(client):
    """A move that recovered (low lifetime accuracy, high recent score) is
    mastered and not weak, as in the Library; disabling it drops it from both."""
    from dataclasses import replace
    from datetime import datetime, timedelta, timezone

    from prepforge_chess.api.db import get_engine
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    owner = _register(client, "recover@example.com", display_name="Rec")
    created = client.post(
        "/api/repertoires/create",
        json={"name": "KP", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    added = build_edit(client, "add-move",
        json={
            "repertoire_id": created["repertoire_id"],
            "parent_node_id": created["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    ).json()
    start = client.post(
        "/api/train/smart/start",
        json={"repertoire_id": created["repertoire_id"], "seed": 5},
        headers=csrf_headers(client),
    ).json()
    _sync_correct(client, start)
    repo = WorkspaceRepository(get_engine())
    rep_id = created["repertoire_id"]
    (progress,) = repo.list_training_progress(rep_id, owner_user_id=owner)
    repo.save_training_progress(rep_id, replace(
        progress, attempts=20, correct_attempts=8, state=2,
        stability=30.0,
        difficulty=5.0, due_at=datetime.now(timezone.utc) + timedelta(days=3),
    ), owner_user_id=owner)

    recap = client.get("/api/dashboard").json()["recap"]
    assert (recap["mastered_now"], recap["weak_now"]) == (1, 0)
    library = client.get("/api/repertoires").json()["repertoires"][0]["health"]
    assert (library["mastered"], library["weak"]) == (1, 0)

    # A holiday later its review is due. That is not forgetting it.
    repo.save_training_progress(rep_id, replace(
        progress, attempts=20, correct_attempts=8, state=2, stability=30.0, difficulty=5.0,
        due_at=datetime.now(timezone.utc) - timedelta(days=3),
    ), owner_user_id=owner)
    home = client.get("/api/dashboard").json()
    assert (home["recap"]["mastered_now"], home["due_reviews"]) == (1, 1)
    colour = client.get("/api/train/mastery", params={"repertoire_id": rep_id}).json()
    assert colour["mastery"] == {added["selected_node_id"]: "due"}
    assert colour["solid"] == [added["selected_node_id"]]

    store_node(repo, added["selected_node_id"], is_enabled=0)
    recap = client.get("/api/dashboard").json()["recap"]
    assert (recap["mastered_now"], recap["weak_now"]) == (0, 0)


def test_today_counts_what_train_would_ask_shared_repertoires_included_and_a_shared_move_once(client):
    _register(client, "coach-shares@example.com", display_name="Coach")
    ids = [client.post("/api/repertoires/import-pgn", json={"pgn": "1. e4 e5 2. Nf3 *", "name": name, "color": "white"},
                       headers=csrf_headers(client)).json()["repertoire_id"] for name in ("One", "Two")]
    assert client.get("/api/dashboard").json()["new_moves"] == 2  # the same two moves in both
    from prepforge_chess.api import main

    player = TestClient(main.app)
    _register(player, "player@example.com", display_name="Player")
    assert player.get("/api/dashboard").json()["new_moves"] == 0
    assert client.post("/api/repertoires/access", json={
        "repertoire_id": ids[0], "person": "player@example.com", "role": "view"}, headers=csrf_headers(client)).status_code == 200
    assert player.get("/api/dashboard").json()["new_moves"] == 0
    player.post("/api/repertoires/set-active", json={"repertoire_id": ids[0], "active": True}, headers=csrf_headers(player))
    home = player.get("/api/dashboard").json()
    assert (home["repertoires"], home["new_moves"], home["weak"]) == (0, 2, 0)
    summary = player.get("/api/train/smart/summary", params={"mixed": True, "preview": True}).json()
    assert summary["health"]["untrained"] == home["new_moves"]


def test_today_asks_only_what_a_round_would(client):
    """A weak move that is not due waits for its day, and no new move is taught
    while a round's worth is still being learned: Today says so, as Train does."""
    from datetime import datetime, timedelta, timezone

    from prepforge_chess.api.db import get_engine
    from prepforge_chess.core.models import TrainingProgress
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    owner = _register(client, "today@example.com")
    moves = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 11. Nbd2 Bb7 12. Bc2 Re8 13. Nf1 Bf8 14. Ng3 g6"
    payload = client.post("/api/repertoires/import-pgn", json={"pgn": f"{moves} *", "name": "Ruy", "color": "white"},
                          headers=csrf_headers(client)).json()
    own = [node["id"] for node in payload["nodes"] if node["parent_id"] and node["move_side"] == "white"]
    today = lambda: client.get("/api/dashboard").json()  # noqa: E731
    round_ = lambda: client.get("/api/train/smart/summary", params={"mixed": True, "preview": True}).json()["next_session"]  # noqa: E731
    assert (today()["new_moves"], round_()["new"] > 0) == (12, True)

    repo = WorkspaceRepository(get_engine())
    later = datetime.now(timezone.utc) + timedelta(hours=8)
    for index, node_id in enumerate(own[:13]):
        repo.save_training_progress(payload["repertoire_id"], TrainingProgress(
            node_id=node_id, attempts=3, correct_attempts=1, last_reviewed_at=datetime.now(timezone.utc),
            state=2 if index == 12 else 1, stability=0.5 if index == 12 else 5.0, difficulty=5.0, due_at=later,
        ), owner_user_id=owner)
    home, queued = today(), round_()
    assert (home["new_moves"], home["weak"], home["due_reviews"]) == (0, 0, 0)
    assert (queued["new"], queued["weak"], queued["due"]) == (0, 0, 0)


def test_the_library_lists_the_repertoire_edited_last_first(client):
    _register(client, "order@example.com", display_name="Order")
    made = [client.post("/api/repertoires/create", json={"name": name, "color": "white"},
                        headers=csrf_headers(client)).json() for name in ("Older", "Newer")]
    names = lambda: [row["name"] for row in client.get("/api/repertoires").json()["repertoires"]]  # noqa: E731
    assert names() == ["Newer", "Older"]
    client.post("/api/build/edits", json={"repertoire_id": made[0]["repertoire_id"], "since": 0, "ops": [
        {"id": "tmp-1", "do": "add", "parent": made[0]["selected_node_id"], "uci": "e2e4"}]}, headers=csrf_headers(client))
    assert names() == ["Older", "Newer"]


def test_dashboard_recap_keeps_reviews_of_deleted_moves(client):
    """Deleting a reviewed move removes its progress row, but the review still
    happened this week: the recap count must not drop."""
    _register(client, "coach@example.com", display_name="Coach")
    created = client.post(
        "/api/repertoires/create",
        json={"name": "KP", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    added = build_edit(client, "add-move",
        json={
            "repertoire_id": created["repertoire_id"],
            "parent_node_id": created["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    ).json()
    start = client.post(
        "/api/train/smart/start",
        json={"repertoire_id": created["repertoire_id"], "seed": 5},
        headers=csrf_headers(client),
    ).json()
    _sync_correct(client, start)
    assert client.get("/api/dashboard").json()["recap"]["moves_reviewed_7d"] == 1

    deleted = build_edit(client, "delete-nodes",
        json={"repertoire_id": created["repertoire_id"], "node_ids": [added["selected_node_id"]]},
        headers=csrf_headers(client),
    )
    assert deleted.status_code == 200, deleted.text
    assert client.get("/api/dashboard").json()["recap"]["moves_reviewed_7d"] == 1


def test_dashboard_session_count_grows_when_a_played_session_is_restarted(client):
    """Smart training reuses one session row per repertoire; restarting after
    playing must still add to the Sessions count, while an unplayed restart
    must not."""
    _register(client, "sessions@example.com", display_name="Sess")
    created = client.post(
        "/api/repertoires/create",
        json={"name": "KP", "color": "white"},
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

    def start():
        return client.post(
            "/api/train/smart/start",
            json={"repertoire_id": created["repertoire_id"], "seed": 5},
            headers=csrf_headers(client),
        ).json()

    first = start()
    _sync_correct(client, first)
    assert client.get("/api/dashboard").json()["training_sessions"] == 1
    start()
    assert client.get("/api/dashboard").json()["training_sessions"] == 2
    start()
    assert client.get("/api/dashboard").json()["training_sessions"] == 2


def test_dashboard_get_is_pure_read_once_week_snapshot_exists(client):
    """The steady-state dashboard read must not write: only the first GET of a
    new week seeds ``recap.weekly_snapshot``. A write here would take a row lock
    on ``user_settings`` on every dashboard load (mutate_user_setting locks even
    when the value is unchanged), queueing reads behind the streak writes."""
    from sqlalchemy import event

    from prepforge_chess.api.db import get_engine

    _register(client, "pure-read@example.com")
    assert client.get("/api/dashboard").status_code == 200  # seeds the snapshot

    engine = get_engine()
    statements: list[str] = []

    def collect(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", collect)
    try:
        second = client.get("/api/dashboard")
    finally:
        event.remove(engine, "before_cursor_execute", collect)

    assert second.status_code == 200
    assert sum("FROM user_settings" in statement for statement in statements) == 1
    writes = [
        s
        for s in statements
        if s.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
    ]
    assert writes == [], (
        "GET /api/dashboard must not write once the week snapshot exists: "
        f"{writes}"
    )


def test_weekly_recap_reseeds_baseline_on_week_roll(client):
    """Crossing into a new week re-rolls the baseline (the one legitimate write)
    and reports deltas against the fresh zero point, not the stale snapshot."""
    from prepforge_chess.api.db import get_engine
    from prepforge_chess.api.routers.workspace import _RECAP_SNAPSHOT_KEY
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    owner = _register(client, "recap-roll@example.com")
    first = client.get("/api/dashboard").json()["recap"]
    assert first["week_start"]

    repo = WorkspaceRepository(get_engine())
    # Simulate a snapshot left over from a past week with a wild baseline.
    repo.mutate_user_setting(
        owner,
        _RECAP_SNAPSHOT_KEY,
        lambda _current: {"week_start": "2000-01-03", "mastered": 99, "weak": 99},
    )

    rolled = client.get("/api/dashboard").json()["recap"]
    assert rolled["week_start"] == first["week_start"]
    assert rolled["mastered_delta"] == 0 and rolled["weak_delta"] == 0

    snap = repo.get_user_setting(owner, _RECAP_SNAPSHOT_KEY)
    assert snap["week_start"] == first["week_start"]
    assert snap["mastered"] == 0 and snap["weak"] == 0


def test_auth_me_reports_display_name(client):
    user_id = _register(client, "coach@example.com", display_name="Coach")
    r = client.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json()["display_name"] == "Coach"
    assert r.json()["id"] == user_id


def test_auth_me_falls_back_to_email(client):
    _register(client, "noname@example.com", display_name=None)
    assert client.get("/api/auth/me").json()["email"] == "noname@example.com"


# ---- Owner isolation (the bridge passes the right owner) --------------------


def test_repertoires_isolated_between_users(client):
    user_a = _register(client, "a@example.com", display_name="A")
    # Touch an owned endpoint so the bridge materializes A's profile, then seed.
    assert client.get("/api/dashboard").status_code == 200
    _seed_repertoire(user_a, "A's London")

    a_reps = client.get("/api/repertoires").json()["repertoires"]
    assert [r["name"] for r in a_reps] == ["A's London"]
    assert client.get("/api/dashboard").json()["repertoires"] == 1

    other = _client()
    _register(other, "b@example.com", display_name="B")
    assert other.get("/api/repertoires").json() == {"repertoires": [], "shared": []}
    assert other.get("/api/dashboard").json()["repertoires"] == 0


# ---- Build view (2b-2b: Maia-free workspace payload) -----------------------


def test_build_load_requires_auth(client):
    assert client.get("/api/build/load?repertoire_id=x").status_code == 401


def test_build_load_returns_workspace_payload(client):
    owner = _register(client, "a@example.com", display_name="A")
    assert client.get("/api/dashboard").status_code == 200
    rep_id = _seed_repertoire(owner, "A's London")

    r = client.get(f"/api/build/load?repertoire_id={rep_id}")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["repertoire_id"] == rep_id
    assert body["name"] == "A's London"
    assert body["color"] == "white"
    # A freshly-seeded repertoire is just its root node.
    assert body["selected_node_id"] == body["nodes"][0]["id"]
    assert body["nodes_total"] == 1
    assert len(body["nodes"]) == 1
    assert body["nodes"][0]["san"] == "root"
    # The tree alone: the owner's mastery is Train's read (/api/train/mastery).
    assert "health" not in body and "mastery" not in body["nodes"][0]


def test_build_load_is_owner_gated(client):
    owner = _register(client, "a@example.com", display_name="A")
    assert client.get("/api/dashboard").status_code == 200
    rep_id = _seed_repertoire(owner, "A's London")

    other = _client()
    _register(other, "b@example.com", display_name="B")
    assert other.get(f"/api/build/load?repertoire_id={rep_id}").status_code == 404


# ---- Repertoire mutations (2b-2a: write path) ------------------------------


def test_delete_requires_csrf(client):
    _register(client, "coach@example.com")
    # No X-CSRF-Token header -> rejected by the CSRF middleware before the handler.
    r = client.post("/api/repertoires/delete", json={"repertoire_id": "x"})
    assert r.status_code == 403


def test_delete_requires_auth(client):
    # Valid CSRF but no session -> the owner dependency rejects it.
    r = client.post(
        "/api/repertoires/delete",
        json={"repertoire_id": "x"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 401


def test_delete_own_repertoire(client):
    owner = _register(client, "a@example.com", display_name="A")
    assert client.get("/api/dashboard").status_code == 200
    rep_id = _seed_repertoire(owner, "A's London")
    assert client.get("/api/dashboard").json()["repertoires"] == 1

    r = client.post(
        "/api/repertoires/delete",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200
    assert r.json() == {"deleted": rep_id}
    assert client.get("/api/repertoires").json() == {"repertoires": [], "shared": []}
    assert client.get("/api/dashboard").json()["repertoires"] == 0


def test_cannot_delete_another_users_repertoire(client):
    owner = _register(client, "a@example.com", display_name="A")
    assert client.get("/api/dashboard").status_code == 200
    rep_id = _seed_repertoire(owner, "A's London")

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = other.post(
        "/api/repertoires/delete",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404  # foreign repertoire is not-found, not forbidden
    # A's repertoire survives B's attempt.
    assert [x["id"] for x in client.get("/api/repertoires").json()["repertoires"]] == [rep_id]


def test_set_active_toggles_and_is_owner_gated(client):
    owner = _register(client, "a@example.com", display_name="A")
    assert client.get("/api/dashboard").status_code == 200
    rep_id = _seed_repertoire(owner, "A's London")  # seeded is_active=True

    r = client.post(
        "/api/repertoires/set-active",
        json={"repertoire_id": rep_id, "active": False},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200
    assert r.json() == {"id": rep_id, "name": "A's London", "is_active": False}
    # The flag round-trips through the list read.
    reps = client.get("/api/repertoires").json()["repertoires"]
    assert reps[0]["is_active"] is False

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = other.post(
        "/api/repertoires/set-active",
        json={"repertoire_id": rep_id, "active": True},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


# ---- Build write path (2b-2c: create / rename / add-move) -------------------


def test_create_requires_csrf(client):
    _register(client, "coach@example.com")
    r = client.post("/api/repertoires/create", json={"name": "X", "color": "white"})
    assert r.status_code == 403


def test_create_requires_auth(client):
    r = client.post(
        "/api/repertoires/create",
        json={"name": "X", "color": "white"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 401


def test_create_returns_build_payload_and_claims_ownership(client):
    _register(client, "a@example.com", display_name="A")
    assert client.get("/api/dashboard").status_code == 200

    r = client.post(
        "/api/repertoires/create",
        json={"name": "My London", "color": "white"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "My London"
    assert body["color"] == "white"
    # Fresh repertoire is just its root node, and that root is selected.
    assert body["nodes_total"] == 1
    assert body["selected_node_id"] == body["nodes"][0]["id"]
    rep_id = body["repertoire_id"]

    # Claimed for the caller: it shows in their list + dashboard counter.
    reps = client.get("/api/repertoires").json()["repertoires"]
    assert [x["id"] for x in reps] == [rep_id]
    # The list carries a cached health badge, refreshed off the create/build payload
    # (no per-row tree walk). A fresh rep is just its root, so nothing is trainable yet.
    assert reps[0]["health"]["trainable"] == 0
    assert client.get("/api/dashboard").json()["repertoires"] == 1


def test_create_blank_name_defaults(client):
    _register(client, "a@example.com")
    r = client.post(
        "/api/repertoires/create",
        json={"name": "   ", "color": "black"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "Untitled repertoire"
    assert body["color"] == "black"


def test_create_rejects_bad_color(client):
    _register(client, "a@example.com")
    r = client.post(
        "/api/repertoires/create",
        json={"name": "X", "color": "purple"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


def test_created_repertoire_is_owner_isolated(client):
    _register(client, "a@example.com", display_name="A")
    rep_id = client.post(
        "/api/repertoires/create",
        json={"name": "A's", "color": "white"},
        headers=csrf_headers(client),
    ).json()["repertoire_id"]

    other = _client()
    _register(other, "b@example.com", display_name="B")
    assert other.get("/api/repertoires").json() == {"repertoires": [], "shared": []}
    # B cannot rename or add to A's repertoire (foreign -> 404).
    assert other.post(
        "/api/build/rename",
        json={"repertoire_id": rep_id, "name": "stolen"},
        headers=csrf_headers(other),
    ).status_code == 404


def test_rename_updates_and_returns_payload(client):
    _register(client, "a@example.com")
    rep_id = client.post(
        "/api/repertoires/create",
        json={"name": "Old", "color": "white"},
        headers=csrf_headers(client),
    ).json()["repertoire_id"]

    r = client.post(
        "/api/build/rename",
        json={"repertoire_id": rep_id, "name": "New Name"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "New Name"
    assert client.get("/api/repertoires").json()["repertoires"][0]["name"] == "New Name"


def test_rename_rejects_empty_name(client):
    _register(client, "a@example.com")
    rep_id = client.post(
        "/api/repertoires/create",
        json={"name": "Old", "color": "white"},
        headers=csrf_headers(client),
    ).json()["repertoire_id"]

    r = client.post(
        "/api/build/rename",
        json={"repertoire_id": rep_id, "name": "   "},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_add_move_appends_prepared_move(client):
    _register(client, "a@example.com")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "White e4", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    root_id = create["selected_node_id"]

    r = build_edit(client, "add-move",
        json={"repertoire_id": rep_id, "parent_node_id": root_id, "move_uci": "e2e4"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["nodes_total"] == 2
    new_node = next(n for n in body["nodes"] if n["id"] == body["selected_node_id"])
    assert new_node["uci"] == "e2e4"
    assert new_node["san"] == "e4"
    # White's move in a White repertoire is a prepared move and the new mainline.
    assert new_node["is_prepared"] is True
    assert new_node["is_mainline"] is True
    assert "prepared" in new_node["tags"]


def test_add_move_rejects_illegal_move(client):
    _register(client, "a@example.com")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "X", "color": "white"},
        headers=csrf_headers(client),
    ).json()

    r = build_edit(client, "add-move",
        json={
            "repertoire_id": create["repertoire_id"],
            "parent_node_id": create["selected_node_id"],
            "move_uci": "e2e5",
        },
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_add_move_is_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "A's", "color": "white"},
        headers=csrf_headers(client),
    ).json()

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = build_edit(other, "add-move",
        json={
            "repertoire_id": create["repertoire_id"],
            "parent_node_id": create["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


# ---- Build local-first batch -------------------------------------------------


def test_add_moves_appends_batch_and_returns_id_map(client):
    _register(client, "a@example.com")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "White e4", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    root_id = create["selected_node_id"]

    r = build_edit(client, "add-moves",
        json={
            "repertoire_id": rep_id,
            "moves": [
                {"tempId": "tmp-1", "parentRef": root_id, "uci": "e2e4"},
                {"tempId": "tmp-2", "parentRef": "tmp-1", "uci": "e7e5"},
            ],
        },
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["nodes_total"] == 3  # root + 2 moves
    id_map = body["id_map"]
    assert set(id_map) == {"tmp-1", "tmp-2"}
    by_id = {n["id"]: n for n in body["nodes"]}
    e4 = by_id[id_map["tmp-1"]]
    assert e4["uci"] == "e2e4" and e4["is_mainline"] is True and e4["is_prepared"] is True
    e5 = by_id[id_map["tmp-2"]]
    assert e5["uci"] == "e7e5" and e5["parent_id"] == id_map["tmp-1"]


def test_add_moves_rejects_illegal_move(client):
    _register(client, "a@example.com")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "X", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    r = build_edit(client, "add-moves",
        json={
            "repertoire_id": create["repertoire_id"],
            "moves": [
                {"tempId": "tmp-1", "parentRef": create["selected_node_id"], "uci": "e2e5"},
            ],
        },
        headers=csrf_headers(client),
    )
    assert r.status_code == 400
    # All-or-nothing: nothing landed.
    load = client.get(f"/api/build/load?repertoire_id={create['repertoire_id']}").json()
    assert load["nodes_total"] == 1


def test_add_moves_is_owner_gated(client):
    _register(client, "a@example.com", display_name="A")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "A's", "color": "white"},
        headers=csrf_headers(client),
    ).json()

    other = _client()
    _register(other, "b@example.com", display_name="B")
    r = build_edit(other, "add-moves",
        json={
            "repertoire_id": create["repertoire_id"],
            "moves": [
                {"tempId": "tmp-1", "parentRef": create["selected_node_id"], "uci": "e2e4"},
            ],
        },
        headers=csrf_headers(other),
    )
    assert r.status_code == 404


# ---- Public share links ------------------------------------------------------


def _create_with_move(client, name="Shared KP"):
    create = client.post(
        "/api/repertoires/create",
        json={"name": name, "color": "white"},
        headers=csrf_headers(client),
    ).json()
    build_edit(client, "add-move",
        json={
            "repertoire_id": create["repertoire_id"],
            "parent_node_id": create["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    )
    return create


def test_share_link_round_trip_public_read(client):
    """Owner mints a link; ANYONE (no auth) can read the tree through it, minus
    the owner's training colour (health/mastery)."""
    _register(client, "a@example.com", display_name="A")
    create = _create_with_move(client)
    r = client.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": create["repertoire_id"]},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    token = r.json()["token"]
    assert url == f"/?shared={token}"

    anon = _client()  # fresh client: no session at all
    shared = anon.get(f"/api/shared/{token}")
    assert shared.status_code == 200, shared.text
    body = shared.json()
    assert body["shared"] is True
    assert body["name"] == "Shared KP"
    assert "health" not in body
    sans = [n.get("san") for n in body["nodes"] if n.get("san")]
    assert "e4" in sans
    assert all("mastery" not in n for n in body["nodes"])


def test_share_link_is_owner_gated_and_tamper_proof(client):
    _register(client, "a@example.com", display_name="A")
    create = _create_with_move(client)

    other = _client()
    _register(other, "b@example.com", display_name="B")
    # B cannot mint a link for A's repertoire.
    r = other.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": create["repertoire_id"]},
        headers=csrf_headers(other),
    )
    assert r.status_code == 404
    # A doctored token is rejected.
    good = client.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": create["repertoire_id"]},
        headers=csrf_headers(client),
    ).json()["token"]
    rid, sig = good.split(".", 1)
    assert client.get(f"/api/shared/{rid}.{'0' * len(sig)}").status_code == 404
    assert client.get("/api/shared/garbage").status_code == 404


def test_fork_copies_under_caller_with_fresh_ids(client):
    _register(client, "a@example.com", display_name="A")
    create = _create_with_move(client)
    token = client.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": create["repertoire_id"], "role": "copy"},
        headers=csrf_headers(client),
    ).json()["token"]

    other = _client()
    _register(other, "b@example.com", display_name="B")
    # Fork requires auth + CSRF.
    assert _client().post(f"/api/shared/{token}/fork").status_code in (401, 403)
    fork = other.post(f"/api/shared/{token}/fork", headers=csrf_headers(other))
    assert fork.status_code == 200, fork.text
    new_id = fork.json()["repertoire_id"]
    assert new_id != create["repertoire_id"]
    # B now owns an independent copy with the same moves.
    mine = other.get("/api/repertoires").json()["repertoires"]
    assert any(rep["id"] == new_id and rep["name"] == "Shared KP" for rep in mine)
    loaded = other.get(f"/api/build/load?repertoire_id={new_id}")
    assert loaded.status_code == 200
    assert "e4" in [n.get("san") for n in loaded.json()["nodes"] if n.get("san")]
    # A's original is untouched and still A's.
    assert client.get(
        f"/api/build/load?repertoire_id={create['repertoire_id']}"
    ).status_code == 200
