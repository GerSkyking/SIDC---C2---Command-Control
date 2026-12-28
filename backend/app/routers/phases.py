"""Phasen (Zeitstrahl), ihr Papierkorb, Vererbung zwischen Plänen und das Kopieren von Phasen.

Wer was darf, steht in rights.py (``PHASE_CREATE``): anlegen, ändern, löschen und
wiederherstellen dieselben Rollen je Ebene; endgültig löschen und vererben nur
Missionsplaner und Admin.
"""
from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit
from ..deps import CurrentUser, DbDep, PlanCtx, PlanContext, load_plan, require_open
from ..models import InheritLink, Layer, Phase, Plan, PublicShare, User, now
from ..rights import PHASE_LAYERS, access_for, is_manager
from ..services import refs as refs_svc
from ..services import scene
from ..services.realtime import broadcast_from_thread

router = APIRouter(prefix="/plans/{plan_id}", tags=["phases"])


class PhaseBody(BaseModel):
    name: str | None = Field(default=None, max_length=128)
    ordering: int | None = None
    notes: str | None = Field(default=None, max_length=20000)
    expected_notes: str | None = None  # Text, auf dem die Änderung beruht; weicht er ab: 409
    plane: str | None = None  # Ebene (nur beim Anlegen)
    start_at: datetime | None = None
    end_at: datetime | None = None


class StartIn(BaseModel):
    at: datetime  # Missionsbeginn


class PhaseCopyIn(BaseModel):
    target_plan_id: str
    target_phase_id: str | None = None   # vorhandene Phase im Zielplan …
    new_phase_name: str | None = Field(default=None, max_length=128)  # … oder neue Phase anlegen


class InheritIn(BaseModel):
    phase_ids: list[str] = Field(max_length=64)


def _notify(db: Session, plan_id: str, phase_ids: list[str] | None = None) -> None:
    """Diesen Plan und alle erbenden Pläne neu laden lassen."""
    plans = {plan_id}
    if phase_ids:
        plans.update(db.scalars(select(InheritLink.plan_id).where(InheritLink.source_phase_id.in_(phase_ids))))
    for pid in plans:
        broadcast_from_thread(pid, {"type": "phases.changed"})


def _own_phase(db: Session, ctx: PlanContext, phase_id: str, *, deleted: bool = False) -> Phase:
    """Phase dieses Plans, deren Ebene man verwalten darf (auch HQ und Führungen)."""
    require_open(ctx.plan)
    p = db.get(Phase, phase_id)
    if p is None or p.plan_id != ctx.plan.id or (p.deleted_at is not None) != deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Phase nicht gefunden")
    may = ctx.access.phase_create
    if p.plane == "global":  # feste Kopien von "Missionsplanung Global"
        may = may | ({"global"} if ctx.access.manage else set())
    if p.plane not in may:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Diese Ebene darfst du nicht verwalten")
    return p


def _note_phase(db: Session, ctx: PlanContext, phase_id: str) -> Phase:
    """Phase dieses Plans, deren Notizen man schreiben darf: wer in der Ebene schreibt."""
    p = db.get(Phase, phase_id)
    if p is None or p.plan_id != ctx.plan.id or p.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Phase nicht gefunden")
    if p.plane not in ctx.access.write:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "In dieser Ebene darfst du nicht schreiben")
    return p


def _require_manage(ctx: PlanContext) -> None:
    if not ctx.access.manage:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Missionsplaner oder Admin")


def _last_link(db: Session, plan_id: str, user_id: str, layer: str) -> dict | None:
    """Für die Rückfrage „neue Phase dem zuletzt erstellten Link hinzufügen?“."""
    s = db.scalar(
        select(PublicShare)
        .where(PublicShare.plan_id == plan_id, PublicShare.created_by == user_id, PublicShare.revoked.is_(False))
        .order_by(PublicShare.created_at.desc()).limit(1)
    )
    if s is None or s.all_phases or layer not in (s.layers or []):
        return None
    if s.expires_at is not None and scene.utc(s.expires_at) <= now():
        return None
    return {"token": s.token, "label": s.label}


# ─── Phasen ────────────────────────────────────────────────────────────────

@router.get("/phases")
def list_phases(ctx: PlanCtx, db: DbDep) -> list[dict]:
    return [scene.phase_out(p) for p in scene.phases_of(db, ctx.plan.id) if p.plane in ctx.access.read]


@router.post("/start", status_code=status.HTTP_201_CREATED)
def start_plan(body: StartIn, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> list[dict]:
    """Erstes Öffnen eines Plans: Missionsbeginn festlegen. Planer/Admin bekommen je eine Phase
    für Spieler, Missionsbau und Zeus plus die Planungsphase davor; der Ersteller ohne diese
    Rolle nur die Spieler-Phase."""
    if not ctx.access.owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Planer, Admin oder Ersteller")
    require_open(ctx.plan)
    if scene.phases_of(db, ctx.plan.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "Der Plan hat schon Phasen")
    if ctx.access.manage:
        phases = scene.create_start_phases(db, ctx.plan, body.at)
    else:
        begin, end = scene.clean_times(body.at, None)
        ctx.plan.h_hour = begin
        phases = [Phase(plan_id=ctx.plan.id, plane="player", name="Phase 1", start_at=begin, end_at=end)]
        db.add_all(phases)
    db.commit()
    audit.record(db, "plan.start", user_id=user.id, target_type="plan", target_id=ctx.plan.id, request=request)
    _notify(db, ctx.plan.id)
    return [scene.phase_out(p) for p in phases]


@router.post("/phases", status_code=status.HTTP_201_CREATED)
def create_phase(body: PhaseBody, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    layer = body.plane or "player"
    if layer not in PHASE_LAYERS or layer not in ctx.access.phase_create:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "In dieser Ebene darfst du keine Phase anlegen")
    start = body.start_at
    if start is None:  # schließt an die letzte Phase der Ebene an; andere Phasen verschieben sich nie
        ends = [scene.span(p)[1] for p in scene.phases_of(db, ctx.plan.id) if p.plane == layer]
        start = max(ends) if ends else ctx.plan.h_hour
    start, end = scene.clean_times(start, body.end_at)
    order = scene.next_ordering(db, ctx.plan.id)
    n = sum(1 for p in scene.phases_of(db, ctx.plan.id) if p.plane == layer) + 1
    p = Phase(plan_id=ctx.plan.id, plane=layer, name=(body.name or "").strip() or f"Phase {n}",
              start_at=start, end_at=end, ordering=order, notes=body.notes or "")
    db.add(p)
    db.commit()
    audit.record(db, "phase.create", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, phase=p.id, name=p.name, layer=layer)
    _notify(db, ctx.plan.id)
    out = scene.phase_out(p)
    out["suggest_link"] = _last_link(db, ctx.plan.id, user.id, layer)
    return out


@router.patch("/phases/{phase_id}")
def patch_phase(phase_id: str, body: PhaseBody, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    # Nur Notizen: Schreibrecht genügt. Name, Zeit, Reihenfolge: wer die Phasen der Ebene verwaltet.
    only_notes = body.notes is not None and all(
        v is None for v in (body.name, body.ordering, body.start_at, body.end_at))
    p = (_note_phase if only_notes else _own_phase)(db, ctx, phase_id)
    if body.notes is not None and body.expected_notes is not None and body.expected_notes != (p.notes or "") \
            and body.notes != (p.notes or ""):
        who = db.get(User, p.notes_by) if p.notes_by else None
        raise HTTPException(status.HTTP_409_CONFLICT, {"changed_by": who.label if who else "", "notes": p.notes or ""})
    if body.name is not None and body.name.strip():
        p.name = body.name.strip()
    if body.ordering is not None:
        p.ordering = body.ordering
    if body.notes is not None and body.notes != p.notes:
        p.notes = body.notes
        p.notes_by = user.id
    if body.start_at is not None or body.end_at is not None:
        p.start_at, p.end_at = scene.clean_times(body.start_at or p.start_at, body.end_at or p.end_at)
    db.commit()
    _notify(db, ctx.plan.id, [p.id])
    return scene.phase_out(p)


@router.delete("/phases/{phase_id}")
def trash_phase(phase_id: str, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    """In den Papierkorb, samt allen Objekten. Taktische Layer bleiben."""
    p = _own_phase(db, ctx, phase_id)
    p.deleted_at = now()
    p.deleted_by = user.id
    db.commit()
    audit.record(db, "phase.delete", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, phase=p.id, name=p.name)
    _notify(db, ctx.plan.id, [p.id])
    return {"ok": True}


@router.get("/phases-trash")
def phase_trash(ctx: PlanCtx, db: DbDep) -> list[dict]:
    may = set(ctx.access.phase_create) | ({"global"} if ctx.access.manage else set())
    return [
        {**scene.phase_out(p), "deleted_at": scene.utc(p.deleted_at).isoformat()}
        for p in scene.phases_of(db, ctx.plan.id, deleted=True) if p.plane in may
    ]


@router.post("/phases/{phase_id}/restore")
def restore_phase(phase_id: str, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    p = _own_phase(db, ctx, phase_id, deleted=True)
    p.deleted_at = None
    p.deleted_by = None
    db.commit()
    audit.record(db, "phase.restore", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, phase=p.id, name=p.name)
    _notify(db, ctx.plan.id, [p.id])
    return scene.phase_out(p)


@router.delete("/phases/{phase_id}/purge")
def purge_phase(phase_id: str, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    """Endgültig löschen (nur Planer/Admin). Erbende Pläne bekommen vorher eine feste Kopie."""
    _require_manage(ctx)
    p = _own_phase(db, ctx, phase_id, deleted=True)
    heirs = scene.detach_heirs(db, [p.id])
    refs_svc.drop(db, "annotation", scene.delete_phase_content(db, [p.id]))
    db.commit()
    audit.record(db, "phase.purge", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, phase=phase_id)
    for pid in heirs:
        broadcast_from_thread(pid, {"type": "phases.changed"})
    return {"ok": True}


# ─── Kopieren ──────────────────────────────────────────────────────────────

@router.post("/phases/{phase_id}/copy")
def copy_phase(phase_id: str, body: PhaseCopyIn, request: Request, ctx: PlanCtx, user: CurrentUser,
               db: DbDep) -> dict:
    """Inhalt einer sichtbaren Phase in eine Phase desselben oder eines anderen Plans kopieren.
    Im Ziel braucht man das Recht, Phasen dieser Ebene anzulegen."""
    src = db.get(Phase, phase_id)
    if src is None or src.plan_id != ctx.plan.id or src.deleted_at is not None or src.plane not in ctx.access.read:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Phase nicht gefunden")
    target = load_plan(body.target_plan_id, db)
    taccess = access_for(user, target)
    if body.target_phase_id:
        dst = db.get(Phase, body.target_phase_id)
        if dst is None or dst.plan_id != target.id or dst.deleted_at is not None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Zielphase nicht gefunden")
        if dst.plane not in taccess.write:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Im Zielplan fehlt das Schreibrecht für diese Ebene")
    else:
        layer = "planning" if src.plane == "global" else src.plane
        if layer not in taccess.phase_create:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Im Zielplan darfst du in dieser Ebene keine Phase anlegen")
        start, end = scene.span(src)
        dst = Phase(plan_id=target.id, plane=layer, name=(body.new_phase_name or "").strip() or src.name,
                    start_at=start, end_at=end, ordering=scene.next_ordering(db, target.id))
        db.add(dst)
        db.flush()
    n = scene.copy_objects(db, src, dst, user.id, scene.layer_map(db, ctx.plan.id, target.id),
                           keep_placed=is_manager(user))
    refs_svc.rebuild_plan_annotations(db, target)
    db.commit()
    audit.record(db, "phase.copy", user_id=user.id, target_type="plan", target_id=target.id,
                 request=request, source=ctx.plan.id, phase=src.id)
    _notify(db, target.id, [dst.id])
    return {"plan_id": target.id, "phase_id": dst.id, **n}


# ─── Vererbung ─────────────────────────────────────────────────────────────

def _counts(db: Session, phase: Phase) -> dict[str, int]:
    return {k: len(v) for k, v in scene.objects_in(db, phase.plan_id, {phase.id}).items()}


def _source_out(db: Session, phase: Phase, plan: Plan) -> dict:
    return {
        "phase_id": phase.id, "phase_name": phase.name, "plan_id": plan.id, "plan_name": plan.name,
        "layer": phase.plane, "shown_as": scene.inherited_layer(phase.plane), "counts": _counts(db, phase),
    }


@router.get("/inherit")
def list_inherited(ctx: PlanCtx, db: DbDep) -> list[dict]:
    _require_manage(ctx)
    return [{"id": link.id, **_source_out(db, phase, plan)} for link, phase, plan in scene.links_into(db, ctx.plan.id)]


@router.get("/inherit/outgoing")
def inherit_outgoing(ctx: PlanCtx, db: DbDep) -> dict:
    """Die eigenen Phasen dieses Plans (mit den Plänen, die sie schon erben) und die Pläne,
    in die man vererben kann: dieselbe Karte, nicht archiviert, nicht im Papierkorb."""
    _require_manage(ctx)
    own = [p for p in scene.phases_of(db, ctx.plan.id) if not p.copy_of and p.plane in PHASE_LAYERS]
    heirs: dict[str, list[dict]] = {}
    for link, plan in db.execute(
        select(InheritLink, Plan).join(Plan, Plan.id == InheritLink.plan_id).where(
            InheritLink.source_phase_id.in_([p.id for p in own]), InheritLink.active.is_(True),
            Plan.deleted_at.is_(None),
        ).order_by(Plan.name)
    ):
        heirs.setdefault(link.source_phase_id, []).append(
            {"link_id": link.id, "plan_id": plan.id, "plan_name": plan.name})
    targets = db.scalars(select(Plan).where(
        Plan.map_id == ctx.plan.map_id, Plan.id != ctx.plan.id,
        Plan.deleted_at.is_(None), Plan.archived_at.is_(None),
    ).order_by(Plan.name))
    return {
        "phases": [{**_source_out(db, p, ctx.plan), "heirs": heirs.get(p.id, [])} for p in own],
        "targets": [{"id": p.id, "name": p.name} for p in targets],
    }


@router.get("/inherit/candidates")
def inherit_candidates(ctx: PlanCtx, db: DbDep) -> list[dict]:
    """Phasen anderer Pläne derselben Karte – mit Vorschau, was mitkommt und wer es sehen wird.
    Nur eigene Phasen (keine Ketten)."""
    _require_manage(ctx)
    have = set(db.scalars(select(InheritLink.source_phase_id).where(InheritLink.plan_id == ctx.plan.id)))
    out = []
    plans = db.scalars(select(Plan).where(
        Plan.map_id == ctx.plan.map_id, Plan.id != ctx.plan.id,
        Plan.deleted_at.is_(None), Plan.archived_at.is_(None),
    ).order_by(Plan.name))
    for plan in plans:
        for phase in scene.phases_of(db, plan.id):
            if phase.id not in have and not phase.copy_of and phase.plane in PHASE_LAYERS:
                out.append(_source_out(db, phase, plan))
    return out


@router.post("/inherit", status_code=status.HTTP_201_CREATED)
def add_inherit(body: InheritIn, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> list[dict]:
    _require_manage(ctx)
    require_open(ctx.plan)
    have = set(db.scalars(select(InheritLink.source_phase_id).where(InheritLink.plan_id == ctx.plan.id)))
    for pid in body.phase_ids:
        src = db.get(Phase, pid)
        plan = db.get(Plan, src.plan_id) if src is not None else None
        if (src is None or src.deleted_at is not None or src.copy_of or plan is None or plan.deleted_at is not None
                or plan.id == ctx.plan.id or plan.map_id != ctx.plan.map_id or src.plane not in PHASE_LAYERS):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Phase kann nicht geerbt werden")
        if pid not in have:
            db.add(InheritLink(plan_id=ctx.plan.id, source_phase_id=pid, created_by=user.id))
            _adopt_layers(db, plan.id, ctx.plan.id)
    db.commit()
    audit.record(db, "plan.inherit", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, phases=body.phase_ids)
    _notify(db, ctx.plan.id)
    return list_inherited(ctx, db)


def _adopt_layers(db: Session, source_plan: str, target_plan: str) -> None:
    """Taktische Layer des Ursprungs im Ziel anlegen, damit Geerbtes dort gefiltert werden kann."""
    have = {ly.name for ly in db.scalars(select(Layer).where(Layer.plan_id == target_plan))}
    for ly in db.scalars(select(Layer).where(Layer.plan_id == source_plan)):
        if ly.name not in have:
            db.add(Layer(plan_id=target_plan, name=ly.name, color=ly.color, ordering=ly.ordering,
                         group_id=ly.group_id, is_default=False))
            have.add(ly.name)


@router.delete("/inherit/{link_id}")
def remove_inherit(link_id: str, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    _require_manage(ctx)
    require_open(ctx.plan)
    link = db.get(InheritLink, link_id)
    if link is None or link.plan_id != ctx.plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    db.delete(link)
    db.commit()
    audit.record(db, "plan.uninherit", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request)
    _notify(db, ctx.plan.id)
    return {"ok": True}


@router.get("/inherit/affected/{phase_id}")
def affected_plans(phase_id: str, ctx: PlanCtx, db: DbDep) -> dict:
    """„Diese Änderung betrifft N Pläne“ – vor dem Bearbeiten geerbter Inhalte."""
    _require_manage(ctx)
    src = db.get(Phase, phase_id)
    plan = db.get(Plan, src.plan_id) if src is not None else None
    if plan is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    names = scene.heir_names(db, phase_id)
    return {"source": plan.name, "count": len(names), "plans": names}
