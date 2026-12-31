"""Teams: share repertoires with a group.

A *team* is a feature, not a pricing tier: creating one is **open to every signed-in
user**. Membership has roles
(owner/admin/member); owners and admins ("managers") handle membership, member
roles, and the team's invite link.

Members are added two ways:

* by **Lichess username** -- resolved to the PrepForge user who linked that handle
  (chess-native; no email to remember); or
* via the team's **invite link** -- a shareable code anyone can redeem to join
  themselves (covers people who have not linked Lichess yet).

Repertoires are shared with a team via ``POST /api/repertoires/access`` (in
``workspace.py``) at a role -- view, copy or edit -- that every member gets. A
team role here (owner/admin/member) governs managing the team, never a repertoire.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from prepforge_chess.api.db import get_db
from prepforge_chess.api.deps import current_user, get_repository, member_name, registered_user
from prepforge_chess.api.models import LinkedAccount, Team, TeamInvite, TeamMember, User
from prepforge_chess.api.ratelimit import limiter
from prepforge_chess.api.security import decrypt_token, encrypt_token
from prepforge_chess.core.text import clean_name
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.ports import SharingStore
from prepforge_chess.storage.types import TeamRole

router = APIRouter(prefix="/api/teams", tags=["teams"])

# Roles allowed to manage membership, roles, and the invite link.
_MANAGER_ROLES = {TeamRole.owner, TeamRole.admin}

# Lichess identities live in ``LinkedAccount`` under this provider string (see
# ``routers.lichess.PROVIDER``). Inlined to keep the teams<-workspace import graph
# acyclic; the value is a stable public OAuth provider name.
_LICHESS_PROVIDER = "lichess"


def user_team_ids(db: Session, user_id: str) -> set[str]:
    """Every team id the user belongs to -- the read-access widening set used by the
    repertoire-sharing gate. Empty set means no widening (isolation preserved)."""
    rows = db.execute(
        select(TeamMember.team_id).where(TeamMember.user_id == user_id)
    ).scalars().all()
    return set(rows)


def _membership(db: Session, team_id: str, user_id: str) -> TeamMember | None:
    return db.execute(
        select(TeamMember).where(
            TeamMember.team_id == team_id, TeamMember.user_id == user_id
        )
    ).scalar_one_or_none()


def _require_member(db: Session, team_id: str, user: User) -> TeamMember:
    """Caller must belong to the team, else 404 (don't reveal a team's existence)."""
    member = _membership(db, team_id, user.id)
    if member is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="team not found")
    return member


def _require_manager(db: Session, team_id: str, user: User) -> TeamMember:
    member = _require_member(db, team_id, user)
    if member.role not in _MANAGER_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="owner or admin role required"
        )
    return member


def _member_count(db: Session, team_id: str) -> int:
    return int(
        db.execute(
            select(func.count()).select_from(TeamMember).where(TeamMember.team_id == team_id)
        ).scalar_one()
    )


def _team_out(
    db: Session, team: Team, role: TeamRole, member_count: int | None = None
) -> dict[str, object]:
    return {
        "id": team.id,
        "name": team.name,
        "role": role.value,
        "member_count": _member_count(db, team.id) if member_count is None else member_count,
    }


# --- invite-code hashing ----------------------------------------------------
# Only the SHA-256 of the code is stored (mirrors ``security.hash_session_token``):
# a DB leak never yields a working invite. The raw code is shown once, at mint time.

def _hash_invite_code(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _live_invite(db: Session, code: str) -> TeamInvite | None:
    """The invite a (raw) code names, if it exists and has not expired; else None."""
    invite = db.execute(
        select(TeamInvite).where(TeamInvite.code_hash == _hash_invite_code(code))
    ).scalar_one_or_none()
    if invite is None:
        return None
    if invite.expires_at is not None and invite.expires_at <= datetime.now(timezone.utc):
        return None
    return invite


# --- create / list ----------------------------------------------------------


class CreateTeamBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def name_not_blank(cls, value: str) -> str:
        stripped = clean_name(value)
        if not stripped:
            raise ValueError("name must not be blank")
        return stripped


@router.post("")
@limiter.limit("10/hour")
def create_team(
    request: Request,
    body: CreateTeamBody,
    user: User = Depends(registered_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Create a team (any signed-in user) and enroll the caller as its owner."""
    team = Team(name=body.name, owner_user_id=user.id, kind="team")
    db.add(team)
    db.flush()  # assign team.id before the membership row references it
    db.add(TeamMember(team_id=team.id, user_id=user.id, role=TeamRole.owner))
    db.commit()
    return _team_out(db, team, TeamRole.owner)


@router.get("")
@limiter.limit("120/minute")
def list_teams(
    request: Request,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Teams the caller belongs to, each with the caller's role."""
    # Member counts for every listed team in one grouped query, not one per team.
    mine = aliased(TeamMember)
    counts = (
        select(TeamMember.team_id, func.count().label("members"))
        .where(TeamMember.team_id.in_(select(mine.team_id).where(mine.user_id == user.id)))
        .group_by(TeamMember.team_id)
        .subquery()
    )
    rows = db.execute(
        select(Team, mine.role, counts.c.members)
        .join(mine, mine.team_id == Team.id)
        .join(counts, counts.c.team_id == Team.id)
        .where(mine.user_id == user.id)
        .order_by(Team.created_at.desc())
    ).all()
    return {"teams": [_team_out(db, team, role, members) for team, role, members in rows]}


# --- invite link: redeem (declared before ``/{team_id}`` so the literal "join"
#     segment is unambiguous) -------------------------------------------------


@router.get("/join/{code}")
@limiter.limit("60/minute")
def join_preview(
    request: Request,
    code: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Preview the team an invite code points at, so the joiner sees what they're
    joining before committing. 404 if the code is unknown or expired."""
    invite = _live_invite(db, code)
    team = db.get(Team, invite.team_id) if invite is not None else None
    if invite is None or team is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="this invite link is invalid or has expired",
        )
    return {
        "team_id": team.id,
        "name": team.name,
        "member_count": _member_count(db, team.id),
        "already_member": _membership(db, team.id, user.id) is not None,
    }


@router.post("/join/{code}")
@limiter.limit("60/minute")
def join_team(
    request: Request,
    code: str,
    user: User = Depends(registered_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Redeem an invite code to join its team as a plain member. Idempotent: a
    second redemption by an existing member is a no-op (never an error)."""
    invite = _live_invite(db, code)
    team = db.get(Team, invite.team_id) if invite is not None else None
    if invite is None or team is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="this invite link is invalid or has expired",
        )
    existing = _membership(db, team.id, user.id)
    if existing is not None:
        return {
            "joined": False,
            "already_member": True,
            "team": _team_out(db, team, existing.role),
        }
    db.add(TeamMember(team_id=team.id, user_id=user.id, role=TeamRole.member))
    try:
        db.commit()
    except IntegrityError:
        # A concurrent redemption by the same user added the row first.
        db.rollback()
        existing = _membership(db, team.id, user.id)
        if existing is None:
            raise
        return {"joined": False, "already_member": True, "team": _team_out(db, team, existing.role)}
    return {
        "joined": True,
        "already_member": False,
        "team": _team_out(db, team, TeamRole.member),
    }


# --- team detail ------------------------------------------------------------


@router.get("/{team_id}")
@limiter.limit("120/minute")
def team_detail(
    request: Request,
    team_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    repo: SharingStore = Depends(get_repository),
) -> dict[str, object]:
    """Team + its members + repertoires shared to it (caller must be a member).
    Managers additionally see whether an invite link exists (never the code)."""
    me = _require_member(db, team_id, user)
    team = db.get(Team, team_id)
    members = db.execute(
        select(TeamMember, User)
        .join(User, User.id == TeamMember.user_id)
        .where(TeamMember.team_id == team_id)
        .order_by(TeamMember.created_at)
    ).all()
    # Repertoires are shared here only while their owner is a member, so this names
    # those too.
    names = {u.id: member_name(u.display_name, u.email) for _, u in members}
    # A member with several linked identities shows their primary one: it is
    # ordered last, so it is the value the dict keeps.
    lichess_by_user = {
        link.user_id: link.provider_user_id
        for link in db.execute(
            select(LinkedAccount).where(
                LinkedAccount.provider == _LICHESS_PROVIDER,
                LinkedAccount.user_id.in_([u.id for _, u in members]),
            ).order_by(LinkedAccount.is_primary, LinkedAccount.created_at.desc(), LinkedAccount.id.desc())
        ).scalars()
    }
    shared = repo.list_repertoires_shared_to_team(team_id)
    out = _team_out(db, team, me.role, len(members))
    out["members"] = [
        {
            "user_id": u.id,
            "display_name": names[u.id],
            "lichess_username": lichess_by_user.get(u.id),
            "role": m.role.value,
        }
        for m, u in members
    ]
    out["shared_repertoires"] = [
        {
            "id": item["id"],
            "name": item["name"],
            "color": item["color"],
            "owner_user_id": item["owner_user_id"],
            "role": item["role"],
            "fen": item["fen"],
            "last_move": item["last_move"],
            "owner_display_name": names.get(item["owner_user_id"]),
        }
        for item in shared
    ]
    if me.role in _MANAGER_ROLES:
        out["invite"] = _invite_status(db, team_id)
    return out


# --- membership: add / remove / role ----------------------------------------


class AddMemberBody(BaseModel):
    lichess_username: str = Field(min_length=1, max_length=120)
    role: Literal["admin", "member"] = "member"

    @field_validator("lichess_username")
    @classmethod
    def username_not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("lichess_username must not be blank")
        return stripped


@router.post("/{team_id}/members")
@limiter.limit("30/minute")
def add_member(
    request: Request,
    team_id: str,
    body: AddMemberBody,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Add a member by their Lichess username. Owner/admin only. The handle is
    resolved to the PrepForge user who linked it (case-insensitive); if no member
    has linked that handle we 404 with an actionable message pointing at the invite
    link -- we never silently create anything."""
    _require_manager(db, team_id, user)
    role = TeamRole(body.role)
    handle = body.lichess_username.strip()
    target_link = db.execute(
        select(LinkedAccount).where(
            LinkedAccount.provider == _LICHESS_PROVIDER,
            func.lower(LinkedAccount.provider_user_id) == handle.lower(),
        )
    ).scalars().first()
    if target_link is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=(
                f"No PrepForge member has linked the Lichess account '{handle}'. "
                "Use the team's invite link to add them."
            ),
        )
    if _membership(db, team_id, target_link.user_id) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="already a member"
        )
    db.add(TeamMember(team_id=team_id, user_id=target_link.user_id, role=role))
    try:
        db.commit()
    except IntegrityError as exc:  # a concurrent add or join of the same user
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="already a member") from exc
    target = db.get(User, target_link.user_id)
    return {
        "user_id": target_link.user_id,
        "display_name": member_name(target.display_name, target.email) if target else None,
        "lichess_username": target_link.provider_user_id,
        "role": role.value,
    }


@router.delete("/{team_id}/members/{user_id}")
@limiter.limit("30/minute")
def remove_member(
    request: Request,
    team_id: str,
    user_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    """Remove a member. Owner/admin can remove anyone (except the owner); any member
    may remove themselves (leave). What they shared with the team goes with them.
    Removing someone else renews the invite link they may still have."""
    target = _membership(db, team_id, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="not a member")
    if target.role == TeamRole.owner:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="cannot remove the team owner"
        )
    if user_id != user.id:
        _require_manager(db, team_id, user)  # removing someone else needs manage rights
    else:
        _require_member(db, team_id, user)  # self-leave still requires being a member
    _unshare(db, team_id, t.repertoires.c.owner_user_id == user_id)
    if user_id != user.id and (invite := _invite(db, team_id)) is not None:
        _new_code(invite, user)
    db.delete(target)
    db.commit()
    return {"removed": True}


def _unshare(db: Session, team_id: str, which) -> None:
    db.execute(delete(t.repertoire_access).where(
        t.repertoire_access.c.team_id == team_id,
        t.repertoire_access.c.repertoire_id.in_(select(t.repertoires.c.id).where(which)),
    ))


@router.delete("/{team_id}/repertoires/{repertoire_id}")
@limiter.limit("30/minute")
def unshare_repertoire(
    request: Request,
    team_id: str,
    repertoire_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    """Take a repertoire out of the team: its owner, or a team manager. The
    repertoire and its other shares stay as they are."""
    member = _require_member(db, team_id, user)
    owner = db.scalar(select(t.repertoires.c.owner_user_id).where(t.repertoires.c.id == repertoire_id))
    if owner != user.id and member.role not in _MANAGER_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="owner or admin role required")
    _unshare(db, team_id, t.repertoires.c.id == repertoire_id)
    db.commit()
    return {"removed": True}


class UpdateMemberRoleBody(BaseModel):
    role: Literal["owner", "admin", "member"]


def hand_over(db: Session, team: Team, member: TeamMember) -> None:
    """Make ``member`` the team's owner. Whoever was is an admin afterwards."""
    before = _membership(db, team.id, team.owner_user_id)
    if before is not None:
        before.role = TeamRole.admin
    member.role = TeamRole.owner
    team.owner_user_id = member.user_id


def successor(db: Session, team: Team) -> TeamMember | None:
    """Who takes over a team whose owner deletes their account: the admin who has been
    in it longest, else the member who has."""
    return db.scalar(
        select(TeamMember)
        .where(TeamMember.team_id == team.id, TeamMember.user_id != team.owner_user_id)
        .order_by((TeamMember.role == TeamRole.admin).desc(), TeamMember.created_at, TeamMember.id)
        .limit(1)
    )


@router.patch("/{team_id}/members/{user_id}")
@limiter.limit("30/minute")
def update_member_role(
    request: Request,
    team_id: str,
    user_id: str,
    body: UpdateMemberRoleBody,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Promote/demote a member between admin and member. Owner/admin only; an admin may
    demote themselves. A team has one owner: only they can give the role away, and
    become an admin by it. A no-op (role unchanged) succeeds idempotently."""
    me = _require_manager(db, team_id, user)
    role = TeamRole(body.role)
    target = _membership(db, team_id, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="not a member")
    if target.role == role:
        return {"user_id": user_id, "role": role.value}
    if role == TeamRole.owner:
        if me.role != TeamRole.owner:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="team owner role required")
        hand_over(db, db.get(Team, team_id), target)
    elif target.role == TeamRole.owner:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="cannot change the team owner's role",
        )
    else:
        target.role = role
    db.commit()
    return {"user_id": user_id, "role": role.value}


# --- invite link: manage ----------------------------------------------------


def _invite(db: Session, team_id: str) -> TeamInvite | None:
    return db.scalar(select(TeamInvite).where(TeamInvite.team_id == team_id))


def _new_code(invite: TeamInvite, user: User) -> str:
    """Give the invite a fresh code; the link sent out before stops working."""
    code = secrets.token_urlsafe(9)
    invite.code_hash = _hash_invite_code(code)
    invite.encrypted_code = encrypt_token(code)
    invite.created_by_user_id = user.id
    invite.created_at = datetime.now(timezone.utc)
    invite.expires_at = None
    return code


def _invite_status(db: Session, team_id: str) -> dict[str, object]:
    """Return the active invite link details for team managers without rotating it."""
    invite = _invite(db, team_id)
    if invite is None:
        return {"exists": False}
    code = decrypt_token(invite.encrypted_code)
    return {
        "exists": True,
        "code": code,
        "url": f"/?join={code}",
        "created_at": invite.created_at.isoformat() if invite.created_at else None,
        "expires_at": invite.expires_at.isoformat() if invite.expires_at else None,
    }


@router.get("/{team_id}/invite")
@limiter.limit("60/minute")
def invite_status(
    request: Request,
    team_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Read the team's active invite link without rotating it. Owner/admin only."""
    _require_manager(db, team_id, user)
    return _invite_status(db, team_id)


@router.post("/{team_id}/invite")
@limiter.limit("10/minute")
def create_invite(
    request: Request,
    team_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Mint (or rotate) the team's invite link. Owner/admin only."""
    _require_manager(db, team_id, user)
    invite = _invite(db, team_id) or TeamInvite(team_id=team_id)
    code = _new_code(invite, user)
    db.add(invite)
    db.commit()
    return {"code": code, "url": f"/?join={code}", "expires_at": None}


@router.delete("/{team_id}/invite", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/minute")
def revoke_invite(
    request: Request,
    team_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> Response:
    """Revoke the team's invite link (existing links stop working). Owner/admin only."""
    _require_manager(db, team_id, user)
    invite = _invite(db, team_id)
    if invite is not None:
        db.delete(invite)
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- rename / delete --------------------------------------------------------


class UpdateTeamBody(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def name_not_blank(cls, value: str) -> str:
        stripped = clean_name(value)
        if not stripped:
            raise ValueError("name must not be blank")
        return stripped


@router.patch("/{team_id}")
@limiter.limit("30/minute")
def update_team(
    request: Request,
    team_id: str,
    body: UpdateTeamBody,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """Rename a team. Owner/admin only."""
    member = _require_manager(db, team_id, user)
    team = db.get(Team, team_id)
    if team is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="team not found")
    team.name = body.name
    db.commit()
    return _team_out(db, team, member.role)


@router.delete("/{team_id}")
@limiter.limit("10/minute")
def delete_team(
    request: Request,
    team_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> dict[str, bool]:
    """Delete a team. Team owner only. Its invite row and repertoire grants cascade
    away with it (FK ON DELETE CASCADE)."""
    member = _require_member(db, team_id, user)
    if member.role != TeamRole.owner:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="team owner role required"
        )
    team = db.get(Team, team_id)
    if team is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="team not found")
    db.delete(team)
    db.commit()
    return {"deleted": True}
