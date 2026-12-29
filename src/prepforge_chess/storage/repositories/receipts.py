"""Receipts persistence."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from sqlalchemy import delete, func, or_, select
from sqlalchemy.engine import Connection
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.common import _bool_to_int, _insert
from prepforge_chess.storage.repositories.base import Repository


# How long an answer may wait on a device before it is sent. A receipt older than
# that guards nothing: the sync no longer takes an answer from before it.
RECEIPT_DAYS = 90


def receipt_cutoff(now: Optional[datetime] = None) -> datetime:
    return (now or datetime.now(timezone.utc)) - timedelta(days=RECEIPT_DAYS)


class ReceiptRepository(Repository):
    def get_attempt_receipt(
        self, session_id: str, attempt_uuid: str
    ) -> Optional[Dict[str, Any]]:
        with self.engine.connect() as conn:
            row = conn.execute(
                select(t.train_attempt_receipts).where(
                    t.train_attempt_receipts.c.session_id == session_id,
                    t.train_attempt_receipts.c.attempt_uuid == attempt_uuid,
                )
            ).mappings().first()
        if row is None:
            return None
        return {
            "session_id": row["session_id"],
            "attempt_uuid": row["attempt_uuid"],
            "node_id": row["node_id"],
            "correct": bool(row["correct"]),
        }

    def record_attempt_receipt(
        self, conn: Connection, *, session_id: str, attempt_uuid: str, node_id: str, correct: bool
    ) -> bool:
        """Claim an attempt atomically; return False when its UUID already exists."""
        result = conn.execute(
            _insert(conn, t.train_attempt_receipts).values(
                session_id=session_id,
                attempt_uuid=attempt_uuid,
                node_id=node_id,
                correct=_bool_to_int(correct),
                created_at=datetime.now(timezone.utc),
            ).on_conflict_do_nothing(
                index_elements=[
                    t.train_attempt_receipts.c.session_id,
                    t.train_attempt_receipts.c.attempt_uuid,
                ]
            ).returning(t.train_attempt_receipts.c.attempt_uuid)
        )
        return result.first() is not None

    def attempt_receipts(
        self, conn: Connection, session_id: str, attempt_uuids: List[Optional[str]]
    ) -> Dict[Optional[str], Tuple[str, int]]:
        """``attempt_uuid -> (node_id, correct)`` for the attempts already claimed."""
        r = t.train_attempt_receipts
        return {row.attempt_uuid: (row.node_id, row.correct) for row in conn.execute(
            select(r.c.attempt_uuid, r.c.node_id, r.c.correct)
            .where(r.c.session_id == session_id, r.c.attempt_uuid.in_(attempt_uuids))
        )}

    def claimed_attempt(self, conn: Connection, session_id: str, attempt_uuid: str) -> Any:
        """``(node_id, correct)`` of an attempt another writer claimed first."""
        r = t.train_attempt_receipts
        return conn.execute(
            select(r.c.node_id, r.c.correct).where(
                r.c.session_id == session_id, r.c.attempt_uuid == attempt_uuid,
            )
        ).one()

    @staticmethod
    def _spent(cutoff: datetime):
        """Too old to be repeated, or of a session that is gone (a sync to it is 404)."""
        r = t.train_attempt_receipts.c
        return or_(r.created_at < cutoff, r.session_id.not_in(select(t.training_sessions.c.id)))

    def count_spent_receipts(self, cutoff: datetime) -> int:
        with self.engine.connect() as conn:
            return conn.scalar(select(func.count()).select_from(t.train_attempt_receipts).where(self._spent(cutoff)))

    def delete_spent_receipts(self, cutoff: datetime) -> int:
        with self.engine.begin() as conn:
            return conn.execute(delete(t.train_attempt_receipts).where(self._spent(cutoff))).rowcount
