"""Which ``repertoire_access`` rows open a repertoire: one rule for every reader.

A team's grant holds only while the repertoire's owner is in the team, so a
player who leaves takes their preparation along.
"""
from __future__ import annotations

from sqlalchemy import select

from prepforge_chess.storage import sa_tables as t

_ACCESS = t.repertoire_access


def grant_holds():
    """A grant to a person, or to a team the repertoire's owner belongs to."""
    reps, sharer = t.repertoires.alias("granted"), t.team_members.alias("sharer")
    return _ACCESS.c.team_id.is_(None) | (
        select(sharer.c.id)
        .join(reps, reps.c.owner_user_id == sharer.c.user_id)
        .where(reps.c.id == _ACCESS.c.repertoire_id, sharer.c.team_id == _ACCESS.c.team_id)
        .correlate(_ACCESS)
        .exists()
    )


def granted_to(user_id: str):
    """The grants that reach ``user_id``: their own, and those of their teams."""
    mine = select(t.team_members.c.team_id).where(t.team_members.c.user_id == user_id)
    return ((_ACCESS.c.user_id == user_id) | _ACCESS.c.team_id.in_(mine)) & grant_holds()


def trained_shares_of(user_id: str):
    """The repertoires shared with ``user_id`` that they train: a share alone puts
    nothing in anyone's queue."""
    mine = t.trained_shares
    return (
        select(_ACCESS.c.repertoire_id)
        .join(mine, (mine.c.repertoire_id == _ACCESS.c.repertoire_id) & (mine.c.user_id == user_id))
        .where(granted_to(user_id))
    )
