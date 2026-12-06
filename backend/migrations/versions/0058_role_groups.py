"""Rollen als Gruppen: vordefinierte Systemgruppen mit Rechten, verschachtelbare Gruppen

Neue Tabellen ``group_permissions``, ``group_parents`` und ``user_permissions`` (Einzelrechte am Konto), Spalten ``groups.system_key``/``description``.
Die Altfelder (is_player, is_zeus, can_create_plans …) an Nutzern und Gruppen werden zu Zugehörigkeiten:
ein Nutzer mit Flag wird Mitglied der vordefinierten Gruppe, eine Gruppe mit Flag bekommt sie als Elterngruppe.
Die Spalten bleiben vorerst bestehen (Rückbau), werden aber nicht mehr gelesen.
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.orm import Session

revision = "0058_role_groups"
down_revision = "0057_share_audience"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("groups")}
    with op.batch_alter_table("groups") as b:
        if "system_key" not in cols:
            b.add_column(sa.Column("system_key", sa.String(32), nullable=True))
            b.create_unique_constraint("uq_groups_system_key", ["system_key"])
        if "description" not in cols:
            b.add_column(sa.Column("description", sa.String(255), nullable=False, server_default=""))
    tables = set(insp.get_table_names())
    if "group_permissions" not in tables:
        op.create_table(
            "group_permissions",
            sa.Column("group_id", sa.String(36), sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("permission", sa.String(64), primary_key=True),
        )
    if "user_permissions" not in tables:
        op.create_table(
            "user_permissions",
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("permission", sa.String(64), primary_key=True),
        )
    if "group_parents" not in tables:
        op.create_table(
            "group_parents",
            sa.Column("group_id", sa.String(36), sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
            sa.Column("parent_id", sa.String(36), sa.ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
        )
        op.create_index("ix_group_parents_parent_id", "group_parents", ["parent_id"])

    from app.permissions import FLAG_ROLE, ensure_system_groups, set_flag

    db = Session(bind=bind)
    ensure_system_groups(db)
    for table, kind in (("users", "user"), ("groups", "group")):
        flags = [f for f in FLAG_ROLE if f in {c["name"] for c in insp.get_columns(table)}]
        if not flags:
            continue
        rows = bind.execute(sa.text(f"SELECT id, {', '.join(flags)} FROM {table}")).mappings().all()
        for r in rows:
            for f in flags:
                if r[f]:
                    set_flag(db, kind, r["id"], f, True)
    db.commit()


def downgrade() -> None:
    op.drop_table("user_permissions")
    op.drop_table("group_parents")
    op.drop_table("group_permissions")
    with op.batch_alter_table("groups") as b:
        b.drop_column("description")
        b.drop_constraint("uq_groups_system_key", type_="unique")
        b.drop_column("system_key")
