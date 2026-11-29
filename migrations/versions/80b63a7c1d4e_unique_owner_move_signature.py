"""Enforce per-owner game deduplication during concurrent imports."""
from alembic import op

revision = "80b63a7c1d4e"
down_revision = "71a953683595"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_index("idx_games_owner_signature", table_name="games")
    op.create_index("idx_games_owner_signature", "games", ["owner_user_id", "move_signature"], unique=True)


def downgrade():
    op.drop_index("idx_games_owner_signature", table_name="games")
    op.create_index("idx_games_owner_signature", "games", ["owner_user_id", "move_signature"])
