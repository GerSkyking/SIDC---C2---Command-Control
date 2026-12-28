"""Remember which direct chats a user has hidden."""
import sqlalchemy as sa
from alembic import op

revision = "0055_chat_hidden"
down_revision = "0054_oidc_access_catchup"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Auf frischen Datenbanken bringt die Baseline (Modelle) die Spalte schon mit.
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("conversation_members")}
    if "hidden_at" not in cols:
        op.add_column("conversation_members", sa.Column("hidden_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("conversation_members") as batch:
        batch.drop_column("hidden_at")
