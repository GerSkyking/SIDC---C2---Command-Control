"""Admin: Serviceaktionen, lokale User, Gruppen."""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import signal
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select, text

from .. import audit, oidc_access
from ..deps import AdminUser, DbDep, LogsUser, SettingsUser, StaffUser, StorageUser
from ..permissions import (
    ALL_FLAGS, ALL_PERMISSIONS, CATALOG, FLAG_PERM, FLAG_ROLE, SYSTEM_ROLES, flag_value, group_permissions, is_local_admin,
    reset_system_group, set_flag, would_cycle,
)
from ..config import get_settings
from ..models import ApiToken, AuditLog, Group, GroupMember, GroupParent, GroupPermission, Map, Plan, PlanImage, Project, ProjectDoc, User
from ..models import now as _now
from ..security import MIN_PASSWORD_LEN, hash_password
from ..services.maps_import import dir_bytes
from ..services.realtime import broadcast_from_thread

log = logging.getLogger("sidc.admin")
router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.post("/restart")
async def restart_backend(request: Request, admin: SettingsUser, db: DbDep) -> dict:
    """Beendet den Backend-Prozess; Docker (`restart: unless-stopped`) startet den
    Container neu. db/redis laufen weiter. ~2 s Ausfall."""
    log.warning("Neustart durch Admin '%s' ausgelöst", admin.username)
    await run_in_threadpool(audit.record, db, "backend.restart", user_id=admin.id, request=request)

    async def _bye() -> None:
        await asyncio.sleep(0.3)
        os.kill(os.getpid(), signal.SIGTERM)

    asyncio.create_task(_bye())
    return {"ok": True, "message": "Backend startet neu"}


# ─── Lokale User ───────────────────────────────────────────────────────────

class UserCreate(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(max_length=256)
    display_name: str = Field(default="", max_length=64)
    role: str = Field(default="user", pattern=r"^(admin|user)$")
    can_create_plans: bool = False
    is_mission_builder: bool = False
    is_zeus: bool = False
    is_technician: bool = False
    can_manage_maps: bool = False
    is_player: bool | None = None  # None = Standard (Spieler, außer bei Rolle admin)
    is_hq: bool = False
    is_builder_viewer: bool = False
    group_ids: list[str] | None = None  # Gruppen/Rollen beim Anlegen (None = Standard: Spieler, außer bei Rolle admin)


class UserPatch(BaseModel):
    role: str | None = Field(default=None, pattern=r"^(admin|user)$")
    can_create_plans: bool | None = None
    is_mission_builder: bool | None = None
    is_zeus: bool | None = None
    is_technician: bool | None = None
    can_manage_maps: bool | None = None
    is_player: bool | None = None
    is_hq: bool | None = None
    is_builder_viewer: bool | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, max_length=256)
    display_name: str | None = Field(default=None, max_length=64)


class UserRow(BaseModel):
    id: str
    username: str
    display_name: str = ""
    role: str
    can_create_plans: bool
    is_mission_builder: bool = False
    is_zeus: bool = False
    is_technician: bool = False
    can_manage_maps: bool = False
    is_player: bool = False
    is_hq: bool = False
    is_builder_viewer: bool = False
    is_active: bool
    is_local: bool  # hat ein Passwort (kein reiner OIDC-User)
    protected: bool = False  # lokaler Bootstrap-Admin: nicht löschbar, Rechte/Passwort nur über die Server-Konfiguration
    has_oidc: bool = False  # mit einer OIDC-Identität verbunden
    is_bootstrap: bool = False  # Start-Admin (lokaler Notfallzugang, nicht verknüpfbar)
    # Rechte, die bei diesem Konto aus der Anmeldung kommen und hier gesperrt sind (AUTH-R-008).
    managed_fields: list[str] = []


def is_protected_admin(u: User) -> bool:
    """Das lokale Bootstrap-Admin-Konto (BOOTSTRAP_ADMIN_USER). Es wird nur über die Server-Konfiguration
    verwaltet — nicht löschbar, Rechte/Aktivstatus/Passwort per Web-UI/API unveränderlich."""
    return bool(u.is_bootstrap) or (bool(u.password_hash) and u.username == get_settings().bootstrap_admin_user)


# Rechte-Felder: nur lokale Admins dürfen sie vergeben (OIDC-Admins/Techniker nie).
RIGHT_FIELDS = ("role", "can_create_plans", "is_mission_builder", "is_zeus", "is_technician", "can_manage_maps",
                "is_player", "is_hq", "is_builder_viewer")
_RIGHTS_MSG = "Rechte und Rollen darf nur ein lokaler Admin vergeben"


def _require_local_admin(db, actor: User) -> None:
    if not is_local_admin(db, actor):
        raise HTTPException(status.HTTP_403_FORBIDDEN, _RIGHTS_MSG)


_PROTECTED_MSG = "Lokales Admin-Konto ist geschützt (Verwaltung nur über die Server-Konfiguration)"


_MANAGED_MSG = (
    "Dieses Recht kommt aus der Anmeldung (Gruppen des Anmeldedienstes) "
    "und kann hier nicht geändert werden."
)


def _flags(db, kind: str, subject_id: str) -> dict[str, bool]:
    """Altfelder als Sicht auf die direkte Mitgliedschaft in den vordefinierten Rollengruppen."""
    from ..permissions import direct_role_keys

    keys = direct_role_keys(db, kind, subject_id)
    out = {f: k in keys for f, k in FLAG_ROLE.items()}
    out.update({f: flag_value(db, kind, subject_id, f) for f in FLAG_PERM})
    return out


def _row(db, u: User, has_oidc: bool) -> UserRow:
    return UserRow(
        id=u.id, username=u.username, display_name=u.display_name, role=u.role,
        **_flags(db, "user", u.id),
        is_active=u.is_active, is_local=bool(u.password_hash),
        protected=is_protected_admin(u),
        has_oidc=has_oidc, is_bootstrap=bool(u.is_bootstrap), managed_fields=oidc_access.managed_fields() if has_oidc else [],
    )


@router.get("/users", response_model=list[UserRow])
def list_users(admin: StaffUser, db: DbDep) -> list[UserRow]:
    linked = oidc_access.user_ids_with_identity(db)
    return [_row(db, u, u.id in linked) for u in db.scalars(select(User).order_by(User.username))]


@router.post("/users", response_model=UserRow, status_code=status.HTTP_201_CREATED)
def create_user(body: UserCreate, request: Request, admin: AdminUser, db: DbDep) -> UserRow:
    if len(body.password) < MIN_PASSWORD_LEN:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Passwort min. {MIN_PASSWORD_LEN} Zeichen")
    # Spieler ist Standard für normale Konten, Admin-Konten starten ohne fachliche Rechte.
    is_player = body.is_player if body.is_player is not None else body.role != "admin"
    if (body.role != "user" or any(getattr(body, f) for f in RIGHT_FIELDS if f not in ("role", "is_player"))
            or (body.is_player is not None and body.is_player != (body.role != "admin"))):
        _require_local_admin(db, admin)
    if db.scalar(select(User.id).where(User.username == body.username)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Benutzername vergeben")
    u = User(
        username=body.username, password_hash=hash_password(body.password),
        display_name=body.display_name.strip()[:64],
        role=body.role,
    )
    db.add(u)
    db.flush()
    wanted = {f: bool(getattr(body, f)) for f in ALL_FLAGS}
    wanted["is_player"] = is_player if body.group_ids is None else False
    for f, on in wanted.items():
        if on:
            set_flag(db, "user", u.id, f, True)
    if body.group_ids is not None:
        _require_local_admin(db, admin)
        for gid in set(body.group_ids):
            g = db.get(Group, gid)
            if g is not None and not g.is_system:
                db.add(GroupMember(group_id=gid, user_id=u.id))
    from ..permissions import assign_default_group

    assign_default_group(db, u.id)
    db.commit()
    audit.record(db, "user.create", user_id=admin.id, target_type="user", target_id=u.id,
                 request=request, username=u.username, role=u.role)
    return _row(db, u, False)


@router.patch("/users/{user_id}", response_model=UserRow)
def patch_user(user_id: str, body: UserPatch, admin: AdminUser, db: DbDep) -> UserRow:
    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if any(getattr(body, f, None) is not None for f in RIGHT_FIELDS):
        _require_local_admin(db, admin)
    if is_protected_admin(u) and any(
        getattr(body, f, None) is not None
        for f in ("password", "is_active", *RIGHT_FIELDS)
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, _PROTECTED_MSG)
    has_oidc = oidc_access.has_identity(db, u.id)
    if has_oidc:
        # AUTH-R-008: Angebundene Rechte setzt der Abgleich beim Login, nicht die Verwaltung.
        for field in oidc_access.managed_fields():
            wanted = getattr(body, field)
            current = u.role if field == "role" else flag_value(db, "user", u.id, field)
            if wanted is not None and wanted != current:
                raise HTTPException(status.HTTP_409_CONFLICT, _MANAGED_MSG)
    if body.password is not None:
        if len(body.password) < MIN_PASSWORD_LEN:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Passwort min. {MIN_PASSWORD_LEN} Zeichen")
        u.password_hash = hash_password(body.password)
        u.session_epoch = (u.session_epoch or 0) + 1  # bestehende Sessions ungültig machen
        for tok in db.scalars(select(ApiToken).where(ApiToken.user_id == u.id, ApiToken.revoked_at.is_(None))):
            tok.revoked_at = _now()  # API-Tokens überleben keinen Passwort-Reset
    if body.role is not None:
        if u.id == admin.id and body.role != "admin":
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Eigene Adminrolle nicht entziehbar")
        u.role = body.role
    for f in ALL_FLAGS:
        if getattr(body, f) is not None:
            set_flag(db, "user", u.id, f, bool(getattr(body, f)))
    if body.display_name is not None:
        from .auth import name_locked

        if name_locked(db, u):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Anzeigename kommt aus dem Identity-Provider")
        u.display_name = "".join(c for c in body.display_name.strip() if c.isprintable())[:64]
    if body.is_active is not None:
        if u.id == admin.id and not body.is_active:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Eigenes Konto nicht deaktivierbar")
        if body.is_active != u.is_active:
            # Entscheidung des Admins; der Abgleich hebt sie nicht auf (AUTH-R-009). Ein mitgeschickter,
            # unveränderter Wert ist keine Entscheidung und lässt die Markierung stehen.
            u.deactivated_by_sync = False
        u.is_active = body.is_active
    db.commit()
    return _row(db, u, has_oidc)


@router.put("/users/{user_id}/groups", response_model=UserRow)
def set_user_groups(user_id: str, group_ids: list[str], admin: StaffUser, db: DbDep) -> UserRow:
    """Gruppen und Rollen des Kontos setzen (ersetzt die Zugehörigkeit zu allen Gruppen außer „public“).
    Gruppen mit Rechten (auch die vordefinierten Rollen) vergibt nur ein lokaler Admin."""
    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    real = {g.id: g for g in db.scalars(select(Group).where(Group.is_system.is_(False)))}
    want = {gid for gid in group_ids if gid in real}
    have = set(db.scalars(select(GroupMember.group_id).where(GroupMember.user_id == u.id))) & set(real)
    changed = want ^ have
    if not changed:
        return _row(db, u, oidc_access.has_identity(db, u.id))
    if any(_has_rights(db, real[gid]) for gid in changed):
        _require_local_admin(db, admin)
        if is_protected_admin(u):
            raise HTTPException(status.HTTP_403_FORBIDDEN, _PROTECTED_MSG)
    has_oidc = oidc_access.has_identity(db, u.id)
    if has_oidc:
        managed = set(oidc_access.managed_fields())
        for gid in changed:
            key = real[gid].system_key
            if key and any(FLAG_ROLE.get(f) == key for f in managed):
                raise HTTPException(status.HTTP_409_CONFLICT, _MANAGED_MSG)
    for gid in have - want:
        row = db.get(GroupMember, (gid, u.id))
        if row is not None:
            db.delete(row)
    for gid in want - have:
        db.add(GroupMember(group_id=gid, user_id=u.id))
    db.commit()
    return _row(db, u, has_oidc)


class LinkCodeOut(BaseModel):
    code: str
    path: str  # an den eigenen Origin anhängen und der Person geben; der Code steht im Fragment
    expires_at: str


@router.post("/users/{user_id}/oidc-link", response_model=LinkCodeOut, status_code=status.HTTP_201_CREATED)
def create_oidc_link(user_id: str, request: Request, admin: AdminUser, db: DbDep) -> LinkCodeOut:
    """AUTH-R-014: Einmal-Link, mit dem die Person ihre Anmeldung über den Provider an dieses
    bestehende Konto hängt. Der Code steht nur in dieser Antwort, nie im Protokoll."""
    from .auth import oidc_ready

    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if not oidc_ready():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "OIDC ist nicht konfiguriert")
    if oidc_access.is_bootstrap_admin(u):
        raise HTTPException(status.HTTP_409_CONFLICT, "Der Start-Admin bleibt der lokale Notfallzugang und wird nicht verbunden")
    if oidc_access.has_identity(db, u.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "Konto ist bereits mit einer Anmeldung verbunden")
    code, expires = oidc_access.create_link_code(db, u, admin.id)
    audit.record(db, "oidc.link_code", user_id=admin.id, target_type="user", target_id=u.id,
                 request=request, username=u.username)
    return LinkCodeOut(code=code, path=f"/#/link/{code}", expires_at=expires.isoformat())


@router.delete("/users/{user_id}")
def delete_user(user_id: str, request: Request, admin: AdminUser, db: DbDep) -> dict:
    u = db.get(User, user_id)
    if u is None:
        return {"ok": True}
    if is_protected_admin(u):
        raise HTTPException(status.HTTP_403_FORBIDDEN, _PROTECTED_MSG)
    if u.id == admin.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Eigenes Konto nicht löschbar")
    uname = u.username
    db.delete(u)
    db.commit()
    audit.record(db, "user.delete", user_id=admin.id, target_type="user", target_id=user_id,
                 request=request, username=uname)
    return {"ok": True}


@router.get("/audit")
def list_audit(
    admin: LogsUser, db: DbDep, limit: int = 100, offset: int = 0,
    action: str | None = None, user: str | None = None,
) -> dict:
    q = select(AuditLog).order_by(desc(AuditLog.ts))
    if action:
        esc = action.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        q = q.where(AuditLog.action.like(f"{esc}%", escape="\\"))
    if user:
        uid = db.scalar(select(User.id).where(User.username == user))
        if uid is None:
            return {"items": [], "offset": 0, "limit": max(1, min(limit, 500))}
        q = q.where(AuditLog.user_id == uid)
    limit = max(1, min(limit, 500))
    offset = max(0, offset)
    rows = list(db.scalars(q.limit(limit).offset(offset)))
    names = {
        u.id: u.username
        for u in db.scalars(select(User).where(User.id.in_([r.user_id for r in rows if r.user_id])))
    }
    return {
        "items": [
            {
                "ts": r.ts.isoformat(),
                "user": names.get(r.user_id) or (r.detail or {}).get("username") or "—",
                "action": r.action,
                "target": f"{r.target_type or ''}:{r.target_id or ''}".strip(":"),
                "detail": r.detail or {},
            }
            for r in rows
        ],
        "offset": offset,
        "limit": limit,
    }


# ─── Speicherauswertung pro Projekt ────────────────────────────────────────

@router.get("/projects/storage")
def projects_storage(admin: StorageUser, db: DbDep) -> list[dict]:
    img = dict(db.execute(
        select(PlanImage.project_id, func.coalesce(func.sum(PlanImage.byte_size), 0))
        .where(PlanImage.project_id.is_not(None)).group_by(PlanImage.project_id)
    ).all())
    docs = dict(db.execute(
        select(ProjectDoc.project_id, func.coalesce(func.sum(ProjectDoc.byte_size), 0))
        .group_by(ProjectDoc.project_id)
    ).all())
    plans = dict(db.execute(
        select(Plan.project_id, func.count(Plan.id))
        .where(Plan.project_id.is_not(None), Plan.deleted_at.is_(None)).group_by(Plan.project_id)
    ).all())
    out = []
    for p in db.scalars(select(Project)):
        ib, dbytes = int(img.get(p.id, 0)), int(docs.get(p.id, 0))
        out.append({
            "project_id": p.id, "name": p.name, "images_bytes": ib, "docs_bytes": dbytes,
            "plans_count": int(plans.get(p.id, 0)), "total_bytes": ib + dbytes,
        })
    out.sort(key=lambda r: r["total_bytes"], reverse=True)
    return out


@router.get("/maps/storage")
async def maps_storage(admin: StorageUser, db: DbDep) -> list[dict]:
    """Plattenverbrauch je Karte, größte zuerst. Die Größe wird beim Import in ``Map.meta['bytes']``
    festgehalten; für ältere Karten wird sie einmalig nachgemessen und gespeichert."""
    base = get_settings().maps_dir
    maps = list(db.scalars(select(Map)))
    missing = [(m.id) for m in maps if not isinstance((m.meta or {}).get("bytes"), int)]
    if missing:
        sizes = await run_in_threadpool(lambda: {mid: dir_bytes(base / mid) for mid in missing})
        for m in maps:
            if m.id in sizes:
                m.meta = {**(m.meta or {}), "bytes": sizes[m.id]}
        db.commit()
    out = [{"map_id": m.id, "name": m.name, "status": m.status, "bytes": int((m.meta or {}).get("bytes") or 0)} for m in maps]
    out.sort(key=lambda r: r["bytes"], reverse=True)
    return out


class DbTableSize(BaseModel):
    name: str
    bytes: int


class DbStorage(BaseModel):
    total_bytes: int
    tables: list[DbTableSize]


@router.get("/db/storage", response_model=DbStorage)
def db_storage(admin: StorageUser, db: DbDep) -> DbStorage:
    """Größe der Datenbank und ihrer größten Tabellen (inkl. Indizes und TOAST). Unter SQLite nur die Dateigröße."""
    if db.bind.dialect.name == "postgresql":
        total = int(db.execute(text("SELECT pg_database_size(current_database())")).scalar() or 0)
        rows = db.execute(text(
            "SELECT relname, pg_total_relation_size(relid) AS b FROM pg_catalog.pg_statio_user_tables "
            "ORDER BY b DESC LIMIT 8"
        )).all()
        return DbStorage(total_bytes=total, tables=[DbTableSize(name=r[0], bytes=int(r[1])) for r in rows])
    pages = int(db.execute(text("PRAGMA page_count")).scalar() or 0)
    size = int(db.execute(text("PRAGMA page_size")).scalar() or 0)
    return DbStorage(total_bytes=pages * size, tables=[])


class StorageFilesystem(BaseModel):
    areas: list[Literal["maps", "uploads"]]
    total_bytes: int
    used_bytes: int
    available_bytes: int
    app_bytes: int = 0


@router.get("/system/storage", response_model=list[StorageFilesystem])
def system_storage(admin: StorageUser) -> list[StorageFilesystem]:
    settings = get_settings()
    filesystems: dict[int, StorageFilesystem] = {}
    paths = (("maps", settings.maps_dir), ("uploads", settings.uploads_dir))
    for area, path in paths:
        try:
            device = path.stat().st_dev
            if device in filesystems:
                filesystems[device].areas.append(area)
                filesystems[device].app_bytes += dir_bytes(path)
                continue
            usage = shutil.disk_usage(path)
        except OSError:
            continue
        if usage.total > 0:
            filesystems[device] = StorageFilesystem(
                areas=[area], total_bytes=usage.total, used_bytes=usage.used, available_bytes=usage.free,
                app_bytes=dir_bytes(path),
            )
    return list(filesystems.values())


# ─── Gruppen ───────────────────────────────────────────────────────────────

class GroupIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    description: str | None = Field(default=None, max_length=255)
    permissions: list[str] | None = None   # eigene Rechte (None = unverändert)
    parent_ids: list[str] | None = None    # verschachtelte Gruppen (None = unverändert)
    # Altfelder (Kompatibilität): jede Angabe = Mitgliedschaft in der vordefinierten Rollengruppe
    can_create_plans: bool | None = None
    is_mission_builder: bool | None = None
    is_zeus: bool | None = None
    is_technician: bool | None = None
    can_manage_maps: bool | None = None
    is_player: bool | None = None
    is_hq: bool | None = None
    is_builder_viewer: bool | None = None


class GroupRow(BaseModel):
    id: str
    name: str
    description: str = ""
    system_key: str | None = None
    can_create_plans: bool = False
    is_mission_builder: bool = False
    is_zeus: bool = False
    is_technician: bool = False
    can_manage_maps: bool = False
    is_player: bool = False
    is_hq: bool = False
    is_builder_viewer: bool = False
    is_system: bool = False
    permissions: list[str] = []            # eigene Rechte
    effective_permissions: list[str] = []  # eigene + geerbte (verschachtelte Gruppen)
    parent_ids: list[str] = []
    member_ids: list[str]


def _grow(db, g: Group, member_ids: list[str]) -> GroupRow:
    own = sorted(db.scalars(select(GroupPermission.permission).where(GroupPermission.group_id == g.id)))
    parents = sorted(db.scalars(select(GroupParent.parent_id).where(GroupParent.group_id == g.id)))
    return GroupRow(
        id=g.id, name=g.name, description=g.description or "", system_key=g.system_key,
        **_flags(db, "group", g.id),
        is_system=g.is_system, permissions=own,
        effective_permissions=sorted(group_permissions(db, g.id)), parent_ids=parents, member_ids=member_ids,
    )


def _has_rights(db, g: Group) -> bool:
    return bool(g.system_key) or db.scalar(select(GroupPermission.group_id).where(GroupPermission.group_id == g.id)) is not None \
        or db.scalar(select(GroupParent.group_id).where(GroupParent.group_id == g.id)) is not None


def _no_system(g: Group) -> None:
    if g.is_system:
        raise HTTPException(status.HTTP_409_CONFLICT, "Systemgruppe ist nicht änderbar")


def _guard_members(db, actor: User, g: Group) -> None:
    """Mitglieder von Gruppen mit Rechten ändern nur lokale Admins (sonst Selbst-Eskalation); rechtelose Gruppen: Staff."""
    if _has_rights(db, g):
        _require_local_admin(db, actor)


@router.get("/permission-catalog")
def permission_catalog(admin: StaffUser) -> dict:
    """Alle vergebbaren Rechte (Bereich, Bezeichnung) und die Standardrechte der vordefinierten Gruppen."""
    return {
        "permissions": [{"key": k, "area": a, "label": lbl} for k, a, lbl in CATALOG],
        "defaults": {key: sorted(spec[2]) for key, spec in SYSTEM_ROLES.items()},
    }


@router.get("/groups", response_model=list[GroupRow])
def list_groups(admin: StaffUser, db: DbDep) -> list[GroupRow]:
    out = []
    for g in db.scalars(select(Group).order_by(Group.name)):
        mids = list(db.scalars(select(GroupMember.user_id).where(GroupMember.group_id == g.id)))
        out.append(_grow(db, g, mids))
    return out


def _apply_group_rights(db, g: Group, body: GroupIn) -> None:
    """Rechte, Elterngruppen und Altfelder der Gruppe setzen (nur lokaler Admin, Aufrufer prüft)."""
    if body.permissions is not None:
        unknown = set(body.permissions) - ALL_PERMISSIONS
        if unknown:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unbekanntes Recht: {sorted(unknown)[0]}")
        want = set(body.permissions)
        if g.system_key == "admin":
            want.add("admin.permissions")  # Aussperrschutz: die Admin-Gruppe behält die Rechteverwaltung
        for gp in db.scalars(select(GroupPermission).where(GroupPermission.group_id == g.id)):
            if gp.permission in want:
                want.discard(gp.permission)
            else:
                db.delete(gp)
        db.flush()
        db.add_all(GroupPermission(group_id=g.id, permission=p) for p in sorted(want))
    if body.parent_ids is not None:
        want_p = set(body.parent_ids)
        if want_p - set(db.scalars(select(Group.id).where(Group.id.in_(want_p)))):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unbekannte Elterngruppe")
        if db.scalar(select(Group.id).where(Group.id.in_(want_p), Group.is_system.is_(True))):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Die Gruppe „public“ kann nicht verschachtelt werden")
        for pid in want_p:
            if pid != g.id and not db.get(GroupParent, (g.id, pid)) and would_cycle(db, g.id, pid):
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "Verschachtelung ergäbe einen Kreis")
            if pid == g.id:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "Verschachtelung ergäbe einen Kreis")
        for gp in db.scalars(select(GroupParent).where(GroupParent.group_id == g.id)):
            if gp.parent_id in want_p:
                want_p.discard(gp.parent_id)
            else:
                db.delete(gp)
        db.flush()
        db.add_all(GroupParent(group_id=g.id, parent_id=pid) for pid in sorted(want_p))
    for f in ALL_FLAGS:
        if getattr(body, f) is not None:
            if g.system_key and f in FLAG_ROLE:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "Vordefinierte Gruppen lassen sich nicht verschachteln")
            set_flag(db, "group", g.id, f, bool(getattr(body, f)))
    db.flush()


def _wants_rights(body: GroupIn) -> bool:
    return body.permissions is not None or body.parent_ids is not None or any(getattr(body, f) is not None for f in ALL_FLAGS)


@router.post("/groups", response_model=GroupRow, status_code=status.HTTP_201_CREATED)
def create_group(body: GroupIn, request: Request, admin: StaffUser, db: DbDep) -> GroupRow:
    if _wants_rights(body):
        _require_local_admin(db, admin)
    if db.scalar(select(Group.id).where(Group.name == body.name)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Gruppenname vergeben")
    g = Group(name=body.name, description=(body.description or "").strip())
    db.add(g)
    db.flush()
    _apply_group_rights(db, g, body)
    db.commit()
    audit.record(db, "group.create", user_id=admin.id, target_type="group", target_id=g.id,
                 request=request, name=g.name)
    return _grow(db, g, [])


@router.patch("/groups/{group_id}", response_model=GroupRow)
def patch_group(group_id: str, body: GroupIn, request: Request, admin: StaffUser, db: DbDep) -> GroupRow:
    g = db.get(Group, group_id)
    if g is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _no_system(g)
    if _wants_rights(body):
        # Gruppenrechte: nur lokaler Admin (Mitgliedschaft in der Gruppe ist nicht nötig)
        _require_local_admin(db, admin)
    if g.system_key and body.name != g.name:
        raise HTTPException(status.HTTP_409_CONFLICT, "Vordefinierte Gruppen lassen sich nicht umbenennen")
    if db.scalar(select(Group.id).where(Group.name == body.name, Group.id != group_id)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Gruppenname vergeben")
    g.name = body.name
    if body.description is not None:
        g.description = body.description.strip()
    _apply_group_rights(db, g, body)
    db.commit()
    if _wants_rights(body):
        audit.record(db, "group.rights", user_id=admin.id, target_type="group", target_id=g.id,
                     request=request, name=g.name)
    mids = list(db.scalars(select(GroupMember.user_id).where(GroupMember.group_id == g.id)))
    return _grow(db, g, mids)


@router.post("/groups/{group_id}/reset", response_model=GroupRow)
def reset_group(group_id: str, request: Request, admin: AdminUser, db: DbDep) -> GroupRow:
    """Rechte einer vordefinierten Gruppe auf den Standard zurücksetzen."""
    _require_local_admin(db, admin)
    g = db.get(Group, group_id)
    if g is None or not g.system_key:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    reset_system_group(db, g)
    db.commit()
    audit.record(db, "group.reset", user_id=admin.id, target_type="group", target_id=g.id, request=request, name=g.name)
    mids = list(db.scalars(select(GroupMember.user_id).where(GroupMember.group_id == g.id)))
    return _grow(db, g, mids)


@router.put("/groups/{group_id}/members", response_model=GroupRow)
def set_members(group_id: str, user_ids: list[str], admin: StaffUser, db: DbDep) -> GroupRow:
    g = db.get(Group, group_id)
    if g is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _no_system(g)
    _guard_members(db, admin, g)
    db.query(GroupMember).filter(GroupMember.group_id == group_id).delete()
    valid = set(db.scalars(select(User.id).where(User.id.in_(user_ids))))
    for uid in valid:
        db.add(GroupMember(group_id=group_id, user_id=uid))
    db.commit()
    return _grow(db, g, list(valid))


@router.delete("/groups/{group_id}")
def delete_group(group_id: str, admin: StaffUser, db: DbDep) -> dict:
    g = db.get(Group, group_id)
    if g is not None:
        _no_system(g)
        if g.system_key:
            raise HTTPException(status.HTTP_409_CONFLICT, "Vordefinierte Gruppen lassen sich nicht löschen")
        _guard_members(db, admin, g)
        db.delete(g)
        db.commit()
    return {"ok": True}
