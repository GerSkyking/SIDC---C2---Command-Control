"""Adminrolle schließt Missionsbau nicht mehr ein: bestehenden Admins das Flag explizit setzen

Revision ID: 0049_admin_mission_builder
Revises: 0048_stroke_ai_text
Create Date: 2026-11-15
"""
import sqlalchemy as sa
from alembic import op

revision = "0049_admin_mission_builder"
# Kette für beide Varianten gleich: 0048 → 0049_oidc_access → diese Migration. Datenbanken, die schon
# weiter sind (ohne 0049_oidc_access), holen dessen Inhalt mit 0054_oidc_access_catchup nach.
down_revision = "0049_oidc_access"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Verhalten für bestehende Admins bleibt gleich; neue Admins bekommen es nicht mehr automatisch.
    # Auf frischen Datenbanken (Baseline aus den Modellen) gibt es die alten Spalten nicht.
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("users")}
    if "role" in cols and "is_mission_builder" in cols:
        op.execute(sa.text("UPDATE users SET is_mission_builder = :t WHERE role = 'admin'").bindparams(t=True))


def downgrade() -> None:
    pass
