"""Rollenmodell-Umbau: Flags is_player, is_hq, is_builder_viewer (Nutzer und Gruppen)

Bestehende Daten bleiben unverändert; Nutzer mit Rolle ``admin`` verlieren das (neue) Spielerrecht,
Zeus-Nutzer ohne Missionsplanung ebenfalls (eigene Zeusphasen); alle anderen erhalten es (bisherige Spielerrechte laufen über die Plan-ACL weiter).
Gruppen erhalten keines der neuen Rechte. Niemand wird zum „Real Admin“ hochgestuft:
das ist weiterhin der lokale Admin (``is_local_admin``).
"""
import sqlalchemy as sa
from alembic import op

revision = "0056_role_flags"
down_revision = "0055_chat_hidden"
branch_labels = None
depends_on = None

_NEW = (("is_player", False), ("is_hq", False), ("is_builder_viewer", False))


def _add(table: str, defaults: dict[str, bool]) -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}
    for name, default in defaults.items():
        if name not in cols:
            with op.batch_alter_table(table) as b:
                b.add_column(sa.Column(name, sa.Boolean(), nullable=False,
                                       server_default=sa.true() if default else sa.false()))


def upgrade() -> None:
    _add("users", {"is_player": True, "is_hq": False, "is_builder_viewer": False})
    _add("groups", {"is_player": False, "is_hq": False, "is_builder_viewer": False})
    op.execute("UPDATE users SET is_player = false WHERE role = 'admin'")
    # Zeus hat eigene Phasen und bearbeitet Spieler-/Missionsbauphasen nicht allein wegen der Zeusrolle
    op.execute("UPDATE users SET is_player = false WHERE is_zeus = true AND is_mission_builder = false")


def downgrade() -> None:
    for table in ("users", "groups"):
        with op.batch_alter_table(table) as b:
            for name, _ in _NEW:
                b.drop_column(name)
