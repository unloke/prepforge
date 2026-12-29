"""Create, verify, upload, and retain encrypted-in-transit PostgreSQL backups.

The script intentionally uses the PostgreSQL and AWS CLIs already present on the
GitHub runner. Credentials stay in environment variables and are never printed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

BACKUP_PREFIX = "postgres/daily"
MONTHLY_PREFIX = "postgres/monthly"
MONTHLY_DAYS = 365
LATEST_KEY = "postgres/latest.json"


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"Required environment variable {name} is not set")
    return value


def postgres_url(value: str) -> str:
    """Convert an SQLAlchemy psycopg URL into a libpq-compatible URL."""
    return value.replace("postgresql+psycopg://", "postgresql://", 1)


def libpq_env(value: str) -> dict[str, str]:
    """Translate a PostgreSQL URL into libpq environment variables."""
    parsed = urlparse(postgres_url(value))
    if parsed.scheme not in {"postgres", "postgresql"} or not parsed.hostname:
        raise ValueError("BACKUP_DATABASE_URL must be a PostgreSQL URL with a host")

    query = parse_qs(parsed.query)
    env = {
        "PGHOST": parsed.hostname,
        "PGPORT": str(parsed.port or 5432),
        "PGDATABASE": unquote(parsed.path.lstrip("/")) or "postgres",
    }
    if parsed.username is not None:
        env["PGUSER"] = unquote(parsed.username)
    if parsed.password is not None:
        env["PGPASSWORD"] = unquote(parsed.password)
    for parameter, variable in {
        "sslmode": "PGSSLMODE",
        "channel_binding": "PGCHANNELBINDING",
    }.items():
        if query.get(parameter):
            env[variable] = query[parameter][-1]
    return env


def run(
    command: list[str],
    *,
    capture: bool = False,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    # Never echo commands: database URLs and object-store credentials are secrets.
    try:
        return subprocess.run(
            command,
            check=True,
            text=True,
            capture_output=capture,
            env=env,
        )
    except subprocess.CalledProcessError as error:
        if capture and error.stderr:
            print(error.stderr.strip(), file=sys.stderr)
        raise


def aws(endpoint: str, region: str, *arguments: str, capture: bool = False):
    return run(
        ["aws", "--endpoint-url", endpoint, "--region", region, *arguments],
        capture=capture,
    )


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# What a backup is for: registered users' own rows. Guests come and go, so a count
# that included theirs would fall on an ordinary day.
COUNTS_SQL = """
WITH registered AS (SELECT id FROM users WHERE email IS NOT NULL)
SELECT json_build_object(
    'users', (SELECT count(*) FROM registered),
    'repertoires', (SELECT count(*) FROM repertoires WHERE owner_user_id IN (SELECT id FROM registered)),
    'games', (SELECT count(*) FROM games WHERE owner_user_id IN (SELECT id FROM registered)),
    'train_reviews', (SELECT count(*) FROM train_reviews WHERE owner_user_id IN (SELECT id FROM registered))
);
"""
# Losing more than this share of any count since the last backup is not a normal day.
MAX_DROP = 0.3
# Below this many rows a share says nothing (one of two users leaving is half).
SMALL_COUNT = 10


def check_counts(counts: dict[str, int], previous: dict[str, int]) -> None:
    """Refuse a backup of a database that lost its data. Raising here comes before
    the upload and the pruning, so the last good copies stay."""
    if not counts["users"]:
        raise RuntimeError("the backup holds no registered users")
    lost = [
        f"{name} by {100 - 100 * count // before}%"  # the log is public: no totals
        for name, count in counts.items()
        if (before := previous.get(name, 0)) and (
            not count or before >= SMALL_COUNT and count < before * (1 - MAX_DROP)
        )
    ]
    if lost:
        raise RuntimeError(
            "the database shrank since the last backup: " + ", ".join(lost)
            + ". Nothing was uploaded or deleted. If this is expected, run the workflow"
            " by hand with 'Accept fewer rows'."
        )


def validate_restore(dump_path: Path, restore_url: str) -> dict[str, int]:
    """Restore into an empty database and return what it holds (``COUNTS_SQL``)."""
    run(
        [
            "pg_restore",
            "--exit-on-error",
            "--no-owner",
            "--no-privileges",
            f"--dbname={postgres_url(restore_url)}",
            str(dump_path),
        ]
    )
    table_count = run(
        [
            "psql",
            postgres_url(restore_url),
            "--no-align",
            "--tuples-only",
            "--command",
            "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';",
        ],
        capture=True,
    ).stdout.strip()
    if not table_count.isdigit() or int(table_count) < 1:
        raise RuntimeError("restore smoke found no public tables")
    migration = run(
        [
            "psql",
            postgres_url(restore_url),
            "--no-align",
            "--tuples-only",
            "--command",
            "SELECT version_num FROM alembic_version LIMIT 1;",
        ],
        capture=True,
    ).stdout.strip()
    if not migration:
        raise RuntimeError("restore smoke found no Alembic migration version")
    counts = json.loads(run(
        ["psql", postgres_url(restore_url), "--no-align", "--tuples-only", "--command", COUNTS_SQL],
        capture=True,
    ).stdout)
    print(f"Restore smoke passed: {table_count} public tables, Alembic {migration}")
    return counts


def previous_counts(endpoint: str, region: str, bucket: str, temp_dir: Path) -> dict[str, int]:
    """The last verified backup's counts; none for the first one ever, or for one
    made before counts were kept."""
    listed = list_objects(endpoint, region, bucket, LATEST_KEY)
    if not listed:
        return {}
    path = temp_dir / "previous.json"
    aws(endpoint, region, "s3", "cp", f"s3://{bucket}/{LATEST_KEY}", str(path), "--only-show-errors")
    return json.loads(path.read_text(encoding="utf-8")).get("counts", {})


def list_objects(endpoint: str, region: str, bucket: str, prefix: str) -> list[dict]:
    response = aws(
        endpoint, region, "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix,
        "--output", "json", capture=True,
    )
    return json.loads(response.stdout or "{}").get("Contents", [])


def keep_monthly(endpoint: str, region: str, bucket: str, key: str, now: datetime) -> None:
    """Copy the month's first backup to where the daily retention does not reach."""
    monthly = f"{MONTHLY_PREFIX}/prepforge-{now:%Y-%m}.dump"
    if not list_objects(endpoint, region, bucket, monthly):
        aws(endpoint, region, "s3", "cp", f"s3://{bucket}/{key}", f"s3://{bucket}/{monthly}", "--only-show-errors")
        print(f"Kept as the month's backup: {monthly}")


def prune_old_backups(
    endpoint: str, region: str, bucket: str, retention_days: int, prefix: str = BACKUP_PREFIX,
) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    deleted = 0
    for item in list_objects(endpoint, region, bucket, f"{prefix}/"):
        modified = datetime.fromisoformat(item["LastModified"].replace("Z", "+00:00"))
        if modified >= cutoff:
            continue
        aws(
            endpoint,
            region,
            "s3api",
            "delete-object",
            "--bucket",
            bucket,
            "--key",
            item["Key"],
        )
        deleted += 1
    print(f"Retention complete: removed {deleted} backup(s) under {prefix} older than {retention_days} days")
    return deleted


def backup(*, retention_days: int, restore_url: str, accept_fewer_rows: bool = False) -> dict[str, object]:
    database_url = postgres_url(required_env("BACKUP_DATABASE_URL"))
    endpoint = required_env("B2_ENDPOINT")
    region = required_env("B2_REGION")
    bucket = required_env("B2_BUCKET")
    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    object_key = f"{BACKUP_PREFIX}/prepforge-{stamp}.dump"

    with tempfile.TemporaryDirectory(prefix="prepforge-backup-") as temp_dir:
        dump_path = Path(temp_dir) / "prepforge.dump"
        manifest_path = Path(temp_dir) / "latest.json"
        run(
            [
                "pg_dump",
                "--format=custom",
                "--compress=9",
                "--no-owner",
                "--no-privileges",
                f"--file={dump_path}",
            ],
            env={**os.environ, **libpq_env(database_url)},
        )
        if not dump_path.is_file() or dump_path.stat().st_size == 0:
            raise RuntimeError("pg_dump produced an empty backup")
        run(["pg_restore", "--list", str(dump_path)], capture=True)
        print("Archive validation passed (pg_restore --list)")
        counts = validate_restore(dump_path, restore_url)
        previous = previous_counts(endpoint, region, bucket, Path(temp_dir))
        check_counts(counts, {} if accept_fewer_rows else previous)

        manifest = {
            "bucket": bucket,
            "key": object_key,
            "createdAt": now.isoformat().replace("+00:00", "Z"),
            "sha256": sha256(dump_path),
            "sizeBytes": dump_path.stat().st_size,
            "format": "pg_dump-custom",
            "counts": counts,
        }
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        destination = f"s3://{bucket}/{object_key}"
        aws(endpoint, region, "s3", "cp", str(dump_path), destination, "--only-show-errors")
        matches = [
            item for item in list_objects(endpoint, region, bucket, object_key) if item.get("Key") == object_key
        ]
        remote_size = matches[0].get("Size") if len(matches) == 1 else None
        if remote_size != dump_path.stat().st_size:
            raise RuntimeError(
                f"uploaded object size mismatch: local={dump_path.stat().st_size}, remote={remote_size}"
            )
        aws(
            endpoint,
            region,
            "s3",
            "cp",
            str(manifest_path),
            f"s3://{bucket}/{LATEST_KEY}",
            "--content-type",
            "application/json",
            "--only-show-errors",
        )
        print(f"Uploaded and verified s3://{bucket}/{object_key}")

    keep_monthly(endpoint, region, bucket, object_key, now)
    prune_old_backups(endpoint, region, bucket, retention_days)
    prune_old_backups(endpoint, region, bucket, MONTHLY_DAYS, MONTHLY_PREFIX)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--retention-days", type=int, default=14)
    parser.add_argument("--restore-url", default=os.environ.get("RESTORE_DATABASE_URL", ""))
    parser.add_argument("--accept-fewer-rows", action="store_true",
                        help="Back up although the database holds far fewer rows than last time.")
    args = parser.parse_args()
    if not 7 <= args.retention_days <= 365:
        parser.error("--retention-days must be between 7 and 365")
    if not args.restore_url:
        parser.error("--restore-url or RESTORE_DATABASE_URL is required")
    backup(
        retention_days=args.retention_days, restore_url=args.restore_url,
        accept_fewer_rows=args.accept_fewer_rows,
    )


if __name__ == "__main__":
    main()
