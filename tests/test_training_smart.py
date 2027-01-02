"""SmartTrainingService (Train v2 Phase 1): card session flow over a live repo.

Covers line cards played from move 1 (known moves auto-played, only targets
graded), synced spaced-repetition grading, scoped resume/rebuild, and stale-card
skipping.
"""
from __future__ import annotations

import uuid
from dataclasses import replace
from datetime import datetime, timedelta, timezone

from build_edit import add_move
import pytest

from prepforge_chess.core.models import Color, TrainingMode, TrainingProgress
from prepforge_chess.services.opening_builder import CreateRepertoireRequest, OpeningBuilderService
from prepforge_chess.services import scheduler
from prepforge_chess.services.scheduler import CARD_DUE, decode_card
from prepforge_chess.services.training_smart import QUEUE_LIFETIME, SmartTrainingService
from prepforge_chess.services.workflows import delete_repertoire_and_archive_training
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
from api_helpers import drop_nodes, insert_users, store_node
from ids import tid


# start_or_resume schedules against the real clock, so due/mastered fixtures
# must be relative to it — a hardcoded date silently flips category.
NOW = datetime.now(timezone.utc)
PAST = NOW - timedelta(hours=2)


def _repository():
    connection = connect_database()
    apply_schema(connection)
    return WorkspaceRepository(connection)


def _build(repository):
    """White repertoire: e4 e5 Nf3 Nc6 Bb5 main line plus a d4 d5 c4 sideline."""
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Smart", color=Color.WHITE)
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


def _due(node_id):
    return TrainingProgress(
        node_id=node_id,
        attempts=3,
        correct_attempts=3,
        last_reviewed_at=PAST,
        due_at=PAST,
        state=2,
        stability=3.0,
        difficulty=5.0,
    )


def _mastered(node_id):
    return TrainingProgress(
        node_id=node_id,
        attempts=5,
        correct_attempts=5,
        last_reviewed_at=PAST,
        due_at=NOW + timedelta(days=5),
        state=2,
        stability=30.0,
        difficulty=5.0,
    )


def _seed_progress(repository, repertoire_id, rows, owner=tid("t-owner")):
    for row in rows:
        repository.save_training_progress(repertoire_id, row, owner_user_id=owner)


def _answer(service, session, node_id, correct=True, **position):
    """One first answer, synced the way the local-first client sends it."""
    return service.sync_progress(
        session.id, [{"node_id": node_id, "correct": correct, "attempt_uuid": str(uuid.uuid4())}],
        owner_user_id=service.owner_user_id, state_version=session.state_version, **position,
    )


# ---- start / resume ---------------------------------------------------------


def test_start_builds_card_session():
    repository = _repository()
    repertoire, _ = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5)
    assert session.mode is TrainingMode.SMART
    assert session.line_order
    assert all(decode_card(raw) is not None for raw in session.line_order)
    counts = service.counts(session)
    assert counts["cards"] == len(session.line_order)


def test_start_resumes_unfinished_session():
    repository = _repository()
    repertoire, _ = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    first = service.start_or_resume(repertoire.id, seed=5)
    again = service.start_or_resume(repertoire.id, seed=99)
    assert again.id == first.id
    assert again.line_order == first.line_order


def test_a_queue_left_overnight_is_planned_again_but_a_rehearsal_resumes(monkeypatch):
    repository = _repository()
    repertoire, ids = _build(repository)
    owner = tid("t-owner")
    service = SmartTrainingService(repository, owner)
    due = service.start_or_resume(repertoire.id, seed=5, session_size=1)
    rehearsal = service.start_or_resume(repertoire.id, seed=5, rehearse=True)
    # Advance the service clock from the actual session, independent of test collection time.
    now = due.updated_at + QUEUE_LIFETIME
    monkeypatch.setattr("prepforge_chess.services.training_smart._utc_now", lambda: now)
    assert service.preview(owner, repertoire.id)["resumed"] == 1
    now += timedelta(seconds=1)
    # c4 came due after the queue was made: the new one leads with it.
    _seed_progress(repository, repertoire.id, [_due(ids["c4"])])
    assert service.preview(owner, repertoire.id)["resumed"] == 0
    again = service.start_or_resume(repertoire.id, session_size=1)
    assert not service.resumed and again.created_at > due.created_at
    assert decode_card(again.line_order[0]).target_ids == (ids["c4"],)
    now += timedelta(days=9)
    assert service.start_or_resume(repertoire.id, rehearse=True).line_order == rehearsal.line_order
    assert service.resumed


def test_fresh_rebuilds_queue():
    repository = _repository()
    repertoire, _ = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    first = service.start_or_resume(repertoire.id, seed=5)
    _answer(service, first, service.current_prompt(first.id).expected_node_id, card_index=1)
    rebuilt = service.start_or_resume(repertoire.id, fresh=True, seed=6)
    assert rebuilt.id == first.id  # same row, rebuilt content
    assert rebuilt.current_index == 0
    assert rebuilt.seed == 6


def test_a_queue_another_device_finished_is_planned_again():
    """Two devices hold one queue. The one behind used to put it back, and the
    next start asked moves that were answered minutes ago."""
    repo, owner = _repository(), tid("t-owner")
    rep, ids = _build(repo)
    _seed_progress(repo, rep.id, [_due(ids["e4"]), _due(ids["nf3"]), _due(ids["bb5"])])
    service = SmartTrainingService(repo, owner)
    session = service.start_or_resume(rep.id, session_size=3)
    phone_queue, version = session.line_order, session.state_version

    def answer(keys, **state):
        service.sync_progress(session.id, [
            {"node_id": ids[key], "correct": True, "attempt_uuid": key} for key in keys], owner_user_id=owner, **state)

    answer(["e4", "nf3"], card_index=0, target_index=2, queue=phone_queue, state_version=version)
    assert SmartTrainingService(repo, owner).start_or_resume(rep.id).created_at == session.created_at
    answer(["bb5"])  # the other device, whose place in the queue is not taken
    again = SmartTrainingService(repo, owner)
    replanned = again.start_or_resume(rep.id)
    assert not again.resumed and replanned.created_at > session.created_at
    asked = {target for raw in replanned.line_order for target in decode_card(raw).target_ids}
    assert asked == {ids["d4"], ids["c4"]}


def _answers(ids, *keys):
    return [{"node_id": ids[key], "correct": True, "attempt_uuid": f"{key}-{uuid.uuid4()}"} for key in keys]


def test_a_resumed_round_skips_what_another_round_answered_since():
    """Learn a move in the all-repertoires round, then open the repertoire's own
    round again: it taught the same move as new a second time."""
    repo, owner = _repository(), tid("t-owner")
    rep, ids = _build(repo)
    _seed_progress(repo, rep.id, [_due(ids[key]) for key in ("e4", "nf3", "bb5", "d4")])
    _claim(repo, owner, rep)
    mine = SmartTrainingService(repo, owner).start_or_resume(rep.id, session_size=4)
    other = SmartTrainingService(repo, owner)
    other.sync_progress(other.start_or_resume_mixed(owner, session_size=4).id, _answers(ids, "nf3", "d4"),
                        owner_user_id=owner)
    again = SmartTrainingService(repo, owner)
    back = again.start_or_resume(rep.id)
    assert again.resumed and back.id == mine.id and back.created_at == mine.created_at
    asked = [target for raw in back.line_order[back.current_index:] for target in decode_card(raw).target_ids]
    assert asked == [ids["e4"], ids["bb5"]]


def test_a_resumed_round_drops_a_deleted_move_and_keeps_its_place():
    repo, owner = _repository(), tid("t-owner")
    rep, ids = _build(repo)
    _seed_progress(repo, rep.id, [_due(ids[key]) for key in ("e4", "nf3", "bb5", "d4")])
    service = SmartTrainingService(repo, owner)
    session = service.start_or_resume(rep.id, session_size=4)
    service.sync_progress(session.id, _answers(ids, "e4"), card_index=0, target_index=1, queue=session.line_order,
                          state_version=session.state_version, owner_user_id=owner)
    drop_nodes(repo, rep.id, [ids["bb5"]])
    again = SmartTrainingService(repo, owner)
    back = again.resume(session.id)
    assert again.resumed and back.current_node_id == ids["nf3"]
    left = [target for raw in back.line_order[back.current_index:] for target in decode_card(raw).target_ids]
    assert left == [ids["e4"], ids["nf3"], ids["d4"]]


def test_picked_moves_resume_by_their_own_session():
    """A branch round was lost on a refresh: nothing could name it again."""
    repo, owner = _repository(), tid("t-owner")
    rep, ids = _build(repo)
    session = SmartTrainingService(repo, owner).start_or_resume(
        rep.id, target_node_ids=[ids["d4"]], only_target_nodes=True)
    service = SmartTrainingService(repo, owner)
    assert service.resume(session.id).line_order == session.line_order
    assert SmartTrainingService(repo, tid("someone-else")).resume(session.id) is None


def test_deleting_a_repertoire_keeps_the_answers_of_the_round_over_all():
    """The round over every repertoire hangs on one of them. Deleting that one took
    the round along, and every answer after it was refused."""
    repo, owner = _repository(), tid("t-owner")
    first, first_ids = _build(repo)
    second, second_ids = _build(repo)
    _claim(repo, owner, first, second)
    session = SmartTrainingService(repo, owner).start_or_resume_mixed(owner)
    gone, kept, ids = (first, second, second_ids) if session.repertoire_id == first.id else (second, first, first_ids)
    delete_repertoire_and_archive_training(repo, gone.id)
    service = SmartTrainingService(repo, owner)
    assert service.sync_progress(session.id, _answers(ids, "e4"), owner_user_id=owner) == 1
    assert repo.load_training_session(session.id).repertoire_id == kept.id
    back = service.start_or_resume_mixed(owner)
    assert back.id == session.id
    assert {decode_card(raw).repertoire_id for raw in back.line_order[back.current_index:]} == {kept.id}


def test_sync_resumes_at_pending_move_and_preview_excludes_completed_targets():
    repo = _repository()
    rep, ids = _build(repo)
    owner = tid("t-owner")
    _seed_progress(repo, rep.id, [_due(ids["e4"]), _due(ids["nf3"])])
    service = SmartTrainingService(repo, owner)
    session = service.start_or_resume(rep.id, session_size=2)
    assert decode_card(session.line_order[0]).target_ids == (ids["e4"], ids["nf3"])
    args = dict(card_index=0, target_index=1, queue=session.line_order, state_version=session.state_version)
    service.sync_progress(session.id, [], **args)
    service.sync_progress(session.id, [], **args)
    assert service.sync_state_applied
    other = SmartTrainingService(repo, owner)
    preview = other.preview(owner, rep.id, upcoming=1)
    assert preview["targets"] == 1
    assert preview["upcoming"][0]["line"] == "1.e4 e5"
    assert other.current_prompt(session.id).expected_move_uci == "g1f3"


def test_preview_lists_a_position_with_several_prepared_moves_once():
    repository = _repository()
    owner = tid("t-owner")
    builder = OpeningBuilderService(repository)
    rep = builder.create_repertoire(CreateRepertoireRequest(name="Choices", color=Color.WHITE))
    e4 = add_move(builder, rep.id, rep.root_node.id, "e2e4", is_user_prepared_move=True)
    c5 = add_move(builder, rep.id, e4.id, "c7c5")
    for uci in ("g1f3", "b1c3", "c2c3"):
        add_move(builder, rep.id, c5.id, uci, is_user_prepared_move=True)
    e5 = add_move(builder, rep.id, e4.id, "e7e5")
    add_move(builder, rep.id, e5.id, "g1f3", is_user_prepared_move=True)
    _claim(repository, owner, rep)
    preview = SmartTrainingService(repository, owner).preview(owner, rep.id, upcoming=5)
    assert preview["targets"] == 5
    lines = [row["line"] for row in preview["upcoming"]]
    assert len(lines) == len(set(lines))
    assert {"", "1.e4 c5"} <= set(lines)


def test_restart_counts_a_partially_played_first_card():
    repository = _repository()
    repertoire, ids = _build(repository)
    _seed_progress(repository, repertoire.id, [_due(ids["e4"]), _due(ids["nf3"])]
                   + [_mastered(ids[k]) for k in ("bb5", "d4", "c4")])
    service = SmartTrainingService(repository, tid("t-owner"))
    first = service.start_or_resume(repertoire.id, seed=5, session_size=2)
    _answer(service, first, ids["e4"], card_index=0, target_index=1, queue=first.line_order)
    played = repository.load_training_session(first.id)
    assert played.current_index == 0 and played.current_node_id
    service.start_or_resume(repertoire.id, fresh=True, seed=6)
    assert repository.get_user_setting(tid("t-owner"), "recap.replaced_sessions") == 1


def test_restart_count_rolls_back_when_session_write_fails(monkeypatch):
    repository = _repository()
    repertoire, _ = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    first = service.start_or_resume(repertoire.id, seed=5)
    _answer(service, first, service.current_prompt(first.id).expected_node_id, correct=False)
    def fail(*args, **kwargs):
        raise RuntimeError("session write failed")
    monkeypatch.setattr(repository, "write_training_session", fail)
    with pytest.raises(RuntimeError, match="session write failed"):
        service.start_or_resume(repertoire.id, fresh=True)
    assert repository.get_user_setting(tid("t-owner"), "recap.replaced_sessions", 0) == 0


def test_deleted_node_releases_cursor_but_keeps_personal_memory():
    repository = _repository()
    repertoire, ids = _build(repository)
    _seed_progress(repository, repertoire.id, [_due(ids["bb5"])])
    drop_nodes(repository, repertoire.id, [ids["bb5"]])
    assert ids["bb5"] not in {n.id for n in repository.load_repertoire(repertoire.id).root_node.walk()}
    assert repository.load_training_progress(repertoire.id, ids["bb5"], owner_user_id=tid("t-owner")) is None
    assert len(list(repository.iter_owner_training_progress(tid("t-owner")))) == 1


@pytest.mark.parametrize("excluded", ["disabled", "disabled-ancestor", "weak", "other-owner", "inactive"])
def test_dashboard_due_matches_trainable_personal_reviews(excluded):
    from prepforge_chess.api.routers.workspace import dashboard

    repository = _repository()
    repertoire, ids = _build(repository)
    repository.save_repertoire(repertoire, owner_user_id=tid("t-owner"))
    progress = _due(ids["bb5"])
    if excluded == "weak":
        progress.correct_attempts = 0
        progress.stability = 0.5
    _seed_progress(repository, repertoire.id, [progress],
                   owner=tid("other") if excluded == "other-owner" else tid("t-owner"))
    if excluded == "disabled":
        store_node(repository, ids["bb5"], is_enabled=0)
    if excluded == "disabled-ancestor":
        store_node(repository, ids["nf3"], is_enabled=0)
    if excluded == "inactive":
        repository.set_repertoire_active(repertoire.id, False)
    else:
        assert repository.due_counts_by_repertoire(tid("t-owner")).get(repertoire.id, 0) == 0
    assert dashboard(owner=tid("t-owner"), repo=repository)["due_reviews"] == 0


def test_dashboard_due_and_soon_partition_valid_review_times():
    from prepforge_chess.api.routers.workspace import dashboard

    repository = _repository()
    repertoire, ids = _build(repository)
    repository.save_repertoire(repertoire, owner_user_id=tid("t-owner"))
    now = _due(ids["e4"])
    soon = _due(ids["nf3"])
    later = _due(ids["bb5"])
    soon.due_at = datetime.now(timezone.utc) + timedelta(hours=12)
    later.due_at = datetime.now(timezone.utc) + timedelta(days=2)
    _seed_progress(repository, repertoire.id, [now, soon, later])
    data = dashboard(owner=tid("t-owner"), repo=repository)
    assert data["due_reviews"] == 1
    assert data["due_soon"] == 1


def test_start_raises_when_nothing_trainable():
    repository = _repository()
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Empty", color=Color.WHITE)
    )
    service = SmartTrainingService(repository, tid("t-owner"))
    try:
        service.start_or_resume(repertoire.id, seed=1)
        assert False, "expected ValueError"
    except ValueError as exc:
        assert "trainable" in str(exc)


# ---- prompts & run-in -------------------------------------------------------


def test_deep_card_prompt_carries_run_in_context():
    repository = _repository()
    repertoire, ids = _build(repository)
    # Only Bb5 (ply 5) is due; everything else is mastered, so the single card
    # targets Bb5 and the line plays itself from move 1 up to it: e4 and Nf3
    # are auto-played, never asked.
    _seed_progress(
        repository,
        repertoire.id,
        [_due(ids["bb5"])]
        + [_mastered(ids[k]) for k in ("e4", "nf3", "d4", "c4")],
    )
    service = SmartTrainingService(repository, tid("t-owner"))
    # session_size=1 keeps polish fill out so the queue is exactly the due card.
    session = service.start_or_resume(repertoire.id, seed=5, session_size=1)
    assert len(session.line_order) == 1
    prompt = service.current_prompt(session.id)
    assert prompt.kind == CARD_DUE
    assert prompt.expected_move_uci == "f1b5"
    run_in_sans = [node.move.san for node in prompt.run_in]
    assert run_in_sans == ["e4", "e5", "Nf3", "Nc6"]
    assert prompt.start_fen != prompt.fen_before
    assert prompt.hint_piece == "Move the bishop"
    assert prompt.hint_strategy == ""  # no note on the node


def test_prompt_carries_the_author_note():
    """A node's own strategic idea rides the hint verbatim."""
    repository = _repository()
    repertoire, ids = _build(repository)

    def _mark(node):
        if node.id == ids["e4"]:
            node.strategic_idea = "Stake the centre before Black settles."
        for child in node.children:
            _mark(child)

    _mark(repertoire.root_node)
    repository.save_repertoire(repertoire)
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5, session_size=1)
    prompt = service.current_prompt(session.id)
    assert prompt.expected_move_uci == "e2e4"
    assert prompt.hint_strategy == "Stake the centre before Black settles."


def test_first_move_card_has_no_run_in():
    repository = _repository()
    repertoire, ids = _build(repository)
    _seed_progress(
        repository,
        repertoire.id,
        [_due(ids["e4"])] + [_mastered(ids[k]) for k in ("nf3", "bb5", "d4", "c4")],
    )
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5)
    prompt = service.current_prompt(session.id)
    assert prompt.expected_move_uci == "e2e4"
    assert prompt.run_in == []
    assert prompt.start_fen == prompt.fen_before


# ---- grading ----------------------------------------------------------------


def test_synced_answers_write_progress_and_mistakes():
    repository = _repository()
    repertoire, ids = _build(repository)
    owner = tid("t-owner")
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(repertoire.id, seed=5)
    assert _answer(service, session, ids["e4"]) == _answer(service, session, ids["nf3"], correct=False) == 1
    known = repository.load_training_progress(repertoire.id, ids["e4"], owner_user_id=owner)
    missed = repository.load_training_progress(repertoire.id, ids["nf3"], owner_user_id=owner)
    assert (known.attempts, known.correct_attempts) == (1, 1)
    assert (missed.attempts, missed.correct_attempts) == (1, 0)
    assert repository.load_training_session(session.id).mistakes == [ids["nf3"]]


def test_a_move_most_games_reach_comes_back_sooner_than_a_rare_one():
    """The interval follows measured reach. An unmeasured reply is a guess, so
    the moves behind it keep the plain target."""
    repository = _repository()
    repertoire, ids = _build(repository)
    owner = tid("t-owner")
    _claim(repository, owner, repertoire)
    known = [_mastered(ids[k]) for k in ("e4", "nf3", "bb5", "c4")]
    _seed_progress(repository, repertoire.id, known)
    revision = repository.repertoire_meta(repertoire.id)["revision"]
    assert repository.record_reply_probabilities(repertoire.id, revision, 1500, {ids["e5"]: 0.2, ids["d5"]: 0.001})
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(repertoire.id, seed=5)
    for key in ("e4", "nf3", "bb5", "c4"):
        _answer(service, session, ids[key])
    due = {key: repository.load_training_progress(repertoire.id, ids[key], owner_user_id=owner)
           for key in ("e4", "nf3", "bb5", "c4")}
    days = {key: (p.due_at - p.last_reviewed_at).days for key, p in due.items()}
    assert days["e4"] < days["nf3"] < days["bb5"] < days["c4"]
    # The memory itself is the same: only the wait changes.
    assert len({round(p.stability, 2) for p in due.values()}) == 1


# ---- stale cards ------------------------------------------------------------


def test_stale_card_is_skipped():
    repository = _repository()
    repertoire, ids = _build(repository)
    _seed_progress(
        repository,
        repertoire.id,
        [_due(ids["bb5"]), _due(ids["c4"])]
        + [_mastered(ids[k]) for k in ("e4", "nf3", "d4")],
    )
    service = SmartTrainingService(repository, tid("t-owner"))
    # session_size=2 -> exactly the two due targets, one card each (they sit
    # on different paths, so no merge and no polish fill).
    session = service.start_or_resume(repertoire.id, seed=5, session_size=2)
    assert len(session.line_order) == 2
    # Build deletes the first card's target out from under the session.
    first_card = decode_card(session.line_order[0])
    drop_nodes(repository, repertoire.id, [first_card.last_target_id])
    # The Build edit and the resumed read are separate HTTP requests in
    # production, each with its own service (a service caches the repertoire tree
    # for one request's lifetime). A fresh service reads the post-edit tree and
    # skips the now-missing card.
    prompt = SmartTrainingService(repository, tid("t-owner")).current_prompt(session.id)
    second_card = decode_card(session.line_order[1])
    assert prompt is not None
    assert prompt.expected_node_id == second_card.last_target_id


# ---- mixed sessions (one queue over all active repertoires) -----------------


def _build_black(repository, owner=None, first="e2e4"):
    """Black repertoire: 1.e4 e5 2.Nf3 Nc6 (own moves e5, Nc6)."""
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="SmartBlack", color=Color.BLACK)
    )
    e4 = add_move(builder, repertoire.id, repertoire.root_node.id, first)
    e5 = add_move(builder, repertoire.id, e4.id, "e7e5", is_user_prepared_move=True)
    nf3 = add_move(builder, repertoire.id, e5.id, "g1f3")
    add_move(builder, repertoire.id, nf3.id, "b8c6", is_user_prepared_move=True)
    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    return loaded


def _claim(repository, owner, *repertoires):
    for rep in repertoires:
        repository.claim_repertoire(rep.id, owner)


def test_mixed_session_keeps_each_repertoire_together():
    repository = _repository()
    white, _ = _build(repository)
    black = _build_black(repository)
    owner = tid("owner-1")
    _claim(repository, owner, white, black)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume_mixed(owner, seed=5)
    assert session.scope == "all"
    cards = [decode_card(raw) for raw in session.line_order]
    assert all(card is not None and card.repertoire_id for card in cards)
    assert {card.repertoire_id for card in cards} == {white.id, black.id}
    # The session row anchors on the smaller repertoire id (stable home).
    assert session.repertoire_id == min(white.id, black.id)
    # Untrained: one band (new), so each repertoire's lines form one stretch.
    reps = [card.repertoire_id for card in cards]
    switches = sum(1 for a, b in zip(reps, reps[1:]) if a != b)
    assert switches == 1


def test_mixed_session_new_limit_counts_moves_not_cards(monkeypatch):
    # Each repertoire teaches its two new moves as one card; counting cards
    # let three repertoires introduce six moves under a limit of four.
    monkeypatch.setattr(scheduler, "MAX_IN_LEARNING", 4)
    repository = _repository()
    reps = [_build_black(repository, first=m) for m in ("e2e4", "d2d4", "g2g3")]
    owner = tid("owner-cap")
    _claim(repository, owner, *reps)
    session = SmartTrainingService(repository, owner).start_or_resume_mixed(owner, seed=5)
    cards = [decode_card(raw) for raw in session.line_order]
    assert sum(len(card.target_ids) for card in cards if card.kind == "new") == 4


def test_mixed_session_teaches_every_repertoires_new_moves():
    repository = _repository()
    reps = [_build_black(repository, first=m) for m in ("e2e4", "d2d4", "g2g3")]
    owner = tid("owner-fill")
    _claim(repository, owner, *reps)
    session = SmartTrainingService(repository, owner).start_or_resume_mixed(owner, seed=5)
    cards = [decode_card(raw) for raw in session.line_order]
    assert sum(len(card.target_ids) for card in cards if card.kind == "new") == 6


def test_all_repertoires_never_resumes_a_one_repertoire_session():
    """P0: Library Train (all) after "Train this repertoire" must not serve the
    one-repertoire queue, though both anchor on the same repertoire row."""
    repository = _repository()
    white, _ = _build(repository)
    black = _build_black(repository)
    owner = tid("owner-scope")
    _claim(repository, owner, white, black)
    anchor = min((white, black), key=lambda rep: rep.id)
    service = SmartTrainingService(repository, owner)
    scoped = service.start_or_resume(anchor.id, seed=5)
    assert scoped.scope == "repertoire"
    mixed = service.start_or_resume_mixed(owner, seed=6)
    assert service.resumed is False
    assert mixed.id != scoped.id and mixed.scope == "all"
    assert {decode_card(raw).repertoire_id for raw in mixed.line_order} == {white.id, black.id}
    # Each scope resumes its own session.
    assert service.start_or_resume(anchor.id).id == scoped.id and service.resumed
    assert service.start_or_resume_mixed(owner).id == mixed.id and service.resumed


def test_picked_targets_never_take_over_the_repertoire_session():
    repository = _repository()
    repertoire, ids = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    plain = service.start_or_resume(repertoire.id, seed=5)
    picked = service.start_or_resume(repertoire.id, target_node_ids=[ids["c4"]])
    assert picked.scope == "targets" and picked.id != plain.id
    assert decode_card(picked.line_order[0]).first_target_id == ids["c4"]
    assert service.start_or_resume(repertoire.id).id == plain.id


def test_mixed_bundle_names_each_repertoire():
    repository = _repository()
    white, _ = _build(repository)
    black = _build_black(repository)
    owner = tid("owner-2")
    _claim(repository, owner, white, black)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume_mixed(owner, seed=5)
    anchor = repository.load_repertoire(session.repertoire_id)
    bundle = service.session_card_bundle(session, anchor)
    assert bundle
    by_rep = {card["repertoire_id"] for card in bundle}
    assert by_rep == {white.id, black.id}
    for card in bundle:
        assert card["color"] in ("white", "black")
        assert card["repertoire_name"]
        assert card["targets"]


def test_mixed_with_one_active_repertoire_is_still_an_all_scope():
    repository = _repository()
    white, _ = _build(repository)
    owner = tid("owner-3")
    _claim(repository, owner, white)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume_mixed(owner, seed=5)
    assert session.repertoire_id == white.id and session.scope == "all"
    cards = [decode_card(raw) for raw in session.line_order]
    assert all(card is not None and card.repertoire_id == white.id for card in cards)


def test_preview_counts_match_the_queue_start_serves_per_scope():
    repository = _repository()
    white, _ = _build(repository)
    black = _build_black(repository)
    owner = tid("owner-preview")
    _claim(repository, owner, white, black)
    service = SmartTrainingService(repository, owner)
    preview = service.preview(owner)
    assert preview["resumed"] == 0
    session = service.start_or_resume_mixed(owner, seed=5)
    counts = service.counts(session)
    assert {k: v for k, v in preview.items() if k not in ("resumed", "targets", "upcoming")} == counts
    assert preview["targets"] == sum(len(decode_card(raw).target_ids) for raw in session.line_order)
    # A started session is what the next Start of the same scope resumes.
    session = replace(session, current_index=1)
    repository.save_training_session(session)
    left = service.preview(owner)
    assert left["resumed"] == 1
    assert left["targets"] == sum(len(decode_card(raw).target_ids) for raw in session.line_order[1:])
    # ...but a one-repertoire preview never reports the all-scope session.
    assert service.preview(owner, white.id)["resumed"] == 0


def test_bundle_targets_carry_the_numbered_line_to_their_position():
    repository = _repository()
    repertoire, ids = _build(repository)
    _seed_progress(
        repository,
        repertoire.id,
        [_due(ids["bb5"])] + [_mastered(ids[k]) for k in ("e4", "nf3", "d4", "c4")],
    )
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5, session_size=1)
    [card] = service.session_card_bundle(session, repertoire)
    assert card["targets"][0]["line"] == "1.e4 e5 2.Nf3 Nc6"


def test_mixed_sync_routes_progress_to_each_repertoire():
    repository = _repository()
    white, _ = _build(repository)
    black = _build_black(repository)
    owner = tid("owner-4")
    _claim(repository, owner, white, black)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume_mixed(owner, seed=5)
    anchor = repository.load_repertoire(session.repertoire_id)
    bundle = service.session_card_bundle(session, anchor)
    # One graded attempt on the first target of each repertoire's first card.
    picks = {}
    for card in bundle:
        picks.setdefault(card["repertoire_id"], card["targets"][0]["node_id"])
    assert set(picks) == {white.id, black.id}
    written = service.sync_progress(
        session.id,
        [
            {"node_id": node_id, "correct": True, "attempt_uuid": "mix-{0}".format(rep_id)}
            for rep_id, node_id in picks.items()
        ],
        owner_user_id=owner,
    )
    assert written == 2
    for rep_id, node_id in picks.items():
        progress = repository.load_training_progress(rep_id, node_id, owner_user_id=owner)
        assert progress is not None and progress.attempts == 1
        other = black.id if rep_id == white.id else white.id
        assert repository.load_training_progress(other, node_id, owner_user_id=owner) is None
    # Retrying the same UUIDs is a no-op.
    written = service.sync_progress(
        session.id,
        [
            {"node_id": node_id, "correct": True, "attempt_uuid": "mix-{0}".format(rep_id)}
            for rep_id, node_id in picks.items()
        ],
        owner_user_id=owner,
    )
    assert written == 0


def test_mixed_sync_rejects_uuid_collision():
    repository = _repository()
    white, _ = _build(repository)
    owner = tid("owner-4b")
    _claim(repository, owner, white)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(white.id, seed=5)
    anchor = repository.load_repertoire(session.repertoire_id)
    bundle = service.session_card_bundle(session, anchor)
    node_id = bundle[0]["targets"][0]["node_id"]
    written = service.sync_progress(
        session.id,
        [{"node_id": node_id, "correct": True, "attempt_uuid": "collide-1"}],
        owner_user_id=owner,
    )
    assert written == 1
    import pytest as _pytest

    with _pytest.raises(ValueError, match="different payload"):
        service.sync_progress(
            session.id,
            [{"node_id": node_id, "correct": False, "attempt_uuid": "collide-1"}],
            owner_user_id=owner,
        )


def test_sync_requires_uuid():
    import pytest as _pytest

    repository = _repository()
    white, _ = _build(repository)
    owner = tid("owner-4c")
    _claim(repository, owner, white)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(white.id, seed=5)
    anchor = repository.load_repertoire(session.repertoire_id)
    bundle = service.session_card_bundle(session, anchor)
    node_id = bundle[0]["targets"][0]["node_id"]
    with _pytest.raises(ValueError, match="attempt_uuid"):
        service.sync_progress(
            session.id,
            [{"node_id": node_id, "correct": True}],
            owner_user_id=owner,
        )


def test_mixed_ignores_foreign_repertoire_cards():
    repository = _repository()
    white, _ = _build(repository)
    black = _build_black(repository)
    _claim(repository, tid("owner-5"), white)
    _claim(repository, tid("owner-6"), black)  # belongs to someone else
    service = SmartTrainingService(repository, tid("owner-5"))
    session = service.start_or_resume_mixed(tid("owner-5"), seed=5)
    # Tamper: splice a card pointing into the other owner's repertoire.
    foreign_node = black.root_node.children[0].children[0]  # ...e5 (own move)
    from dataclasses import replace as dc_replace

    tampered = dc_replace(
        session,
        line_order=session.line_order
        + ["due:{0}:{1}:{2}".format(black.id, foreign_node.id, foreign_node.id)],
    )
    repository.save_training_session(tampered)
    anchor = repository.load_repertoire(session.repertoire_id)
    bundle = service.session_card_bundle(tampered, anchor)
    assert all(card["repertoire_id"] != black.id for card in bundle)
    # And a synced attempt on the foreign node never lands.
    written = service.sync_progress(
        session.id,
        [{"node_id": foreign_node.id, "correct": True, "attempt_uuid": "foreign-1"}],
        owner_user_id=tid("owner-5"),
    )
    assert written == 0
    assert (
        repository.load_training_progress(black.id, foreign_node.id, owner_user_id=tid("owner-6"))
        is None
    )


def test_postgres_concurrent_attempt_receipt():
    """A real PostgreSQL insert conflict must serialize identical retries."""
    import os
    import uuid
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    import pytest
    import sqlalchemy as sa
    from prepforge_chess.storage import sa_tables

    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL requires a real PostgreSQL server")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    schema = "train_retry_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "' + schema + '"')
    engine = sa.create_engine(url, connect_args={"options": "-c search_path=" + schema})
    try:
        sa_tables.metadata.create_all(engine)
        repo = WorkspaceRepository(engine)
        repertoire, node_ids = _build(repo)
        owner = tid("postgres-concurrent-owner")
        insert_users(engine, owner)
        _claim(repo, owner, repertoire)
        service = SmartTrainingService(repo, owner)
        session = service.start_or_resume(repertoire.id, seed=5)
        node_id = node_ids["e4"]
        attempt = {"node_id": node_id, "correct": True, "attempt_uuid": uuid.uuid4().hex}
        barrier = Barrier(2)

        def submit(payload):
            barrier.wait(timeout=10)
            return SmartTrainingService(WorkspaceRepository(engine), owner).sync_progress(
                session.id, [payload], owner_user_id=owner
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(submit, attempt)
            second = pool.submit(submit, attempt)
            results = sorted([first.result(timeout=30), second.result(timeout=30)])
            assert results == [0, 1], (
                results,
                repo.get_attempt_receipt(session.id, attempt["attempt_uuid"]),
                repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner),
                [node.id for node in repo.load_repertoire(repertoire.id).root_node.children],
            )
        progress = repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
        assert progress is not None and progress.attempts == 1
        with pytest.raises(ValueError, match="different payload"):
            service.sync_progress(session.id, [{**attempt, "correct": False}], owner_user_id=owner)
        assert repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner).attempts == 1
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql('DROP SCHEMA "' + schema + '" CASCADE')
        admin.dispose()


def test_sync_read_modify_write_happens_inside_the_transaction(monkeypatch):
    """Structural guard for the smart-sync lost update fix.

    The progress row must be read-modify-written INSIDE the attempt's transaction
    under a row lock — never snapshotted before it. A pre-transaction snapshot is
    exactly the bug: a concurrent attempt (different attempt_uuid, same node)
    committing in that window was overwritten by values computed from the stale
    snapshot. The real interleaving runs on PostgreSQL in
    ``test_postgres_concurrent_sync_different_uuids_do_not_lose_updates``; this
    test pins the transactional read-modify-write shape deterministically."""
    repository = _repository()
    white, _ = _build(repository)
    owner = tid("owner-lost-update")
    _claim(repository, owner, white)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(white.id, seed=5)
    anchor = repository.load_repertoire(session.repertoire_id)
    bundle = service.session_card_bundle(session, anchor)
    node_id = bundle[0]["targets"][0]["node_id"]

    def fail_snapshot(self, repertoire_id, target_node_id, *, owner_user_id):
        raise AssertionError(
            "sync must not snapshot training progress outside its transaction"
        )

    original_lock = WorkspaceRepository.lock_training_progress
    locked = {"inside": False}

    def tracking_lock(self, conn, **kwargs):
        assert conn.in_transaction(), "locked read must run inside the attempt transaction"
        locked["inside"] = True
        return original_lock(self, conn, **kwargs)

    monkeypatch.setattr(WorkspaceRepository, "load_training_progress", fail_snapshot)
    monkeypatch.setattr(WorkspaceRepository, "lock_training_progress", tracking_lock)
    written = service.sync_progress(
        session.id,
        [{"node_id": node_id, "correct": True, "attempt_uuid": "slow-uuid"}],
        owner_user_id=owner,
    )
    assert written == 1
    assert locked["inside"]

    monkeypatch.undo()
    progress = repository.load_training_progress(white.id, node_id, owner_user_id=owner)
    assert progress is not None
    assert progress.attempts == 1
    assert progress.correct_attempts == 1


def test_postgres_interleaved_attempts_never_lose_an_update():
    """Deterministic interleaving on real PostgreSQL: a second attempt committing
    between the first attempt's progress read and its write must not be lost.

    The seam replays exactly that window — the racing attempt commits two
    attempts fully, then this attempt proceeds. The fixed flow reads the progress
    row locked INSIDE its transaction (after the racing commit), so all three
    attempts accumulate; the legacy snapshot-then-write flow overwrote the racing
    attempts with values computed from its stale snapshot."""
    import os
    import uuid

    import pytest
    import sqlalchemy as sa
    from prepforge_chess.storage import sa_tables

    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL requires a real PostgreSQL server")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    schema = "train_interleave_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "' + schema + '"')
    engine = sa.create_engine(url, connect_args={"options": "-c search_path=" + schema})
    try:
        sa_tables.metadata.create_all(engine)
        repo = WorkspaceRepository(engine)
        repertoire, node_ids = _build(repo)
        owner = tid("postgres-interleave-owner")
        insert_users(engine, owner)
        _claim(repo, owner, repertoire)
        service = SmartTrainingService(repo, owner)
        session = service.start_or_resume(repertoire.id, seed=5)
        node_id = node_ids["e4"]

        raced = {"done": False}
        original_load = WorkspaceRepository.load_training_progress
        original_lock = WorkspaceRepository.lock_training_session

        def racing_attempts():
            raced["done"] = True
            return SmartTrainingService(WorkspaceRepository(engine), owner).sync_progress(
                session.id,
                [
                    {"node_id": node_id, "correct": True, "attempt_uuid": "racer-pg-1"},
                    {"node_id": node_id, "correct": True, "attempt_uuid": "racer-pg-2"},
                ],
                owner_user_id=owner,
            )

        def snapshot_then_race(self, repertoire_id, target_node_id, *, owner_user_id):
            # Legacy seam: snapshot taken, racing attempts commit, caller proceeds
            # on the stale snapshot and blind-overwrites the racing update.
            value = original_load(
                self, repertoire_id, target_node_id, owner_user_id=owner_user_id
            )
            if not raced["done"]:
                racing_attempts()
            return value

        def race_then_lock(self, conn, **kwargs):
            # Race before the batch takes its first session lock. A racing
            # sync inside the progress lock would now correctly block on this
            # batch, making synchronous test injection deadlock.
            if not raced["done"]:
                racing_attempts()
            return original_lock(self, conn, **kwargs)

        monkeypatch = pytest.MonkeyPatch()
        try:
            monkeypatch.setattr(
                WorkspaceRepository, "load_training_progress", snapshot_then_race
            )
            monkeypatch.setattr(WorkspaceRepository, "lock_training_session", race_then_lock)
            written = service.sync_progress(
                session.id,
                [{"node_id": node_id, "correct": True, "attempt_uuid": "slow-pg"}],
                owner_user_id=owner,
            )
        finally:
            monkeypatch.undo()
        assert written == 1
        progress = repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
        assert progress is not None
        assert progress.attempts == 3  # 2 racing + 1 slow — no lost update
        assert progress.correct_attempts == 3
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql('DROP SCHEMA "' + schema + '" CASCADE')
        admin.dispose()


def test_postgres_concurrent_sync_different_uuids_do_not_lose_updates():
    """Real PostgreSQL: racing attempts with different UUIDs on the same node must
    ALL land — a row-locked read-modify-write, no lost update.

    Six racers on purpose: the fixed code is deterministic-green (the row lock
    serialises the read-modify-write), while a snapshot-then-write regression
    loses updates under this much parallelism with near certainty."""
    import os
    import uuid
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    import pytest
    import sqlalchemy as sa
    from prepforge_chess.storage import sa_tables

    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL requires a real PostgreSQL server")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    schema = "train_lost_upd_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "' + schema + '"')
    engine = sa.create_engine(url, connect_args={"options": "-c search_path=" + schema})
    try:
        sa_tables.metadata.create_all(engine)
        repo = WorkspaceRepository(engine)
        repertoire, node_ids = _build(repo)
        owner = tid("postgres-lost-update-owner")
        insert_users(engine, owner)
        _claim(repo, owner, repertoire)
        service = SmartTrainingService(repo, owner)
        session = service.start_or_resume(repertoire.id, seed=5)
        node_id = node_ids["e4"]
        racers = 6
        attempts = [
            {
                "node_id": node_id,
                "correct": index % 2 == 0,
                "attempt_uuid": uuid.uuid4().hex,
            }
            for index in range(racers)
        ]
        barrier = Barrier(racers)

        def submit(payload):
            barrier.wait(timeout=10)
            return SmartTrainingService(WorkspaceRepository(engine), owner).sync_progress(
                session.id, [payload], owner_user_id=owner
            )

        with ThreadPoolExecutor(max_workers=racers) as pool:
            futures = [pool.submit(submit, payload) for payload in attempts]
            results = [future.result(timeout=60) for future in futures]
        assert results == [1] * racers, (
            results,
            repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner),
        )
        progress = repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
        assert progress is not None
        assert progress.attempts == racers  # every attempt landed — no lost update
        assert progress.correct_attempts == racers // 2
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql('DROP SCHEMA "' + schema + '" CASCADE')
        admin.dispose()


def test_sync_persists_the_session_without_a_blind_row_save(monkeypatch):
    """Structural guard for the smart-sync session clobber fix.

    ``sync_progress`` must persist session state transactionally — a locked
    read-modify-write committed together with the attempt — never via a blind
    ``save_training_session`` of an in-memory snapshot. That whole-row save is
    exactly the bug: a concurrent sync's session update (mistakes, mastered
    nodes, position) committed in between was overwritten wholesale. The real
    interleaving runs on PostgreSQL in
    ``test_postgres_interleaved_session_updates_never_lose_one``; this pins the
    shape deterministically on SQLite."""
    repository = _repository()
    white, ids = _build(repository)
    owner = tid("owner-session-clobber")
    _claim(repository, owner, white)
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(white.id, seed=5)
    node_id = ids["e4"]
    first_card = session.line_order[0]

    def fail_blind_save(self, target):
        raise AssertionError(
            "sync must not save the session outside its own transactions"
        )

    monkeypatch.setattr(WorkspaceRepository, "save_training_session", fail_blind_save)
    written = service.sync_progress(
        session.id,
        [{"node_id": node_id, "correct": False, "attempt_uuid": "sess-1"}],
        card_index=0,
        state_version=session.state_version,
        queue=[first_card, "garbage-not-a-card"],
        owner_user_id=owner,
    )
    assert written == 1
    monkeypatch.undo()

    stored = repository.load_training_session(session.id)
    assert stored is not None
    assert node_id in stored.mistakes
    assert stored.line_order == [first_card]  # malformed queue entries dropped
    assert stored.current_index == 0
    assert stored.current_node_id is None


def test_postgres_interleaved_session_updates_never_lose_one():
    """Deterministic interleaving on real PostgreSQL: a second sync committing
    between the first sync's session snapshot and its session write must not
    clobber session state.

    The seam replays exactly that window — the racing sync commits two attempts
    fully (one wrong on another node, one correct on the slow attempt's node),
    then the slow attempt proceeds. The fixed flow rereads the session row
    locked INSIDE its transaction (after the racing commit) and merges, so both
    attempts land in progress AND both session updates survive; the legacy
    snapshot-then-upsert flow overwrote the racing sync's session state with
    values computed from its stale snapshot."""
    import os
    import uuid

    import pytest
    import sqlalchemy as sa
    from prepforge_chess.storage import sa_tables

    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL requires a real PostgreSQL server")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    schema = "train_sess_il_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "' + schema + '"')
    engine = sa.create_engine(url, connect_args={"options": "-c search_path=" + schema})
    try:
        sa_tables.metadata.create_all(engine)
        repo = WorkspaceRepository(engine)
        repertoire, node_ids = _build(repo)
        owner = tid("postgres-session-ileave-owner")
        insert_users(engine, owner)
        _claim(repo, owner, repertoire)
        service = SmartTrainingService(repo, owner)
        session = service.start_or_resume(repertoire.id, seed=5)
        node_x = node_ids["e4"]
        node_y = node_ids["d4"]

        raced = {"done": False}
        original_lock = WorkspaceRepository.lock_training_session

        def racing_sync():
            raced["done"] = True
            return SmartTrainingService(WorkspaceRepository(engine), owner).sync_progress(
                session.id,
                [
                    {"node_id": node_x, "correct": True, "attempt_uuid": "racer-sess-1"},
                    {"node_id": node_y, "correct": False, "attempt_uuid": "racer-sess-2"},
                ],
                owner_user_id=owner,
            )

        def race_then_lock(self, conn, **kwargs):
            # The racing sync commits in the window between this call's session
            # snapshot and its session write — the exact legacy clobber window.
            if not raced["done"]:
                racing_sync()
            return original_lock(self, conn, **kwargs)

        monkeypatch = pytest.MonkeyPatch()
        try:
            monkeypatch.setattr(WorkspaceRepository, "lock_training_session", race_then_lock)
            written = service.sync_progress(
                session.id,
                [{"node_id": node_x, "correct": False, "attempt_uuid": "slow-sess"}],
                owner_user_id=owner,
            )
        finally:
            monkeypatch.undo()
        assert written == 1

        # Progress keeps BOTH updates (racing + slow) on the shared node.
        progress_x = repo.load_training_progress(repertoire.id, node_x, owner_user_id=owner)
        assert progress_x is not None
        assert progress_x.attempts == 2
        assert progress_x.correct_attempts == 1
        progress_y = repo.load_training_progress(repertoire.id, node_y, owner_user_id=owner)
        assert progress_y is not None and progress_y.attempts == 1

        # And the session keeps BOTH mistakes — the racing one not clobbered.
        stored = repo.load_training_session(session.id)
        assert stored is not None
        assert sorted(stored.mistakes) == sorted([node_x, node_y])
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql('DROP SCHEMA "' + schema + '" CASCADE')
        admin.dispose()


def test_postgres_concurrent_sync_session_state_keeps_every_update():
    """Real PostgreSQL: racing syncs with different attempt UUIDs must ALL leave
    their session trace — a row-locked read-modify-write on the session row, no
    clobbered mistakes.

    Six racers on distinct nodes on purpose: the fixed code is
    deterministic-green (the session row lock serialises the merges), while a
    snapshot-then-upsert regression keeps only one writer's mistakes with near
    certainty under this much parallelism."""
    import os
    import uuid
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    import pytest
    import sqlalchemy as sa
    from prepforge_chess.storage import sa_tables

    url = os.getenv("TEST_POSTGRES_URL")
    if not url:
        pytest.skip("TEST_POSTGRES_URL requires a real PostgreSQL server")
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    schema = "train_sess_race_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql('CREATE SCHEMA "' + schema + '"')
    engine = sa.create_engine(url, connect_args={"options": "-c search_path=" + schema})
    try:
        sa_tables.metadata.create_all(engine)
        repo = WorkspaceRepository(engine)
        repertoire, node_ids = _build(repo)
        owner = tid("postgres-session-race-owner")
        insert_users(engine, owner)
        _claim(repo, owner, repertoire)
        service = SmartTrainingService(repo, owner)
        session = service.start_or_resume(repertoire.id, seed=5)
        # Only the trainer's own moves have a card. Keep six distinct racers.
        c4 = add_move(OpeningBuilderService(repo), repertoire.id, repertoire.root_node.id, "c2c4", is_user_prepared_move=True,
        )
        race_nodes = [node_ids[key] for key in ("e4", "nf3", "bb5", "d4", "c4")] + [c4.id]
        racers = len(race_nodes)
        attempts = [
            {"node_id": node_id, "correct": False, "attempt_uuid": uuid.uuid4().hex}
            for node_id in race_nodes
        ]
        barrier = Barrier(racers)

        def submit(payload):
            barrier.wait(timeout=10)
            return SmartTrainingService(WorkspaceRepository(engine), owner).sync_progress(
                session.id, [payload], owner_user_id=owner
            )

        with ThreadPoolExecutor(max_workers=racers) as pool:
            futures = [pool.submit(submit, payload) for payload in attempts]
            results = [future.result(timeout=60) for future in futures]
        assert results == [1] * racers

        # Every attempt's progress landed …
        for node_id in race_nodes:
            progress = repo.load_training_progress(repertoire.id, node_id, owner_user_id=owner)
            assert progress is not None and progress.attempts == 1, node_id
        # … and every attempt's session update survived — nothing clobbered.
        stored = repo.load_training_session(session.id)
        assert stored is not None
        assert sorted(stored.mistakes) == sorted(race_nodes)
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql('DROP SCHEMA "' + schema + '" CASCADE')
        admin.dispose()


def test_sync_batch_rolls_back_on_later_uuid_collision():
    repo = _repository()
    rep, ids = _build(repo)
    service = SmartTrainingService(repo, tid("t-owner"))
    session = service.start_or_resume(rep.id)
    service.sync_progress(session.id, [{"node_id": ids["e4"], "correct": True, "attempt_uuid": "taken"}], owner_user_id=tid("t-owner"))
    before = repo.load_training_session(session.id)
    with pytest.raises(ValueError, match="different payload"):
        service.sync_progress(session.id, [
            {"node_id": ids["d4"], "correct": False, "attempt_uuid": "new"},
            {"node_id": ids["e4"], "correct": False, "attempt_uuid": "taken"},
        ], owner_user_id=tid("t-owner"))
    assert repo.get_attempt_receipt(session.id, "new") is None
    assert repo.load_training_session(session.id) == before


def test_sync_old_generation_grades_answers_but_keeps_rebuilt_session():
    """Another device rebuilt the queue while this one trained offline: the
    old answers still grade (exactly once), the rebuilt session is untouched
    and the old position is not applied."""
    repo = _repository()
    rep, ids = _build(repo)
    owner = tid("t-owner")
    service = SmartTrainingService(repo, owner)
    old = service.start_or_resume(rep.id)
    rebuilt = service.start_or_resume(rep.id, fresh=True)
    assert old.id == rebuilt.id
    late = [{"node_id": ids["e4"], "correct": False, "attempt_uuid": "late"}]
    for _ in range(2):  # a lost response retries the same attempt
        service.sync_progress(old.id, late, card_index=999, queue=[], state_version=old.state_version,
            session_generation=old.created_at.isoformat(), owner_user_id=owner)
        assert service.sync_state_applied is False
    assert repo.get_attempt_receipt(old.id, "late") is not None
    progress = repo.load_training_progress(rep.id, ids["e4"], owner_user_id=owner)
    assert (progress.attempts, progress.correct_attempts) == (1, 0)
    assert repo.load_training_session(old.id) == rebuilt


def test_sync_grades_answers_from_a_repertoire_the_rebuilt_queue_left_out():
    """A mixed queue rebuilt elsewhere may hold none of the old queue's
    repertoires; answers on any repertoire the owner can train still count."""
    repo = _repository()
    white, ids = _build(repo)
    black = _build_black(repo)
    owner = tid("t-owner")
    insert_users(repo.engine, owner)
    _claim(repo, owner, white, black)
    service = SmartTrainingService(repo, owner)
    session = service.start_or_resume(black.id)
    rebuilt = service.start_or_resume(black.id, fresh=True)
    service.sync_progress(session.id, [{"node_id": ids["d4"], "correct": True, "attempt_uuid": "w1"}],
        session_generation=session.created_at.isoformat(), owner_user_id=owner)
    assert repo.load_training_progress(white.id, ids["d4"], owner_user_id=owner).attempts == 1
    assert repo.load_training_session(session.id) == rebuilt
    stranger = SmartTrainingService(repo, tid("t-stranger"))
    stranger_rep = _build_black(repo)
    _claim(repo, tid("t-stranger"), stranger_rep)
    theirs = stranger.start_or_resume(stranger_rep.id)
    stranger.sync_progress(theirs.id, [{"node_id": ids["e4"], "correct": True, "attempt_uuid": "x"}],
        owner_user_id=tid("t-stranger"))
    assert repo.load_training_progress(white.id, ids["e4"], owner_user_id=tid("t-stranger")) is None


def test_due_windows_equal_two_mastery_queries_in_one_statement():
    from sqlalchemy import event
    repository = _repository()
    repertoire, ids = _build(repository)
    repository.save_repertoire(repertoire, owner_user_id=tid("t-owner"))
    rows = [_due(ids[key]) for key in ["e4", "nf3", "bb5", "d4", "c4"]]
    rows[1].due_at = NOW + timedelta(hours=12)
    rows[2].due_at = NOW + timedelta(hours=30)
    rows[3].correct_attempts = 0  # weak takes priority over due
    rows[3].stability = 0.5
    _seed_progress(repository, repertoire.id, rows)
    store_node(repository, ids["d5"], is_enabled=0)
    expected_now = repository.due_counts_by_repertoire(tid("t-owner"), now=NOW)
    until = NOW + timedelta(hours=24)
    expected_until = repository.due_counts_by_repertoire(tid("t-owner"), now=until)
    statements = []
    def collect(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)
    event.listen(repository.engine, "before_cursor_execute", collect)
    try:
        actual = repository.active_card_counts(
            tid("t-owner"), repertoire_ids={repertoire.id}, now=NOW, until=until,
        )
    finally:
        event.remove(repository.engine, "before_cursor_execute", collect)
    assert actual["due"] == expected_now[repertoire.id]
    assert actual["due_until"] == expected_until[repertoire.id]
    assert len(statements) == 1


def test_line_card_autoplays_known_moves_and_grades_only_its_targets():
    """e4 and Bb5 due, Nf3 known: the bundle asks e4 (from move 1), then
    auto-plays Nf3 Nc6 after the e5 reply and asks Bb5. Nf3 is never a target,
    so it is never graded."""
    repository = _repository()
    repertoire, ids = _build(repository)
    _seed_progress(
        repository,
        repertoire.id,
        [_due(ids["e4"]), _due(ids["bb5"])] + [_mastered(ids[k]) for k in ("nf3", "d4", "c4")],
    )
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5, session_size=2)
    [card] = service.session_card_bundle(session, repertoire)
    first, second = card["targets"]
    assert [first["san"], second["san"]] == ["e4", "Bb5"]
    assert first["run_in"] == [] and first["reply"]["san"] == "e5"
    assert [m["san"] for m in second["run_in"]] == ["Nf3", "Nc6"]
    assert second["start_fen"] == first["reply"]["fen_after"]
    # Resumed on Bb5, the prompt plays the known moves between the two.
    service.sync_progress(session.id, [], card_index=0, target_index=1, queue=session.line_order,
                          state_version=session.state_version)
    prompt = service.current_prompt(session.id)
    assert prompt.expected_move_san == "Bb5"
    assert [n.move.san for n in prompt.run_in] == ["Nf3", "Nc6"]


def test_bundle_lists_another_repertoire_move_as_an_alternative():
    """e4 and d4 are both White first moves here: the bundle lists the other
    one, so the local session accepts it ungraded."""
    repository = _repository()
    repertoire, ids = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5)
    prompt = service.current_prompt(session.id)
    first = {ids["e4"]: "d2d4", ids["d4"]: "e2e4"}
    if prompt.expected_node_id not in first:
        pytest.skip("first card is not a first-move card")
    bundle = service.session_card_bundle(session, repertoire)
    target = next(
        t for card in bundle for t in card["targets"] if t["node_id"] == prompt.expected_node_id
    )
    assert [a["uci"] for a in target["alternatives"]] == [first[prompt.expected_node_id]]
    nf3 = next(
        (t for card in bundle for t in card["targets"] if t["node_id"] == ids["nf3"]), None
    )
    if nf3 is not None:
        assert nf3["alternatives"] == []


def test_transposed_repertoire_alternative_is_found_on_unhydrated_tree():
    """Two move orders reaching the same position keep different White replies:
    even when the session only drills one branch (loading the repertoire with
    hydrate=False), the transposed reply on the other branch is listed with
    real SAN in the bundle."""
    repository = _repository()
    builder = OpeningBuilderService(repository)
    rep = builder.create_repertoire(
        CreateRepertoireRequest(name="QGD transpositions", color=Color.WHITE)
    )
    p = rep.root_node.id
    for uci in ("d2d4", "d7d5", "c2c4", "e7e6"):
        p = add_move(builder, rep.id, p, uci).id
    nc3 = add_move(builder, rep.id, p, "b1c3")
    p2 = rep.root_node.id
    for uci in ("d2d4", "e7e6", "c2c4", "d7d5"):
        p2 = add_move(builder, rep.id, p2, uci).id
    add_move(builder, rep.id, p2, "g1f3")

    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(
        rep.id, target_node_ids=[nc3.id], only_target_nodes=True, seed=7
    )
    bundle = service.session_card_bundle(session, service.repertoire(rep.id))
    target = next(t for c in bundle for t in c["targets"] if t["node_id"] == nc3.id)
    assert target["alternatives"] == [{"uci": "g1f3", "san": "Nf3"}]


def test_smart_queue_hydrates_only_the_paths_it_serves(monkeypatch):
    """Queue planning needs structure and side/ply only; SAN/FEN replay belongs
    to the handful of card paths the response actually ships, not every branch."""
    repository = _repository()
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(name="Wide smart", color=Color.WHITE)
    )
    sequences = [
        ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"],
        ["d2d4", "d7d5", "c2c4", "e7e6", "b1c3", "g8f6", "c1g5", "f8e7"],
        ["c2c4", "e7e5", "b1c3", "b8c6", "g2g3", "g8f6", "f1g2", "f8b4"],
        ["g1f3", "d7d5", "g2g3", "c7c6", "f1g2", "g8f6", "e1g1", "c8g4"],
    ]
    total_moves = 0
    for sequence in sequences:
        parent = repertoire.root_node.id
        for uci in sequence:
            parent = add_move(builder, repertoire.id, parent, uci).id
            total_moves += 1

    from prepforge_chess.storage import codec
    real_replay = codec._replay_on_board
    calls = 0

    def counting_replay(*args, **kwargs):
        nonlocal calls
        calls += 1
        return real_replay(*args, **kwargs)

    monkeypatch.setattr(codec, "_replay_on_board", counting_replay)
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5, session_size=4)
    assert service.current_prompt(session.id) is not None
    assert service.session_card_bundle(session, service.repertoire(repertoire.id))
    assert calls < total_moves // 2


# ---- review of PR 323: retries and recorded misses across resume ------------


def test_a_synced_retry_card_stays_an_ungraded_retry_after_resume():
    repository = _repository()
    repertoire, ids = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    session = service.start_or_resume(repertoire.id, seed=5)
    retry = f"due:{repertoire.id}:{ids['e4']}:retry"
    service.sync_progress(session.id, [], card_index=0, queue=[retry, *session.line_order],
                          state_version=session.state_version)
    resumed = SmartTrainingService(repository, tid("t-owner"))
    again = resumed.start_or_resume(repertoire.id)
    assert resumed.resumed and again.line_order[0] == retry
    assert resumed.session_card_bundle(again, repertoire)[0]["retry"] is True


def test_a_miss_recorded_mid_session_comes_next_on_resume():
    from prepforge_chess.services.workflows import record_forgotten_move_as_training_miss

    repository = _repository()
    repertoire, ids = _build(repository)
    session = SmartTrainingService(repository, tid("t-owner")).start_or_resume(
        repertoire.id, seed=5, session_size=2)
    queued = {t for raw in session.line_order for t in decode_card(raw).target_ids}
    assert ids["c4"] not in queued
    record_forgotten_move_as_training_miss(repository, repertoire.id, ids["c4"], tid("t-owner"))
    service = SmartTrainingService(repository, tid("t-owner"))
    resumed = service.start_or_resume(repertoire.id)
    assert service.resumed and resumed.id == session.id
    assert decode_card(resumed.line_order[resumed.current_index]).target_ids == (ids["c4"],)
    assert service.preview(tid("t-owner"), repertoire.id)["cards"] == len(resumed.line_order)


def test_a_recorded_miss_in_the_last_repertoire_still_leads_a_mixed_session():
    from prepforge_chess.services.workflows import record_forgotten_move_as_training_miss

    repository = _repository()
    owner = tid("owner-reserve")
    reps = [_build_black(repository, first=m) for m in ("e2e4", "d2d4", "c2c4", "g2g3", "b2b3")]
    _claim(repository, owner, *reps)
    last = SmartTrainingService(repository, owner).active_repertoires(owner)[-1]
    missed = next(n.id for n in last.root_node.walk() if n.move is not None and n.move.uci == "b8c6")
    record_forgotten_move_as_training_miss(repository, last.id, missed, owner)
    session = SmartTrainingService(repository, owner).start_or_resume_mixed(owner, seed=5, session_size=4)
    assert decode_card(session.line_order[0]).first_target_id == missed


def test_a_recorded_miss_queued_further_on_moves_to_the_next_card_on_resume():
    from prepforge_chess.services.workflows import record_forgotten_move_as_training_miss

    repository = _repository()
    repertoire, ids = _build(repository)
    session = SmartTrainingService(repository, tid("t-owner")).start_or_resume(repertoire.id, seed=5)
    last = decode_card(session.line_order[-1])
    assert len(session.line_order) > 1
    record_forgotten_move_as_training_miss(repository, repertoire.id, last.target_ids[-1], tid("t-owner"))
    service = SmartTrainingService(repository, tid("t-owner"))
    resumed = service.start_or_resume(repertoire.id)
    assert resumed.line_order == [session.line_order[-1], *session.line_order[:-1]]
    assert service.leading == [session.line_order[-1]]


def test_a_repeated_resume_still_names_the_misses_it_already_moved_up():
    # The first Start moved the miss up but its response was lost: the second
    # Start must still name that card, or the client restores its stale order.
    from prepforge_chess.services.workflows import record_forgotten_move_as_training_miss

    repository = _repository()
    repertoire, ids = _build(repository)
    session = SmartTrainingService(repository, tid("t-owner")).start_or_resume(repertoire.id, seed=5)
    record_forgotten_move_as_training_miss(
        repository, repertoire.id, decode_card(session.line_order[-1]).target_ids[-1], tid("t-owner"))
    first = SmartTrainingService(repository, tid("t-owner"))
    moved = first.start_or_resume(repertoire.id)
    again = SmartTrainingService(repository, tid("t-owner"))
    assert again.start_or_resume(repertoire.id).line_order == moved.line_order
    assert again.leading == first.leading == [session.line_order[-1]]


def test_sync_grades_an_answer_at_the_time_it_was_given():
    """An answer played offline and synced later is reviewed when it was
    answered: FSRS spaces the next review from that moment, not from the sync."""
    repository = _repository()
    repertoire, ids = _build(repository)
    owner = tid("t-owner")
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(repertoire.id, seed=5)
    answered = datetime.now(timezone.utc) - timedelta(days=2)
    ahead = datetime.now(timezone.utc) + timedelta(days=2)
    service.sync_progress(
        session.id,
        [
            {"node_id": ids["e4"], "correct": True, "attempt_uuid": "then", "answered_at": answered},
            {"node_id": ids["nf3"], "correct": True, "attempt_uuid": "ahead", "answered_at": ahead},
        ],
        owner_user_id=owner,
    )
    past = repository.load_training_progress(repertoire.id, ids["e4"], owner_user_id=owner)
    assert past.last_reviewed_at == answered
    # A clock running ahead never dates a review in the future.
    future = repository.load_training_progress(repertoire.id, ids["nf3"], owner_user_id=owner)
    assert future.last_reviewed_at <= datetime.now(timezone.utc)
    # A second answer dated before the stored review is graded at that review.
    service.sync_progress(
        session.id,
        [{"node_id": ids["e4"], "correct": True, "attempt_uuid": "older",
          "answered_at": answered - timedelta(days=1)}],
        owner_user_id=owner,
    )
    again = repository.load_training_progress(repertoire.id, ids["e4"], owner_user_id=owner)
    assert again.last_reviewed_at == answered and again.attempts == 2


def test_rehearsal_queues_every_own_move_in_tree_order_and_resumes():
    repository = _repository()
    repertoire, ids = _build(repository)
    owner = tid("t-owner")
    # Not due, not weak: the due queue would leave these out; a rehearsal asks them all.
    _seed_progress(repository, repertoire.id, [_mastered(ids[k]) for k in ("e4", "nf3", "bb5", "d4", "c4")])
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(repertoire.id, rehearse=True, seed=5)
    assert session.scope == "rehearse"
    targets = [t for raw in session.line_order for t in decode_card(raw).target_ids]
    assert targets == [ids[k] for k in ("e4", "nf3", "bb5", "d4", "c4")]

    # The position lands; a later Start picks the run up where it stopped.
    service.sync_progress(session.id, [], card_index=1, queue=session.line_order,
                          owner_user_id=owner, session_generation=session.created_at.isoformat(),
                          state_version=session.state_version)
    resumed = SmartTrainingService(repository, owner)
    again = resumed.start_or_resume(repertoire.id, rehearse=True)
    assert resumed.resumed and again.id == session.id and again.current_index == 1
    # It is its own session: the due queue beside it is untouched by it.
    due = SmartTrainingService(repository, owner).start_or_resume(repertoire.id, seed=5)
    assert due.id != session.id and due.scope == "repertoire"
    # Start over rebuilds the whole run.
    fresh = SmartTrainingService(repository, owner).start_or_resume(repertoire.id, rehearse=True, fresh=True)
    assert fresh.current_index == 0 and len(fresh.line_order) == len(session.line_order)


def test_rehearsal_sync_allows_recall_cards_beyond_the_normal_queue_limit(monkeypatch):
    monkeypatch.setattr("prepforge_chess.services.training_smart.MAX_SYNC_QUEUE", 2)
    repository = _repository()
    repertoire, _ = _build(repository)
    owner = tid("t-owner")
    service = SmartTrainingService(repository, owner)
    session = service.start_or_resume(repertoire.id, rehearse=True)
    recalls = [raw.replace("new:", "due:") for raw in session.line_order]
    queue = session.line_order + recalls
    assert len(queue) > 2
    service.sync_progress(session.id, [], queue=queue, card_index=1, owner_user_id=owner,
                          state_version=session.state_version)
    assert repository.load_training_session(session.id).line_order == queue
    with pytest.raises(ValueError, match="queue too long"):
        service.sync_progress(session.id, [], queue=queue * 20, owner_user_id=owner)


def test_rehearsal_is_the_whole_repertoire_only():
    repository = _repository()
    repertoire, ids = _build(repository)
    service = SmartTrainingService(repository, tid("t-owner"))
    with pytest.raises(ValueError):
        service.start_or_resume(repertoire.id, rehearse=True, target_node_ids=[ids["e4"]])
    with pytest.raises(ValueError):
        service.start_or_resume(repertoire.id, rehearse=True, branch_node_id=ids["e4"])


def test_mixed_session_deduplicates_identical_positions_on_structural_reads():
    repository = _repository()
    owner = tid("duplicate-books")
    _claim(repository, owner, _build_black(repository), _build_black(repository))
    session = SmartTrainingService(repository, owner).start_or_resume_mixed(owner)
    assert sum(len(decode_card(raw).target_ids) for raw in session.line_order) == 2


@pytest.mark.parametrize("tag, expected", [
    ("relearn", dict(stage=1, stages=2)), ("confirm", dict(stage=2, stages=2)),
])
def test_synced_retry_role_survives_on_another_device(tag, expected):
    repo = _repository()
    rep, ids = _build(repo)
    owner = tid("t-owner")
    service = SmartTrainingService(repo, owner)
    session = service.start_or_resume(rep.id)
    retry = f"due:{rep.id}:{ids['e4']}:{tag}"
    service.sync_progress(session.id, [], card_index=0, queue=[retry, *session.line_order],
                          state_version=session.state_version, owner_user_id=owner)
    other = SmartTrainingService(repo, owner)
    bundle = other.session_card_bundle(other.start_or_resume(rep.id), rep)
    assert bundle[0]["encoded"] == retry and bundle[0]["retry"]
    assert expected.items() <= bundle[0].items()
