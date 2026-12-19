"""Key personal FSRS state and history by position and move."""
import sqlalchemy as sa
from alembic import op

revision = "b3d5f7091a2c"
down_revision = "a2c4e6f8b0d1"
branch_labels = None
depends_on = None


def upgrade():
    # Refuse before any DDL. The fresh schema has no node-history conversion.
    conn = op.get_bind()
    for name in ("training_progress", "train_reviews", "opening_nodes"):
        table = sa.table(name, sa.column("uci"))
        query = sa.select(sa.literal(1)).select_from(table).limit(1)
        if name == "opening_nodes":
            query = query.where(table.c.uci.is_not(None))
        if conn.scalar(query):
            raise RuntimeError(f"Shared training cards require a fresh database ({name} contains data)")
    op.add_column("opening_nodes", sa.Column("card_key", sa.Text()))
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


def downgrade():
    raise NotImplementedError("Shared training cards have no unique originating node")
