"""The preparation book: every active repertoire an owner has, as slim trees.

Scout and Analyze only ask "does my tree play this move here?", so they need
each node's place in the tree and nothing else: no SAN/FEN replay, no engine
evaluations, no training progress or health. One read covers every active
repertoire, where each feature used to load them one by one through
``/api/build/load``.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.engine import Connection, Engine

from prepforge_chess.core.board import Board
from prepforge_chess.storage import sa_tables as t


def prep_scope(user_id: str, *, shared: bool):
    """Owned active trees plus direct/team grants for personal training.
    Public tokens confer no account grant. Scout writes target owned trees only.
    """
    reps, access, members = t.repertoires, t.repertoire_access, t.team_members
    owned = (reps.c.owner_user_id == user_id) & (reps.c.is_active == 1)
    if not shared:
        return owned
    teams = select(members.c.team_id).where(members.c.user_id == user_id)
    grants = select(access.c.repertoire_id).where((access.c.user_id == user_id) | access.c.team_id.in_(teams))
    return owned | (reps.c.owner_user_id.is_distinct_from(user_id) & reps.c.id.in_(grants))


def _slim_nodes(rows: list[Any]) -> list[dict[str, Any]]:
    """The nodes reachable from the root, root first, each with its depth."""
    children: dict[str | None, list[Any]] = {}
    for row in rows:
        children.setdefault(row.parent_id, []).append(row)
    out: list[dict[str, Any]] = []
    stack = [(root, 0) for root in reversed(children.get(None, [])[:1])]
    while stack:
        row, depth = stack.pop()
        out.append({
            "id": row.id,
            "parent_id": row.parent_id,
            "uci": row.uci,
            "depth": depth,
            "is_enabled": bool(row.is_enabled),
            "is_mainline": bool(row.is_mainline),
        })
        stack.extend((child, depth + 1) for child in reversed(children.get(row.id, [])))
    return out


def active_prep_trees_version(engine: Engine, owner_user_id: str, *, shared: bool = False) -> list[tuple[Any, ...]]:
    """What ``active_prep_trees`` depends on, in one small read: the active
    repertoires' ids in its order with their ``revision`` (bumped by every tree
    and metadata write) and ``updated_at`` (which also moves when one is switched
    on or off). Equal versions mean equal books."""
    reps = t.repertoires
    with engine.connect() as conn:
        return [tuple(row) for row in conn.execute(
            select(reps.c.id, reps.c.revision, reps.c.updated_at)
            .where(prep_scope(owner_user_id, shared=shared))
            .order_by(reps.c.updated_at.desc())
        )]


def active_prep_trees(engine: Engine, owner_user_id: str, *, shared: bool = False) -> list[dict[str, Any]]:
    """Every active repertoire ``owner_user_id`` owns, newest edit first, as
    ``{id, name, color, root_fen, nodes}`` with ``{id, parent_id, uci, depth, is_enabled,
    is_mainline}`` nodes."""
    reps, nodes = t.repertoires, t.opening_nodes
    with engine.connect() as conn:
        rep_rows = conn.execute(
            select(reps.c.id, reps.c.name, reps.c.color, reps.c.root_fen)
            .where(prep_scope(owner_user_id, shared=shared))
            .order_by(reps.c.updated_at.desc())
        ).all()
        ids = [row.id for row in rep_rows]
        node_rows = conn.execute(
            select(nodes.c.id, nodes.c.repertoire_id, nodes.c.parent_id, nodes.c.uci,
                   nodes.c.is_enabled, nodes.c.is_mainline)
            .where(nodes.c.repertoire_id.in_(ids))
        ).all() if ids else []
    by_rep: dict[str, list[Any]] = {}
    for row in node_rows:
        by_rep.setdefault(row.repertoire_id, []).append(row)
    return [
        {"id": row.id, "name": row.name, "color": row.color, "root_fen": row.root_fen, "nodes": _slim_nodes(by_rep.get(row.id, []))}
        for row in rep_rows
    ]


def first_choices(conn: Connection, root_fens: dict[str, str]) -> dict[str, dict[str, Any]]:
    """Where each repertoire first has more than one move, as ``{fen, last_move}``:
    the position that tells one repertoire from another. Reads one level at a time."""
    nodes = t.opening_nodes
    boards = {rep_id: Board(fen) for rep_id, fen in root_fens.items()}
    last: dict[str, str] = {}
    at = {row.id: row.repertoire_id for row in conn.execute(
        select(nodes.c.id, nodes.c.repertoire_id)
        .where(nodes.c.repertoire_id.in_(list(boards)), nodes.c.parent_id.is_(None))
    )} if boards else {}
    while at:
        replies: dict[str, list[Any]] = {}
        for row in conn.execute(
            select(nodes.c.id, nodes.c.parent_id, nodes.c.uci)
            .where(nodes.c.parent_id.in_(list(at)), nodes.c.is_enabled == 1)
        ):
            replies.setdefault(row.parent_id, []).append(row)
        forced = {moves[0].id: (at[parent], moves[0].uci) for parent, moves in replies.items() if len(moves) == 1}
        for rep_id, uci in forced.values():
            boards[rep_id].push_known(uci)
            last[rep_id] = uci
        at = {node_id: rep_id for node_id, (rep_id, _) in forced.items()}
    return {rep_id: {"fen": board.fen(), "last_move": last.get(rep_id)} for rep_id, board in boards.items()}
