"""Settings persistence."""
from __future__ import annotations

import json
from typing import Callable, Any, Dict
from sqlalchemy import delete, select
from sqlalchemy.engine import Connection
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.common import _insert, _json_load, _setting_row
from prepforge_chess.storage.repositories.base import Repository
import logging


logger = logging.getLogger(__name__)


PLAYED_SESSIONS_KEY = "recap.replaced_sessions"
BUILD_RECEIPT_PREFIX = "build-receipt:"
EDIT_RECEIPT_PREFIX = BUILD_RECEIPT_PREFIX + "edits:"
# An edit whose answer was lost is sent again after whatever other tabs wrote.
BUILD_RECEIPTS_KEPT = 128
# The revision a user last marked read, per repertoire.
ACTIVITY_SEEN = "activity.seen."


class SettingsRepository(Repository):
    def get_user_setting(self, user_id: str, key: str, default: Any = None) -> Any:
        return self.get_user_settings(user_id, (key,)).get(key, default)

    def get_user_settings(self, user_id: str, keys: tuple[str, ...]) -> Dict[str, Any]:
        settings = t.user_settings
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(settings.c.key, settings.c.value_json).where(
                    settings.c.user_id == user_id,
                    settings.c.key.in_(keys),
                )
            ).all()
        values = {}
        for key, value in rows:
            try:
                values[key] = json.loads(value)
            except (json.JSONDecodeError, TypeError):
                logger.warning("Invalid stored setting JSON user=%s key=%s", user_id, key)
        return values

    def set_user_setting(self, user_id: str, key: str, value: Any) -> None:
        """Upsert one setting row. A ``None`` value deletes the key."""
        with self.engine.begin() as conn:
            self.write_user_setting(conn, user_id, key, value)

    def write_user_setting(self, conn: Connection, user_id: str, key: str, value: Any) -> None:
        """Conn-scoped ``set_user_setting``: run inside the caller's transaction so
        the setting write commits together with related domain writes. A ``None``
        value deletes the key."""
        if value is None:
            conn.execute(
                delete(t.user_settings).where(
                    t.user_settings.c.user_id == user_id,
                    t.user_settings.c.key == key,
                )
            )
            return
        stmt = _insert(conn, t.user_settings).values(_setting_row(user_id, key, value))
        stmt = stmt.on_conflict_do_update(
            index_elements=["user_id", "key"],
            set_={"value_json": stmt.excluded.value_json, "updated_at": stmt.excluded.updated_at},
        )
        conn.execute(stmt)
        if key.startswith(BUILD_RECEIPT_PREFIX):
            stale_keys = (
                select(t.user_settings.c.key)
                .where(
                    t.user_settings.c.user_id == user_id,
                    t.user_settings.c.key.like(f"{BUILD_RECEIPT_PREFIX}%"),
                )
                .order_by(t.user_settings.c.updated_at.desc(), t.user_settings.c.key.desc())
                .offset(BUILD_RECEIPTS_KEPT)
            )
            conn.execute(
                delete(t.user_settings).where(
                    t.user_settings.c.user_id == user_id,
                    t.user_settings.c.key.in_(stale_keys),
                )
            )

    def edit_receipts(self, conn: Connection, user_id: str) -> Dict[str, Any]:
        """What the kept requests of Build's edit queue did: edit id to the revision
        it is part of and the node it made."""
        settings = t.user_settings
        rows = conn.scalars(select(settings.c.value_json).where(
            settings.c.user_id == user_id, settings.c.key.like(f"{EDIT_RECEIPT_PREFIX}%"),
        )).all()
        return {edit_id: did for value in rows for edit_id, did in _json_load(value, {}).items()}

    def write_edit_receipt(self, conn: Connection, user_id: str, did: Dict[str, Any]) -> None:
        if did:
            self.write_user_setting(conn, user_id, EDIT_RECEIPT_PREFIX + next(iter(did)), did)

    def lock_user_setting(
        self, conn: Connection, user_id: str, key: str, default: Any = None
    ) -> Any:
        """Read one setting row FOR UPDATE inside an open transaction.

        Insert-claims the row first when absent (``ON CONFLICT DO NOTHING``) so two
        concurrent transactions can never both act on "unset": on PostgreSQL the
        second inserter blocks on the first and then locks the committed row, which
        serialises the whole read-modify-write. ``default`` is returned when the key
        is unset or unparsable. Callers follow up with ``write_user_setting`` (or
        nothing) before the transaction ends.
        """
        conn.execute(
            _insert(conn, t.user_settings)
            .values(_setting_row(user_id, key, default))
            .on_conflict_do_nothing(
                index_elements=[t.user_settings.c.user_id, t.user_settings.c.key]
            )
        )
        row = conn.execute(
            select(t.user_settings.c.value_json)
            .where(
                t.user_settings.c.user_id == user_id,
                t.user_settings.c.key == key,
            )
            .with_for_update()
        ).mappings().first()
        if row is None:
            return default
        try:
            return json.loads(row["value_json"])
        except (json.JSONDecodeError, TypeError):
            return default

    def mutate_user_setting(
        self, user_id: str, key: str, mutator: "Callable[[Any], Any]"
    ) -> Any:
        """Atomically read-modify-write one setting row.

        ``mutator`` receives the current value (or ``None`` if unset) and returns
        the new one; returning ``None`` deletes the key. Row-locked on Postgres
        so concurrent mutators serialise. Unchanged values skip the write.
        """
        with self.engine.begin() as conn:
            current = self.lock_user_setting(conn, user_id, key)
            new_value = mutator(current)
            if new_value is None or new_value != current:
                self.write_user_setting(conn, user_id, key, new_value)
        return new_value

    def list_owner_settings(self, owner_user_id: str) -> Dict[str, Any]:
        """All stored settings keys for one owner (account export, F-05)."""
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(t.user_settings.c.key, t.user_settings.c.value_json).where(
                    t.user_settings.c.user_id == owner_user_id,
                    ~t.user_settings.c.key.like(f"{BUILD_RECEIPT_PREFIX}%"),
                )
            ).all()
        return {row[0]: _json_load(row[1], None) for row in rows}
