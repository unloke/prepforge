"""Smart-queue card scheduler (Train v2 Phase 1): pure planning tests.

Tree shape used throughout (White repertoire, two opening families):

    root ── e4(W) ── e5(B) ── Nf3(W) ── Nc6(B) ── Bb5(W)
        └── d4(W) ── d5(B) ── c4(W)

Own (trainable) nodes: e4, Nf3, Bb5, d4, c4.
"""
from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone

from build_edit import add_move
import pytest

from prepforge_chess.core.models import Color, TrainingProgress
from prepforge_chess.services.opening_builder import CreateRepertoireRequest, OpeningBuilderService
from prepforge_chess.services import scheduler
from prepforge_chess.services.scheduler import (
    CARD_DUE,
    CARD_NEW,
    CARD_POLISH,
    CARD_WEAK,
    build_mixed_session_plan,
    TrainingCard,
    build_session_plan,
    decode_card,
    encode_card,
    mix_plans,
    preorder_index,
)
from prepforge_chess.services.srs import Rating, review
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository


NOW = datetime(2026, 6, 11, 12, 0, 0, tzinfo=timezone.utc)
PAST = NOW - timedelta(hours=2)
FUTURE = NOW + timedelta(days=5)


def _repository():
    connection = connect_database()
    apply_schema(connection)
    return WorkspaceRepository(connection)


def _build_tree():
    """Returns (repertoire, ids) where ids maps san-ish names to node ids."""
    repository = _repository()
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Scheduler", color=Color.WHITE)
    )
    ids = {}
    e4 = add_move(builder, repertoire.id, repertoire.root_node.id, "e2e4", is_user_prepared_move=True)
    e5 = add_move(builder, repertoire.id, e4.id, "e7e5")
    nf3 = add_move(builder, repertoire.id, e5.id, "g1f3", is_user_prepared_move=True)
    nc6 = add_move(builder, repertoire.id, nf3.id, "b8c6")
    bb5 = add_move(builder, repertoire.id, nc6.id, "f1b5", is_user_prepared_move=True)
    d4 = add_move(builder, repertoire.id, repertoire.root_node.id, "d2d4", is_user_prepared_move=True)
    d5 = add_move(builder, repertoire.id, d4.id, "d7d5")
    c4 = add_move(builder, repertoire.id, d5.id, "c2c4", is_user_prepared_move=True)
    ids.update(e4=e4.id, e5=e5.id, nf3=nf3.id, nc6=nc6.id, bb5=bb5.id, d4=d4.id, d5=d5.id, c4=c4.id)
    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    return loaded, ids


def _build_wide_tree():
    """A bigger three-family tree for the crowded-pool policy test: enough own
    (White trainable) nodes that weak, due, and new pools can ALL exceed their
    policy shares at the same time.

        root ── e4(W) ── e5(B) ── Nf3(W) ── Nc6(B) ── Bb5(W) ── a6(B) ── Ba4(W)
            └── d4(W) ── d5(B) ── c4(W)  ── dxc4(B) ── e3(W)  ── b5(B) ── a4(W)
            └── g3(W) ── g6(B) ── Bg2(W) ── Nf6(B) ── d3(W)  ── d6(B) ── Qd2(W)

    Own nodes: e4, Nf3, Bb5, Ba4 | d4, c4, e3, a4 | g3, Bg2, d3, Qd2 — 12 total.
    Every key the tests index is listed in ``ids``.
    """
    repository = _repository()
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Scheduler Wide", color=Color.WHITE)
    )

    def line(moves):
        node = None
        for i, (uci, prepared) in enumerate(moves):
            parent = repertoire.root_node.id if i == 0 else node.id
            node = add_move(builder, repertoire.id, parent, uci, is_user_prepared_move=prepared
            )
        return node

    # Family 1 (e4): prepared = white ply
    e4 = add_move(builder, repertoire.id, repertoire.root_node.id, "e2e4", is_user_prepared_move=True)
    e5 = add_move(builder, repertoire.id, e4.id, "e7e5")
    nf3 = add_move(builder, repertoire.id, e5.id, "g1f3", is_user_prepared_move=True)
    nc6 = add_move(builder, repertoire.id, nf3.id, "b8c6")
    bb5 = add_move(builder, repertoire.id, nc6.id, "f1b5", is_user_prepared_move=True)
    a6 = add_move(builder, repertoire.id, bb5.id, "a7a6")
    ba4 = add_move(builder, repertoire.id, a6.id, "b5a4", is_user_prepared_move=True)
    # Family 2 (d4)
    d4 = add_move(builder, repertoire.id, repertoire.root_node.id, "d2d4", is_user_prepared_move=True)
    d5 = add_move(builder, repertoire.id, d4.id, "d7d5")
    c4 = add_move(builder, repertoire.id, d5.id, "c2c4", is_user_prepared_move=True)
    dxc4 = add_move(builder, repertoire.id, c4.id, "d5c4")
    e3 = add_move(builder, repertoire.id, dxc4.id, "e2e3", is_user_prepared_move=True)
    b5 = add_move(builder, repertoire.id, e3.id, "b7b5")
    a4 = add_move(builder, repertoire.id, b5.id, "a2a4", is_user_prepared_move=True)
    # Family 3 (g3)
    g3 = add_move(builder, repertoire.id, repertoire.root_node.id, "g2g3", is_user_prepared_move=True)
    g6 = add_move(builder, repertoire.id, g3.id, "g7g6")
    bg2 = add_move(builder, repertoire.id, g6.id, "f1g2", is_user_prepared_move=True)
    nf6 = add_move(builder, repertoire.id, bg2.id, "g8f6")
    d3 = add_move(builder, repertoire.id, nf6.id, "d2d3", is_user_prepared_move=True)
    d6 = add_move(builder, repertoire.id, d3.id, "d7d6")
    qd2 = add_move(builder, repertoire.id, d6.id, "d1d2", is_user_prepared_move=True)

    ids = dict(
        e4=e4.id, nf3=nf3.id, bb5=bb5.id, ba4=ba4.id,
        d4=d4.id, c4=c4.id, e3=e3.id, a4=a4.id,
        g3=g3.id, bg2=bg2.id, d3=d3.id, qd2=qd2.id,
    )
    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    return loaded, ids


def _progress(node_id, *, attempts=0, correct=0, due_at=None, stability=None):
    return TrainingProgress(
        node_id=node_id,
        attempts=attempts,
        correct_attempts=correct,
        last_reviewed_at=PAST,
        due_at=due_at,
        state=2 if attempts else 0,
        stability=stability,
        difficulty=5.0 if attempts else None,
    )


WEAK = dict(attempts=4, correct=1, due_at=PAST, stability=0.5)
WEAK_RECOVERED = dict(attempts=4, correct=2, due_at=FUTURE, stability=0.5)
DUE = dict(attempts=3, correct=3, due_at=PAST, stability=3.0)
MASTERED = dict(attempts=5, correct=5, due_at=FUTURE, stability=30.0)
LEARNING = dict(attempts=1, correct=1, due_at=FUTURE, stability=2.0)


def _kinds(plan):
    return [card.kind for card in plan.cards]


def test_targeted_practice_reserves_review_capacity():
    rep, ids = _build_wide_tree()
    progress = {node_id: _progress(node_id, **DUE) for node_id in ids.values()}
    targets = [ids["ba4"], ids["a4"], ids["qd2"]]
    for node_id in targets:
        progress.pop(node_id)
    plan = build_session_plan(rep.root_node, rep.color, progress,
                              target_node_ids=targets, session_size=4, now=NOW)
    assert plan.counts["targets"] == 4
    assert plan.counts[CARD_NEW] == 2
    assert plan.counts[CARD_DUE] >= 1
    assert {card.first_target_id for card in plan.cards if card.kind == CARD_NEW} <= set(targets)


def test_targeted_practice_opens_on_the_requested_move():
    # Games "Train" on a missed move: card 1 must start AT that move, never
    # folded into an earlier card on the same path or shuffled behind review.
    rep, ids = _build_wide_tree()
    progress = {node_id: _progress(node_id, **WEAK) for node_id in ids.values()}
    plan = build_session_plan(rep.root_node, rep.color, progress,
                              target_node_ids=[ids["bb5"]], now=NOW)
    assert plan.cards[0].first_target_id == ids["bb5"]


def test_targeted_practice_rejects_opponent_and_disabled_nodes():
    import pytest

    rep, ids = _build_tree()
    for target in (ids["e5"], "other-repertoire-node"):
        with pytest.raises(ValueError, match="enabled own moves"):
            build_session_plan(rep.root_node, rep.color, {}, target_node_ids=[target])
    rep.root_node.children[0].is_enabled = False
    with pytest.raises(ValueError, match="enabled own moves"):
        build_session_plan(rep.root_node, rep.color, {}, target_node_ids=[ids["nf3"]])


def _recorded_miss(node_id):
    """What Analyze's "train this" or a game departure stores: Again, due now."""
    from dataclasses import replace

    from fsrs import Rating

    from prepforge_chess.services.srs import review

    missed = review(TrainingProgress(node_id=node_id), Rating.Again, now=PAST)
    return replace(missed, due_at=missed.last_reviewed_at)


def test_recorded_miss_leads_a_crowded_session():
    # 11 overdue moves would fill a 4-target session; the deepest move, flagged
    # from Analyze, must still be card 1 as the toast promises.
    rep, ids = _build_wide_tree()
    progress = {node_id: _progress(node_id, **DUE) for node_id in ids.values()}
    progress[ids["qd2"]] = _recorded_miss(ids["qd2"])
    plan = build_session_plan(rep.root_node, rep.color, progress, session_size=4, now=NOW)
    assert plan.cards[0].first_target_id == ids["qd2"]
    assert plan.leading == frozenset({ids["qd2"]})


def test_recorded_miss_stays_first_in_a_mixed_queue():
    rep, ids = _build_wide_tree()
    other, _ = _build_tree()
    progress = {node_id: _progress(node_id, **DUE) for node_id in ids.values()}
    progress[ids["qd2"]] = _recorded_miss(ids["qd2"])
    plans = [
        (r.id, build_session_plan(r.root_node, r.color, p, now=NOW), preorder_index(r.root_node, r.color))
        for r, p in ((other, {}), (rep, progress))
    ]
    mixed = mix_plans(plans)
    assert mixed.cards[0].first_target_id == ids["qd2"]


def test_new_target_count_is_reported_per_target():
    rep, _ = _build_tree()
    plan = build_session_plan(rep.root_node, rep.color, {}, now=NOW)
    assert plan.counts[CARD_NEW] < plan.counts["new_targets"] == 5


# ---- codec ------------------------------------------------------------------


def test_card_codec_round_trips():
    card = TrainingCard(kind=CARD_DUE, repertoire_id="rep", target_ids=("a-1", "b-2"))
    assert encode_card(card) == "due:rep:a-1,b-2"
    assert decode_card(encode_card(card)) == card


def test_decode_rejects_garbage():
    assert decode_card("not-a-card") is None
    assert decode_card("badkind:a:b") is None
    assert decode_card("due:a:b,") is None
    assert decode_card("due:a:b:c") is None
    assert decode_card("due:a") is None
    assert decode_card(None) is None
    assert decode_card("due::b") is None


# ---- selection priorities ---------------------------------------------------


def test_untrained_repertoire_yields_new_cards_shallow_first():
    repertoire, ids = _build_tree()
    progress = {ids["c4"]: _progress(ids["c4"], **DUE)}
    plan = build_session_plan(repertoire.root_node, Color.WHITE, progress, session_size=4, now=NOW)
    assert _kinds(plan)[:2] == [CARD_NEW] * 2
    # Shallow lines are introduced first: the session admits both ply-1 moves and
    # the earliest ply-3 move, leaving the deeper material for later sessions.
    new = [card.target_ids for card in plan.cards if card.kind == CARD_NEW]
    assert new == [(ids["e4"], ids["nf3"]), (ids["d4"],)]


def test_new_cards_follow_the_line():
    """New material is introduced in the order a line is played: 1.e4 before
    2.Nf3 before 3.Bb5, never a position the player has not been shown."""
    repertoire, ids = _build_tree()
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, {},
        session_size=12, max_targets_per_card=1,
    )
    order = [card.first_target_id for card in plan.cards]
    line = [node for node in order if node in (ids["e4"], ids["nf3"], ids["bb5"])]
    assert line == sorted(line, key=(ids["e4"], ids["nf3"], ids["bb5"]).index), order


def test_new_moves_take_the_room_reviews_leave():
    """One due move does not hold new moves back: every own move here fits."""
    repertoire, ids = _build_tree()
    progress = {ids["c4"]: _progress(ids["c4"], **DUE)}
    plan = build_session_plan(repertoire.root_node, Color.WHITE, progress, now=NOW)
    assert plan.counts["new_targets"] == 4
    assert plan.counts["targets"] == 5


def test_moves_still_in_learning_hold_back_new_ones(monkeypatch):
    monkeypatch.setattr(scheduler, "MAX_IN_LEARNING", 4)
    repertoire, ids = _build_tree()
    progress = {ids["e4"]: replace(_progress(ids["e4"], **LEARNING), state=1)}
    plan = build_session_plan(repertoire.root_node, Color.WHITE, progress, now=NOW)
    assert plan.counts["new_targets"] == 3
    # The remaining budget can be smaller than the usual four new moves.
    for plan in (
        build_session_plan(repertoire.root_node, Color.WHITE, progress, now=NOW),
        build_mixed_session_plan([(repertoire.root_node, Color.WHITE, progress)], now=NOW),
    ):
        assert plan.counts["new_targets"] == plan.counts["targets"] == 3


def test_urgent_targets_are_selected_but_served_in_opening_order():
    repertoire, ids = _build_tree()
    progress = {
        ids["nf3"]: _progress(ids["nf3"], **WEAK),
        ids["d4"]: _progress(ids["d4"], **DUE),
        # e4/bb5/c4 untrained -> new
    }
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=3, now=NOW
    )
    kinds = _kinds(plan)
    assert kinds == [CARD_NEW, CARD_WEAK, CARD_DUE]
    assert [card.first_target_id for card in plan.cards] == [ids["e4"], ids["nf3"], ids["d4"]]
    assert plan.counts[CARD_NEW] == 1


def test_reviews_are_one_pool_ordered_by_risk():
    """Weak and due compete on the chance of meeting the move times the chance of
    having forgotten it, so a weak move on a rare line yields to a due one."""
    repertoire, ids = _build_tree()
    for node in repertoire.root_node.walk():
        if node.id == ids["d5"]:
            node.maia_probability = 0.01
        elif node.id == ids["e5"]:
            node.maia_probability = 0.9
    long_ago = NOW - timedelta(days=5)
    progress = {
        ids["nf3"]: replace(_progress(ids["nf3"], **DUE), last_reviewed_at=long_ago),
        ids["c4"]: replace(_progress(ids["c4"], **WEAK), last_reviewed_at=long_ago),
    }
    plan = build_session_plan(repertoire.root_node, Color.WHITE, progress, session_size=1, now=NOW)
    assert [(card.kind, card.target_ids) for card in plan.cards] == [(CARD_DUE, (ids["nf3"],))]


def test_reviews_come_before_new_moves_and_nothing_undue_is_added():
    repertoire, ids = _build_wide_tree()
    rested = NOW - timedelta(days=3)
    progress = {
        **{ids[k]: _progress(ids[k], **WEAK) for k in ("e4", "nf3", "bb5", "d4", "c4", "g3")},
        **{ids[k]: _progress(ids[k], **DUE) for k in ("bg2", "d3")},
        ids["ba4"]: replace(_progress(ids["ba4"], **MASTERED), last_reviewed_at=rested),
        # e3, a4, qd2 untrained
    }

    def counts(size):
        return build_session_plan(
            repertoire.root_node, Color.WHITE, progress, session_size=size,
            max_targets_per_card=1, now=NOW,
        ).counts

    assert (counts(8)[CARD_WEAK], counts(8)[CARD_DUE], counts(8)[CARD_NEW]) == (6, 2, 0)
    assert counts(10)[CARD_NEW] == 2
    full = counts(12)
    assert full[CARD_NEW] == 3
    assert full[CARD_POLISH] == 0
    assert full["targets"] == 11


def test_session_size_caps_targets():
    repertoire, ids = _build_tree()
    progress = {
        node: _progress(node, **DUE)
        for node in (ids["e4"], ids["nf3"], ids["bb5"], ids["d4"], ids["c4"])
    }
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=2,
        max_targets_per_card=1, now=NOW,
    )
    assert plan.counts["targets"] == 2


def test_polish_makes_the_session_when_nothing_else_is_left_soonest_due_first():
    repertoire, ids = _build_tree()
    progress = {
        node: _progress(node, **MASTERED)
        for node in (ids["e4"], ids["nf3"], ids["bb5"], ids["d4"], ids["c4"])
    }
    # e4 is due sooner than the others -> it should head the polish band.
    progress[ids["e4"]] = _progress(ids["e4"], attempts=5, correct=5, due_at=NOW + timedelta(days=1), stability=30.0)
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress,
        max_targets_per_card=1, now=NOW,
    )
    assert all(kind == CARD_POLISH for kind in _kinds(plan))
    assert plan.cards[0].first_target_id == ids["e4"]


def test_each_node_targeted_at_most_once():
    repertoire, _ = _build_tree()
    progress = {}
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=30
    )
    targets = [node for card in plan.cards for node in card.target_ids]
    assert len(targets) == len(set(targets)) == 5


def test_empty_tree_yields_empty_plan():
    repository = _repository()
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Empty", color=Color.WHITE)
    )
    plan = build_session_plan(repertoire.root_node, Color.WHITE, {})
    assert plan.cards == []
    assert plan.counts["cards"] == 0


# ---- merging ----------------------------------------------------------------


def test_consecutive_due_targets_merge_into_one_card():
    repertoire, ids = _build_tree()
    progress = {
        ids["e4"]: _progress(ids["e4"], **DUE),
        ids["nf3"]: _progress(ids["nf3"], **DUE),
        ids["bb5"]: _progress(ids["bb5"], **DUE),
        ids["d4"]: _progress(ids["d4"], **MASTERED),
        ids["c4"]: _progress(ids["c4"], **MASTERED),
    }
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=3, now=NOW
    )
    merged = [c for c in plan.cards if c.kind == CARD_DUE]
    assert len(merged) == 1
    assert merged[0].first_target_id == ids["e4"]
    assert merged[0].last_target_id == ids["bb5"]


def test_merge_respects_max_targets_per_card():
    repertoire, ids = _build_tree()
    progress = {
        node: _progress(node, **DUE)
        for node in (ids["e4"], ids["nf3"], ids["bb5"])
    }
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=3,
        max_targets_per_card=2, now=NOW,
    )
    due_cards = [c for c in plan.cards if c.kind == CARD_DUE]
    assert len(due_cards) == 2
    spans = {(c.first_target_id, c.last_target_id) for c in due_cards}
    assert (ids["e4"], ids["nf3"]) in spans
    assert (ids["bb5"], ids["bb5"]) in spans


def test_line_card_autoplays_the_known_move_between_targets():
    """e4 due, Nf3 mastered (not selected), Bb5 due -> ONE line card that
    prompts e4 and Bb5; Nf3 is auto-played, never graded."""
    repertoire, ids = _build_tree()
    progress = {
        ids["e4"]: _progress(ids["e4"], **DUE),
        ids["nf3"]: _progress(ids["nf3"], **MASTERED),
        ids["bb5"]: _progress(ids["bb5"], **DUE),
        ids["d4"]: _progress(ids["d4"], **MASTERED),
        ids["c4"]: _progress(ids["c4"], **MASTERED),
    }
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=2, now=NOW
    )
    assert [c.target_ids for c in plan.cards] == [(ids["e4"], ids["bb5"])]


def test_new_moves_of_one_line_are_taught_in_one_card():
    repertoire, ids = _build_tree()
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, {}, session_size=30
    )
    assert [c.target_ids for c in plan.cards] == [
        (ids["e4"], ids["nf3"], ids["bb5"]),
        (ids["d4"], ids["c4"]),
    ]


def test_new_and_review_moves_never_share_a_line_card():
    repertoire, ids = _build_tree()
    progress = {ids["e4"]: _progress(ids["e4"], **DUE)}
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=30, now=NOW
    )
    assert plan.cards[0].target_ids == (ids["e4"],)
    assert all(card.kind == CARD_NEW for card in plan.cards[1:])


def _sibling_tree():
    """root ─ e4 ─ e5 ─ Nf3 ─ Nc6 ─ Bb5 ─ a6 ─ Ba4
                          ├ Nf6 ─ Nxe5
                          └ d6  ─ d4
             └ d4 ─ d5 ─ c4"""
    repository = _repository()
    builder = OpeningBuilderService(repository)
    rep = builder.create_repertoire(CreateRepertoireRequest(name="Sib", color=Color.WHITE))
    add = lambda parent, uci: add_move(builder, rep.id, parent, uci, is_user_prepared_move=True)  # noqa: E731
    e4 = add(rep.root_node.id, "e2e4")
    e5 = add(e4.id, "e7e5")
    nf3 = add(e5.id, "g1f3")
    nc6 = add(nf3.id, "b8c6")
    bb5 = add(nc6.id, "f1b5")
    a6 = add(bb5.id, "a7a6")
    ba4 = add(a6.id, "b5a4")
    nf6 = add(nf3.id, "g8f6")
    nxe5 = add(nf6.id, "f3e5")
    d6 = add(nf3.id, "d7d6")
    d4b = add(d6.id, "d2d4")
    d4 = add(rep.root_node.id, "d2d4")
    d5 = add(d4.id, "d7d5")
    c4 = add(d5.id, "c2c4")
    loaded = repository.load_repertoire(rep.id)
    return loaded, dict(e4=e4.id, nf3=nf3.id, bb5=bb5.id, ba4=ba4.id, nxe5=nxe5.id,
                        d4b=d4b.id, d4=d4.id, c4=c4.id)


def test_sibling_branches_are_served_back_to_back():
    """Lines follow the tree (DFS): the three replies to 2...Nc6 / 2...Nf6 /
    2...d6 come one after the other, and the unrelated 1.d4 line never sits
    between them, whatever order FSRS made them due in."""
    rep, ids = _sibling_tree()
    progress = {node: _progress(node, **MASTERED) for node in ids.values()}
    progress[ids["c4"]] = _progress(ids["c4"], attempts=3, correct=3,
                                    due_at=NOW - timedelta(days=3), stability=3.0)
    for key in ("ba4", "nxe5", "d4b"):
        progress[ids[key]] = _progress(ids[key], **DUE)
    plan = build_session_plan(rep.root_node, Color.WHITE, progress, session_size=4, now=NOW)
    assert [c.target_ids for c in plan.cards] == [
        (ids["ba4"],), (ids["nxe5"],), (ids["d4b"],), (ids["c4"],),
    ]


def test_review_kinds_do_not_split_related_lines():
    rep, ids = _sibling_tree()
    progress = {node: _progress(node, **MASTERED) for node in ids.values()}
    progress[ids["ba4"]] = _progress(ids["ba4"], **DUE)
    progress[ids["c4"]] = _progress(ids["c4"], **WEAK)
    progress[ids["d4b"]] = _progress(ids["d4b"], **DUE)
    plan = build_session_plan(rep.root_node, Color.WHITE, progress, session_size=3, now=NOW)
    assert [c.kind for c in plan.cards] == [CARD_DUE, CARD_DUE, CARD_WEAK]
    assert [c.target_ids for c in plan.cards] == [(ids["ba4"],), (ids["d4b"],), (ids["c4"],)]


def test_line_groups_due_moves_down_one_path_and_siblings_replay_the_prefix():
    rep, ids = _sibling_tree()
    progress = {node: _progress(node, **MASTERED) for node in ids.values()}
    for key in ("nf3", "ba4", "nxe5"):
        progress[ids[key]] = _progress(ids[key], **DUE)
    plan = build_session_plan(rep.root_node, Color.WHITE, progress, session_size=3, now=NOW)
    # Nf3 + Ba4 on the first path (Bb5 auto-played); Nxe5's line replays 1.e4 2.Nf3.
    assert [c.target_ids for c in plan.cards] == [(ids["nf3"], ids["ba4"]), (ids["nxe5"],)]


def test_branch_off_a_merging_path_splits_cards_at_the_fork():
    """Characterization: a SECOND own-move branch hanging off an ancestor whose
    first branch is already merging must start its own card, and the merge
    cursor (``draft_by_tail``) must keep working for BOTH subtrees afterwards.

    Tree (White repertoire):

        root ─ e4(W) ─ e5(B) ── Nf3(W) ── Nc6(B) ── Bb5(W)   [e4-Nf3-Bb5 all due]
               e4(W) ─ e5(B) ── Nf3(W) ── Nf6(B) ── Bc4(W)   [Bc4 due]

    Preorder visits e4, Nf3 (line 1), Bb5, Bc4. e4→Nf3 merge; Bb5 continues
    that card (tail Nf3); Bc4's prev_own_id is ALSO Nf3 — the tail lookup must
    still resolve to the (already advanced) e4-Nf3-Bb5 draft and Bc4, finding
    the tail moved, opens its own card. The invariant under test: no node is
    lost, no card spans across the fork, and every card's first/last targets
    are the preorder-contiguous spans of one path.
    """
    repository = _repository()
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Fork", color=Color.WHITE)
    )
    ids = {}
    e4 = add_move(builder, repertoire.id, repertoire.root_node.id, "e2e4", is_user_prepared_move=True)
    e5 = add_move(builder, repertoire.id, e4.id, "e7e5")
    nf3 = add_move(builder, repertoire.id, e5.id, "g1f3", is_user_prepared_move=True)
    nc6 = add_move(builder, repertoire.id, nf3.id, "b8c6")
    bb5 = add_move(builder, repertoire.id, nc6.id, "f1b5", is_user_prepared_move=True)
    nf6 = add_move(builder, repertoire.id, nf3.id, "g8f6")
    bc4 = add_move(builder, repertoire.id, nf6.id, "f1c4", is_user_prepared_move=True)
    ids.update(e4=e4.id, nf3=nf3.id, bb5=bb5.id, bc4=bc4.id)
    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None

    progress = {
        node: _progress(node, **DUE)
        for node in (ids["e4"], ids["nf3"], ids["bb5"], ids["bc4"])
    }
    plan = build_session_plan(
        loaded.root_node, Color.WHITE, progress, session_size=4,
        max_targets_per_card=3, now=NOW,
    )
    due_cards = [c for c in plan.cards if c.kind == CARD_DUE]
    spans = {(c.first_target_id, c.last_target_id) for c in due_cards}
    # Line 1 merges e4→Nf3→Bb5 (bounded by max_targets_per_card=3); the sibling
    # branch's Bc4 cannot join it and opens its own card.
    assert (ids["e4"], ids["bb5"]) in spans
    assert (ids["bc4"], ids["bc4"]) in spans
    assert len(due_cards) == 2
    # No target is lost: the merge card spans e4→Nf3→Bb5 (Nf3 is the interior
    # path node between the endpoints, not an endpoint itself) and Bc4 stands
    # alone, so 3 + 1 = 4 targets are scheduled in total.
    assert plan.counts["targets"] == 4


def test_weak_kind_wins_in_a_merged_card():
    repertoire, ids = _build_tree()
    progress = {
        ids["e4"]: _progress(ids["e4"], **DUE),
        ids["nf3"]: _progress(ids["nf3"], **WEAK),
        ids["bb5"]: _progress(ids["bb5"], **MASTERED),
        ids["d4"]: _progress(ids["d4"], **MASTERED),
        ids["c4"]: _progress(ids["c4"], **MASTERED),
    }
    plan = build_session_plan(
        repertoire.root_node, Color.WHITE, progress, session_size=2, now=NOW
    )
    card = plan.cards[0]
    assert card.kind == CARD_WEAK
    assert (card.first_target_id, card.last_target_id) == (ids["e4"], ids["nf3"])


# ---- determinism ------------------------------------------------------------


def test_planning_is_deterministic():
    repertoire, ids = _build_tree()
    progress = {
        node: _progress(node, **DUE)
        for node in (ids["e4"], ids["nf3"], ids["bb5"], ids["d4"], ids["c4"])
    }
    kwargs = dict(session_size=5, max_targets_per_card=1, now=NOW)
    a = build_session_plan(repertoire.root_node, Color.WHITE, progress, **kwargs)
    b = build_session_plan(repertoire.root_node, Color.WHITE, progress, **kwargs)
    assert a.cards == b.cards


def test_mixed_pools_are_deterministic():
    """Mixed weak/due/new pools planned twice → identical plans (order included)."""
    repertoire, ids = _build_tree()
    progress = {
        ids["nf3"]: _progress(ids["nf3"], **WEAK),
        ids["bb5"]: _progress(ids["bb5"], **WEAK),
        ids["e4"]: _progress(ids["e4"], **DUE),
        ids["d4"]: _progress(ids["d4"], **DUE),
        # c4 untrained -> new
    }
    kwargs = dict(session_size=5, max_targets_per_card=1, now=NOW)
    a = build_session_plan(repertoire.root_node, Color.WHITE, progress, **kwargs)
    b = build_session_plan(repertoire.root_node, Color.WHITE, progress, **kwargs)
    assert a.cards == b.cards
    assert a.counts == b.counts


def test_polish_leaves_out_moves_reviewed_within_the_day():
    """A second same-day success leaves the FSRS state as it was, so a move
    reviewed today is not drilled again while a rested one is left."""
    repertoire, ids = _build_tree()
    progress = {ids[name]: _progress(ids[name], **MASTERED) for name in ("e4", "nf3", "bb5", "d4", "c4")}
    progress[ids["d4"]] = replace(progress[ids["d4"]], last_reviewed_at=NOW - timedelta(days=2))
    plan = build_session_plan(repertoire.root_node, Color.WHITE, progress, now=NOW)
    assert [card.target_ids for card in plan.cards] == [(ids["d4"],)]


def test_polish_still_makes_a_session_when_everything_was_reviewed_today():
    repertoire, ids = _build_tree()
    progress = {ids[name]: _progress(ids[name], **MASTERED) for name in ("e4", "nf3", "bb5", "d4", "c4")}
    plan = build_session_plan(repertoire.root_node, Color.WHITE, progress, now=NOW)
    assert plan.counts["targets"] == 5
    assert set(_kinds(plan)) == {CARD_POLISH}
    mixed = build_mixed_session_plan([(repertoire.root_node, Color.WHITE, progress)], now=NOW)
    assert {t for card in mixed.cards for t in card.target_ids} == set(progress)


def test_reach_prioritises_deeper_common_line_and_due_risk():
    rep, ids = _build_tree()
    for node in rep.root_node.walk():
        if node.id == ids["d5"]:
            node.maia_probability = 0.01
        elif node.id in (ids["e5"], ids["nc6"]):
            node.maia_probability = 0.8
    plan = build_session_plan(rep.root_node, Color.WHITE, {}, session_size=4)
    assert {t for c in plan.cards for t in c.target_ids} == {ids[k] for k in ("e4", "d4", "nf3", "bb5")}
    due = {ids[k]: replace(_progress(ids[k], **DUE), last_reviewed_at=NOW - timedelta(days=5))
           for k in ("bb5", "c4")}
    due[ids["c4"]] = replace(due[ids["c4"]], due_at=NOW - timedelta(days=2))
    plan = build_session_plan(rep.root_node, Color.WHITE, due, session_size=1, now=NOW)
    assert plan.cards[0].target_ids == (ids["bb5"],)


def test_default_queue_expands_for_backlog_but_respects_explicit_size():
    from prepforge_chess.core.board import Board
    from prepforge_chess.core.chess_core import STARTING_FEN

    repo = _repository()
    builder = OpeningBuilderService(repo)
    rep = builder.create_repertoire(CreateRepertoireRequest(name="Due", color=Color.WHITE))
    progress = {}
    for uci in Board(STARTING_FEN).legal_moves():
        node = add_move(builder, rep.id, rep.root_node.id, uci, is_user_prepared_move=True)
        progress[node.id] = _progress(node.id, **DUE)
    root = repo.load_repertoire(rep.id).root_node
    assert build_session_plan(root, Color.WHITE, progress, now=NOW).counts["targets"] == 20
    assert build_session_plan(root, Color.WHITE, progress, now=NOW, session_size=12).counts["targets"] == 12


def test_unknown_opponent_replies_share_residual_mass_and_exclude_disabled():
    rep, ids = _build_tree()
    e4 = next(n for n in rep.root_node.walk() if n.id == ids["e4"])
    e5 = e4.children[0]
    manual = replace(e5, id="manual", children=[replace(e5.children[0], id="reply", children=[])])
    e4.children.extend([manual, replace(e5, id="disabled", is_enabled=False, maia_probability=0.9)])

    def reaches():
        return {c.node.id: c.reach for c in scheduler._collect_candidates(rep.root_node, Color.WHITE)}

    assert reaches()[ids["nf3"]] == reaches()["reply"] == 0.5
    e5.maia_probability = 0.75
    assert reaches()[ids["bb5"]] == 0.75
    assert reaches()["reply"] == 0.25
    assert reaches()[ids["c4"]] == 1.0


def test_a_clean_first_recall_opens_the_next_batch_of_new_moves(monkeypatch):
    """Today's first Good settles a move: with nothing in Learning, the next
    session teaches new moves instead of re-drilling it the same day."""
    monkeypatch.setattr(scheduler, "MAX_IN_LEARNING", 1)
    rep, ids = _build_tree()
    good = review(TrainingProgress(node_id=ids["e4"]), Rating.Good, now=NOW)
    assert good.state == 2
    plan = build_session_plan(rep.root_node, Color.WHITE, {good.node_id: good},
                              now=NOW + timedelta(hours=1))
    assert plan.counts["new_targets"] == 1


@pytest.mark.parametrize("minutes", [1, 12])
def test_one_miss_in_a_batch_holds_back_one_new_move_not_the_batch(minutes):
    """The other moves of the batch were just learned. Asking them again teaches
    nothing, and a session of only the missed one would be too short."""
    rep, ids = _build_tree()
    good = [review(TrainingProgress(node_id=ids[key]), Rating.Good, now=NOW) for key in ("e4", "nf3")]
    missed = review(TrainingProgress(node_id=ids["d4"]), Rating.Again, now=NOW)
    plan = build_session_plan(rep.root_node, Color.WHITE, {p.node_id: p for p in [*good, missed]},
                              now=NOW + timedelta(minutes=minutes))
    asked = {target for card in plan.cards for target in card.target_ids}
    assert asked == {ids["bb5"], ids["c4"]} | ({ids["d4"]} if minutes > 10 else set())


def test_a_lone_new_move_is_not_asked_right_after_it_was_shown():
    """Add one move to a repertoire you know and train: another position comes
    between the lesson and the recall. It is not graded and not counted."""
    rep, ids = _build_tree()
    known = {ids[key]: _progress(ids[key], **MASTERED) for key in ("e4", "nf3", "d4", "c4")}
    plan = build_session_plan(rep.root_node, Color.WHITE, known, now=NOW)
    assert [(card.kind, card.role) for card in plan.cards] == [("new", None), ("polish", "spacer")]
    assert plan.cards[0].target_ids == (ids["bb5"],) and plan.cards[1].first_target_id != ids["bb5"]
    # Nothing else is known yet: there is no position to put between.
    alone = build_session_plan(rep.root_node, Color.WHITE, known, now=NOW, target_node_ids=[ids["bb5"]],
                               only_target_nodes=True)
    assert len(alone.cards) == 1
