"""Plan-Lebenszyklus: Liste, Anlegen, Freigabe, Archiv, Papierkorb, Ordner, Layer, Snapshot,
Klonen, Versionen. Phasen und Vererbung: phases.py, öffentliche Links: shares.py."""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session, object_session

from .. import audit
from ..config import get_settings
from ..deps import CurrentUser, DbDep, ManagerUser, PlanCtx, load_plan, require_open, require_plan_level
from ..models import (
    Annotation,
    Briefing,
    ImagePlacement,
    InheritLink,
    Layer,
    Map,
    Marker,
    Orbat,
    OrbatNode,
    Phase,
    PlacedCopy,
    Plan,
    PlanFolder,
    PlanImage,
    PlanVersion,
    Project,
    Stroke,
    User,
    now,
)
from ..rights import (
    BRIEFINGS,
    RELEASES,
    access_for,
    can_create_plans,
    is_manager,
    level_of,
    released_of,
    users_with_role,
)
from ..schemas import (
    FolderIn,
    FolderPatchIn,
    PlanCloneIn,
    PlanCreateIn,
    PlanListItem,
    PlanMoveIn,
    PlanOut,
    PlanPatchIn,
    PlanProjectIn,
    PlanProjectListItem,
    PlanReleaseIn,
    VersionCreateIn,
)
from ..services import notify, scene
from ..services import placed
from .orbat import movable_nodes
from ..services import refs as refs_svc
from ..services.realtime import broadcast_from_thread

router = APIRouter(prefix="/plans", tags=["plans"])
folders_router = APIRouter(prefix="/folders", tags=["folders"])

EditorPlan = Annotated[Plan, Depends(require_plan_level("editor"))]
OwnerPlan = Annotated[Plan, Depends(require_plan_level("owner"))]
ViewerPlan = Annotated[Plan, Depends(require_plan_level("viewer"))]
# Auch im Archiv erlaubt: umbenennen, verschieben, löschen, Versionen ansehen
SortPlan = Annotated[Plan, Depends(require_plan_level("owner", archived_ok=True))]
VersionsPlan = Annotated[Plan, Depends(require_plan_level("editor", archived_ok=True))]


# ─── CRUD ──────────────────────────────────────────────────────────────────

def live_project(db: Session, plan: Plan) -> str | None:
    """Projekt des Plans. Liegt es im Papierkorb, steht der Plan solange normal in der Planliste."""
    proj = db.get(Project, plan.project_id) if plan.project_id else None
    return proj.id if proj is not None and proj.deleted_at is None else None


def _shown(plan: Plan) -> dict:
    out = PlanOut.model_validate(plan)
    if plan.project_id and live_project(object_session(plan), plan) is None:
        out.project_id = out.folder_id = None
    return out.model_dump()


def _item(plan: Plan, user: User) -> PlanListItem:
    access = access_for(user, plan)
    return PlanListItem(**_shown(plan), level=level_of(user, plan) or "viewer",
                        release=sorted(access.release), can_link=access.can_link)


@router.get("", response_model=list[PlanListItem])
def list_plans(user: CurrentUser, db: DbDep, project_id: str | None = None, archived: bool = False) -> list[PlanListItem]:
    """Ohne project_id nur Pläne ohne Projekt; ``archived`` zeigt das Archiv (Planer/Admin)."""
    q = select(Plan).where(Plan.deleted_at.is_(None))
    if archived:
        if not is_manager(user):
            return []
        q = q.where(Plan.archived_at.is_not(None))
    else:
        q = q.where(Plan.archived_at.is_(None))
        trashed = select(Project.id).where(Project.deleted_at.is_not(None))
        q = (q.where(Plan.project_id == project_id) if project_id
             else q.where(or_(Plan.project_id.is_(None), Plan.project_id.in_(trashed))))
    return [_item(p, user) for p in db.scalars(q.order_by(Plan.updated_at.desc())) if access_for(user, p)]


@router.get("/in-projects", response_model=list[PlanProjectListItem])
def list_plans_in_projects(user: CurrentUser, db: DbDep) -> list[PlanProjectListItem]:
    """Alle Projekt-Pläne, die für den Anfragenden freigegeben sind – auch wenn er das Projekt
    selbst nicht sieht (Projekte sehen nur Planer und Admin)."""
    q = (
        select(Plan, Project.name)
        .join(Project, Project.id == Plan.project_id)
        .where(Plan.deleted_at.is_(None), Plan.archived_at.is_(None), Project.deleted_at.is_(None))
        .order_by(Plan.updated_at.desc())
    )
    return [
        PlanProjectListItem(**_item(plan, user).model_dump(), project_name=pname)
        for plan, pname in db.execute(q).all() if access_for(user, plan)
    ]


@router.get("/trash", response_model=list[PlanListItem])
def list_trash(user: CurrentUser, db: DbDep) -> list[PlanListItem]:
    """Papierkorb: Planer/Admin sehen alles, alle anderen nur, was sie selbst gelöscht haben."""
    q = select(Plan).where(Plan.deleted_at.is_not(None)).order_by(Plan.deleted_at.desc())
    return [_item(p, user) for p in db.scalars(q) if _may_restore(user, p)]


def _may_restore(user, plan: Plan) -> bool:
    return is_manager(user) or plan.deleted_by == user.id


def _deleted_plan(plan_id: str, user, db) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None or plan.deleted_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Nicht im Papierkorb")
    if not _may_restore(user, plan):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Planer, Admin oder wer den Plan gelöscht hat")
    return plan


@router.post("/{plan_id}/undelete", response_model=PlanOut)
def undelete_plan(plan_id: str, request: Request, user: CurrentUser, db: DbDep) -> Plan:
    plan = _deleted_plan(plan_id, user, db)
    plan.deleted_at = None
    plan.deleted_by = None
    db.commit()
    audit.record(db, "plan.restore", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name)
    return plan


@router.delete("/{plan_id}/purge")
def purge_plan(plan_id: str, request: Request, user: ManagerUser, db: DbDep) -> dict:
    """Endgültig: entfernt alles, was nur zum Plan gehört. Erbende Pläne bekommen vorher eine
    feste Kopie (auch solche im Papierkorb)."""
    plan = _deleted_plan(plan_id, user, db)
    audit.record(db, "plan.purge", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name)
    phase_ids = list(db.scalars(select(Phase.id).where(Phase.plan_id == plan.id)))
    heirs = scene.detach_heirs(db, phase_ids)
    refs_svc.drop(db, "annotation", list(db.scalars(select(Annotation.id).where(Annotation.plan_id == plan.id))))
    scene.delete_phase_content(db, phase_ids)
    scene.drop_archive_orbats(db, plan.id)
    placed.drop_copies(db, plan.id)
    db.delete(plan)
    db.commit()
    _thumb_path(plan_id).unlink(missing_ok=True)
    (_settings.uploads_dir / "thumbs" / f"{plan_id}.png").unlink(missing_ok=True)
    for pid in heirs:
        broadcast_from_thread(pid, {"type": "phases.changed"})
    return {"ok": True}


@router.post("", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
def create_plan(body: PlanCreateIn, request: Request, user: CurrentUser, db: DbDep) -> Plan:
    """Phasen entstehen erst beim ersten Öffnen (Missionsbeginn, phases.start_plan)."""
    project_id = body.project_id or None
    if project_id is not None:
        _require_project(db, user, project_id)
    elif not can_create_plans(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung, Pläne zu erstellen")
    folder_id = body.folder_id or None
    _check_folder_scope(db, folder_id, project_id)
    if db.get(Map, body.map_id) is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unbekannte Karte")
    plan = Plan(name=body.name, map_id=body.map_id, folder_id=folder_id, project_id=project_id,
                created_by=user.id, released=[])
    db.add(plan)
    db.flush()
    db.add(Layer(plan_id=plan.id, name="Allgemein", is_default=True))
    if body.released:
        _set_release(db, user, plan, body.released)
    db.commit()
    audit.record(db, "plan.create", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name, map_id=plan.map_id)
    return plan


@router.get("/{plan_id}", response_model=PlanOut)
def get_plan(plan: ViewerPlan) -> Plan:
    return plan


@router.patch("/{plan_id}", response_model=PlanOut)
def patch_plan(body: PlanPatchIn, plan: SortPlan, db: DbDep) -> Plan:
    """Umbenennen / Operationsbeginn setzen (Planer, Admin, Ersteller)."""
    if "h_hour" in body.model_fields_set:
        require_open(plan)
    if body.name is not None and body.name.strip():
        plan.name = body.name.strip()
    if "h_hour" in body.model_fields_set:
        plan.h_hour = body.h_hour
    db.commit()
    return plan


@router.post("/{plan_id}/move", response_model=PlanOut)
def move_plan(body: PlanMoveIn, plan: SortPlan, user: CurrentUser, db: DbDep) -> Plan:
    """Plan in einen Ordner (oder auf die oberste Ebene, folder_id=null) verschieben."""
    if plan.project_id and not is_manager(user):  # Ordner im Projekt gehören den Planern
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Missionsplaner und Admin")
    project = live_project(db, plan)
    _check_folder_scope(db, body.folder_id, project)
    if body.folder_id and plan.project_id != project:  # Projekt im Papierkorb: neu einsortiert heißt herausgelöst
        _assign_project(db, plan, None)
    plan.folder_id = body.folder_id
    if body.ordering is not None:
        plan.ordering = body.ordering
    db.commit()
    return plan


def _assign_project(db: Session, plan: Plan, target: str | None) -> None:
    plan.project_id = target
    plan.folder_id = None  # Ordner gehört zum alten Kontext
    db.execute(update(PlanImage).where(PlanImage.plan_id == plan.id).values(project_id=target))
    refs_svc.rebuild_plan_annotations(db, plan)  # Verweis-Index folgt dem Projekt


@router.post("/{plan_id}/project", response_model=PlanOut)
def set_plan_project(
    body: PlanProjectIn, request: Request, plan: SortPlan, user: CurrentUser, db: DbDep
) -> Plan:
    """Plan in ein Projekt verschieben bzw. herauslösen (project_id=null): nur Planer und Admin."""
    if not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Missionsplaner und Admin")
    target = body.project_id or None
    if target is not None:
        _require_project(db, user, target)
    _check_folder_scope(db, body.folder_id, target)
    if target == plan.project_id and body.folder_id:
        plan.folder_id = body.folder_id
        db.commit()
    elif target != plan.project_id:
        _assign_project(db, plan, target)
        plan.folder_id = body.folder_id
        db.commit()
        audit.record(db, "plan.project", user_id=user.id, target_type="plan", target_id=plan.id,
                     request=request, project_id=target)
    return plan


# ─── Freigabe und Archiv ───────────────────────────────────────────────────

def _set_release(db: Session, user: User, plan: Plan, wanted: list[str]) -> None:
    """Freigabe pro Rollenfamilie (Planer, Admin, Ersteller); wer neu dazukommt, wird benachrichtigt."""
    new = [r for r in RELEASES if r in wanted]
    if (set(new) ^ released_of(plan)) - access_for(user, plan).release:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Planer, Admin oder Ersteller geben frei")
    added = set(new) - released_of(plan)
    plan.released = new
    if not added:
        return
    recipients: set[str] = set()
    if "player" in added:
        recipients |= set(db.scalars(select(User.id).where(User.is_active.is_(True))))
    for role in added - {"player"}:
        recipients |= set(users_with_role(db, role))
    recipients.discard(user.id)
    notify.send(db, recipients, "plan_shared", actor=user, title=plan.name, plan_id=plan.id)


@router.put("/{plan_id}/release", response_model=PlanOut)
def set_release(body: PlanReleaseIn, request: Request, plan: ViewerPlan, user: CurrentUser, db: DbDep) -> Plan:
    if not access_for(user, plan).release:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Planer, Admin oder Ersteller geben frei")
    require_open(plan)
    _set_release(db, user, plan, body.released)
    db.commit()
    audit.record(db, "plan.release", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, released=plan.released)
    broadcast_from_thread(plan.id, {"type": "phases.changed"})
    return plan


class UnarchiveIn(BaseModel):
    relink: bool = False  # True: Verknüpfungen (Vererbung, ORBAT, Projektinhalte) wiederherstellen; False: Archivstand behalten


@router.post("/{plan_id}/archive", response_model=PlanOut)
def archive_plan(plan_id: str, request: Request, user: ManagerUser, db: DbDep) -> Plan:
    """Archivieren = feste Kopie: Geerbtes wird übernommen und folgt dem Ursprung nicht mehr."""
    plan = load_plan(plan_id, db)
    if plan.archived_at is None:
        scene.archive(db, plan, user.id)
        db.commit()
        audit.record(db, "plan.archive", user_id=user.id, target_type="plan", target_id=plan.id,
                     request=request, name=plan.name)
        broadcast_from_thread(plan.id, {"type": "phases.changed"})
    return plan


@router.get("/{plan_id}/archive")
def archive_info(plan_id: str, user: ManagerUser, db: DbDep) -> dict:
    """Für das Menü beim Zurückholen: lassen sich Verknüpfungen wiederherstellen? ``lost`` sind
    übernommene Phasen, deren Quelle im Papierkorb liegt; sie bleiben als Kopie."""
    plan = load_plan(plan_id, db)
    links = list(db.scalars(select(InheritLink).where(InheritLink.plan_id == plan.id, InheritLink.active.is_(False))))
    orbats = db.scalar(select(func.count(Orbat.id)).where(Orbat.archive_plan_id == plan.id)) or 0
    contents = db.scalar(select(func.count(PlacedCopy.id)).where(PlacedCopy.plan_id == plan.id)) or 0
    return {"archived": plan.archived_at is not None, "can_relink": bool(links or orbats or contents),
            "links": len(links), "orbats": orbats, "contents": contents, "lost": scene.lost_sources(db, plan.id)}


@router.post("/{plan_id}/unarchive", response_model=PlanOut)
def unarchive_plan(plan_id: str, body: UnarchiveIn, request: Request, user: ManagerUser, db: DbDep) -> Plan:
    plan = load_plan(plan_id, db)
    if plan.archived_at is not None:
        scene.unarchive(db, plan, relink=body.relink)
        db.commit()
        audit.record(db, "plan.unarchive", user_id=user.id, target_type="plan", target_id=plan.id,
                     request=request, name=plan.name, relink=body.relink)
        broadcast_from_thread(plan.id, {"type": "phases.changed"})
    return plan


# ─── Ordner (Plan-Gruppen) ─────────────────────────────────────────────────

def _require_project(db: Session, user, project_id: str) -> Project:
    """Projekte sehen nur Planer und Admin; für alle anderen gibt es sie nicht."""
    proj = db.get(Project, project_id)
    if proj is None or proj.deleted_at is not None or not is_manager(user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Projekt nicht gefunden")
    return proj


def _check_folder_scope(db: Session, folder_id: str | None, project_id: str | None) -> PlanFolder | None:
    """Ordner muss existieren und zum selben Projekt gehören (bzw. beide ohne Projekt)."""
    if folder_id is None:
        return None
    f = db.get(PlanFolder, folder_id)
    if f is None or (f.project_id or None) != (project_id or None):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Ordner nicht gefunden")
    return f


def _folder_out(f: PlanFolder) -> dict:
    return {"id": f.id, "name": f.name, "parent_id": f.parent_id, "ordering": f.ordering,
            "project_id": f.project_id, "created_by": f.created_by}


def _require_folder_manage(db: Session, user, f: PlanFolder) -> None:
    """Umbenennen/Verschieben/Löschen: Planer, Admin oder Ersteller (Projekt-Ordner: Planer/Admin);
    Alt-Ordner ohne Ersteller auch jeder, der Pläne anlegen darf."""
    if f.project_id:
        _require_project(db, user, f.project_id)
        return
    if is_manager(user) or f.created_by == user.id or (f.created_by is None and can_create_plans(user)):
        return
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Planer, Admin oder Ersteller des Ordners")


def _is_descendant(db: Session, folder_id: str, maybe_ancestor_id: str) -> bool:
    """True, wenn maybe_ancestor_id im Elternpfad von folder_id liegt (Zyklus-Schutz)."""
    seen: set[str] = set()
    cur: str | None = folder_id
    while cur and cur not in seen:
        if cur == maybe_ancestor_id:
            return True
        seen.add(cur)
        f = db.get(PlanFolder, cur)
        cur = f.parent_id if f else None
    return False


@folders_router.get("")
def list_folders(user: CurrentUser, db: DbDep, project_id: str | None = None) -> list[dict]:
    q = select(PlanFolder)
    if project_id:
        _require_project(db, user, project_id)
        q = q.where(PlanFolder.project_id == project_id)
    else:
        q = q.where(PlanFolder.project_id.is_(None))
    rows = list(db.scalars(q.order_by(PlanFolder.ordering, PlanFolder.name)))
    if not is_manager(user):  # sonst nur Ordner (samt Elternordnern), in denen man einen Plan sieht
        parent = {f.id: f.parent_id for f in rows}
        todo = [f.id for f in rows if f.created_by == user.id]
        todo += [p.folder_id for p in db.scalars(select(Plan).where(
            Plan.folder_id.in_(parent), Plan.deleted_at.is_(None), Plan.archived_at.is_(None)))
            if access_for(user, p)]
        seen: set[str] = set()
        while todo:
            fid = todo.pop()
            if fid in parent and fid not in seen:
                seen.add(fid)
                todo.append(parent[fid])
        rows = [f for f in rows if f.id in seen]
    return [_folder_out(f) for f in rows]


@folders_router.post("", status_code=status.HTTP_201_CREATED)
def create_folder(body: FolderIn, user: CurrentUser, db: DbDep) -> dict:
    project_id = body.project_id or None
    if project_id is not None:
        _require_project(db, user, project_id)
    elif not can_create_plans(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung, Ordner anzulegen")
    _check_folder_scope(db, body.parent_id, project_id)
    nxt = db.scalar(select(func.coalesce(func.max(PlanFolder.ordering), -1)))
    f = PlanFolder(
        name=((body.name or "").strip() or "Ordner")[:128],
        parent_id=body.parent_id,
        project_id=project_id,
        ordering=int(nxt) + 1,
        created_by=user.id,
    )
    db.add(f)
    db.commit()
    return _folder_out(f)


@folders_router.patch("/{folder_id}")
def patch_folder(folder_id: str, body: FolderPatchIn, user: CurrentUser, db: DbDep) -> dict:
    f = db.get(PlanFolder, folder_id)
    if f is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _require_folder_manage(db, user, f)
    if body.name is not None and body.name.strip():
        f.name = body.name.strip()[:128]
    if body.parent_id is not None:
        if body.parent_id == folder_id or _is_descendant(db, body.parent_id, folder_id):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Zyklus im Ordnerbaum")
        _check_folder_scope(db, body.parent_id, f.project_id)
        f.parent_id = body.parent_id
    elif body.move_to_root:
        f.parent_id = None
    if body.ordering is not None:
        f.ordering = body.ordering
    db.commit()
    return _folder_out(f)


@folders_router.delete("/{folder_id}")
def delete_folder(folder_id: str, user: CurrentUser, db: DbDep) -> dict:
    f = db.get(PlanFolder, folder_id)
    if f is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _require_folder_manage(db, user, f)
    # Inhalt eine Ebene nach oben ziehen, dann Ordner entfernen
    db.execute(update(Plan).where(Plan.folder_id == folder_id).values(folder_id=f.parent_id))
    db.execute(
        update(PlanFolder).where(PlanFolder.parent_id == folder_id).values(parent_id=f.parent_id)
    )
    db.delete(f)
    db.commit()
    return {"ok": True}


@router.delete("/{plan_id}")
def delete_plan(plan: SortPlan, request: Request, user: CurrentUser, db: DbDep) -> None:
    plan.deleted_at = now()
    plan.deleted_by = user.id
    db.commit()
    audit.record(db, "plan.delete", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name)


_settings = get_settings()


def _thumb_path(plan_id: str):
    d = _settings.uploads_dir / "thumbs"
    d.mkdir(parents=True, exist_ok=True)
    # „.player“: immer die Spieler-Ansicht. Ältere Bilder (<id>.png) konnten MB/Zeus zeigen und zählen nicht mehr.
    return d / f"{plan_id}.player.png"


@router.put("/{plan_id}/thumbnail")
async def put_thumbnail(plan: EditorPlan, request: Request) -> dict:
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > 600_000:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Vorschaubild zu groß")
    raw = bytes(buf)
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Kein PNG")
    await run_in_threadpool(lambda: _thumb_path(plan.id).write_bytes(raw))
    return {"ok": True}


@router.get("/{plan_id}/thumbnail")
def get_thumbnail(plan: ViewerPlan) -> Response:
    p = _thumb_path(plan.id)
    if not p.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return Response(p.read_bytes(), media_type="image/png", headers={"Cache-Control": "max-age=60"})


@router.get("/{plan_id}/content")
def list_placed(ctx: PlanCtx, db: DbDep) -> list[dict]:
    """In diesem Plan platzierte Projektinhalte, die man hier sehen darf."""
    return placed.listing(db, ctx.plan, ctx.access.read)


@router.get("/{plan_id}/content/{typ}/{tid}")
def get_placed(typ: str, tid: str, ctx: PlanCtx, db: DbDep) -> dict:
    out = placed.item(db, ctx.plan, typ, tid, ctx.access.read)
    if out is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return out


@router.get("/{plan_id}/snapshot")
def get_snapshot(ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    plan, access = ctx.plan, ctx.access
    mp = db.get(Map, plan.map_id)
    layers = db.scalars(select(Layer).where(Layer.plan_id == plan.id).order_by(Layer.ordering))
    out = {
        "plan": PlanOut(**_shown(plan)).model_dump(mode="json"),
        "map_meta": mp.meta if mp else {},
        "map_missing": mp is None,  # gelöschte Karte: Plan bleibt lesbar, nur ohne Kartenbild
        "access": access.out(),
        "layers": [_layer_out(ly) for ly in layers],
        "needs_start": not scene.phases_of(db, plan.id) and access.owner and plan.archived_at is None,
        **scene.snapshot(db, plan, access.read),
    }
    if not access.manage:  # ORBAT-Marker, die diese Person verschieben (nicht ändern) darf
        out["movable_orbat_nodes"] = movable_nodes(db, user, plan.id)
    if access.manage:  # Herkunft geerbter Inhalte (Hinweis vor dem Bearbeiten)
        out["inherited_sources"] = [
            {"layer": scene.inherited_layer(phase.plane), "phase_id": phase.id, "phase_name": phase.name,
             "plan_id": source.id, "plan_name": source.name, "plane": phase.plane}
            for _l, phase, source in scene.links_into(db, plan.id)
        ]
    scene.remember_open(db, user.id, plan.id)
    return out


# ─── Taktische Layer (eigene, plan-weit; Auto-Layer BLUFOR/REDFOR/… liegen im Client) ──

class LayerBody(BaseModel):
    name: str | None = None
    color: int | None = None
    ordering: int | None = None


def _layer_out(ly: Layer) -> dict:
    return {
        "id": ly.id, "name": ly.name, "color": ly.color, "ordering": ly.ordering,
        "group_id": ly.group_id, "is_default": ly.is_default,
    }


def _layers_of(db: Session, plan_id: str) -> list[dict]:
    return [
        _layer_out(ly)
        for ly in db.scalars(select(Layer).where(Layer.plan_id == plan_id).order_by(Layer.ordering, Layer.created_at))
    ]


def _clean_layer_name(db: Session, plan_id: str, raw: str | None, *, keep_id: str | None = None) -> str:
    name = (raw or "").strip()[:40]
    if not name:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Name fehlt")
    low = name.casefold()
    reserved = {"blufor", "bluefor", "redfor", "opfor", "civ", "greenfor", "civ/greenfor", "unbekannt"}
    if low in reserved:
        raise HTTPException(status.HTTP_409_CONFLICT, "Name ist für einen Standard-Layer reserviert")
    for ly in db.scalars(select(Layer).where(Layer.plan_id == plan_id)):
        if ly.id != keep_id and ly.name.casefold() == low:
            raise HTTPException(status.HTTP_409_CONFLICT, "Layer existiert bereits")
    return name


@router.get("/{plan_id}/layers")
def list_layers(plan: ViewerPlan, db: DbDep) -> list[dict]:
    return _layers_of(db, plan.id)


@router.post("/{plan_id}/layers", status_code=status.HTTP_201_CREATED)
def create_layer(body: LayerBody, plan: EditorPlan, db: DbDep) -> dict:
    name = _clean_layer_name(db, plan.id, body.name)
    nxt = db.scalar(select(func.coalesce(func.max(Layer.ordering), 0)).where(Layer.plan_id == plan.id))
    ly = Layer(plan_id=plan.id, name=name, color=body.color if body.color is not None else -1,
               ordering=int(nxt or 0) + 1)
    db.add(ly)
    db.commit()
    broadcast_from_thread(plan.id, {"type": "layers.changed", "layers": _layers_of(db, plan.id)})
    return _layer_out(ly)


@router.patch("/{plan_id}/layers/{layer_id}")
def patch_layer(layer_id: str, body: LayerBody, plan: EditorPlan, db: DbDep) -> dict:
    ly = db.get(Layer, layer_id)
    if ly is None or ly.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if ly.is_default:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Standard-Layer kann nicht geändert werden")
    if body.name is not None:
        ly.name = _clean_layer_name(db, plan.id, body.name, keep_id=ly.id)
    if body.color is not None:
        ly.color = body.color
    if body.ordering is not None:
        ly.ordering = body.ordering
    db.commit()
    broadcast_from_thread(plan.id, {"type": "layers.changed", "layers": _layers_of(db, plan.id)})
    return _layer_out(ly)


@router.delete("/{plan_id}/layers/{layer_id}")
def delete_layer(layer_id: str, plan: EditorPlan, db: DbDep) -> dict:
    ly = db.get(Layer, layer_id)
    if ly is None or ly.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if ly.is_default:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Standard-Layer kann nicht gelöscht werden")
    # Objekte behalten (zurück auf "kein eigener Layer") — nicht per FK allein verlassen (SQLite-Tests)
    db.execute(update(Marker).where(Marker.layer_id == ly.id).values(layer_id=None))
    db.execute(update(Stroke).where(Stroke.layer_id == ly.id).values(layer_id=None))
    db.delete(ly)
    db.commit()
    broadcast_from_thread(plan.id, {"type": "layers.changed", "layers": _layers_of(db, plan.id), "removed": layer_id})
    return {"ok": True}


# ─── Klonen ────────────────────────────────────────────────────────────────

@router.post("/{plan_id}/clone", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
def clone_plan(body: PlanCloneIn, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> Plan:
    """Kopiert nur, was man selbst lesen darf."""
    plan, access = ctx.plan, ctx.access
    if not can_create_plans(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung, Pläne zu erstellen")
    clone_project: str | None = None
    if body.folder_id is not None:
        tf = db.get(PlanFolder, body.folder_id)
        if tf is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Ordner nicht gefunden")
        clone_project = tf.project_id
        if clone_project:
            _require_project(db, user, clone_project)
    elif is_manager(user):  # ohne Zielordner bleibt der Klon im Projekt des Originals
        clone_project = live_project(db, plan)
    clone = Plan(name=body.name, map_id=plan.map_id, folder_id=body.folder_id, project_id=clone_project,
                 created_by=user.id, h_hour=plan.h_hour, released=[])
    db.add(clone)
    db.flush()

    layers: dict[str, str] = {}
    for ly in db.scalars(select(Layer).where(Layer.plan_id == plan.id)):
        nl = Layer(plan_id=clone.id, name=ly.name, color=ly.color, ordering=ly.ordering,
                   group_id=ly.group_id, is_default=ly.is_default)
        db.add(nl)
        db.flush()
        layers[ly.id] = nl.id
    if not layers:
        db.add(Layer(plan_id=clone.id, name="Allgemein", is_default=True))

    pairs: list[tuple[Phase, Phase]] = []
    for src in scene.phases_of(db, plan.id):
        if src.plane not in access.read:
            continue
        start, end = scene.span(src)
        dst = Phase(plan_id=clone.id, name=src.name, ordering=src.ordering, plane=src.plane,
                    start_at=start, end_at=end, notes=src.notes)
        db.add(dst)
        db.flush()
        pairs.append((src, dst))
    phase_map = {src.id: dst.id for src, dst in pairs}
    images: dict[str, str] = {}
    groups: dict[int, int] = {}
    for src, dst in pairs:
        scene.copy_objects(db, src, dst, user.id, layers, images=images, groups=groups, phase_map=phase_map,
                           keep_placed=access.manage)

    if access.manage:  # Vererbung mitnehmen
        for link, _phase, _source in scene.links_into(db, plan.id):
            db.add(InheritLink(plan_id=clone.id, source_phase_id=link.source_phase_id, created_by=user.id))
    if body.copy_briefings:  # OPORD/Briefings, soweit man sie lesen darf; Bilder nur, wenn sie mitkamen
        for b in db.scalars(select(Briefing).where(Briefing.plan_id == plan.id)):
            if set(BRIEFINGS.get(b.kind, {"read": ()})["read"]) & access.roles:
                db.add(Briefing(plan_id=clone.id, kind=b.kind, updated_by=user.id, blocks=[
                    {**x, "image_id": images.get(x.get("image_id") or "", "")} for x in b.blocks or []]))
    refs_svc.rebuild_plan_annotations(db, clone)
    if body.copy_release and access.owner:
        _set_release(db, user, clone, list(released_of(plan)))
    db.commit()
    audit.record(db, "plan.clone", user_id=user.id, target_type="plan", target_id=clone.id,
                 request=request, source=plan.id, name=body.name)
    return clone


# ─── Versionen ─────────────────────────────────────────────────────────────

@router.get("/{plan_id}/versions")
def list_versions(plan: VersionsPlan, db: DbDep) -> list[dict]:
    rows = list(
        db.scalars(
            select(PlanVersion)
            .where(PlanVersion.plan_id == plan.id)
            .order_by(PlanVersion.created_at.desc())
        )
    )
    names = {
        u.id: u.label
        for u in db.scalars(select(User).where(User.id.in_({v.created_by for v in rows if v.created_by})))
    }
    out = []
    for v in rows:
        snap = v.snapshot or {}
        out.append(
            {
                "id": v.id,
                "label": v.label,
                "created_at": v.created_at.isoformat(),
                "author": names.get(v.created_by or "", "?"),
                "marker_count": len(snap.get("markers", [])),
                "stroke_count": len(snap.get("strokes", [])),
                "has_briefings": "briefings" in snap,
            }
        )
    return out


def _own_content(db: Session, plan_id: str) -> dict:
    """Alle eigenen Objekte aller Ebenen samt Briefings (bleibt auf dem Server)."""
    ids = set(db.scalars(select(Phase.id).where(Phase.plan_id == plan_id)))
    out: dict = {
        k: [{**d, **{f: getattr(o, f) for f in ("created_by", "guest_name") if getattr(o, f, None)}} for o, d in v]
        for k, v in scene.objects_in(db, plan_id, ids).items()
    }
    out["briefings"] = {b.kind: b.blocks for b in db.scalars(select(Briefing).where(Briefing.plan_id == plan_id))}
    return out


@router.post("/{plan_id}/versions", status_code=status.HTTP_201_CREATED)
def create_version(body: VersionCreateIn, plan: EditorPlan, user: CurrentUser, db: DbDep) -> dict:
    v = PlanVersion(plan_id=plan.id, label=body.label, snapshot=_own_content(db, plan.id), created_by=user.id)
    db.add(v)
    db.commit()
    return {"id": v.id}


@router.delete("/{plan_id}/versions/{version_id}", status_code=status.HTTP_204_NO_CONTENT, response_class=Response)
def delete_version(version_id: str, plan: OwnerPlan, db: DbDep) -> Response:
    v = db.get(PlanVersion, version_id)
    if v is None or v.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    db.delete(v)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


class RestoreIn(BaseModel):
    briefings: bool = False  # auch OPORD/Briefings auf den Stand der Version setzen


@router.post("/{plan_id}/restore/{version_id}")
def restore_version(version_id: str, plan: OwnerPlan, user: CurrentUser, db: DbDep,
                    body: RestoreIn | None = None) -> None:
    """Setzt nur die Ebenen zurück, in die man selbst schreiben darf. Notizen mit Projektinhalt
    setzt nur ein Planer/Admin zurück; für alle anderen bleiben sie, wie sie sind."""
    v = db.get(PlanVersion, version_id)
    if v is None or v.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    access = access_for(user, plan)
    write = access.write
    phase_ids = set(db.scalars(select(Phase.id).where(
        Phase.plan_id == plan.id, Phase.deleted_at.is_(None), Phase.plane.in_(write)
    )))
    # Sicherungs-Version des aktuellen Stands vor dem Zurücksetzen
    db.add(PlanVersion(
        plan_id=plan.id,
        label=f"vor Wiederherstellung ({v.label or v.created_at.strftime('%d.%m. %H:%M')})",
        snapshot=_own_content(db, plan.id),
        created_by=user.id,
    ))
    snap = v.snapshot or {}
    layer_ids = set(db.scalars(select(Layer.id).where(Layer.plan_id == plan.id)))
    # ORBAT-Verluste: zerstörte Marker der alten Menge zurückbuchen, die der Version abziehen
    from ..sidc_status import status_from_sidc
    from .live import _losses, _sync_node

    def current(model):
        return list(db.scalars(select(model).where(model.plan_id == plan.id, model.phase_id.in_(phase_ids))))

    node_delta: dict[str, int] = {}
    for m in current(Marker):
        if m.orbat_node_id:
            node_delta[m.orbat_node_id] = node_delta.get(m.orbat_node_id, 0) + _losses(
                status_from_sidc(m.sidc), m.orbat_strength
            )

    # Alte Versionen kennen Objekte ohne (oder mit inzwischen gelöschter) Phase → erste Spieler-Phase
    existing = set(db.scalars(select(Phase.id).where(Phase.plan_id == plan.id)))
    fallback = next((p.id for p in scene.phases_of(db, plan.id) if p.plane == "player" and p.id in phase_ids), None)

    authors = set(db.scalars(select(User.id)))

    def fix(d: dict) -> dict:
        d = {k: d[k] for k in d if k != "id"}
        if d.get("created_by") not in authors:
            d.pop("created_by", None)
        if d.get("phase_id") not in existing:
            d["phase_id"] = fallback
        if "extra_phase_ids" in d:
            d["extra_phase_ids"] = [x for x in (d["extra_phase_ids"] or []) if x in phase_ids]
        if "layer_id" in d and d["layer_id"] not in layer_ids:
            d["layer_id"] = None
        return d

    def wanted(key: str) -> list[dict]:
        return [d for d in (fix(x) for x in snap.get(key, [])) if d.get("phase_id") in phase_ids]

    for m in current(Marker):
        db.delete(m)
    for st in current(Stroke):
        db.delete(st)
    old_ann_ids: list[str] = []
    for a in current(Annotation):
        if a.placed and not access.manage:
            continue
        old_ann_ids.append(a.id)
        db.delete(a)
    for pl in current(ImagePlacement):
        db.delete(pl)
    db.flush()
    for md in wanted("markers"):
        nid = md.get("orbat_node_id")
        if nid and db.get(OrbatNode, nid) is None:
            md["orbat_node_id"] = nid = None
        if nid:
            node_delta[nid] = node_delta.get(nid, 0) - _losses(status_from_sidc(md.get("sidc")), md.get("orbat_strength"))
        db.add(Marker(plan_id=plan.id, **md))
    for sd in wanted("strokes"):
        db.add(Stroke(plan_id=plan.id, **sd))
    for ad in wanted("annotations"):
        if "placed" not in ad:  # Version von früher: gilt als vom wiederherstellenden Planer platziert
            ad["placed"] = placed.allowed(ad.get("text")) if access.manage else []
        elif ad["placed"] and not access.manage:
            continue
        db.add(Annotation(plan_id=plan.id, **ad))
    db.flush()
    refs_svc.rebuild_plan_annotations(db, plan, old_ann_ids)
    # Bilddaten selbst sind nicht in der Version → nur Platzierungen
    image_ids = set(db.scalars(select(PlanImage.id).where(PlanImage.plan_id == plan.id)))
    for pd in wanted("image_placements"):
        if pd.get("image_id") in image_ids:
            db.add(ImagePlacement(plan_id=plan.id, **pd))
    if body is not None and body.briefings and "briefings" in snap:
        for kind, rule in BRIEFINGS.items():
            if not set(rule["write"]) & access.roles:
                continue
            row = db.get(Briefing, (plan.id, kind))
            blocks = snap["briefings"].get(kind)
            if blocks is None:
                if row is not None:
                    db.delete(row)
                continue
            if row is None:
                row = Briefing(plan_id=plan.id, kind=kind)
                db.add(row)
            row.blocks, row.updated_by, row.updated_at = blocks, user.id, now()
    plan.updated_at = now()
    db.commit()
    for nid, delta in node_delta.items():  # qty_current + Status der Knoten neu abgleichen
        _sync_node(db, nid, delta=delta)
    broadcast_from_thread(plan.id, {"type": "phases.changed"})  # Clients laden den Snapshot neu
