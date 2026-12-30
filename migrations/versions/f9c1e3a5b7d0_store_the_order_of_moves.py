"""Store the order of the moves under one position.

Only a second or later move needs a number, so most rows stay as they are: empty
means first. The order in force today is the one the rows are read in.
"""
import sqlalchemy as sa
from alembic import op

revision = "f9c1e3a5b7d0"
down_revision = "e8b0d2f4a6c9"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("opening_nodes", sa.Column("sibling_order", sa.SmallInteger(), nullable=True))
    row = "ctid" if op.get_bind().dialect.name == "postgresql" else "rowid"
    op.execute(f"""
        UPDATE opening_nodes SET sibling_order = placed.n FROM (
            SELECT id, row_number() OVER (PARTITION BY parent_id ORDER BY {row}) - 1 AS n
            FROM opening_nodes WHERE parent_id IS NOT NULL
        ) AS placed WHERE placed.id = opening_nodes.id AND placed.n > 0
    """)


def downgrade():
    op.drop_column("opening_nodes", "sibling_order")
