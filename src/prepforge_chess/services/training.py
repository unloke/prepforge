from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timezone
from typing import Mapping, Optional, Tuple

from fsrs import Rating

from prepforge_chess.core.models import (
    TrainingProgress,
    TrainingSession,
)
from prepforge_chess.services.srs import is_flagged_miss, is_mastered, rating_for, review
from prepforge_chess.storage.ports import TrainingStore


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def grade_attempt(
    repository: TrainingStore,
    conn,
    session: TrainingSession,
    repertoire_id: str,
    node_id: str,
    *,
    correct: bool,
    hinted: bool,
    owner_user_id: Optional[str],
    answered_at: Optional[datetime] = None,
    utc_offset: Optional[int] = None,
    reach: Mapping[str, float],
) -> Tuple[TrainingSession, TrainingProgress]:
    """Grade a first attempt inside ``conn``'s transaction: read-modify-write the
    progress row under its lock (so a concurrent attempt on the same card is
    never lost to a stale snapshot) and log the review.

    The session tracks the answer as submitted. The shared card follows event
    time, including when another device has already sent a later review."""
    stored = repository.lock_training_progress(
        conn, repertoire_id=repertoire_id, node_id=node_id, owner_user_id=owner_user_id
    )
    now = _utc_now()
    given = answered_at or now
    at = min(now, given if given.tzinfo else given.replace(tzinfo=timezone.utc))
    rating = rating_for(correct, hinted=hinted)
    key = stored.card_key
    repository.write_review(conn, owner_user_id=owner_user_id, card_key=key, rating=rating, reviewed_at=at)
    last = stored.last_reviewed_at or stored.due_at
    if last and at < last:
        # Only late events require reading the history. A never-trained game
        # miss was a due flag. With a preceding answer it becomes a real lapse.
        flagged = is_flagged_miss(stored)
        if flagged and stored.last_reviewed_at is None:
            repository.write_review(conn, owner_user_id=owner_user_id, card_key=key,
                                    rating=Rating.Again, reviewed_at=last)
        updated_progress = TrainingProgress(node_id=node_id, card_key=key)
        for timestamp, score in repository.card_reviews(conn, owner_user_id, key):
            updated_progress = review(updated_progress, Rating(score), now=timestamp, reach=reach.get(key), utc_offset=utc_offset)
        if flagged:
            updated_progress = replace(updated_progress, due_at=last)
    else:
        updated_progress = review(stored, rating, now=at, reach=reach.get(key), utc_offset=utc_offset)
    repository.write_training_progress(conn, progress=updated_progress, owner_user_id=owner_user_id)
    recalled = correct and not hinted
    mistakes = list(session.mistakes)
    mastered = list(session.mastered_nodes)

    if correct:
        if node_id in mistakes:
            mistakes.remove(node_id)
        if recalled and node_id not in mastered and is_mastered(updated_progress):
            mastered.append(node_id)
    else:
        if node_id not in mistakes:
            mistakes.append(node_id)

    updated_session = replace(
        session,
        mistakes=mistakes,
        mastered_nodes=mastered,
        current_node_id=node_id,
        updated_at=now,
    )
    return updated_session, updated_progress
