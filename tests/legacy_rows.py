"""The rows an analysis wrote before its snapshot was the only copy."""
from sqlalchemy import insert, select

from prepforge_chess.storage import sa_tables as t

SLOTS = {"engine_eval_before": "engine_eval_before_id", "engine_eval_after": "engine_eval_after_id",
         "best_move_eval": "best_move_eval_id"}


def write_analysis_rows(repo, game) -> None:
    """One ``moves`` row per ply of a stored game, with its evaluations and positions."""
    with repo.engine.begin() as conn:
        ids = repo.save_engine_evaluations_batched(conn, (
            ((move.ply, name), getattr(move, name),
             move.fen_after if name == "engine_eval_after" else move.fen_before)
            for move in game.moves for name in SLOTS
        ))
        for move in game.moves:
            conn.execute(insert(t.moves).values(
                game_id=game.id, ply=move.ply, classification=move.classification.value, source=move.source.value,
                generated_comment=move.generated_comment,
                **{column: ids.get((move.ply, name)) for name, column in SLOTS.items()},
            ))


def stored_evaluations(repo, slot) -> list:
    """The evaluation each ``moves`` row names in ``slot``, in ply order."""
    column = t.moves.c[SLOTS[slot]]
    with repo.engine.connect() as conn:
        ids = conn.scalars(select(column).order_by(t.moves.c.ply)).all()
        found = repo._load_evaluations(conn, ids)
    return [found.get(i) for i in ids]
