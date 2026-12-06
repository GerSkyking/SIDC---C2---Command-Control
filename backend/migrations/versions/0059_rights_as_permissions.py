"""„Planersteller“ und „Kartenverwalter“ sind keine Gruppen mehr, sondern Einzelrechte

Für Datenbanken, die 0058 in der ersten Fassung (mit diesen beiden Systemgruppen) durchlaufen haben: Mitglieder
bekommen das Recht direkt am Konto (``user_permissions``), Gruppen, die sie enthielten, bekommen es als eigenes Recht,
danach werden die beiden Gruppen entfernt. Außerdem: Standardrechte angepasst, aber nur wo die Gruppe noch unverändert
ist: Missionsbau darf Missionsbauphasen bearbeiten, Missionsplanung darf Pläne erstellen.
"""
import sqlalchemy as sa
from alembic import op

revision = "0059_rights_as_permissions"
down_revision = "0058_role_groups"
branch_labels = None
depends_on = None

_OLD = {"plan_creator": "plans.create", "map_manager": "maps.manage"}


def upgrade() -> None:
    bind = op.get_bind()
    if "user_permissions" not in sa.inspect(bind).get_table_names():  # 0058 lief noch in der ersten Fassung
        op.create_table(
            "user_permissions",
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("permission", sa.String(64), primary_key=True),
        )
    for key, perm in _OLD.items():
        gid = bind.execute(sa.text("SELECT id FROM groups WHERE system_key = :k"), {"k": key}).scalar()
        if gid is None:
            continue
        for (uid,) in bind.execute(sa.text("SELECT user_id FROM group_members WHERE group_id = :g"), {"g": gid}).all():
            if not bind.execute(sa.text("SELECT 1 FROM user_permissions WHERE user_id = :u AND permission = :p"), {"u": uid, "p": perm}).first():
                bind.execute(sa.text("INSERT INTO user_permissions (user_id, permission) VALUES (:u, :p)"), {"u": uid, "p": perm})
        for (child,) in bind.execute(sa.text("SELECT group_id FROM group_parents WHERE parent_id = :g"), {"g": gid}).all():
            if not bind.execute(sa.text("SELECT 1 FROM group_permissions WHERE group_id = :c AND permission = :p"), {"c": child, "p": perm}).first():
                bind.execute(sa.text("INSERT INTO group_permissions (group_id, permission) VALUES (:c, :p)"), {"c": child, "p": perm})
        bind.execute(sa.text("DELETE FROM group_members WHERE group_id = :g"), {"g": gid})
        bind.execute(sa.text("DELETE FROM group_parents WHERE parent_id = :g OR group_id = :g"), {"g": gid})
        bind.execute(sa.text("DELETE FROM group_permissions WHERE group_id = :g"), {"g": gid})
        bind.execute(sa.text("DELETE FROM groups WHERE id = :g"), {"g": gid})

    def perms(key):
        gid = bind.execute(sa.text("SELECT id FROM groups WHERE system_key = :k"), {"k": key}).scalar()
        have = {r[0] for r in bind.execute(sa.text("SELECT permission FROM group_permissions WHERE group_id = :g"), {"g": gid})} if gid else None
        return gid, have

    def extend(key, old_default, add):
        gid, have = perms(key)
        if gid is not None and have == old_default:
            bind.execute(sa.text("INSERT INTO group_permissions (group_id, permission) VALUES (:g, :p)"), {"g": gid, "p": add})

    extend("builder_viewer", {"builder_phase.view"}, "builder_phase.edit")
    extend("planner", {
        "player_phase.view", "player_phase.edit", "builder_phase.view", "builder_phase.edit", "zeus_phase.view", "zeus_phase.edit",
        "projects.access", "orbat.access", "sharing.player.create", "sharing.builder.create", "sharing.zeus.create",
    }, "plans.create")
    bind.execute(sa.text("UPDATE groups SET description = 'Missionsbauphasen ansehen und bearbeiten' WHERE system_key = 'builder_viewer' AND description = 'Missionsbauphasen nur ansehen'"))


def downgrade() -> None:
    pass
