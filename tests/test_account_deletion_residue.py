"""After account deletion no owner-scoped row may remain. The owner FKs on
games/repertoires/user_settings are not enforced in the schema (see the
lifecycle repository), so this checks the rows directly."""
from sqlalchemy import func, select

from prepforge_chess.storage import sa_tables as t
from api_helpers import csrf_headers
from test_api_train import _register, _smart_answer, _smart_start, _white_repertoire_with_e4


def test_account_delete_leaves_no_owner_rows(client):
    user_id = _register(client, "residue@example.com")
    rep = _white_repertoire_with_e4(client)
    _smart_answer(client, _smart_start(client, rep, seed=5).json())
    client.get("/api/dashboard")  # writes the recap snapshot setting

    stale = client.request(
        "DELETE", "/api/account", json={"current_password": "longpassword1", "account_id": "other"}, headers=csrf_headers(client)
    )
    assert stale.status_code == 409
    assert client.get("/api/auth/me").json()["id"] == user_id

    deleted = client.request(
        "DELETE", "/api/account", json={"current_password": "longpassword1", "account_id": user_id}, headers=csrf_headers(client)
    )
    assert deleted.status_code == 200, deleted.text

    from prepforge_chess.api import db

    engine = db.get_engine()
    with engine.connect() as conn:
        residue = {
            "repertoires": conn.scalar(select(func.count()).select_from(t.repertoires).where(t.repertoires.c.owner_user_id == user_id)),
            "training_progress": conn.scalar(select(func.count()).select_from(t.training_progress).where(t.training_progress.c.owner_user_id == user_id)),
            "training_sessions": conn.scalar(select(func.count()).select_from(t.training_sessions).where(t.training_sessions.c.repertoire_id == rep)),
            "user_settings": conn.scalar(select(func.count()).select_from(t.user_settings).where(t.user_settings.c.user_id == user_id)),
            "users": conn.scalar(select(func.count()).select_from(t.users).where(t.users.c.id == user_id)),
        }
    assert residue == {k: 0 for k in residue}, residue


def test_deleting_an_account_asks_for_what_its_owner_has(client):
    def delete(user_id, **proof):
        return client.request(
            "DELETE", "/api/account", json={"account_id": user_id, **proof}, headers=csrf_headers(client)).status_code

    user_id = _register(client, "proof@example.com")
    assert delete(user_id, confirm="DELETE") == 400  # an open browser is not its owner
    assert delete(user_id, current_password="wrongpassword") == 400
    assert delete(user_id, current_password="longpassword1") == 200
    guest = client.post("/api/auth/guest", headers=csrf_headers(client)).json()["id"]
    assert delete(guest, confirm="delete") == 400
    assert delete(guest, confirm="DELETE") == 200
