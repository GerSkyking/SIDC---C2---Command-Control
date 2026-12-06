"""Plan-Freigabe vereinfacht: Gruppen sind nur noch mit dem Recht „Pläne erstellen“ Verwalter, Einzelhäkchen entfallen

Gruppen als Verwalter (owner) eines Plans ohne das Recht „Pläne erstellen“ (auch über Elterngruppen) werden zu
„Mitarbeiten“ (editor); die Einzelhäkchen setzen/bewegen/löschen/malen werden nicht mehr gelesen und auf „an“ zurückgesetzt.
"""
import sqlalchemy as sa
from alembic import op

revision = "0060_plan_acl_simplify"
down_revision = "0059_rights_as_permissions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    parents: dict[str, list[str]] = {}
    for g, p in bind.execute(sa.text("SELECT group_id, parent_id FROM group_parents")):
        parents.setdefault(g, []).append(p)
    perms: dict[str, set[str]] = {}
    for g, p in bind.execute(sa.text("SELECT group_id, permission FROM group_permissions")):
        perms.setdefault(g, set()).add(p)

    def has_create(gid: str) -> bool:
        seen, todo = {gid}, [gid]
        while todo:
            cur = todo.pop()
            if "plans.create" in perms.get(cur, ()):
                return True
            for p in parents.get(cur, ()):
                if p not in seen:
                    seen.add(p)
                    todo.append(p)
        return False

    for row_id, gid in bind.execute(sa.text("SELECT id, subject_id FROM plan_acl WHERE subject_type = 'group' AND level = 'owner'")).fetchall():
        if not has_create(gid):
            bind.execute(sa.text("UPDATE plan_acl SET level = 'editor' WHERE id = :i"), {"i": row_id})
    bind.execute(sa.text("UPDATE plan_acl SET can_place = TRUE, can_move = TRUE, can_delete = TRUE, can_draw = TRUE"))


def downgrade() -> None:
    pass
