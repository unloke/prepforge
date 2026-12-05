"""Persist encrypted team invite codes so managers can view and copy active links anytime."""
import sqlalchemy as sa
from alembic import op

revision = "c8f2a4b6d8e0"
down_revision = "80b63a7c1d4e"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("DELETE FROM team_invites")
    with op.batch_alter_table("team_invites") as batch_op:
        batch_op.add_column(sa.Column("encrypted_code", sa.String(length=512), nullable=False))


def downgrade():
    with op.batch_alter_table("team_invites") as batch_op:
        batch_op.drop_column("encrypted_code")
