"""Lichess game compare, the explorer token and the "new game" marker.

The browser fetches games from Lichess and posts their PGN: this server never
requests Lichess data. Comparison is owner-scoped (the caller's own repertoires
only), only a game posted for a server-verified linked identity may become
training evidence, and the "new game" marker is per-owner. The OAuth link is
mocked.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from api_helpers import csrf_headers, register_user, run_lichess_link
from build_edit import build_edit

pytestmark = pytest.mark.usefixtures("mock_lichess")


def _pgn(lichess_id="abc123", white="TestUser", black="Opponent", moves="1. e4 e5 2. Nf3 Nc6",
         date="2026.06.08", time="00:00:00", result="1-0") -> str:
    finish = date.replace(".", "-") + "T" + time + "Z"
    return (
        f'[LastMoveAt "{finish}"]\n'
        f'[Event "Rated Blitz game"]\n[Site "https://lichess.org/{lichess_id}"]\n'
        f'[White "{white}"]\n[Black "{black}"]\n[Result "{result}"]\n'
        f'[UTCDate "{date}"]\n[UTCTime "{time}"]\n\n{moves} {result}\n'
    )


# The user (White, 1.d4 d5 2.c4 book) plays 2.Nf3.
def _departure(**kw) -> str:
    return _pgn(**{"lichess_id": "dep001", "moves": "1. d4 d5 2. Nf3", "result": "0-1", **kw})


def _link(client):
    cb = run_lichess_link(client)
    assert cb.status_code == 303 and "lichess=linked" in cb.headers["location"], cb.text


def _link_as(client, monkeypatch, username):
    monkeypatch.setattr(
        "prepforge_chess.api.routers.lichess.fetch_username", lambda token, **kw: username
    )
    return _link(client)


def _compare(client, sources, count=10):
    """``sources``: {username: [pgn, ...]} in posting order."""
    response = client.post("/api/lichess/compare", json={
        "count": count,
        "sources": [{"username": name, "pgn": "\n".join(games)} for name, games in sources.items()],
    }, headers=csrf_headers(client))
    assert response.status_code == 200, response.text
    return response.json()


def _make_e4_repertoire(client) -> dict:
    created = client.post(
        "/api/repertoires/create",
        json={"name": "King's Pawn", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    add = build_edit(client, "add-move",
        json={
            "repertoire_id": created["repertoire_id"],
            "parent_node_id": created["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    ).json()
    return {"repertoire_id": created["repertoire_id"], "add": add, "node": add["selected_node_id"]}


def _add_line(client, rep, ucis):
    parent = rep["node"]
    for uci in ucis:
        parent = build_edit(client, "add-move", json={
            "repertoire_id": rep["repertoire_id"], "parent_node_id": parent, "move_uci": uci,
        }, headers=csrf_headers(client)).json()["selected_node_id"]
    return parent


def _make_queens_gambit(client) -> dict:
    """1.d4 d5 2.c4; ``node`` is 2.c4, the move ``_departure`` forgets."""
    created = client.post("/api/repertoires/create", json={"name": "Queen's Gambit", "color": "white"},
                          headers=csrf_headers(client)).json()
    rep = {"repertoire_id": created["repertoire_id"], "node": created["selected_node_id"]}
    rep["node"] = _add_line(client, rep, ["d2d4", "d7d5", "c2c4"])
    return rep


def _evidence_repo():
    from sqlalchemy import select
    from prepforge_chess.api.db import get_engine
    from prepforge_chess.api.models import User
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    engine = get_engine()
    with engine.connect() as conn:
        owner = conn.execute(select(User.id)).scalar_one()
    return WorkspaceRepository(engine), owner


def _train(repo, owner, rep, node, *, reviewed_at, stability=30.0):
    """Give ``node`` a solid review history ending at ``reviewed_at``."""
    from prepforge_chess.core.models import TrainingProgress

    repo.save_training_progress(rep["repertoire_id"], TrainingProgress(
        node_id=node, attempts=8, correct_attempts=8, state=2, stability=stability,
        difficulty=5.0, last_reviewed_at=reviewed_at, due_at=reviewed_at + timedelta(days=5),
    ), owner_user_id=owner)
    return repo.load_training_progress(rep["repertoire_id"], node, owner_user_id=owner)


# ---- gating ------------------------------------------------------------------


def test_compare_requires_auth_and_csrf(client):
    body = {"count": 5, "sources": [{"username": "TestUser", "pgn": _pgn()}]}
    assert client.post("/api/lichess/compare", json=body).status_code in (401, 403)
    register_user(client, "a@example.com")
    assert client.post("/api/lichess/compare", json=body).status_code == 403


def test_compare_bounds_what_the_browser_may_post(client):
    register_user(client, "a@example.com")
    post = lambda sources: client.post(  # noqa: E731
        "/api/lichess/compare", json={"sources": sources}, headers=csrf_headers(client)
    ).status_code
    assert post([]) == 422
    assert post([{"username": f"u{i}", "pgn": ""} for i in range(17)]) == 422
    assert post([{"username": "u", "pgn": "x" * (2 * 1024 * 1024 + 1)}]) == 422
    assert post([{"username": "", "pgn": ""}]) == 422


def test_the_server_never_calls_lichess_for_games():
    """No Lichess game or explorer host is left in the server package: the
    OAuth link is its only upstream."""
    from pathlib import Path
    import prepforge_chess

    hosts = set()
    for path in Path(prepforge_chess.__file__).parent.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        hosts.update(path.name for needle in ("lichess.org/api/games", "explorer.lichess.ovh/", "import httpx")
                     if needle in text)
    assert hosts == set()


# ---- compare -----------------------------------------------------------------


def test_compare_works_without_a_link_and_returns_summaries(client):
    register_user(client, "a@example.com")
    body = _compare(client, {"TestUser": [_pgn()]})
    assert body["count"] == 1
    assert body["sources"] == ["TestUser"]
    game = body["games"][0]
    assert game["lichess_id"] == "abc123"
    assert game["user_color"] == "white"
    assert game["source_account"] == "TestUser"
    assert game["finished_at"] == "2026-06-08T00:00:00+00:00"
    assert game["departure_reason"] == "no_repertoire_for_color"


def test_compare_matches_against_owner_repertoire_only(client):
    from fastapi.testclient import TestClient
    from prepforge_chess.api import main

    register_user(client, "a@example.com")
    _make_e4_repertoire(client)
    game = _compare(client, {"TestUser": [_pgn()]})["games"][0]
    assert game["in_repertoire"] is True
    assert game["matched_plies"] == 1
    assert game["departure_reason"] == "line_ended"

    other = TestClient(main.app)
    register_user(other, "b@example.com")
    assert _compare(other, {"TestUser": [_pgn()]})["games"][0]["repertoire_id"] is None


def test_compare_follows_another_move_order_back_into_preparation(client):
    """1.d4 Nf6 2.c4 e6 prepared; the opponent plays 1...e6 2...Nf6. The game is
    in prep after move 2, and the move the USER then forgets is the departure."""
    register_user(client, "a@example.com")
    _link(client)
    created = client.post("/api/repertoires/create", json={"name": "Nimzo", "color": "white"},
                          headers=csrf_headers(client)).json()
    rep = {"repertoire_id": created["repertoire_id"], "node": created["selected_node_id"]}
    e3 = _add_line(client, rep, ["d2d4", "g8f6", "c2c4", "e7e6", "b1c3", "f8b4", "e2e3"])
    body = _compare(client, {"TestUser": [
        _pgn(moves="1. d4 e6 2. c4 Nf6 3. Nc3 Bb4 4. Qc2 O-O"),
    ]})
    game = body["games"][0]
    assert game["departure_reason"] == "user_left_preparation"
    assert game["departure_ply"] == 7
    assert game["expected_node_id"] == e3
    assert game["reentry_ply"] == 4
    assert game["matched_plies"] == 6
    assert body["misses_recorded"] == 1


def test_compare_returns_the_newest_n_across_sources_deduped(client):
    register_user(client, "a@example.com")
    _link(client)
    shared = _pgn("shared", white="TestUser", black="Alt", date="2026.06.03")
    body = _compare(client, {
        "Alt": [shared, _pgn("alt-old", white="Alt", date="2026.06.01")],
        "TestUser": [_pgn("new", date="2026.06.09"), shared],
    }, count=2)
    assert [g["lichess_id"] for g in body["games"]] == ["new", "shared"]
    # The linked identity's perspective wins a game both sources hold.
    assert body["games"][1]["source_account"] == "TestUser"
    assert body["games"][1]["user_color"] == "white"


# ---- departures become training ----------------------------------------------


def test_departure_on_a_trained_move_records_one_miss(client):
    register_user(client, "a@example.com")
    _link(client)
    rep = _make_queens_gambit(client)
    repo, owner = _evidence_repo()
    before = _train(repo, owner, rep, rep["node"], reviewed_at=datetime(2026, 6, 1, tzinfo=timezone.utc))

    body = _compare(client, {"TestUser": [_departure()]})
    game = body["games"][0]
    assert game["departure_reason"] == "user_left_preparation"
    assert game["expected_move_san"] == "c4"
    assert game["training_recorded"] is True
    assert body["misses_recorded"] == 1
    after = repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner)
    assert after.attempts == before.attempts + 1
    assert after.lapses == before.lapses + 1
    assert after.due_at == after.last_reviewed_at

    # Same game again -> deduped, nothing recorded.
    again = _compare(client, {"TestUser": [_departure()]})
    assert again["misses_recorded"] == 0
    assert again["games"][0]["training_recorded"] is False
    assert repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner) == after


def test_a_game_older_than_the_last_review_is_not_a_miss(client):
    from prepforge_chess.services.workflows import GAME_INGESTED_KEY

    register_user(client, "a@example.com")
    _link(client)
    rep = _make_queens_gambit(client)
    repo, owner = _evidence_repo()
    saved = _train(repo, owner, rep, rep["node"], reviewed_at=datetime(2026, 6, 10, tzinfo=timezone.utc))

    body = _compare(client, {"TestUser": [_departure(date="2026.06.08")]})
    assert body["misses_recorded"] == 0
    assert body["games"][0]["reviewed_since"] is True
    assert body["games"][0]["training_recorded"] is False
    assert repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner) == saved
    assert repo.get_user_setting(owner, GAME_INGESTED_KEY) == ["dep001"]  # 1.d4 was recalled


def test_departure_on_a_move_never_trained_queues_it_as_the_next_new_move(client):
    register_user(client, "a@example.com")
    _link(client)
    rep = _make_queens_gambit(client)
    body = _compare(client, {"TestUser": [_departure()]})
    assert body["misses_recorded"] == 1
    repo, owner = _evidence_repo()
    progress = repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner)
    # Not forgotten, never learned: no review, no failed attempt.
    assert (progress.attempts, progress.state, progress.last_reviewed_at) == (0, 0, None)
    assert progress.due_at is not None
    summary = client.get("/api/train/smart/summary", params={"repertoire_id": rep["repertoire_id"]}).json()
    assert summary["health"]["untrained"] == 1
    started = client.post("/api/train/smart/start", json={"repertoire_id": rep["repertoire_id"]},
                          headers=csrf_headers(client)).json()
    assert started["cards"][0]["kind"] == "new"


def test_opponent_novelty_records_no_miss(client):
    register_user(client, "a@example.com")
    _link(client)
    rep = _make_e4_repertoire(client)
    _add_line(client, rep, ["e7e5"])
    body = _compare(client, {"TestUser": [_pgn("nov001", moves="1. e4 d5")]})
    assert body["games"][0]["departure_reason"] == "opponent_unprepared_branch"
    assert body["misses_recorded"] == 0


@pytest.mark.parametrize("linked", [False, True])
def test_external_departure_never_writes_training(client, monkeypatch, linked):
    from unittest.mock import patch
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    register_user(client, "external-evidence@example.com")
    if linked:
        _link_as(client, monkeypatch, "OtherSelf")
    rep = _make_queens_gambit(client)
    params = {"repertoire_id": rep["repertoire_id"]}
    before = client.get("/api/train/smart/summary", params=params).json()
    with patch.object(WorkspaceRepository, "lock_user_setting") as ledger, patch.object(
        WorkspaceRepository, "write_training_progress"
    ) as progress:
        body = _compare(client, {"TestUser": [_departure()]})
        assert body["games"][0]["departure_reason"] == "user_left_preparation"
        assert body["misses_recorded"] == 0
        assert body["games"][0]["training_recorded"] is False
        progress.assert_not_called()
        ledger.assert_not_called()
    assert client.get("/api/train/smart/summary", params=params).json() == before


@pytest.mark.parametrize("reverse", [False, True])
@pytest.mark.parametrize("shared", [False, True])
def test_compare_identity_mixed_and_shared(client, reverse, shared):
    from prepforge_chess.services.workflows import GAME_INGESTED_KEY

    register_user(client, "mixed-evidence@example.com")
    _link(client)
    rep = _make_queens_gambit(client)
    repo, owner = _evidence_repo()
    _train(repo, owner, rep, rep["node"], reviewed_at=datetime(2026, 6, 1, tzinfo=timezone.utc))
    # Shared: the same actual game, external perspective Black, self White.
    own = _departure(black="External") if shared else _departure()
    external = own if shared else _departure(lichess_id="external001", white="External")
    sources = {"TestUser": [own], "External": [external]}
    if reverse:
        sources = dict(reversed(sources.items()))
    body = _compare(client, sources)
    assert body["misses_recorded"] == 1
    assert len(body["games"]) == (1 if shared else 2)
    own_result = next(g for g in body["games"] if g["lichess_id"] == "dep001")
    assert own_result["source_account"] == "TestUser"
    assert own_result["user_color"] == "white"
    assert own_result["training_recorded"] is True
    if not shared:
        ext = next(g for g in body["games"] if g["lichess_id"] == "external001")
        assert ext["departure_reason"] == "user_left_preparation"
        assert ext["training_recorded"] is False
    assert repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner).attempts == 9
    assert repo.get_user_setting(owner, GAME_INGESTED_KEY) == ["dep001"]
    # Retry with the other order: same attribution, no second progress update.
    again = _compare(client, dict(reversed(sources.items())))
    assert again["misses_recorded"] == 0
    assert repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner).attempts == 9


def test_external_then_linked_retry_is_not_poisoned(client):
    register_user(client, "later-linked@example.com")
    _make_queens_gambit(client)
    assert _compare(client, {"testuser": [_departure()]})["misses_recorded"] == 0
    _link(client)
    assert _compare(client, {"testuser": [_departure()]})["misses_recorded"] == 1
    assert _compare(client, {"TESTUSER": [_departure()]})["misses_recorded"] == 0


def test_record_miss_is_explicit_adoption_without_link(client):
    from prepforge_chess.services.workflows import GAME_INGESTED_KEY

    register_user(client, "adopt-evidence@example.com")
    rep = _make_queens_gambit(client)
    repo, owner = _evidence_repo()
    _train(repo, owner, rep, rep["node"], reviewed_at=datetime(2026, 6, 1, tzinfo=timezone.utc))
    body = _compare(client, {"TestUser": [_departure()]})
    assert body["misses_recorded"] == 0
    node = body["games"][0]["expected_node_id"]
    for _ in range(2):
        response = client.post("/api/train/record-miss", json={
            "repertoire_id": rep["repertoire_id"], "node_id": node,
        }, headers=csrf_headers(client))
        assert response.status_code == 200, response.text
        assert response.json() == {"recorded": True, "node_id": node}
    progress = repo.load_training_progress(rep["repertoire_id"], node, owner_user_id=owner)
    assert progress.attempts == 10  # Each explicit click is a new miss.
    assert progress.due_at == progress.last_reviewed_at
    assert repo.get_user_setting(owner, GAME_INGESTED_KEY) is None
    assert client.post("/api/train/record-miss", json={
        "repertoire_id": rep["repertoire_id"], "node_id": "missing",
    }, headers=csrf_headers(client)).status_code == 404


def test_record_miss_rejects_other_owners_repertoire(client):
    from fastapi.testclient import TestClient
    from prepforge_chess.api import main

    register_user(client, "record-owner@example.com")
    rep = _make_e4_repertoire(client)
    other = TestClient(main.app)
    register_user(other, "record-other@example.com")
    assert other.post("/api/train/record-miss", json={
        "repertoire_id": rep["repertoire_id"], "node_id": rep["node"],
    }, headers=csrf_headers(other)).status_code == 404


# ---- explorer token ----------------------------------------------------------


def test_explorer_token_requires_auth_and_a_link(client):
    assert client.get("/api/lichess/explorer-token").status_code == 401
    register_user(client, "a@example.com")
    r = client.get("/api/lichess/explorer-token")
    assert r.status_code == 400
    assert "link your Lichess account" in r.json()["detail"]


def test_explorer_token_is_the_callers_own_and_never_cached(client):
    register_user(client, "a@example.com")
    _link(client)
    r = client.get("/api/lichess/explorer-token")
    assert r.json() == {"token": "lichess-tok"}
    assert r.headers["cache-control"] == "no-store"


def test_explorer_token_names_an_expired_connection(client):
    from sqlalchemy import update
    from prepforge_chess.api.db import get_engine
    from prepforge_chess.api.models import LinkedAccount

    register_user(client, "a@example.com")
    _link(client)
    with get_engine().begin() as conn:
        conn.execute(update(LinkedAccount).values(encrypted_token="not-a-token"))
    r = client.get("/api/lichess/explorer-token")
    assert r.status_code == 400
    assert "connection expired" in r.json()["detail"]


def test_csp_lets_the_browser_reach_lichess_and_its_explorer(client):
    csp = client.get("/healthz").headers["content-security-policy"]
    assert "https://lichess.org" in csp
    assert "https://explorer.lichess.ovh" in csp


# ---- seen marker -------------------------------------------------------------


def test_seen_requires_csrf(client):
    register_user(client, "a@example.com")
    assert client.post("/api/lichess/seen", json={"lichess_id": "x"}).status_code == 403


def test_seen_marker_is_per_owner(client):
    from fastapi.testclient import TestClient
    from prepforge_chess.api import main

    register_user(client, "a@example.com")
    assert client.get("/api/lichess/seen").json() == {"lichess_id": None}
    client.post("/api/lichess/seen", json={"lichess_id": "abc123"}, headers=csrf_headers(client))
    assert client.get("/api/lichess/seen").json() == {"lichess_id": "abc123"}

    other = TestClient(main.app)
    register_user(other, "b@example.com")
    assert other.get("/api/lichess/seen").json() == {"lichess_id": None}


def test_verified_game_credits_only_played_moves_once_at_finish(client):
    register_user(client, "good-evidence@example.com")
    _link(client)
    rep = _make_e4_repertoire(client)
    reply = _add_line(client, rep, ["e7e5", "g1f3"])
    repo, owner = _evidence_repo()
    end = datetime(2026, 6, 8, 0, 5, tzinfo=timezone.utc)
    games = {"TestUser": [_pgn(time="00:05:00", moves="1. e4 e5 2. d4")]}
    assert _compare(client, games)["misses_recorded"] == 1
    assert _compare(client, games)["misses_recorded"] == 0
    progress = repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner)
    assert progress.last_reviewed_at == end
    assert progress.correct_attempts == progress.attempts == 1
    missed = repo.load_training_progress(rep["repertoire_id"], reply, owner_user_id=owner)
    assert missed.attempts == 0 and missed.due_at == end


def test_matched_game_reviews_only_later_moves_in_chronological_order(client):
    register_user(client, "games-order@example.com")
    _link(client)
    rep = _make_e4_repertoire(client)
    repo, owner = _evidence_repo()
    _train(repo, owner, rep, rep["node"], reviewed_at=datetime(2026, 6, 7, tzinfo=timezone.utc))
    games = [_pgn(str(day), moves="1. e4", date=f"2026.06.{day:02}") for day in (9, 8, 7, 6)]
    assert _compare(client, {"TestUser": games})["misses_recorded"] == 0
    rows = list(repo.iter_owner_train_reviews(owner))
    assert [(row["reviewed_at"].day, row["rating"]) for row in rows] == [(8, 3), (9, 3)]


def test_line_ends_on_own_turn_without_a_miss(client):
    register_user(client, "a@example.com")
    _link(client)
    rep = _make_e4_repertoire(client)
    end = _add_line(client, rep, ["e7e5"])
    body = _compare(client, {"TestUser": [_pgn("end001", moves="1. e4 e5 2. Nf3")]})
    game = body["games"][0]
    assert game["departure_reason"] == "line_ended"
    assert game["departure_ply"] == 3 and game["last_matched_node_id"] == end
    assert not game["expected_node_id"] and not body["misses_recorded"]


def test_manual_sample_and_per_account_catchup_do_not_share_a_limit(client):
    register_user(client, "a@example.com")
    sources = [{"username": name, "pgn": "\n".join(
        _pgn(lichess_id=f"{name}{i}", white=name) for i in range(10)
    )} for name in ("Alice", "Caro")]
    for purpose, count in (("check", 10), ("catch_up", 20)):
        response = client.post("/api/lichess/compare", headers=csrf_headers(client),
                               json={"count": 10, "sources": sources, "purpose": purpose})
        assert response.status_code == 200, response.text
        games = response.json()["games"]
        assert len({g["lichess_id"] for g in games}) == count


def test_cached_games_are_rematched_without_grading(client):
    register_user(client, "a@example.com")
    _link(client)
    data = {"sources": [{"username": "TestUser", "pgn": _departure()}], "purpose": "refresh"}

    def refresh():
        return client.post("/api/lichess/compare", headers=csrf_headers(client), json=data).json()["games"][0]

    assert refresh()["departure_reason"] == "no_repertoire_for_color"
    rep = _make_queens_gambit(client)
    game = refresh()
    assert game["departure_reason"] == "user_left_preparation"
    assert not game["training_queued"] and not game["training_recorded"]
    repo, owner = _evidence_repo()
    assert repo.load_training_progress(rep["repertoire_id"], rep["node"], owner_user_id=owner) is None
    assert _compare(client, {"TestUser": [_departure()]})["misses_recorded"] == 1
    assert refresh()["training_queued"]


def test_games_opened_another_way_leave_the_first_move_s_card_alone(client):
    """A 1.d4 player's casual 1.e4 games used to be one "forgot 1.d4" each."""
    register_user(client, "a@example.com")
    _link(client)
    _make_queens_gambit(client)
    first = _compare(client, {"TestUser": [_pgn("learn", moves="1. d4 d5 2. c4", date="2026.05.01")]})
    assert first["misses_recorded"] == 0
    repo, owner = _evidence_repo()
    rows = list(repo.iter_owner_train_reviews(owner))
    body = _compare(client, {"TestUser": [
        _pgn(f"casual{i}", moves="1. e4 c5 2. Nf3", date=f"2026.06.0{i}") for i in range(8, 0, -1)
    ]})
    assert body["misses_recorded"] == 0
    assert {g["departure_reason"] for g in body["games"]} == {"no_repertoire_for_color"}
    assert not any(g["training_queued"] for g in body["games"])
    assert list(repo.iter_owner_train_reviews(owner)) == rows
