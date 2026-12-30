"""Alembic environment.

Wired to the app's Settings (so DATABASE_URL drives both the app and migrations)
and to the canonical Core metadata for autogenerate.
"""
from logging.config import fileConfig

from sqlalchemy import engine_from_config, pool

from alembic import context

from prepforge_chess.api.config import get_settings
from prepforge_chess.storage import sa_tables

config = context.config

# Drive the connection URL from app settings rather than the static ini value, so
# one place (DATABASE_URL) controls dev/prod.
config.set_main_option("sqlalchemy.url", get_settings().database_url)

if config.config_file_name is not None:
    # In-process migrations must not silence application telemetry afterwards.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

# Alembic is the SOLE production schema authority: every table and index in
# the Core metadata is created/migrated here.
target_metadata = sa_tables.metadata


def include_object(object, name, type_, reflected, compare_to):
    return True


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        render_as_batch=True,  # SQLite needs batch mode for ALTER TABLE
        include_object=include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        is_sqlite = connection.dialect.name == "sqlite"
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            render_as_batch=is_sqlite,
            include_object=include_object,
        )
        with context.begin_transaction():
            if not is_sqlite:
                # The previous release is still serving. A migration that waits for a
                # table's lock holds up every query behind it, so give up and retry
                # the deploy instead. Statistics and backups are the usual holders.
                context.execute("SET LOCAL lock_timeout = '10s'")
                # The role's own statement_timeout is for requests, not for this.
                context.execute("SET LOCAL statement_timeout = 0")
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
