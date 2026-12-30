from __future__ import annotations

import importlib.util
import json
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

_SCRIPT_PATH = Path(__file__).parents[1] / "scripts" / "postgres_backup.py"
_SPEC = importlib.util.spec_from_file_location("postgres_backup", _SCRIPT_PATH)
assert _SPEC and _SPEC.loader
postgres_backup = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(postgres_backup)


def test_postgres_url_normalizes_sqlalchemy_driver():
    assert (
        postgres_backup.postgres_url("postgresql+psycopg://user:secret@host/db")
        == "postgresql://user:secret@host/db"
    )


def test_libpq_env_parses_url_without_putting_secret_on_command_line():
    env = postgres_backup.libpq_env(
        "postgresql+psycopg://user:p%40ss@db.example:6543/prod"
        "?sslmode=require&channel_binding=require"
    )

    assert env == {
        "PGHOST": "db.example",
        "PGPORT": "6543",
        "PGDATABASE": "prod",
        "PGUSER": "user",
        "PGPASSWORD": "p@ss",
        "PGSSLMODE": "require",
        "PGCHANNELBINDING": "require",
    }


def test_run_surfaces_captured_stderr_without_echoing_command(monkeypatch, capsys):
    failure = subprocess.CalledProcessError(1, ["tool", "secret-argument"], stderr="safe error")
    monkeypatch.setattr(postgres_backup.subprocess, "run", lambda *_, **__: (_ for _ in ()).throw(failure))

    with pytest.raises(subprocess.CalledProcessError):
        postgres_backup.run(["tool", "secret-argument"], capture=True)

    captured = capsys.readouterr()
    assert captured.err == "safe error\n"
    assert "secret-argument" not in captured.err


COUNTS = {"users": 40, "repertoires": 90, "games": 300, "train_reviews": 5000}


class _Tools:
    """pg_dump, pg_restore, psql and the bucket, as the script sees them."""

    def __init__(self, counts=COUNTS, previous=None, wrong_size=False):
        self.commands, self.dump_env = [], {}
        self.counts, self.wrong_size = counts, wrong_size
        now = datetime.now(timezone.utc)
        self.bucket = {
            "postgres/daily/old.dump": (b"old", now - timedelta(days=20)),
            "postgres/daily/new.dump": (b"new", now - timedelta(days=1)),
            "postgres/monthly/ancient.dump": (b"ancient", now - timedelta(days=400)),
            "postgres/monthly/recent.dump": (b"recent", now - timedelta(days=200)),
        }
        if previous is not None:
            self.bucket["postgres/latest.json"] = (json.dumps({"counts": previous}).encode(), now)

    def __call__(self, command, *, capture=False, env=None):
        self.commands.append(command)
        out = ""
        if command[0] == "pg_dump":
            self.dump_env = env or {}
            Path(next(c.removeprefix("--file=") for c in command if c.startswith("--file="))).write_bytes(b"dump")
        elif command[0] == "psql":
            out = {"information_schema": "12\n", "alembic_version": "c7e8f9a0b1c2\n"}.get(
                next((k for k in ("information_schema", "alembic_version") if k in command[-1]), ""),
                json.dumps(self.counts))
        elif "list-objects-v2" in command:
            prefix = command[command.index("--prefix") + 1]
            out = json.dumps({"Contents": [
                {"Key": key, "Size": len(body) + self.wrong_size, "LastModified": at.isoformat()}
                for key, (body, at) in self.bucket.items() if key.startswith(prefix)]})
        elif "delete-object" in command:
            del self.bucket[command[command.index("--key") + 1]]
        elif "cp" in command:
            source, target = command[command.index("cp") + 1:command.index("cp") + 3]
            key = lambda uri: uri.removeprefix("s3://private-backups/")  # noqa: E731
            body = self.bucket[key(source)][0] if source.startswith("s3:") else Path(source).read_bytes()
            if target.startswith("s3:"):
                self.bucket[key(target)] = (body, datetime.now(timezone.utc))
            else:
                Path(target).write_bytes(body)
        return subprocess.CompletedProcess(command, 0, out, "")

    def names(self, folder):
        return sorted(key.split("/")[-1] for key in self.bucket if key.startswith(f"postgres/{folder}/"))


@pytest.fixture()
def run_backup(monkeypatch, tmp_path):
    monkeypatch.setattr(postgres_backup.tempfile, "TemporaryDirectory", lambda **_: _Temp(tmp_path))
    for name, value in {
        "BACKUP_DATABASE_URL": "postgresql+psycopg://user:secret@db.example/prod",
        "B2_ENDPOINT": "https://s3.example.invalid",
        "B2_REGION": "us-test-001",
        "B2_BUCKET": "private-backups",
    }.items():
        monkeypatch.setenv(name, value)

    def start(tools, **options):
        monkeypatch.setattr(postgres_backup, "run", tools)
        return postgres_backup.backup(
            retention_days=14, restore_url="postgresql://restore:local@localhost/restore", **options)

    return start


def test_backup_validates_restores_uploads_and_prunes(run_backup):
    tools = _Tools()
    manifest = run_backup(tools)

    assert manifest["bucket"] == "private-backups"
    assert manifest["format"] == "pg_dump-custom"
    assert manifest["counts"] == COUNTS
    assert len(manifest["sha256"]) == 64
    assert "pg_restore" in [command[0] for command in tools.commands]
    assert json.loads(tools.bucket["postgres/latest.json"][0]) == manifest
    assert tools.names("daily") == sorted(["new.dump", manifest["key"].split("/")[-1]])
    month = f"prepforge-{datetime.now(timezone.utc):%Y-%m}.dump"
    assert tools.names("monthly") == sorted(["recent.dump", month])
    assert not any("user:secret" in part for command in tools.commands for part in command)
    assert (tools.dump_env["PGHOST"], tools.dump_env["PGDATABASE"], tools.dump_env["PGPASSWORD"]) == (
        "db.example", "prod", "secret")

    # The month keeps its first backup.
    first = tools.bucket[f"postgres/monthly/{month}"]
    tools.counts = {**COUNTS, "users": 41}
    run_backup(tools)
    assert tools.bucket[f"postgres/monthly/{month}"] is first


@pytest.mark.parametrize("counts", [
    {**COUNTS, "users": 0, "repertoires": 0, "games": 0, "train_reviews": 0},
    {**COUNTS, "train_reviews": 2000},
    {**COUNTS, "repertoires": 0},
])
def test_a_database_that_lost_its_data_replaces_no_good_backup(run_backup, counts):
    tools = _Tools(counts=counts, previous=COUNTS)
    before = dict(tools.bucket)
    with pytest.raises(RuntimeError, match="shrank|no registered users"):
        run_backup(tools)
    assert tools.bucket == before  # nothing uploaded, nothing pruned


def test_an_ordinary_day_and_an_expected_drop_pass(run_backup):
    run_backup(_Tools(counts={**COUNTS, "users": 38, "games": 250}, previous=COUNTS))
    run_backup(_Tools(counts={**COUNTS, "games": 10}, previous=COUNTS), accept_fewer_rows=True)
    with pytest.raises(RuntimeError, match="no registered users"):  # never on purpose
        run_backup(_Tools(counts={**COUNTS, "users": 0}, previous=COUNTS), accept_fewer_rows=True)


def test_backup_stops_before_upload_when_archive_is_empty(monkeypatch, tmp_path):
    monkeypatch.setattr(postgres_backup.tempfile, "TemporaryDirectory", lambda **_: _Temp(tmp_path))
    for name in ("B2_ENDPOINT", "B2_REGION", "B2_BUCKET"):
        monkeypatch.setenv(name, "configured")
    monkeypatch.setenv("BACKUP_DATABASE_URL", "postgresql://user:secret@db.example/prod")
    monkeypatch.setattr(
        postgres_backup,
        "run",
        lambda command, **_: subprocess.CompletedProcess(command, 0, "", ""),
    )

    with pytest.raises(RuntimeError, match="empty backup"):
        postgres_backup.backup(retention_days=14, restore_url="postgresql://restore")


def test_remote_size_mismatch_fails_verification(run_backup):
    with pytest.raises(RuntimeError, match="size mismatch"):
        run_backup(_Tools(wrong_size=True))


class _Temp:
    def __init__(self, path: Path):
        self.path = path

    def __enter__(self):
        return str(self.path)

    def __exit__(self, *_):
        return None
