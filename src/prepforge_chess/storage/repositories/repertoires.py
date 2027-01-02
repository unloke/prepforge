"""Repertoires persistence."""
from __future__ import annotations

from contextlib import contextmanager, nullcontext
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Mapping, Optional, Set
from sqlalchemy import case, delete, func, or_, select, update
from sqlalchemy.engine import Connection
from prepforge_chess.core.limits import MAX_MOVES, MAX_NAME_CHARS, MAX_NOTE_CHARS, check_size
from prepforge_chess.core.models import Color, EngineEvaluation, MoveSource, OpeningNode, Repertoire
from prepforge_chess.storage import codec
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.id_type import is_id
from prepforge_chess.storage.grants import grant_holds, granted_to
from prepforge_chess.storage.prep_trees import first_choices, prep_scope
from prepforge_chess.storage.repositories.common import _bool_to_int, _insert, _int_to_bool, _json_dump, _json_load, _upsert
from prepforge_chess.storage.repositories.evaluations import EvaluationRepository
from prepforge_chess.storage.repositories.settings import ACTIVITY_SEEN
from prepforge_chess.storage.repositories.training import TrainingRepository


# view < copy < edit < owner: each role can do everything the one before it can.
ROLE_RANK = {"view": 1, "copy": 2, "edit": 3, "owner": 4}


class RevisionConflict(RuntimeError):
    def __init__(self, current_revision: Optional[int]):
        super().__init__("This repertoire changed elsewhere. Reload it and re-apply the edit, or keep your draft.")
        self.current_revision = current_revision


class NodeGone(LookupError):
    """An edit names a node that no longer exists: another device or editor
    deleted it first. The delete wins; the API answers 409 ``node_deleted``."""


class RepertoireQuotaExceeded(RuntimeError):
    def __init__(self, limit: int):
        super().__init__("owner already has {0} repertoires".format(limit))
        self.limit = limit


# Writes kept in repertoire_ops per repertoire. A device further behind than
# this reloads the tree instead of catching up op by op.
OPS_KEPT = 100
OPS_TRIM_EVERY = 20
# A deleted line is logged whole, so the log is held to a size as well.
OPS_KEPT_CHARS = 500_000
# Conversation is logged beside the edits but counted apart, so that a busy one
# never pushes an edit out of what its owner can still restore.
DISCUSSION_OPS = ("discussion", "discussion_update")

_NODE_IN_CHUNK = 400

_OP_NODE_DEFAULTS: Dict[str, Any] = {
    "parent_id": None,
    "uci": None,
    "card_key": None,
    "engine_evaluation_id": None,
    "maia_probability": None,
    "sibling_order": None,
    "is_mainline": 0,
    "is_user_prepared_move": 0,
    "is_enabled": 1,
    "comment": None,
    "tags_json": None,
    "arrows_json": None,
    "circles_json": None,
    "tactical_warning": None,
    "strategic_idea": None,
    "typical_plan": None,
    "source": "manual",
}


def _number_children(root: OpeningNode, parents: Optional[set] = None) -> None:
    """Give each child that has no place yet the one after the sibling before it."""
    for node in root.walk():
        if parents is not None and node.id not in parents:
            continue
        last = -1
        for child in node.children:
            if child.sibling_order is None and last >= 0:
                child.sibling_order = last + 1
            last = max(last, child.sibling_order or 0)


def compact_op_node_row(row: Mapping[str, Any]) -> Dict[str, Any]:
    """Strip id, repertoire_id, and default column values from full-row op deltas."""
    return {
        key: value
        for key, value in row.items()
        if key not in {"id", "repertoire_id"}
        and (key not in _OP_NODE_DEFAULTS or value != _OP_NODE_DEFAULTS[key])
    }


def expand_op_node_row(
    row: Mapping[str, Any], repertoire_id: str, node_id: str
) -> Dict[str, Any]:
    """Rehydrate a compacted op node row back into full opening_nodes columns."""
    return {
        **_OP_NODE_DEFAULTS,
        **row,
        "id": node_id,
        "repertoire_id": repertoire_id,
    }


class RepertoireRepository(EvaluationRepository, TrainingRepository):
    _edit_connection: Optional[Connection] = None
    _edit_repertoire_row: Optional[Mapping[str, Any]] = None

    @contextmanager
    def repertoire_edit(self, repertoire_id: str):
        """Lock before reading; commit the tree, op and receipt together.
        Yields the locked connection for writes that join the same commit."""
        with self.engine.begin() as conn:
            if conn.dialect.name == "sqlite":
                # Claim SQLite's writer lock and read metadata in one statement.
                stmt = update(t.repertoires).where(t.repertoires.c.id == repertoire_id).values(
                    revision=t.repertoires.c.revision,
                ).returning(*t.repertoires.c)
            else:
                stmt = select(t.repertoires).where(
                    t.repertoires.c.id == repertoire_id,
                ).with_for_update()
            row = conn.execute(stmt).mappings().first()
            self.expect_repertoire_revision(repertoire_id, row["revision"] if row else None)
            self._edit_connection = conn
            self._edit_repertoire_row = row
            try:
                yield conn
            finally:
                self._edit_connection = None
                self._edit_repertoire_row = None

    def edit_transaction(self):
        """The open ``repertoire_edit`` connection, else a fresh transaction."""
        return (nullcontext(self._edit_connection) if self._edit_connection is not None
                else self.engine.begin())

    def expect_repertoire_revision(self, repertoire_id: str, revision: int) -> None:
        """Fence a request's writes at commit, not just at its earlier HTTP read."""
        self._expected_revisions[repertoire_id] = revision

    def bump_revision(
        self, conn: Connection, repertoire_id: str, *,
        nodes: Iterable[str] = (), removed: Iterable[str] = (),
        meta: bool = False, reset: bool = False, before: Optional[dict] = None,
        after_rows: Optional[Dict[str, Dict[str, Any]]] = None,
        metadata_before: Optional[dict] = None, discussion_id: Optional[str] = None,
        reverted_revision: Optional[int] = None,
    ) -> int:
        """Every tree/metadata write bumps the repertoire revision and appends the
        ``repertoire_ops`` row for it, in the same transaction. A fenced request
        (``expect_repertoire_revision``) raises ``RevisionConflict`` when another
        write committed since its read, which rolls this transaction back."""
        stmt = update(t.repertoires).where(t.repertoires.c.id == repertoire_id)
        expected = self._expected_revisions.get(repertoire_id)
        if expected is not None:
            stmt = stmt.where(t.repertoires.c.revision == expected)
        # The Library lists what was edited last first; a message is not an edit.
        edited = {} if discussion_id else {"updated_at": datetime.now(timezone.utc)}
        current = conn.scalar(
            stmt.values(revision=t.repertoires.c.revision + 1, **edited).returning(t.repertoires.c.revision)
        )
        if expected is not None:
            if current is None:
                raise RevisionConflict(conn.scalar(
                    select(t.repertoires.c.revision).where(t.repertoires.c.id == repertoire_id)
                ))
            self._expected_revisions[repertoire_id] = current
        op = {"nodes": sorted(set(nodes)), "removed": sorted(set(removed)), "meta": meta, "reset": reset}
        if before is not None:
            needed_ids = set(before) | set(op["nodes"])
            if after_rows is None:
                after = self._node_rows(conn, repertoire_id, needed_ids)
            else:
                missing_ids = [nid for nid in needed_ids if nid not in after_rows]
                after = {nid: after_rows[nid] for nid in needed_ids if nid in after_rows}
                if missing_ids:
                    after.update(self._node_rows(conn, repertoire_id, missing_ids))
            delta = {}
            for node_id in set(before) | set(after):
                old, new = before.get(node_id), after.get(node_id)
                if old == new:
                    continue
                if old is not None and new is not None:
                    keys = {key for key in old if old[key] != new[key]}
                    old, new = ({key: row[key] for key in keys} for row in (old, new))
                else:
                    if old is not None:
                        old = compact_op_node_row(old)
                    if new is not None:
                        new = compact_op_node_row(new)
                delta[node_id] = {"before": old, "after": new}
            if delta:
                op["delta"] = delta
        if metadata_before:
            row = conn.execute(select(t.repertoires).where(t.repertoires.c.id == repertoire_id)).mappings().one()
            op["metadata"] = {key: {"before": value, "after": row[key]}
                              for key, value in metadata_before.items() if row[key] != value}
        if discussion_id:
            op["discussion_id"] = discussion_id
        if reverted_revision is not None:
            op["reverted_revision"] = reverted_revision
        op_json = _json_dump({key: value for key, value in op.items() if value})
        conn.execute(t.repertoire_ops.insert().values(
            repertoire_id=repertoire_id, revision=current, actor_user_id=self.op_actor,
            client_id=self.op_client, kind=self.op_kind,
            op_json=op_json,
            created_at=datetime.now(timezone.utc),
        ))
        if current % OPS_TRIM_EVERY == 0 or len(op_json) * OPS_TRIM_EVERY > OPS_KEPT_CHARS:
            ops = t.repertoire_ops.c
            newer = select(
                ops.revision, func.sum(func.length(ops.op_json)).over(order_by=ops.revision.desc()).label("size"),
            ).where(ops.repertoire_id == repertoire_id).subquery()
            conn.execute(delete(t.repertoire_ops).where(
                ops.repertoire_id == repertoire_id, ops.revision < current,
                ops.revision.in_(select(newer.c.revision).where(newer.c.size > OPS_KEPT_CHARS)),
            ))
            for one_sort in (ops.kind.in_(DISCUSSION_OPS), ops.kind.not_in(DISCUSSION_OPS)):
                mine = (ops.repertoire_id == repertoire_id) & one_sort
                beyond = select(ops.revision).where(mine).order_by(ops.revision.desc()).offset(OPS_KEPT).limit(1)
                conn.execute(delete(t.repertoire_ops).where(mine, ops.revision <= beyond.scalar_subquery()))
        return current

    @staticmethod
    def _node_rows(conn: Connection, repertoire_id: str, node_ids: Iterable[str]) -> dict:
        ids = list(dict.fromkeys(node_ids))
        if not ids:
            return {}
        rows: Dict[str, Dict[str, Any]] = {}
        for offset in range(0, len(ids), _NODE_IN_CHUNK):
            chunk = ids[offset:offset + _NODE_IN_CHUNK]
            for row in conn.execute(select(t.opening_nodes).where(
                t.opening_nodes.c.repertoire_id == repertoire_id,
                t.opening_nodes.c.id.in_(chunk),
            )).mappings():
                rows[row["id"]] = dict(row)
        return rows

    def repertoire_ops_since(self, repertoire_id: str, since: int) -> List[Dict[str, Any]]:
        """The logged writes after ``since``, oldest first, with each actor's display name and email."""
        ops, users = t.repertoire_ops, t.users
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(ops.c.revision, ops.c.actor_user_id, ops.c.client_id, ops.c.kind, ops.c.op_json,
                       users.c.display_name, users.c.email)
                .select_from(ops.outerjoin(users, users.c.id == ops.c.actor_user_id))
                .where(ops.c.repertoire_id == repertoire_id, ops.c.revision > since)
                .order_by(ops.c.revision)
            ).mappings().all()
        return [{**{key: row[key] for key in ("revision", "actor_user_id", "client_id", "kind", "display_name", "email")},
                 **_json_load(row["op_json"], {})} for row in rows]

    def repertoire_revision(self, repertoire_id: str) -> Optional[int]:
        """Current mutation revision, or None when the repertoire is absent."""
        with self.engine.connect() as conn:
            row = conn.execute(
                select(t.repertoires.c.revision).where(
                    t.repertoires.c.id == repertoire_id
                )
            ).first()
        return int(row[0]) if row is not None else None

    def repertoire_reply_revision(self, repertoire_id: str) -> Optional[int]:
        """A mutation reply must describe its own commit, not a later writer."""
        if repertoire_id in self._expected_revisions:
            return self._expected_revisions[repertoire_id]
        return self.repertoire_revision(repertoire_id)

    def save_repertoire(
        self, repertoire: Repertoire, owner_user_id: Optional[str] = None,
        *, max_owned: Optional[int] = None,
    ) -> None:
        """``max_owned`` caps how many repertoires the owner may hold once this
        one is saved. The count runs inside the write transaction, after the
        insert, so two concurrent creates cannot both pass a stale count."""
        check_size("A name", len(repertoire.name), MAX_NAME_CHARS, "characters")
        check_size("A note", len(repertoire.notes or ""), MAX_NOTE_CHARS, "characters")
        now = datetime.now(timezone.utc)
        self.op_actor = self.op_actor or owner_user_id
        with self.engine.begin() as conn:
            if max_owned is not None and conn.dialect.name == "postgresql":
                # SQLite already serialises writers; Postgres needs a per-owner lock.
                conn.execute(select(func.pg_advisory_xact_lock(func.hashtext(owner_user_id))))
            _upsert(
                conn,
                t.repertoires,
                {
                    "id": repertoire.id,
                    "owner_user_id": owner_user_id,
                    "name": repertoire.name,
                    "color": repertoire.color.value,
                    "root_fen": repertoire.root_fen,
                    "root_node_id": repertoire.root_node.id,
                    "notes": repertoire.notes,
                    "tags_json": _json_dump(repertoire.tags),
                    "is_active": 1 if getattr(repertoire, "is_active", True) else 0,
                    "created_at": now,
                    "updated_at": now,
                },
                conflict=[t.repertoires.c.id],
                update_cols=(
                    "name", "color", "root_fen", "root_node_id",
                    "notes", "tags_json", "is_active", "updated_at",
                ),
                # Never let a re-save reassign an existing owner; only fill a gap.
                coalesce_cols=("owner_user_id",),
            )

            if max_owned is not None and conn.execute(
                select(func.count()).select_from(t.repertoires)
                .where(t.repertoires.c.owner_user_id == owner_user_id)
            ).scalar_one() > max_owned:
                raise RepertoireQuotaExceeded(max_owned)  # rolls the insert back
            pos_cache: Dict[str, int] = {}
            _number_children(repertoire.root_node)
            rows = self._build_opening_node_rows(
                conn, repertoire.root_node.walk(), repertoire.color, pos_cache
            )
            check_size("A repertoire", len(rows) - 1, MAX_MOVES, "moves")
            self._upsert_opening_node_rows(conn, rows)
            self.bump_revision(conn, repertoire.id, reset=True)

    def record_reply_probabilities(
        self, repertoire_id: str, revision: int, rating: int, probabilities: dict[str, float],
    ) -> dict[str, float] | None:
        """Fill the opponents' odds without changing the tree revision or undo history.
        Odds read at another strength than ``rating`` are dropped first, so a tree
        never mixes two."""
        n, reps = t.opening_nodes, t.repertoires
        saved = {}
        with self.repertoire_edit(repertoire_id) as conn:
            row = self._edit_repertoire_row
            if not row or row["revision"] != revision:
                return None
            if row["odds_rating"] != rating:
                conn.execute(update(n).where(
                    n.c.repertoire_id == repertoire_id, n.c.maia_probability.is_not(None),
                ).values(maia_probability=None))
            conn.execute(update(reps).where(reps.c.id == repertoire_id).values(
                odds_rating=rating, odds_rev=reps.c.odds_rev + 1,
            ))
            ids = list(probabilities)
            # CASE uses three binds per node including the indexed IN predicate.
            for start in range(0, len(ids), 300):
                batch = {k: probabilities[k] for k in ids[start:start + 300]}
                written = conn.scalars(update(n).where(
                    n.c.repertoire_id == repertoire_id, n.c.id.in_(batch.keys()),
                    n.c.is_enabled == 1, n.c.uci.is_not(None), n.c.card_key.is_(None),
                    n.c.maia_probability.is_(None),
                ).values(maia_probability=case(*[(n.c.id == k, v) for k, v in batch.items()])).returning(n.c.id)).all()
                saved.update((key, batch[key]) for key in written)
                # A concurrent tab may have won the first measurement.
                missing = batch.keys() - saved.keys()
                if missing:
                    saved.update(conn.execute(select(n.c.id, n.c.maia_probability).where(
                        n.c.repertoire_id == repertoire_id, n.c.id.in_(missing),
                        n.c.is_enabled == 1, n.c.maia_probability.is_not(None),
                    )).all())
        return saved

    def reply_odds_state(self, owner_user_id: str) -> List[Dict[str, Any]]:
        """Each active repertoire's strength of measured odds, and how many enabled
        opponent moves it has with (``replies``) and without (``missing``) them."""
        n, reps = t.opening_nodes, t.repertoires
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(reps.c.id, reps.c.odds_rating.label("rating"), func.count().label("replies"),
                       (func.count() - func.count(n.c.maia_probability)).label("missing"))
                .join(n, n.c.repertoire_id == reps.c.id)
                .where(reps.c.owner_user_id == owner_user_id, reps.c.is_active == 1,
                       n.c.is_enabled == 1, n.c.uci.is_not(None), n.c.card_key.is_(None))
                .group_by(reps.c.id, reps.c.odds_rating, reps.c.updated_at)
                .order_by(reps.c.updated_at.desc())
            ).mappings().all()
        return [dict(row) for row in rows]

    def save_changed_nodes(
        self, repertoire: Repertoire, nodes: List[OpeningNode], *, receipt: Optional[tuple] = None,
    ) -> None:
        """Persist changed or new nodes; a new one takes the place after its siblings."""
        repertoire_id = repertoire.id
        _number_children(repertoire.root_node, {node.parent_id for node in nodes if node.sibling_order is None})
        if not nodes:
            if receipt is not None:
                with self.edit_transaction() as conn:
                    self.write_user_setting(conn, *receipt)
            return
        with self.edit_transaction() as conn:
            before = self._node_rows(conn, repertoire_id, [node.id for node in nodes])
            for node in nodes:
                if node.repertoire_id != repertoire_id:
                    raise ValueError("node belongs to another repertoire")
            if len(before) < len(nodes):  # new moves
                stored = conn.scalar(select(func.count()).select_from(t.opening_nodes).where(
                    t.opening_nodes.c.repertoire_id == repertoire_id))
                check_size("A repertoire", stored + len(nodes) - len(before) - 1, MAX_MOVES, "moves")
            pos_cache: Dict[str, int] = {}
            rows = self._build_opening_node_rows(conn, nodes, repertoire.color, pos_cache)
            self._upsert_opening_node_rows(conn, rows)
            after_rows = {row["id"]: row for row in rows}
            self.bump_revision(
                conn,
                repertoire_id,
                nodes=[node.id for node in nodes],
                before=before,
                after_rows=after_rows,
            )
            if receipt is not None:
                self.write_user_setting(conn, *receipt)

    def update_repertoire_fields(self, repertoire_id: str, **fields: Any) -> None:
        if not fields:
            return
        if fields.keys() - {"name", "is_active"}:
            raise ValueError("unsupported repertoire fields")
        check_size("A name", len(fields.get("name", "")), MAX_NAME_CHARS, "characters")
        with self.edit_transaction() as conn:
            row = conn.execute(select(t.repertoires).where(t.repertoires.c.id == repertoire_id)).mappings().one()
            before = {key: row[key] for key in fields}
            conn.execute(
                update(t.repertoires)
                .where(t.repertoires.c.id == repertoire_id)
                .values(**fields)
            )
            self.bump_revision(conn, repertoire_id, meta=True, metadata_before=before)

    def _repertoire_from_rows(
        self,
        rep_row: Mapping[str, Any],
        node_rows: List[Mapping[str, Any]],
        evals: Mapping[int, EngineEvaluation],
        *,
        hydrate: bool = True,
    ) -> Optional[Repertoire]:
        """Assemble a Repertoire from already-fetched rows.

        Shared by ``load_repertoire`` (single) and ``list_repertoires`` (batched)
        so both paths build identical trees from identical row shapes — the batch
        path just supplies rows fetched in bulk instead of one round trip each.
        ``hydrate=False`` keeps SAN/FEN derivation out of structural reads; the
        smart trainer hydrates only the card paths it serves.
        """
        nodes: Dict[str, OpeningNode] = {}
        arriving_uci: Dict[str, Optional[str]] = {}
        main: Dict[str, OpeningNode] = {}
        # Reading in no order let an updated row change places on PostgreSQL.
        for row in sorted(node_rows, key=lambda row: (row["sibling_order"] or 0, -row["is_mainline"], row["id"])):
            arriving_uci[row["id"]] = row["uci"]
            nodes[row["id"]] = OpeningNode(
                id=row["id"],
                repertoire_id=row["repertoire_id"],
                parent_id=row["parent_id"],
                move=None,
                fen=rep_row["root_fen"],
                side_to_move=Color.WHITE,
                engine_evaluation=evals.get(row["engine_evaluation_id"]),
                maia_probability=row["maia_probability"],
                sibling_order=row["sibling_order"],
                stored_card_key=row["card_key"],
                is_mainline=_int_to_bool(row["is_mainline"]),
                is_user_prepared_move=_int_to_bool(row["is_user_prepared_move"]),
                is_enabled=_int_to_bool(row["is_enabled"]),
                comment=row["comment"],
                tags=_json_load(row["tags_json"], []),
                arrows=_json_load(row["arrows_json"], []),
                circles=_json_load(row["circles_json"], []),
                tactical_warning=row["tactical_warning"],
                strategic_idea=row["strategic_idea"],
                typical_plan=row["typical_plan"],
                source=MoveSource(row["source"]),
            )
            # One main move per position, an enabled one if there is any.
            node, rival = nodes[row["id"]], main.get(row["parent_id"])
            if node.is_mainline and node.parent_id:
                if rival is None or node.is_enabled and not rival.is_enabled:
                    main[node.parent_id] = node
                    if rival is not None:
                        rival.is_mainline = False
                else:
                    node.is_mainline = False

        if hydrate:
            root_node = codec.hydrate_opening_tree(rep_row["root_fen"], nodes, arriving_uci)
        else:
            root_node = codec.shape_opening_tree(rep_row["root_fen"], nodes, arriving_uci)
        if root_node is None:
            return None
        if rep_row["root_node_id"] and rep_row["root_node_id"] in nodes:
            root_node = nodes[rep_row["root_node_id"]]

        return Repertoire(
            id=rep_row["id"],
            name=rep_row["name"],
            color=Color(rep_row["color"]),
            root_fen=rep_row["root_fen"],
            root_node=root_node,
            notes=rep_row["notes"],
            tags=_json_load(rep_row["tags_json"], []),
            is_active=_int_to_bool(rep_row["is_active"]),
        )

    def load_repertoire(
        self, repertoire_id: str, owner_user_id: Optional[str] = None,
        *, conn: Optional[Connection] = None, hydrate: bool = True,
        include_evaluations: bool = True,
    ) -> Optional[Repertoire]:
        conn = conn if conn is not None else self._edit_connection
        with nullcontext(conn) if conn is not None else self.engine.connect() as conn:
            rep_row = self._edit_repertoire_row
            if rep_row is None or rep_row["id"] != repertoire_id or conn is not self._edit_connection:
                rep_row = conn.execute(
                    select(t.repertoires).where(t.repertoires.c.id == repertoire_id)
                ).mappings().first()
            if rep_row is None:
                return None
            # Ownership gate: a repertoire owned by someone else is not-found to this owner.
            if owner_user_id is not None and rep_row["owner_user_id"] != owner_user_id:
                return None

            node_rows = conn.execute(
                select(t.opening_nodes).where(t.opening_nodes.c.repertoire_id == repertoire_id)
            ).mappings().all()
            evals = (
                self._load_evaluations(conn, [row["engine_evaluation_id"] for row in node_rows])
                if include_evaluations else {}
            )
        return self._repertoire_from_rows(rep_row, node_rows, evals, hydrate=hydrate)

    def load_lines(
        self, repertoire_id: str, node_ids: Iterable[str], *, below: Iterable[str] = (), beside: bool = True,
    ) -> tuple[Repertoire, Set[str]]:
        """The tree reduced to ``node_ids`` and what is above them; ``beside`` adds the
        moves next to and right under each, ``below`` the whole line under its ids.
        Also returns the ids whose replies were all read. The cost follows the lines
        asked for, not the size of the tree. Raises ``ValueError`` if it is gone."""
        nodes = t.opening_nodes
        conn = self._edit_connection
        with nullcontext(conn) if conn is not None else self.engine.connect() as conn:
            rep_row = self._edit_repertoire_row if conn is self._edit_connection else conn.execute(
                select(t.repertoires).where(t.repertoires.c.id == repertoire_id)).mappings().first()
            if rep_row is None:
                raise ValueError("repertoire not found: {0}".format(repertoire_id))
            mine = nodes.c.repertoire_id == repertoire_id
            asked = {node_id for node_id in node_ids if is_id(node_id)}
            up = select(nodes.c.id, nodes.c.parent_id).where(
                mine, nodes.c.id.in_({rep_row["root_node_id"], *asked})).cte(recursive=True)
            up = up.union(select(nodes.c.id, nodes.c.parent_id).join(up, nodes.c.id == up.c.parent_id))
            rows = {row["id"]: row for row in conn.execute(
                select(nodes).where(nodes.c.id.in_(select(up.c.id)))).mappings()}
            whole: Set[str] = set()
            if beside:
                whole = {near for node_id in asked & rows.keys() for near in (node_id, rows[node_id]["parent_id"]) if near}
                rows.update((row["id"], row) for row in conn.execute(
                    select(nodes).where(nodes.c.parent_id.in_(whole))).mappings())
            roots = {node_id for node_id in below if node_id in rows}
            if roots:
                down = select(nodes.c.id).where(mine, nodes.c.id.in_(roots)).cte(recursive=True)
                down = down.union(select(nodes.c.id).join(down, nodes.c.parent_id == down.c.id))
                lines = conn.execute(select(nodes).where(nodes.c.id.in_(select(down.c.id)))).mappings().all()
                rows.update((row["id"], row) for row in lines)
                whole.update(row["id"] for row in lines)
            evals = self._load_evaluations(conn, [row["engine_evaluation_id"] for row in rows.values()])
        return self._repertoire_from_rows(rep_row, list(rows.values()), evals), whole

    def count_nodes(self, repertoire_id: str) -> int:
        nodes = t.opening_nodes.c
        with self.engine.connect() as conn:
            return conn.scalar(select(func.count()).where(nodes.repertoire_id == repertoire_id))

    def training_scope(self, user_id: str) -> List[tuple[str, bool]]:
        """(repertoire id, shared), preserving the scheduler's stable order."""
        reps = t.repertoires
        with self.engine.connect() as conn:
            rows = conn.execute(select(reps.c.id, reps.c.owner_user_id)
                                .where(prep_scope(user_id, shared=True))
                                .order_by(reps.c.updated_at.desc())).all()
        own = [(r.id, False) for r in rows if r.owner_user_id == user_id]
        return own + sorted((r.id, True) for r in rows if r.owner_user_id != user_id)

    def list_repertoires(
        self, owner_user_id: Optional[str] = None, *, repertoire_ids: Optional[List[str]] = None,
        active_only: bool = False, hydrate: bool = True,
        include_evaluations: bool = True,
    ) -> List[Repertoire]:
        """Full repertoires (optionally owner-scoped), newest first.

        Batched read: one statement for the repertoire rows, one for every opening
        node across them, and one more for the referenced evaluations when any node
        has one — so the statement count is O(1) in the repertoire count (2 without
        referenced evaluations, 3 with), no matter how many repertoires are listed.
        The old shape (id list, then one ``load_repertoire`` round trip per id) grew
        linearly with N: roughly 1 + 2N statements without evaluations and
        1 + 3N with them (per repertoire: the repertoire row, its opening nodes,
        and its evaluation batch), re-walking a connection per row (N+1); public
        behaviour — set, order, and hydrated trees — is unchanged.
        """
        stmt = select(t.repertoires).order_by(t.repertoires.c.updated_at.desc())
        if owner_user_id is not None:
            stmt = stmt.where(t.repertoires.c.owner_user_id == owner_user_id)
        if active_only:
            stmt = stmt.where(t.repertoires.c.is_active != 0)
        if repertoire_ids is not None:
            if not repertoire_ids:
                return []
            stmt = stmt.where(t.repertoires.c.id.in_(repertoire_ids))
        with self.engine.connect() as conn:
            rep_rows = conn.execute(stmt).mappings().all()
            if not rep_rows:
                return []
            node_rows = conn.execute(
                select(t.opening_nodes).where(
                    t.opening_nodes.c.repertoire_id.in_(
                        [row["id"] for row in rep_rows]
                    )
                )
            ).mappings().all()
            evals = (
                self._load_evaluations(conn, (row["engine_evaluation_id"] for row in node_rows))
                if include_evaluations else {}
            )
        nodes_by_rep: Dict[str, List[Mapping[str, Any]]] = {}
        for row in node_rows:
            nodes_by_rep.setdefault(row["repertoire_id"], []).append(row)
        out: List[Repertoire] = []
        for rep_row in rep_rows:
            repertoire = self._repertoire_from_rows(
                rep_row, nodes_by_rep.get(rep_row["id"], []), evals, hydrate=hydrate
            )
            if repertoire is not None:
                out.append(repertoire)
        return out

    def list_owner_repertoire_listings(
        self, owner_user_id: str
    ) -> List[Dict[str, Any]]:
        """Owner listing metadata with grouped live mastery counts, no tree hydration."""
        stmt = (
            select(
                t.repertoires.c.id,
                t.repertoires.c.name,
                t.repertoires.c.color,
                t.repertoires.c.root_fen,
                t.repertoires.c.notes,
                t.repertoires.c.tags_json,
                t.repertoires.c.is_active,
                t.repertoires.c.revision,
                or_(t.repertoires.c.share_enabled == 1, select(t.repertoire_access.c.id).where(
                    t.repertoire_access.c.repertoire_id == t.repertoires.c.id, grant_holds(),
                ).exists()).label("shared"),
            )
            .where(t.repertoires.c.owner_user_id == owner_user_id)
            .order_by(t.repertoires.c.updated_at.desc())
        )
        with self.engine.connect() as conn:
            rows = conn.execute(stmt).mappings().all()
            mastery_counts = self.mastery_counts_by_repertoire(owner_user_id, conn=conn)
        out = []
        for row in rows:
            out.append(
                {
                    "id": row["id"],
                    "name": row["name"],
                    "color": row["color"],
                    "root_fen": row["root_fen"],
                    "notes": row["notes"],
                    "tags": _json_load(row["tags_json"], []),
                    "is_active": _int_to_bool(row["is_active"]),
                    "shared": bool(row["shared"]),
                    "health": mastery_counts.get(row["id"], {
                        "trainable": 0, "mastered": 0, "learning": 0, "due": 0, "weak": 0, "untrained": 0,
                    }),
                    "revision": int(row["revision"] or 0),
                }
            )
        return out

    def list_repertoire_metas(
        self, owner_user_id: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """Lightweight ``(id, name, is_active)`` rows for the owner's
        repertoires, newest first — same set and order as ``list_repertoires``
        but without loading any opening tree. Lets a caller decide *which*
        repertoires to act on (e.g. the active ones for a mixed session) before
        paying to load the trees it actually needs."""
        stmt = select(
            t.repertoires.c.id,
            t.repertoires.c.name,
            t.repertoires.c.is_active,
        ).order_by(t.repertoires.c.updated_at.desc())
        if owner_user_id is not None:
            stmt = stmt.where(t.repertoires.c.owner_user_id == owner_user_id)
        with self.engine.connect() as conn:
            rows = conn.execute(stmt).mappings().all()
        return [
            {
                "id": row["id"],
                "name": row["name"],
                "is_active": _int_to_bool(row["is_active"]),
            }
            for row in rows
        ]

    def repertoire_meta(self, repertoire_id: str, *, conn: Optional[Connection] = None) -> Optional[Dict[str, Any]]:
        """Lightweight meta (owner, revision, link state) for access gating and write
        responses, without loading the whole opening tree. ``None`` if absent;
        ``owner_user_id`` is ``None`` for an unclaimed row."""
        with nullcontext(conn) if conn is not None else self.engine.connect() as conn:
            row = conn.execute(
                select(
                    t.repertoires.c.id,
                    t.repertoires.c.name,
                    t.repertoires.c.is_active,
                    t.repertoires.c.owner_user_id,
                    t.repertoires.c.revision,
                    t.repertoires.c.odds_rev,
                    t.repertoires.c.share_rev,
                    t.repertoires.c.share_enabled,
                    t.repertoires.c.share_expires_at,
                    t.repertoires.c.share_role,
                ).where(t.repertoires.c.id == repertoire_id)
            ).mappings().first()
        if row is None:
            return None
        return {
            "id": row["id"],
            "name": row["name"],
            "is_active": _int_to_bool(row["is_active"]),
            "owner_user_id": row["owner_user_id"],
            "revision": int(row["revision"] or 0),
            "odds_rev": row["odds_rev"],
            "share_rev": int(row["share_rev"] or 0),
            "share_enabled": _int_to_bool(row["share_enabled"]),
            "share_expires_at": row["share_expires_at"],
            "share_role": row["share_role"],
        }

    def set_share_state(
        self,
        repertoire_id: str,
        *,
        enabled: Optional[bool] = None,
        rotate: bool = False,
        role: Optional[str] = None,
    ) -> Dict[str, Any]:
        """F-01: public share-link governance. ``enabled`` toggles the link
        independently of grants, ``rotate`` bumps ``share_rev`` (killing every
        previously minted link, and a deadline an old one had), ``role`` sets what
        the link allows. Returns the fresh state."""
        values: Dict[str, Any] = {"updated_at": datetime.now(timezone.utc)}
        if role is not None:
            values["share_role"] = role
        if enabled is not None:
            values["share_enabled"] = 1 if enabled else 0
        if rotate:
            values["share_rev"] = t.repertoires.c.share_rev + 1
            values["share_expires_at"] = None
        with self.engine.begin() as conn:
            conn.execute(
                update(t.repertoires)
                .where(t.repertoires.c.id == repertoire_id)
                .values(**values)
            )
            row = conn.execute(
                select(
                    t.repertoires.c.share_rev,
                    t.repertoires.c.share_enabled,
                    t.repertoires.c.share_expires_at,
                    t.repertoires.c.share_role,
                ).where(t.repertoires.c.id == repertoire_id)
            ).first()
        return {
            "share_rev": int(row[0] or 0),
            "share_enabled": bool(row[1]),
            "share_expires_at": row[2],
            "share_role": row[3],
        }

    def access_role(self, repertoire_id: str, user_id: str) -> tuple[Optional[Dict[str, Any]], Optional[str]]:
        """The repertoire's meta and what ``user_id`` may do with it: ``owner``, the
        highest of their own and their teams' grants (``edit`` / ``copy`` /
        ``view``), or ``None``. ``(None, None)`` when the repertoire is absent."""
        meta = self.repertoire_meta(repertoire_id)
        if meta is None:
            return None, None
        if meta["owner_user_id"] is not None and meta["owner_user_id"] == user_id:
            return meta, "owner"
        acc = t.repertoire_access
        with self.engine.connect() as conn:
            roles = conn.scalars(select(acc.c.role).where(
                acc.c.repertoire_id == repertoire_id, granted_to(user_id),
            )).all()
        return meta, max(roles, key=ROLE_RANK.__getitem__, default=None)

    def repertoire_grants(self, repertoire_id: str) -> List[Dict[str, Any]]:
        """Every team and person a repertoire is shared with, teams first."""
        acc = t.repertoire_access
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(acc.c.team_id, acc.c.user_id, acc.c.role, t.teams.c.name.label("team_name"),
                       t.users.c.display_name, t.users.c.email)
                .select_from(acc.outerjoin(t.teams, t.teams.c.id == acc.c.team_id)
                             .outerjoin(t.users, t.users.c.id == acc.c.user_id))
                .where(acc.c.repertoire_id == repertoire_id, grant_holds())
                .order_by(acc.c.team_id.is_(None), acc.c.created_at)
            ).mappings().all()
            user_ids = [r["user_id"] for r in rows if r["user_id"]]
            lichess = dict(conn.execute(
                select(t.linked_accounts.c.user_id, t.linked_accounts.c.provider_user_id).where(
                    t.linked_accounts.c.provider == "lichess",
                    t.linked_accounts.c.user_id.in_(user_ids),
                )
            ).all()) if user_ids else {}
        return [
            {"team_id": r["team_id"], "name": r["team_name"], "role": r["role"]}
            if r["team_id"] else
            {
                "user_id": r["user_id"],
                # A person added by Lichess handle is shown by it, never by email.
                "name": r["display_name"] or lichess.get(r["user_id"]) or r["email"],
                "lichess_username": lichess.get(r["user_id"]),
                "role": r["role"],
            }
            for r in rows
        ]

    def set_grant(
        self, repertoire_id: str, *, role: str, created_by: str,
        team_id: Optional[str] = None, user_id: Optional[str] = None,
    ) -> None:
        """Share with one team or person at ``role`` (or change their role)."""
        acc = t.repertoire_access
        target = acc.c.team_id == team_id if team_id else acc.c.user_id == user_id
        with self.engine.begin() as conn:
            changed = conn.execute(update(acc).where(acc.c.repertoire_id == repertoire_id, target)
                                   .values(role=role)).rowcount
            if not changed:
                conn.execute(acc.insert().values(
                    id=str(uuid.uuid4()), repertoire_id=repertoire_id, team_id=team_id,
                    user_id=user_id, role=role, created_by=created_by,
                    created_at=datetime.now(timezone.utc),
                ))

    def delete_grant(
        self, repertoire_id: str, *, team_id: Optional[str] = None, user_id: Optional[str] = None
    ) -> bool:
        acc = t.repertoire_access
        target = acc.c.team_id == team_id if team_id else acc.c.user_id == user_id
        with self.engine.begin() as conn:
            return bool(conn.execute(delete(acc).where(acc.c.repertoire_id == repertoire_id, target)).rowcount)

    def leave_share(self, repertoire_id: str, user_id: str) -> bool:
        """Remove the direct grant and training choice together, unless a team still shares it."""
        acc = t.repertoire_access
        mine = t.trained_shares
        with self.engine.begin() as conn:
            if conn.scalar(select(acc.c.id).where(
                acc.c.repertoire_id == repertoire_id, acc.c.team_id.is_not(None), granted_to(user_id),
            )):
                return False
            removed = conn.execute(delete(acc).where(acc.c.repertoire_id == repertoire_id, acc.c.user_id == user_id))
            if not removed.rowcount:
                return False
            conn.execute(delete(mine).where(mine.c.user_id == user_id, mine.c.repertoire_id == repertoire_id))
            return True

    def set_share_trained(self, repertoire_id: str, user_id: str, trained: bool) -> None:
        """Put a repertoire shared with ``user_id`` in their training, or take it out."""
        mine = t.trained_shares
        with self.engine.begin() as conn:
            if trained:
                conn.execute(_insert(conn, mine).values(user_id=user_id, repertoire_id=repertoire_id)
                             .on_conflict_do_nothing())
            else:
                conn.execute(delete(mine).where(mine.c.user_id == user_id, mine.c.repertoire_id == repertoire_id))

    def list_shared_with(self, user_id: str) -> List[Dict[str, Any]]:
        """Repertoires others shared with ``user_id`` directly or through a team,
        one row each at the user's effective role. ``team_id`` names the team the
        role comes from (``None`` for a direct grant), ``is_active`` says whether the
        user trains it and ``removable`` whether it is theirs alone to give up (a
        team's stays while they are in the team). Newest first."""
        acc = t.repertoire_access
        reps = t.repertoires
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(reps.c.id, reps.c.name, reps.c.color, reps.c.owner_user_id,
                       t.users.c.display_name.label("owner_name"), t.users.c.email.label("owner_email"),
                       acc.c.team_id, acc.c.role)
                .select_from(acc.join(reps, reps.c.id == acc.c.repertoire_id)
                             .outerjoin(t.users, t.users.c.id == reps.c.owner_user_id))
                .where(granted_to(user_id))
                .where(reps.c.owner_user_id.is_distinct_from(user_id))
                .order_by(reps.c.updated_at.desc(), acc.c.team_id.is_not(None))
            ).mappings().all()
            trained = set(conn.scalars(
                select(t.trained_shares.c.repertoire_id).where(t.trained_shares.c.user_id == user_id)
            ))
        by_team = {r["id"] for r in rows if r["team_id"]}
        best: Dict[str, Dict[str, Any]] = {}
        for r in rows:
            seen = best.get(r["id"])
            if seen is None or ROLE_RANK[r["role"]] > ROLE_RANK[seen["role"]]:
                best[r["id"]] = {
                    "id": r["id"], "name": r["name"], "color": r["color"],
                    "owner_user_id": r["owner_user_id"], "owner_display_name": r["owner_name"],
                    "owner_email": r["owner_email"],
                    "team_id": r["team_id"], "role": r["role"],
                    "is_active": r["id"] in trained, "removable": r["id"] not in by_team,
                }
        return list(best.values())

    def list_repertoires_shared_to_team(self, team_id: str) -> List[Dict[str, Any]]:
        """Repertoires shared with one team, with the team's role and the position each
        is pictured by."""
        acc = t.repertoire_access
        with self.engine.connect() as conn:
            rows = conn.execute(
                select(t.repertoires.c.id, t.repertoires.c.name, t.repertoires.c.color,
                       t.repertoires.c.owner_user_id, acc.c.role, t.repertoires.c.root_fen)
                .select_from(acc.join(t.repertoires, t.repertoires.c.id == acc.c.repertoire_id))
                .where(acc.c.team_id == team_id, grant_holds())
                .order_by(t.repertoires.c.updated_at.desc())
            ).mappings().all()
            covers = first_choices(conn, {r["id"]: r["root_fen"] for r in rows})
        return [{**r, **covers[r["id"]]} for r in rows]

    def set_repertoire_active(self, repertoire_id: str, active: bool) -> None:
        with self.engine.begin() as conn:
            conn.execute(
                update(t.repertoires)
                .where(t.repertoires.c.id == repertoire_id)
                .values(is_active=_bool_to_int(active), updated_at=datetime.now(timezone.utc))
            )

    def claim_repertoire(self, repertoire_id: str, owner_user_id: str) -> None:
        """Stamp ownership on a just-created repertoire (the builder saves it
        ownerless). No-op if the row already has an owner — never reassign one
        user's repertoire to another."""
        with self.engine.begin() as conn:
            conn.execute(
                update(t.repertoires)
                .where(
                    t.repertoires.c.id == repertoire_id,
                    t.repertoires.c.owner_user_id.is_(None),
                )
                .values(owner_user_id=owner_user_id)
            )

    def remove_repertoire(self, conn: Connection, repertoire_id: str) -> None:
        """Delete the repertoire row; its tree, progress and sessions cascade.
        Activity snapshots in other repertoires may still use shared evaluations.
        Callers archive what the dashboard counts first
        (``services.workflows.delete_repertoire_and_archive_training``)."""
        conn.execute(delete(t.train_attempt_receipts).where(t.train_attempt_receipts.c.session_id.in_(
            select(t.training_sessions.c.id).where(t.training_sessions.c.repertoire_id == repertoire_id)
        )))
        conn.execute(delete(t.user_settings).where(t.user_settings.c.key == ACTIVITY_SEEN + repertoire_id))
        conn.execute(delete(t.repertoires).where(t.repertoires.c.id == repertoire_id))

    def remove_opening_nodes(
        self, conn: Connection, repertoire_id: str, node_ids: List[str], *, promoted: Iterable[str] = (),
    ) -> None:
        """Delete nodes (their subtrees cascade) and log the op. ``promoted`` take
        over as the main move where the deleted one was it."""
        promoted = list(promoted)
        before = self._node_rows(conn, repertoire_id, [*node_ids, *promoted])
        conn.execute(
            delete(t.opening_nodes).where(
                t.opening_nodes.c.repertoire_id == repertoire_id,
                t.opening_nodes.c.id.in_(node_ids),
            )
        )
        if promoted:
            conn.execute(update(t.opening_nodes).where(t.opening_nodes.c.id.in_(promoted)).values(is_mainline=1))
        self.bump_revision(conn, repertoire_id, nodes=promoted, removed=node_ids, before=before)

    def node_repertoire_ids(
        self, conn: Connection, repertoire_ids: Optional[Iterable[str]], node_ids: Iterable[Optional[str]],
        *, keep: bool = False,
    ) -> Dict[str, str]:
        """Which repertoire each live node belongs to (node id -> repertoire id),
        limited to ``repertoire_ids`` unless that is None. ``keep`` holds them in
        place until the caller's transaction ends: a delete waits for it."""
        stmt = select(t.opening_nodes.c.id, t.opening_nodes.c.repertoire_id).where(
            t.opening_nodes.c.id.in_(list(node_ids)),
            t.opening_nodes.c.card_key.is_not(None),
        )
        if repertoire_ids is not None:
            stmt = stmt.where(t.opening_nodes.c.repertoire_id.in_(list(repertoire_ids)))
        if keep:
            stmt = stmt.with_for_update(read=True, key_share=True)
        return dict(conn.execute(stmt).all())

    @staticmethod
    def _opening_node_row(
        node: OpeningNode, engine_evaluation_id: Optional[int], color: Color
    ) -> Dict[str, Any]:
        arriving = node.move.uci if node.move is not None else None
        for text in (node.comment, node.tactical_warning, node.strategic_idea, node.typical_plan):
            check_size("A note", len(text or ""), MAX_NOTE_CHARS, "characters")
        return {
            "id": node.id,
            "repertoire_id": node.repertoire_id,
            "parent_id": node.parent_id,
            "uci": arriving,
            "card_key": node.card_key if node.move and node.move.side_to_move is color else None,
            "engine_evaluation_id": engine_evaluation_id,
            "maia_probability": node.maia_probability,
            "sibling_order": node.sibling_order,
            "is_mainline": _bool_to_int(node.is_mainline),
            "is_user_prepared_move": _bool_to_int(node.is_user_prepared_move),
            "is_enabled": _bool_to_int(node.is_enabled),
            "comment": node.comment,
            "tags_json": _json_dump(node.tags) if node.tags else None,
            "arrows_json": _json_dump(node.arrows) if node.arrows else None,
            "circles_json": _json_dump(node.circles) if node.circles else None,
            "tactical_warning": node.tactical_warning,
            "strategic_idea": node.strategic_idea,
            "typical_plan": node.typical_plan,
            "source": node.source.value,
        }

    def _build_opening_node_rows(
        self,
        conn: Connection,
        nodes: Iterable[OpeningNode],
        color: Color,
        pos_cache: Optional[Dict[str, int]] = None,
    ) -> List[Dict[str, Any]]:
        node_list = list(nodes)
        if not node_list:
            return []
        eval_ids = self.save_engine_evaluations_batched(
            conn,
            ((node.id, node.engine_evaluation, node.fen) for node in node_list),
            pos_cache,
        )
        return [
            self._opening_node_row(node, eval_ids.get(node.id), color)
            for node in node_list
        ]

    @staticmethod
    def _upsert_opening_node_rows(
        conn: Connection, rows: List[Dict[str, Any]]
    ) -> None:
        if not rows:
            return
        update_cols = [name for name in rows[0] if name not in {"id", "created_at"}]
        stmt = _insert(conn, t.opening_nodes)
        conn.execute(stmt.on_conflict_do_update(
            index_elements=[t.opening_nodes.c.id],
            set_={name: stmt.excluded[name] for name in update_cols},
        ), rows)
