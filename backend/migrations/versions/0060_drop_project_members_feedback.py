"""Projekte: Mitgliederverwaltung und Feedback entfallen"""
import sqlalchemy as sa
from alembic import op

revision = "0060_drop_members_feedback"
down_revision = "0059_share_write_layers"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())
    for name in ("project_members", "project_feedback"):
        if name in tables:
            op.drop_table(name)
    if "projects" in tables and any(c["name"] == "feedback_token" for c in insp.get_columns("projects")):
        for ix in insp.get_indexes("projects"):
            if "feedback_token" in ix["column_names"]:
                op.drop_index(ix["name"], table_name="projects")
        with op.batch_alter_table("projects") as b:
            b.drop_column("feedback_token")
    if "notifications" in tables:
        op.execute("DELETE FROM notifications WHERE kind IN ('project_added', 'feedback_new')")


def downgrade() -> None:
    raise NotImplementedError("Mitglieder und Feedback wurden endgültig entfernt")
