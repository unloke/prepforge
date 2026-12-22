"""Smart-queue scheduler: which moves a session drills, and in what order.

FSRS schedules each position and own move once; a session groups the chosen
moves into *lines* (Chessable MoveTrainer / Listudy style). A card walks one
path from move 1: own moves that are not due are auto-played, only the card's
targets are prompted and graded. Each card carries a ``kind`` saying why it
was scheduled, so the UI can show the queue's composition and teach new moves:

- ``weak``   — missed recently and not yet stable again; leads the session but is
               capped at ``WEAK_SHARE`` of it so urgent material never starves
               due/new review (leftover weak tops the session off when the other
               pools run dry).
- ``due``    — FSRS says review now.
- ``new``    — never attempted; introduced by reach, then depth. ``new_cap`` per
               session while there is review work; a session with nothing to
               review fills up with new moves, as long as fewer than
               ``MAX_UNSETTLED`` moves are unsettled: in Learning, or recalled for
               the first time today beside one that is.
- ``polish`` — learning/mastered material used to top a session up. A move
               reviewed within the last day is left out: FSRS gains nothing from
               a second same-day success, so it only fills a session that would
               otherwise be empty.

Urgency chooses the targets; the selected lines follow repertoire and tree
DFS order so sibling branches come back to back. Like ``services/progress.py``
this module is pure (no DB, no engine): tree + stored ``TrainingProgress`` in,
a ``SessionPlan`` out. Sessions are small (~12 targets) so training has a
beginning and an end. Cards are stored as ``kind:repertoire_id:t1,t2,…``
strings in ``TrainingSession.line_order``.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Dict, FrozenSet, Iterable, List, Optional, Sequence, Set, Tuple

from prepforge_chess.core.models import Color, OpeningNode, TrainingProgress
from prepforge_chess.core.sr_config import STATE_LEARNING, STATE_RELEARNING
from prepforge_chess.services.progress import (
    MASTERY_DUE,
    MASTERY_UNTRAINED,
    MASTERY_WEAK,
    effective_children,
    node_mastery,
    unmeasured_share,
)
from prepforge_chess.services.srs import is_flagged_miss, retrievability

CARD_WEAK = "weak"
CARD_DUE = "due"
CARD_NEW = "new"
CARD_POLISH = "polish"
CARD_KINDS = (
    {"key": CARD_WEAK, "label": "Weak spot", "title": "Missed recently"},
    {"key": CARD_DUE, "label": "Due review", "title": "Spaced repetition says now"},
    {"key": CARD_NEW, "label": "New move", "title": "Shown once, then tested"},
    {"key": CARD_POLISH, "label": "Polish", "title": "Kept warm with an occasional rep"},
)

# Lower number = more urgent; a merged card takes the most urgent kind.
_KIND_PRIORITY = {kind["key"]: index for index, kind in enumerate(CARD_KINDS)}

DEFAULT_SESSION_SIZE = 12
DEFAULT_NEW_CAP = 4
DEFAULT_MAX_TARGETS_PER_CARD = 4
# Cards in Learning or within 24h of their first review are the next sessions'
# work. A session with no review work may introduce new moves beyond ``new_cap``
# only while fewer than this many are pending, so the next session is at most
# one session of retests.
MAX_UNSETTLED = DEFAULT_SESSION_SIZE
# Weak cards are the most urgent but not the whole story: without a cap, a pile of
# weak targets (e.g. after a rushed first pass over an imported repertoire) can fill
# every session forever, and due/new material never reaches the queue. Weak may claim
# at most this fraction of a normally-sized session up front; whatever it leaves is
# filled due → new → polish, and any leftover weak targets top the session off only
# when the other pools run dry.
WEAK_SHARE = 0.6

_FAR_FUTURE = datetime.max.replace(tzinfo=timezone.utc)
# A polish review this soon after the last one leaves the FSRS state as it was.
_POLISH_REST = timedelta(days=1)


def _rested(progress: Optional[TrainingProgress], now: datetime) -> bool:
    return (
        progress is None
        or progress.last_reviewed_at is None
        or now - progress.last_reviewed_at >= _POLISH_REST
    )


@dataclass(frozen=True)
class TrainingCard:
    """One line of work: the graded own moves on a single root-to-node path,
    in path order. The session plays the line from move 1; own moves on it
    that are not targets are auto-played."""
    kind: str
    repertoire_id: str
    target_ids: Tuple[str, ...]
    # A missed move brought back in the same session: it re-tests, never grades.
    retry: bool = False

    @property
    def first_target_id(self) -> str:
        return self.target_ids[0]

    @property
    def last_target_id(self) -> str:
        return self.target_ids[-1]


@dataclass(frozen=True)
class SessionPlan:
    cards: List[TrainingCard]
    # kind -> card count, plus "cards", "targets" and "new_targets" totals (for
    # the queue composition strip: "3 weak · 4 due · 3 new").
    counts: Dict[str, int]
    # Targets that open the session: explicit practice, then flagged misses.
    leading: FrozenSet[str] = frozenset()


_RETRY = "retry"


def encode_card(card: TrainingCard) -> str:
    raw = "{0}:{1}:{2}".format(card.kind, card.repertoire_id, ",".join(card.target_ids))
    return raw + ":" + _RETRY if card.retry else raw


def decode_card(raw: object) -> Optional[TrainingCard]:
    """Parse ``kind:repertoire:t1,t2,…[:retry]``; return None for malformed values."""
    if not isinstance(raw, str):
        return None
    parts = raw.split(":")
    retry = len(parts) == 4 and parts[3] == _RETRY
    if len(parts) != 3 + retry or parts[0] not in _KIND_PRIORITY or not parts[1]:
        return None
    targets = tuple(parts[2].split(","))
    if not all(targets):
        return None
    return TrainingCard(parts[0], parts[1], targets, retry)


def card_counts(cards: Iterable[Optional[TrainingCard]]) -> Dict[str, int]:
    counts = {CARD_WEAK: 0, CARD_DUE: 0, CARD_NEW: 0, CARD_POLISH: 0, "cards": 0}
    for card in cards:
        if card is None:
            continue
        counts[card.kind] += 1
        counts["cards"] += 1
    return counts


# --------------------------------------------------------------------------
# Tree helpers shared by both trainers and the exporter (root-exclusive paths).


def index_nodes(root: OpeningNode) -> Dict[str, OpeningNode]:
    """Map every node id in the tree to its node, in one pass. Built once per
    repertoire load and reused for O(1) lookups and parent-walk paths, so the
    hot read paths (resume checks, per-card bundle) never re-DFS the whole tree."""
    return {node.id: node for node in root.walk()}


def sibling_moves(
    root: OpeningNode, path: List[OpeningNode], node: OpeningNode
) -> List[OpeningNode]:
    """Other enabled moves the repertoire keeps at ``node``'s position (its
    siblings). Playing one is in the repertoire, just not the move being drilled."""
    pos = next((i for i, p in enumerate(path) if p.id == node.id), None)
    if pos is None:
        return []
    parent = path[pos - 1] if pos > 0 else root
    return [c for c in parent.children if c.id != node.id and c.is_enabled and c.move is not None]


def position_alternatives(
    root: OpeningNode,
    path: List[OpeningNode],
    node: OpeningNode,
    *,
    pos_moves: Optional[Dict[str, List[OpeningNode]]] = None,
) -> List[OpeningNode]:
    """Enabled moves the repertoire keeps at ``node``'s position: direct siblings
    plus any transposed enabled moves sharing the same 4-field position key."""
    out: List[OpeningNode] = []
    seen_uci: Set[str] = {node.move.uci} if node.move is not None else set()
    for alt in sibling_moves(root, path, node):
        if alt.move is not None and alt.move.uci not in seen_uci:
            seen_uci.add(alt.move.uci)
            out.append(alt)
    if pos_moves is not None and node.move is not None and node.move.fen_before:
        for alt in pos_moves.get(node.training_position, ()):
            if alt.id != node.id and alt.move is not None and alt.move.uci not in seen_uci:
                seen_uci.add(alt.move.uci)
                out.append(alt)
    return out


def _weak_is_urgent(progress: Optional[TrainingProgress], eval_now: datetime) -> bool:
    """Respect FSRS spacing: a recovered weak card in Review waits until due_at."""
    return (
        progress is None
        or progress.state in (STATE_LEARNING, STATE_RELEARNING)
        or progress.due_at is None
        or progress.due_at <= eval_now
    )


def path_to_node(
    root: OpeningNode,
    node_id: str,
    *,
    index: Optional[Dict[str, OpeningNode]] = None,
) -> List[OpeningNode]:
    """Nodes from the first move down to ``node_id`` inclusive (root excluded).
    Raises ``ValueError`` when the node is not in the tree.

    With a prebuilt ``index``, follow parent pointers in O(depth). A one-off
    lookup stops at the first match without indexing the whole tree."""
    if root.id == node_id:
        return []
    if index is None:
        return _find_path(root, node_id)
    chain: List[OpeningNode] = []
    cur: Optional[OpeningNode] = index.get(node_id)
    while cur is not None and cur.id != root.id:
        chain.append(cur)
        cur = index.get(cur.parent_id) if cur.parent_id else None
    if cur is None:
        raise ValueError("opening node not found: {0}".format(node_id))
    chain.reverse()
    return chain


def _find_path(root: OpeningNode, node_id: str) -> List[OpeningNode]:
    chain: List[OpeningNode] = []
    branches = [iter(root.children)]
    while branches:
        node = next(branches[-1], None)
        if node is None:
            branches.pop()
            if chain:
                chain.pop()
        elif node.id == node_id:
            return [*chain, node]
        elif node.children:
            chain.append(node)
            branches.append(iter(node.children))
    raise ValueError("opening node not found: {0}".format(node_id))


def target_run_in(
    path: List[OpeningNode], targets: List[OpeningNode], index: int
) -> List[OpeningNode]:
    """Moves auto-played before a target's prompt: from move 1 for the line's
    first target, else from after the previous target's reply. Own moves that
    are not due play themselves here instead of being asked."""
    pos = next(i for i, node in enumerate(path) if node.id == targets[index].id)
    start = 0
    if index > 0:
        start = next(i for i, node in enumerate(path) if node.id == targets[index - 1].id) + 2
    return [node for node in path[start:pos] if node.move is not None]


def own_move_nodes_on(path: Sequence[OpeningNode], color: Color) -> List[OpeningNode]:
    return [
        node
        for node in path
        if node.move is not None and node.move.side_to_move is color and node.is_enabled
    ]


@dataclass(frozen=True)
class _Candidate:
    node: OpeningNode
    order: int  # preorder position, for stable tie-breaks and ancestor-first merging
    ply: int
    prev_own_id: Optional[str]  # the previous own move on this node's path
    reach: float


def _collect_candidates(
    root: OpeningNode, color: Color, branch_node_id: str | None = None,
) -> List[_Candidate]:
    """Every trainable own-move node reachable through enabled children, in
    preorder. Each node appears exactly once no matter how many leaf lines
    share it — that is the whole point of card-based training.

    A-02: the descent shares ``progress.effective_children`` with the health
    walk — a disabled node makes its whole subtree unreachable for BOTH, so
    the scheduler's candidate set always equals health's trainable set."""
    out: List[_Candidate] = []

    def visit(
        node: OpeningNode, prev_own_id: Optional[str], reach: float, in_branch: bool,
    ) -> None:
        children = effective_children(node)
        # A manual or imported reply competes with its siblings. Keep measured
        # probabilities and divide the remaining mass among unknown replies.
        unknown_share = (unmeasured_share(c.maia_probability for c in children)
                         if node.side_to_move is not color else 0.0)
        for child in children:
            probability = child.maia_probability
            child_in_branch = in_branch or child.id == branch_node_id
            trainable = child.move is not None and child.move.side_to_move is color
            child_reach = reach
            if not trainable:
                child_reach *= unknown_share if probability is None else max(0.0, min(1.0, probability))
            if trainable and child_in_branch:
                out.append(
                    _Candidate(
                        node=child,
                        order=len(out),
                        ply=child.move.ply if child.move is not None else 0,
                        prev_own_id=prev_own_id,
                        reach=child_reach,
                    )
                )
            if child.children:
                visit(child, child.id if trainable else prev_own_id, child_reach, child_in_branch)

    visit(root, None, 1.0, branch_node_id is None or branch_node_id == root.id)
    return out


# --------------------------------------------------------------------------
# Plan building


def build_session_plan(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    *,
    session_size: Optional[int] = None,
    new_cap: int = DEFAULT_NEW_CAP,
    max_targets_per_card: int = DEFAULT_MAX_TARGETS_PER_CARD,
    now: Optional[datetime] = None,
    target_node_ids: Optional[Sequence[str]] = None,
    only_target_nodes: bool = False,
    branch_node_id: str | None = None,
) -> SessionPlan:
    """Plan a session over one repertoire, optionally led by (or limited to)
    explicit practice targets or one branch."""
    candidates = _collect_candidates(root, color, branch_node_id)
    requested = set(target_node_ids or [])
    if branch_node_id is not None:
        if requested or only_target_nodes:
            raise ValueError("practice targets cannot be combined with a branch")
        if not candidates:
            raise ValueError("branch has no trainable moves")
        requested = {candidate.node.id for candidate in candidates}
        only_target_nodes = True
    candidate_ids = {c.node.id for c in candidates}
    if requested - candidate_ids:
        raise ValueError("practice targets must be enabled own moves in this repertoire")
    if only_target_nodes:
        if not requested:
            raise ValueError("a missed-move drill requires practice targets")
        session_size = len(requested)
    return _plan_session(
        [(root.repertoire_id, candidates, progress_by_id)],
        session_size=session_size, new_cap=new_cap, max_targets_per_card=max_targets_per_card,
        now=now, requested=requested, only_target_nodes=only_target_nodes,
    )


def build_mixed_session_plan(
    reps: Sequence[Tuple[OpeningNode, Color, Dict[str, TrainingProgress]]],
    *,
    session_size: Optional[int] = None,
    new_cap: int = DEFAULT_NEW_CAP,
    max_targets_per_card: int = DEFAULT_MAX_TARGETS_PER_CARD,
    now: Optional[datetime] = None,
    target_node_ids: Optional[Sequence[str]] = None,
) -> SessionPlan:
    """Plan one mixed session across multiple repertoires by global urgency, so
    an up-to-date repertoire never steals urgent slots with un-due polish cards."""
    groups = [(root.repertoire_id, _collect_candidates(root, color), progress) for root, color, progress in reps]
    requested = set(target_node_ids or ())
    if target_node_ids is not None:
        if not requested:
            raise ValueError("a missed-move drill requires practice targets")
        if requested - {cand.node.id for _, candidates, _ in groups for cand in candidates}:
            raise ValueError("practice targets must be enabled own moves in active repertoires")
        session_size = len(requested)
    return _plan_session(
        groups, session_size=session_size, new_cap=new_cap, max_targets_per_card=max_targets_per_card,
        now=now, requested=requested, only_target_nodes=bool(requested),
    )


def _plan_session(
    reps: Sequence[Tuple[str, List[_Candidate], Dict[str, TrainingProgress]]],
    *,
    session_size: Optional[int],
    new_cap: int,
    max_targets_per_card: int,
    now: Optional[datetime],
    requested: Set[str] = frozenset(),
    only_target_nodes: bool = False,
) -> SessionPlan:
    """The one selection rule behind every smart session: pick targets by
    urgency across ``reps`` (repertoire id, candidates, progress), then serve
    each repertoire's lines together in tree order."""
    eval_now = now or datetime.now(timezone.utc)
    reps = [rep for rep in reps if rep[1]]
    if not reps:
        return SessionPlan(cards=[], counts=card_counts([]))
    # Pool items are (repertoire id, candidate, repertoire position).
    Item = Tuple[str, _Candidate, int]
    progress_of: Dict[str, Optional[TrainingProgress]] = {}
    weak: List[Item] = []
    due: List[Item] = []
    new: List[Item] = []
    polish: List[Item] = []
    flagged: Set[str] = set()
    # Keep the actual node for grading and playback. Prefer explicit targets,
    # then the most likely, shortest route to the shared card.
    representatives = {}
    for rep_idx, (rep_id, cands, progress_by_id) in enumerate(reps):
        for cand in cands:
            if only_target_nodes and cand.node.id not in requested:
                continue
            prog = progress_by_id.get(cand.node.id)
            rank = (cand.node.id in requested, cand.reach, -cand.ply)
            prior = representatives.get(cand.node.card_key)
            if prior is None or rank > prior[0]:
                representatives[cand.node.card_key] = (rank, rep_id, cand, rep_idx, prog)
    for _, rep_id, cand, rep_idx, prog in representatives.values():
        progress_of[cand.node.id] = prog
        if is_flagged_miss(prog):
            flagged.add(cand.node.id)
        # Classify mastery only for the candidates a session can schedule.
        state = node_mastery(prog, now=eval_now)
        item = (rep_id, cand, rep_idx)
        if state == MASTERY_WEAK:
            (weak if _weak_is_urgent(prog, eval_now) else polish).append(item)
        elif state == MASTERY_DUE:
            due.append(item)
        elif state == MASTERY_UNTRAINED:
            new.append(item)
        else:
            polish.append(item)
    flagged -= requested

    def due_key(item: Item) -> Tuple[datetime, int, int]:
        prog = progress_of[item[1].node.id]
        due_at = prog.due_at if prog is not None and prog.due_at else _FAR_FUTURE
        return (due_at, item[1].order, item[2])

    def weak_key(item: Item) -> Tuple[float, int, int, int]:
        """Weak ordering: the move FSRS thinks is most forgotten leads."""
        prog = progress_of[item[1].node.id]
        return (retrievability(prog, now=eval_now), -(prog.attempts if prog else 0), item[1].order, item[2])

    backlog = len(weak) + len(due)
    if session_size is None:
        session_size = max(DEFAULT_SESSION_SIZE, min(30, backlog))

    def risk(item: Item) -> float:
        cand = item[1]
        return cand.reach * (1 - retrievability(progress_of[cand.node.id], now=eval_now))

    weak.sort(key=weak_key)
    due.sort(key=due_key)
    if backlog > session_size and not only_target_nodes:
        due.sort(key=risk, reverse=True)
        weak.sort(key=risk, reverse=True)
    new.sort(key=lambda it: (-it[1].reach, it[1].ply, it[1].order, it[2]))
    polish.sort(key=due_key)  # soonest-due first: closest to slipping
    pools = ((weak, CARD_WEAK), (due, CARD_DUE), (new, CARD_NEW), (polish, CARD_POLISH))

    selected: Dict[str, Dict[str, str]] = {rep_id: {} for rep_id, _, _ in reps}
    selected_ids: Set[str] = set()

    def take(pool: List[Item], kind: str, limit: Optional[int] = None) -> None:
        room = session_size - len(selected_ids)
        if limit is not None:
            room = min(room, limit)
        # Skip candidates this or an earlier pass already selected: the weak
        # top-off re-uses the same (sorted) pool, so it must pick up the
        # REMAINDER, not re-take the head.
        for rep_id, cand, _ in pool:
            if room <= 0:
                break
            if cand.node.id in selected_ids:
                continue
            selected_ids.add(cand.node.id)
            selected[rep_id][cand.node.id] = kind
            room -= 1

    # Urgency with variety: weak leads but may claim at most 60% of the session up
    # front (WEAK_SHARE). The remaining capacity is allocated in order due → new
    # (<= new_cap) → polish, and only when those pools run dry do the leftover weak
    # targets top the session off — weak material is still the best available thing
    # to drill, it just doesn't get to monopolise the queue.
    # Explicit practice reserves at most half the queue, keeping room for
    # ordinary weak/due review. Reuse mastery kinds so grading stays unchanged.
    # Misses recorded outside a session (games, Analyze) come right after, inside
    # the same budget, so "this move leads your next session" stays true.
    target_budget = session_size if only_target_nodes else max(1, session_size // 2)
    for lead in (requested, flagged):
        for pool, kind in pools:
            take([it for it in pool if it[1].node.id in lead], kind,
                 limit=max(0, target_budget - len(selected_ids)))
    leading = frozenset(node_id for node_id in requested | flagged if node_id in selected_ids)
    targeted_new = sum(kind == CARD_NEW for kinds in selected.values() for kind in kinds.values())
    weak_share = max(1, int((session_size - len(selected_ids)) * WEAK_SHARE))
    take(weak, CARD_WEAK, limit=weak_share)
    take(due, CARD_DUE)
    unsettled = _unsettled(progress_of.values(), eval_now)
    take(new, CARD_NEW, limit=_new_limit(new_cap, len(selected_ids) > targeted_new, unsettled) - targeted_new)
    take([it for it in polish if _rested(progress_of[it[1].node.id], eval_now)], CARD_POLISH)
    take(weak, CARD_WEAK)  # top off with leftover weak when nothing else remains
    if not selected_ids:
        take(polish, CARD_POLISH)  # all reviewed today: still a session to practise

    plans = []
    for rep_id, cands, _ in reps:
        if not selected[rep_id]:
            continue
        order = {c.node.id: c.order for c in cands}
        # A session of nothing but its targets (a branch, a rehearsal) has no
        # lead to set apart: its moves group into lines like any others.
        own_card = frozenset() if only_target_nodes else leading
        cards = _group_into_lines(cands, selected[rep_id], max_targets_per_card, rep_id, own_card)
        plans.append((rep_id, SessionPlan(cards=cards, counts=card_counts(cards), leading=leading), order))
    return mix_plans(plans, requested)


def _unsettled(progress: Iterable[TrainingProgress], now: datetime) -> int:
    """Moves still waiting to settle: those in Learning, plus today's first
    recalls while any of those is in Learning. A batch recalled cleanly the
    first time has settled, so the next session teaches the next batch instead
    of re-drilling it the same day; one that went wrong holds new moves back."""
    learning = fresh = 0
    for prog in progress:
        if prog is None or not prog.attempts:
            continue
        if prog.state == STATE_LEARNING:
            learning += 1
        elif prog.attempts == 1 and not _rested(prog, now):
            fresh += 1
    return learning + fresh if learning else 0


def _new_limit(new_cap: int, has_review: bool, unsettled: int) -> int:
    """How many new moves a session may introduce: ``new_cap`` beside review
    work; with nothing to review, as many as keep unsettled cards under
    ``MAX_UNSETTLED``. A cap of 0 stays 0."""
    if has_review or not new_cap:
        return new_cap
    return max(0, MAX_UNSETTLED - unsettled)


def _lead_rank(card: TrainingCard, requested: Set[str], leading: FrozenSet[str]) -> int:
    first = card.first_target_id
    return 0 if first in requested else 1 if first in leading else 2


def flagged_miss_cards(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    queued: Set[str],
    *,
    now: Optional[datetime] = None,
) -> List[TrainingCard]:
    """One card per recorded miss that ``queued`` lacks, in tree order: what a
    resumed session adds so a miss flagged after it was planned still comes next."""
    flagged = {node_id for node_id, p in progress_by_id.items() if is_flagged_miss(p)} - queued
    if not flagged:
        return []
    eval_now = now or datetime.now(timezone.utc)
    kinds = {MASTERY_WEAK: CARD_WEAK, MASTERY_UNTRAINED: CARD_NEW}
    return [
        TrainingCard(
            kinds.get(node_mastery(progress_by_id[cand.node.id], now=eval_now), CARD_DUE),
            root.repertoire_id,
            (cand.node.id,),
        )
        for cand in _collect_candidates(root, color)
        if cand.node.id in flagged
    ]


@dataclass
class _LineDraft:
    kind: str
    target_ids: List[str]


def _group_into_lines(
    candidates: List[_Candidate],
    selected_kind: Dict[str, str],
    max_targets_per_card: int,
    repertoire_id: str,
    requested: Set[str] = frozenset(),
) -> List[TrainingCard]:
    """Group the selected own moves into lines (Chessable/Listudy style).

    A selected move joins the line ending at its nearest selected own-move
    ancestor, so one card walks one path from move 1 and prompts only its
    targets; the unselected own moves between them are auto-played.
    Candidates arrive in preorder, so the first branch under an ancestor
    extends its line and each sibling branch starts its own (it replays the
    shared prefix). New moves group only with new moves (a new line is taught
    in one pass), reviews with reviews; a leading target opens its own card.
    """
    by_id = {cand.node.id: cand for cand in candidates}
    drafts: List[_LineDraft] = []
    draft_by_tail: Dict[str, _LineDraft] = {}
    for cand in candidates:
        kind = selected_kind.get(cand.node.id)
        if kind is None:
            continue
        ancestor = cand.prev_own_id
        while ancestor is not None and ancestor not in selected_kind:
            parent = by_id.get(ancestor)
            ancestor = parent.prev_own_id if parent is not None else None
        draft = draft_by_tail.get(ancestor) if ancestor is not None else None
        if (
            draft is not None
            and cand.node.id not in requested
            and (kind == CARD_NEW) == (draft.kind == CARD_NEW)
            and len(draft.target_ids) < max_targets_per_card
        ):
            del draft_by_tail[ancestor]
            draft.target_ids.append(cand.node.id)
            if _KIND_PRIORITY[kind] < _KIND_PRIORITY[draft.kind]:
                draft.kind = kind
        else:
            draft = _LineDraft(kind=kind, target_ids=[cand.node.id])
            drafts.append(draft)
        draft_by_tail[cand.node.id] = draft
    return [
        TrainingCard(kind=d.kind, repertoire_id=repertoire_id, target_ids=tuple(d.target_ids))
        for d in drafts
    ]


# Session bands: weak lines lead, then reviews (due and polish), then new lines.
_BAND = {CARD_WEAK: 0, CARD_DUE: 1, CARD_POLISH: 1, CARD_NEW: 2}


def order_lines(
    cards: Sequence[TrainingCard],
    preorder: Dict[str, int],
    repertoire_rank: Optional[Dict[str, int]] = None,
) -> List[TrainingCard]:
    """Serve the selected material in repertoire/tree order. Urgency already
    chose which targets enter the session; it must not split related lines
    into separate bands that replay the same opening later in the session."""
    rank = repertoire_rank or {}
    return sorted(
        cards,
        key=lambda card: (
            rank.get(card.repertoire_id, 0),
            preorder.get(card.first_target_id, 0),
            _BAND[card.kind],
        ),
    )


# --------------------------------------------------------------------------
# Mixed sessions: one queue over several repertoires.


def mix_plans(
    plans: Sequence[Tuple[str, SessionPlan, Dict[str, int]]],
    requested: Set[str] = frozenset(),
) -> SessionPlan:
    """Merge per-repertoire plans into one queue: each repertoire's lines
    stay together in tree order, and the repertoire with
    the most urgent head goes first. Explicit practice (``requested``) opens
    the session, then the other leading targets."""
    cards: List[TrainingCard] = []
    preorder: Dict[str, int] = {}
    heads = []
    for repertoire_id, plan, order in plans:
        if not plan.cards:
            continue
        cards.extend(plan.cards)
        preorder.update(order)
        heads.append((min(_BAND[card.kind] for card in plan.cards), len(heads), repertoire_id))
    rank = {repertoire_id: index for index, (_, _, repertoire_id) in enumerate(sorted(heads))}
    leading = frozenset().union(*(plan.leading for _, plan, _ in plans))
    ordered = order_lines(cards, preorder, rank)
    ordered.sort(key=lambda card: _lead_rank(card, requested, leading))
    return SessionPlan(cards=ordered, counts=_plan_counts(ordered), leading=leading)


def _plan_counts(cards: List[TrainingCard]) -> Dict[str, int]:
    counts = card_counts(cards)
    counts["targets"] = sum(len(card.target_ids) for card in cards)
    counts["new_targets"] = sum(len(card.target_ids) for card in cards if card.kind == CARD_NEW)
    return counts


def preorder_index(root: OpeningNode, color: Color) -> Dict[str, int]:
    """Own-move node id -> DFS preorder position (the order lines are served)."""
    return {cand.node.id: cand.order for cand in _collect_candidates(root, color)}
