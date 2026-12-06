"""HQ bekommt die Rechte „ORBAT“ und „Freigabelinks (Spieler)“

Die Standardrechte der Systemgruppe HQ liegen in group_permissions; bestehende Datenbanken bekommen die neuen
Standardrechte hier nachgetragen (neue Datenbanken über das Seeding).
"""
import sqlalchemy as sa
from alembic import op

revision = "0061_hq_orbat_sharing"
down_revision = "0060_plan_acl_simplify"
branch_labels = None
depends_on = None

_NEW = ("orbat.access", "sharing.player.create")


def upgrade() -> None:
    bind = op.get_bind()
    for (gid,) in bind.execute(sa.text("SELECT id FROM groups WHERE system_key = 'hq'")).all():
        have = {p for (p,) in bind.execute(sa.text("SELECT permission FROM group_permissions WHERE group_id = :g"), {"g": gid})}
        for perm in _NEW:
            if perm not in have:
                bind.execute(sa.text("INSERT INTO group_permissions (group_id, permission) VALUES (:g, :p)"), {"g": gid, "p": perm})


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(
        "DELETE FROM group_permissions WHERE permission IN ('orbat.access','sharing.player.create') "
        "AND group_id IN (SELECT id FROM groups WHERE system_key = 'hq')"))
