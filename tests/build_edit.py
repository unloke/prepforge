"""One change to a repertoire, sent the way Build sends it, for tests about something else."""
from __future__ import annotations

import uuid

import httpx

from api_helpers import csrf_headers
from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.models import MoveSource, OpeningNode
from prepforge_chess.services.opening_builder import child_by_uci, make_main

_ACTIONS = {
    "set_mainline": {"do": "mainline"},
    "disable_branch": {"do": "enable", "on": False},
    "enable_branch": {"do": "enable"},
    "delete": {"do": "delete"},
    "add_comment": {"do": "note"},
}


def _ops(what: str, body: dict) -> list[dict]:
    new = lambda: "tmp-" + uuid.uuid4().hex  # noqa: E731
    if what == "add-move":
        return [{"id": new(), "do": "add", "parent": body["parent_node_id"], "uci": body["move_uci"]}]
    if what == "add-moves":
        return [{"id": m["tempId"], "do": "add", "parent": m["parentRef"], "uci": m["uci"]} for m in body["moves"]]
    if what == "delete-nodes":
        return [{"id": new(), "do": "delete", "node": node} for node in body["node_ids"]]
    if what == "annotations":
        return [{"id": new(), "do": "draw", "node": body["node_id"],
                 "arrows": body.get("arrows", []), "circles": body.get("circles", [])}]
    return [{"id": new(), "node": body["node_id"], "value": body.get("value") or "", **_ACTIONS[body["action"]]}]


def build_edit(client, what: str, json: dict, device: str | None = None, headers: dict | None = None):
    """The tree afterwards (what changed, with ``since``), or the first refusal as a 400
    and a move that is gone as a 409. ``selected_node_id`` is the last move added."""
    headers = {**(csrf_headers(client) if headers is None else headers), **({"X-PF-Client": device} if device else {})}
    since, ops = json.get("since"), _ops(what, json)
    sent = client.post("/api/build/edits", headers=headers, json={
        "repertoire_id": json["repertoire_id"], "since": since or 0, "ops": ops})
    if sent.status_code != 200:
        return sent
    reply = sent.json()
    if reply["rejected"]:
        return httpx.Response(400, json={"detail": reply["rejected"][0]["message"]})
    if reply["dropped"] and what not in ("add-moves", "delete-nodes"):
        return httpx.Response(409, json={"detail": {"error": "node_deleted"}})
    if since is None:
        reply = {**client.get("/api/build/load", params={"repertoire_id": json["repertoire_id"]}).json(), **{
            key: reply[key] for key in ("id_map", "revisions", "dropped", "rejected", "revision")}}
    if reply["id_map"]:
        reply["selected_node_id"] = reply["id_map"][ops[-1]["id"]]
    return httpx.Response(200, json=reply)


def add_move(builder, repertoire_id: str, parent_node_id: str, move_uci: str, *, source=MoveSource.MANUAL,
             is_mainline: bool = False, is_user_prepared_move: bool = False,
             comment: str | None = None, tags: list[str] | None = None) -> OpeningNode:
    """Store a move straight through the repository, with the marks a test needs."""
    repo = builder.repository
    repertoire = repo.load_repertoire(repertoire_id)
    parent = repertoire.root_node.find(parent_node_id)
    node = child_by_uci(parent, move_uci)
    if node is None:
        move = ChessCore().apply_uci(parent.fen, move_uci, source=source)
        node = OpeningNode(
            id=str(uuid.uuid4()), repertoire_id=repertoire_id, parent_id=parent.id, move=move,
            fen=move.fen_after, side_to_move=move.side_to_move.opponent, source=source,
        )
        parent.children.append(node)
    node.is_user_prepared_move = node.is_user_prepared_move or is_user_prepared_move
    node.comment = node.comment or comment
    node.tags += [tag for tag in tags or [] if tag not in node.tags]
    if is_mainline:
        make_main(parent, node)
    repo.save_changed_nodes(repertoire, [parent, *parent.children])
    return node
