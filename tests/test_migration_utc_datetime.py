"""Fresh and populated upgrades preserve UTC instants and referential integrity."""
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import subprocess
import sys

import pytest
from sqlalchemy import DateTime, MetaData, Table, create_engine, inspect, select

from prepforge_chess.storage import sa_tables as t
from ids import tid


def _upgrade(path, revision):
    env = dict(os.environ, DATABASE_URL=f"sqlite:///{path.as_posix()}")
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", revision],
        cwd=Path(__file__).resolve().parents[1], env=env, capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("seeded", [False, True])
def test_datetime_upgrade(tmp_path, seeded):
    path = tmp_path / "timestamps.sqlite3"
    expected = datetime(2026, 1, 1, 20, 30, 0, 123456, tzinfo=timezone.utc)
    offset_stamp = expected.astimezone(timezone(timedelta(hours=5, minutes=30))).isoformat()
    values = {
        "users": {"id": tid("owner"), "email": "owner@example.com", "plan": "free"},
        "linked_accounts": {"id": tid("link"), "user_id": tid("owner"), "provider": "lichess",
                            "provider_user_id": "player", "is_primary": True},
        "teams": {"id": tid("team"), "name": "Team", "owner_user_id": tid("owner"), "kind": "team"},
        "team_members": {"id": tid("member"), "team_id": tid("team"), "user_id": tid("owner"), "role": "member"},
        "team_invites": {"id": tid("invite"), "team_id": tid("team"), "code_hash": "code",
                         "created_by_user_id": tid("owner")},
        "password_reset_tokens": {"id": tid("reset"), "user_id": tid("owner"), "token_hash": "reset-token"},
        "stripe_events": {"id": "event", "type": "customer.updated"},
        "auth_sessions": {"token_hash": "token", "user_id": tid("owner")},
        "games": {"id": tid("game"), "source": "manual", "initial_fen": "fen", "uci_blob": "",
                  "result": "*", "tags_json": "{}", "owner_user_id": tid("owner")},
        "analysis_results": {"id": "analysis", "game_id": tid("game"), "engine": "engine",
                             "summary_json": "{}", "critical_ply": ""},
        "repertoires": {"id": tid("rep"), "owner_user_id": tid("owner"), "name": "Rep", "color": "white",
                        "root_fen": "fen", "root_node_id": tid("node"), "tags_json": "[]", "is_active": 1},
        "opening_nodes": {"id": tid("node"), "repertoire_id": tid("rep"), "is_mainline": 1,
                          "is_user_prepared_move": 1, "is_enabled": 1, "priority": 1.0, "source": "manual"},
        "training_sessions": {"id": tid("session"), "repertoire_id": tid("rep"), "mode": "smart",
                              "line_order_json": "[]", "current_index": 0, "current_node_id": tid("node"),
                              "mistakes_json": "{}", "mastered_nodes_json": "[]"},
        "training_progress": {"id": "progress", "owner_user_id": tid("owner"), "repertoire_id": tid("rep"),
                              "node_id": tid("node"), "attempts": 1, "correct_attempts": 1,
                              "spaced_repetition_score": 1.0, "is_mastered": 0},
        "user_settings": {"user_id": tid("owner"), "key": "setting", "value_json": "{}"},
        "train_attempt_receipts": {"session_id": tid("session"), "attempt_uuid": "attempt",
                                   "node_id": tid("node"), "correct": True},
    }
    if seeded:
        _upgrade(path, "b82d4f9031ac")
        engine = create_engine(f"sqlite:///{path.as_posix()}")
        with engine.begin() as conn:
            for name, row in values.items():
                table = Table(name, MetaData(), autoload_with=conn)
                for column in table.c:
                    if column.name.endswith("_at"):
                        # Previous identity DateTime storage is naive UTC;
                        # text domain timestamps exercise nonzero offsets.
                        row[column.name] = expected if isinstance(column.type, DateTime) else offset_stamp
                if name == "games":
                    row["played_at"] = None
                if name == "training_progress":
                    row["last_reviewed_at"] = expected.replace(tzinfo=None).isoformat()
                if name == "password_reset_tokens":
                    row["used_at"] = None
                conn.execute(table.insert().values(**row))
        engine.dispose()

    _upgrade(path, "a2c4e6f8b0d1" if seeded else "head")
    engine = create_engine(f"sqlite:///{path.as_posix()}")
    with engine.connect() as conn:
        assert conn.exec_driver_sql("PRAGMA foreign_key_check").all() == []
        # a2c4e6f8b0d1 drops stripe_events: only tables still at head are checked.
        for name in (name for name in values if name in t.metadata.tables):
            columns = inspect(conn).get_columns(name)
            assert all(str(c["type"]) == "DATETIME" for c in columns if c["name"].endswith("_at"))
            if seeded and name == "team_invites":
                # The invite migration creates a fresh table.
                assert conn.execute(select(t.metadata.tables[name])).all() == []
            elif seeded:
                # The populated fixture ends before the fresh position-card schema.
                existing = {c["name"] for c in columns}
                query = select(*(c for c in t.metadata.tables[name].c if c.name in existing))
                row = conn.execute(query).mappings().one()
                for column, value in row.items():
                    if column.endswith("_at"):
                        nullable_stamp = ((name == "games" and column == "played_at")
                                          or (name == "password_reset_tokens" and column == "used_at"))
                        assert value == (None if nullable_stamp else expected)
                        if value is not None:
                            stored = conn.exec_driver_sql(f'SELECT "{column}" FROM "{name}"').scalar_one()
                            assert stored.endswith(".123456+00:00")
                for column, value in values[name].items():
                    # The seed describes the oldest revision in the chain; later
                    # migrations drop columns (training_progress.id and its two
                    # timestamps), so only assert what still exists at head.
                    if not column.endswith("_at") and column in row:
                        assert row[column] == value
        if seeded:
            # e9c1d3f5a7b9: an existing session is its repertoire owner's.
            assert conn.scalar(select(t.training_sessions.c.owner_user_id)) == tid("owner")

    engine.dispose()
