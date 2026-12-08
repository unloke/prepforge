from sqlalchemy import text

from prepforge_chess.storage.database import apply_schema, connect_database
from ids import tid


def test_mastery_recursion_seeks_the_parent_index():
    from sqlalchemy import event
    from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

    engine = connect_database()
    apply_schema(engine)
    statements = []
    def collect(_conn, _cursor, sql, params, _context, _many):
        statements.append((sql, params))
    event.listen(engine, "before_cursor_execute", collect)
    try:
        WorkspaceRepository(engine).due_counts_by_repertoire(tid("owner"))
    finally:
        event.remove(engine, "before_cursor_execute", collect)
    assert len(statements) == 1
    sql, params = statements[0]
    with engine.connect() as conn:
        plan = list(conn.exec_driver_sql("EXPLAIN QUERY PLAN " + sql, params))
    details = [row[3] for row in plan]
    # The recursion walks down from disabled nodes by parent_id...
    assert any("idx_opening_nodes_parent (parent_id=?)" in d for d in details), plan
    # ...and nothing reads opening_nodes without the repertoire index.
    assert not any(d.startswith("SCAN opening_nodes") for d in details), plan


def test_account_lifecycle_indexes_support_filter_and_order():
    engine = connect_database()
    apply_schema(engine)
    queries = [
        ("SELECT id FROM games WHERE owner_user_id='owner' ORDER BY created_at DESC, id DESC LIMIT 100",
         "idx_games_owner_created"),
        ("SELECT id FROM analysis_results WHERE game_id='game' ORDER BY analyzed_at DESC, id DESC LIMIT 1",
         "idx_analysis_results_game_latest"),
        ("SELECT COUNT(*) FROM train_attempt_receipts WHERE created_at < '2026-01-01'",
         "ix_train_attempt_receipts_created_at"),
    ]
    with engine.connect() as conn:
        for query, index in queries:
            plan = " ".join(str(row) for row in conn.execute(text("EXPLAIN QUERY PLAN " + query)))
            assert index in plan
            assert "TEMP B-TREE" not in plan
