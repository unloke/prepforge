"""Training persistence."""
from __future__ import annotations

from contextlib import nullcontext
from datetime import datetime, timezone
from typing import Any, Dict, List, Mapping, Optional
from sqlalchemy import or_, and_, case, func, literal, select, update
from sqlalchemy.engine import Connection
from prepforge_chess.core.models import TrainingMode, TrainingProgress, TrainingSession
from prepforge_chess.core.sr_config import SR_CONFIG, STATE_RELEARNING, STATE_REVIEW
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.common import _insert, _json_dump, _json_load, _upsert
from prepforge_chess.storage.repositories.settings import SettingsRepository
from prepforge_chess.storage.repositories.settings import PLAYED_SESSIONS_KEY, REVIEW_ARCHIVE_KEY, prune_review_archive


# Collected once: the row's shape does not depend on the caller's lookup.
_PROGRESS_COLUMNS = tuple(t.training_progress.c)
_FSRS_COLUMNS = ("state", "step", "stability", "difficulty", "lapses")


class TrainingRepository(SettingsRepository):
    def due_counts_by_repertoire(
        self, owner_user_id: str, *, now: Optional[datetime] = None
    ) -> Dict[str, int]:
        return {rep_id: counts["due"] for rep_id, counts in
                self.mastery_counts_by_repertoire(owner_user_id, now=now).items()}

    def due_windows_by_repertoire(
        self, owner_user_id: str, *, repertoire_ids: set[str], now: datetime, until: datetime,
    ) -> Dict[str, Dict[str, int]]:
        if not repertoire_ids:
            return {}
        return self._progress_counts_by_repertoire(
            owner_user_id, now=now, due_until=until, repertoire_ids=repertoire_ids,
        )

    def mastery_counts_by_repertoire(
        self, owner_user_id: str, *, now: Optional[datetime] = None,
        conn: Optional[Connection] = None,
    ) -> Dict[str, Dict[str, int]]:
        return self._progress_counts_by_repertoire(owner_user_id, now=now, conn=conn)

    def _progress_counts_by_repertoire(
        self, owner_user_id: str, *, now: Optional[datetime] = None,
        conn: Optional[Connection] = None, due_until: Optional[datetime] = None,
        repertoire_ids: Optional[set[str]] = None,
    ) -> Dict[str, Dict[str, int]]:
        """All exclusive mastery buckets in one owner-scoped statement/snapshot.

        Match node_mastery precedence over reachable own-side nodes. Only static
        tree coverage (shallow_lines) remains cached in the listing.
        """
        tp = t.training_progress
        nodes = t.opening_nodes
        now = now or datetime.now(timezone.utc)
        # The walk is scoped to THIS owner's repertoires. The outer query already
        # scopes progress to owner_user_id and node ids are globally unique, so the
        # scope cannot change the counts — it only keeps the recursion off
        # every other tenant's trees (the Library listing runs this per owner).
        owner_reps = select(t.repertoires.c.id).where(
            t.repertoires.c.owner_user_id == owner_user_id
        )
        if repertoire_ids is not None:
            owner_reps = owner_reps.where(t.repertoires.c.id.in_(repertoire_ids))
        # blocked = 1 once a DISABLED ancestor is on the path (the node's own
        # disabled flag is checked separately below, matching _is_trainable).
        blocked = (
            select(nodes.c.id.label("id"), nodes.c.repertoire_id, literal(0).label("blocked"))
            .where(nodes.c.parent_id.is_(None))
            .where(nodes.c.repertoire_id.in_(owner_reps))
            .cte("effective_nodes", recursive=True)
        )
        blocked = blocked.union_all(
            select(
                nodes.c.id,
                nodes.c.repertoire_id,
                case(
                    (blocked.c.blocked > 0, literal(1)),
                    (nodes.c.is_enabled == 0, literal(1)),
                    else_=literal(0),
                ),
            )
            .where(nodes.c.parent_id == blocked.c.id)
            # Carry ownership down the tree and use both columns of the existing
            # (repertoire_id, parent_id) index instead of scanning a repertoire
            # for each parent in the recursive step.
            .where(nodes.c.repertoire_id == blocked.c.repertoire_id)
        )
        # srs.is_weak / srs.is_mastered, in SQL.
        stability = func.coalesce(tp.c.stability, 0.0)
        is_weak = and_(
            tp.c.attempts >= 2,
            or_(tp.c.state == STATE_RELEARNING, stability < SR_CONFIG.weak_stability_days),
        )
        is_mastered = and_(tp.c.state == STATE_REVIEW, stability >= SR_CONFIG.mastered_stability_days)

        def state_at(deadline):
            return case(
                (or_(tp.c.attempts.is_(None), tp.c.attempts <= 0), "untrained"),
                (is_weak, "weak"),
                (tp.c.due_at <= deadline, "due"),
                (is_mastered, "mastered"),
                else_="learning",
            )

        state = state_at(now)
        states = ("mastered", "learning", "due", "weak", "untrained")
        aggregates = [func.sum(case((state == name, 1), else_=0)).label(name) for name in states]
        if due_until is not None:
            aggregates.append(func.sum(case((state_at(due_until) == "due", 1), else_=0)).label("due_until"))
        stmt = (
            select(nodes.c.repertoire_id, *aggregates)
            .select_from(nodes.join(blocked, blocked.c.id == nodes.c.id).outerjoin(
                tp, and_(tp.c.node_id == nodes.c.id, tp.c.repertoire_id == nodes.c.repertoire_id,
                         tp.c.owner_user_id == owner_user_id)
            ))
            .where(blocked.c.blocked == 0)
            .where(nodes.c.is_enabled == 1)
            .where(nodes.c.is_user_prepared_move == 1)
            .where(nodes.c.uci.is_not(None))
            .group_by(nodes.c.repertoire_id)
        )
        with nullcontext(conn) if conn is not None else self.engine.connect() as conn:
            rows = conn.execute(stmt).mappings().all()
        out = {}
        for row in rows:
            counts = {name: int(row[name]) for name in states}
            if due_until is not None:
                counts["due_until"] = int(row["due_until"])
            counts["trainable"] = sum(counts[name] for name in states)
            counts["mastery_pct"] = (round(counts["mastered"] / counts["trainable"] * 100)
                                     if counts["trainable"] else 0)
            out[row["repertoire_id"]] = counts
        return out

    def iter_owner_training_progress(self, owner_user_id: str):
        """Raw progress rows across all repertoires (account export, F-05)."""
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(*_PROGRESS_COLUMNS).where(
                    t.training_progress.c.owner_user_id == owner_user_id
                )
             .execution_options(yield_per=100)).mappings()
            for row in rows:
                yield {
                    "repertoire_id": row["repertoire_id"],
                    "node_id": row["node_id"],
                    "attempts": row["attempts"],
                    "correct_attempts": row["correct_attempts"],
                    "last_reviewed_at": row["last_reviewed_at"],
                    "due_at": row["due_at"],
                    **{name: row[name] for name in _FSRS_COLUMNS},
                }

    def iter_owner_train_reviews(self, owner_user_id: str):
        """Every graded answer, oldest first (account export, F-05)."""
        tr = t.train_reviews
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(tr.c.node_id, tr.c.rating, tr.c.reviewed_at)
                .where(tr.c.owner_user_id == owner_user_id)
                .order_by(tr.c.id)
                .execution_options(yield_per=100)
            ).mappings()
            for row in rows:
                yield dict(row)

    def iter_owner_training_sessions(self, owner_user_id: str):
        """The user's session summaries, on their own and shared repertoires (account export, F-05)."""
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(t.training_sessions)
                .where(t.training_sessions.c.owner_user_id == owner_user_id)
             .execution_options(yield_per=100)).mappings()
            for row in rows:
                yield {
                    "id": row["id"],
                    "repertoire_id": row["repertoire_id"],
                    "mode": row["mode"],
                    "current_index": row["current_index"],
                    "mistakes": _json_load(row["mistakes_json"], []),
                    "mastered_nodes": _json_load(row["mastered_nodes_json"], []),
                    "created_at": row["created_at"],
                    "updated_at": row["updated_at"],
                }

    def restart_training_session(self, session: TrainingSession, owner: str | None) -> None:
        """Count a replaced played generation and install its successor atomically.

        Reread under a row lock: overlapping Starts must not both count the same
        generation. A partially answered first card has a current_node_id even
        though current_index is still zero.
        """
        with self.engine.begin() as conn:
            existing = self.lock_training_session(conn, session_id=session.id)
            if owner and existing and (
                existing.current_index > 0 or existing.current_node_id
                or existing.mistakes or existing.mastered_nodes
            ):
                cur = self.lock_user_setting(conn, owner, PLAYED_SESSIONS_KEY, 0)
                count = cur if isinstance(cur, int) and cur >= 0 else 0
                self.write_user_setting(conn, owner, PLAYED_SESSIONS_KEY, count + 1)
            self.write_training_session(conn, session)

    def save_training_session(self, session: TrainingSession) -> None:
        with self.engine.begin() as conn:
            self.write_training_session(conn, session)

    def write_training_session(self, conn: Connection, session: TrainingSession) -> None:
        """Conn-scoped ``save_training_session``: run inside the caller's
        transaction so the session write commits together with related writes
        (attempt receipts, progress rows)."""
        values = {
                "id": session.id,
                "repertoire_id": session.repertoire_id,
                "owner_user_id": session.owner_user_id,
                "mode": session.mode.value,
                "scope": session.scope,
                "line_order_json": _json_dump(session.line_order),
                "current_index": session.current_index,
                "current_node_id": session.current_node_id,
                "mistakes_json": _json_dump(session.mistakes),
                "mastered_nodes_json": _json_dump(session.mastered_nodes),
                "seed": session.seed,
                "created_at": session.created_at,
                "updated_at": session.updated_at,
                "state_version": 1,
        }
        stmt = _insert(conn, t.training_sessions).values(values)
        updates = {key: stmt.excluded[key] for key in values if key not in {"id", "owner_user_id", "state_version"}}
        updates["state_version"] = t.training_sessions.c.state_version + 1
        stmt = stmt.on_conflict_do_update(index_elements=["id"], set_=updates)
        session.state_version = conn.execute(
            stmt.returning(t.training_sessions.c.state_version)
        ).scalar_one()

    def load_training_session(self, session_id: str) -> Optional[TrainingSession]:
        with self.engine.connect() as conn:
            row = conn.execute(
                select(t.training_sessions).where(t.training_sessions.c.id == session_id)
            ).mappings().first()
        return self._training_session_from_row(row) if row is not None else None

    def load_latest_training_session(
        self,
        repertoire_id: str,
        owner_user_id: str,
        mode: Optional[TrainingMode] = None,
        scope: Optional[str] = None,
    ) -> Optional[TrainingSession]:
        stmt = (
            select(t.training_sessions)
            .where(
                t.training_sessions.c.repertoire_id == repertoire_id,
                t.training_sessions.c.owner_user_id == owner_user_id,
            )
            .order_by(t.training_sessions.c.updated_at.desc())
            .limit(1)
        )
        if mode is not None:
            stmt = stmt.where(t.training_sessions.c.mode == mode.value)
        if scope is not None:
            stmt = stmt.where(t.training_sessions.c.scope == scope)
        with self.engine.connect() as conn:
            row = conn.execute(stmt).mappings().first()
        return self._training_session_from_row(row) if row is not None else None

    def lock_training_session(
        self,
        conn: Connection,
        *,
        session_id: str,
    ) -> Optional[TrainingSession]:
        """Read-modify-write handle on one session row inside an open transaction.

        Reads the row FOR UPDATE so concurrent updaters of the same session
        serialise here (PostgreSQL) and each computes from the other's committed
        state instead of a pre-transaction snapshot — a full-row upsert built
        from a stale snapshot silently clobbers the other sync's mistakes,
        mastered nodes, and position. Follow up with ``write_training_session``
        before the transaction ends. Returns None when the row is absent."""
        # SQLite has no FOR UPDATE. Acquire its writer lock before reading the
        # session so file-backed concurrent requests cannot use stale state.
        if conn.dialect.name == "sqlite":
            conn.execute(update(t.training_sessions).where(
                t.training_sessions.c.id == session_id
            ).values(state_version=t.training_sessions.c.state_version))
        row = (
            conn.execute(
                select(t.training_sessions)
                .where(t.training_sessions.c.id == session_id)
                .with_for_update()
            )
            .mappings()
            .first()
        )
        return self._training_session_from_row(row) if row is not None else None

    def save_training_progress(
        self,
        repertoire_id: str,
        progress: TrainingProgress,
        *,
        owner_user_id: str,
    ) -> None:
        with self.engine.begin() as conn:
            self.write_training_progress(
                conn,
                repertoire_id=repertoire_id,
                progress=progress,
                owner_user_id=owner_user_id,
            )

    def write_training_progress(
        self,
        conn: Connection,
        *,
        repertoire_id: str,
        progress: TrainingProgress,
        owner_user_id: str,
    ) -> None:
        """Conn-scoped ``save_training_progress``: run inside the caller's
        transaction so the progress write commits together with related writes
        (attempt receipts, ingest ledgers)."""
        _upsert(
            conn,
            t.training_progress,
            {
                "owner_user_id": owner_user_id,
                "repertoire_id": repertoire_id,
                "node_id": progress.node_id,
                "attempts": progress.attempts,
                "correct_attempts": progress.correct_attempts,
                "last_reviewed_at": progress.last_reviewed_at,
                "due_at": progress.due_at,
                **{name: getattr(progress, name) for name in _FSRS_COLUMNS},
            },
            conflict=[t.training_progress.c.owner_user_id, t.training_progress.c.node_id],
            update_cols=(
                "repertoire_id", "attempts", "correct_attempts", "last_reviewed_at", "due_at", *_FSRS_COLUMNS,
            ),
        )

    def write_review(
        self, conn: Connection, *, owner_user_id: str, node_id: str, rating: int, reviewed_at: datetime,
    ) -> None:
        """Log one graded answer in the caller's transaction."""
        conn.execute(t.train_reviews.insert().values(
            owner_user_id=owner_user_id, node_id=node_id, rating=int(rating), reviewed_at=reviewed_at,
        ))

    def lock_training_progress(
        self,
        conn: Connection,
        *,
        repertoire_id: str,
        node_id: str,
        owner_user_id: str,
    ) -> TrainingProgress:
        """Read-modify-write handle on one progress row inside an open transaction.

        Insert-claims the row when absent (``ON CONFLICT DO NOTHING``) and then
        reads it FOR UPDATE. On PostgreSQL concurrent updaters of the same node
        serialise here and each computes from the other's committed values, so
        parallel attempts can never lose an update; when the row was missing the
        racing inserter blocks on the claim instead of blind-overwriting. Returns
        a zeroed progress for a freshly claimed row. Follow up with
        ``write_training_progress`` before the transaction ends.
        """
        conn.execute(
            _insert(conn, t.training_progress)
            .values(
                owner_user_id=owner_user_id,
                repertoire_id=repertoire_id,
                node_id=node_id,
                attempts=0,
                correct_attempts=0,
                last_reviewed_at=None,
                due_at=None,
            )
            .on_conflict_do_nothing(
                index_elements=[t.training_progress.c.owner_user_id, t.training_progress.c.node_id]
            )
        )
        row = conn.execute(
            select(*_PROGRESS_COLUMNS)
            .where(
                t.training_progress.c.owner_user_id == owner_user_id,
                t.training_progress.c.repertoire_id == repertoire_id,
                t.training_progress.c.node_id == node_id,
            )
            .with_for_update()
        ).mappings().first()
        return self._training_progress_from_row(row)

    def load_training_progress(
        self,
        repertoire_id: str,
        node_id: str,
        *,
        owner_user_id: str,
    ) -> Optional[TrainingProgress]:
        with self.engine.connect() as conn:
            row = conn.execute(
                select(*_PROGRESS_COLUMNS).where(
                    t.training_progress.c.owner_user_id == owner_user_id,
                    t.training_progress.c.repertoire_id == repertoire_id,
                    t.training_progress.c.node_id == node_id,
                )
            ).mappings().first()
        if row is None:
            return None
        return self._training_progress_from_row(row)

    def list_training_progress(
        self,
        repertoire_id: str,
        *,
        owner_user_id: str,
    ) -> List[TrainingProgress]:
        """All stored progress rows for a repertoire (for heatmap / due queue)."""
        return self.list_training_progress_for_repertoires(
            [repertoire_id], owner_user_id=owner_user_id,
        ).get(repertoire_id, [])

    def list_training_progress_for_repertoires(
        self, repertoire_ids: List[str], *, owner_user_id: str,
    ) -> Dict[str, List[TrainingProgress]]:
        if not repertoire_ids:
            return {}
        tp = t.training_progress
        owner_cond = tp.c.owner_user_id == owner_user_id
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(tp).where(tp.c.repertoire_id.in_(repertoire_ids), owner_cond)
            ).mappings().all()
        grouped: Dict[str, List[TrainingProgress]] = {}
        for row in rows:
            grouped.setdefault(row["repertoire_id"], []).append(self._training_progress_from_row(row))
        return grouped

    def recent_reviews_on_nodes(
        self, conn: Connection, node_ids: List[str], *, since: datetime,
        repertoire_id: Optional[str] = None,
    ) -> List[Any]:
        """``(owner_user_id, last_reviewed_at)`` of progress on these nodes
        reviewed since ``since``: what a node delete would cascade away."""
        tp = t.training_progress
        where = [tp.c.node_id.in_(node_ids), tp.c.last_reviewed_at >= since]
        if repertoire_id is not None:
            where = [tp.c.repertoire_id == repertoire_id, *where]
        return conn.execute(select(tp.c.owner_user_id, tp.c.last_reviewed_at).where(*where)).all()

    def release_session_cursors(self, conn: Connection, node_ids: List[str]) -> None:
        """Clear live sessions' ``current_node_id`` on these nodes: the reference
        does not cascade, so it would block deleting them."""
        conn.execute(
            update(t.training_sessions)
            .where(t.training_sessions.c.current_node_id.in_(node_ids))
            .values(current_node_id=None)
        )

    def archive_reviews(self, conn: Connection, reviewed, week_ago: datetime) -> None:
        """Keep this week's review timestamps of rows about to be deleted, so the
        dashboard's 7-day review count does not drop. ``reviewed`` rows are
        ``(owner_user_id, last_reviewed_at)``."""
        by_owner: Dict[str, List[str]] = {}
        for owner, stamp in reviewed:
            if owner:
                by_owner.setdefault(owner, []).append(stamp.isoformat())
        for owner, stamps in sorted(by_owner.items()):
            cur = self.lock_user_setting(conn, owner, REVIEW_ARCHIVE_KEY, [])
            self.write_user_setting(conn, owner, REVIEW_ARCHIVE_KEY, prune_review_archive(
                (cur if isinstance(cur, list) else []) + stamps, week_ago.isoformat()
            ))

    def archive_repertoire_training(self, conn: Connection, repertoire_id: str, week_ago: datetime) -> None:
        """The dashboard counts sessions and this week's reviews through the
        repertoire's rows, so deleting the repertoire must move those counts into
        each trainer's archives first (same as deleting nodes)."""
        tp = t.training_progress
        reviewed = conn.execute(
            select(tp.c.owner_user_id, tp.c.last_reviewed_at).where(
                tp.c.repertoire_id == repertoire_id,
                tp.c.last_reviewed_at.is_not(None),
                tp.c.last_reviewed_at >= week_ago,
            )
        ).all()
        self.archive_reviews(conn, reviewed, week_ago)
        ts = t.training_sessions
        sessions_by_owner = conn.execute(
            select(ts.c.owner_user_id, func.count())
            .where(ts.c.repertoire_id == repertoire_id)
            .group_by(ts.c.owner_user_id)
            .order_by(ts.c.owner_user_id)
        ).all()
        for owner, sessions in sessions_by_owner:
            cur = self.lock_user_setting(conn, owner, PLAYED_SESSIONS_KEY, 0)
            self.write_user_setting(
                conn, owner, PLAYED_SESSIONS_KEY,
                (cur if isinstance(cur, int) and cur >= 0 else 0) + sessions,
            )

    def _training_session_from_row(self, row: Mapping[str, Any]) -> TrainingSession:
        created_at = row["created_at"]
        updated_at = row["updated_at"]
        return TrainingSession(
            id=row["id"],
            repertoire_id=row["repertoire_id"],
            owner_user_id=row["owner_user_id"],
            mode=TrainingMode(row["mode"]),
            scope=row["scope"],
            line_order=_json_load(row["line_order_json"], []),
            current_index=row["current_index"],
            current_node_id=row["current_node_id"],
            mistakes=_json_load(row["mistakes_json"], []),
            mastered_nodes=_json_load(row["mastered_nodes_json"], []),
            created_at=created_at,
            updated_at=updated_at,
            seed=row["seed"],
            state_version=row["state_version"],
        )

    def _training_progress_from_row(self, row: Mapping[str, Any]) -> TrainingProgress:
        return TrainingProgress(
            node_id=row["node_id"],
            attempts=row["attempts"],
            correct_attempts=row["correct_attempts"],
            last_reviewed_at=row["last_reviewed_at"],
            due_at=row["due_at"],
            **{name: row[name] for name in _FSRS_COLUMNS},
        )
