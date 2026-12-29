"""A guest signs in to an existing account: their work joins the account's.

Most rows simply change owner. Three hold a history that both sides may have
begun: the day streak, the count of finished sessions, and the memory of a card.
Those are joined, so nothing trained as a guest is lost and nothing the account
already had is replaced by less.
"""
from __future__ import annotations

from fsrs import Rating
from sqlalchemy.engine import Connection

from prepforge_chess.core.models import TrainingProgress
from prepforge_chess.services import streak
from prepforge_chess.services.progress import scheduling_reach
from prepforge_chess.services.srs import is_flagged_miss, review
from prepforge_chess.storage.repositories.lifecycle import adopt_owner_data
from prepforge_chess.storage.repositories.settings import PLAYED_SESSIONS_KEY
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository


def _add(ours, theirs):
    return sum(count for count in (ours, theirs) if isinstance(count, int)) or None


_JOINED_SETTINGS = {streak.STREAK_KEY: streak.merge, PLAYED_SESSIONS_KEY: _add}


def adopt_owner(conn: Connection, source: str, target: str) -> None:
    """Does not commit; the caller deletes ``source`` in the same transaction."""
    repo = WorkspaceRepository(conn.engine)
    for key, join in _JOINED_SETTINGS.items():
        theirs = repo.lock_user_setting(conn, source, key)
        ours = repo.lock_user_setting(conn, target, key)
        repo.write_user_setting(conn, target, key, join(ours, theirs))
    both = repo.shared_cards(conn, source, target)
    adopt_owner_data(conn, source, target)
    if not both:
        return
    reach = scheduling_reach(repo.scheduling_rows(target, conn=conn))
    for key, (theirs, ours) in both.items():
        joined = _join_card(repo, conn, target, ours, theirs, reach.get(key))
        if joined is not ours:
            repo.write_training_progress(conn, progress=joined, owner_user_id=target)


def _join_card(repo, conn, target, ours: TrainingProgress, theirs: TrainingProgress, reach) -> TrainingProgress:
    """One memory from both review logs, replayed in the order they were given. A
    log that does not reach back to the first answer can't be replayed; then the
    side that knows the move better stands."""
    reviews = repo.card_reviews(conn, target, ours.card_key)
    if len(reviews) == ours.attempts + theirs.attempts:
        joined = TrainingProgress(node_id="", card_key=ours.card_key)
        for reviewed_at, rating in reviews:
            joined = review(joined, Rating(rating), now=reviewed_at, reach=reach)
    else:
        joined = max(ours, theirs, key=lambda side: (side.stability or 0.0, side.attempts))
    flagged = [side.due_at for side in (ours, theirs) if is_flagged_miss(side)]
    if flagged and (joined.last_reviewed_at is None or max(flagged) >= joined.last_reviewed_at):
        joined.due_at = max(flagged)
    return joined
