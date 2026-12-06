"""Systemgruppe Zeus: Projekte und ORBAT

Zeus bekommt projects.access und orbat.access (bestehende Datenbanken; neue über das Seeding).
"""
import sqlalchemy as sa
from alembic import op

revision = "0063_zeus_projects_orbat"
down_revision = "0062_player_read_only"
branch_labels = None
depends_on = None

_NEW = ("projects.access", "orbat.access")


def upgrade() -> None:
    bind = op.get_bind()
    for (gid,) in bind.execute(sa.text("SELECT id FROM groups WHERE system_key = 'zeus'")).all():
        have = {p for (p,) in bind.execute(sa.text("SELECT permission FROM group_permissions WHERE group_id = :g"), {"g": gid})}
        for perm in _NEW:
            if perm not in have:
                bind.execute(sa.text("INSERT INTO group_permissions (group_id, permission) VALUES (:g, :p)"), {"g": gid, "p": perm})


def downgrade() -> None:
    op.get_bind().execute(sa.text(
        "DELETE FROM group_permissions WHERE permission IN ('projects.access','orbat.access') "
        "AND group_id IN (SELECT id FROM groups WHERE system_key = 'zeus')"))
