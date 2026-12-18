"""Rules and PGN edge cases for ``core.board`` and ``core.pgn``."""
import pytest

from prepforge_chess.core import pgn
from prepforge_chess.core.board import Board


def test_san_disambiguates_by_file_then_rank_then_square():
    board = Board("8/4k3/8/8/8/8/4K3/R6R w - - 0 1")
    assert board.san("a1d1") == "Rad1"
    board = Board("4k3/8/8/R7/8/8/8/R3K3 w - - 0 1")
    assert board.san("a1a3") == "R1a3"
    board = Board("7k/8/8/8/Q1Q5/8/Q7/4K3 w - - 0 1")
    assert board.san("a4b3") == "Qa4b3"


def test_parse_san_accepts_loose_spellings_and_rejects_ambiguity():
    board = Board("r3k2r/1P6/8/8/8/8/8/R3K2R w KQkq - 0 1")
    assert board.parse_san("0-0") == "e1g1"
    assert board.parse_san("O-O-O+") == "e1c1"
    assert board.parse_san("bxa8Q") == "b7a8q"
    assert board.parse_san("e1g1") == "e1g1"
    with pytest.raises(ValueError, match="ambiguous"):
        Board("8/4k3/8/8/8/8/4K3/R6R w - - 0 1").parse_san("Rd1")


def test_fen_names_en_passant_only_when_capturable():
    board = Board()
    board.push("e2e4")
    assert board.fen().split()[3] == "-"
    board = Board("4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1")
    board.push("e2e4")
    assert board.fen().split()[3] == "e3"


def test_pgn_round_trips_variations_comments_and_nags():
    text = (
        '[Event "x"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "?"]\n'
        '[Black "?"]\n[Result "*"]\n\n{ start } 1. e4 $1 { main } ( { side } 1. d4 d5 ) '
        "1... e5 2. Nf3 *"
    )
    game = pgn.read_game(text)
    assert not game.errors
    assert str(game) == text
    assert game.variations[1].starting_comment == "side"


@pytest.mark.parametrize(
    ("text", "result"),
    [
        ("1. e4 1-0", "1-0"),
        ('[Result "*"]\n\n1. e4 0-1', "0-1"),
        ('[Result "1-0"]\n\n1. e4 0-1', "1-0"),
        ("1. e4 e5 1/2-1/2", "1/2-1/2"),
    ],
)
def test_read_game_uses_movetext_result_when_header_is_undecided(text, result):
    game = pgn.read_game(text)
    assert game.headers["Result"] == result
    assert str(game).endswith(" " + result)


def test_read_games_keeps_each_games_errors_to_itself():
    games = list(pgn.read_games("1. e4 e5 2. Ke3 *\n\n1. d4 d5 *\n\nnot a game"))
    assert [bool(game.errors) for game in games] == [True, False, False]
    assert games[0].mainline_moves() == ["e2e4", "e7e5"]
    assert games[1].mainline_moves() == ["d2d4", "d7d5"]
    assert games[2].mainline_moves() == []


def test_chess960_fen_keeps_x_fen_castling():
    fen = "nrnkbrqb/pppppppp/8/8/8/8/PPPPPPPP/NRNKBRQB w KQkq - 0 1"
    assert Board(fen, chess960=True).fen() == fen
    assert Board(fen.replace("KQkq", "FBfb"), chess960=True).fen() == fen


@pytest.mark.parametrize("fen, uci", [
    ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"),
    ("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1"),
    ("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "e8c8"),
    ("4k3/1P6/8/8/8/8/8/4K3 w - - 0 1", "b7b8n"),
    ("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6"),
    ("4k3/8/8/8/8/8/8/4K1R1 w - - 0 1", "e1f1"),
])
def test_push_known_lands_where_push_does(fen, uci):
    checked, known = Board(fen), Board(fen)
    checked.push(uci)
    known.push_known(uci)
    assert known.fen() == checked.fen()
    known.pop()
    assert known.fen() == Board(fen).fen()
