"""Zusatzfelder am Marker (Menge, Typ, Geschwindigkeit …)"""
import sqlalchemy as sa
from alembic import op

revision = "0058_marker_extras"
down_revision = "0057_briefing_templates"
branch_labels = None
depends_on = None


def _has_column() -> bool:
    return any(c["name"] == "extras" for c in sa.inspect(op.get_bind()).get_columns("markers"))


def upgrade() -> None:
    if not _has_column():
        op.add_column("markers", sa.Column("extras", sa.JSON(), nullable=True))


def downgrade() -> None:
    if _has_column():
        op.drop_column("markers", "extras")
