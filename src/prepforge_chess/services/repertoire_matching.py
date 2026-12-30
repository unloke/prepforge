from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Iterable, List, Optional

from prepforge_chess.core.board import Board

from prepforge_chess.core.models import Color, MoveRecord, OpeningNode, Repertoire


# White's first move and Black's reply to it choose the opening.
FIRST_CHOICE_PLIES = 2


@dataclass(frozen=True)
class RepertoireMatchResult:
    repertoire_id: str
    repertoire_name: str
    matched_plies: int
    last_matched_node_id: str
    departure_ply: Optional[int]
    departure_move_uci: Optional[str]
    departure_reason: str
    expected_move_uci: Optional[str] = None
    expected_move_san: Optional[str] = None
    # The repertoire node holding the move the user SHOULD have played (the expected
    # child). Lets a departure feed straight back into training as a recall miss.
    expected_node_id: Optional[str] = None
    # The last ply where another move order brought the game back to a prepared
    # position, before the departure if there is one. Several nodes may hold
    # that position; all are reported.
    reentry_ply: Optional[int] = None
    reentry_node_ids: tuple[str, ...] = ()
    matched_own_ids: tuple[str, ...] = ()
    expected_mainline: bool = False
    # The chosen example and the moves actually recalled may be in different books.
    recalled: tuple[tuple[str, str], ...] = ()


def _find_child(node: OpeningNode, move_uci: str) -> Optional[OpeningNode]:
    for child in node.children:
        if child.is_enabled and child.move and child.move.uci == move_uci:
            return child
    return None


def _departure_result(
    repertoire: Repertoire,
    node: OpeningNode,
    expected: Optional[OpeningNode],
    move: MoveRecord,
    matched_plies: int,
    user_color: Color,
) -> RepertoireMatchResult:
    """Result for the first game move the repertoire does not cover.

    A missing continuation at every equivalent position ends the line.
    The first uncovered game ply still anchors the board and editor.
    """
    if expected is None:
        reason = "line_ended"
    elif move.side_to_move is user_color:
        reason = "user_left_preparation"
    else:
        reason = "opponent_unprepared_branch"
    return RepertoireMatchResult(
        repertoire.id,
        repertoire.name,
        matched_plies,
        node.id,
        move.ply,
        move.uci,
        reason,
        expected_move_uci=expected.move.uci if expected and expected.move else None,
        expected_move_san=expected.move.san if expected and expected.move else None,
        expected_node_id=expected.id if expected else None,
        expected_mainline=bool(expected and expected.is_mainline),
    )


def _match_game_path(
    moves: List[MoveRecord],
    repertoire: Repertoire,
    user_color: Color,
    positions: "RepertoirePositions",
) -> Optional[RepertoireMatchResult]:
    """Follow the game through the repertoire by POSITION.

    A repertoire answers "what do I play here", so a move order the tree does
    not hold is not a departure when it reaches a prepared position: matching
    resumes there, at every node holding that position. The departure reported
    is the first move after which the game never returns to the tree.

    None when the repertoire says nothing about this game: it never reached the
    root, or the player's own first move chose another opening."""
    node = repertoire.root_node
    if not node.is_enabled or (not node.move and not any(c.is_enabled and c.move for c in node.children)):
        return None
    matched_plies = 0
    own_ids = []
    pending = list(moves)
    index = 0
    reentry_ply: Optional[int] = None
    reentry_ids: tuple[str, ...] = ()
    # Repertoire root determination: a root node may ARRIVE with a move (a tree
    # rooted at its first move). That move is part of the prepared line and sits
    # at its own game ply — align the game to that ply and consume it before any
    # child can match. Comparing the children first would start one ply too deep
    # and report the user's very first move as "left preparation".
    root_move = node.move
    at_root_move = root_move is not None
    if root_move is not None:
        index = next((i for i, m in enumerate(pending) if m.ply == root_move.ply), None)
        if index is None:
            if not pending:
                # The game ends before the root position — it never left prep.
                return _stayed(repertoire, node, matched_plies)
            # Ply numbering disagrees (e.g. a game imported from a custom
            # starting position): fall back to the game's first remaining move.
            index = 0
    else:
        # A moveless root may sit on a custom position (Build from a FEN, a
        # PGN with a FEN header): the game must reach it before any child can
        # match, else moves played before it read as leaving preparation.
        index = _root_index(pending, node.fen)
        if index is None:
            return None  # not comparable: the game never reached this repertoire

    while index < len(pending):
        move = pending[index]
        if at_root_move:
            child = node if move.uci == root_move.uci else None
            expected: Optional[OpeningNode] = node
        else:
            child = _find_child(node, move.uci)
            expected = None
            if child is None:
                # Another node may hold this position with the move under it.
                peers = positions.peers(node)
                child = next((c for c in (_find_child(peer, move.uci) for peer in peers[1:]) if c), None)
                if child is None:
                    expected = min(
                        (c for peer in peers for c in peer.children if c.is_enabled and c.move),
                        key=lambda c: (not c.is_mainline, c.id), default=None,
                    )
                    if expected:
                        node = next(peer for peer in peers if expected in peer.children)
        if child is not None:
            if not at_root_move and move.side_to_move is user_color:
                own_ids.append(child.id)
            at_root_move = False
            node = child
            matched_plies += 1
            index += 1
            continue
        found = positions.reentry(pending, index)
        if found is None:
            if expected is not None and move.side_to_move is user_color and move.ply <= FIRST_CHOICE_PLIES:
                return None
            return replace(
                _departure_result(repertoire, node, expected, move, matched_plies, user_color),
                reentry_ply=reentry_ply, reentry_node_ids=reentry_ids, matched_own_ids=tuple(own_ids),
            )
        back, nodes = found
        matched_plies += back - index + 1
        reentry_ply, reentry_ids = pending[back].ply, tuple(n.id for n in nodes)
        at_root_move = False
        node = nodes[0]
        index = back + 1

    return replace(
        _stayed(repertoire, node, matched_plies),
        reentry_ply=reentry_ply, reentry_node_ids=reentry_ids, matched_own_ids=tuple(own_ids),
    )


def _stayed(repertoire: Repertoire, node: OpeningNode, matched_plies: int) -> RepertoireMatchResult:
    return RepertoireMatchResult(
        repertoire.id, repertoire.name, matched_plies, node.id, None, None,
        "game_stayed_in_preparation",
    )


def _position_key(fen: str) -> Optional[str]:
    try:
        board = Board(fen)
    except ValueError:
        return None
    # Ignore move clocks but retain side, castling and legal en-passant rights.
    return " ".join(board.fen().split()[:4])


def _root_index(moves: List[MoveRecord], root_fen: str) -> Optional[int]:
    """Index of the first move played from the root position (``len(moves)``
    when only the final position is it), or None if the game never gets there."""
    placement = root_fen.split(" ", 1)[0]
    fens = [move.fen_before for move in moves] + ([moves[-1].fen_after] if moves else [])
    root = None
    for index, fen in enumerate(fens):
        if fen == root_fen:
            return index
        if fen.split(" ", 1)[0] != placement:
            continue
        # Same placement, different text: compare side, castling and en passant.
        root = root or _position_key(root_fen)
        if root is not None and _position_key(fen) == root:
            return index
    return None


_NON_PIECE = str.maketrans("", "", "/12345678")


def _piece_count(placement: str) -> int:
    return len(placement.translate(_NON_PIECE))


class RepertoirePositions:
    """One repertoire's enabled nodes grouped by piece placement.

    Reused for every game compared against the same repertoire, and built on
    the first game that leaves the tree's move order, so the tree is walked
    once. Hydrated FENs have canonical piece placement, so a game position can
    only be held by nodes sharing its placement; only those nodes are ever
    parsed, each at most once."""

    def __init__(self, repertoire: Repertoire) -> None:
        self._repertoire = repertoire
        self._by_placement: Optional[dict[str, list[OpeningNode]]] = None
        self._min_pieces: int = 0
        self._keys: dict[str, Optional[str]] = {}

    def _index(self) -> dict[str, list[OpeningNode]]:
        # Built into a local and published whole: worker threads may share one
        # index, and none may see it half filled (a duplicate build is harmless).
        if self._by_placement is None:
            by_placement: dict[str, list[OpeningNode]] = {}
            min_pieces = 65
            pending = [self._repertoire.root_node]
            seen: set[str] = set()
            while pending:
                node = pending.pop()
                if node.id in seen or not node.is_enabled:
                    continue
                seen.add(node.id)
                placement = node.fen.split(" ", 1)[0]
                count = _piece_count(placement)
                if count < min_pieces:
                    min_pieces = count
                by_placement.setdefault(placement, []).append(node)
                pending.extend(node.children)
            self._min_pieces = min_pieces
            self._by_placement = by_placement
        return self._by_placement

    def _key(self, fen: str) -> Optional[str]:
        if fen not in self._keys:
            self._keys[fen] = _position_key(fen)
        return self._keys[fen]

    def _nodes_at(self, fen: str) -> List[OpeningNode]:
        nodes = self._index().get(fen.split(" ", 1)[0])
        if not nodes:
            return []
        key = self._key(fen)
        if key is None:
            return []
        return sorted((n for n in nodes if self._key(n.fen) == key), key=lambda n: n.id)

    def peers(self, node: OpeningNode) -> List[OpeningNode]:
        """``node`` first, then every other enabled node holding its position."""
        return [node] + [n for n in self._nodes_at(node.fen) if n.id != node.id]

    def reentry(self, moves: List[MoveRecord], start: int) -> Optional[tuple[int, List[OpeningNode]]]:
        """The first index at or after ``start`` whose move lands on a position
        in the tree, with every node holding that position."""
        if not self._index():
            return None
        min_pieces = self._min_pieces
        for index in range(start, len(moves)):
            fen = moves[index].fen_after
            # Piece count is monotonically non-increasing across legal moves, so
            # once a game drops below the tree's minimum, reentry is impossible.
            if _piece_count(fen.split(" ", 1)[0]) < min_pieces:
                break
            nodes = self._nodes_at(fen)
            if nodes:
                return index, nodes
        return None


def match_game_to_repertoire(
    moves: List[MoveRecord],
    repertoire: Repertoire,
    user_color: Color,
    positions: Optional[RepertoirePositions] = None,
) -> Optional[RepertoireMatchResult]:
    """Match one game. Pass ``positions`` (built from this same repertoire)
    when comparing many games, so the tree is indexed once, not per game."""
    return _match_game_path(moves, repertoire, user_color, positions or RepertoirePositions(repertoire))


def select_deepest_match(matches: Iterable[RepertoireMatchResult]) -> Optional[RepertoireMatchResult]:
    # Compare game plies, not distance from a possibly custom root. The
    # default answer is stable across metadata edits and matches prep-match.js.
    return min(matches, key=lambda m: (
        m.departure_ply is not None, -(m.departure_ply or 0),
        m.departure_reason == "line_ended", not m.expected_mainline,
        m.repertoire_id, m.expected_node_id or m.last_matched_node_id,
    ), default=None)


class RepertoireMatcher:
    """Matches many games against one fixed set of repertoires, indexing each
    repertoire's positions at most once across all of them."""

    def __init__(self, repertoires: Iterable[Repertoire]) -> None:
        self._repertoires = [(rep, RepertoirePositions(rep)) for rep in repertoires]

    def match(self, moves: List[MoveRecord], user_color: Color) -> Optional[RepertoireMatchResult]:
        matches = (
            match_game_to_repertoire(moves, rep, user_color, positions)
            for rep, positions in self._repertoires
            if rep.color is user_color
        )
        comparable = [match for match in matches if match is not None]
        best = select_deepest_match(comparable)
        if best is None:
            return None
        recalled = tuple((m.repertoire_id, node) for m in comparable for node in m.matched_own_ids)
        return replace(best, recalled=recalled)


def match_game_against_repertoires(
    moves: List[MoveRecord],
    repertoires: Iterable[Repertoire],
    user_color: Color,
) -> Optional[RepertoireMatchResult]:
    return RepertoireMatcher(repertoires).match(moves, user_color)
