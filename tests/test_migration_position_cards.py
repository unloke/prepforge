"""b3d5f7091a2c: node-keyed training progress moves onto position/move cards
on a database that already holds it, with nothing lost."""
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config

from prepforge_chess.api.config import get_settings
from prepforge_chess.core.models import training_card_key
from prepforge_chess.storage import sa_tables as t

BEFORE = "a2c4e6f8b0d1"
START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
AFTER_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
T0 = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)
USER = str(uuid.uuid4())

# The shape these two tables had before the migration.
OLD_PROGRESS = sa.table(
    "training_progress", sa.column("owner_user_id", t.Id()), sa.column("repertoire_id", t.Id()),
    sa.column("node_id", t.Id()), sa.column("attempts"), sa.column("correct_attempts"),
    sa.column("last_reviewed_at", t.UTCDateTime()), sa.column("due_at", t.UTCDateTime()), sa.column("state"),
    sa.column("step"), sa.column("stability"), sa.column("difficulty"), sa.column("lapses"),
)
OLD_REVIEWS = sa.table(
    "train_reviews", sa.column("owner_user_id", t.Id()), sa.column("node_id", t.Id()),
    sa.column("rating"), sa.column("reviewed_at", t.UTCDateTime()),
)


@pytest.fixture(params=["sqlite", "postgres"])
def migrated(request, tmp_path, monkeypatch):
    admin = schema = None
    if request.param == "postgres":
        raw = os.getenv("TEST_POSTGRES_URL")
        if not raw:
            pytest.skip("TEST_POSTGRES_URL requires real PostgreSQL")
        url = raw.replace("postgresql://", "postgresql+psycopg://", 1)
        schema = "cards_" + uuid.uuid4().hex[:16]
        admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        monkeypatch.setenv("PGOPTIONS", "-c search_path=" + schema)
    else:
        url = "sqlite:///" + str(tmp_path / "cards.sqlite3")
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


def _repertoire(conn, name):
    """A white repertoire: 1.e4 (own) e5 (theirs) 2.Nf3 (own). Returns its node ids."""
    rep = str(uuid.uuid4())
    ids = {k: str(uuid.uuid4()) for k in ("root", "e4", "e5", "nf3")}
    conn.execute(sa.insert(t.repertoires).values(
        id=rep, owner_user_id=USER, name=name, color="white", root_fen=START, root_node_id=ids["root"],
        tags_json="[]", is_active=1, created_at=T0, updated_at=T0))
    for key, parent, uci in (("root", None, None), ("e4", "root", "e2e4"), ("e5", "e4", "e7e5"), ("nf3", "e5", "g1f3")):
        conn.execute(sa.insert(t.opening_nodes).values(
            id=ids[key], repertoire_id=rep, parent_id=ids[parent] if parent else None, uci=uci,
            is_mainline=1, is_user_prepared_move=int(key in ("e4", "nf3")), is_enabled=1, source="manual"))
    return rep, ids


def _progress(rep, node, attempts, correct, reviewed, stability, lapses=0):
    return {"owner_user_id": USER, "repertoire_id": rep, "node_id": node, "attempts": attempts,
            "correct_attempts": correct, "last_reviewed_at": reviewed, "due_at": reviewed + timedelta(days=3),
            "state": 2, "step": None, "stability": stability, "difficulty": 5.0, "lapses": lapses}


def _seed(engine):
    with engine.begin() as conn:
        conn.execute(sa.insert(t.users).values(id=USER, email="u@example.com", created_at=T0, updated_at=T0))
        a, ids_a = _repertoire(conn, "A")
        b, ids_b = _repertoire(conn, "B")
        conn.execute(sa.insert(OLD_PROGRESS), [
            _progress(a, ids_a["e4"], 4, 3, T0, 2.0, lapses=1),
            _progress(b, ids_b["e4"], 2, 2, T0 + timedelta(days=1), 7.5),  # the later review
            _progress(a, ids_a["nf3"], 1, 1, T0, 1.3),
        ])
        conn.execute(sa.insert(OLD_REVIEWS), [
            {"owner_user_id": USER, "node_id": ids_a["e4"], "rating": 3, "reviewed_at": T0},
            {"owner_user_id": USER, "node_id": ids_b["e4"], "rating": 1, "reviewed_at": T0 + timedelta(days=1)},
            {"owner_user_id": USER, "node_id": ids_a["nf3"], "rating": 3, "reviewed_at": T0},
        ])
    return ids_a, ids_b


def test_progress_and_history_move_onto_position_cards(migrated):
    cfg, engine = migrated
    ids_a, ids_b = _seed(engine)

    command.upgrade(cfg, "head")

    e4 = training_card_key(START, "e2e4")
    nf3 = training_card_key(AFTER_E5, "g1f3")
    with engine.connect() as conn:
        keys = dict(conn.execute(sa.select(t.opening_nodes.c.id, t.opening_nodes.c.card_key)).all())
        progress = {row["card_key"]: row for row in conn.execute(sa.select(t.training_progress)).mappings()}
        reviews = conn.execute(sa.select(t.train_reviews.c.card_key, t.train_reviews.c.rating)
                               .order_by(t.train_reviews.c.id)).all()
    # Own moves carry their card; the opponent's move and the root carry none.
    for ids in (ids_a, ids_b):
        assert (keys[ids["e4"]], keys[ids["nf3"]]) == (e4, nf3)
        assert keys[ids["e5"]] is None and keys[ids["root"]] is None
    assert training_card_key(AFTER_E4, "e7e5") not in progress
    # 1.e4 was trained in both repertoires: one shared card, the later review's
    # FSRS state, the counts of both.
    assert set(progress) == {e4, nf3}
    shared = progress[e4]
    assert (shared["attempts"], shared["correct_attempts"], shared["lapses"]) == (6, 5, 1)
    assert (shared["stability"], shared["last_reviewed_at"]) == (7.5, T0 + timedelta(days=1))
    assert (progress[nf3]["attempts"], progress[nf3]["stability"]) == (1, 1.3)
    # Every graded answer is still there, in order, on its card.
    assert reviews == [(e4, 3), (e4, 1), (nf3, 3)]


def test_the_stored_cards_match_what_the_app_derives(migrated):
    cfg, engine = migrated
    ids_a, _ = _seed(engine)
    command.upgrade(cfg, "head")

    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    repo = WorkspaceRepository(engine)
    with engine.connect() as conn:
        rep_id = conn.scalar(sa.select(t.opening_nodes.c.repertoire_id).where(t.opening_nodes.c.id == ids_a["e4"]))
    rep = repo.load_repertoire(str(rep_id))
    stored = [node for node in rep.root_node.walk() if node.stored_card_key is not None]
    assert len(stored) == 2
    for node in stored:
        assert node.stored_card_key == training_card_key(node.move.fen_before, node.move.uci)


def test_progress_with_no_card_stops_the_migration_before_any_change(migrated):
    cfg, engine = migrated
    ids_a, _ = _seed(engine)
    with engine.begin() as conn:
        rep = conn.scalar(sa.select(t.opening_nodes.c.repertoire_id).where(t.opening_nodes.c.id == ids_a["e5"]))
        conn.execute(sa.insert(OLD_PROGRESS), [_progress(rep, ids_a["e5"], 1, 0, T0, 0.5)])

    with pytest.raises(RuntimeError, match="1 training_progress and 0 train_reviews rows"):
        command.upgrade(cfg, "head")
    with engine.connect() as conn:
        assert conn.scalar(sa.text("SELECT version_num FROM alembic_version")) == BEFORE
        assert conn.scalar(sa.text("SELECT count(*) FROM training_progress")) == 4
        assert "card_key" not in {c["name"] for c in sa.inspect(conn).get_columns("opening_nodes")}
