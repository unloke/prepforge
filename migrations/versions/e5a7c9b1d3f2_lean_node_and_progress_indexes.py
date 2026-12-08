"""Index opening_nodes by parent and by repertoire; drop the unused due_at index.

``(repertoire_id, parent_id)`` served the tree reads but not the
``ON DELETE CASCADE`` lookup, which asks for ``parent_id`` alone: on Postgres
every node removed from a subtree scanned the whole table, so a delete grew with
every user's trees (1,115 nodes out of 10,000: 778 ms -> 22 ms). One index per
column seeks both, and the repertoire one deduplicates to almost nothing, so the
pair is about a third smaller than the composite it replaces.

``idx_training_progress_due`` serves no query (due counts reach progress rows
through the node key) and, since every review moves ``due_at``, it kept each
progress update from being a heap-only update, rewriting all three indexes.

Revision ID: e5a7c9b1d3f2
Revises: c8f2a4b6d8e0
"""
from alembic import op

revision = "e5a7c9b1d3f2"
down_revision = "c8f2a4b6d8e0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("idx_opening_nodes_parent", "opening_nodes", ["parent_id"])
    op.create_index("idx_opening_nodes_repertoire", "opening_nodes", ["repertoire_id"])
    op.drop_index("idx_opening_nodes_repertoire_parent", table_name="opening_nodes")
    op.drop_index("idx_training_progress_due", table_name="training_progress")


def downgrade() -> None:
    op.create_index("idx_training_progress_due", "training_progress", ["due_at"])
    op.create_index(
        "idx_opening_nodes_repertoire_parent", "opening_nodes", ["repertoire_id", "parent_id"]
    )
    op.drop_index("idx_opening_nodes_repertoire", table_name="opening_nodes")
    op.drop_index("idx_opening_nodes_parent", table_name="opening_nodes")
