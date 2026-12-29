"""Build's edit queue: every change a player makes to a tree, applied in the order made.

One request holds one transaction under the repertoire's write lock. Only the lines
the edits touch are read, so the cost follows the edit and not the size of the tree.
An edit is answered by its own id: applied, dropped (its move was deleted elsewhere
first) or rejected with the reason; one that fails never holds back the others.
"""
from __future__ import annotations

import uuid
from typing import Annotated, Any, Dict, Iterable, List, Literal, Optional

from pydantic import AfterValidator, BaseModel, Field, ValidationError

from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.limits import MAX_ANNOTATIONS_PER_KIND, MAX_LINE_PLIES
from prepforge_chess.core.models import MoveSource, OpeningNode
from prepforge_chess.services.opening_builder import child_by_uci, cut_subtree, make_main, node_snapshot
from prepforge_chess.services.repertoire_export import valid_arrows, valid_circles
from prepforge_chess.storage.ports import EditStore

# In a receipt, in place of the revision (which starts at 1).
_DROPPED = 0

_NodeRef = Annotated[str, Field(min_length=1, max_length=120)]


class BuildEdit(BaseModel):
    """One edit. ``node`` and ``parent`` are a stored id, or the ``tmp-`` id under
    which this browser added the move."""
    id: _NodeRef
    do: Literal["add", "delete", "note", "draw", "enable", "mainline"]
    node: Optional[_NodeRef] = None
    # add
    parent: Optional[_NodeRef] = None
    uci: str = Field(default="", max_length=8)
    # note: what it says now, and what it said when the player began to write
    value: str = ""
    was: Optional[str] = None
    # draw
    arrows: Annotated[List[str], AfterValidator(valid_arrows)] = Field(
        default_factory=list, max_length=MAX_ANNOTATIONS_PER_KIND)
    circles: Annotated[List[str], AfterValidator(valid_circles)] = Field(
        default_factory=list, max_length=MAX_ANNOTATIONS_PER_KIND)
    # enable; ``alone`` leaves what was switched off below it
    on: bool = True
    alone: bool = False

    @property
    def target(self) -> str:
        return (self.parent if self.do == "add" else self.node) or ""

    @property
    def kind(self) -> str:
        """The name of this edit in the activity log."""
        if self.do == "enable":
            return "enable_branch" if self.on else "disable_branch"
        return {"add": "add_moves", "delete": "delete_nodes", "note": "add_comment",
                "draw": "annotate", "mainline": "set_mainline"}[self.do]


def apply_edits(
    repo: EditStore, owner: str, repertoire_id: str, edits: Iterable[Dict[str, Any]],
) -> Dict[str, Any]:
    """``id_map`` (temporary id to stored id), ``revisions`` (edit id to the logged
    write it is part of), ``dropped`` and ``rejected`` (``{op, message}``)."""
    with repo.repertoire_edit(repertoire_id) as conn:
        batch = _Batch(repo, conn, owner, repertoire_id)
        batch.run(edits)
        return {"id_map": batch.id_map, "revisions": batch.revisions,
                "dropped": batch.dropped, "rejected": batch.rejected}


class _Batch:
    def __init__(self, repo: EditStore, conn, owner: str, repertoire_id: str):
        self.repo, self.conn, self.owner, self.repertoire_id = repo, conn, owner, repertoire_id
        self.id_map: Dict[str, str] = {}
        self.revisions: Dict[str, int] = {}
        self.dropped: List[str] = []
        self.rejected: List[Dict[str, str]] = []
        self.kind = ""
        self.unsaved: List[BuildEdit] = []

    def run(self, raw: Iterable[Dict[str, Any]]) -> None:
        edits: List[BuildEdit] = []
        for item in raw:
            try:
                edits.append(BuildEdit.model_validate(item))
            except ValidationError as exc:
                self._reject(str(item.get("id", "")), "Not a valid edit: " + exc.errors()[0]["msg"])
        # What earlier requests already did: the answer to one of them may be lost.
        done = self.repo.edit_receipts(self.conn, self.owner)
        for edit in edits:
            for ref in (edit.id, edit.target):
                revision, node_id = done.get(ref, (None, None))
                if node_id:
                    self.id_map[ref] = node_id
                if revision and ref == edit.id:
                    self.revisions[ref] = revision
                if revision == _DROPPED and ref == edit.id:
                    self.dropped.append(ref)
        self.todo = [edit for edit in edits if edit.id not in done]
        self._read()
        for edit in self.todo:
            self._apply(edit)
        self._save()
        # Kept for an edit that changed nothing too: a repeat of it must not act on
        # what somebody else did in between.
        refused = {entry["op"] for entry in self.rejected}
        self.repo.write_edit_receipt(self.conn, self.owner, {
            edit.id: (_DROPPED if edit.id in self.dropped else self.revisions.get(edit.id), self.id_map.get(edit.id))
            for edit in self.todo if edit.id not in refused
        })

    def _stored(self, edit: BuildEdit) -> str:
        return self.id_map.get(edit.target, edit.target)

    def _reject(self, edit_id: str, message: str) -> None:
        self.rejected.append({"op": edit_id, "message": message})

    # ------------------------------------------------------------ the part read

    def _read(self, *whole_lines: str) -> None:
        """The edited moves with everything above them and beside them. ``whole`` holds
        the ids whose replies were all read."""
        self.repertoire, self.whole = self.repo.load_lines(
            self.repertoire_id, {self._stored(edit) for edit in self.todo},
            below={*whole_lines, *(self._stored(edit) for edit in self.todo if _needs_subtree(edit))},
        )
        self.nodes = {node.id: node for node in self.repertoire.root_node.walk()}
        self.before = node_snapshot(self.repertoire.root_node)

    def _with_children(self, node: OpeningNode, *, subtree: bool = False) -> OpeningNode:
        """``node`` with its replies (or its whole line) read. They nearly always are;
        a move that turned out to be there already is the exception."""
        if all(each.id in self.whole for each in (node.walk() if subtree else (node,))):
            return node
        self._save()
        self._read(node.id)
        return self.nodes[node.id]

    def _save(self) -> None:
        """Log what changed since the last save as one write of one kind."""
        if not self.unsaved:
            return
        after = node_snapshot(self.repertoire.root_node)
        changed = [self.nodes[node_id] for node_id, state in after.items() if self.before.get(node_id) != state]
        if changed:
            self.repo.op_kind = self.kind
            self.repo.save_changed_nodes(self.repertoire, changed)
            self._log(self.unsaved)
        self.before, self.unsaved = after, []

    def _log(self, edits: Iterable[BuildEdit]) -> None:
        revision = self.repo.repertoire_reply_revision(self.repertoire_id)
        self.revisions.update((edit.id, revision) for edit in edits)

    # ------------------------------------------------------------ one edit

    def _apply(self, edit: BuildEdit) -> None:
        if edit.kind != self.kind:
            self._save()
            self.kind = edit.kind
        refused = next((entry for entry in self.rejected if entry["op"] == edit.target), None)
        if refused:
            return self._reject(edit.id, refused["message"])
        node = self.nodes.get(self._stored(edit))
        if node is None:
            if edit.do != "delete":  # already gone is what a delete asks for
                self.dropped.append(edit.id)
            return
        try:
            getattr(self, "_" + edit.do)(edit, node)
        except ValueError as exc:
            self._reject(edit.id, str(exc))
        else:
            if edit.do != "delete":
                self.unsaved.append(edit)

    def _add(self, edit: BuildEdit, parent: OpeningNode) -> None:
        parent = self._with_children(parent)
        prepared = parent.side_to_move is self.repertoire.color
        node = child_by_uci(parent, edit.uci)
        if node is None:
            if self._depth(parent) >= MAX_LINE_PLIES:
                raise ValueError("a line runs past {0} half-moves".format(MAX_LINE_PLIES))
            move = ChessCore().apply_uci(parent.fen, edit.uci, source=MoveSource.MANUAL)
            node = OpeningNode(
                id=str(uuid.uuid4()), repertoire_id=self.repertoire_id, parent_id=parent.id,
                move=move, fen=move.fen_after, side_to_move=move.side_to_move.opponent,
                source=MoveSource.MANUAL,
            )
            first = not any(child.is_enabled for child in parent.children)
            parent.children.append(node)
            if first:
                make_main(parent, node)
            self.nodes[node.id] = node
            self.whole.add(node.id)
        if prepared:
            node.is_user_prepared_move = True
            if "prepared" not in node.tags:
                node.tags.append("prepared")
        self.id_map[edit.id] = node.id

    def _delete(self, edit: BuildEdit, node: OpeningNode) -> None:
        self._parent(node, "cannot delete the root position")
        node = self._with_children(node, subtree=True)
        parent = self._parent(node, "cannot delete the root position")
        gone = [each.id for each in node.walk()]
        heir = cut_subtree(parent, node)
        self.repo.op_kind = edit.kind
        self.repo.remove_opening_nodes(self.conn, self.repertoire_id, gone, promoted=[heir.id] if heir else [])
        self._log([edit])
        for node_id in gone:
            del self.nodes[node_id]
        self.before = node_snapshot(self.repertoire.root_node)

    def _note(self, edit: BuildEdit, node: OpeningNode) -> None:
        stored, value = node.comment or "", edit.value
        if edit.was is not None and stored not in (edit.was, value):
            # Someone else wrote here meanwhile: both texts stand.
            value = f"{stored}\n\n{value}" if stored and value else stored or value
        node.comment = value or None

    def _draw(self, edit: BuildEdit, node: OpeningNode) -> None:
        node.arrows, node.circles = list(edit.arrows), list(edit.circles)

    def _enable(self, edit: BuildEdit, node: OpeningNode) -> None:
        parent = self._parent(node, "the starting position is always on")
        if not edit.on:
            node.is_enabled = False
            return
        if not edit.alone:
            node = self._with_children(node, subtree=True)
            parent = self.nodes[node.parent_id]
            # Earlier releases switched a line off by marking every move below it too.
            line = list(node.walk())
            if not any(each.is_enabled for each in line):
                for each in line:
                    each.is_enabled = True
        if not any(child.is_enabled and child.is_mainline for child in parent.children):
            make_main(parent, node)
        above: Optional[OpeningNode] = node
        while above is not None:  # a move is only reached through moves that are on
            above.is_enabled = True
            above = self.nodes.get(above.parent_id) if above.parent_id else None

    def _mainline(self, edit: BuildEdit, node: OpeningNode) -> None:
        make_main(self._parent(node, "the starting position has no other moves"), node)

    def _parent(self, node: OpeningNode, message: str) -> OpeningNode:
        if node.parent_id is None:
            raise ValueError(message)
        return self.nodes[node.parent_id]

    def _depth(self, node: OpeningNode) -> int:
        depth = 0
        while node.parent_id is not None:
            node, depth = self.nodes[node.parent_id], depth + 1
        return depth


def _needs_subtree(edit: BuildEdit) -> bool:
    return edit.do == "delete" or (edit.do == "enable" and edit.on and not edit.alone)
