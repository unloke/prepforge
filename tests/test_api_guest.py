"""A guest keeps work on the server without an email, and keeps it on signing up."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from api_helpers import csrf_headers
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

    def prepare(player):
        pgn = PGN.format("e4 e5").replace('[White "a"]', f'[White "{player}"]')
        response = post(client, "/api/analyze/prepare", {"pgn": pgn})
        assert response.status_code == 200, response.text
        return response.json()["game_id"]

    first = prepare("Alice")
    post(client, "/api/auth/logout")
    start(client)
    second = prepare("Carol")
    assert prepare("Alice") != first
    assert post(client, "/api/auth/login", login).status_code == 200
    assert (prepare("Alice"), prepare("Carol")) == (first, second)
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
