"""The container's first step (migrations/upgrade.py): a new database is migrated, a
second start changes nothing, and a database ahead of this release (a rollback to
the previous image) lets the server start instead of stopping it."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import sqlalchemy as sa
from alembic.config import Config
from alembic.script import ScriptDirectory

ROOT = Path(__file__).resolve().parent.parent


def _start(url: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "DATABASE_URL": url, "PYTHONPATH": str(ROOT / "src")}
    return subprocess.run([sys.executable, "migrations/upgrade.py"], cwd=ROOT, env=env, capture_output=True, text=True)


def test_start_migrates_once_and_tolerates_a_newer_database(tmp_path):
    url = f"sqlite:///{(tmp_path / 'start.sqlite3').as_posix()}"
    engine = sa.create_engine(url)
    version = lambda: engine.connect().exec_driver_sql("SELECT version_num FROM alembic_version").scalar()  # noqa: E731
    head = ScriptDirectory.from_config(Config(str(ROOT / "alembic.ini"))).get_current_head()
    for _ in range(2):
        run = _start(url)
        assert run.returncode == 0, run.stderr
        assert version() == head

    with engine.begin() as conn:
        conn.exec_driver_sql("UPDATE alembic_version SET version_num = 'ffffffffffff'")
    run = _start(url)
    assert run.returncode == 0, run.stderr
    assert "ahead of this release" in run.stdout
    assert version() == "ffffffffffff"
