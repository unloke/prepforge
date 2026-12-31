"""Training a shared repertoire is the receiver's choice.

One row says that a user trains a repertoire shared with them. Without it a share
opens the repertoire and puts nothing in anybody's queue.
"""
import sqlalchemy as sa
from alembic import op

revision = "a1d3f5b7c9e2"
down_revision = "f9c1e3a5b7d0"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "trained_shares",
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("repertoire_id", sa.Uuid(), sa.ForeignKey("repertoires.id", ondelete="CASCADE"), primary_key=True),
    )
    op.create_index("ix_trained_shares_repertoire_id", "trained_shares", ["repertoire_id"])


def downgrade():
    op.drop_table("trained_shares")
