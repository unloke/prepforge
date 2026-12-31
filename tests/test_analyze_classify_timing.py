"""Batched persistence and annotation replacement."""
from __future__ import annotations

from copy import deepcopy

from sqlalchemy import delete, event, update

from prepforge_chess.core.chess_core import ChessCore
from prepforge_chess.core.models import AnalysisResult, MoveSource, utc_now
from legacy_rows import write_analysis_rows
from review_fixture import sample_review
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.database import initialize_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository


def _game_two_moves(core: ChessCore):
    game = core.import_single_pgn(
        '[White "a"]\n[Black "b"]\n\n1. e4 e5 *\n', source=MoveSource.IMPORTED_PGN
    )
    return game


def _classified_game(core):
    """A 20-ply game with one deterministic client evaluation per position."""
    from prepforge_chess.core.models import MoveSource as _MS

    base = core.import_single_pgn(
        '[White "a"]\n[Black "b"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 '
        "5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 *\n",
        source=_MS.IMPORTED_PGN,
    )
    game = base
    fens: dict[str, dict] = {}
    for i, move in enumerate(game.moves):
        cp = 20 + ((i * 37) % 120) - 60
        best = move.uci if i % 3 == 0 else "a2a3"
        for fen in (move.fen_before, move.fen_after):
            fens.setdefault(
                fen, {"depth": 10, "score_cp": cp, "mate_in": None, "best_move_uci": best, "pv": []}
            )
    return game, fens


def _annotated_80(game, result):
    """The 20 classified moves four times over: the shape of a long game's save."""
    out = []
    ply = 0
    while len(out) < 80:
        for m in result.move_results:
            ply += 1
            dup = deepcopy(m)
            dup.ply = ply
            out.append(dup)
            if len(out) >= 80:
                break
    return out


def _snapshot(moves):
    return [
        (
            m.ply,
            m.uci,
            m.classification.value,
            m.comment,
            # A-04: the classification explanation lives in generated_comment
            # (replaced on re-analysis, never appended to the user's note).
            m.generated_comment,
            m.best_move_uci,
            m.engine_eval_before.score_cp if m.engine_eval_before else None,
            m.engine_eval_after.score_cp if m.engine_eval_after else None,
            m.best_move_eval.score_cp if m.best_move_eval else None,
        )
        for m in moves
    ]


class _StatementCounter:
    """Count SQL statements executed against an engine (deterministic query-count
    contract — no wall-clock thresholds)."""

    def __init__(self, engine):
        self.count = 0
        event.listen(engine, "before_cursor_execute", self._hook)

    def _hook(self, conn, cursor, statement, parameters, context, executemany):
        self.count += 1

    def reset(self):
        self.count = 0


def _repo_with_counter(tmp_path, name="timing.sqlite3"):
    engine = initialize_database(tmp_path / name)
    repo = WorkspaceRepository(engine)
    counter = _StatementCounter(engine)
    return repo, counter


def test_an_analysis_is_saved_as_its_snapshot_alone(tmp_path):
    """Three statements whatever the game's length, and nothing per move, evaluation
    or position. The snapshot gives back all of it."""
    core = ChessCore()
    game, fens = _classified_game(core)
    result = sample_review(
        deepcopy(game), dict(fens), engine_name="t", depth=10
    )
    assert len(result.move_results) == 20

    repo, counter = _repo_with_counter(tmp_path, "batched.sqlite3")
    repo.save_game(game)
    counter.reset()
    repo.save_game(game, result)
    assert counter.count == 3

    saved = repo.load_latest_analysis_result(game.id)
    assert _snapshot(saved.move_results) == _snapshot(result.move_results)
    with repo.engine.connect() as conn:
        for table in ("moves", "engine_evaluations", "positions"):
            assert conn.exec_driver_sql(f"SELECT COUNT(*) FROM {table}").scalar_one() == 0, table

    wide = deepcopy(result)
    wide.move_results = _annotated_80(game, result)
    counter.reset()
    repo.save_game(game, wide)
    assert counter.count == 3


def test_the_account_export_explains_each_move_from_the_latest_analysis(tmp_path):
    """An analysis saved before the snapshot was the only copy left its explanations in
    ``moves``. They still export where no snapshot can be read; the latest run wins."""
    core = ChessCore()
    repo, _ = _repo_with_counter(tmp_path, "export.sqlite3")
    games = [core.import_single_pgn(f"1. e4 {{Mine}} {reply} *") for reply in ("e5", "c5", "e6")]
    for game in games:
        repo.save_game(game)
        with repo.engine.begin() as conn:
            conn.execute(delete(t.moves).where(t.moves.c.game_id == game.id))
        for move in game.moves:
            move.generated_comment = "old"
        write_analysis_rows(repo, game)
    analysed, unreadable, untouched = games
    for game in (analysed, unreadable):
        for move in game.moves:
            move.generated_comment = "new"
        repo.save_game(game, AnalysisResult(
            game_id=game.id, analyzed_at=utc_now(), engine="t", depth=10, move_results=game.moves,
            summary={}, critical_ply=[]))
    with repo.engine.begin() as conn:
        conn.execute(update(t.analysis_results).where(t.analysis_results.c.game_id == unreadable.id).values(move_results=None))
    comments = {game.id: [move.generated_comment for move in game.moves] for game in repo.iter_games(render_pgn=True)}
    assert comments == {analysed.id: ["new"] * 2, unreadable.id: ["old"] * 2, untouched.id: ["old"] * 2}
    assert "new" in repo.load_game(analysed.id, render_pgn=True).pgn


def test_reanalysis_replaces_annotations_without_dupes(tmp_path):
    """Re-analyzing the same game replaces move annotations deterministically:
    no duplicate (game_id, ply) rows, no stale classifications, analysis
    history still appends a new row.

    Uses a REAL 20-ply legal game (not the 80-annotation save-shape fixture)
    so the re-analysis round-trips through load_game identically."""
    from prepforge_chess.core.models import MoveSource as _MS

    core = ChessCore()
    legal = core.import_single_pgn(
        '[White "a"]\n[Black "b"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 '
        "5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Nb8 10. d4 Nbd7 *\n",
        source=_MS.IMPORTED_PGN,
    )
    legal_fens: dict[str, dict] = {}
    for i, move in enumerate(legal.moves):
        cp = 20 + ((i * 37) % 120) - 60
        best = move.uci if i % 3 == 0 else "a2a3"
        for fen in (move.fen_before, move.fen_after):
            legal_fens.setdefault(
                fen, {"depth": 10, "score_cp": cp, "mate_in": None, "best_move_uci": best, "pv": []}
            )
    repo, _ = _repo_with_counter(tmp_path, "reanalysis.sqlite3")

    first = sample_review(deepcopy(legal), dict(legal_fens), engine_name="t", depth=10)
    first_game = deepcopy(legal)
    first_game.moves = list(first.move_results)
    repo.save_game(first_game, first)
    loaded = repo.load_game(legal.id)
    assert loaded is not None
    before = _snapshot(repo.load_latest_analysis_result(legal.id).move_results)
    assert len(before) == 20

    altered_fens = dict(legal_fens)
    some_fen = legal.moves[10].fen_after
    altered_fens[some_fen] = {"depth": 10,
        "score_cp": -600,
        "mate_in": None,
        "best_move_uci": legal.moves[10].uci,
        "pv": [],
    }
    second = sample_review(deepcopy(legal), altered_fens, engine_name="t", depth=10)
    second_game = deepcopy(loaded)
    second_game.moves = list(second.move_results)
    repo.save_game(second_game, second)

    after_game = repo.load_game(legal.id)
    assert after_game is not None
    assert len(after_game.moves) == 20
    assert [m.ply for m in after_game.moves] == list(range(1, 21))
    latest = repo.load_latest_analysis_result(legal.id).move_results
    assert _snapshot(latest) != before
    assert _snapshot(latest) == _snapshot(second.move_results)
