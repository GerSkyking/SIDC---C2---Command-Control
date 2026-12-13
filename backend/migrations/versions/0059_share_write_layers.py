"""Öffentliche Links: Schreiben je Ebene"""
import sqlalchemy as sa
from alembic import op

revision = "0059_share_write_layers"
down_revision = "0058_marker_extras"
branch_labels = None
depends_on = None


def _has_column() -> bool:
    return any(c["name"] == "write_layers" for c in sa.inspect(op.get_bind()).get_columns("public_shares"))


def upgrade() -> None:
    if not _has_column():
        op.add_column("public_shares", sa.Column("write_layers", sa.JSON(), nullable=True))


def downgrade() -> None:
    if _has_column():
        op.drop_column("public_shares", "write_layers")
