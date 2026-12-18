"""Compare Lichess games the browser fetched with the caller's repertoires.

The server never calls Lichess for games: the browser reads the public export
and posts the PGN text of each identity here.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import islice
from typing import List, Optional

from prepforge_chess.core import pgn
from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.models import Color, MoveSource
from prepforge_chess.services.repertoire_matching import (
    RepertoireMatchResult,
    RepertoireMatcher,
)
from prepforge_chess.storage.ports import RepertoireReader


@dataclass
class GameMatchSummary:
    lichess_id: Optional[str]
    white: Optional[str]
    black: Optional[str]
    result: str
    user_color: str
    in_repertoire: bool
    matched_plies: int
    departure_ply: Optional[int]
    departure_move_uci: Optional[str]
    departure_reason: str
    repertoire_id: Optional[str]
    repertoire_name: Optional[str]
    move_san_history: List[str]
    expected_move_uci: Optional[str]
    expected_move_san: Optional[str]
    # The repertoire node of the move the user should have played (departures only).
    expected_node_id: Optional[str] = None
    # The deepest repertoire node the game still matched — the Build deep-link
    # target for backlogging an opponent novelty right where it appeared.
    last_matched_node_id: Optional[str] = None
    reentry_ply: Optional[int] = None
    reentry_node_ids: tuple[str, ...] = ()
    # True once this game's departure has been recorded as a training miss.
    training_recorded: bool = False
    # True when the departure was skipped because the move was reviewed after the game.
    reviewed_since: bool = False
    # Identity whose perspective was compared; never inferred from batch membership.
    source_account: Optional[str] = None
    # ISO-8601 UTC time (from the PGN UTCDate/UTCTime headers) so games from
    # several identities can be merged into one newest-first list.
    finished_at: Optional[str] = None


def _iso_from_pgn_datetime(date_value, time_value) -> Optional[str]:
    """Derive a game's timestamp from its PGN UTCDate/UTCTime.

    Lichess exports e.g. ``[UTCDate "2026.06.08"]`` + ``[UTCTime "10:00:00"]``.
    Missing/"?"/malformed headers yield None (unknown) so ranking falls back
    to the stable game-id tiebreak, never a guess.
    """
    from datetime import datetime, timezone

    if not date_value or not time_value:
        return None
    date_text = str(date_value).strip()
    time_text = str(time_value).strip()
    if "?" in date_text or "?" in time_text:
        return None
    try:
        naive = datetime.strptime("{0} {1}".format(date_text, time_text), "%Y.%m.%d %H:%M:%S")
    except ValueError:
        return None
    return naive.replace(tzinfo=timezone.utc).isoformat()


def _extract_lichess_id(site: Optional[str]) -> Optional[str]:
    if not site:
        return None
    cleaned = site.rstrip("/")
    if "lichess.org" not in cleaned:
        return None
    tail = cleaned.rsplit("/", 1)[-1]
    return tail or None


def determine_user_color(white: Optional[str], black: Optional[str], username: str) -> Optional[Color]:
    needle = username.strip().lower()
    if white and white.strip().lower() == needle:
        return Color.WHITE
    if black and black.strip().lower() == needle:
        return Color.BLACK
    return None


def compare_games(
    repository: RepertoireReader,
    sources: List[tuple[str, str]],
    count: int,
    *,
    owner_user_id: Optional[str] = None,
    verified_usernames: frozenset[str] = frozenset(),
) -> List[tuple]:
    """Compare ``(username, pgn_text)`` exports for linked and external identities.

    The union is deduped by game id, ordered newest-first by start time and
    truncated to ``count`` — "the last N games across all accounts", not
    N/len(accounts) per account. Results carry their source username as
    ``(summary, source)`` pairs.
    """
    core = ChessCore()
    matcher = RepertoireMatcher(
        repository.list_repertoires(
            owner_user_id=owner_user_id, active_only=True, include_evaluations=False
        )
    )
    collected: list = []
    for username, pgn_text in sources:
        # Exports arrive newest first. Stop the parser itself at the per-source
        # budget, including malformed games and duplicate ids.
        for parsed in islice(pgn.read_games(pgn_text), count):
            summary = _summarize_fetched(parsed, username, core, matcher)
            if summary is not None:
                collected.append((summary, username))
    # Resolve duplicate perspectives before truncation. A linked self perspective
    # wins over an external opponent, regardless of source collection order.
    # Canonical name breaks ties (including games between two linked identities).
    verified = {name.strip().lower() for name in verified_usernames}
    preferred = {}
    for summary, source in collected:
        gid = summary.lichess_id
        rank = (source.strip().lower() not in verified, source.strip().lower(), source)
        if gid and (gid not in preferred or rank < preferred[gid][0]):
            preferred[gid] = (rank, summary, source)
    seen_ids: set = set()
    merged: list = []
    for summary, source in collected:
        gid = summary.lichess_id
        if gid and gid in seen_ids:
            continue
        if gid:
            seen_ids.add(gid)
            _, summary, source = preferred[gid]
        merged.append((summary, source))
    # Stable sort: games without a time keep their per-identity PGN order
    # (Lichess returns newest first) after every timestamped game.
    merged.sort(key=lambda pair: pair[0].finished_at or "", reverse=True)
    return merged[:count]


def _summarize_fetched(parsed: pgn.Game, username: str, core: ChessCore, matcher: RepertoireMatcher):
    headers = parsed.headers
    user_color = determine_user_color(headers.get("White"), headers.get("Black"), username)
    if parsed.errors or user_color is None:
        return None
    try:
        game = core.game_from_pgn(parsed, source=MoveSource.IMPORTED_PGN)
    except ValueError:
        return None
    match: Optional[RepertoireMatchResult] = matcher.match(game.moves, user_color)
    return GameMatchSummary(
        lichess_id=_extract_lichess_id(headers.get("Site")),
        white=game.white,
        black=game.black,
        result=headers.get("Result", "*"),
        source_account=username,
        finished_at=_iso_from_pgn_datetime(headers.get("UTCDate"), headers.get("UTCTime")),
        user_color=user_color.value,
        move_san_history=[move.san for move in game.moves],
        in_repertoire=bool(match and match.matched_plies > 0),
        matched_plies=match.matched_plies if match else 0,
        departure_reason=match.departure_reason if match else "no_repertoire_for_color",
        departure_ply=match.departure_ply if match else None,
        departure_move_uci=match.departure_move_uci if match else None,
        repertoire_id=match.repertoire_id if match else None,
        repertoire_name=match.repertoire_name if match else None,
        expected_move_uci=match.expected_move_uci if match else None,
        expected_move_san=match.expected_move_san if match else None,
        expected_node_id=match.expected_node_id if match else None,
        last_matched_node_id=match.last_matched_node_id if match else None,
        reentry_ply=match.reentry_ply if match else None,
        reentry_node_ids=match.reentry_node_ids if match else (),
    )
