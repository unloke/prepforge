"""Drop billing: there is no paid plan, so no plan, Stripe customer or webhook log."""
import sqlalchemy as sa
from alembic import op

revision = "a2c4e6f8b0d1"
down_revision = "f7b9d1e3a5c6"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_table("stripe_events")
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_index("ix_users_stripe_customer_id")
        batch_op.drop_column("stripe_customer_id")
        batch_op.drop_column("plan")


def downgrade():
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(sa.Column("plan", sa.String(length=16), nullable=False, server_default="free"))
        batch_op.add_column(sa.Column("stripe_customer_id", sa.String(length=64)))
        batch_op.create_index("ix_users_stripe_customer_id", ["stripe_customer_id"])
    op.create_table(
        "stripe_events",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("type", sa.String(length=120), nullable=False),
        sa.Column("processed_at", sa.DateTime(), nullable=False),
    )
