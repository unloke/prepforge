from datetime import datetime, timedelta, timezone

from build_edit import add_move
from prepforge_chess.core.models import Color, MoveSource, TrainingProgress
from prepforge_chess.services.opening_builder import CreateRepertoireRequest, OpeningBuilderService
from prepforge_chess.services.progress import (
    MASTERY_DUE,
    MASTERY_MASTERED,
    MASTERY_UNTRAINED,
    MASTERY_WEAK,
    compute_health,
    recall_percentages,
    node_mastery,
)
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
from ids import tid


def _repo():
    connection = connect_database()
    apply_schema(connection)
    return WorkspaceRepository(connection)


def _repertoire_with_ids(repository):
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Health Demo", color=Color.WHITE)
    )
    e4 = add_move(builder, repertoire.id, repertoire.root_node.id, "e2e4",
        is_mainline=True, is_user_prepared_move=True,
    )
    e5 = add_move(builder, repertoire.id, e4.id, "e7e5", source=MoveSource.GENERATED_MAIA3, is_mainline=True,
    )
    nf3 = add_move(builder, repertoire.id, e5.id, "g1f3", is_mainline=True, is_user_prepared_move=True,
    )
    d4 = add_move(builder, repertoire.id, repertoire.root_node.id, "d2d4", is_user_prepared_move=True,
    )
    d5 = add_move(builder, repertoire.id, d4.id, "d7d5", source=MoveSource.GENERATED_MAIA3,
    )
    add_move(builder, repertoire.id, d5.id, "c2c4", is_user_prepared_move=True,
    )
    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    return loaded, {"e4": e4.id, "nf3": nf3.id, "d4": d4.id}


def test_node_mastery_states():
    now = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    assert node_mastery(None, now=now) == MASTERY_UNTRAINED
    assert node_mastery(TrainingProgress(node_id="n"), now=now) == MASTERY_UNTRAINED
    assert node_mastery(
        TrainingProgress(node_id="n", attempts=4, correct_attempts=1), now=now
    ) == MASTERY_WEAK
    assert node_mastery(
        TrainingProgress(
            node_id="n", attempts=5, correct_attempts=5,
            state=2, stability=30.0, difficulty=5.0,
        ),
        now=now,
    ) == MASTERY_MASTERED
    due = TrainingProgress(
        node_id="n", attempts=2, correct_attempts=2,
        due_at=now - timedelta(days=1), state=2, stability=2.0, difficulty=5.0,
    )
    assert node_mastery(due, now=now) == MASTERY_DUE


def test_compute_health_counts_each_state():
    repository = _repo()
    repertoire, ids = _repertoire_with_ids(repository)
    past = datetime.now(timezone.utc) - timedelta(days=1)

    repository.save_training_progress(repertoire.id, TrainingProgress(
        node_id=ids["e4"], attempts=5, correct_attempts=5,
        state=2, stability=30.0, difficulty=5.0,
    ), owner_user_id=tid("t-owner"))
    repository.save_training_progress(repertoire.id, TrainingProgress(
        node_id=ids["d4"], attempts=4, correct_attempts=1,
    ), owner_user_id=tid("t-owner"))
    repository.save_training_progress(repertoire.id, TrainingProgress(
        node_id=ids["nf3"], attempts=2, correct_attempts=2,
        due_at=past, state=2, stability=2.0, difficulty=5.0,
    ), owner_user_id=tid("t-owner"))

    progress = {p.node_id: p for p in repository.list_training_progress(repertoire.id, owner_user_id=tid("t-owner"))}
    health = compute_health(repertoire.root_node, repertoire.color, progress)

    assert health.trainable == 4  # e4, Nf3, d4, c4 (white own-moves)
    assert health.mastered == 1
    assert health.weak == 1
    assert health.due == 1
    assert health.untrained == 1


def test_recall_uses_maximum_reach_per_card_and_ignores_disconnected_paths():
    now = datetime.now(timezone.utc)

    def row(node, parent=None, card=None, probability=None, reviewed=False):
        return ("r", node, parent, card, probability, 2 if reviewed else None,
                10 if reviewed else None, now if reviewed else None)

    rows = [
        row("root"), row("a", "root", probability=0.8), row("b", "root"),
        row("c", "root"), row("d", "disabled"),
        row("a1", "a", "known", reviewed=True), row("b1", "b", "known", reviewed=True),
        row("c1", "c", "new"), row("d1", "d", "hidden"),
    ]
    # The move never trained ("new") is not a forgotten one: adding it changes nothing.
    assert recall_percentages(rows, now) == {"r": 100}
    assert recall_percentages(rows, now + timedelta(days=10))["r"] < 100
