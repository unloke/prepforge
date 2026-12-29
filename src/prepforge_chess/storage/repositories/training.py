"""Training persistence."""
from __future__ import annotations

from contextlib import nullcontext
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any, Dict, List, Mapping, Optional
from sqlalchemy import or_, and_, case, func, literal, select, update
from sqlalchemy.engine import Connection
from prepforge_chess.core.models import TrainingMode, TrainingProgress, TrainingSession
from prepforge_chess.core.sr_config import SR_CONFIG, STATE_RELEARNING, STATE_REVIEW
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.grants import granted_to
from prepforge_chess.storage.repositories.common import _insert, _json_dump, _json_load, _upsert
from prepforge_chess.storage.repositories.settings import PLAYED_SESSIONS_KEY, SettingsRepository


def _card_for_node(repertoire_id: str, node_id: str):
    node = t.opening_nodes.c
    return select(node.card_key).where(node.repertoire_id == repertoire_id, node.id == node_id)


def _progress_for_nodes(owner_user_id: str):
    tp, nodes = t.training_progress, t.opening_nodes
    return (select(tp, nodes.c.id.label("node_id"), nodes.c.repertoire_id)
            .select_from(tp.join(nodes, nodes.c.card_key == tp.c.card_key))
            .where(tp.c.owner_user_id == owner_user_id))


_FSRS_COLUMNS = ("state", "step", "stability", "difficulty", "lapses")


class TrainingRepository(SettingsRepository):
    def recall_rows(
        self, owner_user_id: str, repertoire_ids: list[str], *, conn: Optional[Connection] = None,
    ):
        """One narrow read of the trees and this player's memory of them, for
        repertoires the caller has already cleared (a shared one trains too).
        Disabled branches disconnect."""
        n, tp = t.opening_nodes, t.training_progress
        stmt = (select(n.c.repertoire_id, n.c.id, n.c.parent_id, n.c.card_key,
                       n.c.maia_probability, tp.c.state, tp.c.stability, tp.c.last_reviewed_at)
                .select_from(n.outerjoin(
                    tp, and_(tp.c.card_key == n.c.card_key, tp.c.owner_user_id == owner_user_id)))
                .where(n.c.is_enabled == 1, n.c.repertoire_id.in_(repertoire_ids)))
        with nullcontext(conn) if conn is not None else self.engine.connect() as conn:
            return conn.execute(stmt).all()

    def scheduling_rows(self, owner_user_id: str, *, conn: Optional[Connection] = None):
        """The same active and shared trees for every entry point into training."""
        rep = t.repertoires.c
        shared = select(t.repertoire_access.c.repertoire_id).where(granted_to(owner_user_id))
        ids = select(rep.id).where(
            ((rep.owner_user_id == owner_user_id) & (rep.is_active == 1))
            | (rep.owner_user_id.is_distinct_from(owner_user_id) & rep.id.in_(shared)))
        n = t.opening_nodes.c
        stmt = (select(n.repertoire_id, n.id, n.parent_id, n.card_key, n.maia_probability)
                .where(n.is_enabled == 1, n.repertoire_id.in_(ids)))
        with nullcontext(conn) if conn is not None else self.engine.connect() as conn:
            return conn.execute(stmt).all()

    def due_counts_by_repertoire(
        self, owner_user_id: str, *, now: Optional[datetime] = None
    ) -> Dict[str, int]:
        return {rep_id: counts["due"] for rep_id, counts in
                self.mastery_counts_by_repertoire(owner_user_id, now=now).items()}

    def active_card_counts(
        self, owner_user_id: str, *, repertoire_ids: set[str], now: datetime, until: datetime,
    ) -> Dict[str, int]:
        """One count per card across the dashboard's active repertoires."""
        groups = self._progress_counts(
            owner_user_id, now=now, due_until=until, repertoire_ids=repertoire_ids,
        )
        return groups.get("all", {})

    def mastery_counts_by_repertoire(
        self, owner_user_id: str, *, now: Optional[datetime] = None,
        conn: Optional[Connection] = None,
    ) -> Dict[str, Dict[str, int]]:
        return self._progress_counts(owner_user_id, now=now, conn=conn)

    def _progress_counts(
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
        # A node is blocked once a DISABLED ancestor is on its path (its own
        # disabled flag is checked separately below, matching _is_trainable).
        # Walk down from the disabled nodes only, not from every root: disabled
        # subtrees are few, so the recursion visits a handful of rows instead of
        # the whole tree (the parent_id FK cascades, so every node hangs off its
        # repertoire's root and needs no reachability walk of its own).
        blocked = (
            select(nodes.c.id.label("id"))
            .where(nodes.c.is_enabled == 0)
            .where(nodes.c.repertoire_id.in_(owner_reps))
            .cte("blocked_nodes", recursive=True)
        )
        blocked = blocked.union_all(
            select(nodes.c.id).where(nodes.c.parent_id == blocked.c.id)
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
        # Library groups per repertoire. Dashboard groups the union of
        # active repertoires. Only deduplicate after filtering disabled paths.
        scope = nodes.c.repertoire_id if repertoire_ids is None else literal("all")
        cards = (
            select(scope.label("scope"), nodes.c.card_key)
            .where(nodes.c.repertoire_id.in_(owner_reps))
            .where(nodes.c.id.not_in(select(blocked.c.id)))
            .where(nodes.c.is_enabled == 1)
            .where(nodes.c.card_key.is_not(None))
            .distinct().subquery()
        )
        stmt = (
            select(cards.c.scope, *aggregates)
            .select_from(cards.outerjoin(
                tp, and_(tp.c.card_key == cards.c.card_key, tp.c.owner_user_id == owner_user_id)
            ))
            .group_by(cards.c.scope)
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
            out[row["scope"]] = counts
        return out

    def iter_owner_training_progress(self, owner_user_id: str):
        """Raw progress rows across all repertoires (account export, F-05)."""
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(t.training_progress).where(
                    t.training_progress.c.owner_user_id == owner_user_id
                )
             .execution_options(yield_per=100)).mappings()
            for row in rows:
                yield {
                    "card_key": row["card_key"],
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
                select(tr.c.card_key, tr.c.rating, tr.c.reviewed_at)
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
                progress=replace(progress, card_key=conn.scalar(_card_for_node(repertoire_id, progress.node_id))),
                owner_user_id=owner_user_id,
            )

    def write_training_progress(
        self,
        conn: Connection,
        *,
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
                "card_key": progress.card_key,
                "attempts": progress.attempts,
                "correct_attempts": progress.correct_attempts,
                "last_reviewed_at": progress.last_reviewed_at,
                "due_at": progress.due_at,
                **{name: getattr(progress, name) for name in _FSRS_COLUMNS},
            },
            conflict=[t.training_progress.c.owner_user_id, t.training_progress.c.card_key],
            update_cols=(
                "attempts", "correct_attempts", "last_reviewed_at", "due_at", *_FSRS_COLUMNS,
            ),
        )

    def shared_cards(
        self, conn: Connection, first: str, second: str,
    ) -> Dict[str, tuple[TrainingProgress, TrainingProgress]]:
        """The cards both players have a memory of, each player's in that order."""
        tp = t.training_progress
        sides = []
        for owner, other in ((first, second), (second, first)):
            theirs = select(tp.c.card_key).where(tp.c.owner_user_id == other)
            rows = conn.execute(select(tp, literal("").label("node_id")).where(
                tp.c.owner_user_id == owner, tp.c.card_key.in_(theirs))).mappings()
            sides.append({row["card_key"]: self._training_progress_from_row(row) for row in rows})
        return {key: (progress, sides[1][key]) for key, progress in sides[0].items()}

    def card_reviews(self, conn: Connection, owner_user_id: str, card_key: str):
        r = t.train_reviews.c
        return conn.execute(select(r.reviewed_at, r.rating).where(
            r.owner_user_id == owner_user_id, r.card_key == card_key,
        ).order_by(r.reviewed_at, r.id)).all()

    def write_review(
        self, conn: Connection, *, owner_user_id: str, card_key: str, rating: int, reviewed_at: datetime,
    ) -> None:
        """Log one graded answer in the caller's transaction."""
        conn.execute(t.train_reviews.insert().values(
            owner_user_id=owner_user_id, card_key=card_key, rating=int(rating), reviewed_at=reviewed_at,
        ))

    def lock_training_progress(
        self,
        conn: Connection,
        *,
        repertoire_id: str,
        node_id: str,
        owner_user_id: str,
    ) -> TrainingProgress:
        """Claim and lock the same owner/card row from every move order."""
        tp = t.training_progress
        conn.execute(
            _insert(conn, tp).values(
                owner_user_id=owner_user_id, card_key=_card_for_node(repertoire_id, node_id).scalar_subquery(),
                attempts=0, correct_attempts=0,
            ).on_conflict_do_nothing(index_elements=[tp.c.owner_user_id, tp.c.card_key])
        )
        row = conn.execute(
            _progress_for_nodes(owner_user_id).where(
                t.opening_nodes.c.repertoire_id == repertoire_id, t.opening_nodes.c.id == node_id,
            ).with_for_update(of=tp)
        ).mappings().one()
        return self._training_progress_from_row(row)

    def load_training_progress(
        self, repertoire_id: str, node_id: str, *, owner_user_id: str,
    ) -> Optional[TrainingProgress]:
        with self.engine.connect() as conn:
            row = conn.execute(_progress_for_nodes(owner_user_id).where(
                t.opening_nodes.c.repertoire_id == repertoire_id, t.opening_nodes.c.id == node_id,
            )).mappings().first()
        return self._training_progress_from_row(row) if row else None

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
        with self.engine.connect() as conn:
            rows = conn.execute(
                _progress_for_nodes(owner_user_id).where(t.opening_nodes.c.repertoire_id.in_(repertoire_ids))
            ).mappings().all()
        grouped: Dict[str, List[TrainingProgress]] = {}
        for row in rows:
            grouped.setdefault(row["repertoire_id"], []).append(self._training_progress_from_row(row))
        return grouped

    def release_session_cursors(self, conn: Connection, node_ids: List[str]) -> None:
        """Clear live sessions' ``current_node_id`` on these nodes: the reference
        does not cascade, so it would block deleting them."""
        conn.execute(
            update(t.training_sessions)
            .where(t.training_sessions.c.current_node_id.in_(node_ids))
            .values(current_node_id=None)
        )

    def archive_repertoire_training(self, conn: Connection, repertoire_id: str) -> None:
        """Only sessions cascade with the repertoire. Personal cards survive."""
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
            card_key=row["card_key"],
            attempts=row["attempts"],
            correct_attempts=row["correct_attempts"],
            last_reviewed_at=row["last_reviewed_at"],
            due_at=row["due_at"],
            **{name: row[name] for name in _FSRS_COLUMNS},
        )
