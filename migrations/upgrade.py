"""Bring the database to this release's schema before the server starts.

``alembic upgrade head``, except that a database already ahead of this release is
left as it is: that is a rollback to the previous image, which must start. It works
because a release only ever adds to the schema (AGENTS.md, Database changes).

Run from the directory that holds ``alembic.ini``.
"""
from __future__ import annotations

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory

from prepforge_chess.api.db import make_engine


def main() -> None:
    config = Config("alembic.ini")
    ours = {script.revision for script in ScriptDirectory.from_config(config).walk_revisions()}
    engine = make_engine()
    with engine.connect() as conn:
        newer = set(MigrationContext.configure(conn).get_current_heads()) - ours
    engine.dispose()
    if newer:
        print(f"The database is ahead of this release ({', '.join(sorted(newer))}). Starting without migrating.")
        return
    command.upgrade(config, "head")


if __name__ == "__main__":
    main()
