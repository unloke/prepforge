import json
import os
import uuid

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config

from prepforge_chess.api.config import get_settings
from prepforge_chess.storage import sa_tables as t

BEFORE = "e5a7c9b1d3f2"
USER = uuid.uuid4().hex                    # users were 32-character hex
REP = str(uuid.uuid4())                    # repertoires and nodes dashed ...
ROOT = str(uuid.uuid4())
CHILD = uuid.uuid4().hex                   # ... except in a workspace copy
SESSION = str(uuid.uuid4())
NOT_AN_ID = "0123456789abcdef0123456789abcdef"


def dashed(value):
    return str(uuid.UUID(value))


@pytest.fixture(params=["sqlite", "postgres"])
def migrated_database(request, tmp_path, monkeypatch):
    admin = None
    schema = None
    if request.param == "postgres":
        raw = os.getenv("TEST_POSTGRES_URL")
        if not raw:
            pytest.skip("TEST_POSTGRES_URL requires real PostgreSQL")
        url = raw.replace("postgresql://", "postgresql+psycopg://", 1)
        schema = "uuid_" + uuid.uuid4().hex[:16]
        admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        monkeypatch.setenv("PGOPTIONS", "-c search_path=" + schema)
    else:
        url = "sqlite:///" + str(tmp_path / "uuid-migration.sqlite3")
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    cfg = Config("alembic.ini")
    engine = sa.create_engine(url)
    try:
        command.upgrade(cfg, BEFORE)
        yield cfg, engine
    finally:
        engine.dispose()
        get_settings.cache_clear()
        if admin:
            with admin.connect() as conn:
                conn.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
            admin.dispose()


def _seed(conn, *, user=USER):
    now = "2026-01-01 00:00:00"
    conn.execute(sa.text("INSERT INTO users (id, email, plan, created_at, updated_at) "
                         "VALUES (:id, 'a@example.com', 'free', :now, :now)"), {"id": user, "now": now})
    conn.execute(sa.text(
        "INSERT INTO repertoires (id, owner_user_id, name, color, root_fen, root_node_id, tags_json, is_active,"
        " created_at, updated_at) VALUES (:id, :owner, 'r', 'white', 'startpos', :root, '[]', 1, :now, :now)"),
        {"id": REP, "owner": user, "root": ROOT, "now": now})
    for node, parent, uci in ((ROOT, None, None), (CHILD, ROOT, "e2e4")):
        conn.execute(sa.text(
            "INSERT INTO opening_nodes (id, repertoire_id, parent_id, uci, is_mainline, is_user_prepared_move,"
            " is_enabled, priority, source) VALUES (:id, :rep, :parent, :uci, 1, 1, 1, 0, 'manual')"),
            {"id": node, "rep": REP, "parent": parent, "uci": uci})
    conn.execute(sa.text(
        "INSERT INTO training_progress (owner_user_id, repertoire_id, node_id, attempts, correct_attempts,"
        " state, lapses) VALUES (:owner, :rep, :node, 3, 2, 2, 0)"), {"owner": user, "rep": REP, "node": CHILD})
    conn.execute(sa.text(
        "INSERT INTO training_sessions (id, repertoire_id, owner_user_id, mode, scope, line_order_json,"
        " current_index, current_node_id, mistakes_json, mastered_nodes_json, state_version, created_at,"
        " updated_at) VALUES (:id, :rep, :owner, 'smart', 'repertoire', :order, 0, :node, :mistakes, :mastered,"
        " 0, :now, :now)"),
        {"id": SESSION, "rep": REP, "owner": user, "node": CHILD, "now": now,
         "order": json.dumps(["new:{0}:{1},{2}".format(REP, ROOT, CHILD)]),
         "mistakes": json.dumps({CHILD: 1}), "mastered": json.dumps([CHILD, NOT_AN_ID])})
    conn.execute(sa.text("INSERT INTO user_settings (user_id, key, value_json, updated_at)"
                         " VALUES (:owner, 'last', :value, :now)"),
                 {"owner": user, "value": json.dumps({"node": CHILD, "user": user}), "now": now})


def test_ids_become_native_uuids_and_keep_every_reference(migrated_database):
    cfg, engine = migrated_database
    with engine.begin() as conn:
        _seed(conn)
    command.upgrade(cfg, "head")
    command.upgrade(cfg, "head")  # already done: nothing to do

    with engine.connect() as conn:
        assert conn.scalar(sa.select(t.users.c.id)) == dashed(USER)
        node = conn.execute(sa.select(t.opening_nodes).where(t.opening_nodes.c.parent_id == ROOT)).mappings().one()
        assert node["id"] == dashed(CHILD) and node["repertoire_id"] == REP
        assert "priority" not in node
        progress = conn.execute(sa.select(t.training_progress)).mappings().one()
        assert (progress["owner_user_id"], progress["node_id"]) == (dashed(USER), dashed(CHILD))
        assert progress["attempts"] == 3
        session = conn.execute(sa.select(t.training_sessions)).mappings().one()
        assert session["current_node_id"] == dashed(CHILD)
        assert json.loads(session["line_order_json"]) == ["new:{0}:{1},{2}".format(REP, ROOT, dashed(CHILD))]
        assert json.loads(session["mistakes_json"]) == {dashed(CHILD): 1}
        # A hex token that is no row's id is left as it was.
        assert json.loads(session["mastered_nodes_json"]) == [dashed(CHILD), NOT_AN_ID]
        setting = json.loads(conn.scalar(sa.select(t.user_settings.c.value_json)))
        assert setting == {"node": dashed(CHILD), "user": dashed(USER)}

    # The foreign keys came back: deleting the user still cascades.
    with engine.begin() as conn:
        if engine.dialect.name == "sqlite":
            conn.exec_driver_sql("PRAGMA foreign_keys=ON")
        conn.execute(sa.delete(t.users))
    with engine.connect() as conn:
        assert conn.scalar(sa.select(sa.func.count()).select_from(t.opening_nodes)) == 0
        assert conn.scalar(sa.select(sa.func.count()).select_from(t.training_progress)) == 0


def test_an_id_that_is_not_a_uuid_stops_the_migration_before_any_change(migrated_database):
    cfg, engine = migrated_database
    with engine.begin() as conn:
        _seed(conn, user="local-owner")
    with pytest.raises(RuntimeError, match="users.id: 1 value"):
        command.upgrade(cfg, "head")
    with engine.connect() as conn:
        assert conn.scalar(sa.text("SELECT version_num FROM alembic_version")) == BEFORE
        assert conn.scalar(sa.text("SELECT mistakes_json FROM training_sessions")) == json.dumps({CHILD: 1})
        assert "priority" in {c["name"] for c in sa.inspect(conn).get_columns("opening_nodes")}
