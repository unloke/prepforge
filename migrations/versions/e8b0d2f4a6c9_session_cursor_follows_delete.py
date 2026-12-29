"""Deleting a move, a repertoire or an account releases the sessions paused on it."""
from alembic import op

revision = "e8b0d2f4a6c9"
down_revision = "d6f8b0c2e4a7"
branch_labels = None
depends_on = None

_NAME = "training_sessions_current_node_id_fkey"


def _point(ondelete):
    # SQLite never named the constraint; the convention names it as PostgreSQL did.
    with op.batch_alter_table(
        "training_sessions", naming_convention={"fk": "%(table_name)s_%(column_0_name)s_fkey"},
    ) as batch:
        batch.drop_constraint(_NAME, type_="foreignkey")
        batch.create_foreign_key(_NAME, "opening_nodes", ["current_node_id"], ["id"], ondelete=ondelete)


def upgrade():
    _point("SET NULL")


def downgrade():
    _point(None)
