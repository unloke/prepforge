"""Shared helpers for the SaaS API tests.

Kept out of conftest.py so it imports as a plain top-level module (like
stub_maia) — pytest's default prepend import mode puts tests/ on sys.path.
Importing from conftest directly, or making tests/ a package, breaks the legacy
suites that do `from stub_maia import ...`.
"""
from __future__ import annotations

from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient


def csrf_headers(client: TestClient) -> dict[str, str]:
    """Bootstrap a CSRF token and return the header the SPA would send."""
    client.get("/api/csrf")
    return {"X-CSRF-Token": client.cookies["pf_csrf"]}


def insert_users(engine, *ids: str) -> None:
    """Create bare users rows so owner foreign keys hold in tests on a real schema."""
    from prepforge_chess.storage import sa_tables

    users = sa_tables.users
    with engine.begin() as conn:
        have = set(conn.execute(users.select().with_only_columns(users.c.id).where(users.c.id.in_(ids))).scalars())
        new = [{"id": i, "email": f"{i}@x.test"} for i in ids if i not in have]
        if new:
            conn.execute(users.insert(), new)


def store_node(repo, node_id: str, **columns) -> None:
    """Change a stored move behind the app's back."""
    from prepforge_chess.storage.sa_tables import opening_nodes

    with repo.engine.begin() as conn:
        assert conn.execute(opening_nodes.update().where(opening_nodes.c.id == node_id).values(**columns)).rowcount == 1


def drop_nodes(repo, repertoire_id: str, node_ids: list[str]) -> None:
    """Delete stored moves as Build does, without a request."""
    with repo.edit_transaction() as conn:
        repo.remove_opening_nodes(conn, repertoire_id, node_ids)


def register_user(client, email):
    client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )


def run_lichess_link(client):
    # Start: returns a redirect to lichess + sets the encrypted flow cookie.
    r = client.get("/api/lichess/login", follow_redirects=False)
    assert r.status_code == 307
    redirect = urlparse(r.headers["location"])
    assert redirect.hostname == "lichess.org"
    state = parse_qs(redirect.query)["state"][0]
    # Callback: exchange (mocked) + persist the link.
    return client.get(
        f"/api/lichess/callback?code=abc&state={state}", follow_redirects=False
    )
