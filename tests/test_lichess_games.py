"""Lichess export parsing and per-source work limits."""
from unittest.mock import Mock

from prepforge_chess.services.lichess_games import game_finish, compare_games


def test_game_finish_requires_a_timestamp_with_a_time_zone():
    assert game_finish("2026-06-08T10:00:00Z").isoformat() == "2026-06-08T10:00:00+00:00"
    assert game_finish("2026-06-08T12:00:00+02:00") == game_finish("2026-06-08T10:00:00Z")
    for value in (None, "", "2026-06-08", "2026-06-08T10:00:00", "not-a-date"):
        assert game_finish(value) is None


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
