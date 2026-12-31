from itertools import islice

from build_edit import add_move
import pytest

from api_helpers import store_node
from prepforge_chess.core.board import Board
from prepforge_chess.core.chess_core import STARTING_FEN
from prepforge_chess.core.models import (
    Color,
    MoveSource,
)
from prepforge_chess.core.limits import (
    MAX_PLAN_CHANGES,
    MAX_PLAN_DEPTH,
    MAX_PLAN_PV_LENGTH,
)
from prepforge_chess.services.opening_builder import (
    CreateRepertoireRequest,
    OpeningBuilderService,
    _engine_eval_from_payload,
)
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository


def _builder():
    connection = connect_database()
    apply_schema(connection)
    repository = WorkspaceRepository(connection)
    return repository, OpeningBuilderService(repository)


def test_create_repertoire_and_add_prepared_move_round_trip():
    repository, builder = _builder()
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(
            name="Queen Pawn",
            color=Color.WHITE,
            root_fen=STARTING_FEN,
        )
    )

    child = add_move(builder, repertoire.id,
        repertoire.root_node.id,
        "d2d4",
        is_mainline=True,
        is_user_prepared_move=True,
        comment="Main move",
        tags=["prepared"],
    )

    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    assert loaded.name == "Queen Pawn"
    assert loaded.root_node.children
    loaded_child = loaded.root_node.children[0]
    assert loaded_child.id == child.id
    assert loaded_child.move is not None
    assert loaded_child.move.uci == "d2d4"
    assert loaded_child.is_user_prepared_move
    assert loaded_child.comment == "Main move"
    assert loaded_child.tags == ["prepared"]


def test_generate_cannot_override_a_selected_engine_mainline():
    repository, builder = _builder()
    rep = builder.create_repertoire(CreateRepertoireRequest(name="Main", color=Color.WHITE))
    root_id = rep.root_node.id
    a = add_move(builder, rep.id, root_id, "e2e4", source=MoveSource.GENERATED_STOCKFISH)
    b = add_move(builder, rep.id, root_id, "d2d4", source=MoveSource.GENERATED_STOCKFISH)
    store_node(repository, b.id, is_mainline=1)
    with pytest.raises(ValueError, match="unknown plan change"):
        builder.apply_generation_plan(rep.id, root_id, {
            "changes": [{"action": "set_mainline", "nodeRef": a.id}]
        })
    loaded = repository.load_repertoire(rep.id)
    assert [child.id for child in loaded.root_node.children if child.is_mainline] == [b.id]


def test_generate_rejects_a_branch_disabled_since_preview():
    repository, builder = _builder()
    rep = builder.create_repertoire(CreateRepertoireRequest(name="Disabled", color=Color.WHITE))
    root = rep.root_node.id
    node = add_move(builder, rep.id, root, "e2e4")
    store_node(repository, node.id, is_enabled=0)
    for parent, move in [(root, "e2e4"), (node.id, "e7e5")]:
        with pytest.raises(ValueError, match="disabled|Enable the branch"):
            builder.apply_generation_plan(rep.id, root, {"changes": [{
                "action": "planned_add", "parentRef": parent, "moveUci": move,
                "source": "generated_stockfish", "tempId": "tmp-1",
            }]})
    assert not repository.load_repertoire(rep.id).root_node.children[0].children


# --- Phase 3c: apply_generation_plan (browser submits a plan, server applies) ---


def _white_repertoire(builder):
    return builder.create_repertoire(
        CreateRepertoireRequest(name="Plan", color=Color.WHITE)
    )


def _eval_payload(score_cp=30):
    return {
        "engine": "stockfish (browser)",
        "depth": 8,
        "score_cp": score_cp,
        "mate_in": None,
        "best_move_uci": "e2e4",
        "pv": ["e2e4", "e7e5"],
        "wdl": None,
    }


def test_apply_plan_adds_nodes_with_tempid_chaining_and_persists():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    plan = {
        "rootNodeId": root_id,
        "changes": [
            {
                "action": "planned_add",
                "tempId": "tmp-1",
                "parentRef": root_id,
                "moveUci": "e2e4",
                "source": "generated_stockfish",
                "intendedMainline": True,
                "engineEvaluation": _eval_payload(30),
                "maiaProbability": None,
            },
            {
                "action": "planned_add",
                "tempId": "tmp-2",
                "parentRef": "tmp-1",  # parents onto the sibling added above
                "moveUci": "e7e5",
                "source": "generated_maia3",
                "intendedMainline": True,
                "engineEvaluation": None,
                "maiaProbability": 0.42,
            },
        ],
    }

    _rep, summary = builder.apply_generation_plan(rep.id, root_id, plan)
    assert summary.added_nodes == 2
    assert summary.high_probability_unprepared == 1  # e7e5 prob 0.42 >= 0.10

    loaded = repository.load_repertoire(rep.id)
    assert loaded is not None
    e4 = loaded.root_node.children[0]
    assert e4.move.uci == "e2e4"
    assert e4.source is MoveSource.GENERATED_STOCKFISH
    assert e4.is_mainline is True
    assert e4.is_user_prepared_move is True  # root is White to move == repertoire color
    assert e4.engine_evaluation is not None
    assert e4.engine_evaluation.score_cp == 30
    assert e4.engine_evaluation.depth == 8
    e5 = e4.children[0]
    assert e5.move.uci == "e7e5"
    assert e5.source is MoveSource.GENERATED_MAIA3
    assert e5.is_user_prepared_move is False  # Black to move != White repertoire color
    assert e5.maia_probability == 0.42


def test_apply_plan_recomputes_is_mainline_ignoring_client_intent():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    # Two siblings, both claiming mainline. Only the first may keep it.
    plan = {
        "changes": [
            {
                "action": "planned_add",
                "tempId": "tmp-1",
                "parentRef": root_id,
                "moveUci": "e2e4",
                "source": "generated_stockfish",
                "intendedMainline": True,
            },
            {
                "action": "planned_add",
                "tempId": "tmp-2",
                "parentRef": root_id,
                "moveUci": "d2d4",
                "source": "generated_stockfish",
                "intendedMainline": True,
            },
        ]
    }
    builder.apply_generation_plan(rep.id, root_id, plan)
    loaded = repository.load_repertoire(rep.id)
    mainline_flags = {c.move.uci: c.is_mainline for c in loaded.root_node.children}
    assert mainline_flags == {"e2e4": True, "d2d4": False}


def test_apply_plan_rejects_illegal_move_without_persisting():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    plan = {
        "changes": [
            {
                "action": "planned_add",
                "tempId": "tmp-1",
                "parentRef": root_id,
                "moveUci": "e2e5",  # illegal from the start position
                "source": "generated_stockfish",
                "intendedMainline": True,
            }
        ]
    }
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, plan)
    # All-or-nothing: nothing was saved.
    loaded = repository.load_repertoire(rep.id)
    assert loaded.root_node.children == []


def test_apply_plan_rejects_non_generated_source():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    plan = {
        "changes": [
            {
                "action": "planned_add",
                "tempId": "tmp-1",
                "parentRef": root_id,
                "moveUci": "e2e4",
                "source": "manual",  # client can't inject manual authorship
                "intendedMainline": True,
            }
        ]
    }
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, plan)
    assert repository.load_repertoire(rep.id).root_node.children == []


def test_apply_plan_rejects_unknown_parent():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    plan = {
        "changes": [
            {
                "action": "planned_add",
                "tempId": "tmp-1",
                "parentRef": "does-not-exist",
                "moveUci": "e2e4",
                "source": "generated_stockfish",
                "intendedMainline": True,
            }
        ]
    }
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, plan)


def test_apply_plan_merges_existing_manual_child_without_duplicate_or_relabel():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    manual = add_move(builder, rep.id, root_id, "e2e4", is_mainline=True, is_user_prepared_move=True
    )
    assert manual.engine_evaluation is None

    plan = {
        "changes": [
            {
                "action": "planned_add",
                "tempId": "tmp-1",
                "parentRef": root_id,
                "moveUci": "e2e4",  # same move the user already prepared
                "source": "generated_stockfish",
                "intendedMainline": True,
                "engineEvaluation": _eval_payload(15),
            }
        ]
    }
    _rep, summary = builder.apply_generation_plan(rep.id, root_id, plan)
    assert summary.added_nodes == 0
    assert summary.updated_nodes == 1

    loaded = repository.load_repertoire(rep.id)
    children = loaded.root_node.children
    assert len(children) == 1  # no duplicate
    child = children[0]
    assert child.source is MoveSource.MANUAL  # protected: not relabelled to generated
    assert child.is_user_prepared_move is True
    assert child.engine_evaluation is not None  # eval filled in (was null)
    assert child.engine_evaluation.score_cp == 15


def test_apply_plan_update_fills_only_when_null_and_protects_manual_source():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    manual = add_move(builder, rep.id, root_id, "e2e4", is_user_prepared_move=True)

    plan = {
        "changes": [
            {
                "action": "updated",
                "nodeId": manual.id,
                "engineEvaluation": _eval_payload(20),
                "maiaProbability": 0.25,
                "source": "generated_stockfish",
            }
        ]
    }
    _rep, summary = builder.apply_generation_plan(rep.id, root_id, plan)
    assert summary.updated_nodes == 1
    loaded = repository.load_repertoire(rep.id)
    child = loaded.root_node.children[0]
    assert child.engine_evaluation.score_cp == 20
    assert child.maia_probability == 0.25
    assert child.source is MoveSource.MANUAL  # source upgrade refused on a manual node

    # A second identical update is a no-op (fill-only-when-null already satisfied).
    _rep2, summary2 = builder.apply_generation_plan(rep.id, root_id, plan)
    assert summary2.updated_nodes == 0


# --- Phase 3c Stage 3 hardening: untrusted-payload bounds ---


def _planned_add(temp_id, parent_ref, move_uci, **extra):
    change = {
        "action": "planned_add",
        "tempId": temp_id,
        "parentRef": parent_ref,
        "moveUci": move_uci,
        "source": "generated_stockfish",
        "intendedMainline": True,
    }
    change.update(extra)
    return change


def _knight_shuffle_chain(root_id, length):
    # A legal, arbitrarily deep line: knights shuffle g1<->f3 / g8<->f6. Each link
    # parents onto the previous tempId, so it builds one deep chain from the root.
    white = ["g1f3", "f3g1"]
    black = ["g8f6", "f6g8"]
    changes = []
    parent = root_id
    for i in range(length):
        uci = white[(i // 2) % 2] if i % 2 == 0 else black[(i // 2) % 2]
        temp = "tmp-{0}".format(i + 1)
        changes.append(_planned_add(temp, parent, uci))
        parent = temp
    return changes


def test_apply_plan_rejects_root_id_mismatch():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    plan = {
        "rootNodeId": "some-other-anchor",
        "changes": [_planned_add("tmp-1", root_id, "e2e4")],
    }
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, plan)
    assert repository.load_repertoire(rep.id).root_node.children == []


def test_apply_plan_persists_large_legal_tree():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    changes = []
    board = Board()

    def add_branches(parent, depth):
        if depth == 0:
            return
        for move in list(islice(board.legal_moves(), 3)):
            ref = f"tmp-{len(changes) + 1}"
            changes.append(_planned_add(ref, parent, move))
            board.push(move)
            add_branches(ref, depth - 1)
            board.pop()

    add_branches(root_id, 7)
    assert len(changes) > MAX_PLAN_CHANGES
    with pytest.raises(ValueError, match="more than"):
        builder.apply_generation_plan(rep.id, root_id, {"changes": changes})
    del changes[MAX_PLAN_CHANGES:]
    _, summary = builder.apply_generation_plan(rep.id, root_id, {"changes": changes})
    assert summary.added_nodes == MAX_PLAN_CHANGES
    root = repository.load_repertoire(rep.id).root_node
    assert len(builder._index_subtree(root)[0]) == len(changes) + 1


def test_apply_plan_keeps_the_answer_another_device_gave_meanwhile():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    e4 = add_move(builder, rep.id, root_id, "e2e4")
    nc6 = add_move(builder, rep.id, e4.id, "b8c6")
    add_move(builder, rep.id, nc6.id, "g1f3")
    _, summary = builder.apply_generation_plan(rep.id, root_id, {"changes": [
        _planned_add("tmp-1", e4.id, "b8c6"),
        _planned_add("tmp-2", "tmp-1", "d2d4"),
        _planned_add("tmp-3", "tmp-2", "d7d5"),
        _planned_add("tmp-4", e4.id, "e7e5"),
        _planned_add("tmp-5", "tmp-4", "g1f3"),
    ]})
    e4 = repository.load_repertoire(rep.id).root_node.children[0]
    assert {reply.move.uci: [n.move.uci for n in reply.children] for reply in e4.children} == {
        "b8c6": ["g1f3"], "e7e5": ["g1f3"],
    }
    assert summary.added_nodes == 2
    assert builder.applied_plan_id_map.keys() == {"tmp-1", "tmp-4", "tmp-5"}


def test_apply_plan_rejects_too_deep_temp_chain_without_persisting():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    changes = _knight_shuffle_chain(root_id, MAX_PLAN_DEPTH + 1)
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, {"changes": changes})
    assert repository.load_repertoire(rep.id).root_node.children == []


def test_apply_plan_accepts_chain_at_the_depth_limit():
    # A chain exactly at the cap must still apply (the cap is inclusive).
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    changes = _knight_shuffle_chain(root_id, MAX_PLAN_DEPTH)
    _rep, summary = builder.apply_generation_plan(rep.id, root_id, {"changes": changes})
    assert summary.added_nodes == MAX_PLAN_DEPTH


def test_apply_plan_requires_well_formed_temp_id():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    # Missing tempId.
    bad = {"action": "planned_add", "parentRef": root_id, "moveUci": "e2e4", "source": "generated_stockfish"}
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, {"changes": [bad]})

    # tempId without the 'tmp-' prefix.
    with pytest.raises(ValueError):
        builder.apply_generation_plan(
            rep.id, root_id, {"changes": [_planned_add("x-1", root_id, "e2e4")]}
        )

    # tempId colliding with a real node id.
    with pytest.raises(ValueError):
        builder.apply_generation_plan(
            rep.id, root_id, {"changes": [_planned_add(root_id, root_id, "e2e4")]}
        )

    assert repository.load_repertoire(rep.id).root_node.children == []


def test_apply_plan_rejects_duplicate_temp_id():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    changes = [
        _planned_add("tmp-1", root_id, "e2e4"),
        _planned_add("tmp-1", root_id, "d2d4"),  # reused id
    ]
    with pytest.raises(ValueError):
        builder.apply_generation_plan(rep.id, root_id, {"changes": changes})
    assert repository.load_repertoire(rep.id).root_node.children == []


def test_apply_plan_rejects_out_of_range_probability():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id
    for bad_prob in (2.0, -0.5, float("inf"), float("nan")):
        with pytest.raises(ValueError):
            builder.apply_generation_plan(
                rep.id,
                root_id,
                {"changes": [_planned_add("tmp-1", root_id, "e7e5", maiaProbability=bad_prob)]},
            )
    assert repository.load_repertoire(rep.id).root_node.children == []


def test_apply_plan_rejects_malformed_engine_eval():
    repository, builder = _builder()
    rep = _white_repertoire(builder)
    root_id = rep.root_node.id

    # pv too long.
    with pytest.raises(ValueError, match="too long"):
        _engine_eval_from_payload({"engine": "x" * 121, "depth": 1, "score_cp": 1})
    long_pv = {"engine": "x", "pv": ["e2e4"] * (MAX_PLAN_PV_LENGTH + 1)}
    with pytest.raises(ValueError):
        builder.apply_generation_plan(
            rep.id, root_id,
            {"changes": [_planned_add("tmp-1", root_id, "e2e4", engineEvaluation=long_pv)]},
        )

    # pv with a non-UCI entry.
    bad_pv = {"engine": "x", "pv": ["e2e4", "not-a-move"]}
    with pytest.raises(ValueError):
        builder.apply_generation_plan(
            rep.id, root_id,
            {"changes": [_planned_add("tmp-1", root_id, "e2e4", engineEvaluation=bad_pv)]},
        )

    # wdl present but not an object.
    bad_wdl = {"engine": "x", "pv": ["e2e4"], "wdl": [1, 2, 3]}
    with pytest.raises(ValueError):
        builder.apply_generation_plan(
            rep.id, root_id,
            {"changes": [_planned_add("tmp-1", root_id, "e2e4", engineEvaluation=bad_wdl)]},
        )

    # wdl with a non-finite value.
    nan_wdl = {"engine": "x", "pv": ["e2e4"], "wdl": {"win": float("inf")}}
    with pytest.raises(ValueError):
        builder.apply_generation_plan(
            rep.id, root_id,
            {"changes": [_planned_add("tmp-1", root_id, "e2e4", engineEvaluation=nan_wdl)]},
        )

    # Same numeric contract as Analyze: whole numbers in range, a real WDL split.
    for bad in (
        {"depth": True},
        {"depth": 1.9},
        {"depth": 10**100},
        {"score_cp": "12"},
        {"depth": 16, "wdl": {"win": -1, "draw": 3, "loss": 0}},
        {"depth": 16, "wdl": {"win": 0.5, "draw": 0.5}},
    ):
        with pytest.raises(ValueError):
            builder.apply_generation_plan(
                rep.id, root_id,
                {"changes": [_planned_add("tmp-1", root_id, "e2e4", engineEvaluation={"engine": "x", **bad})]},
            )

    assert repository.load_repertoire(rep.id).root_node.children == []
