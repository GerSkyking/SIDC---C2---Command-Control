"""Eigene Briefing-Vorlagen"""
from alembic import op

from app.models import BriefingTemplate

revision = "0057_briefing_templates"
down_revision = "0056_rights_v2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    BriefingTemplate.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    BriefingTemplate.__table__.drop(op.get_bind(), checkfirst=True)
