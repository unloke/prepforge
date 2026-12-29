from __future__ import annotations

import math
import re
import uuid
from dataclasses import asdict, dataclass, field
from typing import List, Optional, Tuple

from prepforge_chess.core.limits import (
    MAX_EVAL_DEPTH,
    MAX_EVAL_MATE_IN,
    MAX_EVAL_SCORE_CP,
    MAX_PLAN_CHANGES,
    MAX_PLAN_DEPTH,
    MAX_PLAN_PV_LENGTH,
)
from prepforge_chess.core.chess_core import STARTING_FEN, ChessCore
from prepforge_chess.core.models import (
    Color,
    EngineEvaluation,
    MoveSource,
    OpeningNode,
    Repertoire,
)
from prepforge_chess.services.browser_compute import MAX_EVAL_ENGINE_LENGTH, validate_int
from prepforge_chess.services.scheduler import path_to_node
from prepforge_chess.storage.ports import BuildStore
from prepforge_chess.storage.repositories.repertoires import NodeGone


MAINLINE_THRESHOLD = 0.10


@dataclass
class PlanSummary:
    added_nodes: int = 0
    updated_nodes: int = 0
    high_probability_unprepared: int = 0


def make_main(parent: OpeningNode, node: OpeningNode) -> None:
    """``node`` is the main move of its position, and the only one."""
    for child in parent.children:
        child.is_mainline = child is node


def cut_subtree(parent: OpeningNode, node: OpeningNode) -> Optional[OpeningNode]:
    """Take ``node`` out of the tree. Where it was the main move the next one takes
    over and is returned, so the trunk never depends on the order rows are read in."""
    parent.children = [child for child in parent.children if child is not node]
    heir = next((child for child in parent.children if child.is_enabled), None) if node.is_mainline else None
    if heir is not None:
        make_main(parent, heir)
    return heir


def node_snapshot(root: OpeningNode) -> dict:
    """What an edit can change on each node, to tell afterwards which ones it did."""
    return {
        node.id: (
            node.is_mainline, node.is_user_prepared_move, node.is_enabled,
            node.maia_probability, node.engine_evaluation, node.source,
            node.comment, tuple(node.tags), tuple(node.arrows), tuple(node.circles),
        )
        for node in root.walk()
    }


def child_by_uci(node: OpeningNode, move_uci: str) -> Optional[OpeningNode]:
    return next((child for child in node.children if child.move and child.move.uci == move_uci), None)


@dataclass(frozen=True)
class CreateRepertoireRequest:
    name: str
    color: Color
    root_fen: str = STARTING_FEN
    notes: Optional[str] = None
    tags: List[str] = field(default_factory=list)


# Sources a browser-submitted generation plan may add or upgrade. The plan comes
# from an untrusted client, so it can only carry GENERATED moves — never inject a
# MANUAL / IMPORTED_PGN authorship that would dodge the protected-source guards.
_PLAN_GENERATED_SOURCES = frozenset(
    {MoveSource.GENERATED_STOCKFISH, MoveSource.GENERATED_MAIA3}
)

# A coordinate UCI move: from-square, to-square, optional promotion piece.
_UCI_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbnQRBN]?$")


def _looks_like_uci(value) -> bool:
    return isinstance(value, str) and bool(_UCI_RE.match(value))


def _engine_eval_from_payload(data) -> Optional[EngineEvaluation]:
    """Rebuild an EngineEvaluation (White-POV) from a build plan's JSON, or None.

    The browser computed the Stockfish eval; the server runs NO engine, it only
    stores what the client sent (mirrors Phase 2 classify-save trusting browser
    evals). A malformed shape
    raises ValueError (→ 400); a missing eval is simply None (eval is optional
    metadata, not a hard requirement of a generated node). Validation is shape
    only — whole numbers in the same ranges Analyze accepts, bounded ``pv`` of
    UCI-ish strings, a ``wdl`` that is a probability split — to keep garbage
    out of the DB, not to re-derive any chess truth.
    """
    if data is None:
        return None
    if not isinstance(data, dict):
        raise ValueError("engineEvaluation must be an object or null")

    pv = data.get("pv") or []
    if not isinstance(pv, list):
        raise ValueError("engineEvaluation.pv must be a list")
    if len(pv) > MAX_PLAN_PV_LENGTH:
        raise ValueError(
            "engineEvaluation.pv is too long ({0} > {1})".format(len(pv), MAX_PLAN_PV_LENGTH)
        )
    parsed_pv: List[str] = []
    for move in pv:
        if not _looks_like_uci(move):
            raise ValueError("engineEvaluation.pv entries must be UCI strings")
        parsed_pv.append(move)

    best_move = data.get("best_move_uci")
    if best_move is not None and not _looks_like_uci(best_move):
        raise ValueError("engineEvaluation.best_move_uci must be a UCI string or null")

    wdl = data.get("wdl")
    parsed_wdl: Optional[dict] = None
    if wdl is not None:
        if not isinstance(wdl, dict) or set(wdl) != {"win", "draw", "loss"}:
            raise ValueError("engineEvaluation.wdl must be {win, draw, loss} or null")
        parsed_wdl = {}
        for key, raw in wdl.items():
            if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not 0 <= raw <= 1:
                raise ValueError("engineEvaluation.wdl values must be numbers in [0, 1]")
            parsed_wdl[key] = float(raw)
        if abs(sum(parsed_wdl.values()) - 1) > 0.01:
            raise ValueError("engineEvaluation.wdl must sum to 1")

    engine = data.get("engine")
    if not isinstance(engine, str) or not engine.strip():
        raise ValueError("engineEvaluation.engine is required")
    if len(engine) > MAX_EVAL_ENGINE_LENGTH:
        raise ValueError("engineEvaluation.engine is too long")

    return EngineEvaluation(
        engine=engine.strip(),
        depth=validate_int(data.get("depth"), "engineEvaluation.depth", lo=0, hi=MAX_EVAL_DEPTH),
        score_cp=validate_int(data.get("score_cp"), "engineEvaluation.score_cp",
                              lo=-MAX_EVAL_SCORE_CP, hi=MAX_EVAL_SCORE_CP),
        mate_in=validate_int(data.get("mate_in"), "engineEvaluation.mate_in",
                             lo=-MAX_EVAL_MATE_IN, hi=MAX_EVAL_MATE_IN),
        best_move_uci=best_move,
        pv=parsed_pv,
        wdl=parsed_wdl,
    )


def _coerce_plan_probability(value) -> Optional[float]:
    if value is None:
        return None
    try:
        prob = float(value)
    except (TypeError, ValueError):
        raise ValueError("maiaProbability must be a number or null")
    if not math.isfinite(prob) or prob < 0.0 or prob > 1.0:
        raise ValueError("maiaProbability must be a finite number in [0, 1]")
    return prob


def _validate_plan_source(value) -> MoveSource:
    try:
        source = MoveSource(value)
    except ValueError:
        raise ValueError("plan source must be a valid move source, got {0!r}".format(value))
    if source not in _PLAN_GENERATED_SOURCES:
        raise ValueError(
            "plan may only add/upgrade generated moves (generated_stockfish / "
            "generated_maia3), not {0}".format(source.value)
        )
    return source


# Authorship a generated plan never relabels or demotes.
_USER_SOURCES = frozenset({MoveSource.MANUAL, MoveSource.IMPORTED_PGN})


class OpeningBuilderService:
    def __init__(self, repository: BuildStore):
        self.repository = repository
        self.chess_core = ChessCore()

    def create_repertoire(
        self, request: CreateRepertoireRequest, owner_user_id: Optional[str] = None,
        *, max_owned: Optional[int] = None,
    ) -> Repertoire:
        repertoire_id = str(uuid.uuid4())
        root = OpeningNode(
            id=str(uuid.uuid4()),
            repertoire_id=repertoire_id,
            fen=self.chess_core.normalize_fen(request.root_fen),
            side_to_move=self.chess_core.side_to_move(request.root_fen),
            is_mainline=True,
            source=MoveSource.MANUAL,
        )
        repertoire = Repertoire(
            id=repertoire_id,
            name=request.name,
            color=request.color,
            root_fen=root.fen,
            root_node=root,
            notes=request.notes,
            tags=list(request.tags),
        )
        self.repository.save_repertoire(repertoire, owner_user_id, max_owned=max_owned)
        return repertoire

    def add_move(
        self,
        repertoire_id: str,
        parent_node_id: str,
        move_uci: str,
        *,
        source: MoveSource = MoveSource.MANUAL,
        is_mainline: bool = False,
        is_user_prepared_move: bool = False,
        comment: Optional[str] = None,
        tags: Optional[List[str]] = None,
        repertoire: Optional[Repertoire] = None,
    ) -> OpeningNode:
        repertoire = repertoire or self._load_repertoire_or_raise(repertoire_id)
        parent = self._find_node_or_raise(repertoire.root_node, parent_node_id)
        existing = child_by_uci(parent, move_uci)
        if existing is not None:
            existing.is_mainline = existing.is_mainline or is_mainline
            existing.is_user_prepared_move = (
                existing.is_user_prepared_move or is_user_prepared_move
            )
            if comment and not existing.comment:
                existing.comment = comment
            for tag in tags or []:
                if tag not in existing.tags:
                    existing.tags.append(tag)
            self.repository.save_changed_nodes(repertoire, [existing])
            return existing

        move = self.chess_core.apply_uci(parent.fen, move_uci, source=source)
        child = OpeningNode(
            id=str(uuid.uuid4()),
            repertoire_id=repertoire.id,
            parent_id=parent.id,
            move=move,
            fen=move.fen_after,
            side_to_move=move.side_to_move.opponent,
            is_mainline=is_mainline,
            is_user_prepared_move=is_user_prepared_move,
            comment=comment,
            tags=tags or [],
            source=source,
        )
        before = node_snapshot(parent)
        parent.children.append(child)
        if is_mainline:
            make_main(parent, child)
        self.repository.save_changed_nodes(repertoire, self._changed_nodes(parent, before))
        return child

    def apply_generation_plan(
        self,
        repertoire_id: str,
        root_node_id: str,
        plan: dict,
        *, receipt_target: Optional[tuple] = None,
    ) -> Tuple[Repertoire, PlanSummary]:
        """Apply a browser-produced Build-Generate plan (Phase 3c, no compute).

        The browser ran the whole generation recursion locally (Stockfish +
        Maia3 in the user's browser) and submits a tree-mutation plan; the server
        runs NO engine. It RE-VALIDATES every move's legality and parentage,
        RECOMPUTES the persisted flags (``is_mainline`` /
        ``is_user_prepared_move``) itself rather than trusting the client, and
        persists.

        All-or-nothing: the repertoire is saved once at the very end, so a
        malformed change (illegal move, unknown parent, bad source) raises before
        any persistence — a partial plan never lands.
        """
        if not isinstance(plan, dict):
            raise ValueError("plan must be an object")
        # A stale or wrong-anchor plan must NOT be applied to a different anchor:
        # the planner returns the root it was built from, so a mismatch means the
        # plan and the request disagree about where it lands — reject, never guess.
        plan_root = plan.get("rootNodeId")
        if plan_root and plan_root != root_node_id:
            raise ValueError("plan.rootNodeId does not match root_node_id")
        changes = plan.get("changes")
        if not isinstance(changes, list):
            raise ValueError("plan.changes must be a list")
        if len(changes) > MAX_PLAN_CHANGES:
            raise ValueError("plan has more than {0} changes".format(MAX_PLAN_CHANGES))

        repertoire = self._load_repertoire_or_raise(repertoire_id)
        anchor = self._find_node_or_raise(repertoire.root_node, root_node_id)
        before = node_snapshot(repertoire.root_node)

        # parentRef / nodeId resolve ONLY within the anchor subtree: the browser
        # generated under this anchor, so scoping every write here stops a stray
        # or hostile plan from mutating nodes elsewhere in the repertoire. Depths
        # are tracked alongside so a new node's depth-from-anchor can be capped.
        nodes_by_id, depth_by_id = self._index_subtree(anchor)
        answered = {
            node.id for node in nodes_by_id.values()
            if node.side_to_move is repertoire.color and any(c.is_enabled for c in node.children)
        }
        above = path_to_node(repertoire.root_node, anchor.id)
        if not all(node.is_enabled for node in above):
            raise ValueError("Enable the branch before generating continuations")
        # Freshly planned nodes are addressed by a same-run tempId so a child
        # change can parent onto a sibling added earlier in the same plan; the
        # plan is emitted with parents first, so a single forward pass
        # resolves every reference. tempIds are validated unique + 'tmp-'-prefixed
        # so a forged/duplicate id can't silently rebind a later parentRef.
        # A position answered elsewhere since the plan was made keeps that answer:
        # the planned one and the line behind it are left out (None).
        temp_to_node: dict = {}
        seen_temp_ids: set = set()

        summary = PlanSummary()
        for change in changes:
            if not isinstance(change, dict):
                raise ValueError("each plan change must be an object")
            action = change.get("action")
            if action == "planned_add":
                self._apply_plan_add(
                    change,
                    repertoire,
                    nodes_by_id,
                    depth_by_id,
                    answered,
                    temp_to_node,
                    seen_temp_ids,
                    summary,
                )
            elif action == "updated":
                self._apply_plan_update(change, nodes_by_id, summary)
            else:
                raise ValueError("unknown plan change action: {0!r}".format(action))

        self.applied_plan_id_map = {ref: node.id for ref, node in temp_to_node.items() if node}
        receipt = None
        if receipt_target:
            owner, key, digest = receipt_target
            receipt = (owner, key, {
                "digest": digest, "id_map": self.applied_plan_id_map, "summary": asdict(summary),
            })
        self.repository.save_changed_nodes(
            repertoire, self._changed_nodes(repertoire.root_node, before), receipt=receipt
        )
        return repertoire, summary

    def _changed_nodes(self, root: OpeningNode, before: dict) -> List[OpeningNode]:
        """Nodes under ``root`` added or edited since ``before`` was snapshotted."""
        after = node_snapshot(root)
        return [node for node in root.walk() if before.get(node.id) != after[node.id]]

    @staticmethod
    def _is_off(node: Optional[OpeningNode], nodes_by_id: dict) -> bool:
        """Switched off itself or under a move that is."""
        while node is not None:
            if not node.is_enabled:
                return True
            node = nodes_by_id.get(node.parent_id)
        return False

    @staticmethod
    def _index_subtree(anchor: OpeningNode) -> Tuple[dict, dict]:
        """Every node under ``anchor`` by id, and its depth below the anchor."""
        nodes_by_id: dict = {}
        depth_by_id: dict = {}
        for node, depth in anchor.walk_with_depth():
            nodes_by_id[node.id] = node
            depth_by_id[node.id] = depth
        return nodes_by_id, depth_by_id

    def _resolve_plan_parent(
        self, parent_ref, nodes_by_id: dict, temp_to_node: dict
    ) -> Optional[OpeningNode]:
        if not parent_ref or not isinstance(parent_ref, str):
            raise ValueError("planned_add requires a parentRef string")
        # A same-run tempId wins over a node id (they never collide: tmp- prefix).
        if parent_ref in temp_to_node:
            return temp_to_node[parent_ref]
        parent = nodes_by_id.get(parent_ref)
        if parent is None:
            raise ValueError(
                "planned_add parentRef {0!r} is not a node in this subtree".format(
                    parent_ref
                )
            )
        return parent

    @staticmethod
    def _validate_plan_temp_id(temp_id, seen_temp_ids: set, nodes_by_id: dict) -> str:
        # Every planned add MUST carry a unique, well-formed temp id so later
        # children can parent onto it deterministically; a duplicate or a value
        # colliding with a real node id could rebind a later parentRef to the
        # wrong node and let a malformed plan be accepted as a different tree.
        if not isinstance(temp_id, str) or not temp_id.startswith("tmp-"):
            raise ValueError(
                "planned_add requires a tempId string with a 'tmp-' prefix"
            )
        if temp_id in seen_temp_ids:
            raise ValueError("duplicate tempId in plan: {0}".format(temp_id))
        if temp_id in nodes_by_id:
            raise ValueError(
                "tempId collides with an existing node id: {0}".format(temp_id)
            )
        return temp_id

    def _apply_plan_add(
        self,
        change: dict,
        repertoire: Repertoire,
        nodes_by_id: dict,
        depth_by_id: dict,
        answered: set,
        temp_to_node: dict,
        seen_temp_ids: set,
        summary: PlanSummary,
    ) -> None:
        move_uci = change.get("moveUci")
        if not move_uci or not isinstance(move_uci, str):
            raise ValueError("planned_add requires a moveUci string")
        temp_id = self._validate_plan_temp_id(
            change.get("tempId"), seen_temp_ids, nodes_by_id
        )
        seen_temp_ids.add(temp_id)
        source = _validate_plan_source(change.get("source"))
        parent = self._resolve_plan_parent(
            change.get("parentRef"), nodes_by_id, temp_to_node
        )
        if parent is None:
            temp_to_node[temp_id] = None
            return
        if self._is_off(parent, nodes_by_id):
            raise ValueError("Enable the branch before generating continuations")
        evaluation = _engine_eval_from_payload(change.get("engineEvaluation"))
        probability = _coerce_plan_probability(change.get("maiaProbability"))

        # Server state may have drifted since the browser loaded the tree (a
        # concurrent edit added this move): if it already exists under the parent,
        # MERGE instead of creating a duplicate — same as _upsert_child's
        # existing-child branch. The tempId still maps to the resolved node so
        # later children parented on it resolve (and inherit its depth).
        existing = child_by_uci(parent, move_uci)
        if existing is not None:
            if not existing.is_enabled:
                raise ValueError("Generate cannot extend a disabled move")
            self._merge_plan_fields(existing, evaluation, probability, source, summary)
            temp_to_node[temp_id] = existing
            return
        if parent.id in answered:
            temp_to_node[temp_id] = None
            return

        child_depth = depth_by_id[parent.id] + 1
        if child_depth > MAX_PLAN_DEPTH:
            raise ValueError(
                "plan exceeds the max depth {0} from the anchor".format(MAX_PLAN_DEPTH)
            )

        # New child — re-validate legality SERVER-SIDE. apply_uci raises on an
        # illegal/unparseable move, which aborts the whole apply before any save.
        move = self.chess_core.apply_uci(parent.fen, move_uci, source=source)
        # is_mainline / is_user_prepared_move are RECOMPUTED here, never taken from
        # the plan (intendedMainline is INTENT only): a node can't claim mainline
        # if a sibling already owns it, and prepared is keyed to repertoire color.
        is_mainline = bool(change.get("intendedMainline")) and not any(
            child.is_mainline for child in parent.children
        )
        child = OpeningNode(
            id=str(uuid.uuid4()),
            repertoire_id=repertoire.id,
            parent_id=parent.id,
            move=move,
            fen=move.fen_after,
            side_to_move=move.side_to_move.opponent,
            engine_evaluation=evaluation,
            maia_probability=probability,
            is_mainline=is_mainline,
            is_user_prepared_move=parent.side_to_move is repertoire.color,
            source=source,
        )
        parent.children.append(child)
        nodes_by_id[child.id] = child
        depth_by_id[child.id] = child_depth
        temp_to_node[temp_id] = child
        summary.added_nodes += 1
        if probability is not None and probability >= MAINLINE_THRESHOLD:
            summary.high_probability_unprepared += 1

    def _apply_plan_update(
        self, change: dict, nodes_by_id: dict, summary: PlanSummary
    ) -> None:
        node_id = change.get("nodeId")
        if not node_id or not isinstance(node_id, str):
            raise ValueError("updated change requires a nodeId string")
        node = nodes_by_id.get(node_id)
        if node is None:
            raise ValueError(
                "updated change nodeId {0!r} is not a node in this subtree".format(
                    node_id
                )
            )
        if not node.is_enabled:
            raise ValueError("Generate cannot update a disabled move")
        evaluation = _engine_eval_from_payload(change.get("engineEvaluation"))
        probability = _coerce_plan_probability(change.get("maiaProbability"))
        raw_source = change.get("source")
        source = _validate_plan_source(raw_source) if raw_source is not None else None
        self._merge_plan_fields(node, evaluation, probability, source, summary)

    def _merge_plan_fields(
        self,
        node: OpeningNode,
        evaluation: Optional[EngineEvaluation],
        probability: Optional[float],
        source: Optional[MoveSource],
        summary: PlanSummary,
    ) -> None:
        # Fill-only-when-null + protected-source guard — identical to the
        # stored child (never overwrite a value the
        # node already has, never relabel a user-authored move).
        changed = False
        if evaluation is not None and node.engine_evaluation is None:
            node.engine_evaluation = evaluation
            changed = True
        if probability is not None and node.maia_probability is None:
            node.maia_probability = probability
            changed = True
        if (
            source is not None
            and node.source not in _USER_SOURCES
            and node.source != source
        ):
            node.source = source
            changed = True
        if changed:
            summary.updated_nodes += 1

    def rename_repertoire(self, repertoire_id: str, new_name: str) -> Repertoire:
        cleaned = (new_name or "").strip()
        if not cleaned:
            raise ValueError("name is empty")
        if len(cleaned) > 200:
            raise ValueError("name too long")
        repertoire = self._load_repertoire_or_raise(repertoire_id)
        repertoire.name = cleaned
        self.repository.update_repertoire_fields(repertoire_id, name=cleaned)
        return repertoire

    def _load_repertoire_or_raise(self, repertoire_id: str) -> Repertoire:
        repertoire = self.repository.load_repertoire(repertoire_id)
        if repertoire is None:
            raise ValueError("repertoire not found: {0}".format(repertoire_id))
        self.loaded_repertoire = repertoire
        return repertoire

    def _find_node_or_raise(self, root: OpeningNode, node_id: str) -> OpeningNode:
        found = root.find(node_id)
        if found is None:
            raise NodeGone(node_id)
        return found
