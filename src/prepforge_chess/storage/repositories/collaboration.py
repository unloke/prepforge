"""Collaboration persistence: the activity feed, inverse edits and position discussions.

Every write here runs inside the repertoire's ``repertoire_edit`` lock and bumps
its revision, so devices catching up see discussions and reverts like any edit.
"""
from __future__ import annotations

import json
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Set, Tuple

from sqlalchemy import delete, func, select, update
from sqlalchemy.engine import Connection

from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.sa_tables import opening_nodes
from prepforge_chess.storage.repositories.common import _json_load
from prepforge_chess.storage.repositories.repertoires import RepertoireRepository, expand_op_node_row

# The setting that holds the revision a user last marked read, per repertoire.
ACTIVITY_SEEN = "activity.seen."
# Which sibling is the main move and where a move stands among them follow later
# edits beside it; neither stops an older edit from being undone.
_PLACE = ("is_mainline", "sibling_order")
# What a restored move hands to the one that was played again in its place.
_NOTES = ("comment", "arrows_json", "circles_json", "tactical_warning", "strategic_idea", "typical_plan")
_REVERT_CHUNK = 400
_REVERT_INSERT_CHUNK = 40


class EditNotFound(LookupError):
    """The op is no longer in recent activity (404)."""


class RevertConflict(RuntimeError):
    """A newer edit stands in the way of the inverse edit (409)."""


class CollaborationRepository(RepertoireRepository):
    # ----------------------------------------------------------------- activity

    def activity_rows(self, repertoire_id: str) -> Sequence[Mapping[str, Any]]:
        """The kept op log, newest first, with each actor's display name and email."""
        with self.engine.connect() as conn:
            return conn.execute(select(t.repertoire_ops, t.users.c.display_name, t.users.c.email).select_from(
                t.repertoire_ops.outerjoin(t.users, t.users.c.id == t.repertoire_ops.c.actor_user_id)
            ).where(t.repertoire_ops.c.repertoire_id == repertoire_id).order_by(
                t.repertoire_ops.c.revision.desc()
            )).mappings().all()

    def unread_repertoires(self, user_id: str, repertoire_ids: List[str]) -> Set[str]:
        """Which of these somebody else wrote in after the revision ``user_id`` last
        marked read (never: from the start), as Activity counts it."""
        if not repertoire_ids:
            return set()
        ops, settings = t.repertoire_ops.c, t.user_settings.c
        with self.engine.connect() as conn:
            seen = {key.rpartition(".")[2]: _json_load(value, 0) for key, value in conn.execute(
                select(settings.key, settings.value_json).where(
                    settings.user_id == user_id, settings.key.in_([ACTIVITY_SEEN + rid for rid in repertoire_ids])))}
            latest = conn.execute(select(ops.repertoire_id, func.max(ops.revision)).where(
                ops.repertoire_id.in_(repertoire_ids), ops.actor_user_id != user_id,
            ).group_by(ops.repertoire_id)).all()
        return {rid for rid, revision in latest if revision > (seen.get(rid) or 0)}

    def revert_op(self, conn: Connection, rid: str, revision: int) -> List[str]:
        """Apply the inverse of op ``revision`` on the locked connection and log it.

        Raises ``EditNotFound`` or ``RevertConflict``. Returns the removed node ids."""
        encoded = conn.scalar(select(t.repertoire_ops.c.op_json).where(
            t.repertoire_ops.c.repertoire_id == rid, t.repertoire_ops.c.revision == revision))
        if encoded is None:
            raise EditNotFound("This edit is no longer in recent activity.")
        op = json.loads(encoded)
        delta, metadata = op.get("delta", {}), op.get("metadata", {})
        if not delta and not metadata:
            raise RevertConflict("This event has no reversible tree edit.")
        current = self._node_rows(conn, rid, delta)
        # A sibling that only moved up or down for this edit may be gone by now.
        delta = {node_id: change for node_id, change in delta.items()
                 if node_id in current or change["before"] is None or change["after"] is None
                 or not set(change["after"]) <= set(_PLACE)}
        for node_id, change in delta.items():
            before_raw, after_raw = change["before"], change["after"]
            after = (
                expand_op_node_row(after_raw, rid, node_id)
                if before_raw is None and after_raw is not None
                else after_raw
            )
            row = current.get(node_id)
            if after is None:
                if row is not None:
                    raise RevertConflict("A deleted move has been restored or replaced. Refresh activity.")
            elif row is None or any(row[key] != value for key, value in after.items() if key not in _PLACE):
                raise RevertConflict("These moves were edited again. Review the newer edit first.")
        rep = conn.execute(select(t.repertoires).where(t.repertoires.c.id == rid)).mappings().one()
        for key, change in metadata.items():
            if rep[key] != change["after"]:
                raise RevertConflict("The repertoire was renamed or changed again. Review the newer edit first.")
        removing = sorted(node_id for node_id, change in delta.items() if change["before"] is None)
        gone = set(removing)
        if any(child["id"] not in gone for child in self._children_of(conn, removing)):
            raise RevertConflict("New moves continue this line. Remove those continuations first.")
        restoring = {
            node_id: expand_op_node_row(change["before"], rid, node_id)
            for node_id, change in delta.items()
            if change["after"] is None
        }
        nodes = opening_nodes
        # Partial updates only undo the fields this op wrote.
        for node_id, change in delta.items():
            if change["before"] is not None and change["after"] is not None:
                undo = {key: value for key, value in change["before"].items()
                        if key not in _PLACE or current[node_id][key] == change["after"][key]}
                if undo:
                    conn.execute(update(nodes).where(nodes.c.id == node_id).values(**undo))
        restored = self._restore_rows(conn, rid, restoring, current)
        # Deleting a parent can cascade into nodes in any later batch.
        for offset in range(0, len(removing), _REVERT_CHUNK):
            conn.execute(delete(nodes).where(nodes.c.id.in_(removing[offset:offset + _REVERT_CHUNK])))
        placed = self._node_rows(conn, rid, restored)
        self._settle_main_moves(
            conn, {row["parent_id"] for row in (*current.values(), *placed.values())} - {None}, restored, current)
        old_meta = {key: rep[key] for key in metadata}
        if metadata:
            conn.execute(update(t.repertoires).where(t.repertoires.c.id == rid).values(
                **{key: change["before"] for key, change in metadata.items()}))
        self.bump_revision(conn, rid, nodes=(set(current) | restored) - gone, removed=removing,
                           before=current, meta=bool(metadata), metadata_before=old_meta,
                           reverted_revision=revision)
        return removing

    @staticmethod
    def _children_of(conn: Connection, parents: Iterable[str]) -> List[Dict[str, Any]]:
        ids, rows = list(parents), []
        for offset in range(0, len(ids), _REVERT_CHUNK):
            rows.extend(dict(row) for row in conn.execute(select(opening_nodes).where(
                opening_nodes.c.parent_id.in_(ids[offset:offset + _REVERT_CHUNK]))).mappings())
        return rows

    def _restore_rows(
        self, conn: Connection, rid: str, rows: Dict[str, Dict[str, Any]], touched: Dict[str, Dict[str, Any]],
    ) -> Set[str]:
        """Put deleted moves back, parents first. A move played again since joins the
        one that is there now: its notes fill what that one lacks and its line goes
        on from it. Returns the ids put back; ``touched`` gets the joined rows as
        they were."""
        nodes, below = opening_nodes, {}
        for node_id, row in rows.items():
            below.setdefault(row["parent_id"], []).append(node_id)
        roots = [parent for parent in below if parent not in rows]
        if len(self._node_rows(conn, rid, roots)) != len(roots):
            raise RevertConflict("The parent line is missing. Restore its deletion first.")
        now_at: Dict[str, str] = {}
        put_back: Set[str] = set()
        level = [node_id for parent in roots for node_id in below[parent]]
        while level:
            placed = [{**rows[node_id], "parent_id": now_at.get(rows[node_id]["parent_id"], rows[node_id]["parent_id"])}
                      for node_id in level]
            there = {(child["parent_id"], child["uci"]): child
                     for child in self._children_of(conn, {row["parent_id"] for row in placed} - put_back)}
            fresh = []
            for row in placed:
                twin = there.get((row["parent_id"], row["uci"]))
                if twin is None:
                    fresh.append(row)
                    continue
                now_at[row["id"]] = twin["id"]
                joined = {key: row[key] for key in _NOTES if row[key] is not None and twin[key] is None}
                if row["comment"] and twin["comment"] and row["comment"] != twin["comment"]:
                    joined["comment"] = f"{twin['comment']}\n\n{row['comment']}"
                if row["is_user_prepared_move"] and not twin["is_user_prepared_move"]:
                    joined["is_user_prepared_move"] = 1
                if joined:
                    touched.setdefault(twin["id"], twin)
                    conn.execute(update(nodes).where(nodes.c.id == twin["id"]).values(**joined))
            for offset in range(0, len(fresh), _REVERT_INSERT_CHUNK):
                conn.execute(nodes.insert(), fresh[offset:offset + _REVERT_INSERT_CHUNK])
            put_back.update(row["id"] for row in fresh)
            level = [child for node_id in level for child in below.get(node_id, ())]
        return put_back

    def _settle_main_moves(
        self, conn: Connection, parents: Set[str], restored: Set[str], touched: Dict[str, Dict[str, Any]],
    ) -> None:
        """Leave one main move per position: the one chosen since stands before a
        restored one."""
        by_parent: Dict[str, List[Dict[str, Any]]] = {}
        for child in self._children_of(conn, parents):
            by_parent.setdefault(child["parent_id"], []).append(child)
        for children in by_parent.values():
            children.sort(key=lambda row: (row["sibling_order"] or 0, row["id"]))
            main = min(children, key=lambda row: (
                not row["is_enabled"], not row["is_mainline"], row["id"] in restored))
            for child in children:
                wanted = int(child is main)
                if child["is_mainline"] != wanted and (child["is_mainline"] or child["is_enabled"]):
                    if child["id"] not in restored:
                        touched.setdefault(child["id"], child)
                    conn.execute(update(opening_nodes).where(
                        opening_nodes.c.id == child["id"]).values(is_mainline=wanted))

    # -------------------------------------------------------------- discussions

    def discussions(self, repertoire_id: str) -> Tuple[Sequence[Mapping[str, Any]], Sequence[Mapping[str, Any]]]:
        """The repertoire's threads (oldest first) and all their messages with
        each author's display name and email."""
        with self.engine.connect() as conn:
            threads = conn.execute(select(t.position_threads).where(
                t.position_threads.c.repertoire_id == repertoire_id).order_by(t.position_threads.c.created_at)).mappings().all()
            messages = conn.execute(select(t.position_messages, t.users.c.display_name, t.users.c.email).select_from(
                t.position_messages.join(t.position_threads, t.position_threads.c.id == t.position_messages.c.thread_id)
                .outerjoin(t.users, t.users.c.id == t.position_messages.c.author_id)
            ).where(t.position_threads.c.repertoire_id == repertoire_id).order_by(
                t.position_messages.c.created_at, t.position_messages.c.id)).mappings().all()
        return threads, messages

    def iter_messages_by(self, user_id: str):
        """What one user wrote in any repertoire's discussions, oldest first (account export)."""
        msg, thread, rep = t.position_messages, t.position_threads, t.repertoires
        with self.engine.connect() as conn:
            for row in conn.execute(
                select(rep.c.name.label("repertoire"), thread.c.fen, msg.c.body, msg.c.created_at)
                .select_from(msg.join(thread, thread.c.id == msg.c.thread_id).join(rep, rep.c.id == thread.c.repertoire_id))
                .where(msg.c.author_id == user_id)
                .order_by(msg.c.created_at, msg.c.id)
                .execution_options(yield_per=100)
            ).mappings():
                yield dict(row)

    def discussion_thread(self, conn: Connection, repertoire_id: str, thread_id: str) -> Optional[Mapping[str, Any]]:
        return conn.execute(select(t.position_threads).where(
            t.position_threads.c.repertoire_id == repertoire_id, t.position_threads.c.id == thread_id)).mappings().first()

    def discussion_thread_at(self, conn: Connection, repertoire_id: str, position_key: str) -> Optional[str]:
        """The id of the thread on this position, if one exists."""
        return conn.scalar(select(t.position_threads.c.id).where(
            t.position_threads.c.repertoire_id == repertoire_id, t.position_threads.c.position_key == position_key))

    def start_discussion_thread(self, conn: Connection, **values: Any) -> None:
        conn.execute(t.position_threads.insert().values(**values))

    def add_discussion_message(self, conn: Connection, **values: Any) -> None:
        conn.execute(t.position_messages.insert().values(**values))

    def discussion_message(self, conn: Connection, repertoire_id: str, message_id: str) -> Optional[Mapping[str, Any]]:
        messages, threads = t.position_messages, t.position_threads
        return conn.execute(select(messages.c.author_id, messages.c.thread_id).join(
            threads, threads.c.id == messages.c.thread_id,
        ).where(threads.c.repertoire_id == repertoire_id, messages.c.id == message_id)).mappings().first()

    def delete_discussion_message(self, conn: Connection, thread_id: str, message_id: str) -> None:
        """A discussion ends with its last message."""
        messages, threads = t.position_messages, t.position_threads
        conn.execute(delete(messages).where(messages.c.id == message_id))
        conn.execute(delete(threads).where(
            threads.c.id == thread_id, threads.c.id.not_in(select(messages.c.thread_id))))

    def update_discussion_thread(self, conn: Connection, thread_id: str, values: Dict[str, Any]) -> None:
        conn.execute(update(t.position_threads).where(t.position_threads.c.id == thread_id).values(**values))
