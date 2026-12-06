"""Freigabelinks mit Zielgruppe (player | builder | zeus)

Bestehende Links bleiben gültig: Links mit ``include_builder`` (sie zeigten die Missionsbau-Phasen) werden zu
Zielgruppe ``builder``, alle anderen zu ``player``. Nichts wird gelöscht oder erweitert.
"""
import sqlalchemy as sa
from alembic import op

revision = "0057_share_audience"
down_revision = "0056_role_flags"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("public_shares")}
    if "audience" not in cols:
        with op.batch_alter_table("public_shares") as b:
            b.add_column(sa.Column("audience", sa.String(length=8), nullable=False, server_default="player"))
    op.execute("UPDATE public_shares SET audience = 'builder' WHERE include_builder = true")


def downgrade() -> None:
    with op.batch_alter_table("public_shares") as b:
        b.drop_column("audience")
