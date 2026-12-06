"""Systemgruppe Spieler: nur lesen (player_phase.edit entfällt)

Spieler sehen den Plan und dürfen zeigen; Phaseninhalte bearbeitet das HQ. Bestehende Datenbanken verlieren das
Standardrecht hier (neue Datenbanken über das Seeding).
"""
import sqlalchemy as sa
from alembic import op

revision = "0062_player_read_only"
down_revision = "0061_hq_orbat_sharing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.get_bind().execute(sa.text(
        "DELETE FROM group_permissions WHERE permission = 'player_phase.edit' "
        "AND group_id IN (SELECT id FROM groups WHERE system_key = 'player')"))


def downgrade() -> None:
    bind = op.get_bind()
    for (gid,) in bind.execute(sa.text("SELECT id FROM groups WHERE system_key = 'player'")).all():
        bind.execute(sa.text(
            "INSERT INTO group_permissions (group_id, permission) SELECT :g, 'player_phase.edit' "
            "WHERE NOT EXISTS (SELECT 1 FROM group_permissions WHERE group_id = :g AND permission = 'player_phase.edit')"), {"g": gid})
