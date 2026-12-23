from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timezone
from typing import Mapping, Optional, Tuple

from prepforge_chess.core.models import (
    TrainingProgress,
    TrainingSession,
)
from prepforge_chess.services.srs import is_mastered, rating_for, review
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
    reach: Mapping[Tuple[str, str], float],
) -> Tuple[TrainingSession, TrainingProgress]:
    """Grade a first attempt inside ``conn``'s transaction: read-modify-write the
    progress row under its lock (so a concurrent attempt on the same card is
    never lost to a stale snapshot) and log the review.

    ``answered_at`` is when the player answered, for an answer synced later
    than it was given. The review is dated then, no earlier than the move's
    stored review and no later than now, so FSRS measures the interval that
    was actually recalled.

    ``reach`` (progress.measured_reach) sets how well this move must be known."""
    stored = repository.lock_training_progress(
        conn, repertoire_id=repertoire_id, node_id=node_id, owner_user_id=owner_user_id
    )
    now = _utc_now()
    reviewed_at = now
    if answered_at is not None:
        given = answered_at if answered_at.tzinfo else answered_at.replace(tzinfo=timezone.utc)
        reviewed_at = min(now, max(given, stored.last_reviewed_at or given))
    session, progress = record_attempt(
        session=session, progress=stored, node_id=node_id, correct=correct, hinted=hinted,
        now=reviewed_at, reach=reach.get((repertoire_id, stored.card_key)),
    )
    session = replace(session, updated_at=now)
    repository.write_training_progress(
        conn, progress=progress, owner_user_id=owner_user_id
    )
    repository.write_review(
        conn, owner_user_id=owner_user_id, card_key=progress.card_key,
        rating=rating_for(correct, hinted=hinted), reviewed_at=progress.last_reviewed_at,
    )
    return session, progress


def record_attempt(
    *,
    session: TrainingSession,
    progress: TrainingProgress,
    node_id: str,
    correct: bool,
    hinted: bool = False,
    now: Optional[datetime] = None,
    reach: Optional[float] = None,
) -> Tuple[TrainingSession, TrainingProgress]:
    timestamp = now or _utc_now()
    recalled = correct and not hinted

    mistakes = list(session.mistakes)
    mastered = list(session.mastered_nodes)

    updated_progress = review(progress, rating_for(correct, hinted=hinted), now=timestamp, reach=reach)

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
        updated_at=timestamp,
    )
    return updated_session, updated_progress
