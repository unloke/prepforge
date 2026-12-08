"""Store every row id as a native UUID; drop the unused node priority.

Ids were text: 36-character dashed UUIDs for games, repertoires, nodes,
threads and Train sessions, 32-character hex UUIDs for users, teams and the
rows hanging off them. As text each id costs 33-37 bytes in its row and again
in every index and foreign key that carries it. A native ``uuid`` is 16 bytes:
on a synthetic 10,000-node repertoire ``opening_nodes`` went from 3.56 MB to
2.35 MB.

One forward pass, in a single transaction on PostgreSQL:

1. Every id column is checked first. A value that is not a UUID aborts the
   migration before anything changes, naming the column.
2. Ids are canonical dashed text from now on, so the hex ids among them change
   their text form. JSON columns that mention one of those ids (Train sessions,
   the repertoire op log, settings) are rewritten to the dashed form. Only
   tokens that are ids of a row are touched.
3. The id columns become ``uuid`` (PostgreSQL) or 32-character hex (SQLite).
   Foreign keys are dropped and recreated around the change, so every
   reference survives and is checked again.
4. ``opening_nodes.priority`` is dropped: nothing ever wrote a value other
   than 0.

Re-running it is a no-op: each step checks whether it is already done.
"""
from __future__ import annotations

import re
import uuid

import sqlalchemy as sa
from alembic import op

revision = "f7b9d1e3a5c6"
down_revision = "e5a7c9b1d3f2"
branch_labels = None
depends_on = None

# Every column that holds a row id, by table. A table's own id comes first.
ID_COLUMNS = {
    "users": ["id"],
    "linked_accounts": ["id", "user_id"],
    "teams": ["id", "owner_user_id"],
    "team_members": ["id", "team_id", "user_id"],
    "team_invites": ["id", "team_id", "created_by_user_id"],
    "user_settings": ["user_id"],
    "train_attempt_receipts": ["session_id", "node_id"],
    "password_reset_tokens": ["id", "user_id"],
    "auth_sessions": ["user_id"],
    "games": ["id", "owner_user_id"],
    "moves": ["game_id"],
    "analysis_results": ["game_id"],
    "repertoires": ["id", "owner_user_id", "root_node_id"],
    "repertoire_access": ["id", "repertoire_id", "team_id", "user_id", "created_by"],
    "repertoire_ops": ["repertoire_id", "actor_user_id"],
    "opening_nodes": ["id", "repertoire_id", "parent_id"],
    "position_threads": ["id", "repertoire_id", "created_by"],
    "position_messages": ["id", "thread_id", "author_id"],
    "training_sessions": ["id", "repertoire_id", "owner_user_id", "current_node_id"],
    "training_progress": ["owner_user_id", "repertoire_id", "node_id"],
    "train_reviews": ["owner_user_id", "node_id"],
}

# Before this revision: VARCHAR(32) columns held 32-character hex ids, the
# rest (TEXT, or VARCHAR(64) for the receipts) dashed ones.
_VARCHAR32 = {
    "users": {"id"}, "linked_accounts": {"id", "user_id"}, "teams": {"id", "owner_user_id"},
    "team_members": {"id", "team_id", "user_id"}, "team_invites": {"id", "team_id", "created_by_user_id"},
    "user_settings": {"user_id"}, "password_reset_tokens": {"id", "user_id"}, "auth_sessions": {"user_id"},
    "repertoire_access": {"id", "team_id", "user_id", "created_by"},
}
_VARCHAR64 = {"train_attempt_receipts": {"session_id", "node_id"}}
# Text columns that refer to users kept the users' hex form.
_HEX_TEXT = {"games": {"owner_user_id"}, "repertoires": {"owner_user_id"},
             "repertoire_ops": {"actor_user_id"}, "position_threads": {"created_by"},
             "position_messages": {"author_id"}, "training_sessions": {"owner_user_id"},
             "training_progress": {"owner_user_id"}, "train_reviews": {"owner_user_id"}}


def _old_type(table: str, column: str):
    """(SQL type, hex?) of a column before this revision."""
    if column in _VARCHAR32.get(table, ()):
        return sa.String(length=32), True
    if column in _VARCHAR64.get(table, ()):
        return sa.String(length=64), False
    return sa.Text(), column in _HEX_TEXT.get(table, ())


_UUID = re.compile(
    r"^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", re.I
)
_HEX_TOKEN = re.compile(r"(?<![0-9A-Za-z-])[0-9a-f]{32}(?![0-9A-Za-z-])")


def _q(name: str) -> str:
    return '"{0}"'.format(name)


def _is_pg(bind) -> bool:
    return bind.dialect.name == "postgresql"


def _already_native(bind) -> bool:
    column = next(c for c in sa.inspect(bind).get_columns("users") if c["name"] == "id")
    if _is_pg(bind):
        return isinstance(column["type"], sa.Uuid) or str(column["type"]).upper() == "UUID"
    return str(column["type"]).upper() == "CHAR(32)"


def _check_ids(bind) -> set[str]:
    """Every id must parse as a UUID; return the ids stored in hex form."""
    hex_ids: set[str] = set()
    bad = []
    for table, columns in ID_COLUMNS.items():
        for column in columns:
            rows = bind.execute(sa.text(
                "SELECT DISTINCT {c} FROM {t} WHERE {c} IS NOT NULL".format(c=_q(column), t=_q(table))
            ))
            examples = []
            for (value,) in rows:
                if not _UUID.match(value):
                    examples.append(value)
                elif "-" not in value:
                    hex_ids.add(value.lower())
            if examples:
                bad.append("{0}.{1}: {2} value(s) such as {3!r}".format(
                    table, column, len(examples), examples[:3]))
    if bad:
        raise RuntimeError("ids that are not UUIDs; nothing was changed:\n" + "\n".join(bad))
    return hex_ids


def _rewrite_json(bind, hex_ids: set[str]) -> None:
    """Rewrite hex ids mentioned in JSON columns to their dashed form."""
    if not hex_ids:
        return
    inspector = sa.inspect(bind)

    def dashed(match: re.Match) -> str:
        token = match.group(0)
        return str(uuid.UUID(token)) if token in hex_ids else token

    for table in inspector.get_table_names():
        key = inspector.get_pk_constraint(table)["constrained_columns"]
        for column in inspector.get_columns(table):
            name = column["name"]
            if not name.endswith("_json"):
                continue
            match_hex = "{c} ~ '[0-9a-f]{{32}}'" if _is_pg(bind) else "{c} IS NOT NULL"
            rows = bind.execute(sa.text("SELECT {k}, {c} FROM {t} WHERE {w}".format(
                k=", ".join(_q(k) for k in key), c=_q(name), t=_q(table),
                w=match_hex.format(c=_q(name)),
            ))).all()
            update = sa.text("UPDATE {t} SET {c} = :value WHERE {w}".format(
                t=_q(table), c=_q(name),
                w=" AND ".join("{0} = :k{1}".format(_q(k), i) for i, k in enumerate(key)),
            ))
            for row in rows:
                value = row[-1]
                new = _HEX_TOKEN.sub(dashed, value)
                if new != value:
                    params = {"value": new}
                    params.update({"k{0}".format(i): row[i] for i in range(len(key))})
                    bind.execute(update, params)


def _id_foreign_keys(bind) -> list[tuple[str, dict]]:
    inspector = sa.inspect(bind)
    found = []
    for table, columns in ID_COLUMNS.items():
        for fk in inspector.get_foreign_keys(table):
            if set(fk["constrained_columns"]) & set(columns):
                found.append((table, fk))
    return found


def _convert_postgres(bind, to_uuid: bool) -> None:
    fks = _id_foreign_keys(bind)
    for table, fk in fks:
        op.drop_constraint(fk["name"], table, type_="foreignkey")
    for table, columns in ID_COLUMNS.items():
        changes = []
        for column in columns:
            if to_uuid:
                changes.append("ALTER COLUMN {c} TYPE uuid USING {c}::uuid".format(c=_q(column)))
                continue
            old, hex_form = _old_type(table, column)
            value = "replace({c}::text, '-', '')" if hex_form else "{c}::text"
            changes.append("ALTER COLUMN {c} TYPE {t} USING {v}".format(
                c=_q(column), t=old.compile(dialect=bind.dialect), v=value.format(c=_q(column))))
        bind.execute(sa.text("ALTER TABLE {0} {1}".format(_q(table), ", ".join(changes))))
    for table, fk in fks:
        op.create_foreign_key(
            fk["name"], table, fk["referred_table"], fk["constrained_columns"], fk["referred_columns"],
            ondelete=(fk.get("options") or {}).get("ondelete"),
        )


def _convert_sqlite(bind, to_uuid: bool) -> None:
    for table, columns in ID_COLUMNS.items():
        for column in columns:
            if to_uuid:
                value = "lower(replace({c}, '-', ''))"
            elif _old_type(table, column)[1]:
                value = "{c}"
            else:
                value = ("substr({c},1,8)||'-'||substr({c},9,4)||'-'||substr({c},13,4)||'-'"
                         "||substr({c},17,4)||'-'||substr({c},21)")
            bind.execute(sa.text("UPDATE {t} SET {c} = {v} WHERE {c} IS NOT NULL".format(
                t=_q(table), c=_q(column), v=value.format(c=_q(column)))))
        with op.batch_alter_table(table, recreate="always") as batch_op:
            for column in columns:
                batch_op.alter_column(
                    column, type_=sa.CHAR(32) if to_uuid else _old_type(table, column)[0])


def upgrade():
    bind = op.get_bind()
    if not _already_native(bind):
        hex_ids = _check_ids(bind)
        _rewrite_json(bind, hex_ids)
        if _is_pg(bind):
            _convert_postgres(bind, to_uuid=True)
        else:
            _convert_sqlite(bind, to_uuid=True)
    if any(c["name"] == "priority" for c in sa.inspect(bind).get_columns("opening_nodes")):
        with op.batch_alter_table("opening_nodes") as batch_op:
            batch_op.drop_column("priority")


def downgrade():
    bind = op.get_bind()
    with op.batch_alter_table("opening_nodes") as batch_op:
        batch_op.add_column(sa.Column("priority", sa.Float(), nullable=False, server_default="0"))
    if _is_pg(bind):
        _convert_postgres(bind, to_uuid=False)
    else:
        _convert_sqlite(bind, to_uuid=False)
