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
from prepforge_chess.core.sr_config import STATE_REVIEW
from prepforge_chess.services.srs import is_mastered, is_weak, retrievability


# Mastery states, worst-to-best urgency order for the heatmap legend.
MASTERY_WEAK = "weak"          # failing, and asked now — most alarming (red)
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
# weak = tried twice and stability still under a day, or lapsed and relearning,
# and up for a review now: one that recovered is learning until its day comes;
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
    due = progress.due_at is not None and progress.due_at <= now
    if is_weak(progress) and (due or progress.due_at is None or progress.state != STATE_REVIEW):
        return MASTERY_WEAK
    if due:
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
    week (cumulative), those of the day after (``tomorrow``), and ``next``, the
    soonest review still ahead (None when none is scheduled). Train Home and the
    Result both read this."""
    tomorrow_end, week_end = day_end + timedelta(days=1), now + timedelta(days=7)
    out: Dict[str, Any] = {"now": 0, "today": 0, "tomorrow": 0, "week": 0, "next": None}
    for node in _unique_cards(root, color, seen):
        progress = progress_by_id.get(node.id)
        if progress is None or progress.attempts <= 0 or progress.due_at is None:
            continue
        due_at = progress.due_at
        out["now"] += due_at <= now
        out["today"] += due_at < day_end
        out["tomorrow"] += day_end <= due_at < tomorrow_end
        out["week"] += due_at <= week_end
        if due_at > now and (out["next"] is None or due_at < out["next"]):
            out["next"] = due_at
    return out


@dataclass(frozen=True)
class RepertoireHealth:
    """Each card is weak, due, learning, untrained or none of these. ``mastered``
    is about memory alone: a mastered move whose review came up is also ``due``."""
    trainable: int
    mastered: int
    weak: int
    due: int
    learning: int
    untrained: int

    def to_dict(self) -> Dict[str, int]:
        return asdict(self)


def compute_health(
    root: OpeningNode,
    color: Color,
    progress_by_id: Dict[str, TrainingProgress],
    *,
    now: Optional[datetime] = None,
    seen: Optional[set[str]] = None,
) -> RepertoireHealth:
    now = now or _now()
    counts = {state: 0 for state in MASTERY_STATES}
    mastered = 0
    for node in _unique_cards(root, color, seen):
        progress = progress_by_id.get(node.id)
        counts[node_mastery(progress, now=now)] += 1
        mastered += progress is not None and is_mastered(progress)
    return RepertoireHealth(
        trainable=sum(counts.values()),
        mastered=mastered,
        weak=counts[MASTERY_WEAK],
        due=counts[MASTERY_DUE],
        learning=counts[MASTERY_LEARNING],
        untrained=counts[MASTERY_UNTRAINED],
    )


def unmeasured_share(probabilities: Iterable[Optional[float]]) -> float:
    remaining, unknown = 1.0, 0
    for probability in probabilities:
        if probability is None:
            unknown += 1
        else:
            remaining -= probability
    return max(0.0, remaining) / unknown if unknown else 0.0


def _reachable_cards(rows, *, measured_only=False):
    """Per repertoire, each card at its most likely path: how often the path is
    reached and its memory. Scheduling considers only fully measured paths."""
    children = defaultdict(list)
    for rep, node, parent, card, probability, *memory in rows:
        children[parent].append((rep, node, card, probability, memory))
    for rep, root, *_ in children[None]:
        cards = {}
        stack = [(root, 1.0)]
        while stack:
            parent, reach = stack.pop()
            replies = children.get(parent)
            if not replies:
                continue
            share = unmeasured_share(r[3] for r in replies) if not measured_only and replies[0][2] is None else 1.0
            for _, node, card, probability, memory in replies:
                weight = reach
                if card is None:
                    if measured_only and probability is None:
                        continue
                    weight *= share if probability is None else probability
                elif card not in cards or cards[card][0] < weight:
                    cards[card] = (weight, *memory)
                stack.append((node, weight))
        yield rep, cards


def scheduling_reach(rows) -> dict[str, float]:
    """One memory per card. Duplicating a line never adds probability mass."""
    result = {}
    for _, cards in _reachable_cards(rows, measured_only=True):
        for card, (reach, *_) in cards.items():
            result[card] = max(result.get(card, 0.0), reach)
    return result


def recall_percentages(rows, now: datetime) -> dict[str, int]:
    """How much of what was learned is still remembered: one vote per practised
    position + move at its highest reachable path weight. A move never answered is
    new, not forgotten, and its own count says so."""
    scores = {}
    for rep, cards in _reachable_cards(rows):
        mass = remembered = 0.0
        for weight, state, stability, reviewed in cards.values():
            if state and stability and reviewed:
                mass += weight
                progress = TrainingProgress("", state=state, stability=stability, last_reviewed_at=reviewed)
                remembered += weight * retrievability(progress, now=now)
        scores[rep] = round(100 * remembered / mass) if mass else 0
    return scores
