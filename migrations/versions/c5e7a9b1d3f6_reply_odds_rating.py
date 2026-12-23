"""Which strength a repertoire's reply odds were read at, and how often they changed."""
import sqlalchemy as sa
from alembic import op

revision = "c5e7a9b1d3f6"
down_revision = "b3d5f7091a2c"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("repertoires") as batch_op:
        batch_op.add_column(sa.Column("odds_rating", sa.Integer()))
        batch_op.add_column(sa.Column("odds_rev", sa.Integer(), nullable=False, server_default="0"))


def downgrade():
    with op.batch_alter_table("repertoires") as batch_op:
        batch_op.drop_column("odds_rev")
        batch_op.drop_column("odds_rating")
