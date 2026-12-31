"""Training a repertoire someone shared with you.

Any role (view / copy / edit) may drill a shared repertoire. The trainee's
sessions and progress are their own: the owner's progress is never read, written
or shown to them, and their training never touches the owner's. Revoking the
share ends the trainee's sessions on it.
"""
from __future__ import annotations

import uuid

import pytest

import test_repertoire_access as access
from test_repertoire_access import _post


def _answered_now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat()

world = access.world  # the sharing fixture: an owner and one account per role


def _train_it(client, rep):
    assert _post(client, "/api/repertoires/set-active", {"repertoire_id": rep, "active": True}).status_code == 200


def _smart_start(client, rep, **extra):
    return _post(client, "/api/train/smart/start", {"repertoire_id": rep, "seed": 5, **extra})


def _sync_correct(client, start):
    target = start["cards"][0]["targets"][0]
    return _post(client, "/api/train/smart/sync", {
        "session_id": start["session_id"],
        "session_generation": start["session_generation"],
        "attempts": [{"node_id": target["node_id"], "correct": True, "answered_at": _answered_now(), "attempt_uuid": uuid.uuid4().hex}],
        "card_index": 1,
    })


@pytest.mark.parametrize("who", ["view", "copy", "edit"])
def test_every_role_can_train_a_shared_repertoire(world, who):
    rep, c = world["rep"], world["c"]
    start = _smart_start(c[who], rep)
    assert start.status_code == 200, start.text
    body = start.json()
    assert body["repertoire_id"] == rep
    assert body["cards"][0]["targets"][0]["uci"] == "e2e4"
    # Rehearsal too.
    assert _smart_start(c[who], rep, rehearse=True).status_code == 200


def test_outsiders_cannot_train_it(world):
    rep, c = world["rep"], world["c"]
    assert _smart_start(c["outsider"], rep).status_code == 404
    assert _smart_start(c["outsider"], rep, rehearse=True).status_code == 404
    assert c["outsider"].get(f"/api/train/smart/summary?repertoire_id={rep}").status_code == 404


def test_a_trainees_progress_is_their_own(world):
    rep, c = world["rep"], world["c"]
    owner_before = c["owner"].get(f"/api/train/mastery?repertoire_id={rep}").json()["mastery"]
    owner_badge = next(r for r in c["owner"].get("/api/repertoires").json()["repertoires"] if r["id"] == rep)["health"]

    trainee = _smart_start(c["view"], rep).json()
    # A fresh trainee starts from nothing, whatever the owner has done.
    assert trainee["health"]["untrained"] == trainee["health"]["trainable"] == 1
    assert _sync_correct(c["view"], trainee).json()["synced"] == 1

    mine = c["view"].get(f"/api/train/smart/summary?repertoire_id={rep}").json()
    assert mine["health"]["untrained"] == 0
    # The owner's mastery, Library badge and summary are untouched.
    assert c["owner"].get(f"/api/train/mastery?repertoire_id={rep}").json()["mastery"] == owner_before
    badge = next(r for r in c["owner"].get("/api/repertoires").json()["repertoires"] if r["id"] == rep)["health"]
    assert badge == owner_badge
    assert c["owner"].get(f"/api/train/smart/summary?repertoire_id={rep}").json()["health"]["untrained"] == 1
    # And the trainee never reads the owner's training state.
    assert c["view"].get(f"/api/train/mastery?repertoire_id={rep}").status_code == 403


def test_owner_progress_never_reaches_the_trainee(world):
    rep, c = world["rep"], world["c"]
    owner = _smart_start(c["owner"], rep).json()
    assert _sync_correct(c["owner"], owner).json()["synced"] == 1
    trainee = _smart_start(c["copy"], rep).json()
    assert trainee["health"]["untrained"] == 1
    assert trainee["cards"][0]["kind"] == "new"


def test_sessions_are_per_user(world):
    rep, c = world["rep"], world["c"]
    owner = _smart_start(c["owner"], rep).json()
    trainee = _smart_start(c["edit"], rep).json()
    assert owner["session_id"] != trainee["session_id"]
    # Neither may drive the other's session.
    assert _sync_correct(c["edit"], owner).status_code == 404
    assert _sync_correct(c["owner"], trainee).status_code == 404


def test_revoking_the_share_ends_training(world):
    rep, c, ids = world["rep"], world["c"], world["ids"]
    trainee = _smart_start(c["view"], rep).json()
    r = _post(c["owner"], "/api/repertoires/access/revoke", {"repertoire_id": rep, "user_id": ids["view"]})
    assert r.status_code == 200
    assert _sync_correct(c["view"], trainee).status_code == 404
    assert _smart_start(c["view"], rep).status_code == 404


def test_the_mixed_queue_includes_the_shared_repertoires_you_train(world):
    rep, c, ids = world["rep"], world["c"], world["ids"]
    assert _post(c["view"], "/api/train/smart/start", {"mixed": True}).status_code == 400
    _train_it(c["view"], rep)
    # The viewer owns nothing: All repertoires is the shared one, on their own progress.
    mixed = _post(c["view"], "/api/train/smart/start", {"mixed": True})
    assert mixed.status_code == 200, mixed.text
    body = mixed.json()
    assert body["mixed"] is True and body["scope"] == "all"
    assert {card["repertoire_id"] for card in body["cards"]} == {rep}
    assert body["health"]["untrained"] == body["health"]["trainable"] == 1
    owner_badge = next(r for r in c["owner"].get("/api/repertoires").json()["repertoires"] if r["id"] == rep)["health"]
    sync = _sync_correct(c["view"], body)
    assert sync.status_code == 200, sync.text
    summary = c["view"].get("/api/train/smart/summary?mixed=true&preview=true").json()
    assert summary["health"]["trainable"] == 1
    # The trainee's run never rewrites the owner's Library badge.
    after = next(r for r in c["owner"].get("/api/repertoires").json()["repertoires"] if r["id"] == rep)["health"]
    assert after == owner_badge
    # Revoked: the share leaves All repertoires.
    _post(c["owner"], "/api/repertoires/access/revoke", {"repertoire_id": rep, "user_id": ids["view"]})
    gone = _post(c["view"], "/api/train/smart/start", {"mixed": True, "fresh": True})
    assert gone.status_code == 400


def test_deleting_the_shared_repertoire_counts_the_trainees_sessions_for_them(world):
    rep, c = world["rep"], world["c"]
    _smart_start(c["view"], rep)
    before = c["view"].get("/api/dashboard").json()["training_sessions"]
    assert before == 1
    assert _post(c["owner"], "/api/repertoires/delete", {"repertoire_id": rep}).status_code == 200
    assert c["view"].get("/api/dashboard").json()["training_sessions"] == 1
    assert c["owner"].get("/api/dashboard").json()["training_sessions"] == 0


def test_book_and_recall_misses_follow_training_access(world):
    rep, c, ids = world["rep"], world["c"], world["ids"]
    client = c["view"]
    _train_it(client, rep)
    book = client.get("/api/analyze/book")
    assert [r["id"] for r in book.json()["repertoires"]] == [rep]
    assert c["outsider"].get("/api/analyze/book").json()["repertoires"] == []
    node = book.json()["repertoires"][0]["nodes"][1]["id"]
    miss = {"repertoire_id": rep, "node_id": node}
    before = c["owner"].get(f"/api/train/mastery?repertoire_id={rep}").json()
    assert _post(client, "/api/train/record-miss", miss).status_code == 200
    assert c["owner"].get(f"/api/train/mastery?repertoire_id={rep}").json() == before
    assert _post(c["owner"], "/api/repertoires/access/revoke",
                 {"repertoire_id": rep, "user_id": ids["view"]}).status_code == 200
    after = client.get("/api/analyze/book", headers={"If-None-Match": book.headers["etag"]})
    assert after.json()["repertoires"] == []
    assert _post(client, "/api/train/record-miss", miss).status_code == 404
