"""A guest keeps work on the server without an email, and keeps it on signing up."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from api_helpers import csrf_headers
from test_api_analyze import _classify_save, _prepare
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from prepforge_chess.api.config import get_settings
from prepforge_chess.api.db import get_engine
from prepforge_chess.api.models import AuthSession, User
from prepforge_chess.storage import sa_tables as t

PGN = '[White "a"]\n[Black "b"]\n[Result "*"]\n\n1. {0} *\n'


def post(client, path, body=None):
    return client.post(path, json=body or {}, headers=csrf_headers(client))


def start(client):
    r = post(client, "/api/auth/guest")
    assert r.status_code == 201, r.text
    return r.json()


def add_repertoire(client, name="Mine", moves="e4 e5 2. Nf3"):
    r = post(client, "/api/repertoires/import-pgn", {"name": name, "color": "white", "pgn": PGN.format(moves)})
    assert r.status_code == 200, r.text


def names(client):
    return sorted(r["name"] for r in client.get("/api/repertoires").json()["repertoires"])


def users():
    with Session(get_engine()) as db:
        return db.scalar(select(func.count()).select_from(User))


def test_guest_starts_once_and_can_save(client):
    me = start(client)
    assert me["email"] is None
    assert start(client)["id"] == me["id"]
    add_repertoire(client)
    assert names(client) == ["Mine"]
    assert client.get("/api/auth/me").json()["id"] == me["id"]


def test_registering_keeps_the_guest(client):
    guest = start(client)
    add_repertoire(client)
    r = post(client, "/api/auth/register", {"email": "new@example.com", "password": "longpassword1"})
    assert r.status_code == 201, r.text
    assert (r.json()["id"], r.json()["email"]) == (guest["id"], "new@example.com")
    assert names(client) == ["Mine"]
    assert users() == 1


def test_a_taken_email_leaves_the_guest_alone(client):
    post(client, "/api/auth/register", {"email": "taken@example.com", "password": "longpassword1"})
    post(client, "/api/auth/logout")
    start(client)
    add_repertoire(client)
    r = post(client, "/api/auth/register", {"email": "taken@example.com", "password": "longpassword1"})
    assert r.status_code == 409
    assert client.get("/api/auth/me").json()["email"] is None
    assert names(client) == ["Mine"]


def test_signing_in_brings_the_guests_work_along(client):
    body = {"email": "old@example.com", "password": "longpassword1"}
    owner = post(client, "/api/auth/register", body).json()["id"]
    add_repertoire(client, "Old")
    post(client, "/api/auth/logout")
    guest = start(client)["id"]
    add_repertoire(client, "New")
    now = datetime.now(timezone.utc)
    card = {"attempts": 1, "correct_attempts": 1, "last_reviewed_at": now}
    with get_engine().begin() as conn:
        for user, key, attempts in ((owner, "both", 7), (guest, "both", 1), (guest, "only", 1)):
            conn.execute(t.training_progress.insert().values(
                **{**card, "attempts": attempts}, owner_user_id=user, card_key=key))
    assert post(client, "/api/auth/login", {**body, "password": "wrong"}).status_code == 401
    assert names(client) == ["New"]
    assert post(client, "/api/auth/login", body).status_code == 200
    assert names(client) == ["New", "Old"]
    assert users() == 1
    with get_engine().connect() as conn:
        rows = conn.execute(select(t.training_progress.c.card_key, t.training_progress.c.attempts)
                            .where(t.training_progress.c.owner_user_id == owner)).all()
    assert sorted(rows) == [("both", 7), ("only", 1)]


def test_guest_merge_keeps_two_games_with_the_same_moves_and_deduplicates_reimports(client):
    login = {"email": "archive@example.com", "password": "longpassword1"}
    post(client, "/api/auth/register", login)

    def review(player):
        prepared = _prepare(client, PGN.format("e4 e5").replace('[White "a"]', f'[White "{player}"]'))
        assert _classify_save(client, prepared).status_code == 200
        return prepared["game_id"]

    first = review("Alice")
    post(client, "/api/auth/logout")
    start(client)
    second = review("Carol")
    assert review("Alice") != first
    assert post(client, "/api/auth/login", login).status_code == 200
    assert (review("Alice"), review("Carol")) == (first, second)
    with get_engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(t.games)) == 2


def test_only_what_ties_people_together_needs_an_account(client):
    start(client)
    add_repertoire(client)
    rep = client.get("/api/repertoires").json()["repertoires"][0]["id"]
    assert post(client, "/api/repertoires/share-link", {"repertoire_id": rep}).status_code == 200
    assert post(client, "/api/teams", {"name": "Club"}).status_code == 403
    assert post(client, "/api/repertoires/access", {"repertoire_id": rep, "person": "x@example.com"}).status_code == 403


def test_a_guest_nobody_can_return_to_is_deleted(client):
    start(client)
    add_repertoire(client)
    with Session(get_engine()) as db:
        db.scalar(select(AuthSession)).last_seen_at = datetime.now(timezone.utc) - timedelta(
            days=get_settings().session_ttl_days, minutes=1)
        db.commit()
    client.cookies.clear()
    fresh = start(client)
    with Session(get_engine()) as db:
        assert db.scalars(select(User.id)).all() == [fresh["id"]]
        assert db.scalar(select(func.count()).select_from(t.repertoires)) == 0


def test_a_guests_training_joins_the_accounts(client):
    """The streak, the finished sessions and the memory of a card both had."""
    from prepforge_chess.services.streak import STREAK_KEY
    from prepforge_chess.storage.repositories.settings import PLAYED_SESSIONS_KEY
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    body = {"email": "old@example.com", "password": "longpassword1"}
    owner = post(client, "/api/auth/register", body).json()["id"]
    post(client, "/api/auth/logout")
    guest = start(client)["id"]
    now = datetime.now(timezone.utc).replace(microsecond=0)
    yesterday, today = (now - timedelta(days=1)).date().isoformat(), now.date().isoformat()
    repo = WorkspaceRepository(get_engine())
    repo.set_user_setting(owner, STREAK_KEY, {"current": 40, "best": 40, "last_day": yesterday})
    repo.set_user_setting(guest, STREAK_KEY, {"current": 1, "best": 1, "last_day": today})
    repo.set_user_setting(owner, PLAYED_SESSIONS_KEY, 5)
    repo.set_user_setting(guest, PLAYED_SESSIONS_KEY, 2)
    repo.set_user_setting(owner, "stockfish.depth", 20)
    repo.set_user_setting(guest, "stockfish.depth", 8)
    repo.set_user_setting(guest, "maia3.rating", 1500)
    # The account met "replayed" once, long ago; the guest has known it well since.
    # The account's log of "partial" does not reach back to its first answer.
    answers = {owner: [("replayed", 400), ("partial", 10)],
               guest: [("replayed", 60), ("replayed", 40), ("replayed", 5), ("partial", 1)]}
    with get_engine().begin() as conn:
        for user, given in answers.items():
            for card, ago in given:
                repo.write_review(conn, owner_user_id=user, card_key=card, rating=3,
                                  reviewed_at=now - timedelta(days=ago))
        for user, card, attempts, stability, ago in (
            (owner, "replayed", 1, 0.2, 400), (guest, "replayed", 3, 90.0, 5),
            (owner, "partial", 9, 50.0, 10), (guest, "partial", 1, 2.3, 1),
        ):
            conn.execute(t.training_progress.insert().values(
                owner_user_id=user, card_key=card, attempts=attempts, correct_attempts=attempts, state=2,
                stability=stability, difficulty=5.0, last_reviewed_at=now - timedelta(days=ago), due_at=now))
    assert post(client, "/api/auth/login", body).status_code == 200
    streak = client.get(f"/api/dashboard?local_date={today}").json()["streak"]
    assert streak == {"current": 41, "best": 41, "trained_today": True}
    settings = repo.list_owner_settings(owner)
    assert (settings[PLAYED_SESSIONS_KEY], settings["stockfish.depth"], settings["maia3.rating"]) == (7, 20, 1500)
    with get_engine().connect() as conn:
        rows = {row.card_key: row for row in conn.execute(
            select(t.training_progress).where(t.training_progress.c.owner_user_id == owner))}
    assert rows["replayed"].attempts == 4 and rows["replayed"].stability > 20
    assert rows["partial"].attempts == 9 and rows["partial"].stability == 50.0


def test_a_guests_notes_keep_their_author(client):
    body = {"email": "old@example.com", "password": "longpassword1"}
    owner = post(client, "/api/auth/register", body).json()["id"]
    post(client, "/api/auth/logout")
    start(client)
    add_repertoire(client)
    rep = client.get("/api/repertoires").json()["repertoires"][0]["id"]
    START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    sent = post(client, "/api/build/discussions", {"repertoire_id": rep, "fen": START, "body": "Why not d4?"})
    assert sent.status_code == 200, sent.text
    assert post(client, "/api/auth/login", body).status_code == 200
    with get_engine().connect() as conn:
        assert conn.scalars(select(t.position_messages.c.author_id)).all() == [owner]
        assert conn.scalars(select(t.position_threads.c.created_by)).all() == [owner]


def test_every_table_that_names_a_user_is_adopted_or_left_on_purpose():
    from prepforge_chess.storage.repositories.lifecycle import NOT_ADOPTED, _moves

    named = {f"{table.name}.{column.name}" for table in t.metadata.tables.values() for column in table.columns
             if any(key.target_fullname == "users.id" for key in column.foreign_keys)}
    moved = {f"{column.table.name}.{column.name}" for column, _ in _moves("x")}
    assert moved | NOT_ADOPTED == named and not moved & NOT_ADOPTED
