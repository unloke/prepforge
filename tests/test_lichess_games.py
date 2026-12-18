"""Lichess export parsing and per-source work limits."""
from unittest.mock import Mock

from prepforge_chess.services.lichess_games import _iso_from_pgn_datetime, compare_games


def test_iso_from_pgn_datetime_derives_canonical_finish_time():
    assert _iso_from_pgn_datetime("2026.06.08", "10:00:00") == "2026-06-08T10:00:00+00:00"
    assert _iso_from_pgn_datetime(None, "10:00:00") is None
    assert _iso_from_pgn_datetime("2026.06.08", None) is None
    assert _iso_from_pgn_datetime("2026.??.??", "10:00:00") is None
    assert _iso_from_pgn_datetime("2026.06.08", "??:??:??") is None
    assert _iso_from_pgn_datetime("not-a-date", "10:00:00") is None


def test_compare_stops_each_parser_before_reading_excess_games(monkeypatch):
    from prepforge_chess.core import pgn

    read_games = pgn.read_games

    def bounded(text):
        yield next(read_games(text))
        raise AssertionError("read past requested count")

    monkeypatch.setattr(pgn, "read_games", bounded)
    repo = Mock()
    repo.list_repertoires.return_value = []
    text = '[Site "https://lichess.org/abcd1234"]\n[White "alice"]\n[Black "bob"]\n\n1. e4 e5 1-0'
    # The first source consumes its budget even though the player does not match.
    [(game, source)] = compare_games(repo, [("other", text), ("alice", text)], count=1)
    assert source == "alice"
    assert game.lichess_id == "abcd1234"
    assert game.finished_at is None
    assert game.result == "1-0"
