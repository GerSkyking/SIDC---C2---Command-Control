"""Plan-Lebenszyklus: CRUD, ACL, Klonen, Versionen, Snapshot-Laden."""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel

from ..config import get_settings
from sqlalchemy import delete as sa_delete
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from .. import audit
from ..services import notify
from ..services import refs as refs_svc

from ..deps import CurrentUser, DbDep, load_plan, require_plan_level
from ..ratelimit import hit_limit
from ..models import (
    Annotation,
    ImagePlacement,
    Layer,
    Marker,
    OrbatNode,
    Phase,
    Plan,
    PlanACL,
    PlanFolder,
    PlanImage,
    PlanOrbat,
    Project,
    PlanVersion,
    Stroke,
    User,
    now,
)
from ..sidc_status import GENERIC_HOSTILE_SIDC, sidc_with_status
from ..permissions import (
    PERM_PLANS_CREATE,
    can_create_plans,
    group_permissions,
    effective_level,
    effective_mission_builder,
    effective_zeus,
    effective_technician,
    is_real_admin,
    plane_allowed,
    sees_all_builder_phases,
    project_role,
    rank,
)
from ..schemas import (
    ACLCandidate,
    ACLEntryIn,
    ACLOut,
    FolderIn,
    FolderPatchIn,
    PlanCloneIn,
    PlanCreateIn,
    PlanListItem,
    PlanMoveIn,
    PlanOut,
    PlanProjectIn,
    PlanProjectListItem,
    PlanPatchIn,
    VersionCreateIn,
)

from ..services.notes_layer import NOTES_ROLE, annotation_zeus_open, ensure_notes_phase, release_notes_role

router = APIRouter(prefix="/plans", tags=["plans"])
folders_router = APIRouter(prefix="/folders", tags=["folders"])

EditorPlan = Annotated[Plan, Depends(require_plan_level("editor"))]
OwnerPlan = Annotated[Plan, Depends(require_plan_level("owner"))]
ViewerPlan = Annotated[Plan, Depends(require_plan_level("viewer"))]


def _builder_phase_ids(db: Session, plan_id: str) -> set[str]:
    """Für Nutzer ohne Missionsbau-Sicht verborgene Phasen: Missionsbau- UND Zeusphasen."""
    return set(
        db.scalars(
            select(Phase.id).where(Phase.plan_id == plan_id, Phase.plane.in_(("builder", "zeus")))
        )
    )


def _zeus_plane_phase_ids(db: Session, plan_id: str) -> set[str]:
    """Phasen des Typs „zeus“ (Zeusphasen)."""
    return set(db.scalars(select(Phase.id).where(Phase.plan_id == plan_id, Phase.plane == "zeus")))


def _released_builder_phase_ids(db: Session, plan_id: str) -> set[str]:
    """Die 1:1 gepaarte Missionsbau-"Spiegel"-Phase einer gesperrten Spieler-Phase
    (aktuell nur die initiale "Base"-Phase, sub_ordering 0) — für ALLE sichtbar,
    nicht nur Missionsbauer. Explizite Zwischenphasen (sub_ordering >= 1) unter
    derselben Spieler-Phase bleiben normal verborgen. Bearbeiten bleibt trotzdem
    Missionsbauern vorbehalten (siehe patch/delete_phase und live.py)."""
    locked_ids = set(
        db.scalars(
            select(Phase.id).where(
                Phase.plan_id == plan_id, Phase.plane == "player", Phase.locked.is_(True)
            )
        )
    )
    manual = set(
        db.scalars(
            select(Phase.id).where(
                Phase.plan_id == plan_id, Phase.plane == "builder", Phase.player_released.is_(True)
            )
        )
    )
    if not locked_ids:
        return manual
    return manual | set(
        db.scalars(
            select(Phase.id).where(
                Phase.plan_id == plan_id, Phase.plane == "builder", Phase.parent_id.in_(locked_ids),
                Phase.sub_ordering == 0,
            )
        )
    )


def _zeus_released_phase_ids(db: Session, plan_id: str) -> set[str]:
    """Missionsbau-Phasen, die jetzt für Zeus freigegeben sind (Frist nicht abgelaufen)."""
    t_now = now()
    out: set[str] = set()
    for p in db.scalars(
        select(Phase).where(Phase.plan_id == plan_id, Phase.plane == "builder", Phase.zeus_released.is_(True))
    ):
        if p.zeus_until is None:
            out.add(p.id)
            continue
        until = p.zeus_until if p.zeus_until.tzinfo else p.zeus_until.replace(tzinfo=t_now.tzinfo)
        if until > t_now:
            out.add(p.id)
    return out


def _zeus_fields(a: Annotation) -> dict:
    """Freigabe-Zustand einer Karten-Notiz für die Anzeige beim Missionsbau."""
    u = a.zeus_until
    return {
        "zeus_released": annotation_zeus_open(a),
        "zeus_until": (u.isoformat() if u is not None else None) if a.zeus_released else None,
    }


def _snapshot(
    db: Session, plan: Plan, *, include_builder: bool = True, visible_builder_ids: set[str] | None = None,
    zeus: bool = False, extra_hide: set[str] | None = None,
) -> dict:
    markers = list(db.scalars(select(Marker).where(Marker.plan_id == plan.id)))
    strokes = list(db.scalars(select(Stroke).where(Stroke.plan_id == plan.id)))
    anns = list(db.scalars(select(Annotation).where(Annotation.plan_id == plan.id)))
    imgs = list(db.scalars(select(PlanImage).where(PlanImage.plan_id == plan.id)))
    placements = list(db.scalars(select(ImagePlacement).where(ImagePlacement.plan_id == plan.id)))
    hide: set[str] = set(extra_hide or ())  # immer verborgen (z. B. Zeusphasen für Nutzer ohne zeus_phase.view)
    if not include_builder:
        hide = hide | (_builder_phase_ids(db, plan.id) - (visible_builder_ids or set()))
    if hide:
        markers = [m for m in markers if m.phase_id not in hide]
        strokes = [s for s in strokes if s.phase_id not in hide]
        t_now = now()
        anns = [a for a in anns if a.phase_id not in hide or (zeus and annotation_zeus_open(a, t_now))]
        imgs = [i for i in imgs if i.phase_id not in hide]
        placements = [p for p in placements if p.phase_id not in hide]
    mdicts = [_marker_dict(m) for m in markers]
    sdicts = [_stroke_dict(s) for s in strokes]
    adicts = [_annotation_dict(a) for a in anns]
    if hide:  # verborgene Zusatz-Phasen nicht verraten
        for d in mdicts + sdicts + adicts:
            d["extra_phase_ids"] = [x for x in d["extra_phase_ids"] if x not in hide]
    pdicts = [_placement_dict(p) for p in placements]
    if hide:
        for d in pdicts:
            d["extra_phase_ids"] = [x for x in d["extra_phase_ids"] if x not in hide]
    return {
        "markers": mdicts,
        "strokes": sdicts,
        "annotations": adicts,
        "images": [_image_dict(i) for i in imgs],
        "image_placements": pdicts,
    }


def _builder_parent_map(db: Session, plan_id: str) -> dict[str, str | None]:
    return {
        p.id: p.parent_id
        for p in db.scalars(
            select(Phase).where(Phase.plan_id == plan_id, Phase.plane == "builder")
        )
    }


def released_markers(db: Session, plan_id: str) -> list[dict]:
    """Für Spieler freigegebene Feind-Marker: liegen auf einer Builder-Phase, sind mit
    einem ORBAT-Knoten mit ``rel_visible`` verknüpft. Rückgabe auf die gepaarte
    Spieler-Phase umgehängt, Typ ggf. auf ein generisches Feindsymbol reduziert."""
    from .live import _author_of

    bmap = _builder_parent_map(db, plan_id)
    if not bmap:
        return []
    out: list[dict] = []
    rows = db.scalars(
        select(Marker).where(
            Marker.plan_id == plan_id, Marker.orbat_node_id.is_not(None)
        )
    )
    visible = _released_builder_phase_ids(db, plan_id)  # Base/freigegebene Phasen liefert der Snapshot ohnehin selbst
    for m in rows:
        if m.phase_id not in bmap or m.phase_id in visible:
            continue
        n = db.get(OrbatNode, m.orbat_node_id)
        if n is None or not n.rel_visible:
            continue
        base = m.sidc if n.rel_show_type else GENERIC_HOSTILE_SIDC
        d = _marker_dict(m)
        d["author"] = _author_of(db, m)
        d.update(
            sidc=sidc_with_status(base, n.status),
            phase_id=bmap[m.phase_id],
            unit_text="", ai_text="", channel="",
            locked=True, orbat_node_id=None, released=True, area=None,
        )
        out.append(d)
    return out


def _annotation_dict(a: Annotation) -> dict:
    return {
        "id": a.id, "phase_id": a.phase_id, "extra_phase_ids": list(a.extra_phase_ids or []),
        "world_x": a.world_x, "world_y": a.world_y,
        "text": a.text, "width": a.width, "height": a.height,
        "scale_fixed": a.scale_fixed, "ref_zoom": a.ref_zoom, "area": a.area, "color": a.color or "",
    }


def _image_dict(i: PlanImage) -> dict:
    return {
        "id": i.id, "phase_id": i.phase_id, "filename": i.filename,
        "content_type": i.content_type, "byte_size": i.byte_size,
        "natural_w": i.natural_w, "natural_h": i.natural_h, "caption": i.caption, "note": i.note,
    }


def _placement_dict(p: ImagePlacement) -> dict:
    return {
        "id": p.id, "image_id": p.image_id, "phase_id": p.phase_id,
        "world_x": p.world_x, "world_y": p.world_y, "map_width": p.map_width,
        "scale_fixed": p.scale_fixed, "ref_zoom": p.ref_zoom,
        "extra_phase_ids": list(p.extra_phase_ids or []),
    }


def _marker_dict(m: Marker) -> dict:
    return {
        "id": m.id, "phase_id": m.phase_id, "extra_phase_ids": list(m.extra_phase_ids or []),
        "layer_id": m.layer_id,
        "orbat_node_id": m.orbat_node_id, "orbat_strength": m.orbat_strength, "sidc": m.sidc,
        "world_x": m.world_x, "world_y": m.world_y, "rotation_degrees": m.rotation_degrees,
        "icon_rotation": m.icon_rotation, "scale": m.scale,
        "unit_text": m.unit_text, "ai_text": m.ai_text, "channel": m.channel,
        "locked": m.locked, "timestamp_visible": m.timestamp_visible,
        "linked_group_id": m.linked_group_id, "point_index": m.point_index,
        "line_color": m.line_color, "line_width": m.line_width, "tint": m.tint or "", "area": m.area,
    }


def _stroke_dict(s: Stroke) -> dict:
    return {
        "id": s.id, "phase_id": s.phase_id, "layer_id": s.layer_id, "kind": s.kind,
        "channel": s.channel, "points": s.points, "color": s.color, "width": s.width,
        "extra_phase_ids": list(s.extra_phase_ids or []),
        "closed": bool(s.closed), "name": s.name or "", "sidc": s.sidc or "", "ai_text": s.ai_text or "",
        "fill": s.fill is not False,
        "fill_pattern": s.fill_pattern or "diag", "fill_strength": s.fill_strength or 25,
    }


# ─── CRUD ──────────────────────────────────────────────────────────────────

@router.get("", response_model=list[PlanListItem])
def list_plans(user: CurrentUser, db: DbDep, project_id: str | None = None) -> list[PlanListItem]:
    """Ohne project_id nur Pläne ohne Projekt; mit project_id die Pläne dieses Projekts."""
    out: list[PlanListItem] = []
    q = select(Plan).where(Plan.deleted_at.is_(None))
    q = q.where(Plan.project_id == project_id) if project_id else q.where(Plan.project_id.is_(None))
    for plan in db.scalars(q.order_by(Plan.updated_at.desc())):
        level = effective_level(db, user, plan)
        if level is not None:
            out.append(PlanListItem(**PlanOut.model_validate(plan).model_dump(), level=level))
    return out


@router.get("/in-projects", response_model=list[PlanProjectListItem])
def list_plans_in_projects(user: CurrentUser, db: DbDep) -> list[PlanProjectListItem]:
    """Alle Projekt-Pläne, auf die der Anfragende per Plan-ACL Zugriff hat – unabhängig von der
    Projektmitgliedschaft (Freigabe gilt global, auch für Nicht-Missionsbauer)."""
    out: list[PlanProjectListItem] = []
    q = (
        select(Plan, Project.name)
        .join(Project, Project.id == Plan.project_id)
        .where(Plan.deleted_at.is_(None))
        .order_by(Plan.updated_at.desc())
    )
    for plan, pname in db.execute(q).all():
        level = effective_level(db, user, plan)
        if level is not None:
            out.append(PlanProjectListItem(
                **PlanOut.model_validate(plan).model_dump(), level=level, project_name=pname))
    return out


@router.get("/trash", response_model=list[PlanListItem])
def list_trash(user: CurrentUser, db: DbDep) -> list[PlanListItem]:
    """Papierkorb: Admin/Techniker sehen alles, alle anderen nur, was sie selbst gelöscht haben."""
    out: list[PlanListItem] = []
    for plan in db.scalars(select(Plan).where(Plan.deleted_at.is_not(None)).order_by(Plan.deleted_at.desc())):
        if _may_restore(db, user, plan):
            out.append(PlanListItem(**PlanOut.model_validate(plan).model_dump(),
                                    level=effective_level(db, user, plan) or "owner"))
    return out


def _may_restore(db, user, plan: Plan) -> bool:
    if is_real_admin(db, user) or effective_technician(db, user) or plan.deleted_by == user.id:
        return True
    # Altbestand ohne Löscher (vor Einführung von deleted_by): wie bisher nur Owner
    return plan.deleted_by is None and rank(effective_level(db, user, plan)) >= rank("owner")


def _deleted_plan_owned(plan_id: str, user, db) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None or plan.deleted_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Nicht im Papierkorb")
    if not _may_restore(db, user, plan):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Admin/Techniker oder wer den Plan gelöscht hat")
    return plan


@router.post("/{plan_id}/undelete", response_model=PlanOut)
def undelete_plan(plan_id: str, request: Request, user: CurrentUser, db: DbDep) -> Plan:
    plan = _deleted_plan_owned(plan_id, user, db)
    plan.deleted_at = None
    plan.deleted_by = None
    db.commit()
    audit.record(db, "plan.restore", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name)
    return plan


@router.delete("/{plan_id}/purge")
def purge_plan(plan_id: str, request: Request, user: CurrentUser, db: DbDep) -> dict:
    plan = _deleted_plan_owned(plan_id, user, db)
    audit.record(db, "plan.purge", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name)
    refs_svc.drop(db, "annotation", list(db.scalars(select(Annotation.id).where(Annotation.plan_id == plan.id))))
    db.delete(plan)
    db.commit()
    _thumb_path(plan_id).unlink(missing_ok=True)
    return {"ok": True}


@router.get("/acl-candidates", response_model=list[ACLCandidate])
def create_acl_candidates(user: CurrentUser, db: DbDep) -> list[ACLCandidate]:
    if not can_create_plans(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    return _acl_candidates(db, group_prefix="")


@router.post("", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
def create_plan(body: PlanCreateIn, request: Request, user: CurrentUser, db: DbDep) -> Plan:
    project_id = body.project_id or None
    if project_id is not None:
        _require_project_editor(db, user, project_id)
    elif not can_create_plans(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung, Pläne zu erstellen")
    folder_id = body.folder_id or None
    _check_folder_scope(db, folder_id, project_id)
    subjects = {(e.subject_type, e.subject_id) for e in body.acl}
    if subjects:
        allowed = {(c.subject_type, c.subject_id) for c in _acl_candidates(db)}
        allowed.discard(("user", user.id))
        if len(subjects) != len(body.acl) or not subjects <= allowed:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid or duplicate access entries")
        check_group_owners(db, body.acl)
    plan = Plan(name=body.name, map_id=body.map_id, folder_id=folder_id, project_id=project_id,
                created_by=user.id)
    db.add(plan)
    db.flush()
    db.add(PlanACL(plan_id=plan.id, subject_type="user", subject_id=user.id, level="owner"))
    db.add_all(PlanACL(plan_id=plan.id, **entry.model_dump()) for entry in body.acl)
    db.add(Layer(plan_id=plan.id, name="Allgemein", is_default=True))
    base = Phase(plan_id=plan.id, name="Base", ordering=0, locked=True)
    db.add(base)
    db.flush()
    db.add(Phase(plan_id=plan.id, name="Base", ordering=0, plane="builder", parent_id=base.id, locked=True))
    if project_id is not None:
        db.flush()
        ensure_notes_phase(db, plan)
    if subjects:
        recipients = notify.subject_user_ids(db, subjects)
        notify.send(db, recipients, "plan_shared", actor=user, title=plan.name, plan_id=plan.id)
    db.commit()
    audit.record(db, "plan.create", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name, map_id=plan.map_id)
    return plan


@router.get("/{plan_id}", response_model=PlanOut)
def get_plan(plan: ViewerPlan) -> Plan:
    return plan


@router.patch("/{plan_id}", response_model=PlanOut)
def patch_plan(body: PlanPatchIn, plan: EditorPlan, db: DbDep) -> Plan:
    """Umbenennen / H-Stunde setzen — Editor genügt (nicht nur Owner)."""
    if body.name is not None and body.name.strip():
        plan.name = body.name.strip()
    if "h_hour" in body.model_fields_set:
        plan.h_hour = body.h_hour
    db.commit()
    return plan


@router.post("/{plan_id}/move", response_model=PlanOut)
def move_plan(body: PlanMoveIn, plan: EditorPlan, db: DbDep) -> Plan:
    """Plan in einen Ordner (oder auf die oberste Ebene, folder_id=null) verschieben."""
    _check_folder_scope(db, body.folder_id, plan.project_id)
    plan.folder_id = body.folder_id
    if body.ordering is not None:
        plan.ordering = body.ordering
    db.commit()
    return plan


@router.post("/{plan_id}/project", response_model=PlanOut)
def set_plan_project(
    body: PlanProjectIn, request: Request, plan: OwnerPlan, user: CurrentUser, db: DbDep
) -> Plan:
    """Plan in ein Projekt verschieben bzw. herauslösen (project_id=null).
    Braucht Plan-owner UND (beim Hineinverschieben) Projekt-editor."""
    target = body.project_id or None
    if target is not None:
        _require_project_editor(db, user, target)
    if target != plan.project_id:
        plan.project_id = target
        plan.folder_id = None  # Ordner gehört zum alten Kontext
        if target is not None:
            ensure_notes_phase(db, plan)
        else:
            release_notes_role(db, plan)
        db.execute(update(PlanImage).where(PlanImage.plan_id == plan.id).values(project_id=target))
        refs_svc.rebuild_plan_annotations(db, plan)  # Verweis-Index folgt dem Projekt
        db.commit()
        audit.record(db, "plan.project", user_id=user.id, target_type="plan", target_id=plan.id,
                     request=request, project_id=target)
    return plan


# ─── Ordner (Plan-Gruppen) ─────────────────────────────────────────────────

def _require_project_editor(db: Session, user, project_id: str) -> Project:
    """404 wenn das Projekt fehlt/unsichtbar, 403 wenn nur Leserechte."""
    proj = db.get(Project, project_id)
    role = project_role(db, user, project_id) if proj else None
    if proj is None or role is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Projekt nicht gefunden")
    if rank(role) < rank("editor"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Projekt-Recht 'editor' erforderlich")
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
    """Umbenennen/Verschieben/Löschen. Projekt-Ordner: Projekt-editor+. Normale Ordner: Admin oder
    Ersteller; Alt-Ordner ohne Ersteller (NULL): Admin sowie jeder mit can_create_plans."""
    if f.project_id:
        _require_project_editor(db, user, f.project_id)
        return
    if is_real_admin(db, user) or (f.created_by is not None and f.created_by == user.id):
        return
    if f.created_by is None and can_create_plans(db, user):
        return
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Admin oder Ersteller des Ordners")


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
        if project_role(db, user, project_id) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Projekt nicht gefunden")
        q = q.where(PlanFolder.project_id == project_id)
    else:
        q = q.where(PlanFolder.project_id.is_(None))
    return [_folder_out(f) for f in db.scalars(q.order_by(PlanFolder.ordering, PlanFolder.name))]


@folders_router.post("", status_code=status.HTTP_201_CREATED)
def create_folder(body: FolderIn, user: CurrentUser, db: DbDep) -> dict:
    project_id = body.project_id or None
    if project_id is not None:
        _require_project_editor(db, user, project_id)
    elif not can_create_plans(db, user):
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
def delete_plan(plan: OwnerPlan, request: Request, user: CurrentUser, db: DbDep) -> None:
    plan.deleted_at = now()
    plan.deleted_by = user.id
    db.commit()
    audit.record(db, "plan.delete", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, name=plan.name)


_settings = get_settings()


def _thumb_path(plan_id: str):
    d = _settings.uploads_dir / "thumbs"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{plan_id}.png"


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


@router.get("/{plan_id}/snapshot")
def get_snapshot(plan: ViewerPlan, user: CurrentUser, db: DbDep) -> dict:
    builder = effective_mission_builder(db, user, plan.project_id)
    see_builder = sees_all_builder_phases(db, user, plan.project_id)  # Missionsplanung ODER Missionsbau (nur ansehen)
    see_zeus_plane = plane_allowed(db, user, plan.project_id, "zeus", "view")
    phase_rows = list(db.scalars(select(Phase).where(Phase.plan_id == plan.id).order_by(Phase.ordering)))
    if not phase_rows:  # Altbestand: fehlende Standard-Phase nachziehen
        base = Phase(plan_id=plan.id, name="Base", ordering=0, locked=True)
        db.add(base)
        db.flush()
        db.add(Phase(plan_id=plan.id, name="Base", ordering=0, plane="builder", parent_id=base.id, locked=True))
        db.commit()
        phase_rows = list(db.scalars(select(Phase).where(Phase.plan_id == plan.id)))
    if builder:
        _ensure_builder_pairs(db, plan.id)
        phase_rows = list(
            db.scalars(
                select(Phase).where(Phase.plan_id == plan.id).order_by(Phase.ordering, Phase.sub_ordering)
            )
        )
    released = _released_builder_phase_ids(db, plan.id)
    zeus = (not see_builder) and effective_zeus(db, user)
    if zeus:
        released = released | _zeus_released_phase_ids(db, plan.id)
    if see_zeus_plane:  # Zeusphasen sind für zeus_phase.view-Inhaber sichtbar (auch ohne Missionsbau-Sicht)
        released = released | _zeus_plane_phase_ids(db, plan.id)
    phases = [
        p for p in phase_rows
        if (p.plane or "player") == "zeus"
        and see_zeus_plane
        or (p.plane or "player") != "zeus"
        and (see_builder or (p.plane or "player") == "player" or p.id in released)
    ]
    layers = db.scalars(select(Layer).where(Layer.plan_id == plan.id).order_by(Layer.ordering))
    from ..models import Map

    mp = db.get(Map, plan.map_id)
    snap = _snapshot(
        db, plan, include_builder=see_builder, visible_builder_ids=released, zeus=zeus,
        extra_hide=set() if see_zeus_plane else _zeus_plane_phase_ids(db, plan.id),
    )
    if see_builder or zeus:  # Einzelfreigabe je Karten-Notiz (nicht Teil von _snapshot: der Output wird auch geklont)
        rel = {a.id: a for a in db.scalars(select(Annotation).where(Annotation.plan_id == plan.id))}
        for d in snap["annotations"]:
            a = rel.get(d["id"])
            if a is not None:
                d.update(_zeus_fields(a))
    # Ersteller-Namen für die Marker-Anzeige (Hover) anreichern – nur hier,
    # nicht in _snapshot (dessen Output wird für Versionen/Klonen als Marker-kwargs
    # wiederverwendet).
    from .live import _guest_label

    mk_rows = list(db.scalars(select(Marker).where(Marker.plan_id == plan.id)))
    uids = {m.created_by for m in mk_rows if m.created_by}
    names = (
        {u.id: u.label for u in db.scalars(select(User).where(User.id.in_(uids)))}
        if uids else {}
    )
    by_id = {m.id: m for m in mk_rows}
    for md in snap["markers"]:
        src = by_id.get(md["id"])
        md["author"] = (names.get(src.created_by or "") or _guest_label(src)) if src else None
    # Ersteller-Namen auch für Bilder (Hover-Info im Popover/Lightbox).
    img_rows = list(db.scalars(select(PlanImage).where(PlanImage.plan_id == plan.id)))
    img_uids = {i.created_by for i in img_rows if i.created_by}
    img_names = (
        {u.id: u.label for u in db.scalars(select(User).where(User.id.in_(img_uids)))}
        if img_uids else {}
    )
    img_by_id = {i.id: i for i in img_rows}
    for idct in snap["images"]:
        src = img_by_id.get(idct["id"])
        idct["author"] = (img_names.get(src.created_by or "") or _guest_label(src)) if src else None
    # Ersteller-Namen für Punkte/Linien (Info am ausgewählten Punkt)
    st_rows = {s.id: s for s in db.scalars(select(Stroke).where(Stroke.plan_id == plan.id))}
    st_uids = {s.created_by for s in st_rows.values() if s.created_by}
    st_names = (
        {u.id: u.label for u in db.scalars(select(User).where(User.id.in_(st_uids)))}
        if st_uids else {}
    )
    # Ersteller der Platzierung (wer das Bild auf die Karte gesetzt hat; nicht zwingend der Hochladende)
    pl_rows = {p.id: p for p in db.scalars(select(ImagePlacement).where(ImagePlacement.plan_id == plan.id))}
    pl_uids = {p.created_by for p in pl_rows.values() if p.created_by}
    pl_names = (
        {u.id: u.label for u in db.scalars(select(User).where(User.id.in_(pl_uids)))}
        if pl_uids else {}
    )
    for pd in snap["image_placements"]:
        src = pl_rows.get(pd["id"])
        pd["author"] = (pl_names.get(src.created_by or "") or _guest_label(src)) if src else None
    for sd in snap["strokes"]:
        src = st_rows.get(sd["id"])
        sd["author"] = (st_names.get(src.created_by or "") or _guest_label(src)) if src else None
    if not builder:
        snap["markers"].extend(released_markers(db, plan.id))
    return {
        "plan": PlanOut.model_validate(plan).model_dump(mode="json"),
        "map_meta": mp.meta if mp else {},
        "phases": [
            _phase_out(p) for p in phases
        ],
        "layers": [_layer_out(ly) for ly in layers],
        **snap,
    }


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
    from ..services.realtime import broadcast_from_thread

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
    from ..services.realtime import broadcast_from_thread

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
    from ..services.realtime import broadcast_from_thread

    broadcast_from_thread(plan.id, {"type": "layers.changed", "layers": _layers_of(db, plan.id), "removed": layer_id})
    return {"ok": True}


# ─── Phasen (Zeitstrahl) ───────────────────────────────────────────────────

class PhaseBody(BaseModel):
    name: str | None = None
    ordering: int | None = None
    notes: str | None = None
    plane: str | None = None       # "builder" für eine Missionsbau-(Zwischen-)Phase
    parent_id: str | None = None   # bei plane="builder": zugehörige Spieler-Phase
    start_at: datetime | None = None
    end_at: datetime | None = None
    player_released: bool | None = None  # Missionsbau-Phase für Spieler freigeben (wirkt wie Base)
    zeus_released: bool | None = None  # Missionsbau-Phase für Zeus freigeben
    zeus_hours: float | None = None    # Frist in Stunden (None/0 = unbegrenzt); ohne Angabe: 72 h


def _phase_out(p: Phase) -> dict:
    return {
        "id": p.id, "name": p.name, "ordering": p.ordering, "notes": p.notes or "",
        "plane": p.plane or "player", "parent_id": p.parent_id, "sub_ordering": p.sub_ordering or 0,
        "start_at": p.start_at.isoformat() if p.start_at else None,
        "end_at": p.end_at.isoformat() if p.end_at else None,
        "locked": bool(p.locked),
        "role": p.role,
        "player_released": bool(p.player_released),
        "zeus_released": bool(p.zeus_released),
        "zeus_until": p.zeus_until.isoformat() if p.zeus_until else None,
    }


def _ensure_builder_pairs(db: Session, plan_id: str) -> None:
    """Für jede Spieler-Phase ohne Builder-Gegenstück eine anlegen (Altbestand)."""
    players = list(db.scalars(select(Phase).where(Phase.plan_id == plan_id, Phase.plane == "player")))
    have_parents = set(
        db.scalars(select(Phase.parent_id).where(Phase.plan_id == plan_id, Phase.plane == "builder"))
    )
    made = False
    for pp in players:
        if pp.id not in have_parents:
            db.add(Phase(plan_id=plan_id, name=pp.name, ordering=pp.ordering,
                         plane="builder", parent_id=pp.id))
            made = True
    if made:
        db.commit()


def _require_phase_edit(db: Session, user, plan: Plan, p: Phase) -> None:
    """Phase ändern/löschen: Rolle des Phasentyps (zusätzlich zur Plan-ACL, die der Dependency-Gate prüft)."""
    plane = p.plane or "player"
    if plane == "player" and p.locked:
        # Base: Name und Zeit kommen von der Missionsbau-Base (Planung), die Spieler-Base ändert niemand
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Die Base der Spieler folgt der Missionsbau-Base")
    if plane == "builder":
        ok = effective_mission_builder(db, user, plan.project_id)  # wie bisher: Missionsplanung (auch Projekt-Planer)
    else:
        # Spielerphasen ändern/löschen = Phasenstruktur: nur mit player_phase.create (HQ, Admin), nicht Missionsplanung/Zeus
        ok = plane_allowed(db, user, plan.project_id, plane, "create" if plane == "player" else "edit")
    if not ok:
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"Keine Berechtigung: {plane}-Phasen")


def _require_notes_edit(db: Session, user, plan: Plan, p: Phase) -> None:
    """Phasen-Notizen: Rolle des Phasentyps (Inhalte bearbeiten); die Base der Spieler bleibt schreibgeschützt."""
    plane = p.plane or "player"
    if plane == "player" and p.locked:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Die Notizen der Base stehen in der Missionsbau-Base")
    ok = effective_mission_builder(db, user, plan.project_id) if plane == "builder" else plane_allowed(db, user, plan.project_id, plane, "edit")
    if not ok:
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"Keine Berechtigung: {plane}-Phasen")


@router.get("/{plan_id}/phases")
def list_phases(plan: ViewerPlan, user: CurrentUser, db: DbDep) -> list[dict]:
    builder = effective_mission_builder(db, user, plan.project_id)
    see_builder = sees_all_builder_phases(db, user, plan.project_id)
    if builder:
        _ensure_builder_pairs(db, plan.id)
    q = select(Phase).where(Phase.plan_id == plan.id).order_by(Phase.ordering, Phase.sub_ordering)
    if not see_builder:
        released = _released_builder_phase_ids(db, plan.id)
        if effective_zeus(db, user):
            released = released | _zeus_released_phase_ids(db, plan.id)
        if plane_allowed(db, user, plan.project_id, "zeus", "view"):  # Zeusphasen: eigene Sichtbarkeit
            released = released | _zeus_plane_phase_ids(db, plan.id)
        cond = Phase.plane == "player"
        q = q.where(cond | Phase.id.in_(released) if released else cond)
    if not plane_allowed(db, user, plan.project_id, "zeus", "view"):
        q = q.where(Phase.plane != "zeus")
    return [_phase_out(p) for p in db.scalars(q)]


@router.post("/{plan_id}/phases", status_code=status.HTTP_201_CREATED)
def create_phase(body: PhaseBody, plan: EditorPlan, user: CurrentUser, db: DbDep) -> dict:
    name = (body.name or "").strip() or "Phase"

    # Zeusphase (parallel zur Spielerphase): nur mit zeus_phase.edit
    if body.plane == "zeus":
        if not plane_allowed(db, user, plan.project_id, "zeus", "edit"):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung: Zeusphasen")
        parent = db.get(Phase, body.parent_id) if body.parent_id else None
        if parent is None or parent.plan_id != plan.id or parent.plane != "player":
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Spieler-Phase nicht gefunden")
        nsub = db.scalar(
            select(func.coalesce(func.max(Phase.sub_ordering), -1)).where(Phase.parent_id == parent.id, Phase.plane == "zeus")
        )
        p = Phase(plan_id=plan.id, name=name, ordering=parent.ordering, plane="zeus",
                  parent_id=parent.id, sub_ordering=int(nsub) + 1)
        db.add(p)
        db.commit()
        return _phase_out(p)

    # Missionsbau-Zwischenphase (1.1, 1.2 …) unter einer Spieler-Phase
    if body.plane == "builder" and body.parent_id:
        if not effective_mission_builder(db, user, plan.project_id):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Missionsbau-Rolle erforderlich")
        parent = db.get(Phase, body.parent_id)
        if parent is None or parent.plan_id != plan.id or parent.plane != "player":
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Spieler-Phase nicht gefunden")
        nsub = db.scalar(
            select(func.coalesce(func.max(Phase.sub_ordering), -1)).where(Phase.parent_id == parent.id)
        )
        p = Phase(plan_id=plan.id, name=name, ordering=parent.ordering, plane="builder",
                  parent_id=parent.id, sub_ordering=int(nsub) + 1)
        db.add(p)
        db.commit()
        return _phase_out(p)

    # normale Spieler-Phase + automatisch gepaarte Builder-Phase: nur mit player_phase.create (HQ, Missionsplanung)
    if not plane_allowed(db, user, plan.project_id, "player", "create"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung: Spielerphasen erstellen")
    nxt = db.scalar(
        select(func.coalesce(func.max(Phase.ordering), -1)).where(Phase.plan_id == plan.id)
    )
    p = Phase(plan_id=plan.id, name=name, ordering=int(nxt) + 1)
    db.add(p)
    db.flush()
    db.add(Phase(plan_id=plan.id, name=name, ordering=p.ordering, plane="builder", parent_id=p.id))
    db.commit()
    return _phase_out(p)


@router.patch("/{plan_id}/phases/{phase_id}")
def patch_phase(phase_id: str, body: PhaseBody, plan: EditorPlan, user: CurrentUser, db: DbDep) -> dict:
    p = db.get(Phase, phase_id)
    if p is None or p.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if body.model_fields_set == {"notes"}:
        # Notizen schreiben darf, wer Inhalte dieses Phasentyps bearbeiten darf (unabhängig vom Recht, Phasen anzulegen/zu ändern)
        _require_notes_edit(db, user, plan, p)
    else:
        _require_phase_edit(db, user, plan, p)
    if body.name is not None and body.name.strip():
        p.name = body.name.strip()
    if body.ordering is not None:
        p.ordering = body.ordering
    if body.notes is not None:
        p.notes = body.notes
    if "start_at" in body.model_fields_set:
        p.start_at = body.start_at
    if "end_at" in body.model_fields_set:
        p.end_at = body.end_at
    zeus_changed = False
    if (body.zeus_released or body.player_released) and p.role == NOTES_ROLE:
        # Missionsbau-Notizen werden nur einzeln (je Notiz/Stern) für Zeus freigegeben, nie als ganzer Layer.
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Missionsbau-Notizen werden einzeln freigegeben")
    if body.zeus_released is not None and p.plane == "builder":
        p.zeus_released = body.zeus_released
        if body.zeus_released:
            hours = 72.0 if "zeus_hours" not in body.model_fields_set else body.zeus_hours
            p.zeus_until = now() + timedelta(hours=min(float(hours), 24 * 365)) if hours and hours > 0 else None
        else:
            p.zeus_until = None
        zeus_changed = True
    if body.player_released is not None and p.plane == "builder":
        p.player_released = body.player_released
        zeus_changed = True
    db.commit()
    out = _phase_out(p)
    if zeus_changed:
        from .live import _refresh_builder_phases

        _refresh_builder_phases(plan.id)
        from ..services.realtime import broadcast_from_thread

        broadcast_from_thread(plan.id, {"type": "phases.changed"})
    return out


@router.delete("/{plan_id}/phases/{phase_id}")
def delete_phase(phase_id: str, plan: EditorPlan, user: CurrentUser, db: DbDep) -> dict:
    p = db.get(Phase, phase_id)
    if p is None or p.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _require_phase_edit(db, user, plan, p)
    if p.locked:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Phase ist gesperrt und kann nicht gelöscht werden")
    if p.role == NOTES_ROLE:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Der Layer „Missionsbau-Notizen“ ist fest und kann nicht gelöscht werden"
        )
    victims = [p.id]
    if p.plane == "player":  # Spieler-Phase löschen → alle Builder-Kinder mit
        victims += list(db.scalars(select(Phase.id).where(Phase.parent_id == p.id)))
    builder_victims = set(db.scalars(
        select(Phase.id).where(Phase.id.in_(victims), Phase.plane.in_(("builder", "zeus")))
    ))
    for vid in victims:
        if vid in builder_victims:
            # Missionsbau-Inhalte nicht auf NULL ("global" = für alle sichtbar) setzen,
            # sondern mit der Phase löschen.
            db.execute(sa_delete(ImagePlacement).where(ImagePlacement.phase_id == vid))
            img_ids = list(db.scalars(select(PlanImage.id).where(PlanImage.phase_id == vid)))
            if img_ids:
                db.execute(sa_delete(ImagePlacement).where(ImagePlacement.image_id.in_(img_ids)))
                db.execute(sa_delete(PlanImage).where(PlanImage.id.in_(img_ids)))
            db.execute(sa_delete(Marker).where(Marker.phase_id == vid))
            db.execute(sa_delete(Stroke).where(Stroke.phase_id == vid))
            refs_svc.drop(db, "annotation", list(db.scalars(select(Annotation.id).where(Annotation.phase_id == vid))))
            db.execute(sa_delete(Annotation).where(Annotation.phase_id == vid))
        else:
            db.execute(update(Marker).where(Marker.phase_id == vid).values(phase_id=None))
            db.execute(update(Stroke).where(Stroke.phase_id == vid).values(phase_id=None))
            db.execute(update(Annotation).where(Annotation.phase_id == vid).values(phase_id=None))
    db.execute(sa_delete(Phase).where(Phase.id.in_(victims)))
    db.commit()
    return {"ok": True}


# ─── ACL ───────────────────────────────────────────────────────────────────

@router.get("/{plan_id}/acl", response_model=list[ACLOut])
def get_acl(plan: OwnerPlan, db: DbDep) -> list[PlanACL]:
    return list(db.scalars(select(PlanACL).where(PlanACL.plan_id == plan.id)))


@router.get("/{plan_id}/acl/candidates", response_model=list[ACLCandidate])
def acl_candidates(plan: OwnerPlan, db: DbDep) -> list[ACLCandidate]:
    """User + Gruppen, die als ACL-Subjekt gewählt werden können (nur für Plan-Owner)."""
    return _acl_candidates(db)


def _acl_candidates(db: DbDep, *, group_prefix: str = "Gruppe: ") -> list[ACLCandidate]:
    from ..models import Group, User

    out = [
        ACLCandidate(
            subject_type="user",
            subject_id=u.id,
            name=f"{u.display_name} ({u.username})" if u.display_name else u.username,
        )
        for u in db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.username))
    ]
    out += [
        ACLCandidate(subject_type="group", subject_id=g.id, name=group_prefix + g.name,
                     permissions=sorted(gp := group_permissions(db, g.id)), can_own=PERM_PLANS_CREATE in gp)
        for g in db.scalars(select(Group).order_by(Group.name))
    ]
    return out


def check_group_owners(db: DbDep, entries) -> None:
    """Verwalter (owner) einer Gruppe gibt allen Mitgliedern Freigeben/Löschen/Rechte ändern, unabhängig von ihrer Rolle:
    nur Gruppen, die selbst das Recht „Pläne erstellen“ tragen (z. B. Missionsplanung), dürfen es sein."""
    from ..permissions import PERM_PLANS_CREATE, group_permissions

    for e in entries:
        if e.subject_type == "group" and e.level == "owner" and PERM_PLANS_CREATE not in group_permissions(db, e.subject_id):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Verwalter können nur Personen oder Gruppen mit dem Recht „Pläne erstellen“ sein")


@router.put("/{plan_id}/acl", response_model=list[ACLOut])
def put_acl(
    entries: list[ACLEntryIn], request: Request, plan: OwnerPlan, user: CurrentUser, db: DbDep
) -> list[PlanACL]:
    if not any(e.level == "owner" for e in entries):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Mindestens ein 'owner' erforderlich")
    check_group_owners(db, entries)
    before = notify.subject_user_ids(db, [(a.subject_type, a.subject_id) for a in db.scalars(select(PlanACL).where(PlanACL.plan_id == plan.id))])
    db.query(PlanACL).filter(PlanACL.plan_id == plan.id).delete()
    rows = [
        PlanACL(
            plan_id=plan.id, subject_type=e.subject_type, subject_id=e.subject_id, level=e.level,
            can_place=e.can_place, can_move=e.can_move, can_delete=e.can_delete, can_draw=e.can_draw,
        )
        for e in entries
    ]
    db.add_all(rows)
    after = notify.subject_user_ids(db, [(e.subject_type, e.subject_id) for e in entries])
    notify.send(db, after - before, "plan_shared", actor=user, title=plan.name, plan_id=plan.id)
    db.commit()
    audit.record(db, "plan.acl", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, entries=len(rows))
    return rows


# ─── Öffentliche Freigaben ─────────────────────────────────────────────────

def _share_out(s) -> dict:
    return {
        "token": s.token, "label": s.label, "revoked": s.revoked,
        "audience": s.audience or "player",
        "include_builder": s.include_builder,
        "can_point": s.can_point, "can_edit": s.can_edit, "can_move": s.can_move,
        "phase_ids": list(s.phase_ids or []),
        "date_from": s.date_from.isoformat() if s.date_from else None,
        "date_to": s.date_to.isoformat() if s.date_to else None,
        "created_at": s.created_at.isoformat(),
        "expires_at": s.expires_at.isoformat() if s.expires_at else None,
    }


_SHARE_PERM = {"player": "sharing.player.create", "builder": "sharing.builder.create", "zeus": "sharing.zeus.create"}


def _require_share_perm(db: Session, user, plan: Plan, audience: str) -> None:
    """Freigabelink einer Zielgruppe anlegen/ändern: Rolle (sharing.<ziel>.create) zusätzlich zum Plan-Owner."""
    from ..permissions import permissions_in_project

    if _SHARE_PERM[audience] not in permissions_in_project(db, user, plan.project_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, f"Keine Berechtigung: Freigabelinks ({audience})")


def _apply_share_body(s, body: dict) -> str:
    """Link-Eigenschaften setzen; gibt die (neue) Zielgruppe zurück. Rechte prüft der Aufrufer."""
    from datetime import datetime as _dt

    fs = body if isinstance(body, dict) else {}
    if "label" in fs:
        s.label = str(fs.get("label") or "")[:128]
    # Zielgruppe; alte Clients senden nur include_builder=true → Zielgruppe Missionsbau
    if "audience" in fs:
        aud = str(fs.get("audience") or "")
        if aud not in _SHARE_PERM:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ungültige Zielgruppe")
        s.audience = aud
    elif fs.get("include_builder") and (s.audience or "player") == "player":
        s.audience = "builder"
    elif "include_builder" in fs and not fs.get("include_builder") and s.audience == "builder":
        s.audience = "player"
    s.audience = s.audience or "player"
    s.include_builder = s.audience in ("builder", "zeus")  # sieht die Missionsbau-Phasen
    for k in ("can_point", "can_edit", "can_move"):
        if k in fs:
            setattr(s, k, bool(fs.get(k)))
    # Rechte eines Links: Lesen (nichts) < Bearbeiten (zeigen, verschieben, anlegen, ändern, löschen).
    # Bearbeitbar ist nur der Phasentyp der Zielgruppe (Spieler / Spieler+Missionsbau / Zeus).
    s.can_point = s.can_move = bool(s.can_edit)
    if "phase_ids" in fs:
        v = fs.get("phase_ids")
        s.phase_ids = [str(x) for x in v] if isinstance(v, list) else []
    for k in ("date_from", "date_to"):
        if k in fs:
            v = fs.get(k)
            setattr(s, k, _dt.fromisoformat(v) if v else None)
    if "expires_days" in fs:
        from datetime import timedelta

        from ..models import now
        d = fs.get("expires_days")
        s.expires_at = now() + timedelta(days=int(d)) if isinstance(d, (int, float)) and d > 0 else None
    return s.audience


@router.get("/{plan_id}/shares")
def list_shares(plan: EditorPlan, user: CurrentUser, db: DbDep) -> list[dict]:
    """Nur Zielgruppen, für die der Nutzer Links verwalten darf (die Tokens sind Zugangsdaten)."""
    from ..models import PublicShare
    from ..permissions import permissions_in_project

    perms = permissions_in_project(db, user, plan.project_id)
    return [
        _share_out(s) for s in db.scalars(select(PublicShare).where(PublicShare.plan_id == plan.id))
        if _SHARE_PERM[s.audience or "player"] in perms
    ]


@router.post("/{plan_id}/shares", status_code=status.HTTP_201_CREATED)
def create_share(
    body: dict, request: Request, plan: EditorPlan, user: CurrentUser, db: DbDep
) -> dict:
    import secrets

    from ..models import PublicShare

    # 20 Links / 10 Min. pro User — bremst versehentliches/böswilliges Massen-Erstellen
    # öffentlicher Links, ohne im Normalbetrieb (ein paar Links pro Plan) zu stören.
    if not hit_limit(f"share-create:{user.id}", 20, 600):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Links erstellt, kurz warten")

    s = PublicShare(token=secrets.token_urlsafe(24), plan_id=plan.id, created_by=user.id)
    _require_share_perm(db, user, plan, _apply_share_body(s, body))
    db.add(s)
    db.commit()
    audit.record(db, "plan.share.create", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, audience=s.audience)
    return _share_out(s)


@router.patch("/{plan_id}/shares/{token}")
def patch_share(
    token: str, body: dict, request: Request, plan: EditorPlan, user: CurrentUser, db: DbDep
) -> dict:
    from ..models import PublicShare

    s = db.get(PublicShare, token)
    if s is None or s.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    _require_share_perm(db, user, plan, s.audience or "player")  # bestehende Zielgruppe verwalten
    _require_share_perm(db, user, plan, _apply_share_body(s, body))  # … und neue Zielgruppe vergeben
    db.commit()
    audit.record(db, "plan.share.update", user_id=user.id, target_type="plan", target_id=plan.id,
                 request=request, audience=s.audience)
    return _share_out(s)


@router.delete("/{plan_id}/shares/{token}")
def revoke_share(token: str, request: Request, plan: EditorPlan, user: CurrentUser, db: DbDep) -> dict:
    """Widerrufen: Plan-Owner jeden Link; Mitarbeitende nur Links einer Zielgruppe, für die sie das Freigaberecht haben."""
    from ..models import PublicShare
    from ..permissions import effective_level, rank

    s = db.get(PublicShare, token)
    if s is not None and s.plan_id == plan.id:
        if rank(effective_level(db, user, plan)) < rank("owner"):
            _require_share_perm(db, user, plan, s.audience or "player")
        s.revoked = True
        db.commit()
        audit.record(db, "plan.share.revoke", user_id=user.id, target_type="plan",
                     target_id=plan.id, request=request)
    return {"ok": True}


# ─── Klonen ────────────────────────────────────────────────────────────────

@router.post("/{plan_id}/clone", response_model=PlanOut, status_code=status.HTTP_201_CREATED)
def clone_plan(
    body: PlanCloneIn, request: Request, plan: ViewerPlan, user: CurrentUser, db: DbDep
) -> Plan:
    if not can_create_plans(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung, Pläne zu erstellen")
    clone_project: str | None = None
    if body.folder_id is not None:
        tf = db.get(PlanFolder, body.folder_id)
        if tf is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Ordner nicht gefunden")
        clone_project = tf.project_id
        if clone_project:
            _require_project_editor(db, user, clone_project)
    clone = Plan(name=body.name, map_id=plan.map_id, folder_id=body.folder_id,
                 project_id=clone_project, created_by=user.id)
    db.add(clone)
    db.flush()

    phase_map: dict[str, str] = {}
    src_phases = list(db.scalars(select(Phase).where(Phase.plan_id == plan.id)))
    # Missionsbau-Ebene nur für Missionsbauer klonen (sonst bekäme jeder Betrachter
    # die verborgenen Inhalte in seinen eigenen Klon).
    skip_ids: set[str] = set()
    if not effective_mission_builder(db, user, plan.project_id):
        skip_ids = {p.id for p in src_phases if p.plane == "builder"}
    if not plane_allowed(db, user, plan.project_id, "zeus", "view"):  # Zeusphasen nur für zeus_phase.view
        skip_ids |= {p.id for p in src_phases if p.plane == "zeus"}
    if skip_ids:
        src_phases = [p for p in src_phases if p.id not in skip_ids]
    # Spieler-Phasen zuerst klonen, damit die parent_id der Builder-Phasen gemappt werden kann
    for p in sorted(src_phases, key=lambda x: 0 if (x.plane or "player") == "player" else 1):
        np = Phase(
            plan_id=clone.id, name=p.name, ordering=p.ordering,
            start_at=p.start_at, end_at=p.end_at, notes=p.notes,
            plane=p.plane or "player", sub_ordering=p.sub_ordering or 0,
            parent_id=phase_map.get(p.parent_id or ""),
            role=p.role if (clone_project and p.role == NOTES_ROLE) else None,
        )
        db.add(np)
        db.flush()
        phase_map[p.id] = np.id

    layer_map: dict[str, str] = {}
    for ly in db.scalars(select(Layer).where(Layer.plan_id == plan.id)):
        nl = Layer(plan_id=clone.id, name=ly.name, color=ly.color, ordering=ly.ordering,
                   group_id=ly.group_id, is_default=ly.is_default)
        db.add(nl)
        db.flush()
        layer_map[ly.id] = nl.id
    if not layer_map:
        db.add(Layer(plan_id=clone.id, name="Allgemein", is_default=True))
    if clone_project:  # auch wenn die Quelle kein Projekt-Plan war oder die Ebene (Nicht-Builder) übersprungen wurde
        ensure_notes_phase(db, clone)

    for m in db.scalars(select(Marker).where(Marker.plan_id == plan.id)):
        if m.phase_id in skip_ids:
            continue
        d = _marker_dict(m)
        d.pop("id")
        d["phase_id"] = phase_map.get(m.phase_id or "")
        d["extra_phase_ids"] = [phase_map[x] for x in (m.extra_phase_ids or []) if x in phase_map]
        d["layer_id"] = layer_map.get(m.layer_id or "")
        db.add(Marker(plan_id=clone.id, created_by=user.id, **d))

    for s in db.scalars(select(Stroke).where(Stroke.plan_id == plan.id)):
        if s.phase_id in skip_ids:
            continue
        d = _stroke_dict(s)
        d.pop("id")
        d["phase_id"] = phase_map.get(s.phase_id or "")
        d["extra_phase_ids"] = [phase_map[x] for x in (s.extra_phase_ids or []) if x in phase_map]
        d["layer_id"] = layer_map.get(s.layer_id or "")
        db.add(Stroke(plan_id=clone.id, created_by=user.id, **d))

    img_map: dict[str, str] = {}
    for img in db.scalars(select(PlanImage).where(PlanImage.plan_id == plan.id)):
        if img.phase_id in skip_ids:
            continue
        nimg = PlanImage(
            plan_id=clone.id, created_by=user.id, updated_by=user.id, project_id=clone_project,
            phase_id=phase_map.get(img.phase_id or ""),
            filename=img.filename, content_type=img.content_type, byte_size=img.byte_size,
            natural_w=img.natural_w, natural_h=img.natural_h, caption=img.caption, note=img.note, data=img.data,
        )
        db.add(nimg)
        db.flush()
        img_map[img.id] = nimg.id

    for pl in db.scalars(select(ImagePlacement).where(ImagePlacement.plan_id == plan.id)):
        new_image_id = img_map.get(pl.image_id)
        if new_image_id is None or pl.phase_id in skip_ids:
            continue
        db.add(ImagePlacement(
            plan_id=clone.id, image_id=new_image_id, created_by=user.id, updated_by=user.id,
            phase_id=phase_map.get(pl.phase_id or ""),
            world_x=pl.world_x, world_y=pl.world_y, map_width=pl.map_width,
            scale_fixed=pl.scale_fixed, ref_zoom=pl.ref_zoom,
        ))

    db.add(PlanACL(plan_id=clone.id, subject_type="user", subject_id=user.id, level="owner"))
    if body.copy_acl:
        for e in db.scalars(select(PlanACL).where(PlanACL.plan_id == plan.id)):
            if not (e.subject_type == "user" and e.subject_id == user.id):
                db.add(PlanACL(plan_id=clone.id, subject_type=e.subject_type,
                               subject_id=e.subject_id, level=e.level))
    db.commit()
    audit.record(db, "plan.clone", user_id=user.id, target_type="plan", target_id=clone.id,
                 request=request, source=plan.id, name=body.name)
    return clone


class PhaseCopyIn(BaseModel):
    target_plan_id: str
    target_phase_id: str | None = None   # vorhandene Phase im Zielplan …
    new_phase_name: str | None = None    # … oder neue Phase anlegen


@router.post("/{plan_id}/phases/{phase_id}/copy")
def copy_phase_content(
    phase_id: str, body: PhaseCopyIn, request: Request, plan: ViewerPlan, user: CurrentUser, db: DbDep
) -> dict:
    """Inhalt einer Phase (Marker, Linien/Flächen, Sterne, Bilder) in eine Phase desselben oder eines
    anderen Plans kopieren. Quelle: eine Phase, die man sehen darf; Ziel: eine Phase, die man bearbeiten darf
    (Rolle × Phasentyp, die Spieler-Base ist ausgenommen) bzw. mit player_phase.create eine neue Phase anlegen."""
    from ..deps import load_plan as _load_plan
    from ..permissions import effective_level as _eff, rank as _rank

    src = db.get(Phase, phase_id)
    if src is None or src.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Phase nicht gefunden")
    sp = src.plane or "player"
    if sp == "builder":
        seen = sees_all_builder_phases(db, user, plan.project_id) or src.id in _released_builder_phase_ids(db, plan.id)
    else:
        seen = plane_allowed(db, user, plan.project_id, sp, "view")
    if not seen:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung: Phase nicht sichtbar")
    target = _load_plan(body.target_plan_id, db)
    if _rank(_eff(db, user, target)) < _rank("editor"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Im Zielplan ist Bearbeiten-Recht erforderlich")
    same = target.id == plan.id

    # Zielphase bestimmen / anlegen
    if body.target_phase_id:
        dst = db.get(Phase, body.target_phase_id)
        if dst is None or dst.plan_id != target.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Zielphase nicht gefunden")
        dp = dst.plane or "player"
        if dp == "player" and dst.locked:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Die Base der Spieler ist schreibgeschützt")
        if dp == "builder":
            dok = effective_mission_builder(db, user, target.project_id)
        else:
            dok = plane_allowed(db, user, target.project_id, dp, "edit")
        if not dok:
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Keine Berechtigung: {dp}-Phasen")
    else:
        if not plane_allowed(db, user, target.project_id, "player", "create"):  # legt eine Spielerphase an
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung: Spielerphasen erstellen")
        name = (body.new_phase_name or "").strip() or src.name
        nxt = db.scalar(select(func.coalesce(func.max(Phase.ordering), -1)).where(Phase.plan_id == target.id))
        pp = Phase(plan_id=target.id, name=name, ordering=int(nxt) + 1)
        db.add(pp)
        db.flush()
        bp = Phase(plan_id=target.id, name=name, ordering=pp.ordering, plane="builder", parent_id=pp.id)
        db.add(bp)
        db.flush()
        dst = bp if (src.plane or "player") == "builder" else pp
        if dst is bp and not effective_mission_builder(db, user, target.project_id):
            db.rollback()
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Missionsbau-Rolle im Zielplan erforderlich")

    # Ebenen per Name zuordnen
    tl = {ly.name: ly.id for ly in db.scalars(select(Layer).where(Layer.plan_id == target.id))}
    sl = {ly.id: ly.name for ly in db.scalars(select(Layer).where(Layer.plan_id == plan.id))}
    lid = lambda x: tl.get(sl.get(x or "", ""))  # noqa: E731

    # Ketten-Gruppen neu nummerieren (sonst würden Ketten im Zielplan verschmelzen)
    top = db.scalar(select(func.coalesce(func.max(Marker.linked_group_id), 0)).where(Marker.plan_id == target.id))
    gmap: dict[int, int] = {}
    linked: set[tuple[str, str]] = set()
    n_m = n_s = n_a = n_i = 0
    for m in db.scalars(select(Marker).where(Marker.plan_id == plan.id, Marker.phase_id == src.id)):
        d = _marker_dict(m)
        d.pop("id")
        d["phase_id"] = dst.id
        d["extra_phase_ids"] = []
        d["layer_id"] = lid(m.layer_id)
        if not same and m.orbat_node_id:
            # ORBAT-Verknüpfung bleibt; das ORBAT wird dem Zielplan bei Bedarf zugeordnet
            node = db.get(OrbatNode, m.orbat_node_id)
            if node is not None and (node.orbat_id, target.id) not in linked:
                linked.add((node.orbat_id, target.id))
                if db.get(PlanOrbat, (target.id, node.orbat_id)) is None:
                    db.add(PlanOrbat(plan_id=target.id, orbat_id=node.orbat_id, added_by=user.id))
        g = m.linked_group_id
        if g is not None and g >= 0:
            if g not in gmap:
                gmap[g] = int(top) + 1 + len(gmap)
            d["linked_group_id"] = gmap[g]
        db.add(Marker(plan_id=target.id, created_by=user.id, **d))
        n_m += 1
    for st in db.scalars(select(Stroke).where(Stroke.plan_id == plan.id, Stroke.phase_id == src.id)):
        d = _stroke_dict(st)
        d.pop("id")
        d["phase_id"] = dst.id
        d["extra_phase_ids"] = []
        d["layer_id"] = lid(st.layer_id)
        db.add(Stroke(plan_id=target.id, created_by=user.id, **d))
        n_s += 1
    for a in db.scalars(select(Annotation).where(Annotation.plan_id == plan.id, Annotation.phase_id == src.id)):
        d = _annotation_dict(a)
        d.pop("id")
        d["phase_id"] = dst.id
        d["extra_phase_ids"] = []
        db.add(Annotation(plan_id=target.id, created_by=user.id, updated_by=user.id, **d))
        n_a += 1
    img_map: dict[str, str] = {}
    for pl in db.scalars(select(ImagePlacement).where(ImagePlacement.plan_id == plan.id, ImagePlacement.phase_id == src.id)):
        img = db.get(PlanImage, pl.image_id)
        if img is None:
            continue
        if same:
            nid = img.id  # gleicher Plan: Bild wiederverwenden
        elif img.id in img_map:
            nid = img_map[img.id]
        else:
            nimg = PlanImage(
                plan_id=target.id, created_by=user.id, updated_by=user.id, project_id=target.project_id,
                phase_id=dst.id, filename=img.filename, content_type=img.content_type, byte_size=img.byte_size,
                natural_w=img.natural_w, natural_h=img.natural_h, caption=img.caption, note=img.note, data=img.data,
            )
            db.add(nimg)
            db.flush()
            nid = img_map[img.id] = nimg.id
        db.add(ImagePlacement(
            plan_id=target.id, image_id=nid, created_by=user.id, updated_by=user.id, phase_id=dst.id,
            world_x=pl.world_x, world_y=pl.world_y, map_width=pl.map_width,
            scale_fixed=pl.scale_fixed, ref_zoom=pl.ref_zoom,
        ))
        n_i += 1
    db.commit()
    audit.record(db, "phase.copy", user_id=user.id, target_type="plan", target_id=target.id,
                 request=request, source=plan.id, phase=src.id)
    return {"plan_id": target.id, "phase_id": dst.id, "markers": n_m, "strokes": n_s, "annotations": n_a, "images": n_i}


# ─── Versionen ─────────────────────────────────────────────────────────────

@router.get("/{plan_id}/versions")
def list_versions(plan: ViewerPlan, db: DbDep) -> list[dict]:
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
            }
        )
    return out


@router.post("/{plan_id}/versions", status_code=status.HTTP_201_CREATED)
def create_version(body: VersionCreateIn, plan: EditorPlan, user: CurrentUser, db: DbDep) -> dict:
    v = PlanVersion(plan_id=plan.id, label=body.label, snapshot=_snapshot(db, plan), created_by=user.id)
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


@router.post("/{plan_id}/restore/{version_id}")
def restore_version(version_id: str, plan: OwnerPlan, user: CurrentUser, db: DbDep) -> None:
    v = db.get(PlanVersion, version_id)
    if v is None or v.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    # Sicherungs-Version des aktuellen Stands vor dem Zurücksetzen
    db.add(
        PlanVersion(
            plan_id=plan.id,
            label=f"vor Wiederherstellung ({v.label or v.created_at.strftime('%d.%m. %H:%M')})",
            snapshot=_snapshot(db, plan),
            created_by=user.id,
        )
    )
    snap = v.snapshot or {}
    # Verweise der Version können inzwischen gelöscht sein → bereinigen (FK / Sichtbarkeit)
    if plan.project_id:
        ensure_notes_phase(db, plan)
    phase_ids = set(db.scalars(select(Phase.id).where(Phase.plan_id == plan.id)))
    layer_ids = set(db.scalars(select(Layer.id).where(Layer.plan_id == plan.id)))
    fallback_phase = db.scalar(
        select(Phase.id).where(Phase.plan_id == plan.id, Phase.plane == "player").order_by(Phase.ordering).limit(1)
    )
    # ORBAT-Verluste: zerstörte Marker der alten Menge zurückbuchen, die der Version abziehen
    from .live import _losses, _sync_node
    from ..sidc_status import status_from_sidc

    node_delta: dict[str, int] = {}
    for m in db.scalars(select(Marker).where(Marker.plan_id == plan.id, Marker.orbat_node_id.is_not(None))):
        node_delta[m.orbat_node_id] = node_delta.get(m.orbat_node_id, 0) + _losses(
            status_from_sidc(m.sidc), m.orbat_strength
        )
    db.query(Marker).filter(Marker.plan_id == plan.id).delete()
    db.query(Stroke).filter(Stroke.plan_id == plan.id).delete()

    def fix(d: dict) -> dict:
        d = {k: d[k] for k in d if k != "id"}
        if d.get("phase_id") not in phase_ids:
            d["phase_id"] = fallback_phase
        if "extra_phase_ids" in d:
            d["extra_phase_ids"] = [x for x in (d["extra_phase_ids"] or []) if x in phase_ids]
        if "layer_id" in d and d["layer_id"] not in layer_ids:
            d["layer_id"] = None
        return d

    for md in snap.get("markers", []):
        md = fix(md)
        nid = md.get("orbat_node_id")
        if nid and db.get(OrbatNode, nid) is None:
            md["orbat_node_id"] = nid = None
        if nid:
            node_delta[nid] = node_delta.get(nid, 0) - _losses(status_from_sidc(md.get("sidc")), md.get("orbat_strength"))
        db.add(Marker(plan_id=plan.id, **md))
    for sd in snap.get("strokes", []):
        db.add(Stroke(plan_id=plan.id, **fix(sd)))
    if "annotations" in snap:  # ältere Versionen enthalten keine Annotationen
        old_ann_ids = list(db.scalars(select(Annotation.id).where(Annotation.plan_id == plan.id)))
        db.query(Annotation).filter(Annotation.plan_id == plan.id).delete()
        for ad in snap["annotations"]:
            ad = fix(ad)
            ad.pop("layer_id", None)
            db.add(Annotation(plan_id=plan.id, **ad))
        refs_svc.rebuild_plan_annotations(db, plan, old_ann_ids)
    if "image_placements" in snap:  # Bilddaten selbst sind nicht in der Version → nur Platzierungen
        db.query(ImagePlacement).filter(ImagePlacement.plan_id == plan.id).delete()
        image_ids = set(db.scalars(select(PlanImage.id).where(PlanImage.plan_id == plan.id)))
        for pd in snap["image_placements"]:
            if pd.get("image_id") in image_ids:
                pd = fix(pd)
                pd.pop("layer_id", None)
                db.add(ImagePlacement(plan_id=plan.id, **pd))
    plan.updated_at = now()
    db.commit()
    for nid, delta in node_delta.items():  # qty_current + Status der Knoten neu abgleichen
        _sync_node(db, nid, delta=delta)
    from .live import _refresh_builder_phases
    from ..services.realtime import broadcast_from_thread

    _refresh_builder_phases(plan.id)
    broadcast_from_thread(plan.id, {"type": "phases.changed"})  # Clients laden den Snapshot neu
