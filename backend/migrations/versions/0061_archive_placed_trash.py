"""Freigabe platzierter Inhalte, Archivkopien, Papierkorb für Projekte, ein Dateibereich je Projekt"""
import re

import sqlalchemy as sa
from alembic import op

revision = "0061_archive_placed_trash"
down_revision = "0060_drop_members_feedback"
branch_labels = None
depends_on = None

_CODE = re.compile(r"\{\{(doc|task|note|img):([0-9a-f]{32})\}\}")
_TABLES = {"doc": "project_docs", "task": "project_tasks", "note": "project_notes", "img": "plan_images"}


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def _add(table: str, column: sa.Column, index: bool = False) -> None:
    if column.name in _columns(table):
        return
    op.add_column(table, column)
    if index:
        op.create_index(f"ix_{table}_{column.name}", table, [column.name])


def upgrade() -> None:
    bind = op.get_bind()
    fresh = "placed" not in _columns("annotations")
    _add("annotations", sa.Column("placed", sa.JSON(), nullable=True))
    _add("orbats", sa.Column("archive_plan_id", sa.String(32), nullable=True), index=True)
    _add("orbats", sa.Column("copy_of", sa.String(32), nullable=True))
    _add("orbats", sa.Column("copy_inherited", sa.Boolean(), nullable=False, server_default=sa.false()))
    _add("orbat_nodes", sa.Column("copy_of", sa.String(32), nullable=True))
    _add("phases", sa.Column("notes_by", sa.String(32), nullable=True))
    _add("projects", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True), index=True)
    _add("projects", sa.Column("deleted_by", sa.String(32), nullable=True))
    if "placed_copies" not in sa.inspect(bind).get_table_names():
        op.create_table(
            "placed_copies",
            sa.Column("id", sa.String(32), primary_key=True),
            sa.Column("plan_id", sa.String(32), sa.ForeignKey("plans.id", ondelete="CASCADE"), nullable=False),
            sa.Column("type", sa.String(8), nullable=False),
            sa.Column("target_id", sa.String(32), nullable=False),
            sa.Column("label", sa.String(300), nullable=False, server_default=""),
            sa.Column("text", sa.Text(), nullable=False, server_default=""),
            sa.Column("content_type", sa.String(64), nullable=False, server_default=""),
            sa.Column("data", sa.LargeBinary(), nullable=True),
            sa.UniqueConstraint("plan_id", "type", "target_id", name="uq_placed_copy"),
        )
        op.create_index("ix_placed_copies_plan_id", "placed_copies", ["plan_id"])
    if fresh:
        _release_existing(bind)
    # „Öffentlich“ und „Missionsbau“ sind jetzt ein gemeinsamer Bereich „Dateien“
    for table in ("project_docs", "project_timeline", "project_activity"):
        if table in sa.inspect(bind).get_table_names() and "space" in _columns(table):
            op.execute(sa.text(f"UPDATE {table} SET space = 'public' WHERE space = 'builder'"))


def _release_existing(bind) -> None:
    """Bisherige Regel übernehmen: Notiz von einem Planer/Admin, Ziel im Projekt des Plans."""
    managers = {r[0] for r in bind.execute(sa.text(
        "SELECT DISTINCT user_id FROM role_grants WHERE role IN ('planner', 'admin', 'local_admin')"))}
    rows = bind.execute(sa.text(
        "SELECT a.id, a.text, a.created_by, p.project_id FROM annotations a JOIN plans p ON p.id = a.plan_id "
        "WHERE p.project_id IS NOT NULL AND a.text LIKE '%{{%'")).all()
    for aid, text, author, project_id in rows:
        if author not in managers:
            continue
        ok = []
        for typ, tid in dict.fromkeys(_CODE.findall(text or "")):
            hit = bind.execute(sa.text(f"SELECT 1 FROM {_TABLES[typ]} WHERE id = :i AND project_id = :p"),
                               {"i": tid, "p": project_id}).first()
            if hit:
                ok.append(f"{typ}:{tid}")
        if ok:
            bind.execute(sa.text("UPDATE annotations SET placed = :v WHERE id = :i").bindparams(
                sa.bindparam("v", type_=sa.JSON())), {"v": ok, "i": aid})


def downgrade() -> None:
    raise NotImplementedError("Nicht umkehrbar")
