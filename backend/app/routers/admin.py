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

from .. import audit, oidc_access, rights
from ..deps import AdminUser, CurrentUser, DbDep, LocalAdmin, StaffUser
from ..config import get_settings
from ..models import ApiToken, AuditLog, Group, GroupMember, Map, Plan, PlanImage, Project, ProjectDoc, User
from ..models import now as _now
from ..security import MIN_PASSWORD_LEN, hash_password
from ..services.maps_import import dir_bytes
from ..services.realtime import broadcast_from_thread

log = logging.getLogger("sidc.admin")
router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.post("/restart")
async def restart_backend(request: Request, admin: StaffUser, db: DbDep) -> dict:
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
    roles: list[str] = Field(default_factory=list, max_length=16)
    can_create_plans: bool = False


class UserPatch(BaseModel):
    roles: list[str] | None = Field(default=None, max_length=16)  # nur die von Hand vergebenen
    can_create_plans: bool | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, max_length=256)
    display_name: str | None = Field(default=None, max_length=64)


class UserRow(BaseModel):
    id: str
    username: str
    display_name: str = ""
    roles: list[str] = []       # von Hand vergeben
    oidc_roles: list[str] = []  # aus der Anmeldung (hier nicht änderbar)
    can_create_plans: bool
    can_create_plans_effective: bool = False
    is_active: bool
    is_local: bool  # hat ein Passwort (kein reiner OIDC-User)
    protected: bool = False  # lokaler Bootstrap-Admin: nicht löschbar, Rechte/Passwort nur über die Server-Konfiguration
    has_oidc: bool = False  # mit einer OIDC-Identität verbunden
    is_bootstrap: bool = False  # Start-Admin (lokaler Notfallzugang, nicht verknüpfbar)


def is_protected_admin(u: User) -> bool:
    """Das lokale Bootstrap-Admin-Konto (BOOTSTRAP_ADMIN_USER). Es wird nur über die Server-Konfiguration
    verwaltet — nicht löschbar, Rechte/Aktivstatus/Passwort per Web-UI/API unveränderlich."""
    return bool(u.is_bootstrap) or (bool(u.password_hash) and u.username == get_settings().bootstrap_admin_user)


_PROTECTED_MSG = "Lokales Admin-Konto ist geschützt (Verwaltung nur über die Server-Konfiguration)"


def _forbid(msg: str) -> None:
    raise HTTPException(status.HTTP_403_FORBIDDEN, msg)


def _require_user_admin(actor: User, target: User) -> None:
    """Konten verwalten: Admin für alle Nicht-Admins, Local-Admin für alle."""
    if not rights.is_admin(actor):
        _forbid("Nur ein Admin darf Konten verwalten")
    if target.is_admin and target.id != actor.id and not rights.is_local_admin(actor):
        _forbid("Admin-Konten verwaltet nur der Local-Admin")


def _set_roles(actor: User, target: User, wanted: list[str]) -> list[str]:
    """Von Hand vergebene Rollen setzen. Jede Änderung muss in der Vergabe-Tabelle stehen."""
    want = set(wanted)
    unknown = want - set(rights.ROLES)
    if unknown:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unbekannte Rolle: {', '.join(sorted(unknown))}")
    have = {g.role for g in target.grants if g.source == "manual"}
    changed = want ^ have
    if changed - rights.grantable_roles(actor):
        _forbid("Diese Rolle darfst du nicht vergeben oder entziehen")
    for role in want - have:
        target.add_role(role)
    for role in have - want:
        target.remove_role(role)
    return sorted(changed)


def _row(u: User, has_oidc: bool) -> UserRow:
    return UserRow(
        id=u.id, username=u.username, display_name=u.display_name,
        roles=sorted({g.role for g in u.grants if g.source == "manual"}),
        oidc_roles=sorted({g.role for g in u.grants if g.source == "oidc"}),
        can_create_plans=u.can_create_plans, can_create_plans_effective=rights.can_create_plans(u),
        is_active=u.is_active, is_local=bool(u.password_hash),
        protected=is_protected_admin(u),
        has_oidc=has_oidc, is_bootstrap=bool(u.is_bootstrap),
    )


@router.get("/users", response_model=list[UserRow])
def list_users(actor: CurrentUser, db: DbDep) -> list[UserRow]:
    if not rights.grantable_roles(actor):  # Planer (vergeben HQ), Admin, Local-Admin
        _forbid("Keine Berechtigung für die Benutzerliste")
    linked = oidc_access.user_ids_with_identity(db)
    return [_row(u, u.id in linked) for u in db.scalars(select(User).order_by(User.username))]


@router.post("/users", response_model=UserRow, status_code=status.HTTP_201_CREATED)
def create_user(body: UserCreate, request: Request, admin: LocalAdmin, db: DbDep) -> UserRow:
    if len(body.password) < MIN_PASSWORD_LEN:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Passwort min. {MIN_PASSWORD_LEN} Zeichen")
    if db.scalar(select(User.id).where(User.username == body.username)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Benutzername vergeben")
    u = User(
        username=body.username, password_hash=hash_password(body.password),
        display_name=body.display_name.strip()[:64], can_create_plans=body.can_create_plans,
    )
    db.add(u)
    db.flush()
    _set_roles(admin, u, body.roles)
    rights.assign_default_group(db, u.id)
    db.commit()
    audit.record(db, "user.create", user_id=admin.id, target_type="user", target_id=u.id,
                 request=request, username=u.username, roles=body.roles)
    return _row(u, False)


@router.patch("/users/{user_id}", response_model=UserRow)
def patch_user(user_id: str, body: UserPatch, request: Request, actor: CurrentUser, db: DbDep) -> UserRow:
    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    account_change = any(
        getattr(body, f) is not None for f in ("can_create_plans", "is_active", "password", "display_name")
    )
    if is_protected_admin(u) and (body.roles is not None or body.password is not None
                                  or body.is_active is not None or body.can_create_plans is not None):
        _forbid(_PROTECTED_MSG)
    if account_change:
        _require_user_admin(actor, u)
    has_oidc = oidc_access.has_identity(db, u.id)
    log_after: list[tuple[str, dict]] = []  # record() speichert sofort, deshalb erst nach allen Prüfungen
    if body.roles is not None:
        changed = _set_roles(actor, u, body.roles)
        if u.id == actor.id and not rights.is_admin(u) and "admin" in changed:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Eigene Adminrolle nicht entziehbar")
        if changed:
            log_after.append(("user.roles", {"changed": changed, "roles": body.roles}))
    if body.password is not None:
        if len(body.password) < MIN_PASSWORD_LEN:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Passwort min. {MIN_PASSWORD_LEN} Zeichen")
        u.password_hash = hash_password(body.password)
        u.session_epoch = (u.session_epoch or 0) + 1  # bestehende Sessions ungültig machen
        for tok in db.scalars(select(ApiToken).where(ApiToken.user_id == u.id, ApiToken.revoked_at.is_(None))):
            tok.revoked_at = _now()  # API-Tokens überleben keinen Passwort-Reset
    if body.can_create_plans is not None:
        u.can_create_plans = body.can_create_plans
    if body.display_name is not None:
        from .auth import name_locked

        if name_locked(db, u):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Anzeigename kommt aus dem Identity-Provider")
        u.display_name = "".join(c for c in body.display_name.strip() if c.isprintable())[:64]
    if body.is_active is not None:
        if u.id == actor.id and not body.is_active:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Eigenes Konto nicht deaktivierbar")
        if body.is_active != u.is_active:
            # Entscheidung des Admins; der Abgleich hebt sie nicht auf (AUTH-R-009). Ein mitgeschickter,
            # unveränderter Wert ist keine Entscheidung und lässt die Markierung stehen.
            u.deactivated_by_sync = False
            log_after.append(("user.active", {"active": body.is_active}))
        u.is_active = body.is_active
    db.commit()
    for action, detail in log_after:
        audit.record(db, action, user_id=actor.id, target_type="user", target_id=u.id,
                     request=request, username=u.username, **detail)
    return _row(u, has_oidc)


class LinkCodeOut(BaseModel):
    code: str
    path: str  # an den eigenen Origin anhängen und der Person geben; der Code steht im Fragment
    expires_at: str


@router.post("/users/{user_id}/oidc-link", response_model=LinkCodeOut, status_code=status.HTTP_201_CREATED)
def create_oidc_link(user_id: str, request: Request, admin: LocalAdmin, db: DbDep) -> LinkCodeOut:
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
    _require_user_admin(admin, u)
    uname = u.username
    db.delete(u)
    db.commit()
    audit.record(db, "user.delete", user_id=admin.id, target_type="user", target_id=user_id,
                 request=request, username=uname)
    return {"ok": True}


@router.get("/audit")
def list_audit(
    admin: AdminUser, db: DbDep, limit: int = 100, offset: int = 0,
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
def projects_storage(admin: AdminUser, db: DbDep) -> list[dict]:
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
async def maps_storage(admin: AdminUser, db: DbDep) -> list[dict]:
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
def db_storage(admin: AdminUser, db: DbDep) -> DbStorage:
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
def system_storage(admin: AdminUser) -> list[StorageFilesystem]:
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
    """Gruppen dienen nur dem Chat; sie geben keine Rechte."""

    name: str = Field(min_length=1, max_length=64)


class GroupRow(BaseModel):
    id: str
    name: str
    is_system: bool = False
    member_ids: list[str]


def _grow(g: Group, member_ids: list[str]) -> GroupRow:
    return GroupRow(id=g.id, name=g.name, is_system=g.is_system, member_ids=member_ids)


def _no_system(g: Group) -> None:
    if g.is_system:
        raise HTTPException(status.HTTP_409_CONFLICT, "Systemgruppe ist nicht änderbar")


@router.get("/groups", response_model=list[GroupRow])
def list_groups(admin: AdminUser, db: DbDep) -> list[GroupRow]:
    out = []
    for g in db.scalars(select(Group).order_by(Group.name)):
        mids = list(db.scalars(select(GroupMember.user_id).where(GroupMember.group_id == g.id)))
        out.append(_grow(g, mids))
    return out


@router.post("/groups", response_model=GroupRow, status_code=status.HTTP_201_CREATED)
def create_group(body: GroupIn, request: Request, admin: AdminUser, db: DbDep) -> GroupRow:
    if db.scalar(select(Group.id).where(Group.name == body.name)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Gruppenname vergeben")
    g = Group(name=body.name)
    db.add(g)
    db.commit()
    audit.record(db, "group.create", user_id=admin.id, target_type="group", target_id=g.id,
                 request=request, name=g.name)
    return _grow(g, [])


@router.patch("/groups/{group_id}", response_model=GroupRow)
def patch_group(group_id: str, body: GroupIn, admin: AdminUser, db: DbDep) -> GroupRow:
    g = db.get(Group, group_id)
    if g is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _no_system(g)
    if db.scalar(select(Group.id).where(Group.name == body.name, Group.id != group_id)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Gruppenname vergeben")
    g.name = body.name
    db.commit()
    mids = list(db.scalars(select(GroupMember.user_id).where(GroupMember.group_id == g.id)))
    return _grow(g, mids)


@router.put("/groups/{group_id}/members", response_model=GroupRow)
def set_members(group_id: str, user_ids: list[str], admin: AdminUser, db: DbDep) -> GroupRow:
    g = db.get(Group, group_id)
    if g is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _no_system(g)
    db.query(GroupMember).filter(GroupMember.group_id == group_id).delete()
    valid = set(db.scalars(select(User.id).where(User.id.in_(user_ids))))
    for uid in valid:
        db.add(GroupMember(group_id=group_id, user_id=uid))
    db.commit()
    return _grow(g, list(valid))


@router.delete("/groups/{group_id}")
def delete_group(group_id: str, admin: AdminUser, db: DbDep) -> dict:
    g = db.get(Group, group_id)
    if g is not None:
        _no_system(g)
        db.delete(g)
        db.commit()
    return {"ok": True}
