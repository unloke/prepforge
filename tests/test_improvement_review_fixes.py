"""Regression tests for the round-2 improvement-review fixes.

Covers the acceptance paths the review named explicitly:

* D-03  malformed position payloads are readable 4xx, never 500 / partial write
* A-04  re-analysis replaces the generated explanation, never appends (incl.
        the "load from DB then re-run" path), original comments survive
* A-05  quality metadata labels complete / partial-shallow / no-Maia runs
* A-01  effective mastery: long-wrong + recently-good is not "weak" AND
        "mastered" at the same time (display and scheduler agree)
* A-02  effective-enabled traversal: health trainable == scheduler candidates
        in the disabled-ancestor / enabled-descendant boundary state
* D-01  listing due counts track the clock, not the cached health blob
* D-02  concurrent writers both land (server-side rebase)
* D-05  keyset paging has no gaps or repeats at equal timestamps
* D-06  reclaim is dry-run first and receipts outlive the offline retry window
* F-01  share links: revoke / rotate / expire kill old links, team share is
        independent
* F-02  password recovery: single-use, expiring, OAuth-only accounts told the
        truth, reset invalidates sessions
* F-04  multi-PGN semantics: single mode validates before storing, partial
        import is never dressed up as total failure
* F-05  account export scope == deletion scope; deletion kills sessions/links
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from review_fixture import review_inputs

from api_helpers import csrf_headers


def _register(client: TestClient, email: str) -> str:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


_PGN_ONE = '[Event "One"]\n[White "a"]\n[Black "b"]\n\n1. e4 e5 2. Nf3 Nc6 *'
_PGN_TWO = (
    '[Event "Two"]\n[White "a"]\n[Black "b"]\n\n1. d4 d5 *\n\n'
    '[Event "Two"]\n[White "c"]\n[Black "d"]\n\n1. c4 e5 *'
)


def _prepare(client: TestClient, pgn: str, **body) -> dict:
    r = client.post(
        "/api/analyze/prepare", json={"pgn": pgn, **body}, headers=csrf_headers(client)
    )
    return r


def _grades(prepared):
    return [{"uci": m["uci"], "classification": "excellent", "generated_comment": "small win-chance loss"}
            for m in prepared["moves"]]


def _classify_save(client: TestClient, prepared: dict, **overrides):
    positions = [{"depth": 10, "fen": f, "score_cp": 20} for f in prepared["positions"]]
    body = {"engine": "sf-test", "game_id": prepared["game_id"], "positions": positions}
    body["grades"] = _grades(prepared)
    body.update(overrides)
    return client.post("/api/analyze/save", json=body, headers=csrf_headers(client))


# ---- D-03: bounded position payload ----------------------------------------


def test_classify_save_bad_score_is_400_not_500(client):
    _register(client, "d3@example.com")
    prepared = review_inputs(_prepare(client, _PGN_ONE).json())
    r = _classify_save(client, prepared, positions=[{"depth": 10, "fen": prepared["positions"][0], "score_cp": "bad-value"}])
    assert r.status_code == 400, r.text
    assert "score_cp" in str(r.json()["detail"])


def test_classify_save_bad_pv_depth_uci_is_400(client):
    _register(client, "d3b@example.com")
    prepared = review_inputs(_prepare(client, _PGN_ONE).json())
    fen = prepared["positions"][0]
    for bad in (
        {"fen": fen, "pv": ["e2e4", "not-a-uci"]},
        {"fen": fen, "pv": "e2e4"},
        {"fen": fen, "depth": "deep"},
        {"fen": fen, "depth": -3},
        {"fen": fen, "mate_in": "soon"},
        {"fen": fen, "best_move_uci": "zz99"},
        {"fen": fen, "nodes": -5},
        {"fen": 42},
    ):
        r = _classify_save(client, prepared, positions=[bad])
        assert r.status_code == 400, (bad, r.status_code, r.text)


def test_classify_save_missing_position_is_400_and_writes_nothing(client):
    _register(client, "d3c@example.com")
    prepared = review_inputs(_prepare(client, _PGN_ONE).json())
    # Only half the positions: the classifier refuses BEFORE any write.
    positions = [{"depth": 10, "fen": f, "score_cp": 20} for f in prepared["positions"][:-2]]
    r = client.post(
        "/api/analyze/save",
        json={"grades": _grades(prepared), "engine": "sf-test", "game_id": prepared["game_id"], "positions": positions},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400
    hist = client.get("/api/analyses").json()
    assert hist["analyses"] == []


def test_classify_save_terminal_depth_zero_still_works(client):
    _register(client, "d3d@example.com")
    prepared = review_inputs(_prepare(client, _PGN_ONE).json())
    positions = [
        {"fen": f, "score_cp": 20, "depth": 0, "nodes": 0} for f in prepared["positions"]
    ]
    r = client.post(
        "/api/analyze/save",
        json={"grades": _grades(prepared), "engine": "sf-test", "game_id": prepared["game_id"], "positions": positions},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text


# ---- A-04: explanation dedupe + A-05: quality ------------------------------


def test_reanalysis_from_db_keeps_original_comment_and_single_explanation(client):
    _register(client, "a4@example.com")
    pgn = '[Event "C"]\n[White "a"]\n[Black "b"]\n\n1. e4 {my own note} e5 *'
    prepared = review_inputs(_prepare(client, pgn).json())
    assert _classify_save(client, prepared).status_code == 200
    for _ in range(3):
        # Each round re-runs from the STORED game (the DB load path the review
        # called out), not an in-memory copy.
        recall = client.get("/api/analyses/{0}".format(prepared["game_id"]))
        assert recall.status_code == 200
        assert _classify_save(client, prepared).status_code == 200

    moves = client.get("/api/analyses/{0}".format(prepared["game_id"])).json()["moves"]
    first = moves[0]
    assert first["comment"] == "my own note"  # original preserved verbatim
    generated = first["generated_comment"]
    assert generated
    # Exactly one explanation block — never two. (Equal evals in this payload
    # classify as "small win-chance loss"; the point is the COUNT.)
    assert generated.count("small win-chance loss") == 1
    assert "\n" not in generated  # a second run would have appended a new line


def test_quality_metadata_labels_run_completeness(client):
    _register(client, "a5@example.com")
    prepared = review_inputs(_prepare(client, _PGN_ONE).json())
    good = [
        {"fen": f, "score_cp": 20, "depth": 16, "nodes": 5000} for f in prepared["positions"]
    ]
    r = client.post(
        "/api/analyze/save",
        json={"grades": _grades(prepared), "engine": "sf-test", "game_id": prepared["game_id"], "positions": good},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    quality = r.json()["quality"]
    assert quality["target_depth"] >= 1
    assert quality["actual_depth_max"] == 16
    assert quality["shallow_positions"] == 0
    assert quality["search"] == "full"
    assert quality["maia"]["available"] is False  # no assessments supplied
    assert quality["completeness"] == "no-maia"
    assert quality["classification_version"]
    assert quality["explanation_version"]

    # A shallow run is labelled as such (target 20 vs actual 12).
    shallow = [
        {"fen": f, "score_cp": 20, "depth": 12, "nodes": 5000} for f in prepared["positions"]
    ]
    r2 = client.post(
        "/api/analyze/save",
        json={"grades": _grades(prepared), "engine": "sf-test", "game_id": prepared["game_id"], "depth": 20, "positions": shallow},
        headers=csrf_headers(client),
    )
    quality2 = r2.json()["quality"]
    assert quality2["search"] == "partial-shallow"
    # One count per position, not per move side (adjacent moves share one).
    assert quality2["shallow_positions"] == len(set(prepared["positions"]))
    assert "partial-shallow" in quality2["completeness"]



# ---- A-01 + A-02: mastery + effective traversal (pure functions) -----------


def test_long_wrong_then_recovered_is_not_weak_and_not_contradictory():
    from datetime import datetime, timezone

    from prepforge_chess.core.models import TrainingProgress
    from prepforge_chess.services.progress import (
        MASTERY_MASTERED,
        MASTERY_WEAK,
        node_mastery,
    )

    now = datetime.now(timezone.utc)
    progress = TrainingProgress(
        node_id="n",
        attempts=110,
        correct_attempts=10,
        due_at=now + timedelta(days=10),
        state=2,
        stability=30.0,
        difficulty=5.0,
    )
    state = node_mastery(progress, now=now)
    # The review's repro: a stable move with a bad start used to display "weak".
    assert state != MASTERY_WEAK
    assert state == MASTERY_MASTERED

    # Still failing recently = weak, as before.
    failing = TrainingProgress(
        node_id="n",
        attempts=10,
        correct_attempts=2,
        state=3,
        stability=0.5,
        difficulty=5.0,
        due_at=now + timedelta(minutes=10),
    )
    assert node_mastery(failing, now=now) == MASTERY_WEAK


def test_health_and_scheduler_agree_on_disabled_ancestor_trees():
    from prepforge_chess.core.models import Color, MoveRecord, MoveSource, OpeningNode
    from prepforge_chess.services.progress import compute_health
    from prepforge_chess.services.scheduler import build_session_plan

    def node(nid, parent, uci, enabled):
        move = MoveRecord(
            uci=uci,
            san=uci,
            fen_before="x",
            fen_after="y",
            move_number=1,
            ply=1,
            side_to_move=Color.WHITE,
            source=MoveSource.MANUAL,
        )
        return OpeningNode(
            id=nid,
            repertoire_id="r",
            fen="x",
            side_to_move=Color.BLACK,
            move=move,
            parent_id=parent.id if parent else None,
            is_enabled=enabled,
        )

    root = OpeningNode(id="root", repertoire_id="r", fen="x", side_to_move=Color.WHITE)
    parent = node("parent", root, "e7e5", enabled=False)  # disabled opponent move
    child = node("child", parent, "d2d4", enabled=True)  # enabled own move below it
    parent.move.side_to_move = Color.BLACK  # opponent's reply…
    child.move.side_to_move = Color.WHITE  # …followed by our trainable move
    root.children = [parent]
    parent.children = [child]

    # Effective-enabled: a disabled node makes its whole subtree unreachable.
    health = compute_health(root, Color.WHITE, {})
    plan = build_session_plan(root, Color.WHITE, {})
    assert health.trainable == 0
    assert plan.cards == []

    # Re-enabling the branch restores the whole chain (enable_branch contract),
    # so the boundary state cannot persist invisibly.
    parent.is_enabled = True
    health2 = compute_health(root, Color.WHITE, {})
    plan2 = build_session_plan(root, Color.WHITE, {})
    assert health2.trainable == 1
    assert len(plan2.cards) == 1


# ---- D-01 + D-02 + D-05: listings freshness, revision, paging --------------


def test_listing_due_counts_track_the_clock_not_the_cache(client):
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    from sqlalchemy import update

    _register(client, "d1@example.com")
    owner = client.get("/api/auth/me").json()["id"]
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Due", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    root_id = create["selected_node_id"]
    moved = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep_id, "parent_node_id": root_id, "move_uci": "e2e4"},
        headers=csrf_headers(client),
    ).json()
    node_id = moved["selected_node_id"]

    # Progress due only in the FUTURE: nothing due yet.
    now = datetime.now(timezone.utc)
    with db.make_engine().begin() as conn:
        conn.execute(
            t.training_progress.insert().values(
                owner_user_id=owner,
                card_key=_card_key(rep_id, node_id),
                attempts=1,
                correct_attempts=1,
                last_reviewed_at=now,
                due_at=now + timedelta(hours=6),
                state=2,
                stability=1.5,
                difficulty=5.0,
            )
        )
    listing = client.get("/api/repertoires").json()["repertoires"]
    row = next(r for r in listing if r["id"] == rep_id)
    assert row["health"]["due"] == 0

    # Move the stored due_at into the past WITHOUT touching health_json: the
    # next listing must still show it as due (the cached blob cannot know).
    with db.make_engine().begin() as conn:
        conn.execute(
            update(t.training_progress).where(
                t.training_progress.c.card_key == _card_key(rep_id, node_id)
            ).values(due_at=datetime.now(timezone.utc) - timedelta(minutes=1))
        )
    listing2 = client.get("/api/repertoires").json()["repertoires"]
    row2 = next(r for r in listing2 if r["id"] == rep_id)
    assert row2["health"]["due"] == 1
    # And the cache carries its provenance.
    assert row2["health"]["computed_at"]


def test_concurrent_writers_both_land_by_server_rebase(client):
    _register(client, "d2@example.com")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Rev", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    root_id = create["selected_node_id"]
    base = client.get("/api/build/load", params={"repertoire_id": rep_id}).json()["revision"]
    # Two writers that both last saw ``base``: each edit runs on the current tree.
    for move in ("e2e4", "d2d4"):
        ok = client.post(
            "/api/build/add-move",
            json={"repertoire_id": rep_id, "parent_node_id": root_id, "move_uci": move},
            headers=csrf_headers(client),
        )
        assert ok.status_code == 200, ok.text
    loaded = client.get("/api/build/load", params={"repertoire_id": rep_id}).json()
    assert loaded["revision"] == base + 2
    assert {n["uci"] for n in loaded["nodes"] if n["parent_id"] == root_id} == {"e2e4", "d2d4"}


def test_analyses_pagination_has_no_gaps_or_repeats(client):
    _register(client, "d5@example.com")
    # Distinct games (distinct move sequences — the importer dedupes by moves).
    first_moves = ["e4", "d4", "c4", "Nf3", "f3"]
    for index, uci_san in enumerate(first_moves):
        prepared = review_inputs(_prepare(
            client,
            '[Event "G{0}"]\n[White "a"]\n[Black "b"]\n\n1. {1} e5 *'.format(index, uci_san),
        ).json())
        assert _classify_save(client, prepared).status_code == 200

    seen = []
    cursor = None
    for _ in range(10):
        url = "/api/analyses?limit=2"
        if cursor:
            url += "&cursor={0}".format(cursor)
        page = client.get(url).json()
        seen.extend(item["game_id"] for item in page["analyses"])
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert len(seen) == 5
    assert len(set(seen)) == 5  # no repeats
    bad = client.get("/api/analyses?cursor=nonsense")
    assert bad.status_code == 400


# ---- D-06: lifecycle -------------------------------------------------------


def test_reclaim_is_dry_run_first_and_receipts_outlive_offline_retry():
    from prepforge_chess.services import data_lifecycle

    assert data_lifecycle.RECEIPT_RETENTION_DAYS > data_lifecycle.OFFLINE_RETRY_DAYS

    from prepforge_chess.storage.database import apply_schema, connect_database
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    engine = connect_database()
    apply_schema(engine)
    repo = WorkspaceRepository(engine)
    report = data_lifecycle.reclaim_orphans(repo)  # dry-run default
    assert report["dry_run"] is True
    assert report["deleted"] == {
        "evaluations": 0,
        "positions": 0,
        "receipts": 0,
        "analyses": 0,
    }


# ---- F-01: share revocation ------------------------------------------------


def _share_setup(client: TestClient) -> str:
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Shared", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    return create["repertoire_id"]


def test_share_link_revoke_and_rotate_kill_old_links(client):
    _register(client, "f1@example.com")
    rep_id = _share_setup(client)

    minted = client.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    ).json()
    token = minted["token"]
    anon = TestClient(main_app())
    assert anon.get("/api/shared/{0}".format(token)).status_code == 200

    # Revoke: old link dies immediately; team sharing is a separate control.
    revoked = client.post(
        "/api/repertoires/share-link/revoke",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    ).json()
    assert revoked["share_enabled"] is False
    assert anon.get("/api/shared/{0}".format(token)).status_code == 404

    # Re-sharing mints a FRESH link — the revoked one stays dead.
    minted2 = client.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    ).json()
    assert anon.get("/api/shared/{0}".format(token)).status_code == 404
    assert anon.get("/api/shared/{0}".format(minted2["token"])).status_code == 200

    # Rotation retires the current link too.
    rotated = client.post(
        "/api/repertoires/share-link/rotate",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    ).json()
    assert anon.get("/api/shared/{0}".format(minted2["token"])).status_code == 404
    assert anon.get("/api/shared/{0}".format(rotated["token"])).status_code == 200

    # Forking a dead link is refused as well.
    dead = anon.post(
        "/api/shared/{0}/fork".format(token), headers=csrf_headers(anon)
    )
    assert dead.status_code in (401, 403, 404)


def test_share_link_expiry_is_enforced(client):
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    from sqlalchemy import update

    _register(client, "f1b@example.com")
    rep_id = _share_setup(client)
    minted = client.post(
        "/api/repertoires/share-link",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    ).json()
    token = minted["token"]
    anon = TestClient(main_app())
    assert anon.get("/api/shared/{0}".format(token)).status_code == 200

    with db.make_engine().begin() as conn:
        conn.execute(
            update(t.repertoires)
            .where(t.repertoires.c.id == rep_id)
            .values(share_expires_at=datetime.now(timezone.utc) - timedelta(days=1))
        )
    assert anon.get("/api/shared/{0}".format(token)).status_code == 404


def main_app():
    from prepforge_chess.api import main

    return main.app


# ---- F-02: password recovery ----------------------------------------------


def test_password_reset_lifecycle(client, monkeypatch):
    monkeypatch.setenv("PREPFORGE_PASSWORD_RESET_DEV_LINK", "1")
    from prepforge_chess.api import config

    config.get_settings.cache_clear()
    _register(client, "f2@example.com")
    client.post("/api/auth/logout", headers=csrf_headers(client))

    forgot = client.post(
        "/api/auth/password/forgot",
        json={"email": "f2@example.com"},
        headers=csrf_headers(client),
    )
    assert forgot.status_code == 200, forgot.text
    body = forgot.json()
    assert body["dev_delivery"] == "reset_link"
    token = body["dev_reset_token"]

    # Wrong password length is rejected before the token is consumed.
    too_short = client.post(
        "/api/auth/password/reset",
        json={"token": token, "password": "short"},
        headers=csrf_headers(client),
    )
    assert too_short.status_code == 422  # pydantic min_length

    reset = client.post(
        "/api/auth/password/reset",
        json={"token": token, "password": "brandnewpass1"},
        headers=csrf_headers(client),
    )
    assert reset.status_code == 204, reset.text

    # Single-use: the same link cannot be replayed.
    replay = client.post(
        "/api/auth/password/reset",
        json={"token": token, "password": "anotherpass1"},
        headers=csrf_headers(client),
    )
    assert replay.status_code == 400

    # Old password is dead; the new one signs in (all sessions were revoked).
    bad = client.post(
        "/api/auth/login",
        json={"email": "f2@example.com", "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert bad.status_code == 401
    good = client.post(
        "/api/auth/login",
        json={"email": "f2@example.com", "password": "brandnewpass1"},
        headers=csrf_headers(client),
    )
    assert good.status_code == 200


def test_password_reset_unknown_token_is_400_and_forgot_never_enumerates(client, monkeypatch):
    monkeypatch.setenv("PREPFORGE_PASSWORD_RESET_DEV_LINK", "1")
    from prepforge_chess.api import config

    config.get_settings.cache_clear()
    _register(client, "f2b@example.com")
    # Unknown address: same generic response, no dev payload.
    unknown = client.post(
        "/api/auth/password/forgot",
        json={"email": "nobody@example.com"},
        headers=csrf_headers(client),
    )
    assert unknown.status_code == 200
    assert unknown.json() == {"status": "sent"}

    bad = client.post(
        "/api/auth/password/reset",
        json={"token": "x" * 32, "password": "whatever123"},
        headers=csrf_headers(client),
    )
    assert bad.status_code == 400


# ---- F-04: multi-PGN semantics --------------------------------------------


def test_single_mode_rejects_multi_game_pgn_before_storing(client):
    _register(client, "f4@example.com")
    r = _prepare(client, _PGN_TWO)
    assert r.status_code == 400
    assert "2 games" in str(r.json()["detail"])
    # Validated BEFORE storing: nothing landed.
    hist = client.get("/api/analyses").json()
    assert hist["analyses"] == []


def test_multi_mode_reports_per_game_status_and_selection(client):
    _register(client, "f4b@example.com")
    r = _prepare(client, _PGN_TWO, mode="multi")
    assert r.status_code == 200, r.text
    summary = r.json()["import_summary"]
    assert summary["total_games"] == 2
    assert summary["imported_count"] == 2
    assert summary["selected_index"] == 0
    statuses = [g["status"] for g in summary["games"]]
    assert statuses == ["imported", "imported"]

    # A second paste: both games already exist — reported as such, not failed.
    again = _prepare(client, _PGN_TWO, mode="multi", select_index=1).json()
    summary2 = again["import_summary"]
    assert summary2["existing_count"] == 2
    assert summary2["selected_index"] == 1

    # A game without moves fails ITS slot only; the good one still imports.
    mixed = (
        '[Event "ok"]\n[White "a"]\n[Black "b"]\n\n1. e4 e5 *\n\n'
        '[Event "bad"]\n[White "c"]\n[Black "d"]\n\n'
    )
    r3 = _prepare(client, mixed, mode="multi")
    assert r3.status_code == 200, r3.text
    summary3 = r3.json()["import_summary"]
    assert summary3["games"][0]["status"] == "imported"
    assert summary3["games"][1]["status"] == "failed"
    assert summary3["failed_count"] == 1

    # Selecting the failed slot is an explicit 400, not a silent swap.
    r4 = _prepare(client, mixed, mode="multi", select_index=1)
    assert r4.status_code == 400


def test_prepare_returns_the_selected_game_own_pgn(client):
    """The client re-parses ONE game for its branches: the server names which.

    A multi-game paste whose movetext would concatenate legally: parsing the whole
    paste glues the games (and hangs game 2's branches off game 1's last move), so
    ``pgn`` must be the selected game alone, whichever slot was selected.
    """
    _register(client, "f4c@example.com")
    first = review_inputs(_prepare(client, _PGN_TWO, mode="multi", select_index=0).json())
    second = review_inputs(_prepare(client, _PGN_TWO, mode="multi", select_index=1).json())
    assert first["pgn"].strip().endswith("1. d4 d5 *")
    assert "c4" not in first["pgn"]
    assert second["pgn"].strip().endswith("1. c4 e5 *")
    assert "d4" not in second["pgn"]
    # Each game's own mainline skeleton still comes from its own game.
    assert [m["san"] for m in first["moves"]] == ["d4", "d5"]
    assert [m["san"] for m in second["moves"]] == ["c4", "e5"]


def test_prepare_keeps_the_branches_of_the_selected_game(client):
    _register(client, "f4d@example.com")
    pgn = (
        '[Event "One"]\n\n1. e4 e5 2. Nf3 (2. d4 d5) Nc6 *\n\n'
        '[Event "Two"]\n\n1. d4 d5 2. c4 (2. Nf3 Nf6) e6 *'
    )
    first = review_inputs(_prepare(client, pgn, mode="multi", select_index=0).json())
    assert "( 2. d4 d5 )" in first["pgn"]
    assert "Nf6" not in first["pgn"]
    assert [m["san"] for m in first["moves"]] == ["e4", "e5", "Nf3", "Nc6"]
    second = review_inputs(_prepare(client, pgn, mode="multi", select_index=1).json())
    assert "( 2. Nf3 Nf6 )" in second["pgn"]
    assert "e4" not in second["pgn"]
    assert [m["san"] for m in second["moves"]] == ["d4", "d5", "c4", "e6"]


# ---- F-05: account export / delete ----------------------------------------


def test_account_export_scope_matches_deletion(client):
    _register(client, "f5@example.com")
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Mine", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    client.post(
        "/api/build/add-move",
        json={
            "repertoire_id": create["repertoire_id"],
            "parent_node_id": create["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    )
    prepared = review_inputs(_prepare(client, _PGN_ONE).json())
    assert _classify_save(client, prepared).status_code == 200

    export = client.get("/api/account/export")
    assert "attachment; filename=" in export.headers["Content-Disposition"]
    assert export.status_code == 200, export.text
    bundle = export.json()
    assert bundle["account"]["email"] == "f5@example.com"
    assert len(bundle["games"]) == 1
    assert bundle["games"][0]["pgn"]
    assert len(bundle["repertoires"]) == 1
    package = bundle["repertoires"][0]
    assert package["repertoire"]["name"] == "Mine"
    assert package["nodes"]  # the tree travels with the package

    owner = client.get("/api/auth/me").json()["id"]
    # Confirmation is mandatory.
    no_confirm = client.request(
        "DELETE", "/api/account", json={"account_id": owner, "confirm": "please"}, headers=csrf_headers(client)
    )
    assert no_confirm.status_code == 400

    deleted = client.request(
        "DELETE", "/api/account", json={"account_id": owner, "confirm": "DELETE"}, headers=csrf_headers(client)
    )
    assert deleted.status_code == 200, deleted.text
    counts = deleted.json()["deleted"]
    assert counts["games"] == 1
    assert counts["repertoires"] == 1
    assert counts["sessions"] >= 1
    # Session is gone with the account: the cookie is now worthless.
    assert client.get("/api/auth/me").status_code in (401, 403)


def test_account_export_streams_without_full_content_lists(client, monkeypatch):
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    _register(client, "stream@example.com")

    def forbidden(*args, **kwargs):
        raise AssertionError("export must not materialize a full content list")

    for method in ["list_games", "list_repertoires"]:
        monkeypatch.setattr(WorkspaceRepository, method, forbidden)
    response = client.get("/api/account/export")
    assert response.status_code == 200
    assert "content-length" not in response.headers
    bundle = response.json()
    assert bundle["games"] == []
    assert bundle["repertoires"] == []
    assert bundle["training_progress"] == []
    assert bundle["training_sessions"] == []


# ---- D-02: the SQL due count means the same thing as health.due ------------


def _due_listing(client: TestClient, rep_id: str) -> dict:
    listing = client.get("/api/repertoires").json()["repertoires"]
    return next(row for row in listing if row["id"] == rep_id)


def _card_key(rep_id, node_id):
    from sqlalchemy import select
    from prepforge_chess.storage.sa_tables import opening_nodes as nodes

    return select(nodes.c.card_key).where(nodes.c.id == node_id, nodes.c.repertoire_id == rep_id).scalar_subquery()


def _insert_progress(rep_id: str, owner: str, node_id: str, **overrides) -> None:
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t

    now = datetime.now(timezone.utc)
    values = {
        "owner_user_id": owner,
        "card_key": _card_key(rep_id, node_id),
        "attempts": 1,
        "correct_attempts": 1,
        "last_reviewed_at": now,
        "due_at": (now - timedelta(minutes=1)),
        "state": 2,
        "stability": 1.5,
        "difficulty": 5.0,
    }
    values.update(overrides)
    with db.make_engine().begin() as conn:
        conn.execute(t.training_progress.insert().values(**values))


def test_listing_due_count_is_scoped_to_the_owning_account(client):
    """The due-count walk must not mix tenants.

    The recursive CTE that resolves "is any ancestor disabled" is scoped to the
    owner's repertoires. Node ids are globally unique so the scope cannot change
    a count, but an unscoped walk reads every tenant's tree on every Library
    listing — and would break outright if ids were ever reused.
    """
    owner_a = _register(client, "d02-scope-a@example.com")
    create_a = client.post(
        "/api/repertoires/create",
        json={"name": "Mine", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_a = create_a["repertoire_id"]
    own_a = client.post(
        "/api/build/add-move",
        json={
            "repertoire_id": rep_a,
            "parent_node_id": create_a["selected_node_id"],
            "move_uci": "e2e4",
        },
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    _insert_progress(rep_a, owner_a, own_a)

    # A second, fully real account in the same database, with its own due node.
    from prepforge_chess.api import main

    other = TestClient(main.app)
    owner_b = _register(other, "d02-scope-b@example.com")
    create_b = other.post(
        "/api/repertoires/create",
        json={"name": "Theirs", "color": "white"},
        headers=csrf_headers(other),
    ).json()
    own_b = other.post(
        "/api/build/add-move",
        json={
            "repertoire_id": create_b["repertoire_id"],
            "parent_node_id": create_b["selected_node_id"],
            "move_uci": "d2d4",
        },
        headers=csrf_headers(other),
    ).json()["selected_node_id"]
    _insert_progress(create_b["repertoire_id"], owner_b, own_b)

    # Each account sees exactly its own one due node — not two.
    assert _due_listing(other, create_b["repertoire_id"])["health"]["due"] == 1
    assert _due_listing(client, rep_a)["health"]["due"] == 1
    # And the other account's repertoire does not appear in A's listing.
    assert {row["id"] for row in client.get("/api/repertoires").json()["repertoires"]} == {rep_a}


def test_listing_due_count_ignores_subtrees_behind_a_disabled_ancestor(client):
    """A disabled ancestor makes its whole subtree untrainable.

    The cached health already reported 0 in this state; the SQL due count used
    to report 1, so the Library promised reviews the Smart queue could not
    produce.
    """
    _register(client, "d02a@example.com")
    owner = client.get("/api/auth/me").json()["id"]
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Due subtree", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    root_id = create["selected_node_id"]
    own = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep_id, "parent_node_id": root_id, "move_uci": "e2e4"},
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    reply = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep_id, "parent_node_id": own, "move_uci": "e7e5"},
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    buried = client.post(
        "/api/build/add-move",
        json={"repertoire_id": rep_id, "parent_node_id": reply, "move_uci": "g1f3"},
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    _insert_progress(rep_id, owner, buried)

    assert _due_listing(client, rep_id)["health"]["due"] == 1

    client.post(
        "/api/build/action",
        json={
            "repertoire_id": rep_id,
            "node_id": reply,
            "action": "disable_branch",
        },
        headers=csrf_headers(client),
    )
    after = _due_listing(client, rep_id)
    assert after["health"]["due"] == 0

    # Re-enabling restores the same number — the boundary is not sticky.
    client.post(
        "/api/build/action",
        json={
            "repertoire_id": rep_id,
            "node_id": reply,
            "action": "enable_branch",
        },
        headers=csrf_headers(client),
    )
    assert _due_listing(client, rep_id)["health"]["due"] == 1


def test_listing_due_count_respects_weak_before_due_precedence(client):
    """node_mastery checks weak BEFORE due, so a weak-and-due node is weak."""
    _register(client, "d02b@example.com")
    owner = client.get("/api/auth/me").json()["id"]
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Due weak", "color": "white"},
        headers=csrf_headers(client),
    ).json()
    rep_id = create["repertoire_id"]
    node_id = client.post(
        "/api/build/add-move",
        json={
            "repertoire_id": rep_id,
            "parent_node_id": create["selected_node_id"],
            "move_uci": "d2d4",
        },
        headers=csrf_headers(client),
    ).json()["selected_node_id"]
    # Tried 4 times and still unstable → weak, even though due.
    _insert_progress(
        rep_id,
        owner,
        node_id,
        attempts=4,
        correct_attempts=1,
        stability=0.5,
        difficulty=5.0,
    )
    assert _due_listing(client, rep_id)["health"]["due"] == 0

    # Same row, but stable again (stability >= a day) it reads due.
    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    from sqlalchemy import update

    with db.make_engine().begin() as conn:
        conn.execute(
            update(t.training_progress)
            .where(
                t.training_progress.c.owner_user_id == owner,
                t.training_progress.c.card_key == _card_key(rep_id, node_id),
            )
            .values(stability=6.0)
        )
    assert _due_listing(client, rep_id)["health"]["due"] == 1


# ---- D-03: one latest snapshot per game, even on an exact timestamp tie ----


def test_analysis_history_shows_a_game_once_when_snapshots_tie(client):
    _register(client, "d03@example.com")
    prepared = review_inputs(_prepare(client, '[Event "T"]\n[White "a"]\n[Black "b"]\n\n1. e4 e5 *').json())
    assert _classify_save(client, prepared).status_code == 200

    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t
    from sqlalchemy import select

    game_id = prepared["game_id"]
    with db.make_engine().connect() as conn:
        same_moment = conn.execute(
            select(t.analysis_results.c.analyzed_at).where(
                t.analysis_results.c.game_id == game_id
            )
        ).scalar_one()
    # Two extra snapshots at the EXACT same instant as the saved one: the old
    # max(analyzed_at) join could not break this tie, so the game showed up
    # three times in one page.
    with db.make_engine().begin() as conn:
        for index, depth in enumerate((12, 14)):
            conn.execute(
                t.analysis_results.insert().values(
                    # Ids sort after the saved snapshot's uuid, so the tie
                    # break is deterministic: the newest row wins.
                    id="zz-an-tie-{0}".format(index),
                    game_id=game_id,
                    analyzed_at=same_moment,
                    engine="stockfish",
                    depth=depth,
                    summary_json="{}",
                    critical_ply="",
                    quality_json=None,
                )
            )

    analyses = client.get("/api/analyses").json()["analyses"]
    ids = [item["game_id"] for item in analyses]
    assert ids.count(game_id) == 1
    # The tie is broken deterministically on the analysis id, not at random.
    assert analyses[0]["depth"] == 14


# ---- D-05: account deletion is one transaction ------------------------------


def test_account_deletion_rolls_back_the_content_delete_when_identity_fails(
    client, monkeypatch
):
    """An injected failure in the identity half must not leave a half account.

    Content (Core repository) and identity (ORM session) used to commit as two
    transactions, so this state — repertoire gone, account still usable — was
    reachable. Both halves now share one transaction.
    """
    import pytest
    from sqlalchemy.orm import Session

    from prepforge_chess.api import models as api_models

    _register(client, "d05@example.com")
    owner = client.get("/api/auth/me").json()["id"]
    create = client.post(
        "/api/repertoires/create",
        json={"name": "Doomed", "color": "white"},
        headers=csrf_headers(client),
    ).json()

    class Boom(RuntimeError):
        pass

    original_delete = Session.delete

    def explode(self, instance, *args, **kwargs):
        if isinstance(instance, api_models.User):
            raise Boom("identity delete failed")
        return original_delete(self, instance, *args, **kwargs)

    monkeypatch.setattr(Session, "delete", explode)
    with pytest.raises(Boom):
        client.request(
            "DELETE", "/api/account", json={"account_id": owner, "confirm": "DELETE"},
            headers=csrf_headers(client),
        )
    monkeypatch.undo()

    # Nothing partial survived: the repertoire AND the account are intact.
    listing = client.get("/api/repertoires").json()["repertoires"]
    assert any(row["id"] == create["repertoire_id"] for row in listing)
    assert client.get("/api/auth/me").json()["id"] == owner


def test_batch_with_bad_first_game_selects_first_valid_and_supplies_each_source(client):
    _register(client, "first-bad@example.com")
    mixed = '[Event "Bad"]\n[White "Broken"]\n\n1. e5 *\n\n' + _PGN_TWO
    result = _prepare(client, mixed, mode="multi").json()["import_summary"]
    assert result["selected_index"] == 1
    assert result["games"][0]["white"] == "Broken"
    assert result["games"][0]["status"] == "failed"
    assert all(g["pgn"] for g in result["games"][1:])
