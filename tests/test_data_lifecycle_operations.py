import json
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, event, func, insert, select

from prepforge_chess.services.data_lifecycle import main
from prepforge_chess.services.data_lifecycle import reclaim_orphans
from prepforge_chess.services.training_smart import SmartTrainingService
from prepforge_chess.services.workflows import delete_repertoire_and_archive_training
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.receipts import RECEIPT_DAYS
from test_training_smart import _build, _claim, _repository
from ids import tid


def _answered_session():
    repo = _repository()
    rep, _ = _build(repo)
    _claim(repo, tid("owner"), rep)
    service = SmartTrainingService(repo, tid("owner"))
    session = service.start_or_resume(rep.id, seed=5)
    node = service.session_card_bundle(session, rep)[0]["targets"][0]["node_id"]
    return repo, rep, service, session, node


def _receipts(repo):
    with repo.engine.connect() as conn:
        return conn.scalar(select(func.count()).select_from(t.train_attempt_receipts))


def test_old_receipts_go_and_their_answers_still_never_score_twice():
    repo, rep, service, session, node = _answered_session()
    long_ago = datetime.now(timezone.utc) - timedelta(days=RECEIPT_DAYS + 1)
    old = {"node_id": node, "correct": True, "attempt_uuid": "old", "answered_at": long_ago}
    recent = {**old, "attempt_uuid": "recent", "answered_at": datetime.now(timezone.utc) - timedelta(days=40)}
    # 40 days offline still counts.
    assert service.sync_progress(session.id, [recent], owner_user_id=tid("owner")) == 1
    with repo.engine.begin() as conn:
        conn.execute(insert(t.train_attempt_receipts).values(
            session_id=session.id, attempt_uuid="old", node_id=node, correct=True, created_at=long_ago))
    assert reclaim_orphans(repo)["deleted"]["receipts"] == 1  # the dry run says what would go
    assert _receipts(repo) == 2
    assert reclaim_orphans(repo, dry_run=False)["deleted"]["receipts"] == 1
    assert service.sync_progress(session.id, [old, recent], owner_user_id=tid("owner")) == 0
    assert repo.load_training_progress(rep.id, node, owner_user_id=tid("owner")).attempts == 1


def test_receipts_go_with_the_repertoire_and_left_behind_ones_are_reclaimed():
    repo, rep, service, session, node = _answered_session()
    answer = {"node_id": node, "correct": True, "attempt_uuid": "a", "answered_at": datetime.now(timezone.utc)}
    service.sync_progress(session.id, [answer], owner_user_id=tid("owner"))
    delete_repertoire_and_archive_training(repo, rep.id)
    assert _receipts(repo) == 0
    with repo.engine.begin() as conn:  # as deletes left them until now
        conn.execute(delete(t.training_sessions))
        conn.execute(insert(t.train_attempt_receipts).values(
            session_id=session.id, attempt_uuid="a", node_id=node, correct=True))
    assert reclaim_orphans(repo, dry_run=False)["deleted"]["receipts"] == 1
    assert _receipts(repo) == 0


def test_operational_cli_defaults_to_dry_run(monkeypatch, capsys):
    repo = _repository()
    with repo.engine.begin() as conn:
        conn.execute(insert(t.positions).values(key=b"orphan"))
    monkeypatch.setattr("prepforge_chess.api.db.make_engine", lambda: repo.engine)
    # The in-memory engine must remain alive for the two invocations.
    monkeypatch.setattr(repo.engine, "dispose", lambda: None)
    assert main([]) == 0
    dry = json.loads(capsys.readouterr().out)
    assert dry["dry_run"] is True
    assert dry["after"]["orphan_positions"] == 1
    assert main(["--apply"]) == 0
    applied = json.loads(capsys.readouterr().out)
    assert applied["deleted"]["positions"] == 1
    assert applied["after"]["orphan_positions"] == 0


def test_cleanup_deletes_are_set_based_and_keep_latest_ties():
    repo = _repository()
    with repo.engine.begin() as conn:
        conn.execute(insert(t.positions), [{"key": f"unused-{i}".encode()} for i in range(2000)])
        conn.execute(insert(t.analysis_results), [
            {"id": f"analysis-{i:04}", "game_id": tid("game"), "analyzed_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
             "engine": "mock", "summary_json": "{}", "critical_ply": ""} for i in range(20)
        ])
    statements = []

    def collect(*args):
        statements.append(args[2])

    event.listen(repo.engine, "before_cursor_execute", collect)
    try:
        assert repo.delete_orphan_positions() == 2000
        assert repo.count_trimable_analyses(10) == 10
        assert repo.delete_trimable_analyses(10) == 10
    finally:
        event.remove(repo.engine, "before_cursor_execute", collect)
    assert len(statements) == 3
    with repo.engine.connect() as conn:
        assert set(conn.scalars(select(t.analysis_results.c.id))) == {f"analysis-{i:04}" for i in range(10, 20)}
