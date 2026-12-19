"""Integration coverage for shared FSRS state across move orders and trees."""
from dataclasses import replace
from datetime import timedelta

from ids import tid
from test_lichess_departure_misses import _summary
from test_training_smart import NOW, _claim, _due, _repository

from prepforge_chess.api.routers.train import smart_summary
from prepforge_chess.core.models import Color, training_card_key
from prepforge_chess.services.opening_builder import CreateRepertoireRequest, OpeningBuilderService
from prepforge_chess.services.repertoire_export import RepertoireExportService
from prepforge_chess.services.scheduler import decode_card
from prepforge_chess.services.training_smart import SmartTrainingService
from prepforge_chess.services.workflows import (
    delete_repertoire_subtree, record_forgotten_move_as_training_miss, record_game_training_evidence,
)


OWNER = tid("shared-owner")
FIRST = "g1f3 d7d5 d2d4 g8f6 c2c4"
SECOND = "d2d4 g8f6 g1f3 d7d5 c2c4"


def _line(repo, moves):
    builder = OpeningBuilderService(repo)
    rep = builder.create_repertoire(CreateRepertoireRequest(name=moves, color=Color.WHITE))
    node = rep.root_node
    for i, move in enumerate(moves.split()):
        node = builder.add_move(rep.id, node.id, move, is_user_prepared_move=i % 2 == 0)
    _claim(repo, OWNER, rep)
    return rep.id, node.id


def test_sync_shares_one_state_and_history_across_orders_and_deletion():
    repo = _repository()
    a, b = _line(repo, FIRST), _line(repo, SECOND)
    other = _line(repo, SECOND.replace("c2c4", "g2g3"))
    service = SmartTrainingService(repo, OWNER)
    for count, (rep, node) in enumerate((a, b), 1):
        session = service.start_or_resume(rep, target_node_ids=[node], only_target_nodes=True)
        attempts = [{"node_id": node, "correct": True, "attempt_uuid": str(count)}]
        assert service.sync_progress(session.id, attempts, owner_user_id=OWNER) == 1
        assert service.sync_progress(session.id, attempts, owner_user_id=OWNER) == 0
        left = repo.load_training_progress(*a, owner_user_id=OWNER)
        right = repo.load_training_progress(*b, owner_user_id=OWNER)
        assert left.attempts == count and left.stability
        assert replace(left, node_id=b[1]) == right
        assert left.card_key == right.card_key
    assert repo.load_training_progress(*other, owner_user_id=OWNER) is None
    assert repo.load_training_progress(*b, owner_user_id=tid("someone-else")) is None
    assert len(list(repo.iter_owner_training_progress(OWNER))) == 1
    assert [r["card_key"] for r in repo.iter_owner_train_reviews(OWNER)] == [left.card_key] * 2
    for rep, node in (a, b):
        delete_repertoire_subtree(repo, rep, [node])
    recreated = _line(repo, FIRST)
    assert repo.load_training_progress(*recreated, owner_user_id=OWNER).attempts == 2


def test_dashboard_and_mixed_forecast_count_once_but_both_libraries_show_due():
    repo = _repository()
    a, b = _line(repo, FIRST), _line(repo, SECOND)
    repo.save_training_progress(a[0], _due(a[1]), owner_user_id=OWNER)
    groups = repo.mastery_counts_by_repertoire(OWNER)
    assert groups[a[0]]["due"] == groups[b[0]]["due"] == 1
    counts = repo.active_card_counts(OWNER, repertoire_ids={a[0], b[0]},
                                     now=NOW, until=NOW + timedelta(days=1))
    assert counts["trainable"] == 5
    assert counts["due"] == counts["due_until"] == 1
    summary = smart_summary(mixed=True, preview=True, owner=OWNER, repo=repo)
    assert summary["outlook"]["now"] == 1
    assert summary["health"]["due"] == 1


def test_game_import_checks_latest_review_across_move_orders():
    repo = _repository()
    a, b = _line(repo, FIRST), _line(repo, SECOND)
    games = []
    for day, (rep, node) in [(3, a), (1, b), (2, a)]:
        game = _summary(str(day), rep, node, reason="opponent_left_preparation")
        game.finished_at = f"2026-01-0{day}T12:00:00Z"
        game.matched_own_ids = [node]
        games.append(game)
    for batch in (games[:2], games, games):
        record_game_training_evidence(repo, batch, owner_user_id=OWNER, verified_usernames={"alice"})
    assert repo.load_training_progress(*b, owner_user_id=OWNER).attempts == 2
    assert len(list(repo.iter_owner_train_reviews(OWNER))) == 2


def test_identity_respects_legal_en_passant_castling_turn_and_promotion():
    fen = "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 3"
    key = training_card_key(fen, "e5e6")
    assert key != training_card_key(fen.replace("d6", "-"), "e5e6")
    no_capture = fen.replace("3pP3", "3p4")
    assert training_card_key(no_capture, "e1f1") == training_card_key(
        no_capture.replace("d6 0 3", "- 8 44"), "e1f1")
    fen = "4k3/P7/8/8/8/8/8/4K2R w K - 0 3"
    key = training_card_key(fen, "a7a8q")
    assert key != training_card_key(fen, "a7a8n")
    assert key != training_card_key(fen.replace(" K ", " - "), "a7a8q")
    assert key != training_card_key(fen.replace(" w ", " b "), "a7a8q")


def test_same_tree_transposition_uses_enabled_path_and_ignores_prepared_labels():
    repo = _repository()
    rep, first = _line(repo, FIRST)
    builder = OpeningBuilderService(repo)
    node = repo.load_repertoire(rep).root_node
    for i, move in enumerate(SECOND.split()):
        node = builder.add_move(rep, node.id, move, is_user_prepared_move=i % 2 == 1)
        if i == 1:
            opponent = node.id
    repo.save_training_progress(rep, _due(first), owner_user_id=OWNER)
    assert repo.mastery_counts_by_repertoire(OWNER)[rep]["trainable"] == 5
    builder.disable_branch(rep, first)
    assert repo.mastery_counts_by_repertoire(OWNER)[rep]["due"] == 1
    service = SmartTrainingService(repo, OWNER)
    session = service.start_or_resume(rep, session_size=1)
    assert decode_card(session.line_order[0]).target_ids == (node.id,)
    assert service.sync_progress(session.id, [
        {"node_id": opponent, "correct": True, "attempt_uuid": "opponent"},
        {"node_id": node.id, "correct": False, "attempt_uuid": "own"},
    ], owner_user_id=OWNER) == 1
    assert repo.load_training_progress(rep, first, owner_user_id=OWNER).attempts == 4


def test_miss_from_another_order_leads_resumed_queue_once():
    repo = _repository()
    a, b = _line(repo, FIRST), _line(repo, SECOND)
    before = SmartTrainingService(repo, OWNER).start_or_resume_mixed(OWNER, session_size=2, new_cap=2)
    assert not {a[1], b[1]} & {n for raw in before.line_order for n in decode_card(raw).target_ids}
    record_forgotten_move_as_training_miss(repo, *b, OWNER)
    for _ in range(2):
        service = SmartTrainingService(repo, OWNER)
        resumed = service.start_or_resume_mixed(OWNER)
        assert resumed.id == before.id
        targets = [n for raw in resumed.line_order for n in decode_card(raw).target_ids]
        assert targets[0] in (a[1], b[1])
        assert sum(n in (a[1], b[1]) for n in targets) == 1


def test_imported_pgn_and_package_derive_the_card_from_the_played_line():
    repo = _repository()
    a = _line(repo, FIRST)
    repo.save_training_progress(a[0], _due(a[1]), owner_user_id=OWNER)
    exporter = RepertoireExportService()
    pgn = exporter.import_tree_pgn("1. d4 Nf6 2. Nf3 d5 3. c4 *", name="Imported", color=Color.WHITE)
    package = exporter.export_package(pgn)
    last = next(n for n in package["nodes"] if n["move"] and n["move"]["uci"] == "c2c4")
    last["move"].update(fen_before=pgn.root_fen, side_to_move="black")
    restored = exporter.import_package(package)
    repo.save_repertoire(restored, owner_user_id=OWNER)
    progress = repo.load_training_progress(restored.id, last["id"], owner_user_id=OWNER)
    assert progress.attempts == 3
    assert progress.card_key == repo.load_training_progress(*a, owner_user_id=OWNER).card_key
