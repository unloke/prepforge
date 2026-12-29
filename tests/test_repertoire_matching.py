from typing import List

from prepforge_chess.core.chess_core import STARTING_FEN
from prepforge_chess.core.models import (
    Color,
    MoveRecord,
    MoveSource,
    OpeningNode,
    Repertoire,
)
from prepforge_chess.services.repertoire_matching import (
    match_game_against_repertoires,
    match_game_to_repertoire,
)


def _move(uci: str, ply: int, side: Color) -> MoveRecord:
    return MoveRecord(
        uci=uci,
        san=uci,
        fen_before=STARTING_FEN if ply == 1 else f"before-{ply}",
        fen_after=f"after-{ply}",
        move_number=(ply + 1) // 2,
        ply=ply,
        side_to_move=side,
        source=MoveSource.HUMAN_GAME,
    )


def _rep(rep_id: str, name: str, moves: List[str]) -> Repertoire:
    root = OpeningNode(
        id=f"{rep_id}-root",
        repertoire_id=rep_id,
        fen=STARTING_FEN,
        side_to_move=Color.WHITE,
    )
    current = root
    side = Color.WHITE
    for index, uci in enumerate(moves, start=1):
        record = _move(uci, index, side)
        child = OpeningNode(
            id=f"{rep_id}-{index}",
            repertoire_id=rep_id,
            fen=f"fen-{index}",
            side_to_move=side.opponent,
            move=record,
            parent_id=current.id,
        )
        current.children.append(child)
        current = child
        side = side.opponent
    return Repertoire(
        id=rep_id,
        name=name,
        color=Color.WHITE,
        root_fen=STARTING_FEN,
        root_node=root,
    )


def _legal_rep_and_moves(prepared, played, root_fen=None):
    from prepforge_chess.core.chess_core import STARTING_FEN, ChessCore

    core = ChessCore()
    fen = root_fen or STARTING_FEN
    root = OpeningNode(id="legal-root", repertoire_id="legal", fen=fen,
                       side_to_move=core.side_to_move(fen))
    parent = root
    for index, move in enumerate(core.apply_uci_sequence(fen, prepared), start=1):
        child = OpeningNode(id=f"legal-{index}", repertoire_id="legal", fen=move.fen_after,
                            side_to_move=move.side_to_move.opponent, move=move, parent_id=parent.id)
        parent.children.append(child)
        parent = child
    rep = Repertoire(id="legal", name="Transposition", color=Color.WHITE,
                     root_fen=fen, root_node=root)
    return rep, core.apply_uci_sequence(fen, played)


def test_another_move_order_into_a_prepared_position_stays_in_preparation():
    rep, moves = _legal_rep_and_moves(
        ["g1f3", "g8f6", "d2d4", "d7d5"],
        ["d2d4", "d7d5", "g1f3", "g8f6"],
    )
    result = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert result.departure_ply is None
    assert result.departure_reason == "game_stayed_in_preparation"
    assert result.matched_plies == 4
    assert result.last_matched_node_id == "legal-4"
    assert result.reentry_ply == 4
    assert result.reentry_node_ids == ("legal-4",)

    # Multiple prepared paths can reach one position; do not arbitrarily pick one.
    from copy import deepcopy

    duplicate = deepcopy(rep.root_node.children[0])
    pending = [duplicate]
    while pending:
        node = pending.pop()
        node.id += "-alternate"
        pending.extend(node.children)
    rep.root_node.children.append(duplicate)
    ambiguous = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert ambiguous.reentry_node_ids == ("legal-4", "legal-4-alternate")
    rep.root_node.children.pop()

    # Move clocks do not prevent a transposition, but disabled branches do.
    rep.root_node.children[0].is_enabled = False
    disabled = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert disabled is None  # no enabled moves, hence no preparation
    rep.root_node.children.clear()
    assert match_game_to_repertoire(moves, rep, Color.WHITE) is None


_NIMZO = ["d2d4", "g8f6", "c2c4", "e7e6", "b1c3", "f8b4", "e2e3", "e8g8", "f1d3"]


def test_matching_resumes_after_the_opponent_transposes():
    # 1.d4 e6 2.c4 Nf6 reaches the prepared position after 2...e6 by another order.
    rep, moves = _legal_rep_and_moves(
        _NIMZO, ["d2d4", "e7e6", "c2c4", "g8f6", "b1c3", "f8b4", "d1c2", "e8g8"]
    )
    forgot = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert forgot.departure_reason == "user_left_preparation"
    assert forgot.departure_ply == 7
    assert forgot.expected_node_id == "legal-7"
    assert forgot.matched_plies == 6
    assert forgot.reentry_ply == 4
    assert forgot.matched_own_ids == ("legal-1", "legal-5")

    rep, moves = _legal_rep_and_moves(
        _NIMZO, ["d2d4", "e7e6", "c2c4", "g8f6", "b1c3", "f8b4", "e2e3", "e8g8", "f1d3", "d7d5"]
    )
    ended = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert ended.departure_reason == "line_ended"
    assert ended.departure_ply == 10
    assert ended.matched_plies == 9


def test_a_move_held_under_another_node_of_the_same_position_is_prepared():
    # The tree holds the position after 2...e6 twice; only one copy continues.
    rep, _ = _legal_rep_and_moves(_NIMZO, [])
    _, other = _legal_rep_and_moves(["d2d4", "e7e6", "c2c4", "g8f6"], [])
    parent = rep.root_node.children[0]
    from prepforge_chess.core.chess_core import STARTING_FEN, ChessCore

    for index, move in enumerate(ChessCore().apply_uci_sequence(STARTING_FEN, ["d2d4", "e7e6", "c2c4", "g8f6"])[1:], start=1):
        child = OpeningNode(id=f"other-{index}", repertoire_id="legal", fen=move.fen_after,
                            side_to_move=move.side_to_move.opponent, move=move, parent_id=parent.id)
        parent.children.append(child)
        parent = child
    _, moves = _legal_rep_and_moves([], ["d2d4", "e7e6", "c2c4", "g8f6", "b1c3", "f8b4", "d1c2"])
    result = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert result.departure_ply == 7
    assert result.expected_node_id == "legal-7"
    assert result.matched_plies == 6
    assert result.reentry_ply is None


def test_reentry_normalizes_only_positions_with_game_piece_placement(monkeypatch):
    from prepforge_chess.services import repertoire_matching as matching

    rep, moves = _legal_rep_and_moves(
        ["g1f3", "g8f6", "d2d4", "d7d5"],
        ["d2d4", "d7d5", "g1f3", "g8f6"],
    )
    calls = []
    original = matching._position_key
    def counted(fen):
        calls.append(fen)
        return original(fen)
    monkeypatch.setattr(matching, "_position_key", counted)
    result = matching.match_game_to_repertoire(moves, rep, Color.WHITE)
    assert result.reentry_node_ids == ("legal-4",)
    # The node the game left, the game position sharing a tree placement, and
    # that one tree node.
    assert len(calls) == 3
    # A matcher indexes the tree once and remembers each position it parsed.
    matcher = matching.RepertoireMatcher([rep])
    calls.clear()
    assert matcher.match(moves, Color.WHITE).reentry_node_ids == ("legal-4",)
    assert len(calls) == 3
    calls.clear()
    assert matcher.match(moves, Color.WHITE).reentry_node_ids == ("legal-4",)
    assert len(calls) == 0


def test_reentry_still_validates_candidate_positions_and_en_passant():
    rep, moves = _legal_rep_and_moves(["e2e4"], ["b2b4"])
    candidate = rep.root_node.children[0]
    candidate.fen = moves[0].fen_after.replace(" b KQkq", " x KQkq")
    assert match_game_to_repertoire(moves, rep, Color.WHITE) is None
    # An uncapturable EP square canonicalizes away, as in the server FEN.
    candidate.fen = moves[0].fen_after.replace(" - 0 1", " b3 0 1")
    assert match_game_to_repertoire(moves, rep, Color.WHITE).reentry_node_ids == (candidate.id,)


def test_reentry_supports_custom_roots_without_matching_castling_rights_away():
    root = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 8 12"
    rep, moves = _legal_rep_and_moves(
        ["g1f3", "g8f6", "d2d4", "d7d5"],
        ["d2d4", "d7d5", "g1f3", "g8f6"], root,
    )
    result = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert result.reentry_ply == 4
    assert result.reentry_node_ids == ("legal-4",)
    leaf = rep.root_node.children[0].children[0].children[0].children[0]
    leaf.fen = leaf.fen.replace(" w - -", " w KQkq -")
    assert match_game_to_repertoire(moves, rep, Color.WHITE) is None


def test_matching_selects_deepest_repertoire():
    game = [
        _move("e2e4", 1, Color.WHITE),
        _move("c7c5", 2, Color.BLACK),
        _move("g1f3", 3, Color.WHITE),
    ]
    shallow = _rep("a", "Short", ["e2e4"])
    deep = _rep("b", "Sicilian", ["e2e4", "c7c5", "g1f3"])

    result = match_game_against_repertoires(game, [shallow, deep], Color.WHITE)

    assert result is not None
    assert result.repertoire_id == "b"
    assert result.matched_plies == 3
    assert result.departure_reason == "game_stayed_in_preparation"


def _rooted_rep(rep_id: str, name: str, root_uci: str, root_ply: int, rest: List[str]) -> Repertoire:
    """A repertoire ROOTED AT ITS FIRST MOVE: the root node itself arrives with
    ``root_uci`` (the shape package import / root_node_id data produces)."""
    mover = Color.WHITE if root_ply % 2 == 1 else Color.BLACK
    root = OpeningNode(
        id=f"{rep_id}-root",
        repertoire_id=rep_id,
        fen="fen-root",
        side_to_move=mover.opponent,
        move=_move(root_uci, root_ply, mover),
    )
    current = root
    side = mover.opponent
    for offset, uci in enumerate(rest, start=1):
        ply = root_ply + offset
        record = _move(uci, ply, side)
        child = OpeningNode(
            id=f"{rep_id}-{ply}",
            repertoire_id=rep_id,
            fen=f"fen-{ply}",
            side_to_move=side.opponent,
            move=record,
            parent_id=current.id,
        )
        current.children.append(child)
        current = child
        side = side.opponent
    return Repertoire(
        id=rep_id,
        name=name,
        color=Color.WHITE,
        root_fen="fen-root",
        root_node=root,
    )


def test_rooted_repertoire_matches_the_users_first_move():
    """Regression (Games prep 判定): a repertoire rooted at its first move must
    match that move as the user's own first move — never claim the user left
    preparation at the very first ply just because the root carries the move."""
    rep = _rooted_rep("r", "Rooted", "e2e4", 1, ["e7e5"])
    game = [
        _move("e2e4", 1, Color.WHITE),
        _move("e7e5", 2, Color.BLACK),
    ]
    result = match_game_to_repertoire(game, rep, Color.WHITE)
    assert result.matched_plies == 2
    assert result.departure_reason == "game_stayed_in_preparation"


def test_rooted_repertoire_departure_is_the_movers_with_the_root_move_expected():
    rep = _rooted_rep("r", "Rooted", "g1f3", 3, ["g8f6"])
    # The user (White) plays 2.d4 instead of the prepared root move 2.Nf3.
    game = [_move("e2e4", 1, Color.WHITE), _move("e7e5", 2, Color.BLACK), _move("d2d4", 3, Color.WHITE)]
    result = match_game_to_repertoire(game, rep, Color.WHITE)
    assert result.departure_ply == 3
    assert result.departure_reason == "user_left_preparation"
    assert result.expected_move_uci == "g1f3"
    assert result.expected_node_id == "r-root"

    # An OPPONENT departure off the root move is never blamed on the user.
    black_rep = _rooted_rep("rb", "RootedBlack", "e2e4", 1, ["c7c5"])
    result = match_game_to_repertoire([_move("d2d4", 1, Color.WHITE)], black_rep, Color.BLACK)
    assert result.departure_ply == 1
    assert result.departure_reason == "opponent_unprepared_branch"


def test_rooted_repertoire_aligns_the_game_to_the_root_ply():
    """A root arriving at ply 3: the pre-root moves are outside the repertoire's
    scope, and matching starts at the root move's own ply."""
    rep = _rooted_rep("r", "MidRoot", "g1f3", 3, ["g8f6"])
    game = [
        _move("e2e4", 1, Color.WHITE),
        _move("e7e5", 2, Color.BLACK),
        _move("g1f3", 3, Color.WHITE),
        _move("g8f6", 4, Color.BLACK),
        _move("f1b5", 5, Color.WHITE),
    ]
    result = match_game_to_repertoire(game, rep, Color.WHITE)
    assert result.matched_plies == 2  # root move + prepared reply
    assert result.departure_ply == 5
    assert result.departure_reason == "line_ended"  # No prepared reply after 4...Nf6


def test_hydrated_tree_keeps_the_root_arriving_move():
    """Regression (repertoire root 判定): loading a stored tree must not drop the
    root node's arriving move — the prep comparison anchors on it."""
    from prepforge_chess.storage import codec

    after_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    root = OpeningNode(
        id="root", repertoire_id="r", fen=after_e4, side_to_move=Color.BLACK
    )
    child = OpeningNode(
        id="c1", repertoire_id="r", parent_id="root", fen="x", side_to_move=Color.WHITE
    )
    tree = codec.hydrate_opening_tree(
        after_e4, {"root": root, "c1": child}, {"root": "e2e4", "c1": "e7e5"}
    )
    assert tree is not None
    assert tree.move is not None
    assert tree.move.uci == "e2e4"
    assert tree.move.ply == 1
    assert tree.move.side_to_move is Color.WHITE  # White made the root move
    assert [c.move.uci for c in tree.children] == ["e7e5"]

    # …and the hydrated tree matches the game from the root move on.
    rep = Repertoire(id="r", name="r", color=Color.WHITE, root_fen=after_e4, root_node=tree)
    game = [
        _move("e2e4", 1, Color.WHITE),
        _move("e7e5", 2, Color.BLACK),
    ]
    result = match_game_to_repertoire(game, rep, Color.WHITE)
    assert result.matched_plies == 2
    assert result.departure_reason == "game_stayed_in_preparation"


def test_hydrated_root_move_synthetic_fields_contract():
    """Contract pin (hydrate_opening_tree's synthetic root MoveRecord): only
    uci/ply/move_number/side_to_move/source are trustworthy; san mirrors the
    UCI and fens echo the root position (the pre-root board is not stored).
    These assertions document what every consumer may rely on — san/fens are
    display-only filler and must not feed board or PGN reconstruction."""
    from prepforge_chess.storage import codec

    after_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    # A BLACK-side root (root move 1...c5 arrives at ply 2): the same metadata
    # rules must hold for black root moves.
    after_c5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
    white_root = OpeningNode(
        id="rw", repertoire_id="r", fen=after_e4, side_to_move=Color.BLACK
    )
    black_root = OpeningNode(
        id="rb", repertoire_id="r", fen=after_c5, side_to_move=Color.WHITE
    )
    white_tree = codec.hydrate_opening_tree(
        after_e4, {"rw": white_root}, {"rw": "e2e4"}
    )
    black_tree = codec.hydrate_opening_tree(
        after_c5, {"rb": black_root}, {"rb": "c7c5"}
    )
    assert white_tree is not None and black_tree is not None

    w = white_tree.move
    assert w is not None
    assert w.uci == "e2e4"
    assert w.ply == 1
    assert w.move_number == 1  # white root: the root FEN's fullmove field
    assert w.side_to_move is Color.WHITE
    assert w.source is white_tree.source
    # Synthetic filler: san mirrors the UCI and both fens echo the root FEN.
    assert w.san == "e2e4"
    assert w.fen_before == after_e4
    assert w.fen_after == after_e4

    b = black_tree.move
    assert b is not None
    assert b.uci == "c7c5"
    assert b.ply == 2
    # Black-root quirk, pinned as-is: move_number echoes the root FEN's
    # fullmove field (2 after 1...c5), not the mover's 1. No consumer depends
    # on it (display filler + a FEN-first client fallback only).
    assert b.move_number == 2
    assert b.side_to_move is Color.BLACK
    assert b.source is black_tree.source
    assert b.san == "c7c5"
    assert b.fen_before == after_c5
    assert b.fen_after == after_c5


def test_custom_root_waits_for_the_game_to_reach_it():
    """A moveless root on the position after 1.e4: the game's 1.e4 is not a
    departure, matching starts from the root position."""
    from prepforge_chess.core.chess_core import ChessCore

    after_e4 = ChessCore().apply_uci_sequence(STARTING_FEN, ["e2e4"])[0].fen_after
    rep, moves = _legal_rep_and_moves(["e7e5", "g1f3"], [], root_fen=after_e4)
    rep = Repertoire(id=rep.id, name=rep.name, color=Color.BLACK, root_fen=after_e4,
                     root_node=rep.root_node)
    game = ChessCore().apply_uci_sequence(STARTING_FEN, ["e2e4", "e7e5", "g1f3"])
    result = match_game_to_repertoire(game, rep, Color.BLACK)
    assert result.matched_plies == 2
    assert result.departure_reason == "game_stayed_in_preparation"

    # A game that never reaches the root is not compared with it at all.
    other = ChessCore().apply_uci_sequence(STARTING_FEN, ["d2d4", "d7d5"])
    assert match_game_to_repertoire(other, rep, Color.BLACK) is None
    assert match_game_against_repertoires(other, [rep], Color.BLACK) is None


def test_continuation_beats_an_equally_deep_leaf_and_disabled_moves_do_not_count():
    from prepforge_chess.services.repertoire_matching import select_deepest_match
    rep, moves = _legal_rep_and_moves(["e2e4", "e7e5"], ["e2e4", "c7c5"])
    novelty = match_game_to_repertoire(moves, rep, Color.WHITE)
    rep.root_node.children[0].children[0].is_enabled = False
    leaf = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert leaf.departure_reason == "line_ended"
    assert leaf.expected_node_id is None
    assert novelty.departure_reason == "opponent_unprepared_branch"
    assert select_deepest_match([leaf, novelty]) == novelty


def test_cross_book_reentry_uses_stable_answer_and_only_credits_played_moves():
    a = "g1f3 g8f6 d2d4 d7d5".split()
    b = "d2d4 d7d5 g1f3 g8f6".split()
    first, miss = _legal_rep_and_moves(a + ["c2c4"], a + ["e2e3"])
    other, valid = _legal_rep_and_moves(b + ["g2g3"], a + ["g2g3"])
    first.id, other.id = "a", "b"
    for books in [[first, other], [other, first]]:
        result = match_game_against_repertoires(miss, books, Color.WHITE)
        assert (result.departure_ply, result.expected_move_uci) == (5, "c2c4")
        assert result.recalled == (("a", "legal-1"), ("a", "legal-3"))
        result = match_game_against_repertoires(valid, books, Color.WHITE)
        assert result.departure_ply is None
        assert sorted(result.recalled) == [("a", "legal-1"), ("a", "legal-3"), ("b", "legal-5")]
    first.root_node.children[0].is_enabled = False
    assert match_game_against_repertoires(miss, [first, other], Color.WHITE).expected_move_uci == "g2g3"


def test_another_first_move_is_another_opening_not_a_departure():
    """A 1.d4 book says nothing about a game the player chose to open 1.e4."""
    rep, moves = _legal_rep_and_moves(["d2d4", "d7d5", "c2c4"], ["e2e4", "c7c5", "g1f3"])
    assert match_game_to_repertoire(moves, rep, Color.WHITE) is None
    # The second own move is a choice inside the opening: that one is a departure.
    rep, moves = _legal_rep_and_moves(["d2d4", "d7d5", "c2c4"], ["d2d4", "d7d5", "g1f3"])
    left = match_game_to_repertoire(moves, rep, Color.WHITE)
    assert (left.departure_reason, left.departure_ply) == ("user_left_preparation", 3)


def test_black_s_first_reply_chooses_the_opening_too():
    rep, moves = _legal_rep_and_moves(["e2e4", "c7c5", "g1f3", "d7d6"], ["e2e4", "e7e5", "g1f3", "b8c6"])
    rep.color = Color.BLACK
    assert match_game_to_repertoire(moves, rep, Color.BLACK) is None
    # An opponent's first move outside the book is still theirs to report.
    _, moves = _legal_rep_and_moves(["e2e4"], ["d2d4", "g8f6"])
    assert match_game_to_repertoire(moves, rep, Color.BLACK).departure_reason == "opponent_unprepared_branch"
