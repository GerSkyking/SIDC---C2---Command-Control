"""ORBAT-Bibliothek: globale Kräfteübersichten mit Baumstruktur + eigener ACL.

Bearbeiten setzt die Missionsbau-Rolle **und** ORBAT-``editor`` (oder Ersteller/Admin)
voraus. Lesen: ORBAT-``viewer`` (oder Ersteller/Admin). Die für Spieler „freigegebene"
Sicht auf ein ORBAT (Baustein C) wird separat gefiltert.
"""
from __future__ import annotations

import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete as sa_delete
from sqlalchemy import select

from .. import audit
from ..deps import CurrentUser, DbDep, require_open
from ..models import GroupMember, Marker, Orbat, OrbatACL, OrbatNode, Plan, PlanOrbat
from ..rights import access_for, is_manager, level_of, roles_of
from ..sidc_status import AFFIL_DIGIT, OWN_SIDE, sidc_with_affiliation, sidc_with_status

router = APIRouter(prefix="/api/orbats", tags=["orbat"])
plan_orbat_router = APIRouter(prefix="/plans/{plan_id}/orbats", tags=["orbat"])

_AFFIL = set(AFFIL_DIGIT)
_STATUS = {"active", "damaged", "destroyed"}


# ─── Rechte ────────────────────────────────────────────────────────────────

# Freigaben gehen an Rollen, Gruppen oder einzelne Personen; jede Freigabe erlaubt Lesen, wahlweise Bewegen.
# Planer und Admin brauchen keine Freigabe und fehlen deshalb in der Auswahl.
SHARE_ROLES = ("player", "hq", "mb", "mb_lead", "zeus", "zeus_lead")


def _subjects(db, user) -> set[tuple[str, str]]:
    gids = db.scalars(select(GroupMember.group_id).where(GroupMember.user_id == user.id))
    return {("user", user.id), *(("group", g) for g in gids), *(("role", r) for r in roles_of(user))}


def _shares(db, user, orbat_id: str) -> list[OrbatACL]:
    subs = _subjects(db, user)
    return [a for a in db.scalars(select(OrbatACL).where(OrbatACL.orbat_id == orbat_id))
            if (a.subject_type, a.subject_id) in subs]


def _acl_level(db, user, orbat: Orbat) -> str | None:
    """Ändern dürfen nur Missionsplaner und Admin; alle anderen lesen höchstens."""
    if is_manager(user):
        return "editor"
    if orbat.created_by == user.id or _shares(db, user, orbat.id):
        return "viewer"
    return None


def has_any_orbat(db, user) -> bool:
    """Braucht diese Person den ORBAT-Bereich in der Seitenleiste?"""
    subs = _subjects(db, user)
    return is_manager(user) or any(
        (a.subject_type, a.subject_id) in subs for a in db.scalars(select(OrbatACL)))


def can_move_node(db, user, node_id: str) -> bool:
    """Darf die Person Marker dieser Einheit verschieben (Ebenenrechte gelten zusätzlich)?"""
    n = db.get(OrbatNode, node_id)
    return n is not None and (is_manager(user) or any(a.can_move for a in _shares(db, user, n.orbat_id)))


def movable_nodes(db, user, plan_id: str) -> list[str]:
    ids = [oid for oid in db.scalars(select(PlanOrbat.orbat_id).where(PlanOrbat.plan_id == plan_id))
           if any(a.can_move for a in _shares(db, user, oid))]
    return list(db.scalars(select(OrbatNode.id).where(OrbatNode.orbat_id.in_(ids)))) if ids else []


def _not_archived(o: Orbat) -> None:
    """Archivkopien gehören ihrem archivierten Plan und bleiben, wie sie sind."""
    if o.archive_plan_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Dieses ORBAT gehört zu einem archivierten Plan")


def _load(orbat_id: str, db, user, need: str) -> Orbat:
    o = db.get(Orbat, orbat_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    lvl = _acl_level(db, user, o)
    if lvl is None or (need == "editor" and lvl != "editor"):
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    if need == "editor" and not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Missionsbau-Rolle erforderlich")
    if need == "editor":
        _not_archived(o)
    return o


def _is_owner(db, user, o: Orbat) -> bool:
    return is_manager(user) or o.created_by == user.id


# ─── Schemas ───────────────────────────────────────────────────────────────

class OrbatIn(BaseModel):
    name: str = Field(max_length=128)
    affiliation: str = Field(default="own", max_length=12)
    notes: str = Field(default="", max_length=20000)


class OrbatPatch(BaseModel):
    name: str | None = Field(default=None, max_length=128)
    affiliation: str | None = Field(default=None, max_length=12)
    notes: str | None = Field(default=None, max_length=20000)


_QTY_MAX = 1_000_000


class NodeIn(BaseModel):
    name: str = Field(default="Einheit", max_length=128)
    sidc: str = Field(default="", max_length=64)
    parent_id: str | None = None
    qty_planned: int = Field(default=1, le=_QTY_MAX)
    qty_current: int | None = Field(default=None, le=_QTY_MAX)
    status: str = Field(default="active", max_length=12)
    ordering: int | None = Field(default=None, ge=-_QTY_MAX, le=_QTY_MAX)
    notes: str = Field(default="", max_length=20000)
    rel_visible: bool = False
    rel_show_type: bool = False
    rel_strength: int = 50


class NodePatch(BaseModel):
    name: str | None = Field(default=None, max_length=128)
    sidc: str | None = Field(default=None, max_length=64)
    parent_id: str | None = None
    qty_planned: int | None = Field(default=None, le=_QTY_MAX)
    qty_current: int | None = Field(default=None, le=_QTY_MAX)
    status: str | None = Field(default=None, max_length=12)
    ordering: int | None = Field(default=None, ge=-_QTY_MAX, le=_QTY_MAX)
    notes: str | None = Field(default=None, max_length=20000)
    rel_visible: bool | None = None
    rel_show_type: bool | None = None
    rel_strength: int | None = None


def _node_out(n: OrbatNode) -> dict:
    return {
        "id": n.id, "parent_id": n.parent_id, "name": n.name, "sidc": n.sidc,
        "qty_planned": n.qty_planned, "qty_current": n.qty_current, "status": n.status,
        "ordering": n.ordering, "notes": n.notes or "",
        "rel_visible": n.rel_visible, "rel_show_type": n.rel_show_type, "rel_strength": n.rel_strength,
    }


def _orbat_out(db, user, o: Orbat, with_nodes: bool = False) -> dict:
    d = {
        "id": o.id, "name": o.name, "affiliation": o.affiliation, "notes": o.notes or "",
        "level": _acl_level(db, user, o), "is_owner": _is_owner(db, user, o),
    }
    if with_nodes:
        d["nodes"] = [
            _node_out(n)
            for n in db.scalars(
                select(OrbatNode).where(OrbatNode.orbat_id == o.id).order_by(OrbatNode.ordering)
            )
        ]
    return d


# ─── ORBAT-CRUD ────────────────────────────────────────────────────────────

@router.get("")
def list_orbats(user: CurrentUser, db: DbDep) -> list[dict]:
    if not has_any_orbat(db, user):  # ohne eine einzige Freigabe gibt es keine Bibliothek
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    out = []
    for o in db.scalars(select(Orbat).where(Orbat.archive_plan_id.is_(None)).order_by(Orbat.name)):
        if _acl_level(db, user, o) is not None:
            out.append(_orbat_out(db, user, o))
    return out


@router.post("", status_code=status.HTTP_201_CREATED)
def create_orbat(body: OrbatIn, request: Request, user: CurrentUser, db: DbDep) -> dict:
    if not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Missionsbau-Rolle erforderlich")
    aff = body.affiliation if body.affiliation in _AFFIL else "friend"
    o = Orbat(name=body.name.strip() or "ORBAT", affiliation=aff, notes=body.notes, created_by=user.id)
    db.add(o)
    db.commit()
    audit.record(db, "orbat.create", user_id=user.id, target_type="orbat", target_id=o.id,
                 request=request, name=o.name)
    return _orbat_out(db, user, o, with_nodes=True)


@router.get("/{orbat_id}")
def get_orbat(orbat_id: str, user: CurrentUser, db: DbDep) -> dict:
    o = _load(orbat_id, db, user, "viewer")
    return _orbat_out(db, user, o, with_nodes=True)


@router.patch("/{orbat_id}")
def patch_orbat(orbat_id: str, body: OrbatPatch, user: CurrentUser, db: DbDep) -> dict:
    o = _load(orbat_id, db, user, "editor")
    if body.name is not None and body.name.strip():
        o.name = body.name.strip()
    aff_changed = (
        body.affiliation is not None
        and body.affiliation in _AFFIL
        and body.affiliation != o.affiliation
    )
    if aff_changed:
        o.affiliation = body.affiliation
    if body.notes is not None:
        o.notes = body.notes
    db.commit()
    if aff_changed:
        _propagate_affiliation(db, o)
    return _orbat_out(db, user, o, with_nodes=True)


def _propagate_affiliation(db, o: Orbat) -> None:
    """ORBAT-Zugehörigkeit → Identitätsstelle aller Knoten-SIDC und verknüpften Marker."""
    from .live import _author_of, _marker_out, push_from_thread

    nodes = list(db.scalars(select(OrbatNode).where(OrbatNode.orbat_id == o.id)))
    node_ids = [n.id for n in nodes]
    for n in nodes:
        if n.sidc:
            n.sidc = sidc_with_affiliation(n.sidc, o.affiliation)
    touched: list[Marker] = []
    if node_ids:
        for m in db.scalars(select(Marker).where(Marker.orbat_node_id.in_(node_ids))):
            new_sidc = sidc_with_affiliation(m.sidc, o.affiliation)
            if new_sidc != m.sidc:
                m.sidc = new_sidc
                touched.append(m)
    db.commit()
    for m in touched:
        push_from_thread(db, m.phase_id, {"type": "marker.upsert", "marker": _marker_out(m, _author_of(db, m))})


@router.delete("/{orbat_id}")
def delete_orbat(orbat_id: str, request: Request, user: CurrentUser, db: DbDep) -> dict:
    o = db.get(Orbat, orbat_id)
    if o is None:
        return {"ok": True}
    if not _is_owner(db, user, o):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Ersteller/Admin")
    _not_archived(o)
    audit.record(db, "orbat.delete", user_id=user.id, target_type="orbat", target_id=orbat_id,
                 request=request, name=o.name)
    db.delete(o)
    db.commit()
    return {"ok": True}


# ─── Export / Import (JSON) ────────────────────────────────────────────────

EXPORT_FORMAT = "sidc-orbat"
EXPORT_VERSION = 1
_IMPORT_MAX_NODES = 5000


class OrbatImportNode(BaseModel):
    ref: str = Field(max_length=64)  # Schlüssel innerhalb der Datei (nicht die DB-ID)
    parent: str | None = Field(default=None, max_length=64)
    name: str = Field(default="Einheit", max_length=128)
    sidc: str = Field(default="", max_length=64)
    qty_planned: int = Field(default=1, ge=0, le=_QTY_MAX)
    qty_current: int | None = Field(default=None, ge=0, le=_QTY_MAX)
    status: str = Field(default="active", max_length=12)
    ordering: int | None = Field(default=None, ge=-_QTY_MAX, le=_QTY_MAX)
    notes: str = Field(default="", max_length=20000)
    rel_visible: bool = False
    rel_show_type: bool = False
    rel_strength: int = Field(default=50, ge=-1, le=100)


class OrbatImportIn(BaseModel):
    format: str
    version: int = 1
    name: str = Field(default="ORBAT", max_length=128)
    affiliation: str = Field(default="friend", max_length=12)
    notes: str = Field(default="", max_length=20000)
    nodes: list[OrbatImportNode] = Field(default_factory=list, max_length=_IMPORT_MAX_NODES)


@router.get("/{orbat_id}/export")
def export_orbat(orbat_id: str, user: CurrentUser, db: DbDep) -> dict:
    """ORBAT samt Baum als portable Datei. Enthält bewusst weder IDs der Datenbank noch Rechte (ACL)."""
    o = _load(orbat_id, db, user, "viewer")
    nodes = list(db.scalars(select(OrbatNode).where(OrbatNode.orbat_id == o.id).order_by(OrbatNode.ordering)))
    ids = {n.id for n in nodes}
    return {
        "format": EXPORT_FORMAT,
        "version": EXPORT_VERSION,
        "name": o.name,
        "affiliation": o.affiliation,
        "notes": o.notes or "",
        "nodes": [
            {
                "ref": n.id,
                "parent": n.parent_id if n.parent_id in ids else None,
                "name": n.name, "sidc": n.sidc, "qty_planned": n.qty_planned,
                "qty_current": n.qty_current, "status": n.status, "ordering": n.ordering,
                "notes": n.notes or "", "rel_visible": n.rel_visible,
                "rel_show_type": n.rel_show_type, "rel_strength": n.rel_strength,
            }
            for n in nodes
        ],
    }


@router.post("/import", status_code=status.HTTP_201_CREATED)
def import_orbat(body: OrbatImportIn, request: Request, user: CurrentUser, db: DbDep) -> dict:
    """Legt aus einer Exportdatei ein NEUES ORBAT an (neue IDs, Ersteller = importierende Person)."""
    if not is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Missionsbau-Rolle erforderlich")
    if body.format != EXPORT_FORMAT:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Keine ORBAT-Datei")
    if body.version > EXPORT_VERSION:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Datei stammt aus einer neueren Version")
    refs = {n.ref for n in body.nodes}
    if len(refs) != len(body.nodes):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Doppelte Einheiten-Schlüssel in der Datei")
    children: dict[str | None, list[OrbatImportNode]] = {}
    for n in body.nodes:
        parent = n.parent if n.parent in refs and n.parent != n.ref else None
        children.setdefault(parent, []).append(n)

    aff = body.affiliation if body.affiliation in _AFFIL else "friend"
    o = Orbat(name=body.name.strip() or "ORBAT", affiliation=aff, notes=body.notes, created_by=user.id)
    db.add(o)
    db.flush()

    created = 0
    queue: list[tuple[str | None, str | None]] = [(None, None)]  # (Datei-Schlüssel des Elters, neue DB-ID)
    while queue:
        parent_ref, parent_id = queue.pop(0)
        for i, n in enumerate(sorted(children.get(parent_ref, []), key=lambda x: (x.ordering or 0))):
            row = OrbatNode(
                orbat_id=o.id, parent_id=parent_id, name=n.name.strip() or "Einheit",
                sidc=sidc_with_affiliation(n.sidc, aff) if n.sidc else "",
                qty_planned=n.qty_planned,
                qty_current=n.qty_current if n.qty_current is not None else n.qty_planned,
                status=n.status if n.status in _STATUS else "active", ordering=i, notes=n.notes,
                rel_visible=n.rel_visible, rel_show_type=n.rel_show_type, rel_strength=n.rel_strength,
            )
            db.add(row)
            db.flush()
            created += 1
            queue.append((n.ref, row.id))
    # Einheiten in einem Zyklus (Elter-Kette ohne Wurzel) sind von der Wurzel aus nicht erreichbar
    if created != len(body.nodes):
        db.rollback()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Zyklus in der Hierarchie der Datei")
    db.commit()
    audit.record(db, "orbat.import", user_id=user.id, target_type="orbat", target_id=o.id,
                 request=request, name=o.name, nodes=created)
    return _orbat_out(db, user, o, with_nodes=True)


# ─── Knoten ────────────────────────────────────────────────────────────────

@router.post("/{orbat_id}/nodes", status_code=status.HTTP_201_CREATED)
def create_node(orbat_id: str, body: NodeIn, user: CurrentUser, db: DbDep) -> dict:
    orbat = _load(orbat_id, db, user, "editor")
    if body.parent_id is not None:
        p = db.get(OrbatNode, body.parent_id)
        if p is None or p.orbat_id != orbat_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Eltern-Knoten unbekannt")
    nxt = body.ordering
    if nxt is None:
        siblings = db.scalars(
            select(OrbatNode.ordering).where(
                OrbatNode.orbat_id == orbat_id,
                OrbatNode.parent_id.is_(body.parent_id) if body.parent_id is None
                else OrbatNode.parent_id == body.parent_id,
            )
        )
        nxt = (max(list(siblings), default=-1) + 1)
    n = OrbatNode(
        orbat_id=orbat_id, parent_id=body.parent_id, name=body.name.strip() or "Einheit",
        sidc=sidc_with_affiliation(body.sidc, orbat.affiliation) if body.sidc else "",
        qty_planned=max(0, body.qty_planned),
        qty_current=body.qty_current if body.qty_current is not None else max(0, body.qty_planned),
        status=body.status if body.status in _STATUS else "active", ordering=nxt, notes=body.notes,
        rel_visible=body.rel_visible, rel_show_type=body.rel_show_type,
        rel_strength=max(-1, min(100, body.rel_strength)),
    )
    db.add(n)
    db.commit()
    return _node_out(n)


def _clone_name(name: str) -> str:
    """Endet der Name mit einer Zahl, wird sie um 1 erhöht, sonst wird eine " 2" angehängt."""
    m = re.search(r"(\d+)\s*$", name)
    if m:
        return name[: m.start(1)] + str(int(m.group(1)) + 1)
    return f"{name} 2"


@router.post("/{orbat_id}/nodes/{node_id}/clone", status_code=status.HTTP_201_CREATED)
def clone_node(orbat_id: str, node_id: str, user: CurrentUser, db: DbDep) -> dict:
    """Klont einen Knoten samt aller Untereinheiten (rekursiv, neue IDs)."""
    _load(orbat_id, db, user, "editor")
    src = db.get(OrbatNode, node_id)
    if src is None or src.orbat_id != orbat_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    siblings = db.scalars(
        select(OrbatNode.ordering).where(
            OrbatNode.orbat_id == orbat_id,
            OrbatNode.parent_id.is_(src.parent_id) if src.parent_id is None
            else OrbatNode.parent_id == src.parent_id,
        )
    )
    nxt_ordering = max(list(siblings), default=-1) + 1

    def _copy(n: OrbatNode, new_parent_id: str | None, rename: bool) -> OrbatNode:
        c = OrbatNode(
            orbat_id=n.orbat_id, parent_id=new_parent_id,
            name=_clone_name(n.name) if rename else n.name,
            sidc=n.sidc, qty_planned=n.qty_planned, qty_current=n.qty_current,
            status=n.status, ordering=nxt_ordering if rename else n.ordering,
            notes=n.notes, rel_visible=n.rel_visible, rel_show_type=n.rel_show_type,
            rel_strength=n.rel_strength,
        )
        db.add(c)
        db.flush()
        children = db.scalars(
            select(OrbatNode).where(OrbatNode.parent_id == n.id).order_by(OrbatNode.ordering)
        )
        for child in children:
            _copy(child, c.id, False)
        return c

    root_copy = _copy(src, src.parent_id, True)
    db.commit()
    return _node_out(root_copy)


@router.patch("/{orbat_id}/nodes/{node_id}")
def patch_node(
    orbat_id: str, node_id: str, body: NodePatch, user: CurrentUser, db: DbDep
) -> dict:
    _load(orbat_id, db, user, "editor")
    n = db.get(OrbatNode, node_id)
    if n is None or n.orbat_id != orbat_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    data = body.model_dump(exclude_unset=True)
    # explizites null nur für parent_id erlaubt (NOT-NULL-Spalten sonst → 500)
    for k in [k for k, v in data.items() if v is None and k != "parent_id"]:
        data.pop(k)
    if "name" in data:
        data["name"] = data["name"].strip() or "Einheit"
    for k in ("qty_planned", "qty_current"):
        if k in data:
            data[k] = max(0, data[k])
    if data.get("parent_id") is not None:
        if data["parent_id"] == node_id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Knoten kann nicht sein eigenes Elter sein")
        p = db.get(OrbatNode, data["parent_id"])
        if p is None or p.orbat_id != orbat_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Eltern-Knoten unbekannt")
        # Zyklus: neues Elter darf kein Nachfahre des Knotens sein
        cur, seen = p, set()
        while cur is not None and cur.id not in seen:
            if cur.id == node_id:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "Zyklus in der Hierarchie")
            seen.add(cur.id)
            cur = db.get(OrbatNode, cur.parent_id) if cur.parent_id else None
    if data.get("status") and data["status"] not in _STATUS:
        data.pop("status")
    if "rel_strength" in data and data["rel_strength"] is not None:
        data["rel_strength"] = max(-1, min(100, data["rel_strength"]))
    if data.get("sidc"):
        data["sidc"] = sidc_with_affiliation(data["sidc"], db.get(Orbat, orbat_id).affiliation)
    status_changed = "status" in data and data["status"] != n.status
    old_sidc = n.sidc if data.get("sidc") and data["sidc"] != n.sidc else ""
    for k, v in data.items():
        setattr(n, k, v)
    db.commit()
    if old_sidc:
        _propagate_node_symbol(db, n, old_sidc)
    if status_changed:
        _propagate_node_status(db, n)
    return _node_out(n)


def _propagate_node_symbol(db, n: OrbatNode, old_sidc: str) -> None:
    """Neues Symbol der Einheit auf ihre Marker übertragen. Marker, die man auf der Karte schon
    selbst auf ein anderes Symbol gestellt hat, bleiben; die Statusstelle zählt beim Vergleich nicht."""
    from .live import _author_of, _marker_out, push_from_thread

    plain = sidc_with_status(old_sidc, "active")
    touched = [m for m in db.scalars(select(Marker).where(Marker.orbat_node_id == n.id))
               if sidc_with_status(m.sidc, "active") == plain]
    for m in touched:
        kept = (m.sidc or "").ljust(30, "0")[6]
        new = n.sidc.ljust(30, "0")[:30]
        m.sidc = new[:6] + kept + new[7:]
    if touched:
        db.commit()
    for m in touched:
        push_from_thread(db, m.phase_id, {"type": "marker.upsert", "marker": _marker_out(m, _author_of(db, m))})


def _propagate_node_status(db, n: OrbatNode) -> None:
    """Knoten-Status → SIDC-Statusstelle aller verknüpften Marker; live an alle
    Pläne, in denen das ORBAT hängt."""
    from .live import _author_of, _marker_out, push_from_thread

    linked = list(db.scalars(select(Marker).where(Marker.orbat_node_id == n.id)))
    if not linked:
        return
    touched: list[Marker] = []
    for m in linked:
        new_sidc = sidc_with_status(m.sidc, n.status)
        if new_sidc != m.sidc:
            m.sidc = new_sidc
            touched.append(m)
    if touched:
        db.commit()
    for m in touched:
        push_from_thread(db, m.phase_id, {"type": "marker.upsert", "marker": _marker_out(m, _author_of(db, m))})


@router.delete("/{orbat_id}/nodes/{node_id}")
def delete_node(orbat_id: str, node_id: str, user: CurrentUser, db: DbDep) -> dict:
    _load(orbat_id, db, user, "editor")
    n = db.get(OrbatNode, node_id)
    if n is not None and n.orbat_id == orbat_id:
        db.delete(n)  # CASCADE räumt Kinder
        db.commit()
    return {"ok": True}


# ─── ACL ───────────────────────────────────────────────────────────────────

class OrbatACLEntry(BaseModel):
    subject_type: str
    subject_id: str
    level: str = "viewer"
    can_place: bool = True
    can_move: bool = True


@router.get("/{orbat_id}/acl")
def get_orbat_acl(orbat_id: str, user: CurrentUser, db: DbDep) -> dict:
    o = db.get(Orbat, orbat_id)
    if o is None or not _is_owner(db, user, o):
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    from ..models import Group, User

    return {
        "entries": [
            {"subject_type": a.subject_type, "subject_id": a.subject_id, "level": a.level,
             "can_place": a.can_place, "can_move": a.can_move}
            for a in db.scalars(select(OrbatACL).where(OrbatACL.orbat_id == orbat_id))
        ],
        "candidates": [
            {"subject_type": "role", "subject_id": r, "name": r} for r in SHARE_ROLES
        ] + [
            {"subject_type": "group", "subject_id": g.id, "name": g.name}
            for g in db.scalars(select(Group).order_by(Group.name))
        ] + [
            {"subject_type": "user", "subject_id": u.id, "name": u.username}
            for u in db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.username))
        ],
    }


@router.put("/{orbat_id}/acl")
def put_orbat_acl(orbat_id: str, entries: list[OrbatACLEntry], user: CurrentUser, db: DbDep) -> dict:
    o = db.get(Orbat, orbat_id)
    if o is None or not _is_owner(db, user, o):
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    _not_archived(o)
    db.execute(sa_delete(OrbatACL).where(OrbatACL.orbat_id == orbat_id))
    for e in {(x.subject_type, x.subject_id): x for x in entries}.values():  # doppelte Einträge: der letzte gilt
        if e.subject_type not in ("role", "group", "user") or (e.subject_type == "role" and e.subject_id not in SHARE_ROLES):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unbekannter Empfänger")
        db.add(OrbatACL(
            orbat_id=orbat_id, subject_type=e.subject_type, subject_id=e.subject_id,
            level="editor" if e.level == "editor" else "viewer",
            can_place=e.can_place, can_move=e.can_move,
        ))
    db.commit()
    return get_orbat_acl(orbat_id, user, db)


# ─── ORBAT ↔ Plan ─────────────────────────────────────────────────────────

def _plan_editor(plan_id: str, user, db) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None or plan.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if not is_manager(user):  # ORBAT in Pläne holen: nur Missionsplaner und Admin
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    require_open(plan)
    return plan


@plan_orbat_router.get("")
def list_plan_orbats(plan_id: Annotated[str, Path()], user: CurrentUser, db: DbDep,
                     view: str = "") -> list[dict]:
    plan = db.get(Plan, plan_id)
    if plan is None or plan.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if level_of(user, plan) is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    # Missionsbau und Zeus sehen die volle Stärke; die Ansicht „Spieler“ schränkt nur ein
    mb = view != "player" and "mb" in access_for(user, plan).read
    ids = list(db.scalars(select(PlanOrbat.orbat_id).where(PlanOrbat.plan_id == plan_id)))
    out = []
    for oid in ids:
        o = db.get(Orbat, oid)
        if o is None:
            continue
        shares = _shares(db, user, oid)
        # Freigabe zum Lesen: volle Stärke auch ohne Missionsbau (Planer sehen in „Spieler“ die Spielersicht)
        full = mb or (bool(shares) and not is_manager(user))
        # Eigene Seite (friend, assumed): Spieler sehen die ganze Struktur (nur lesen).
        # Gegner/neutral/unbekannt: nur, was der Missionsbau per Freigabe zeigt.
        own = o.affiliation in OWN_SIDE
        d = {"id": o.id, "name": o.name, "affiliation": o.affiliation, "released": not full,
             "can_move": is_manager(user) or any(a.can_move for a in shares)}
        nodes = db.scalars(select(OrbatNode).where(OrbatNode.orbat_id == oid).order_by(OrbatNode.ordering))
        d["nodes"] = [
            _node_out(n) if (full or own) else _released_node(n)
            for n in nodes
            if full or own or n.rel_visible
        ]
        out.append(d)
    return out


def _released_node(n: OrbatNode) -> dict:
    """Für Spieler reduzierte Sicht gemäß Freigabe."""
    strength: int | None
    if n.rel_strength < 0:
        strength = None
    else:
        strength = round(n.qty_planned * n.rel_strength / 100)
    return {
        "id": n.id, "parent_id": n.parent_id,
        "name": n.name if n.rel_show_type else "?",
        "sidc": n.sidc if n.rel_show_type else "",
        "qty_planned": strength, "qty_current": None,
        "status": n.status, "ordering": n.ordering, "notes": "",
        "released": True,
    }


@plan_orbat_router.post("", status_code=status.HTTP_201_CREATED)
def add_plan_orbat(plan_id: Annotated[str, Path()], body: dict, user: CurrentUser, db: DbDep) -> dict:
    _plan_editor(plan_id, user, db)
    oid = str(body.get("orbat_id") or "")
    o = db.get(Orbat, oid)
    if o is None or o.archive_plan_id or _acl_level(db, user, o) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "ORBAT unbekannt")
    if db.get(PlanOrbat, (plan_id, oid)) is None:
        db.add(PlanOrbat(plan_id=plan_id, orbat_id=oid, added_by=user.id))
        db.commit()
    return {"ok": True}


@plan_orbat_router.delete("/{orbat_id}")
def remove_plan_orbat(
    plan_id: Annotated[str, Path()], orbat_id: str, user: CurrentUser, db: DbDep
) -> dict:
    _plan_editor(plan_id, user, db)
    link = db.get(PlanOrbat, (plan_id, orbat_id))
    if link is not None:
        db.delete(link)
        db.commit()
    return {"ok": True}
