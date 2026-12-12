"""Rechtesystem v2: Rollenzuweisungen, Ebenen, Freigabe pro Rolle, Vererbung

Übernimmt vorhandene Daten so weit wie möglich:
- Admin / Missionsbau / Zeus / Techniker (auch aus Gruppen) -> ``role_grants``
- Missionsbau-Ebene ``builder`` -> ``mb``; jede Phase bekommt eine Zeit, jedes Objekt eine Phase
- Plan, der für die Gruppe „public“ freigegeben war -> für Spieler freigegeben; alle anderen bleiben zu
- öffentliche Links -> Ebenen/Schreibrecht (Links mit Datumsbereich werden gesperrt)
Missionsplaner gibt es neu und muss ein Admin zuweisen.

Jeder Schritt prüft, was schon da ist: auf einer frischen Datenbank (Baseline aus den
Modellen) passiert nichts.
"""
import json
import uuid
from datetime import datetime, timedelta, timezone

import sqlalchemy as sa
from alembic import op

from app.config import get_settings
from app.models import Briefing, InheritLink, RecentOpen, RoleGrant

revision = "0056_rights_v2"
down_revision = "0055_chat_hidden"
branch_labels = None
depends_on = None

_HOUR = timedelta(hours=1)
_OBJECTS = ("markers", "strokes", "annotations", "plan_images", "image_placements")
_DROP = {
    "users": ("role", "is_mission_builder", "is_zeus", "is_technician", "can_manage_maps"),
    "groups": ("can_create_plans", "is_mission_builder", "is_zeus", "is_technician", "can_manage_maps"),
    "phases": ("parent_id", "sub_ordering", "locked", "zeus_released", "zeus_until", "player_released", "role"),
    "annotations": ("zeus_released", "zeus_until"),
    "public_shares": ("include_builder", "can_point", "can_edit", "can_move", "date_from", "date_to"),
}


def _columns(bind, table: str) -> set[str]:
    insp = sa.inspect(bind)
    return {c["name"] for c in insp.get_columns(table)} if insp.has_table(table) else set()


def _add(bind, table: str, column: sa.Column) -> None:
    if column.name not in _columns(bind, table):
        with op.batch_alter_table(table) as b:
            b.add_column(column)


def upgrade() -> None:
    bind = op.get_bind()
    for model in (RoleGrant, InheritLink, RecentOpen, Briefing):
        model.__table__.create(bind, checkfirst=True)

    ts = sa.DateTime(timezone=True)
    _add(bind, "plans", sa.Column("released", sa.JSON(), nullable=False, server_default="[]"))
    _add(bind, "plans", sa.Column("archived_at", ts))
    _add(bind, "plans", sa.Column("archived_by", sa.String(32)))
    _add(bind, "phases", sa.Column("created_at", ts))
    _add(bind, "phases", sa.Column("deleted_at", ts))
    _add(bind, "phases", sa.Column("deleted_by", sa.String(32)))
    _add(bind, "phases", sa.Column("copy_of", sa.String(32)))
    _add(bind, "public_shares", sa.Column("layers", sa.JSON(), nullable=False, server_default="[]"))
    for name in ("all_phases", "can_write", "until_archive"):
        _add(bind, "public_shares", sa.Column(name, sa.Boolean(), nullable=False, server_default=sa.false()))

    if "role" in _columns(bind, "users"):
        _users(bind)
    if "parent_id" in _columns(bind, "phases"):
        _phases(bind)
    if sa.inspect(bind).has_table("plan_acl"):
        _releases(bind)
    if "include_builder" in _columns(bind, "public_shares"):
        _shares(bind)

    insp = sa.inspect(bind)
    for table, names in _DROP.items():
        have = _columns(bind, table)
        drop = [n for n in names if n in have]
        if not drop:
            continue
        for index in insp.get_indexes(table):
            if set(index["column_names"]) & set(drop):
                op.drop_index(index["name"], table_name=table)
        with op.batch_alter_table(table) as b:
            for name in drop:
                b.drop_column(name)
    if sa.inspect(bind).has_table("plan_acl"):
        op.drop_table("plan_acl")


def _rows(bind, sql: str, **params):
    return [dict(r._mapping) for r in bind.execute(sa.text(sql), params)]


def _users(bind) -> None:
    s = get_settings()
    linked = {
        "mb": bool(s.oidc_mission_builder_groups.strip()),
        "zeus": bool(s.oidc_zeus_groups.strip()),
        "technician": bool(s.oidc_technician_groups.strip()),
    }
    oidc_users = {r["user_id"] for r in _rows(bind, "SELECT user_id FROM oidc_identities")}
    users = {u["id"]: u for u in _rows(bind, "SELECT * FROM users")}
    groups = {g["id"]: g for g in _rows(bind, 'SELECT * FROM groups')}
    members: dict[str, list[dict]] = {}
    for m in _rows(bind, "SELECT group_id, user_id FROM group_members"):
        if m["group_id"] in groups:
            members.setdefault(m["user_id"], []).append(groups[m["group_id"]])

    for uid, u in users.items():
        own = members.get(uid, [])

        def flag(name: str) -> bool:
            return bool(u.get(name)) or any(g.get(name) for g in own)

        grants: set[tuple[str, str]] = set()
        if u.get("role") == "admin":
            grants.add(("local_admin" if u.get("is_bootstrap") else "admin", "manual"))
        for role, on in (("mb", flag("is_mission_builder")), ("zeus", flag("is_zeus")),
                         ("technician", flag("is_technician") or flag("can_manage_maps"))):
            if on:
                grants.add((role, "oidc" if uid in oidc_users and linked[role] else "manual"))
        for role, source in grants:
            bind.execute(sa.text(
                "INSERT INTO role_grants (user_id, role, source) VALUES (:u, :r, :s)"
            ), {"u": uid, "r": role, "s": source})
        if flag("can_create_plans") and not u.get("can_create_plans"):
            bind.execute(sa.text("UPDATE users SET can_create_plans = :v WHERE id = :u"), {"v": True, "u": uid})


def _dt(value) -> datetime | None:
    if value is None or isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value))


def _phases(bind) -> None:
    phases = sa.table(
        "phases", sa.column("id"), sa.column("plan_id"), sa.column("name"), sa.column("ordering"),
        sa.column("plane"), sa.column("notes"), sa.column("parent_id"), sa.column("sub_ordering"),
        sa.column("locked"), sa.column("zeus_released"), sa.column("player_released"),
        sa.column("start_at", sa.DateTime(timezone=True)), sa.column("end_at", sa.DateTime(timezone=True)),
        sa.column("created_at", sa.DateTime(timezone=True)),
    )
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    bind.execute(sa.update(phases).where(phases.c.plane.is_(None)).values(plane="player"))
    bind.execute(sa.update(phases).where(phases.c.plane == "builder").values(plane="mb"))
    bind.execute(sa.update(phases).where(phases.c.created_at.is_(None)).values(created_at=now))

    for plan in _rows(bind, "SELECT id, h_hour, created_at FROM plans"):
        rows = [dict(r._mapping) for r in bind.execute(
            sa.select(phases).where(phases.c.plan_id == plan["id"]).order_by(phases.c.ordering, phases.c.sub_ordering)
        )]
        begin = (_dt(plan["h_hour"]) or _dt(plan["created_at"]) or now).replace(second=0, microsecond=0)
        players = [p for p in rows if p["plane"] == "player"]
        if not players:
            players = [{"id": uuid.uuid4().hex, "start_at": None, "end_at": None, "parent_id": None}]
            bind.execute(sa.insert(phases).values(
                id=players[0]["id"], plan_id=plan["id"], name="Phase 1", ordering=0, plane="player", notes="",
                locked=False, zeus_released=False, player_released=False, sub_ordering=0,
                start_at=begin, end_at=begin + _HOUR, created_at=now,
            ))
        times: dict[str, tuple[datetime, datetime]] = {}
        cursor = begin
        for p in players:
            start = _dt(p["start_at"]) or cursor
            end = _dt(p["end_at"]) or start + _HOUR
            times[p["id"]] = (start, end)
            cursor = end
            bind.execute(sa.update(phases).where(phases.c.id == p["id"]).values(start_at=start, end_at=end))
        for p in (r for r in rows if r["plane"] != "player"):
            start, end = times.get(p.get("parent_id") or "", (begin, begin + _HOUR))
            bind.execute(sa.update(phases).where(phases.c.id == p["id"]).values(
                start_at=_dt(p["start_at"]) or start, end_at=_dt(p["end_at"]) or end,
            ))
        first = players[0]["id"]
        for table in _OBJECTS:
            bind.execute(sa.text(f"UPDATE {table} SET phase_id = :p WHERE plan_id = :plan AND phase_id IS NULL"),
                         {"p": first, "plan": plan["id"]})
        # Leere, automatisch gepaarte Missionsbau-Phasen räumen
        for p in (r for r in rows if r["plane"] == "mb" and r.get("parent_id") and not r.get("notes")):
            used = any(bind.execute(
                sa.text(f"SELECT 1 FROM {table} WHERE phase_id = :p LIMIT 1"), {"p": p["id"]}
            ).first() for table in _OBJECTS)
            if not used:
                bind.execute(sa.delete(phases).where(phases.c.id == p["id"]))


def _releases(bind) -> None:
    """Nur was für alle freigegeben war (Gruppe „public“), ist danach für Spieler freigegeben.
    An einzelne Personen verteilte Pläne bleiben zu, bis ein Planer sie freigibt: lieber zu eng
    als plötzlich für alle sichtbar."""
    public = {g["id"] for g in _rows(bind, "SELECT id, is_system FROM groups") if g["is_system"]}
    shared = {
        a["plan_id"] for a in _rows(bind, "SELECT plan_id, subject_type, subject_id FROM plan_acl")
        if a["subject_type"] == "group" and a["subject_id"] in public
    }
    plans = sa.table("plans", sa.column("id"), sa.column("released", sa.JSON()))
    for plan_id in shared:
        bind.execute(sa.update(plans).where(plans.c.id == plan_id).values(released=["player"]))


def _shares(bind) -> None:
    shares = sa.table(
        "public_shares", sa.column("token"), sa.column("layers", sa.JSON()), sa.column("can_write", sa.Boolean()),
        sa.column("all_phases", sa.Boolean()), sa.column("revoked", sa.Boolean()),
    )
    for s in _rows(bind, "SELECT * FROM public_shares"):
        phase_ids = s.get("phase_ids")
        if isinstance(phase_ids, str):
            phase_ids = json.loads(phase_ids or "[]")
        dated = bool(s.get("date_from") or s.get("date_to"))
        bind.execute(sa.update(shares).where(shares.c.token == s["token"]).values(
            layers=["player", "mb"] if s.get("include_builder") else ["player"],
            can_write=bool(s.get("can_edit")), all_phases=not phase_ids and not dated,
            revoked=bool(s.get("revoked")) or dated,
        ))


def downgrade() -> None:
    raise NotImplementedError("0056_rights_v2 lässt sich nicht zurückdrehen – vorher die Datenbank sichern")
