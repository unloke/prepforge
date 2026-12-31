"""FSRS scheduling for Train: when a drilled move is next due.

Each progress row carries an FSRS memory state (stability, difficulty, state,
step, lapses); ``attempts`` is the review count. Answers map to ratings:
correct unaided = Good, correct after a hint = Hard, wrong = Again. There is
no Easy signal.
"""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from math import log10
from typing import Optional
from zlib import crc32

from fsrs import Card, Rating, Scheduler, State

from prepforge_chess.core.models import TrainingProgress
from prepforge_chess.core.sr_config import (
    SR_CONFIG,
    STATE_LEARNING,
    STATE_NEW,
    STATE_RELEARNING,
    STATE_REVIEW,
)

_STEP = (timedelta(minutes=SR_CONFIG.learning_step_minutes),)


@lru_cache(maxsize=None)  # at most one per whole percent
def _scheduler(retention: float) -> Scheduler:
    return Scheduler(
        maximum_interval=SR_CONFIG.max_interval_days,
        desired_retention=retention,
        learning_steps=_STEP,
        relearning_steps=_STEP,
        enable_fuzzing=False,
    )


SCHEDULER = _scheduler(SR_CONFIG.desired_retention)


def target_retention(reach: Optional[float]) -> float:
    """How well a move must be known: a position most games pass through is
    reviewed sooner than a rare one. Unmeasured reach keeps the plain target."""
    if reach is None:
        return SR_CONFIG.desired_retention
    wanted = SR_CONFIG.retention_at_full_reach + SR_CONFIG.retention_per_decade * log10(max(reach, 1e-6))
    return round(min(SR_CONFIG.max_retention, max(SR_CONFIG.min_retention, wanted)), 2)


def rating_for(correct: bool, *, hinted: bool = False) -> Rating:
    if not correct:
        return Rating.Again
    return Rating.Hard if hinted else Rating.Good


def _utc(value: Optional[datetime]) -> Optional[datetime]:
    return value.astimezone(timezone.utc) if value is not None else None


def _card(progress: TrainingProgress) -> Card:
    if progress.state == STATE_NEW:
        return Card(card_id=0)
    return Card(
        card_id=0,
        state=State(progress.state),
        step=progress.step,
        stability=progress.stability,
        difficulty=progress.difficulty,
        due=_utc(progress.due_at),
        last_review=_utc(progress.last_reviewed_at),
    )


def _day_start(at: datetime, utc_offset: int) -> datetime:
    """When the player's training day around ``at`` began (UTC)."""
    to_local = timedelta(minutes=utc_offset) - timedelta(hours=SR_CONFIG.day_starts_at_hour)
    return (at + to_local).replace(hour=0, minute=0, second=0, microsecond=0) - to_local


def _spread(days: int, progress: TrainingProgress) -> int:
    """A nearby day for a review ``days`` away, so that moves learnt in one evening do
    not all come back together. The same review always gets the same day."""
    if days < 2:
        return days
    width = 1 + days // 10
    first = max(2, days - width)
    last = min(SR_CONFIG.max_interval_days, days + width)
    return first + crc32(f"{progress.card_key}:{progress.attempts}".encode()) % (last - first + 1)


def review(
    progress: TrainingProgress, rating: Rating, *,
    now: Optional[datetime] = None, reach: Optional[float] = None, utc_offset: Optional[int] = None,
) -> TrainingProgress:
    """One graded answer. With the player's ``utc_offset`` (minutes east of UTC)
    spacing is counted in their days, not to the minute: someone who trains every
    evening at about the same time meets each review that evening, not the next."""
    timestamp = _utc(now) or datetime.now(timezone.utc)
    before = _card(progress)
    if utc_offset is not None and before.last_review is not None:
        days = (_day_start(timestamp, utc_offset) - _day_start(before.last_review, utc_offset)).days
        if days > (timestamp - before.last_review).days:
            before.last_review = timestamp - timedelta(days=days)
    card, _ = _scheduler(target_retention(reach)).review_card(before, rating, review_datetime=timestamp)
    if card.state == State.Review:
        days = (card.due - timestamp).days
        card.due += timedelta(days=_spread(days, progress) - days)
    if utc_offset is not None and card.state == State.Review:
        rested = timestamp + timedelta(hours=SR_CONFIG.min_rest_hours)
        card.due = min(card.due, max(_day_start(card.due, utc_offset), rested))
    lapsed = rating == Rating.Again and progress.state == STATE_REVIEW
    return replace(
        progress,
        attempts=progress.attempts + 1,
        correct_attempts=progress.correct_attempts + (1 if rating >= Rating.Good else 0),
        last_reviewed_at=timestamp,
        due_at=card.due,
        state=card.state.value,
        step=card.step,
        stability=card.stability,
        difficulty=card.difficulty,
        lapses=progress.lapses + (1 if lapsed else 0),
    )


def retrievability(progress: Optional[TrainingProgress], *, now: Optional[datetime] = None) -> float:
    """Predicted recall odds now (0 for a move never reviewed)."""
    if progress is None or progress.state == STATE_NEW:
        return 0.0
    return float(SCHEDULER.get_card_retrievability(_card(progress), _utc(now) or datetime.now(timezone.utc)))


def is_weak(progress: TrainingProgress) -> bool:
    return progress.attempts >= 2 and (
        progress.state == STATE_RELEARNING
        or (progress.stability or 0.0) < SR_CONFIG.weak_stability_days
    )


def is_flagged_miss(progress: Optional[TrainingProgress]) -> bool:
    """A miss recorded outside a session (a game departure, Analyze's "train
    this"): FSRS always schedules after the review, so only those land due at
    their own review time. A move never trained carries no review at all, just
    the due time that asks for it. The next graded answer clears the flag."""
    if progress is None or progress.due_at is None:
        return False
    if progress.state == STATE_NEW:
        return True
    return (
        progress.state in (STATE_LEARNING, STATE_RELEARNING)
        and progress.last_reviewed_at is not None
        and progress.due_at <= progress.last_reviewed_at
    )


def is_mastered(progress: TrainingProgress) -> bool:
    return progress.state == STATE_REVIEW and (progress.stability or 0.0) >= SR_CONFIG.mastered_stability_days
