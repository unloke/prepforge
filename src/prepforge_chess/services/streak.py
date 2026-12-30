"""Daily training streak.

How many consecutive *days* the user has trained, worked out from the days
themselves: every graded answer names its local day, and a day that arrives late
(offline play, a guest signing in) fills its own gap. State lives in
``user_settings`` under ``STREAK_KEY``: ``runs`` holds the latest stretches of
consecutive days as ``[first, last]`` ISO dates, oldest first; ``current``,
``best`` and ``last_day`` are the figures read off them, and ``last_at`` is when
the newest answer was given.

A day is the player's own, and starts at the hour reviews fall due
(``SR_CONFIG.day_starts_at_hour``): an answer carries the UTC offset of the clock
it was given under. Pure module (no DB).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

from prepforge_chess.core.sr_config import SR_CONFIG

STREAK_KEY = "training_streak"

# A client date further than this from UTC is a broken clock, not a timezone:
# the widest real offsets are UTC-12..UTC+14, i.e. within one day.
_MAX_CLIENT_SKEW_DAYS = 1
_MAX_UTC_OFFSET = 14 * 60
# Older gaps than these runs cover can no longer be filled.
_RUNS_KEPT = 8
_DAY = timedelta(days=1)

Run = Tuple[date, date]


def _as_count(raw: Any) -> int:
    """Defensive read of a stored counter — the settings blob is user-state on
    disk, so junk degrades to 0 instead of a 500."""
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return 0


def _parse_day(raw: Any) -> Optional[date]:
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw.strip())
    except ValueError:
        return None


def _parse_time(raw: Any) -> Optional[datetime]:
    try:
        at = datetime.fromisoformat(raw)
    except (TypeError, ValueError):
        return None
    return at if at.tzinfo else None


def clamp_offset(minutes: int) -> int:
    return max(-_MAX_UTC_OFFSET, min(_MAX_UTC_OFFSET, minutes))


def resolve_day(local_date: Optional[str], *, now: Optional[datetime] = None) -> date:
    """The player's day at ``now``: the one the client reports when sane, else the
    UTC date."""
    now = now or datetime.now(timezone.utc)
    today_utc = now.astimezone(timezone.utc).date()
    claimed = _parse_day(local_date)
    if claimed is not None and abs((claimed - today_utc).days) <= _MAX_CLIENT_SKEW_DAYS:
        return claimed
    return today_utc


def answer_day(
    answered_at: datetime, utc_offset: Optional[int], local_date: Optional[str] = None
) -> date:
    """The local day an answer was given on. A client that sent no offset only
    names the day it synced, which counts when the answer can be from then."""
    if utc_offset is None:
        return resolve_day(local_date, now=answered_at)
    to_local = timedelta(minutes=clamp_offset(utc_offset)) - timedelta(hours=SR_CONFIG.day_starts_at_hour)
    return (answered_at.astimezone(timezone.utc) + to_local).date()


def _runs(state: Dict[str, Any]) -> List[Run]:
    raw = state.get("runs")
    runs = []
    for entry in raw if isinstance(raw, list) else ():
        first, last = (_parse_day(value) for value in entry) if isinstance(entry, list) and len(entry) == 2 else (None, None)
        if first and last and first <= last:
            runs.append((first, last))
    last = _parse_day(state.get("last_day"))
    if not runs and last is not None:
        # A row from before runs were kept: its counter is one run.
        runs.append((last - _DAY * (max(1, _as_count(state.get("current"))) - 1), last))
    return runs


def _joined(runs: Iterable[Run]) -> List[Run]:
    out: List[Run] = []
    for first, last in sorted(runs):
        if out and first <= out[-1][1] + _DAY:
            out[-1] = (out[-1][0], max(out[-1][1], last))
        else:
            out.append((first, last))
    return out


def _state(runs: Iterable[Run], best: int, last_at: Optional[datetime]) -> Dict[str, Any]:
    joined = _joined(runs)
    lengths = [(last - first).days + 1 for first, last in joined]
    return {
        "current": lengths[-1],
        "best": max(best, *lengths),
        "last_day": joined[-1][1].isoformat(),
        **({"last_at": last_at.isoformat()} if last_at else {}),
        "runs": [[first.isoformat(), last.isoformat()] for first, last in joined[-_RUNS_KEPT:]],
    }


def _skips_date_line(last: date, last_at: Optional[datetime], day: date, at: Optional[datetime]) -> bool:
    """Flying west over the date line drops a calendar day: two dates apart, yet
    less than a day after the last answer. That day was never there to train on."""
    return (day - last).days == 2 and last_at is not None and at is not None and timedelta(0) <= at - last_at < _DAY


def advance(state: Any, answers: Iterable[Tuple[date, Optional[datetime]]]) -> Optional[Dict[str, Any]]:
    """Fold trained-on days, each with the time of its answer, into the stored
    state. Any order gives the same result, and a day already there no-ops."""
    state = state if isinstance(state, dict) else {}
    runs = _runs(state)
    best = _as_count(state.get("best"))
    last_at = _parse_time(state.get("last_at"))
    for day, at in sorted(answers, key=lambda answer: (answer[0], answer[1] or datetime.min.replace(tzinfo=timezone.utc))):
        if runs and _skips_date_line(runs[-1][1], last_at, day, at):
            runs.append((day - _DAY, day))
        runs = _joined([*runs, (day, day)])
        if at is not None and (last_at is None or at > last_at):
            last_at = at.astimezone(timezone.utc)
    return _state(runs, best, last_at) if runs else None


def merge(ours: Any, theirs: Any) -> Optional[Dict[str, Any]]:
    """One history from two (a guest's and the account it signs in to)."""
    states = [state for state in (ours, theirs) if isinstance(state, dict)]
    runs = [run for state in states for run in _runs(state)]
    if not runs:
        return None
    times = [at for state in states if (at := _parse_time(state.get("last_at")))]
    return _state(runs, max(_as_count(state.get("best")) for state in states), max(times, default=None))


def as_view(state: Any, day: date, *, now: Optional[datetime] = None) -> Dict[str, Any]:
    """What the UI shows *today*: a streak whose last training day is before
    yesterday is already broken, so it reads 0 — not the stale count."""
    state = state if isinstance(state, dict) else {}
    runs = _runs(state)
    last = runs[-1][1] if runs else None
    alive = last is not None and (
        (day - last).days <= 1
        or _skips_date_line(last, _parse_time(state.get("last_at")), day, now or datetime.now(timezone.utc))
    )
    return {
        "current": _as_count(state.get("current")) if alive else 0,
        "best": _as_count(state.get("best")),
        "trained_today": any(first <= day <= end for first, end in runs),
    }
