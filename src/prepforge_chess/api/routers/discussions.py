"""Conversations follow positions, inside a repertoire's access boundary."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from prepforge_chess.api.deps import current_owner, get_repository, member_name
from prepforge_chess.api.access import require_access
from prepforge_chess.api.ratelimit import limiter
from prepforge_chess.core.board import Board
from prepforge_chess.storage.ports import CollaborationStore, DiscussionRoutes, RepertoireReader

router = APIRouter(prefix="/api/build/discussions", tags=["discussions"])


def position_key(fen: str) -> str:
    try:
        return " ".join(Board(fen).fen().split()[:4])
    except ValueError as exc:
        raise HTTPException(422, detail="Choose a valid board position.") from exc


def _stored_key(fen: str) -> str:
    # A tree FEN comes from ``core.board``, which names an en-passant square only
    # when a capture is legal, so its first four fields already are its key. Only
    # the few with an en-passant square are parsed again.
    parts = fen.split()
    return " ".join(parts[:4]) if parts[3:4] == ["-"] else position_key(fen)


def _positions(repo: RepertoireReader, rid, conn=None):
    repertoire = repo.load_repertoire(rid, conn=conn)
    return {_stored_key(node.fen): node.id for node in repertoire.root_node.walk()}


def _thread(repo: CollaborationStore, conn, rid, thread_id):
    row = repo.discussion_thread(conn, rid, thread_id)
    if not row:
        raise HTTPException(404, detail="Discussion not found.")
    return row


@router.get("")
def discussions(repertoire_id: str, owner: str = Depends(current_owner),
                repo: DiscussionRoutes = Depends(get_repository)):
    meta = require_access(repo, repertoire_id, owner)
    # The browser places each thread on its tree by ``position_key``: it already
    # holds every node's position, so this read never loads the tree.
    threads, messages = repo.discussions(repertoire_id)
    by_thread = {}
    for message in messages:
        by_thread.setdefault(message["thread_id"], []).append({
            "id": message["id"], "author": member_name(message["display_name"], message["email"]),
            "body": message["body"], "created_at": message["created_at"].isoformat(),
            "can_delete": meta["role"] == "owner" or message["author_id"] == owner,
        })
    return {"threads": [{
        "id": row["id"], "fen": row["fen"], "position_key": row["position_key"],
        "resolved": bool(row["resolved"]),
        "can_resolve": meta["role"] == "owner" or row["created_by"] == owner,
        "can_reanchor": meta["role"] in ("owner", "edit"),
        "messages": by_thread.get(row["id"], []),
    } for row in threads]}


class MessageBody(BaseModel):
    repertoire_id: str
    fen: str | None = Field(default=None, max_length=160)
    thread_id: str | None = None
    body: str = Field(min_length=1, max_length=5000)

    @field_validator("body")
    @classmethod
    def not_blank(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Write a message.")
        return value


@router.post("")
@limiter.limit("20/minute")
def add_message(request: Request, body: MessageBody, owner: str = Depends(current_owner),
                repo: DiscussionRoutes = Depends(get_repository)):
    require_access(repo, body.repertoire_id, owner)
    repo.op_actor, repo.op_kind = owner, "discussion"
    with repo.repertoire_edit(body.repertoire_id) as conn:
        now = datetime.now(timezone.utc)
        if body.thread_id:
            thread_id = _thread(repo, conn, body.repertoire_id, body.thread_id)["id"]
        else:
            key = position_key(body.fen or "")
            if key not in _positions(repo, body.repertoire_id, conn):
                raise HTTPException(409, detail="This position left the tree. Refresh before starting a discussion.")
            thread_id = repo.discussion_thread_at(conn, body.repertoire_id, key)
            if not thread_id:
                thread_id = str(uuid.uuid4())
                repo.start_discussion_thread(
                    conn, id=thread_id, repertoire_id=body.repertoire_id, fen=body.fen,
                    position_key=key, created_by=owner, resolved=0, created_at=now)
        repo.add_discussion_message(
            conn, id=str(uuid.uuid4()), thread_id=thread_id, author_id=owner, body=body.body, created_at=now)
        revision = repo.bump_revision(conn, body.repertoire_id, discussion_id=thread_id)
    return {"thread_id": thread_id, "revision": revision}


class DeleteBody(BaseModel):
    repertoire_id: str
    message_id: str


@router.post("/delete")
def delete_message(body: DeleteBody, owner: str = Depends(current_owner),
                   repo: DiscussionRoutes = Depends(get_repository)):
    meta = require_access(repo, body.repertoire_id, owner)
    repo.op_actor, repo.op_kind = owner, "discussion_update"
    with repo.repertoire_edit(body.repertoire_id) as conn:
        message = repo.discussion_message(conn, body.repertoire_id, body.message_id)
        if message is None:
            raise HTTPException(404, detail="Message not found.")
        if meta["role"] != "owner" and message["author_id"] != owner:
            raise HTTPException(403, detail="Only the author or repertoire owner can delete this message.")
        repo.delete_discussion_message(conn, message["thread_id"], body.message_id)
        revision = repo.bump_revision(conn, body.repertoire_id, discussion_id=message["thread_id"])
    return {"revision": revision}


class ThreadBody(BaseModel):
    repertoire_id: str
    thread_id: str
    resolved: bool | None = None
    fen: str | None = Field(default=None, max_length=160)


@router.post("/update")
def update_thread(body: ThreadBody, owner: str = Depends(current_owner),
                  repo: DiscussionRoutes = Depends(get_repository)):
    meta = require_access(repo, body.repertoire_id, owner)
    repo.op_actor, repo.op_kind = owner, "discussion_update"
    with repo.repertoire_edit(body.repertoire_id) as conn:
        row = _thread(repo, conn, body.repertoire_id, body.thread_id)
        values = {}
        if body.resolved is not None:
            if meta["role"] != "owner" and row["created_by"] != owner:
                raise HTTPException(403, detail="Only the author or repertoire owner can resolve this discussion.")
            values["resolved"] = int(body.resolved)
        if body.fen is not None:
            require_access(repo, body.repertoire_id, owner, "edit")
            key = position_key(body.fen)
            if key not in _positions(repo, body.repertoire_id, conn):
                raise HTTPException(409, detail="Choose a position in this repertoire.")
            existing = repo.discussion_thread_at(conn, body.repertoire_id, key)
            if existing and existing != body.thread_id:
                raise HTTPException(409, detail="That position already has a discussion. Choose another move.")
            values.update(fen=body.fen, position_key=key)
        if not values:
            raise HTTPException(422, detail="Choose a change.")
        repo.update_discussion_thread(conn, body.thread_id, values)
        revision = repo.bump_revision(conn, body.repertoire_id, discussion_id=body.thread_id)
    return {"thread_id": body.thread_id, "revision": revision}
