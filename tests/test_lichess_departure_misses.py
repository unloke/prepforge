"""``record_game_training_evidence``: the play→train recall-miss recording is atomic.

Regression coverage for the non-atomic progress-write + ingested-ledger pair: a
failure between the two used to leave the miss committed while its ledger id was
lost, so the retried compare deducted the same game again. The batch must commit
all-or-nothing and count each game exactly once across failures and retries.
"""
from __future__ import annotations

import unittest.mock
from itertools import count

from build_edit import add_move
import pytest

from prepforge_chess.core.models import Color
from prepforge_chess.services.lichess_games import GameMatchSummary
from prepforge_chess.services.workflows import (
    GAME_INGESTED_KEY,
    record_game_training_evidence,
)
from prepforge_chess.services.opening_builder import (
    CreateRepertoireRequest,
    OpeningBuilderService,
)
from prepforge_chess.storage import sa_tables
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
from api_helpers import insert_users
from ids import tid


def _repository():
    connection = connect_database()
    apply_schema(connection)
    return WorkspaceRepository(connection)


def _repertoire_with_target(repository):
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Prep", color=Color.WHITE)
    )
    e4 = add_move(builder, repertoire.id, repertoire.root_node.id, "e2e4", is_user_prepared_move=True
    )
    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    return loaded, e4.id


def _learn(repository, repertoire, node_id, owner, *, reviewed_at=None):
    """Put the move in review, as a move the player once knew: only such a move
    can be forgotten. ``attempts`` stays 0 so the tests count the misses alone."""
    from datetime import datetime, timedelta, timezone
    from prepforge_chess.core.models import TrainingProgress

    reviewed = reviewed_at or datetime(2026, 1, 1, tzinfo=timezone.utc)
    repository.save_training_progress(repertoire.id, TrainingProgress(
        node_id=node_id, state=2, stability=30.0, difficulty=5.0,
        last_reviewed_at=reviewed, due_at=reviewed + timedelta(days=30),
    ), owner_user_id=owner)


_ticks = count()


def _summary(lichess_id, repertoire_id, node_id, reason="user_left_preparation"):
    return GameMatchSummary(
        lichess_id=lichess_id,
        finished_at=f"2026-02-01T12:00:00.{next(_ticks):06d}Z",
        source_account="Alice",
        white="Alice",
        black="Bob",
        result="0-1",
        user_color="white",
        in_repertoire=True,
        matched_plies=1,
        departure_ply=1,
        departure_move_uci="d7d5",
        departure_reason=reason,
        repertoire_id=repertoire_id,
        repertoire_name="Prep",
        move_san_history=["e4", "d5"],
        expected_move_uci="e2e4",
        expected_move_san="e4",
        expected_node_id=node_id,
    )


def test_record_game_training_evidence_counts_each_game_exactly_once():
    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("miss-owner")
    _learn(repository, repertoire, node_id, owner)
    summaries = [
        _summary("gameA", repertoire.id, node_id),
        _summary("gameB", repertoire.id, node_id),
    ]

    summaries[0].finished_at = "2026-01-03T12:00:00Z"
    summaries[1].finished_at = "2026-01-02T12:00:00Z"
    recorded = record_game_training_evidence(
        repository, summaries, owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    )

    # Two games, one gap, no training between them: the newest game is the miss.
    assert recorded == 1
    assert [s.training_recorded for s in summaries] == [True, False]
    progress = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    assert progress is not None
    assert progress.attempts == 1
    assert progress.correct_attempts == 0
    # A miss from a real game lands in the very next session (due immediately).
    assert progress.due_at == progress.last_reviewed_at
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY, []) == [
        "gameB",
        "gameA",
    ]

    # Re-running compare over the same games is a no-op — no double deduction.
    from dataclasses import replace
    again = [replace(game, training_recorded=False) for game in summaries]
    assert record_game_training_evidence(
        repository, again, owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 0
    assert all(not s.training_recorded for s in again)
    assert (
        repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts
        == 1
    )


def test_batch_writes_each_target_once_and_deduplicates_games():
    from sqlalchemy import event

    repository = _repository()
    repertoire, first = _repertoire_with_target(repository)
    second = add_move(OpeningBuilderService(repository), repertoire.id, repertoire.root_node.id, "d2d4", is_user_prepared_move=True
    ).id
    for node in (first, second):
        _learn(repository, repertoire, node, tid("batch-owner"))
    summaries = [_summary("a", repertoire.id, first), _summary("b", repertoire.id, second),
                 _summary("c", repertoire.id, first), _summary("a", repertoire.id, first)]
    writes = []
    def collect(_conn, _cursor, statement, _params, _context, _many):
        if statement.startswith("INSERT INTO training_progress") and "DO UPDATE" in statement:
            writes.append(statement)
    event.listen(repository.engine, "before_cursor_execute", collect)
    try:
        assert record_game_training_evidence(repository, summaries, owner_user_id=tid("batch-owner"),
                                      verified_usernames=frozenset({"Alice"})) == 2
    finally:
        event.remove(repository.engine, "before_cursor_execute", collect)
    assert len(writes) == 2
    assert repository.load_training_progress(repertoire.id, first, owner_user_id=tid("batch-owner")).attempts == 1
    assert repository.load_training_progress(repertoire.id, second, owner_user_id=tid("batch-owner")).attempts == 1


def test_record_game_training_evidence_failure_rolls_back_and_retry_counts_once():
    """The regression: a crash between the progress write and the ledger write
    must leave NOTHING committed. The retry then applies each game exactly once
    (the old write-then-ledger order deducted the same game twice)."""
    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("miss-retry-owner")
    _learn(repository, repertoire, node_id, owner)

    def boom(self, conn, user_id, key, value):
        raise RuntimeError("simulated crash before the ledger write")

    with pytest.raises(RuntimeError, match="simulated crash"):
        with unittest.mock.patch.object(WorkspaceRepository, "write_user_setting", boom):
            record_game_training_evidence(
                repository,
                [_summary("gameC", repertoire.id, node_id)],
                owner_user_id=owner,
                verified_usernames=frozenset({"Alice"}),
            )

    # Atomic: the miss did NOT survive without its ledger entry.
    assert (
        repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts == 0
    )
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY) is None

    retried = [_summary("gameC", repertoire.id, node_id)]
    assert record_game_training_evidence(
        repository, retried, owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 1
    assert retried[0].training_recorded is True
    progress = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    assert progress is not None
    assert progress.attempts == 1  # deducted exactly once across the retry

    assert record_game_training_evidence(
        repository, retried, owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 0
    assert (
        repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts
        == 1
    )


def test_record_game_training_evidence_ignores_opponent_novelties_and_unmatched():
    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("miss-skip-owner")
    summaries = [
        # Opponent left prep: nothing to recall — never a miss.
        _summary("opp1", repertoire.id, node_id, reason="opponent_unprepared_branch"),
        _summary("stayed", repertoire.id, node_id, reason="game_stayed_in_preparation"),
        # User left prep but the game never matched a node — nothing to record.
        GameMatchSummary(
            lichess_id="noNode",
            white="Alice",
            black="Bob",
            result="1-0",
            user_color="white",
            in_repertoire=False,
            matched_plies=0,
            departure_ply=None,
            departure_move_uci=None,
            departure_reason="user_left_preparation",
            repertoire_id=repertoire.id,
            repertoire_name="Prep",
            move_san_history=[],
            expected_move_uci=None,
            expected_move_san=None,
            expected_node_id=None,
        ),
    ]

    assert record_game_training_evidence(
        repository, summaries, owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 0
    assert all(not s.training_recorded for s in summaries)
    assert (
        repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner) is None
    )
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY, []) == []


def test_interleaved_compare_batches_never_double_count(tmp_path):
    """Deterministic interleaving: a second compare batch committing between the
    first batch's ledger read and its write must not be double-counted.

    The seam replays exactly the legacy race window — the racing batch records
    its games fully, then this batch proceeds on its stale ledger snapshot. The
    fixed flow reads the ingested-id ledger locked INSIDE its transaction (after
    the racing commit) and skips the already-recorded games; the legacy
    snapshot-then-write flow deducted them a second time."""
    engine = connect_database(tmp_path / "interleave.sqlite3")
    apply_schema(engine)
    owner = tid("miss-interleave-owner")
    insert_users(engine, owner)  # FK enforced on this file DB
    repository = WorkspaceRepository(engine)
    repertoire, node_id = _repertoire_with_target(repository)
    _learn(repository, repertoire, node_id, owner)

    raced = {"done": False}
    original_get = WorkspaceRepository.get_user_setting
    original_lock = WorkspaceRepository.lock_user_setting

    def racing_batch():
        raced["done"] = True
        return record_game_training_evidence(
            WorkspaceRepository(engine),
            [
                _summary("int1", repertoire.id, node_id),
                _summary("int2", repertoire.id, node_id),
            ],
            owner_user_id=owner,
            verified_usernames=frozenset({"Alice"}),
        )

    def snapshot_then_race(self, user_id, key, default=None):
        # Legacy seam: ledger snapshot taken, racing batch commits, caller
        # proceeds on the stale snapshot and deducts the same games again.
        value = original_get(self, user_id, key, default)
        if key == GAME_INGESTED_KEY and not raced["done"]:
            racing_batch()
        return value

    def race_then_lock(self, conn, user_id, key, default=None):
        # Fixed seam: the racing batch commits before the ledger row is locked
        # and read inside the transaction, so its ids are seen and skipped.
        if key == GAME_INGESTED_KEY and not raced["done"]:
            racing_batch()
        return original_lock(self, conn, user_id, key, default)

    import unittest.mock

    with unittest.mock.patch.object(
        WorkspaceRepository, "get_user_setting", snapshot_then_race
    ), unittest.mock.patch.object(
        WorkspaceRepository, "lock_user_setting", race_then_lock
    ):
        main_recorded = record_game_training_evidence(
            repository,
            [
                _summary("int1", repertoire.id, node_id),
                _summary("int2", repertoire.id, node_id),
            ],
            owner_user_id=owner,
            verified_usernames=frozenset({"Alice"}),
        )

    assert raced["done"]
    assert main_recorded == 0  # the racing batch already recorded both games
    progress = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    assert progress is not None
    assert progress.attempts == 1  # one miss across both batches
    assert sorted(repository.get_user_setting(owner, GAME_INGESTED_KEY, [])) == [
        "int1",
        "int2",
    ]


def test_postgres_concurrent_record_game_training_evidence_count_once():
    """Real PostgreSQL: racing compares must record each game exactly once — the
    locked ingested-ledger serialises the batches.

    Eight racers on purpose: the fixed code is deterministic-green (the ledger
    row lock serialises), while the unlocked read-modify-write double-counts
    under this much parallelism with near certainty."""
    import os
    import uuid
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    import sqlalchemy as sa

    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL requires a real PostgreSQL server")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    schema = "miss_atomic_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "' + schema + '"')
    engine = sa.create_engine(url, connect_args={"options": "-c search_path=" + schema})
    try:
        sa_tables.metadata.create_all(engine)
        repo = WorkspaceRepository(engine)
        repertoire, node_id = _repertoire_with_target(repo)
        owner = tid("postgres-miss-owner")
        insert_users(engine, owner)
        _learn(repo, repertoire, node_id, owner)
        racers = 8
        barrier = Barrier(racers)

        def run():
            barrier.wait(timeout=10)
            return record_game_training_evidence(
                WorkspaceRepository(engine),
                [
                    _summary("pgA", repertoire.id, node_id),
                    _summary("pgB", repertoire.id, node_id),
                    _summary("pgC", repertoire.id, node_id),
                ],
                owner_user_id=owner,
                verified_usernames=frozenset({"Alice"}),
            )

        with ThreadPoolExecutor(max_workers=racers) as pool:
            futures = [pool.submit(run) for _ in range(racers)]
            results = [future.result(timeout=60) for future in futures]
        assert sum(results) == 1, results
        progress = repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
        assert progress is not None
        assert progress.attempts == 1  # one gap, one miss, whoever records it
        assert sorted(repo.get_user_setting(owner, GAME_INGESTED_KEY, [])) == [
            "pgA",
            "pgB",
            "pgC",
        ]
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql('DROP SCHEMA "' + schema + '" CASCADE')
        admin.dispose()


@pytest.mark.parametrize("source,verified,color", [
    (None, frozenset({"Alice"}), "white"),
    ("Alice", frozenset(), "white"),
    ("Bob", frozenset({"Alice"}), "black"),
    ("Alice", frozenset({"Alice"}), "black"),
])
def test_unverified_or_wrong_perspective_fails_before_any_db_write(source, verified, color):
    summary = _summary("external", "rep", "node")
    summary.source_account = source
    summary.user_color = color
    repository = unittest.mock.Mock(spec=WorkspaceRepository)
    assert record_game_training_evidence(
        repository, [summary], owner_user_id="owner", verified_usernames=verified,
    ) == 0
    assert repository.mock_calls == []
    assert summary.training_recorded is False


def test_mixed_failure_retry_only_ingests_verified_game():
    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("mixed-retry-owner")
    _learn(repository, repertoire, node_id, owner)
    own = _summary("self", repertoire.id, node_id)
    external = _summary("external", repertoire.id, node_id)
    external.source_account = "Bob"
    external.user_color = "black"
    kwargs = {"owner_user_id": owner, "verified_usernames": frozenset({"Alice"})}
    with unittest.mock.patch.object(
        WorkspaceRepository, "write_user_setting", side_effect=RuntimeError("ledger failed")
    ), pytest.raises(RuntimeError, match="ledger failed"):
        record_game_training_evidence(repository, [external, own], **kwargs)
    assert repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts == 0
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY) is None
    assert record_game_training_evidence(repository, [own, external], **kwargs) == 1
    assert record_game_training_evidence(repository, [external, own], **kwargs) == 0
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY) == ["self"]
    assert repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts == 1
    assert external.training_recorded is False


def test_game_before_the_last_review_is_skipped_and_stays_out_of_the_ledger():
    from datetime import datetime, timezone

    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("stale-owner")
    _learn(repository, repertoire, node_id, owner, reviewed_at=datetime(2026, 6, 10, tzinfo=timezone.utc))
    saved = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    stale = _summary("stale1", repertoire.id, node_id)
    stale.finished_at = "2026-06-08T00:00:00+00:00"
    fresh = _summary("fresh1", repertoire.id, node_id)
    fresh.finished_at = "2026-06-12T00:00:00+00:00"

    assert record_game_training_evidence(
        repository, [stale], owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 0
    assert stale.reviewed_since is True and stale.training_recorded is False
    assert repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner) == saved
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY, []) == []

    # A game after that review is a real miss; the older game still is not.
    assert record_game_training_evidence(
        repository, [fresh, stale], owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 1
    assert repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts == 1
    assert repository.get_user_setting(owner, GAME_INGESTED_KEY) == ["fresh1"]


def test_a_move_never_trained_is_flagged_for_teaching_not_failed():
    from prepforge_chess.services.srs import is_flagged_miss

    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("untrained-owner")
    games = [_summary("u1", repertoire.id, node_id), _summary("u2", repertoire.id, node_id)]

    assert record_game_training_evidence(
        repository, games, owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 1
    progress = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    assert (progress.attempts, progress.state, progress.lapses) == (0, 0, 0)
    assert progress.last_reviewed_at is None and progress.due_at is not None
    assert is_flagged_miss(progress)
    with repository.engine.connect() as conn:
        assert conn.execute(sa_tables.train_reviews.select()).all() == []


def test_repeated_departures_before_the_move_is_trained_are_one_miss():
    """Nothing was taught between these games, so the same gap costs one Again,
    whether the games arrive together or one by one."""
    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("repeat-owner")
    _learn(repository, repertoire, node_id, owner)
    kwargs = {"owner_user_id": owner, "verified_usernames": frozenset({"Alice"})}
    batch = [_summary(f"r{i}", repertoire.id, node_id) for i in range(8)]
    assert record_game_training_evidence(repository, batch, **kwargs) == 1
    assert all(game.training_queued for game in batch)
    later = _summary("r8", repertoire.id, node_id)
    assert record_game_training_evidence(repository, [later], **kwargs) == 0
    assert later.training_queued is True
    assert len(repository.get_user_setting(owner, GAME_INGESTED_KEY)) == 9
    progress = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    assert progress.attempts == 1

    # Trained since: the next departure is a new miss.
    _learn(repository, repertoire, node_id, owner, reviewed_at=progress.last_reviewed_at)
    assert record_game_training_evidence(repository, [_summary("r9", repertoire.id, node_id)], **kwargs) == 1


def test_a_batch_keeps_the_newest_answer_for_a_move():
    """Missed, recalled, missed again: one Again, and the last game decides."""
    from prepforge_chess.services.srs import is_flagged_miss

    repository = _repository()
    repertoire, node_id = _repertoire_with_target(repository)
    owner = tid("order-owner")
    _learn(repository, repertoire, node_id, owner)
    recalled = _summary("ok", repertoire.id, None, reason="game_stayed_in_preparation")
    first, last = _summary("m1", repertoire.id, node_id), _summary("m2", repertoire.id, node_id)
    recalled.recalled = ((repertoire.id, node_id),)
    first.finished_at, recalled.finished_at, last.finished_at = (
        f"2026-02-0{day}T12:00:00Z" for day in (2, 3, 4))
    assert record_game_training_evidence(
        repository, [last, recalled, first], owner_user_id=owner, verified_usernames=frozenset({"Alice"})
    ) == 1
    assert (first.training_recorded, last.training_recorded) == (False, True)
    progress = repository.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
    assert (progress.attempts, progress.correct_attempts) == (2, 1)
    assert is_flagged_miss(progress)
