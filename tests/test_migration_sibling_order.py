"""The order moves are read in today is kept, and only a later move needs a number."""
import os
import uuid

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config

from ids import tid
from prepforge_chess.api.config import get_settings

_BEFORE = "e8b0d2f4a6c9"


@pytest.fixture(params=["sqlite", "postgres"])
def migrated(request, tmp_path, monkeypatch):
    admin = None
    schema = None
    if request.param == "postgres":
        raw = os.getenv("TEST_POSTGRES_URL")
        if not raw:
            pytest.skip("TEST_POSTGRES_URL requires real PostgreSQL")
        url = raw.replace("postgresql://", "postgresql+psycopg://", 1)
        schema = "order_" + uuid.uuid4().hex[:16]
        admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        monkeypatch.setenv("PGOPTIONS", "-c search_path=" + schema)
    else:
        url = "sqlite:///" + str(tmp_path / "order.sqlite3")
    monkeypatch.setenv("DATABASE_URL", url)
    get_settings.cache_clear()
    cfg = Config("alembic.ini")
    engine = sa.create_engine(url)
    try:
        command.upgrade(cfg, _BEFORE)
        yield cfg, engine
    finally:
        engine.dispose()
        get_settings.cache_clear()
        if admin:
            with admin.connect() as conn:
                conn.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')


def test_the_order_in_force_is_stored(migrated):
    cfg, engine = migrated
    metadata = sa.MetaData()
    metadata.reflect(engine, only=["repertoires", "opening_nodes"])
    reps, nodes = metadata.tables["repertoires"], metadata.tables["opening_nodes"]

    def row(table, **values):
        """The columns given, and a harmless value for any other required one."""
        for column in table.columns:
            if column.name not in values and not column.nullable and column.server_default is None:
                kind = column.type.python_type
                values[column.name] = {str: "x", int: 0, bool: False}.get(kind) if kind in (str, int, bool) \
                    else sa.func.now()
        return table.insert().values(**values)

    ids = {name: uuid.UUID(tid(name)) if engine.dialect.name == "postgresql" else tid(name)
           for name in ("rep", "root", "e4", "d4", "c4", "e5")}
    with engine.begin() as conn:
        conn.execute(row(reps, id=ids["rep"], color="white", owner_user_id=None))
        for name, parent in (("root", None), ("e4", "root"), ("d4", "root"), ("e5", "e4"), ("c4", "root")):
            conn.execute(row(nodes, id=ids[name], repertoire_id=ids["rep"], parent_id=ids.get(parent),
                             uci=None if parent is None else name, card_key=None, source="manual"))

    command.upgrade(cfg, "f9c1e3a5b7d0")
    with engine.connect() as conn:
        stored = dict(conn.execute(sa.text("SELECT uci, sibling_order FROM opening_nodes")).all())
    assert stored == {None: None, "e4": None, "d4": 1, "c4": 2, "e5": None}
    command.downgrade(cfg, _BEFORE)
    assert "sibling_order" not in {column["name"] for column in sa.inspect(engine).get_columns("opening_nodes")}
