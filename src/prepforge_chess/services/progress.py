"""Derive human-facing training signals from stored TrainingProgress.

The `training_progress` table records attempts, accuracy, the FSRS memory
state and a `due_at` timestamp per personal position and move. This module turns that into two
things the UI can show:

- a per-node *mastery* state (the Build/Train heatmap), and
- a per-repertoire *health* summary (Dashboard badge + Build header strip).

It is intentionally pure (no DB, no engine) so it is cheap to unit-test.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional

from prepforge_chess.core.models import Color, OpeningNode, TrainingProgress
from prepforge_chess.services.srs import is_mastered, is_weak, retrievability


# Mastery states, worst-to-best urgency order for the heatmap legend.
MASTERY_WEAK = "weak"          # currently failing — most alarming (red)
MASTERY_DUE = "due"            # spaced-repetition says review now (amber)
MASTERY_LEARNING = "learning"  # tried, not yet solid (neutral)
MASTERY_MASTERED = "mastered"  # solid (green)
MASTERY_UNTRAINED = "untrained"  # never attempted (grey)

MASTERY_STATES = (
    MASTERY_MASTERED,
    MASTERY_LEARNING,
    MASTERY_DUE,
    MASTERY_WEAK,
    MASTERY_UNTRAINED,
)

# A-01: ONE effective-mastery signal shared by display (heatmap / health) and
# scheduling (session plan), read from the FSRS memory state (services/srs.py):
# weak = tried twice and stability still under a day, or lapsed and relearning;
# mastered = in review with stability of three weeks or more.


def _now() -> datetime:
    return datetime.now(timezone.utc)



def node_mastery(progress: Optional[TrainingProgress], *, now: Optional[datetime] = None) -> str:
    """Classify a single trainable node's mastery from its progress row.

    The shared effective-mastery signal (A-01): the scheduler buckets and the
    UI labels both come from THIS function, so "mastered" and "weak" can never
    be shown for the same node at once."""
    if progress is None or progress.attempts <= 0:
        return MASTERY_UNTRAINED
    now = now or _now()
    if is_weak(progress):
        return MASTERY_WEAK
    if progress.due_at is not None and progress.due_at <= now:
        return MASTERY_DUE
    if is_mastered(progress):
        return MASTERY_MASTERED
    return MASTERY_LEARNING


def effective_children(node: OpeningNode) -> List[OpeningNode]:
    """The children reachable through ``node`` (A-02 effective-enabled rule).

    A disabled node makes its ENTIRE subtree unreachable: not trainable, not
    counted by health, not scheduled. Health and the scheduler share this rule
    (and this helper), so their trainable sets cannot drift apart in the
    "disabled ancestor / enabled descendant" boundary state.
    """
    return [child for child in node.children if child.is_enabled]


def walk_effective(root: OpeningNode) -> Iterable[OpeningNode]:
    """Preorder walk of the effective (reachable) tree: root plus everything
    under enabled children. Descends past a disabled node NOT at all."""
    stack = [root]
    while stack:
        node = stack.pop()
        yield node
        stack.extend(reversed(effective_children(node)))


def _is_trainable(node: OpeningNode, color: Color) -> bool:
    """A node the user actually drills: an own-side move on the effective
    (reachable) tree."""
    return (
        node.move is not None
        and node.move.side_to_move is color
        and node.is_enabled
    )


def mastery_map(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    *,
    now: Optional[datetime] = None,
) -> Dict[str, str]:
    """Mastery state for every trainable (own-side) node, keyed by node id."""
    now = now or _now()
    out: Dict[str, str] = {}
    for node in walk_effective(root):
        if _is_trainable(node, color):
            out[node.id] = node_mastery(progress_by_id.get(node.id), now=now)
    return out


def _unique_cards(root: OpeningNode, color: Color, seen: Optional[set[str]]) -> Iterable[OpeningNode]:
    keys = set() if seen is None else seen
    for node in walk_effective(root):
        if not _is_trainable(node, color):
            continue
        key = node.card_key
        if key is not None and key not in keys:
            keys.add(key)
            yield node


def due_forecast(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    *,
    now: Optional[datetime] = None,
    horizon_hours: int = 24,
    seen: Optional[set[str]] = None,
) -> int:
    """Trainable nodes that are not due yet but fall due within the next
    ``horizon_hours`` — the session-summary "X reviews land tomorrow" line."""
    now = now or _now()
    count = 0
    for node in _unique_cards(root, color, seen):
        progress = progress_by_id.get(node.id)
        if progress is None or progress.due_at is None:
            continue
        due_at = progress.due_at
        if now < due_at and (due_at - now).total_seconds() <= horizon_hours * 3600:
            count += 1
    return count


def due_outlook(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    *,
    now: datetime,
    day_end: datetime,
    seen: Optional[set[str]] = None,
) -> Dict[str, Any]:
    """Reviewed moves due by now, by the end of the player's day and within a
    week (cumulative) — Train Home's FSRS outlook — plus ``next``, the soonest
    review still ahead (None when none is scheduled)."""
    week_end = now + timedelta(days=7)
    out: Dict[str, Any] = {"now": 0, "today": 0, "week": 0, "next": None}
    for node in _unique_cards(root, color, seen):
        progress = progress_by_id.get(node.id)
        if progress is None or progress.attempts <= 0 or progress.due_at is None:
            continue
        due_at = progress.due_at
        out["now"] += due_at <= now
        out["today"] += due_at <= day_end
        out["week"] += due_at <= week_end
        if due_at > now and (out["next"] is None or due_at < out["next"]):
            out["next"] = due_at
    return out


@dataclass(frozen=True)
class RepertoireHealth:
    trainable: int
    mastered: int
    weak: int
    due: int
    learning: int
    untrained: int
    mastery_pct: int
    shallow_lines: int

    def to_dict(self) -> Dict[str, int]:
        return asdict(self)


def _count_shallow_lines(root: OpeningNode, color: Color) -> int:
    """Leaf lines with fewer than two own-side prepared moves — i.e. branches
    that peter out too early to be real preparation."""
    shallow = 0

    def visit(node: OpeningNode, own_moves: int) -> None:
        nonlocal shallow
        enabled = [c for c in node.children if c.is_enabled]
        own = own_moves + (1 if _is_trainable(node, color) else 0)
        if not enabled:
            if own < 2:
                shallow += 1
            return
        for child in enabled:
            visit(child, own)

    for child in (c for c in root.children if c.is_enabled):
        visit(child, 0)
    return shallow


def compute_health(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    *,
    now: Optional[datetime] = None,
    states: Optional[Dict[str, str]] = None,
    seen: Optional[set[str]] = None,
) -> RepertoireHealth:
    now = now or _now()
    counts = {state: 0 for state in MASTERY_STATES}
    for node in _unique_cards(root, color, seen):
        state = states[node.id] if states is not None else node_mastery(progress_by_id.get(node.id), now=now)
        counts[state] += 1
    trainable = sum(counts.values())
    mastery_pct = round(counts[MASTERY_MASTERED] / trainable * 100) if trainable else 0
    return RepertoireHealth(
        trainable=trainable,
        mastered=counts[MASTERY_MASTERED],
        weak=counts[MASTERY_WEAK],
        due=counts[MASTERY_DUE],
        learning=counts[MASTERY_LEARNING],
        untrained=counts[MASTERY_UNTRAINED],
        mastery_pct=mastery_pct,
        shallow_lines=_count_shallow_lines(root, color),
    )


def unmeasured_share(probabilities: Iterable[Optional[float]]) -> float:
    remaining, unknown = 1.0, 0
    for probability in probabilities:
        if probability is None:
            unknown += 1
        else:
            remaining -= probability
    return max(0.0, remaining) / unknown if unknown else 0.0


def _reachable_cards(rows):
    """Per repertoire, each card at its most likely path: how often the path is
    reached, whether every opponent reply on it is measured, and its memory."""
    children = defaultdict(list)
    for rep, node, parent, card, probability, state, stability, reviewed in rows:
        children[parent].append((rep, node, card, probability, state, stability, reviewed))
    for rep, root, *_ in children[None]:
        cards = {}
        stack = [(root, 1.0, True)]
        while stack:
            parent, reach, measured = stack.pop()
            replies = children.get(parent)
            if not replies:
                continue
            share = unmeasured_share(r[3] for r in replies) if replies[0][2] is None else 1.0
            for _, node, card, probability, state, stability, reviewed in replies:
                weight, known = reach, measured
                if card is None:
                    weight *= share if probability is None else probability
                    known = measured and probability is not None
                elif card not in cards or cards[card][0] < weight:
                    cards[card] = (weight, known, state, stability, reviewed)
                stack.append((node, weight, known))
        yield rep, cards


def measured_reach(rows) -> dict[tuple[str, str], float]:
    """(repertoire, card) -> how often games reach it, where Maia measured
    every opponent reply on the way. An even split is a guess, not a measure."""
    return {(rep, card): reach for rep, cards in _reachable_cards(rows)
            for card, (reach, measured, *_) in cards.items() if measured}


def recall_percentages(rows, now: datetime) -> dict[str, int]:
    """One vote per position + move at its highest reachable path weight."""
    scores = {}
    for rep, cards in _reachable_cards(rows):
        mass = remembered = 0.0
        for weight, _, state, stability, reviewed in cards.values():
            mass += weight
            if state and stability and reviewed:
                progress = TrainingProgress("", state=state, stability=stability, last_reviewed_at=reviewed)
                remembered += weight * retrievability(progress, now=now)
        scores[rep] = round(100 * remembered / mass) if mass else 0
    return scores
