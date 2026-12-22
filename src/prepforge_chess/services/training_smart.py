"""Card-based smart trainer service (Train v2, Phase 1).

Orchestrates ``TrainingMode.SMART`` sessions (the Due queue, branch practice and
Rehearse) over the card queues built by ``services/scheduler.py``.

Session state lives on the ``TrainingSession`` row:
- ``line_order``       — encoded line cards (``kind:repertoire:t1,t2,…``),
- ``current_index``    — which card,
- ``current_node_id``  — the pending target inside the card (None = first),
- ``scope``            — all repertoires, one repertoire, or picked targets;
                         Start resumes only a session of the same scope.

Grading contract: the client reports an ``attempt`` number per prompt and the
server writes spaced-repetition progress **only for attempt 1** — retries and
the play-after-reveal move advance the session but never inflate accuracy

A second wrong attempt re-queues the card a few positions later in the same
session.

Prompts deliberately include the expected move and hint texts: this is the
player's own repertoire, not a quiz with secrets, and shipping them lets the
client run the retry/teach flows without extra round-trips.
"""
from __future__ import annotations

import random
import uuid
from dataclasses import dataclass, replace
from types import SimpleNamespace
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple

from prepforge_chess.core.limits import (
    MAX_SYNC_ATTEMPTS,
    MAX_SYNC_QUEUE,
)
from prepforge_chess.core.models import (
    OpeningNode,
    Repertoire,
    TrainingMode,
    TrainingProgress,
    TrainingSession,
)
from prepforge_chess.services.progress import walk_effective
from prepforge_chess.services.scheduler import (
    DEFAULT_NEW_CAP,
    SessionPlan,
    TrainingCard,
    build_mixed_session_plan,
    build_session_plan,
    card_counts,
    decode_card,
    encode_card,
    flagged_miss_cards,
    index_nodes,
    own_move_nodes_on,
    path_to_node,
    position_alternatives,
    sibling_moves,
    target_run_in,
)
from prepforge_chess.services.srs import is_flagged_miss
from prepforge_chess.services.training import grade_attempt
from prepforge_chess.services.training_hints import (
    heuristic_strategy,
    node_annotation,
    piece_name_at,
)
from prepforge_chess.storage.codec import hydrate_opening_paths
from prepforge_chess.storage.ports import SmartTrainerStore

# A re-queued card comes back after this many other cards — soon enough that
# the position is still warm, far enough that it's recall rather than echo.
# Sent in the smart-session payload for local requeues.
REQUEUE_GAP = 3

# Session scopes (TrainingSession.scope). Start resumes only the same scope.
SCOPE_ALL = "all"
SCOPE_REPERTOIRE = "repertoire"
SCOPE_TARGETS = "targets"
# Every own move of one repertoire, in tree order: the whole-repertoire run.
SCOPE_REHEARSE = "rehearse"

@dataclass(frozen=True)
class SmartPrompt:
    session_id: str
    repertoire_id: str
    card_index: int
    total_cards: int
    kind: str
    target_index: int  # 0-based position inside the card
    targets_total: int
    expected_node_id: str
    expected_move_uci: str
    expected_move_san: str
    fen_before: str
    # Context the client animates before prompting: board starts at start_fen
    # and the run_in moves play out, ending at fen_before.
    start_fen: str
    run_in: List[OpeningNode]
    hint_strategy: str
    hint_piece: str
    # True when hint_strategy is the AUTHOR's own annotation (strategic idea / plan /
    # comment) rather than a generic heuristic — the client keeps author words
    # verbatim but replaces heuristics with a board-derived explanation.
    hint_is_annotation: bool = False


@dataclass(frozen=True)
class SmartMoveResult:
    correct: bool
    attempt: int
    sr_written: bool
    played_uci: str
    expected_uci: str
    expected_san: str
    card_completed: bool
    session_completed: bool
    requeued: bool
    session: TrainingSession
    progress: Optional[TrainingProgress]
    next_prompt: Optional[SmartPrompt]
    played_san: Optional[str] = None
    fen_after_player: Optional[str] = None
    reply_uci: Optional[str] = None
    reply_san: Optional[str] = None
    fen_after_reply: Optional[str] = None
    # Another repertoire move at this position: ungraded, the card stays.
    alternative: bool = False


@dataclass(frozen=True)
class _CardContext:
    session: TrainingSession
    repertoire: Repertoire
    card: TrainingCard
    path: List[OpeningNode]
    targets: List[OpeningNode]  # own moves from first_target to last_target
    expected: OpeningNode
    expected_target_index: int


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _next_card(session: TrainingSession) -> TrainingSession:
    return replace(
        session, current_index=session.current_index + 1, current_node_id=None, updated_at=_utc_now()
    )


def _hint(node: OpeningNode) -> Tuple[str, str, bool]:
    """(strategy, piece hint, whether the strategy is the author's annotation)."""
    move = node.move
    piece = piece_name_at(move.fen_before, move.uci)
    annotation = node_annotation(node)
    return (
        annotation or heuristic_strategy(move.san, piece),
        "Move the {0}".format(piece) if piece else "Find the move",
        bool(annotation),
    )


def _find_position_moves(
    repertoire: Repertoire,
    wanted_keys: set[str],
    index: Dict[str, OpeningNode],
) -> Dict[str, List[OpeningNode]]:
    """Find enabled own-move nodes whose parent position matches ``wanted_keys``
    even when the repertoire was loaded unhydrated (``hydrate=False``), and
    hydrate only the matched alternative nodes."""
    if not wanted_keys:
        return {}
    pmap: Dict[str, List[OpeningNode]] = {}
    to_hydrate: set[str] = set()
    for node in walk_effective(repertoire.root_node):
        if node.move is None or node.move.side_to_move is not repertoire.color:
            continue
        key = node.training_position
        if key in wanted_keys:
            pmap.setdefault(key, []).append(node)
            if not node.move.fen_after:
                to_hydrate.add(node.id)
    if to_hydrate:
        hydrate_opening_paths(repertoire.root_node, to_hydrate, index=index)
    return pmap


class AttemptConflict(ValueError):
    """An attempt UUID already landed with a different payload."""


def _check_receipt(stored: Tuple[str, object], node_id: str, correct: bool, attempt_uuid: str) -> None:
    if stored[0] != node_id or bool(stored[1]) != correct:
        raise AttemptConflict(
            "attempt_uuid {0} already recorded with different payload".format(attempt_uuid)
        )


class SmartTrainingService:
    def __init__(self, repository: SmartTrainerStore, owner_user_id: str | None = None):
        self.repository = repository
        self.owner_user_id = owner_user_id
        self.resumed = False
        self.leading: List[str] = []  # cards a resume moved up for recorded misses
        self.shared_ids: set[str] = set()  # set by active_repertoires
        # Per-request caches. A service instance is created fresh per request
        # (see api/routers/train.py), so a repertoire and its node index are
        # loaded/built at most once even though /smart/start touches the same
        # tree from several angles (resume check, plan, current prompt, bundle,
        # summary). Caching None for a missing repertoire is fine — it does not
        # come back within one request.
        self._rep_cache: Dict[str, Optional[Repertoire]] = {}
        self._index_cache: Dict[str, Dict[str, OpeningNode]] = {}
        self._progress_cache: Dict[str, Dict[str, TrainingProgress]] = {}
        self._active_reps: Optional[List[Repertoire]] = None

    # ------------------------------------------------------------- repertoire cache

    def repertoire(self, repertoire_id: str, *, conn=None) -> Optional[Repertoire]:
        """Load a repertoire once per request and memoise it with its node
        index. Every other load path (``_load_repertoire_or_raise``,
        ``_card_repertoire``, ``active_repertoires``, the router's bundle/label
        load) funnels through here so the tree is read from the DB a single
        time."""
        if repertoire_id in self._rep_cache:
            return self._rep_cache[repertoire_id]
        rep = self.repository.load_repertoire(
            repertoire_id, conn=conn, hydrate=False, include_evaluations=False
        )
        self._rep_cache[repertoire_id] = rep
        if rep is not None:
            self._index_cache[repertoire_id] = index_nodes(rep.root_node)
        return rep

    def _node_index(self, repertoire_id: str) -> Dict[str, OpeningNode]:
        self.repertoire(repertoire_id)
        return self._index_cache.get(repertoire_id, {})

    def _index_for(self, repertoire: Repertoire) -> Dict[str, OpeningNode]:
        """The node index of THIS object — the service cache's when canonical,
        a fresh one when a caller supplied an externally loaded copy."""
        if self._rep_cache.get(repertoire.id) is repertoire:
            return self._node_index(repertoire.id)
        return index_nodes(repertoire.root_node)

    # ------------------------------------------------------------------ start

    def start_or_resume(
        self,
        repertoire_id: str,
        *,
        fresh: bool = False,
        session_size: Optional[int] = None,
        new_cap: Optional[int] = None,
        seed: Optional[int] = None,
        target_node_ids: Optional[List[str]] = None,
        only_target_nodes: bool = False,
        branch_node_id: str | None = None,
        rehearse: bool = False,
    ) -> TrainingSession:
        """Resume this repertoire's unfinished, still-intact session, else
        build a new queue. Picked targets always build a fresh ``targets``
        session of their own; ``fresh`` forces a rebuild. ``rehearse`` queues
        every own move of the repertoire as its own resumable session."""
        self.resumed = False
        self.leading = []
        self._progress_cache.clear()
        repertoire = self._load_repertoire_or_raise(repertoire_id)
        targeted = target_node_ids or only_target_nodes or branch_node_id is not None
        if rehearse and targeted:
            raise ValueError("a rehearsal covers the whole repertoire")
        scope = SCOPE_REHEARSE if rehearse else SCOPE_TARGETS if targeted else SCOPE_REPERTOIRE
        existing = self._latest(repertoire_id, scope)
        if existing is not None and not fresh and scope != SCOPE_TARGETS and self._resumable(existing, [repertoire]):
            self.resumed = True
            # A rehearsal already holds every move; only the due queue takes in new misses.
            return existing if rehearse else self._lead_with_misses(existing, [repertoire])
        plan = self._plan_single(
            repertoire, session_size, new_cap, target_node_ids, only_target_nodes,
            repertoire.root_node.id if rehearse else branch_node_id,
        )
        if not plan.cards:
            raise ValueError("repertoire has no trainable moves yet")
        return self._install(existing, repertoire_id, scope, plan, seed)

    def active_repertoires(self, owner_user_id: str) -> List[Repertoire]:
        """Every repertoire the mixed queue draws on: the owner's active ones,
        then those shared with them (progress is per user, so a share trains
        like an own repertoire). Decides "which" from lightweight metas and
        loads each tree through the per-request cache, so the second call in a
        request (the mixed summary) reuses the trees the first call loaded.
        ``shared_ids`` names the shared ones (their health badge is not ours)."""
        if self._active_reps is not None:
            return self._active_reps
        ids = [meta["id"] for meta in self.repository.list_repertoire_metas(
            owner_user_id=owner_user_id) if meta.get("is_active", True)]
        self.shared_ids = {meta["id"] for meta in self.repository.list_shared_with(owner_user_id)}
        ids.extend(sorted(self.shared_ids - set(ids)))
        missing = [rep_id for rep_id in ids if rep_id not in self._rep_cache]
        for rep in self.repository.list_repertoires(
            repertoire_ids=missing, hydrate=False, include_evaluations=False
        ):
            self._rep_cache[rep.id] = rep
            self._index_cache[rep.id] = index_nodes(rep.root_node)
        self._active_reps = [self._rep_cache[rep_id] for rep_id in ids
                             if self._rep_cache.get(rep_id) is not None]
        self._load_progress([rep.id for rep in self._active_reps])
        return self._active_reps

    def _anchor(self, reps: List[Repertoire]) -> Repertoire:
        """The mixed session's FK anchor: the smallest own id, so a new share
        never orphans the running session; a shared one only when none is own."""
        own = [rep for rep in reps if rep.id not in self.shared_ids]
        return min(own or reps, key=lambda rep: rep.id)

    def start_or_resume_mixed(
        self,
        owner_user_id: str,
        *,
        fresh: bool = False,
        session_size: Optional[int] = None,
        new_cap: Optional[int] = None,
        seed: Optional[int] = None,
        target_node_ids: Optional[List[str]] = None,
        only_target_nodes: bool = False,
    ) -> TrainingSession:
        """One smart session across ALL of the owner's active repertoires.

        The session row needs a real repertoire (FK), so it anchors on the
        active repertoire with the smallest id; its ``scope`` is ``all``, so it
        never resumes (or is resumed as) that repertoire's own session."""
        self.resumed = False
        self.leading = []
        self._progress_cache.clear()
        reps = self.active_repertoires(owner_user_id)
        if not reps:
            raise ValueError("no active repertoires to train")
        anchor = self._anchor(reps)
        existing = self._latest(anchor.id, SCOPE_ALL)
        explicit = bool(target_node_ids or only_target_nodes)
        if existing is not None and not fresh and not explicit and self._resumable(existing, reps):
            self.resumed = True
            return self._lead_with_misses(existing, reps)
        plan = self._plan_mixed(
            reps,
            session_size,
            new_cap,
            target_node_ids=target_node_ids,
            only_target_nodes=only_target_nodes,
        )
        if not plan.cards:
            raise ValueError("repertoires have no trainable moves yet")
        return self._install(existing, anchor.id, SCOPE_ALL, plan, seed)

    def _with_misses(self, session: TrainingSession, reps: List[Repertoire]) -> Tuple[List[str], List[str]]:
        """The queue with each miss recorded since it was planned (Analyze, a
        game) as the next card: a card already queued further on moves up, a
        missing move gets a card of its own. Also returns those leading cards,
        also when an earlier Start already put them there."""
        at = session.current_index + (1 if session.current_node_id else 0)
        rest = session.line_order[at:]

        def targets(raw: str) -> Tuple[str, ...]:
            card = decode_card(raw)
            return card.target_ids if card is not None else ()

        flagged = {node_id: p.card_key for rep in reps for node_id, p in self.progress_by_id(rep.id).items()
                   if is_flagged_miss(p)}
        moved = [i for i, raw in enumerate(rest) if any(n in flagged for n in targets(raw))]
        queued = {t for raw in session.line_order[session.current_index:] for t in targets(raw)}
        seen = {flagged[t] for t in queued if t in flagged}
        added = []
        for rep in reps:
            for card in flagged_miss_cards(rep.root_node, rep.color, self.progress_by_id(rep.id), queued):
                key = flagged[card.first_target_id]
                if key not in seen:
                    added.append(encode_card(card))
                    seen.add(key)
        leading = [rest[i] for i in moved] + added
        if not added and moved == list(range(len(moved))):
            return session.line_order, leading
        kept = [raw for i, raw in enumerate(rest) if i not in moved]
        return session.line_order[:at] + leading + kept, leading

    def _lead_with_misses(self, session: TrainingSession, reps: List[Repertoire]) -> TrainingSession:
        """Resume with recorded misses first; ``leading`` names those cards so
        the client can place them in its own saved queue."""
        line_order, self.leading = self._with_misses(session, reps)
        if line_order == session.line_order:
            return session
        with self.repository.engine.begin() as conn:
            locked = self.repository.lock_training_session(conn, session_id=session.id) or session
            line_order, self.leading = self._with_misses(locked, reps)
            session = replace(locked, line_order=line_order, updated_at=_utc_now())
            self.repository.write_training_session(conn, session)
        return session

    def _latest(self, repertoire_id: str, scope: str) -> Optional[TrainingSession]:
        return self.repository.load_latest_training_session(
            repertoire_id, self._owner_or_raise(), TrainingMode.SMART, scope=scope
        )

    def _install(
        self,
        existing: Optional[TrainingSession],
        repertoire_id: str,
        scope: str,
        plan: SessionPlan,
        seed: Optional[int],
    ) -> TrainingSession:
        """Write a freshly planned queue, reusing the scope's session row."""
        actual_seed = seed if seed is not None else random.SystemRandom().randint(1, 2**31 - 1)
        line_order = [encode_card(card) for card in plan.cards]
        if existing is not None:
            session = replace(
                existing,
                line_order=line_order,
                current_index=0,
                current_node_id=None,
                mistakes=[],
                mastered_nodes=[],
                seed=actual_seed,
                created_at=_utc_now(),
                updated_at=_utc_now(),
            )
        else:
            session = TrainingSession(
                id=str(uuid.uuid4()),
                repertoire_id=repertoire_id,
                owner_user_id=self._owner_or_raise(),
                mode=TrainingMode.SMART,
                scope=scope,
                line_order=line_order,
                current_index=0,
                seed=actual_seed,
            )
        self.repository.restart_training_session(session, self.owner_user_id)
        return session

    def progress_by_id(self, repertoire_id: str) -> Dict[str, TrainingProgress]:
        self._load_progress([repertoire_id])
        return self._progress_cache[repertoire_id]

    def _load_progress(self, repertoire_ids: List[str]) -> None:
        missing = [rep_id for rep_id in repertoire_ids if rep_id not in self._progress_cache]
        if not missing:
            return
        grouped = self.repository.list_training_progress_for_repertoires(
            missing, owner_user_id=self._owner_or_raise(),
        )
        for rep_id in missing:
            self._progress_cache[rep_id] = {p.node_id: p for p in grouped.get(rep_id, [])}

    def _plan_single(
        self,
        repertoire: Repertoire,
        session_size: Optional[int] = None,
        new_cap: Optional[int] = None,
        target_node_ids: Optional[List[str]] = None,
        only_target_nodes: bool = False,
        branch_node_id: str | None = None,
    ) -> SessionPlan:
        return build_session_plan(
            repertoire.root_node,
            repertoire.color,
            self.progress_by_id(repertoire.id),
            session_size=session_size,
            new_cap=new_cap if new_cap is not None else DEFAULT_NEW_CAP,
            target_node_ids=target_node_ids,
            only_target_nodes=only_target_nodes,
            branch_node_id=branch_node_id,
        )

    def _plan_mixed(
        self,
        reps: List[Repertoire],
        session_size: Optional[int] = None,
        new_cap: Optional[int] = None,
        *,
        target_node_ids: Optional[List[str]] = None,
        only_target_nodes: bool = False,
    ) -> SessionPlan:
        self._load_progress([rep.id for rep in reps])
        return build_mixed_session_plan(
            [(rep.root_node, rep.color, self.progress_by_id(rep.id)) for rep in reps],
            session_size=session_size,
            target_node_ids=(target_node_ids or []) if only_target_nodes or target_node_ids else None,
            new_cap=new_cap if new_cap is not None else DEFAULT_NEW_CAP,
        )

    def preview(
        self, owner_user_id: str, repertoire_id: Optional[str] = None, upcoming: int = 0
    ) -> Dict[str, object]:
        """Card counts of the queue a plain Start of this scope would serve:
        what is left of a resumable session of the SAME scope, else a freshly
        planned one (planning is deterministic, so the counts match).
        ``resumed`` says which, ``targets`` how many moves remain. ``upcoming``
        names the first few of those cards (repertoire, move, kind, position)
        so Home can list them before anything starts."""
        if repertoire_id is None:
            reps = self.active_repertoires(owner_user_id)
            if not reps:
                return {**card_counts([]), "resumed": 0, "targets": 0, "upcoming": []}
            anchor = self._anchor(reps)
            existing = self._latest(anchor.id, SCOPE_ALL)
        else:
            reps = [self._load_repertoire_or_raise(repertoire_id)]
            anchor = reps[0]
            existing = self._latest(repertoire_id, SCOPE_REPERTOIRE)
        if existing is not None and self._resumable(existing, reps):
            line_order = self._with_misses(existing, reps)[0]
            cards = [card for card in (decode_card(raw) for raw in line_order[existing.current_index:]) if card is not None]
            if cards and existing.current_node_id in cards[0].target_ids:
                first = cards[0]
                offset = first.target_ids.index(existing.current_node_id)
                cards[0] = replace(first, target_ids=first.target_ids[offset:])
            resumed = 1
        else:
            cards = list(self._plan_single(reps[0]).cards if repertoire_id else self._plan_mixed(reps).cards)
            resumed = 0
        counts = card_counts(cards)
        return {
            **counts,
            "resumed": resumed,
            "targets": sum(len(card.target_ids) for card in cards),
            "upcoming": self._upcoming(owner_user_id, anchor, cards[:upcoming]) if upcoming else [],
        }

    def _upcoming(self, owner_user_id: str, anchor: Repertoire, cards: List[TrainingCard]) -> List[dict]:
        """The line to each card's first expected move, in queue order. Only the
        path to that move is replayed: a list row needs no hints, replies or
        transposition alternatives, which a Start builds per card."""
        if not cards:
            return []
        session = SimpleNamespace(repertoire_id=anchor.id, owner_user_id=owner_user_id)
        cache: Dict[str, Optional[Repertoire]] = {anchor.id: anchor}
        rows = []
        for card in cards:
            card_rep = self._card_repertoire(session, card, cache)
            if card_rep is None:
                continue
            index = self._index_for(card_rep)
            try:
                path = path_to_node(card_rep.root_node, card.last_target_id, index=index)
            except ValueError:
                continue
            line = line_targets(path, card_rep.color, card)
            if line is None:
                continue
            hydrate_opening_paths(card_rep.root_node, {line[0].id}, index=index)
            rows.append({
                "kind": card.kind,
                "repertoire_id": card_rep.id,
                "repertoire_name": card_rep.name,
                "color": card_rep.color.value,
                "line": _numbered_line(path[:path.index(line[0])]),
            })
        return rows

    def _resumable(self, session: TrainingSession, reps: List[Repertoire]) -> bool:
        """An unfinished session whose every card still resolves to enabled,
        reachable nodes of the scope's repertoires (preventing card_index shifts)."""
        if not session.line_order or session.current_index >= len(session.line_order):
            return False
        enabled_by_rep = {rep.id: {n.id for n in walk_effective(rep.root_node)} for rep in reps}
        for raw in session.line_order:
            card = decode_card(raw)
            if card is None:
                return False
            node_ids = enabled_by_rep.get(card.repertoire_id)
            if node_ids is None or any(target not in node_ids for target in card.target_ids):
                return False
        return True

    def _card_repertoire(
        self,
        session: TrainingSession,
        card: TrainingCard,
        cache: Dict[str, Optional[Repertoire]],
        *, conn=None,
    ) -> Optional[Repertoire]:
        """Resolve the repertoire a card's targets live in. Foreign-repertoire
        cards (mixed sessions) are honoured only when the session's own user
        owns that repertoire or it is shared with them — a tampered synced
        queue must never read or write data they cannot see."""
        rep_id = card.repertoire_id
        if rep_id in cache:
            return cache[rep_id]
        rep: Optional[Repertoire] = None
        if rep_id == session.repertoire_id:
            rep = self.repertoire(rep_id, conn=conn)
        else:
            accessible = self._active_reps is not None and any(rep.id == rep_id for rep in self._active_reps)
            meta = None if accessible else self.repository.repertoire_meta(rep_id, conn=conn)
            if accessible or meta is not None and (
                meta["owner_user_id"] == session.owner_user_id
                or self.repository.access_role(rep_id, session.owner_user_id)[1] is not None
            ):
                # Only cache the tree globally once ownership is cleared; a
                # rejected foreign rep stays out of the per-request rep cache and
                # is memoised as None in the caller's local ``cache`` instead.
                rep = self.repertoire(rep_id, conn=conn)
        cache[rep_id] = rep
        return rep

    def counts(self, session: TrainingSession) -> Dict[str, int]:
        return card_counts(decode_card(raw) for raw in session.line_order)

    # ----------------------------------------------------------------- prompt

    def current_prompt(self, session_id: str, *, skip: bool = False) -> Optional[SmartPrompt]:
        """The session's current prompt; ``skip`` first moves past the current card."""
        session = self._load_session_or_raise(session_id)
        repertoire = self._load_repertoire_or_raise(session.repertoire_id)
        if skip:
            if session.current_index >= len(session.line_order):
                return None
            session = _next_card(session)
            self.repository.save_training_session(session)
        context = self._context(session, repertoire)
        return self._prompt_from_context(context) if context is not None else None

    def skip_card(self, session_id: str) -> Optional[SmartPrompt]:
        return self.current_prompt(session_id, skip=True)

    def _context(
        self, session: TrainingSession, repertoire: Repertoire, *, conn=None
    ) -> Optional[_CardContext]:
        """Resolve the current card to live tree nodes, skipping (and
        persisting past) cards whose targets were edited away in Build.
        Mixed-session cards carry their own repertoire id and resolve against
        THAT tree; ``repertoire`` (the session's anchor) seeds the cache."""
        cache: Dict[str, Optional[Repertoire]] = {repertoire.id: repertoire}
        while session.current_index < len(session.line_order):
            card = decode_card(session.line_order[session.current_index])
            context = None
            if card is not None:
                card_rep = self._card_repertoire(session, card, cache, conn=conn)
                if card_rep is not None:
                    context = self._card_context(session, card_rep, card)
            if context is not None:
                return context
            session = _next_card(session)
            if conn is None:
                self.repository.save_training_session(session)
            else:
                self.repository.write_training_session(conn, session)
        return None

    def _hydrate_card_line(
        self, repertoire: Repertoire, path: List[OpeningNode], targets: List[OpeningNode]
    ) -> None:
        """Derive SAN/FEN only where card payloads read them: the line itself,
        each target's opponent reply, and sibling alternatives at the prompt."""
        ids = {path[-1].id} if path else set()
        for node in targets:
            reply = self._reply_after(path, node)
            if reply is not None:
                ids.add(reply.id)
            ids.update(
                other.id for other in sibling_moves(repertoire.root_node, path, node)
            )
        hydrate_opening_paths(repertoire.root_node, ids, index=self._index_for(repertoire))

    def _card_line(
        self, repertoire: Repertoire, card: TrainingCard
    ) -> Optional[Tuple[List[OpeningNode], List[OpeningNode]]]:
        """The card's path and live targets, hydrated for its payload; None when
        an edit in Build took its targets off the line."""
        try:
            path = path_to_node(
                repertoire.root_node, card.last_target_id, index=self._index_for(repertoire)
            )
        except ValueError:
            return None
        targets = line_targets(path, repertoire.color, card)
        if targets is None:
            return None
        self._hydrate_card_line(repertoire, path, targets)
        return path, targets

    def _card_context(
        self,
        session: TrainingSession,
        repertoire: Repertoire,
        card: TrainingCard,
    ) -> Optional[_CardContext]:
        line = self._card_line(repertoire, card)
        if line is None:
            return None
        path, targets = line
        expected_target_index = next(
            (i for i, node in enumerate(targets) if node.id == session.current_node_id),
            0,
        )
        expected = targets[expected_target_index]
        if expected.move is None:
            return None
        return _CardContext(
            session=session,
            repertoire=repertoire,
            card=card,
            path=path,
            targets=targets,
            expected=expected,
            expected_target_index=expected_target_index,
        )

    def _prompt_from_context(self, context: _CardContext) -> SmartPrompt:
        expected = context.expected
        move = expected.move
        run_in = target_run_in(context.path, context.targets, context.expected_target_index)
        strategy, piece_hint, annotated = _hint(expected)
        return SmartPrompt(
            session_id=context.session.id,
            repertoire_id=context.repertoire.id,
            card_index=context.session.current_index,
            total_cards=len(context.session.line_order),
            kind=context.card.kind,
            target_index=context.expected_target_index,
            targets_total=len(context.targets),
            expected_node_id=expected.id,
            expected_move_uci=move.uci,
            expected_move_san=move.san,
            fen_before=move.fen_before,
            start_fen=run_in[0].move.fen_before if run_in else move.fen_before,
            run_in=run_in,
            hint_strategy=strategy,
            hint_piece=piece_hint,
            hint_is_annotation=annotated,
        )

    # ----------------------------------------------------------------- bundle

    def session_card_bundle(
        self, session: TrainingSession, repertoire: Repertoire
    ) -> List[dict]:
        """Expand the session's queue into self-contained card data so the
        client can run the whole session locally (local-first Train): per
        target — the expected move, the run-in to animate, the hint texts and
        the opponent reply. Cards whose targets were edited away in Build are
        skipped, mirroring ``_context``'s stale-card skip. Every card names its
        repertoire (id/name/colour) so the client can flip the board and label
        the position per card in mixed sessions."""
        resolved_cards: List[Tuple[str, TrainingCard, Repertoire, List[OpeningNode], List[OpeningNode]]] = []
        ids_by_rep: Dict[str, set[str]] = {}
        rep_by_id: Dict[str, Repertoire] = {}
        cache: Dict[str, Optional[Repertoire]] = {repertoire.id: repertoire}
        for raw in session.line_order:
            card = decode_card(raw)
            if card is None:
                continue
            card_rep = self._card_repertoire(session, card, cache)
            if card_rep is None:
                continue
            try:
                path = path_to_node(
                    card_rep.root_node, card.last_target_id, index=self._index_for(card_rep)
                )
            except ValueError:
                continue
            line = line_targets(path, card_rep.color, card)
            if line is None:
                continue
            rep_by_id[card_rep.id] = card_rep
            bucket = ids_by_rep.setdefault(card_rep.id, set())
            if path:
                bucket.add(path[-1].id)
            for node in line:
                reply = self._reply_after(path, node)
                if reply is not None:
                    bucket.add(reply.id)
                bucket.update(o.id for o in sibling_moves(card_rep.root_node, path, node))
            resolved_cards.append((raw, card, card_rep, path, line))
        pos_moves_by_rep: Dict[str, Dict[str, List[OpeningNode]]] = {}
        wanted_by_rep: Dict[str, set[str]] = {}
        for rep_id, node_ids in ids_by_rep.items():
            rep_obj = rep_by_id[rep_id]
            hydrate_opening_paths(rep_obj.root_node, node_ids, index=self._index_for(rep_obj))
        for _raw, _card, card_rep, _path, line in resolved_cards:
            keys = wanted_by_rep.setdefault(card_rep.id, set())
            for node in line:
                if node.move is not None and node.move.fen_before:
                    keys.add(node.training_position)
        for rep_id, wanted_keys in wanted_by_rep.items():
            rep_obj = rep_by_id[rep_id]
            pos_moves_by_rep[rep_id] = _find_position_moves(
                rep_obj, wanted_keys, self._index_for(rep_obj)
            )
        # A session over every repertoire drills each card from its own tree, but
        # another repertoire of the same colour may answer the same position
        # differently. That answer is prep too, not a miss.
        peer_moves: Dict[str, List[Tuple[Repertoire, Dict[str, List[OpeningNode]]]]] = {}
        if session.scope == SCOPE_ALL:
            for peer in self.active_repertoires(session.owner_user_id):
                for rep_id, wanted_keys in wanted_by_rep.items():
                    card_rep = rep_by_id[rep_id]
                    if peer.id == rep_id or peer.color is not card_rep.color:
                        continue
                    found = _find_position_moves(peer, wanted_keys, self._index_for(peer))
                    if found:
                        peer_moves.setdefault(rep_id, []).append((peer, found))

        cards: List[dict] = []
        for raw, card, card_rep, path, line in resolved_cards:
            pos_moves = pos_moves_by_rep.get(card_rep.id)
            targets = []
            for target_index, node in enumerate(line):
                move = node.move
                path_pos = next(i for i, p in enumerate(path) if p.id == node.id)
                run_in = target_run_in(path, line, target_index)
                strategy, piece_hint, annotated = _hint(node)
                reply = self._reply_after(path, node)
                others = [(o, None) for o in position_alternatives(
                    card_rep.root_node, path, node, pos_moves=pos_moves)]
                seen_uci = {move.uci, *(o.move.uci for o, _ in others)}
                for peer, found in peer_moves.get(card_rep.id, ()):
                    for alt in found.get(node.training_position, ()):
                        if alt.move is not None and alt.move.uci not in seen_uci:
                            seen_uci.add(alt.move.uci)
                            others.append((alt, peer.name))
                targets.append(
                    {
                        "node_id": node.id,
                        "uci": move.uci,
                        "san": move.san,
                        "fen_before": move.fen_before,
                        "fen_after": move.fen_after,
                        "start_fen": run_in[0].move.fen_before if run_in else move.fen_before,
                        # How the position arose: "1.e4 c6 2.d4 d5 …" up to this move.
                        "line": _numbered_line(path[:path_pos]),
                        "run_in": [
                            {"uci": p.move.uci, "san": p.move.san,
                             "fen_after": p.move.fen_after} for p in run_in
                        ],
                        # Other repertoire moves here: played, they are not misses.
                        "alternatives": [
                            {"uci": o.move.uci, "san": o.move.san,
                             **({"repertoire_name": name} if name else {})}
                            for o, name in others
                        ],
                        "hint": {"strategy": strategy, "piece": piece_hint, "annotated": annotated},
                        "reply": None
                        if reply is None or reply.move is None
                        else {
                            "uci": reply.move.uci,
                            "san": reply.move.san,
                            "fen_after": reply.move.fen_after,
                        },
                    }
                )
            if targets:
                cards.append(
                    {
                        "kind": card.kind,
                        "encoded": raw,
                        "retry": card.retry,
                        "repertoire_id": card_rep.id,
                        "repertoire_name": card_rep.name,
                        "color": card_rep.color.value,
                        "targets": targets,
                    }
                )
        return cards

    # ------------------------------------------------------------------- sync

    def sync_progress(
        self,
        session_id: str,
        attempts: List[dict],
        *,
        card_index: Optional[int] = None,
        target_index: int = 0,
        queue: Optional[List[str]] = None,
        owner_user_id: Optional[str] = None,
        session_generation: Optional[str] = None,
        state_version: Optional[int] = None,
    ) -> int:
        """Persist a batch of locally graded first attempts plus the session's
        position — the local-first Train flush. Exactly-once per
        ``(session_id, attempt_uuid)``: every attempt MUST carry an
        ``attempt_uuid`` minted by the client and reused across retries. A retry
        with an identical payload is a no-op (returns the original outcome);
        a UUID reused with a different ``(node_id, correct)`` is a 409-class
        ``ValueError``. Receipt insert + SR progress + session update commit in
        ONE transaction, so the streak only advances on genuinely new attempts.
        The SR progress row is read-modify-written INSIDE that transaction under
        a row lock (``lock_training_progress``), so attempts with different UUIDs
        on the same card — parallel tabs/devices — serialise instead of losing
        one update to the other. The session row is read-modify-written the same
        way under ``lock_training_session``, so parallel syncs keep every session
        update (mistakes, mastered nodes, position) instead of the last
        full-row write clobbering the others.
        Attempts on nodes edited out of the tree are skipped, not errors.
        Returns how many attempts were newly applied.

        Trust note: the client grades its own answers, so a tampered client can
        fake its own SR progress — that only distorts that user's own training
        queue, an accepted trade-off.
        """
        if len(attempts) > MAX_SYNC_ATTEMPTS:
            raise ValueError(
                "too many attempts in batch ({0} > {1})".format(
                    len(attempts), MAX_SYNC_ATTEMPTS
                )
            )
        for item in attempts:
            if not item.get("attempt_uuid"):
                raise ValueError("each attempt requires an attempt_uuid")
        session = self._load_session_or_raise(session_id)
        if session_generation is not None and session_generation != session.created_at.isoformat():
            # Only answers survive a rebuild, regardless of the old queue's size.
            queue = None
        if queue is not None and len(queue) > MAX_SYNC_QUEUE:
            # A whole tree can outgrow the ordinary queue. Each move can have
            # a demonstration, a recall and three retries with one spacer each.
            # Count distinct stored targets so repeated syncs cannot compound
            # the allowance by adding more copies of the same card.
            targets = {
                target for raw in session.line_order if (card := decode_card(raw))
                for target in card.target_ids
            }
            with self.repository.engine.connect() as conn:
                live = self.repository.node_repertoire_ids(conn, [session.repertoire_id], targets)
            limit = max(MAX_SYNC_QUEUE, 8 * len(live))
            if len(queue) > limit:
                raise ValueError("queue too long ({0} > {1})".format(len(queue), limit))
        session_owner = owner_user_id
        node_ids = [item.get("node_id") for item in attempts]
        cleaned = None if queue is None else [raw for raw in queue if decode_card(raw) is not None]
        # Resolve the partial card through the same access and live-node checks
        # as graded attempts, including on a position-only sync.
        pending = None
        if target_index and cleaned and card_index is not None and 0 <= card_index < len(cleaned):
            card = decode_card(cleaned[card_index])
            if card and 0 < target_index < len(card.target_ids):
                pending = card.target_ids[target_index]
                node_ids.append(pending)
        # An answer counts for its node's repertoire whenever the owner may still
        # train it, whatever queue the session row holds now: a queue rebuilt on
        # another device must not drop answers played offline on the old one.
        trainable: set = set()
        if node_ids:
            with self.repository.engine.connect() as conn:
                found = set(self.repository.node_repertoire_ids(conn, None, node_ids).values())
            trainable = {rep_id for rep_id in found if rep_id == session.repertoire_id
                         or self.repository.access_role(rep_id, session.owner_user_id)[1] is not None}

        with self.repository.engine.begin() as conn:
            session = self.repository.lock_training_session(conn, session_id=session_id) or session
            # A Start elsewhere rebuilt this row: its answers still grade, but
            # the old queue's position and session marks never touch the new one.
            current = session_generation is None or session_generation == session.created_at.isoformat()
            # Receipts merge independently; an obsolete client must never
            # replace the current queue/position, even with new attempt UUIDs.
            state_applied = current and state_version is not None and state_version == session.state_version
            # Sync needs live node identities, not hydrated chess trees/evaluations.
            rep_of_node = self.repository.node_repertoire_ids(conn, trainable, node_ids) if node_ids else {}
            if pending not in rep_of_node:
                pending = None
            receipts = self.repository.attempt_receipts(
                conn, session_id, [item["attempt_uuid"] for item in attempts],
            ) if attempts else {}
            written = 0
            for item in attempts:
                node_id = item.get("node_id")
                correct = bool(item.get("correct"))
                attempt_uuid = item.get("attempt_uuid")
                rep_id = rep_of_node.get(node_id)
                if rep_id is None:
                    continue
                stored_row = receipts.get(attempt_uuid)
                if stored_row is None and not self.repository.record_attempt_receipt(
                    conn, session_id=session_id, attempt_uuid=attempt_uuid,
                    node_id=node_id, correct=correct,
                ):
                    stored_row = self.repository.claimed_attempt(conn, session_id, attempt_uuid)
                if stored_row is not None:
                    _check_receipt(stored_row, node_id, correct, attempt_uuid)
                    continue
                receipts[attempt_uuid] = (node_id, correct)
                # The session lock is held for this entire batch. Fold every
                # attempt into that locked snapshot, then write it once.
                graded, _ = grade_attempt(
                    self.repository, conn, session, rep_id, node_id,
                    correct=correct, hinted=bool(item.get("hinted")), owner_user_id=session_owner,
                    answered_at=item.get("answered_at"),
                )
                if current:
                    session = graded
                written += 1

            moves_position = queue is not None or card_index is not None
            if state_applied and moves_position:
                if cleaned is not None:
                    session = replace(session, line_order=cleaned)
                if card_index is not None:
                    clamped = max(0, min(int(card_index), len(session.line_order)))
                    session = replace(session, current_index=clamped, current_node_id=pending)
                session = replace(session, updated_at=_utc_now())
            if current and written or state_applied and moves_position:
                self.repository.write_training_session(conn, session)
            self.sync_state_version = session.state_version
            # A lost response may retry an already committed state. Acknowledge
            # the matching view without writing it or forcing a resume. A stale
            # view with different queue/position still cannot acquire a new token.
            state_matches = (
                state_version is not None and state_version <= session.state_version
                and moves_position
                and session.current_node_id == pending
                and (cleaned is None or cleaned == session.line_order)
                and (card_index is None or int(card_index) == session.current_index)
            )
            self.sync_state_applied = current and (state_applied or state_matches)
        if written:
            self._progress_cache.clear()
        return written

    # ------------------------------------------------------------------- move

    def submit_move(
        self, session_id: str, played_uci: str, *, attempt: int = 1, hinted: bool = False
    ) -> SmartMoveResult:
        with self.repository.engine.begin() as conn:
            session = self.repository.lock_training_session(conn, session_id=session_id)
            if session is None:
                raise ValueError("training session not found")
            repertoire = self.repertoire(session.repertoire_id, conn=conn)
            if repertoire is None:
                raise ValueError("repertoire not found")
            context = self._context(session, repertoire, conn=conn)
            if context is None:
                raise ValueError("training session has no current prompt")
            session = context.session  # _context may have skipped stale cards
            card_rep = context.repertoire  # the card's own repertoire (mixed sessions)
            expected = context.expected
            move = expected.move
            correct = played_uci == move.uci
            other = None
            if not correct:
                pos_moves = _find_position_moves(
                    card_rep, {expected.training_position}, self._index_for(card_rep)
                )
                other = next(
                    (
                        node
                        for node in position_alternatives(
                            card_rep.root_node, context.path, expected, pos_moves=pos_moves
                        )
                        if node.move is not None and node.move.uci == played_uci
                    ),
                    None,
                )
            if other is not None:
                return SmartMoveResult(
                    correct=False,
                    attempt=attempt,
                    sr_written=False,
                    played_uci=played_uci,
                    expected_uci=move.uci,
                    expected_san=move.san,
                    card_completed=False,
                    session_completed=False,
                    requeued=False,
                    session=session,
                    progress=None,
                    next_prompt=self._prompt_from_context(context),
                    played_san=other.move.san,
                    fen_after_player=other.move.fen_after,
                    alternative=True,
                )

            progress: Optional[TrainingProgress] = None
            sr_written = attempt <= 1 and not context.card.retry
            if sr_written:
                session, progress = grade_attempt(
                    self.repository, conn, session, card_rep.id, expected.id,
                    correct=correct, hinted=hinted, owner_user_id=self._owner_or_raise(),
                )

            card_completed = False
            requeued = False
            if correct:
                if context.expected_target_index + 1 < len(context.targets):
                    session = replace(
                        session,
                        current_node_id=context.targets[context.expected_target_index + 1].id,
                        updated_at=_utc_now(),
                    )
                else:
                    card_completed = True
                    session = _next_card(session)
            else:
                session = replace(
                    session, current_node_id=expected.id, updated_at=_utc_now()
                )
                if attempt >= 2:
                    session, requeued = self._requeue_card(session, context.card)

            self.repository.write_training_session(conn, session)

            # Skipping any now-stale following cards is part of the same
            # locked session update, never a post-commit blind overwrite.
            next_context = self._context(session, repertoire, conn=conn)
            if next_context is not None:
                session = next_context.session

        if sr_written:
            self._progress_cache.clear()
        played_san = fen_after_player = None
        reply_uci = reply_san = fen_after_reply = None
        if correct:
            played_san = move.san
            fen_after_player = move.fen_after
            reply = self._reply_after(context.path, expected)
            if reply is not None and reply.move is not None:
                reply_uci = reply.move.uci
                reply_san = reply.move.san
                fen_after_reply = reply.move.fen_after

        next_prompt = (
            self._prompt_from_context(next_context) if next_context is not None else None
        )
        return SmartMoveResult(
            correct=correct,
            attempt=attempt,
            sr_written=sr_written,
            played_uci=played_uci,
            expected_uci=move.uci,
            expected_san=move.san,
            card_completed=card_completed,
            session_completed=next_prompt is None,
            requeued=requeued,
            session=session,
            progress=progress,
            next_prompt=next_prompt,
            played_san=played_san,
            fen_after_player=fen_after_player,
            reply_uci=reply_uci,
            reply_san=reply_san,
            fen_after_reply=fen_after_reply,
        )

    def _requeue_card(
        self, session: TrainingSession, card: TrainingCard
    ) -> tuple[TrainingSession, bool]:
        """After a second wrong attempt, schedule the card again a few
        positions ahead — unless an identical copy is already pending, so a
        stubborn miss queues one retry at a time instead of stacking up."""
        encoded = encode_card(card)
        if encoded in session.line_order[session.current_index + 1 :]:
            return session, False
        line_order = list(session.line_order)
        insert_at = min(session.current_index + REQUEUE_GAP, len(line_order))
        line_order.insert(insert_at, encoded)
        return replace(session, line_order=line_order, updated_at=_utc_now()), True

    def _reply_after(
        self, path: List[OpeningNode], expected: OpeningNode
    ) -> Optional[OpeningNode]:
        """The opponent move the client animates after a correct answer: the
        next node on the card's path, or — past the last target — the first
        enabled child, so even a card's final move gets its "it worked" beat."""
        for index, node in enumerate(path):
            if node.id == expected.id:
                if index + 1 < len(path):
                    return path[index + 1]
                break
        return next((c for c in expected.children if c.is_enabled), None)

    # ---------------------------------------------------------------- loaders

    def _load_repertoire_or_raise(self, repertoire_id: str) -> Repertoire:
        repertoire = self.repertoire(repertoire_id)
        if repertoire is None:
            raise ValueError("repertoire not found: {0}".format(repertoire_id))
        return repertoire

    def _load_session_or_raise(self, session_id: str) -> TrainingSession:
        session = self.repository.load_training_session(session_id)
        if session is None:
            raise ValueError("training session not found: {0}".format(session_id))
        return session

    def _owner_or_raise(self) -> str:
        if not self.owner_user_id:
            raise ValueError("training service requires an owner")
        return self.owner_user_id


def line_targets(
    path: List[OpeningNode], color, card: TrainingCard
) -> Optional[List[OpeningNode]]:
    """The card's targets as live nodes on its path, in path order; None when
    an edit in Build moved any of them off the line."""
    own = {node.id: node for node in own_move_nodes_on(path, color)}
    targets = [own.get(target_id) for target_id in card.target_ids]
    if any(node is None or node.move is None for node in targets):
        return None
    order = [next(i for i, node in enumerate(path) if node.id == t.id) for t in targets]
    return targets if order == sorted(order) else None


def _numbered_line(nodes: List[OpeningNode]) -> str:
    """Numbered SAN of a path ("1.e4 c6 2.d4", "5...exd4 6.Nxd4")."""
    parts: List[str] = []
    for node in nodes:
        move = node.move
        if move is None:
            continue
        fields = move.fen_before.split()
        number = fields[5] if len(fields) > 5 else "1"
        if len(fields) > 1 and fields[1] == "b":
            parts.append(move.san if parts else "{0}...{1}".format(number, move.san))
        else:
            parts.append("{0}.{1}".format(number, move.san))
    return " ".join(parts)
