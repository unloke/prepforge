"""Lifecycle persistence."""
from __future__ import annotations

from typing import Dict, Optional
from sqlalchemy import and_, delete, select, true, update
from sqlalchemy.engine import Connection
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.base import Repository
from prepforge_chess.storage.repositories.settings import ACTIVITY_SEEN


def _absent(table, target: str, owner, *keys):
    """Rows whose ``keys`` the target has none of yet (unique per owner)."""
    return and_(*(
        table.c[key].not_in(select(table.c[key]).where(owner == target, table.c[key].is_not(None)))
        | table.c[key].is_(None)
        for key in keys
    ))


def _moves(target: str):
    """Every column that says whose a row is, and which of its rows move. A guest
    has no teams, invites or sign-in of its own to bring; ``NOT_ADOPTED`` names those."""
    progress, games, settings, access = t.training_progress, t.games, t.user_settings, t.repertoire_access
    return (
        (t.repertoires.c.owner_user_id, true()),
        (t.repertoire_ops.c.actor_user_id, true()),
        (t.position_threads.c.created_by, true()),
        (t.position_messages.c.author_id, true()),
        (access.c.created_by, true()),
        (t.training_sessions.c.owner_user_id, true()),
        (t.train_reviews.c.owner_user_id, true()),
        (progress.c.owner_user_id, _absent(progress, target, progress.c.owner_user_id, "card_key")),
        (games.c.owner_user_id, _absent(games, target, games.c.owner_user_id, "lichess_id", "move_signature")),
        (settings.c.user_id, _absent(settings, target, settings.c.user_id, "key")),
    )


NOT_ADOPTED = frozenset({
    "auth_sessions.user_id", "password_reset_tokens.user_id", "linked_accounts.user_id",
    "teams.owner_user_id", "team_members.user_id", "team_invites.created_by_user_id",
    "repertoire_access.user_id", "trained_shares.user_id",
})


def adopt_owner_data(conn: Connection, source: str, target: str) -> None:
    """Move what ``source`` owns to ``target``. Where both have the same game,
    setting or training card, ``target`` keeps its own and the other stays behind;
    ``services.adoption`` joins the ones that hold a history."""
    for column, where in _moves(target):
        conn.execute(update(column.table).where(column == source, where).values({column: target}))


class LifecycleRepository(Repository):
    def delete_owner_data(
        self, owner_user_id: str, *, conn: Optional[Connection] = None
    ) -> Dict[str, int]:
        """Delete everything one owner owns, with per-table counts (F-05).

        User content cascades (games → moves/analysis, repertoires →
        nodes/progress/sessions/receipts); shared engine data (positions,
        evaluation snapshots) is intentionally left to the lifecycle reclaim.
        Sessions and reset tokens go with the account so no live credential
        outlives the deletion; share links die with their repertoire row.

        Pass ``conn`` to run inside a caller-owned transaction (D-05): account
        deletion also removes identity rows through an ORM Session, and two
        independent transactions can leave a half-deleted account ("content
        gone, login still works"). Sharing the connection makes it one unit of
        work that either commits or rolls back whole.
        """
        if conn is not None:
            return self._delete_owner_data(conn, owner_user_id)
        with self.engine.begin() as owned:
            return self._delete_owner_data(owned, owner_user_id)

    def _delete_owner_data(self, conn: Connection, owner_user_id: str) -> Dict[str, int]:
        """Conn-scoped body of :meth:`delete_owner_data` (see there for the contract).

        Children go before parents, scoped by subqueries rather than id lists so
        an owner with any number of rows stays under the bind-parameter caps."""
        games = select(t.games.c.id).where(t.games.c.owner_user_id == owner_user_id)
        reps = select(t.repertoires.c.id).where(t.repertoires.c.owner_user_id == owner_user_id)
        seen = [ACTIVITY_SEEN + rid for rid in conn.scalars(reps)]
        # The user's own sessions, and everyone's on the repertoires going away.
        mine = (t.training_sessions.c.owner_user_id == owner_user_id) | t.training_sessions.c.repertoire_id.in_(reps)
        sessions = select(t.training_sessions.c.id).where(mine)
        steps = (
            ("train_attempt_receipts", t.train_attempt_receipts.c.session_id.in_(sessions)),
            ("train_reviews", t.train_reviews.c.owner_user_id == owner_user_id),
            ("training_progress", t.training_progress.c.owner_user_id == owner_user_id),
            ("training_sessions", mine),
            ("analysis_results", t.analysis_results.c.game_id.in_(games)),
            ("moves", t.moves.c.game_id.in_(games)),
            ("games", t.games.c.owner_user_id == owner_user_id),
            ("opening_nodes", t.opening_nodes.c.repertoire_id.in_(reps)),
            ("repertoire_access", t.repertoire_access.c.repertoire_id.in_(reps)
             | (t.repertoire_access.c.user_id == owner_user_id)),
            ("trained_shares", t.trained_shares.c.repertoire_id.in_(reps)
             | (t.trained_shares.c.user_id == owner_user_id)),
            ("repertoires", t.repertoires.c.owner_user_id == owner_user_id),
            ("user_settings", (t.user_settings.c.user_id == owner_user_id) | t.user_settings.c.key.in_(seen)),
        )
        return {
            name: int(conn.execute(delete(getattr(t, name)).where(where)).rowcount)
            for name, where in steps
        }
