"""Daily training streak (Train v2, Phase 3) — services/streak.py.

Pure-function tests: day resolution (client date vs UTC fallback + skew clamp),
the fold over trained days (any order, late days, the date line), and the
view the UI renders (alive vs broken streaks, trained-today flag).
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from prepforge_chess.services import streak


_NOW = datetime(2026, 6, 11, 12, 0, tzinfo=timezone.utc)
_TODAY = _NOW.date()


# ---- resolve_day -------------------------------------------------------------


def test_resolve_day_prefers_sane_client_date():
    # A client just across the date line (UTC+14) is already on "tomorrow".
    assert streak.resolve_day("2026-06-12", now=_NOW) == date(2026, 6, 12)
    assert streak.resolve_day("2026-06-10", now=_NOW) == date(2026, 6, 10)


def test_resolve_day_falls_back_to_utc_on_missing_or_garbage():
    assert streak.resolve_day(None, now=_NOW) == _TODAY
    assert streak.resolve_day("not-a-date", now=_NOW) == _TODAY
    assert streak.resolve_day("", now=_NOW) == _TODAY


def test_resolve_day_clamps_a_broken_clock():
    # No real timezone is 2+ days away from UTC: treat it as a broken clock.
    assert streak.resolve_day("2026-06-14", now=_NOW) == _TODAY
    assert streak.resolve_day("2025-01-01", now=_NOW) == _TODAY


# ---- answer_day --------------------------------------------------------------


def test_an_answer_counts_for_the_local_day_it_was_given_on():
    late = datetime(2026, 6, 11, 3, 59, tzinfo=timezone.utc)
    assert streak.answer_day(late, -240) == date(2026, 6, 10)  # 23:59 in New York
    assert streak.answer_day(late, 480) == date(2026, 6, 11)


def test_the_day_turns_when_reviews_fall_due_not_at_midnight():
    evening = datetime(2026, 6, 10, 15, 30, tzinfo=timezone.utc)  # 23:30 in Taipei
    for hours, day in ((0, 10), (2, 10), (4, 10), (5, 11)):  # until 03:30, then 04:30
        assert streak.answer_day(evening + timedelta(hours=hours), 480) == date(2026, 6, day)


def test_an_offset_no_clock_has_is_clamped():
    late = datetime(2026, 6, 11, 3, 59, tzinfo=timezone.utc)
    assert streak.answer_day(late, 99999) == date(2026, 6, 11)  # clamped to UTC+14


def test_an_answer_without_an_offset_uses_the_synced_day_only_when_it_fits():
    answered = datetime(2026, 6, 11, 3, 59, tzinfo=timezone.utc)
    assert streak.answer_day(answered, None, "2026-06-10") == date(2026, 6, 10)
    assert streak.answer_day(answered, None, "2026-06-14") == date(2026, 6, 11)


# ---- advance ----------------------------------------------------------------


def _advance(state, *days):
    return streak.advance(state, [(day, None) for day in days])


def _figures(state):
    return state["current"], state["best"], state["last_day"]


def test_advance_starts_a_streak_from_nothing():
    assert _figures(_advance(None, _TODAY)) == (1, 1, "2026-06-11")
    assert streak.advance(None, []) is None


def test_advance_is_idempotent_within_a_day():
    state = _advance(None, _TODAY)
    assert _advance(state, _TODAY) == state


def test_advance_extends_on_the_next_day():
    state = _advance(_advance(None, date(2026, 6, 10)), date(2026, 6, 11))
    assert _figures(state) == (2, 2, "2026-06-11")


def test_a_session_over_the_turn_of_the_day_counts_both_days():
    # The 30-day streak that read 1 after a session over the turn of the day.
    state = {"current": 30, "best": 30, "last_day": "2026-06-09"}
    assert _figures(_advance(state, date(2026, 6, 10), date(2026, 6, 11))) == (32, 32, "2026-06-11")


def test_advance_resets_after_a_missed_day_but_keeps_best():
    state = {"current": 5, "best": 5, "last_day": "2026-06-08"}
    assert _figures(_advance(state, _TODAY)) == (1, 5, "2026-06-11")


def test_an_offline_day_that_syncs_late_fills_its_gap():
    state = {"current": 5, "best": 5, "last_day": "2026-06-09"}
    state = _advance(state, date(2026, 6, 11))  # the phone, online
    assert state["current"] == 1
    state = _advance(state, date(2026, 6, 10))  # the laptop, offline since
    assert _figures(state) == (7, 7, "2026-06-11")


def test_a_day_behind_the_record_never_moves_it_back():
    state = {"current": 3, "best": 3, "last_day": "2026-06-11"}
    assert _figures(_advance(state, date(2026, 6, 10))) == (3, 3, "2026-06-11")


def test_the_order_answers_arrive_in_does_not_matter():
    from itertools import permutations

    days = [date(2026, 6, n) for n in (5, 6, 7, 9)]
    for order in permutations(days):
        state = None
        for day in order:
            state = _advance(state, day)
        assert _figures(state) == (1, 3, "2026-06-09")


def test_only_the_latest_runs_are_kept():
    state = _advance(None, *[date(2026, 1, 1) + timedelta(days=2 * n) for n in range(40)])
    assert len(state["runs"]) == 8


def test_flying_west_over_the_date_line_keeps_the_streak():
    # Los Angeles, 1 Jan 22:00 -> Taipei, 3 Jan 10:00: twenty hours later, and
    # 2 January never happened.
    left = datetime(2026, 1, 2, 6, 0, tzinfo=timezone.utc)
    landed = left + timedelta(hours=20)
    state = streak.advance({"current": 4, "best": 4, "last_day": "2025-12-31"},
                           [(streak.answer_day(left, -480), left)])
    assert streak.as_view(state, date(2026, 1, 3), now=landed)["current"] == 5
    state = streak.advance(state, [(streak.answer_day(landed, 480), landed)])
    assert _figures(state) == (7, 7, "2026-01-03")
    # The same two dates with a real missed day between them do break it.
    missed = streak.advance({"current": 4, "best": 4, "last_day": "2026-01-01", "last_at": left.isoformat()},
                            [(date(2026, 1, 3), left + timedelta(hours=30))])
    assert missed["current"] == 1


def test_advance_survives_corrupt_state():
    assert _advance({"current": "x", "last_day": 42}, _TODAY)["current"] == 1
    assert _advance("garbage", _TODAY)["current"] == 1
    assert _advance({"runs": [["x", None], 3], "last_at": 5}, _TODAY)["current"] == 1


# ---- merge ------------------------------------------------------------------


def test_a_guests_days_join_the_account_they_sign_in_to():
    account = {"current": 40, "best": 40, "last_day": "2026-06-10"}
    guest = _advance(None, _TODAY)
    assert _figures(streak.merge(account, guest)) == (41, 41, "2026-06-11")
    assert _figures(streak.merge(None, guest)) == (1, 1, "2026-06-11")
    assert streak.merge(None, None) is None


# ---- as_view ----------------------------------------------------------------


def test_view_of_empty_state():
    assert streak.as_view(None, _TODAY) == {
        "current": 0,
        "best": 0,
        "trained_today": False,
    }


def test_view_trained_today_is_alive():
    state = {"current": 4, "best": 6, "last_day": "2026-06-11"}
    assert streak.as_view(state, _TODAY) == {
        "current": 4,
        "best": 6,
        "trained_today": True,
    }


def test_view_trained_yesterday_is_still_alive_but_not_today():
    # The streak survives until the end of today — that's the nudge to train.
    state = {"current": 4, "best": 6, "last_day": "2026-06-10"}
    view = streak.as_view(state, _TODAY)
    assert view["current"] == 4
    assert view["trained_today"] is False


def test_view_of_a_broken_streak_reads_zero():
    state = {"current": 4, "best": 6, "last_day": "2026-06-08"}
    view = streak.as_view(state, _TODAY)
    assert view["current"] == 0
    assert view["best"] == 6
