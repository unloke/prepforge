"""Account data management (F-05): self-service export and deletion.

Export bundles everything the account owns (profile, linked identities,
settings, games with PGN and analysis, repertoires as packages and who they are
shared with, messages, teams, training progress and sessions) into one JSON document
whose scope matches what deletion removes. The Library's Import takes the file back.

Deletion is a complete flow, not a policy paragraph: it takes an explicit
confirmation, removes owned data with per-table counts, kills every session and
reset token, unlinks accounts, revokes share links (their repertoire rows die),
and reports what was removed. Shared engine data (positions, evaluation
snapshots) is intentionally NOT deleted here — two owners' identical analyses
can share one snapshot row — it is reclaimed by the data-lifecycle pass when
nothing references it (see services/data_lifecycle.py).
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from prepforge_chess.api.config import Settings, get_settings
from prepforge_chess.api.db import get_db
from prepforge_chess.api.deps import current_user, get_repository
from prepforge_chess.api.models import (
    AuthSession,
    LinkedAccount,
    PasswordResetToken,
    Team,
    TeamMember,
    User,
)
from prepforge_chess.api.ratelimit import limiter
from prepforge_chess.api.security import verify_password
from prepforge_chess.api.routers.lichess import revoke_later
from prepforge_chess.api.routers.teams import hand_over, successor
from prepforge_chess.services.repertoire_export import RepertoireExportService
from prepforge_chess.core.models import AnalysisResult
from prepforge_chess.storage.ports import AccountDataStore

router = APIRouter(prefix="/api/account", tags=["account"])


def _analysis(result: AnalysisResult | None) -> dict[str, Any] | None:
    if result is None:
        return None
    return {
        "analyzed_at": result.analyzed_at.isoformat(),
        "engine": result.engine,
        "depth": result.depth,
        "summary": result.summary,
        "critical_ply": result.critical_ply,
        "moves": [
            {
                "ply": move.ply,
                "san": move.san,
                "classification": move.classification.value,
                "best_move_uci": move.best_move_uci,
                "score_cp": move.engine_eval_after and move.engine_eval_after.score_cp,
                "mate_in": move.engine_eval_after and move.engine_eval_after.mate_in,
                "comment": move.comment,
                "generated_comment": move.generated_comment,
            }
            for move in result.move_results
        ],
    }


@router.get("/export")
@limiter.limit("5/hour")
def export_account(
    request: Request,
    user: User = Depends(current_user),
    repo: AccountDataStore = Depends(get_repository),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """Download everything this account owns as one JSON bundle.

    The scope is exactly the deletion scope below — what you can take with you
    is what leaving removes (minus shared engine snapshots)."""
    exporter = RepertoireExportService()
    linked = db.scalars(
        select(LinkedAccount).where(LinkedAccount.user_id == user.id)
    ).all()
    settings_rows = repo.list_owner_settings(user.id)
    metadata = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "account": {
            "id": user.id,
            "email": user.email,
            "display_name": user.display_name,
            "created_at": user.created_at.isoformat() if user.created_at else None,
        },
        "linked_accounts": [
            {
                "provider": row.provider,
                "provider_user_id": row.provider_user_id,
                "is_primary": row.is_primary,
            }
            for row in linked
        ],
        "settings": settings_rows,
        "teams": [
            {"name": name, "role": role.value, "joined_at": joined.isoformat()}
            for name, role, joined in db.execute(
                select(Team.name, TeamMember.role, TeamMember.created_at)
                .join(Team, Team.id == TeamMember.team_id)
                .where(TeamMember.user_id == user.id)
                .order_by(TeamMember.created_at)
            )
        ],
    }

    def games():
        for game in repo.iter_games(owner_user_id=user.id, render_pgn=True):
            yield {
                "id": game.id,
                "source": game.source.value,
                "white": game.white,
                "black": game.black,
                "result": game.result.value,
                "played_at": game.played_at.isoformat() if game.played_at else None,
                "lichess_id": game.lichess_id,
                "pgn": game.pgn,
                "analysis": _analysis(repo.load_latest_analysis_result(game.id, owner_user_id=user.id)),
            }

    def repertoires():
        for row in repo.list_repertoire_metas(owner_user_id=user.id):
            rep = repo.load_repertoire(row["id"], owner_user_id=user.id)
            if rep is not None:
                yield json.loads(exporter.export_package_json(rep))

    def shares():
        for row in repo.list_repertoire_metas(owner_user_id=user.id):
            meta = repo.repertoire_meta(row["id"]) or {}
            grants = repo.repertoire_grants(row["id"])
            link = {key: meta.get(key) for key in ("share_role", "share_expires_at")} if meta.get("share_enabled") else None
            if grants or link:
                yield {
                    "repertoire_id": row["id"],
                    "link": link,
                    "with": [{"team" if g.get("team_id") else "person": g["name"], "role": g["role"]} for g in grants],
                }

    def stream():
        yield json.dumps(metadata, ensure_ascii=True)[:-1]
        for key, entries in [
            ("games", games()),
            ("repertoires", repertoires()),
            ("shares", shares()),
            ("messages", repo.iter_messages_by(user.id)),
            ("training_progress", repo.iter_owner_training_progress(user.id)),
            ("train_reviews", repo.iter_owner_train_reviews(user.id)),
            ("training_sessions", repo.iter_owner_training_sessions(user.id)),
        ]:
            yield f',"{key}":['
            first = True
            for entry in entries:
                yield ("" if first else ",") + json.dumps(entry, ensure_ascii=True, default=lambda value: value.isoformat())
                first = False
            yield "]"
        yield "}"

    filename = "prepforge-export-{0}.json".format(datetime.now(timezone.utc).date().isoformat())
    return StreamingResponse(stream(), media_type="application/json", headers={
        "Content-Disposition": f'attachment; filename="{filename}"',
    })


class DeleteAccountBody(BaseModel):
    account_id: str
    # An account with a password gives it; any other types DELETE.
    current_password: str = Field(default="", max_length=200)
    confirm: str = ""


@router.delete("")
@limiter.limit("5/hour")
def delete_account(
    request: Request,
    body: DeleteAccountBody,
    response: Response,
    tasks: BackgroundTasks,
    user: User = Depends(current_user),
    repo: AccountDataStore = Depends(get_repository),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    """Delete the account and everything it owns — a completable flow (F-05).

    Requires the confirmed account ID and proof that its owner asks. Returns per-table
    counts so the user (and support) can see what happened. Every session and
    reset token dies with the account, and public share links stop resolving
    because their repertoire rows are gone. Already-made copies by other users
    (forks) are independent and cannot be recalled."""
    # A different tab may have replaced the session since the dialog opened.
    if body.account_id != user.id:
        raise HTTPException(status_code=409, detail="Account changed. Reload and try again.")
    if user.password_hash is not None:
        if not verify_password(body.current_password, user.password_hash):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="current password is incorrect")
    elif body.confirm != "DELETE":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='confirm must be exactly "DELETE"',
        )
    # D-05: domain rows (Core repository) and identity rows (ORM Session) used
    # to commit as two transactions, so a failure in the second left an account
    # whose content was gone but which could still sign in. Both halves now run
    # on THIS session's connection and commit together.
    counts = repo.delete_owner_data(user.id, conn=db.connection())

    try:
        # Identity rows: explicit deletes (FK cascades are not relied on — SQLite
        # in tests does not enforce them, and a dangling session would be a
        # credential outliving the account).
        for key, model in (
            ("sessions", AuthSession),
            ("password_reset_tokens", PasswordResetToken),
            ("linked_accounts", LinkedAccount),
        ):
            rows = db.scalars(select(model).where(model.user_id == user.id)).all()
            counts[key] = len(rows)
            for row in rows:
                if model is LinkedAccount:
                    revoke_later(tasks, row)
                db.delete(row)
        # A team this user owns goes on under another member, and ends with its last one.
        counts["teams"] = 0
        for team in db.scalars(select(Team).where(Team.owner_user_id == user.id)).all():
            heir = successor(db, team)
            if heir is not None:
                hand_over(db, team, heir)
                continue
            counts["teams"] += 1
            db.delete(team)  # with its last membership and its invite
        db.flush()
        counts["team_memberships"] = db.execute(delete(TeamMember).where(TeamMember.user_id == user.id)).rowcount

        db.delete(user)
        db.commit()
    except Exception:
        # Nothing partial survives: the content delete is in this transaction too.
        db.rollback()
        raise

    response.delete_cookie(settings.session_cookie_name, path="/")
    return {"deleted": counts}
