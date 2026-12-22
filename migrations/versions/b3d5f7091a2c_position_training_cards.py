"""Key personal FSRS state and history by position and move."""
import sqlalchemy as sa
from alembic import op

revision = "b3d5f7091a2c"
down_revision = "a2c4e6f8b0d1"
branch_labels = None
depends_on = None


def _card_keys(conn):
    """card_key for every own move, by replaying each repertoire from its root.

    Same rule as the repository writes: a move the repertoire's side plays gets
    the position before it plus its UCI. Opponent moves and roots get none."""
    from prepforge_chess.core.board import Board
    from prepforge_chess.core.models import training_card_key

    reps = conn.execute(sa.text("SELECT id, color, root_fen FROM repertoires")).all()
    nodes = conn.execute(sa.text("SELECT id, repertoire_id, parent_id, uci FROM opening_nodes")).all()
    children = {}
    for node_id, rep_id, parent_id, uci in nodes:
        children.setdefault((rep_id, parent_id), []).append((node_id, uci))
    keys = {}
    for rep_id, color, root_fen in reps:
        side = "w" if str(color).lower() == "white" else "b"
        try:
            board = Board(root_fen)
        except Exception:
            continue  # an unreadable root keeps its nodes keyless, as before
        for root_id, _ in children.get((rep_id, None), []):
            stack = [(root_id, board.copy())]
            while stack:
                parent_id, position = stack.pop()
                before = position.fen()
                for node_id, uci in children.get((rep_id, parent_id), []):
                    if not uci or not position.is_legal(uci):
                        continue  # nothing below an unplayable move can be placed
                    if before.split()[1] == side:
                        keys[node_id] = training_card_key(before, uci)
                    after = position.copy()
                    after.push(uci)
                    stack.append((node_id, after))
    return keys


_PROGRESS_FIELDS = ("attempts", "correct_attempts", "last_reviewed_at", "due_at", "state", "step",
                    "stability", "difficulty", "lapses")
_COUNTS = ("attempts", "correct_attempts", "lapses")


def _reviewed(row):
    return (row["last_reviewed_at"] is not None, str(row["last_reviewed_at"] or ""))


def _merged_progress(rows, keys):
    """One row per owner and card. Where two repertoires taught the same move
    from the same position, the card is now shared: the latest review's FSRS
    state carries on and the counts add up."""
    merged = {}
    for row in rows:
        slot = (row["owner_user_id"], keys[row["node_id"]])
        mine = {name: row[name] for name in _PROGRESS_FIELDS}
        held = merged.get(slot)
        if held is not None:
            latest = mine if _reviewed(mine) > _reviewed(held) else held
            mine = {**latest, **{name: (held[name] or 0) + (mine[name] or 0) for name in _COUNTS}}
        merged[slot] = mine
    return [{"owner_user_id": owner, "card_key": key, **row} for (owner, key), row in merged.items()]


def upgrade():
    # Existing progress and review history move onto the position/move cards.
    conn = op.get_bind()
    keys = _card_keys(conn)
    progress = conn.execute(sa.text(
        "SELECT owner_user_id, node_id, " + ", ".join(_PROGRESS_FIELDS) + " FROM training_progress")).mappings().all()
    reviews = conn.execute(sa.text(
        "SELECT owner_user_id, node_id, rating, reviewed_at FROM train_reviews ORDER BY id")).mappings().all()
    # Progress is only ever kept on the player's own moves, which all get a
    # card. Should any row have no card, stop before changing anything, and
    # say how many, rather than drop it.
    lost = (sum(row["node_id"] not in keys for row in progress), sum(row["node_id"] not in keys for row in reviews))
    if any(lost):
        raise RuntimeError(
            f"{lost[0]} training_progress and {lost[1]} train_reviews rows are on moves with no training card; "
            "nothing was changed")
    op.add_column("opening_nodes", sa.Column("card_key", sa.Text()))
    if keys:
        conn.execute(sa.text("UPDATE opening_nodes SET card_key = :key WHERE id = :id"),
                     [{"key": key, "id": node_id} for node_id, key in keys.items()])
    op.drop_table("train_reviews")
    op.drop_table("training_progress")
    op.create_table(
        "training_progress",
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE", name="fk_training_progress_owner_user_id"), nullable=False),
        sa.Column("card_key", sa.Text(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("correct_attempts", sa.Integer(), nullable=False),
        sa.Column("last_reviewed_at", sa.DateTime(timezone=True)),
        sa.Column("due_at", sa.DateTime(timezone=True)),
        sa.Column("state", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("step", sa.Integer()),
        sa.Column("stability", sa.Float()),
        sa.Column("difficulty", sa.Float()),
        sa.Column("lapses", sa.Integer(), nullable=False, server_default="0"),
        sa.PrimaryKeyConstraint("owner_user_id", "card_key"),
    )
    op.create_table(
        "train_reviews",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("card_key", sa.Text(), nullable=False),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("idx_train_reviews_owner", "train_reviews", ["owner_user_id"])
    rows = _merged_progress(progress, keys)
    if rows:
        op.bulk_insert(sa.table("training_progress", sa.column("owner_user_id"), sa.column("card_key"),
                                *(sa.column(name) for name in _PROGRESS_FIELDS)), rows)
    history = [{"owner_user_id": r["owner_user_id"], "card_key": keys[r["node_id"]], "rating": r["rating"],
                "reviewed_at": r["reviewed_at"]} for r in reviews]
    if history:
        op.bulk_insert(sa.table("train_reviews", sa.column("owner_user_id"), sa.column("card_key"),
                                sa.column("rating"), sa.column("reviewed_at")), history)


def downgrade():
    raise NotImplementedError("Shared training cards have no unique originating node")
