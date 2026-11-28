"""Remember which direct chats a user has hidden."""
import sqlalchemy as sa
from alembic import op

revision = "0055_chat_hidden"
down_revision = "0054_oidc_access_catchup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("conversation_members", sa.Column("hidden_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("conversation_members") as batch:
        batch.drop_column("hidden_at")
