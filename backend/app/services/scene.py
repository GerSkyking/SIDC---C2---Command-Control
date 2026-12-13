"""Was in einem Plan liegt: Phasen, Objekte, Vererbung.

Die einzige Stelle, die Objekte ausliefert und zwischen Phasen kopiert. Snapshot (angemeldet),
öffentlicher Link, Versionen, Klonen, Archiv und Live-Updates benutzen dieselben Funktionen.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete as sa_delete
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import (
    Annotation,
    ImagePlacement,
    InheritLink,
    Layer,
    Marker,
    OrbatNode,
    Phase,
    Plan,
    PlanImage,
    PlanOrbat,
    RecentOpen,
    Stroke,
    User,
    now,
)
from ..sidc_status import GENERIC_HOSTILE_SIDC, sidc_with_status

DEFAULT_PHASE = timedelta(hours=1)
MIN_PHASE = timedelta(minutes=5)

OBJECT_MODELS = {
    "marker": Marker, "stroke": Stroke, "annotation": Annotation,
    "image": PlanImage, "placement": ImagePlacement,
}


# ─── Zeit ───────────────────────────────────────────────────────────────────

def utc(value: datetime | None) -> datetime | None:
    """SQLite liefert ohne Zone; der Zeitstrahl ist fiktiv und wird als UTC geführt."""
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def clean_times(start: datetime | None, end: datetime | None) -> tuple[datetime, datetime]:
    """Auf Minuten genau, mindestens 5 Minuten, Standard 1 Stunde."""
    start = utc(start) or now()
    start = start.replace(second=0, microsecond=0)
    end = utc(end)
    end = start + DEFAULT_PHASE if end is None else end.replace(second=0, microsecond=0)
    return start, max(end, start + MIN_PHASE)


def span(p: Phase) -> tuple[datetime, datetime]:
    start = utc(p.start_at) or utc(p.created_at) or now()
    return start, utc(p.end_at) or start + DEFAULT_PHASE


def overlaps(a: Phase, b: Phase) -> bool:
    """Nahtlos aneinander anschließende Phasen überschneiden sich nicht."""
    a0, a1 = span(a)
    b0, b1 = span(b)
    return a0 < b1 and b0 < a1


def remember_open(db: Session, user_id: str, plan_id: str, token: str = "") -> None:
    """Für „Zuletzt geöffnet“ und „Für mich freigegeben“ im Dashboard. Committet selbst."""
    row = db.get(RecentOpen, (user_id, plan_id, token))
    if row is None:
        db.add(RecentOpen(user_id=user_id, plan_id=plan_id, share_token=token))
    else:
        row.at = now()
    db.commit()


# ─── Phasen ─────────────────────────────────────────────────────────────────

def phase_out(p: Phase) -> dict:
    start, end = utc(p.start_at), utc(p.end_at)
    return {
        "id": p.id, "name": p.name, "ordering": p.ordering, "notes": p.notes or "",
        "plane": p.plane, "copy": bool(p.copy_of),
        "start_at": start.isoformat() if start else None,
        "end_at": end.isoformat() if end else None,
    }


def phases_of(db: Session, plan_id: str, *, deleted: bool = False) -> list[Phase]:
    q = select(Phase).where(Phase.plan_id == plan_id)
    q = q.where(Phase.deleted_at.is_not(None) if deleted else Phase.deleted_at.is_(None))
    return sorted(db.scalars(q), key=lambda p: (span(p)[0], p.ordering))


def next_ordering(db: Session, plan_id: str) -> int:
    return int(db.scalar(select(func.coalesce(func.max(Phase.ordering), -1)).where(Phase.plan_id == plan_id))) + 1


def create_start_phases(db: Session, plan: Plan, begin: datetime) -> list[Phase]:
    """Missionsbeginn: je eine Stunde Spieler, Missionsbau und Zeus ab Beginn, die Planung davor."""
    begin, end = clean_times(begin, None)
    plan.h_hour = begin
    layout = [
        ("planning", "Planung", begin - DEFAULT_PHASE, begin),
        ("player", "Phase 1", begin, end),
        ("mb", "Phase 1", begin, end),
        ("zeus", "Phase 1", begin, end),
    ]
    order = next_ordering(db, plan.id)
    out = [
        Phase(plan_id=plan.id, plane=layer, name=name, start_at=s, end_at=e, ordering=order + i)
        for i, (layer, name, s, e) in enumerate(layout)
    ]
    db.add_all(out)
    db.flush()
    return out


# ─── Vererbung ──────────────────────────────────────────────────────────────

def inherited_layer(plane: str) -> str:
    """Unter welcher Ebene geerbter Inhalt erscheint: Missionsplanung wird global."""
    return "global" if plane in ("planning", "global") else plane


def links_into(db: Session, plan_id: str) -> list[tuple[InheritLink, Phase, Plan]]:
    rows = db.execute(
        select(InheritLink, Phase, Plan)
        .join(Phase, Phase.id == InheritLink.source_phase_id)
        .join(Plan, Plan.id == Phase.plan_id)
        .where(InheritLink.plan_id == plan_id, InheritLink.active.is_(True), Phase.deleted_at.is_(None))
        .order_by(InheritLink.created_at)
    ).all()
    return [(link, phase, plan) for link, phase, plan in rows]


def targets_of(db: Session, phase_id: str | None) -> list[tuple[str, str, bool]]:
    """Wohin eine Änderung an Objekten dieser Phase geht: ``(plan_id, ebene, geerbt)``."""
    phase = db.get(Phase, phase_id) if phase_id else None
    if phase is None:
        return []
    out = [(phase.plan_id, phase.plane, False)]
    if phase.deleted_at is None:
        layer = inherited_layer(phase.plane)
        for pid in db.scalars(select(InheritLink.plan_id).where(
            InheritLink.source_phase_id == phase.id, InheritLink.active.is_(True)
        )):
            out.append((pid, layer, True))
    return out


def heir_names(db: Session, phase_id: str) -> list[str]:
    """Namen der Pläne, die diese Phase erben (für "Diese Änderung betrifft N Pläne")."""
    return list(db.scalars(
        select(Plan.name).join(InheritLink, InheritLink.plan_id == Plan.id)
        .where(InheritLink.source_phase_id == phase_id, InheritLink.active.is_(True), Plan.deleted_at.is_(None))
        .order_by(Plan.name)
    ))


# ─── Objekte ────────────────────────────────────────────────────────────────

def marker_dict(m: Marker) -> dict:
    return {
        "id": m.id, "phase_id": m.phase_id, "extra_phase_ids": list(m.extra_phase_ids or []),
        "layer_id": m.layer_id,
        "orbat_node_id": m.orbat_node_id, "orbat_strength": m.orbat_strength, "sidc": m.sidc,
        "world_x": m.world_x, "world_y": m.world_y, "rotation_degrees": m.rotation_degrees,
        "icon_rotation": m.icon_rotation, "scale": m.scale,
        "unit_text": m.unit_text, "ai_text": m.ai_text, "channel": m.channel,
        "locked": m.locked, "timestamp_visible": m.timestamp_visible,
        "linked_group_id": m.linked_group_id, "point_index": m.point_index,
        "line_color": m.line_color, "line_width": m.line_width, "tint": m.tint or "", "area": m.area, "extras": dict(m.extras or {}),
    }


def stroke_dict(s: Stroke) -> dict:
    return {
        "id": s.id, "phase_id": s.phase_id, "layer_id": s.layer_id, "kind": s.kind,
        "channel": s.channel, "points": s.points, "color": s.color, "width": s.width,
        "extra_phase_ids": list(s.extra_phase_ids or []),
        "closed": bool(s.closed), "name": s.name or "", "sidc": s.sidc or "", "ai_text": s.ai_text or "",
        "fill": s.fill is not False,
        "fill_pattern": s.fill_pattern or "diag", "fill_strength": s.fill_strength or 25,
    }


def annotation_dict(a: Annotation) -> dict:
    return {
        "id": a.id, "phase_id": a.phase_id, "extra_phase_ids": list(a.extra_phase_ids or []),
        "world_x": a.world_x, "world_y": a.world_y,
        "text": a.text, "width": a.width, "height": a.height,
        "scale_fixed": a.scale_fixed, "ref_zoom": a.ref_zoom, "area": a.area, "color": a.color or "",
    }


def image_dict(i: PlanImage) -> dict:
    return {
        "id": i.id, "phase_id": i.phase_id, "filename": i.filename,
        "content_type": i.content_type, "byte_size": i.byte_size,
        "natural_w": i.natural_w, "natural_h": i.natural_h, "caption": i.caption, "note": i.note,
    }


def placement_dict(p: ImagePlacement) -> dict:
    return {
        "id": p.id, "image_id": p.image_id, "phase_id": p.phase_id,
        "world_x": p.world_x, "world_y": p.world_y, "map_width": p.map_width,
        "scale_fixed": p.scale_fixed, "ref_zoom": p.ref_zoom,
        "extra_phase_ids": list(p.extra_phase_ids or []),
    }


_KINDS = (
    ("markers", Marker, marker_dict),
    ("strokes", Stroke, stroke_dict),
    ("annotations", Annotation, annotation_dict),
    ("images", PlanImage, image_dict),
    ("image_placements", ImagePlacement, placement_dict),
)


def guest_label(obj) -> str | None:
    g = getattr(obj, "guest_name", None)
    return f"{g} (Gast)" if g else None


def _with_authors(db: Session, pairs: list[tuple[object, dict]]) -> None:
    uids = {o.created_by for o, _ in pairs if o.created_by}
    names = {u.id: u.label for u in db.scalars(select(User).where(User.id.in_(uids)))} if uids else {}
    for o, d in pairs:
        d["author"] = names.get(o.created_by or "") or guest_label(o)


def objects_in(db: Session, plan_id: str, phase_ids: set[str]) -> dict[str, list]:
    """Alle Objekte eines Plans, die in einer dieser Phasen liegen (Zusatzphasen zählen mit;
    nicht sichtbare Zusatzphasen werden nicht verraten)."""
    out: dict[str, list] = {}
    for key, model, to_dict in _KINDS:
        rows = []
        for o in db.scalars(select(model).where(model.plan_id == plan_id)):
            extras = [x for x in (getattr(o, "extra_phase_ids", None) or []) if x in phase_ids]
            if o.phase_id not in phase_ids and not extras:
                continue
            d = to_dict(o)
            if "extra_phase_ids" in d:
                d["extra_phase_ids"] = extras
            rows.append((o, d))
        out[key] = rows
    return out


def snapshot(db: Session, plan: Plan, read: set[str] | frozenset[str], *,
             only_phases: set[str] | None = None, authors: bool = True) -> dict:
    """Alles, was mit diesen Leserechten sichtbar ist. ``only_phases`` schränkt die eigenen Phasen
    ein (öffentlicher Link). Geerbtes trägt ``inherited`` = Ebene, unter der es erscheint."""
    phases = [p for p in phases_of(db, plan.id) if p.plane in read]
    if only_phases is not None:
        phases = [p for p in phases if p.id in only_phases]
    own = objects_in(db, plan.id, {p.id for p in phases})

    for link, phase, _source in links_into(db, plan.id):
        layer = inherited_layer(phase.plane)
        if layer not in read:
            continue
        for key, rows in objects_in(db, phase.plan_id, {phase.id}).items():
            for _o, d in rows:
                d["inherited"] = layer
                d["phase_id"] = phase.id
            own[key] = own[key] + rows

    # Ein platziertes Bild braucht seinen Bild-Datensatz, auch wenn dessen Phase nicht sichtbar ist
    have = {o.id for o, _ in own["images"]}
    for placement, d in own["image_placements"]:
        if placement.image_id in have:
            continue
        img = db.get(PlanImage, placement.image_id)
        if img is not None:
            extra = image_dict(img)
            extra["phase_id"] = d["phase_id"]
            if "inherited" in d:
                extra["inherited"] = d["inherited"]
            own["images"].append((img, extra))
            have.add(img.id)

    if authors:
        for rows in own.values():
            _with_authors(db, rows)
    out = {key: [d for _o, d in rows] for key, rows in own.items()}
    if "mb" not in read:
        out["markers"].extend(released_markers(db, plan.id))
    out["phases"] = [phase_out(p) for p in phases]
    return out


def released_markers(db: Session, plan_id: str) -> list[dict]:
    """Für Spieler freigegebene Feind-Marker: liegen auf Missionsbau- oder Zeus-Phasen und sind mit
    einem ORBAT-Knoten mit ``rel_visible`` verknüpft. Sie erscheinen in den Spieler-Phasen, deren
    Zeitraum sich überschneidet; der Typ wird ggf. auf ein generisches Feindsymbol reduziert."""
    phases = phases_of(db, plan_id)
    hidden = {p.id: p for p in phases if p.plane in ("mb", "zeus")}
    players = [p for p in phases if p.plane == "player"]
    if not hidden or not players:
        return []
    out: list[dict] = []
    for m in db.scalars(select(Marker).where(Marker.plan_id == plan_id, Marker.orbat_node_id.is_not(None))):
        src = hidden.get(m.phase_id)
        if src is None:
            continue
        n = db.get(OrbatNode, m.orbat_node_id)
        if n is None or not n.rel_visible:
            continue
        into = [p.id for p in players if overlaps(p, src)]
        if not into:
            continue
        d = marker_dict(m)
        d.update(
            sidc=sidc_with_status(m.sidc if n.rel_show_type else GENERIC_HOSTILE_SIDC, n.status),
            phase_id=into[0], extra_phase_ids=into[1:],
            unit_text="", ai_text="", channel="", extras={},
            locked=True, orbat_node_id=None, released=True, area=None,
        )
        out.append(d)
    return out


def visible_phase_ids(db: Session, plan: Plan, read, *, only_phases: set[str] | None = None) -> set[str]:
    """Eigene (ggf. eingeschränkte) und geerbte Phasen, deren Inhalt mit diesen Rechten sichtbar ist."""
    own = {p.id for p in phases_of(db, plan.id) if p.plane in read}
    if only_phases is not None:
        own &= only_phases
    return own | {phase.id for _l, phase, _p in links_into(db, plan.id) if inherited_layer(phase.plane) in read}


def visible_image(db: Session, plan: Plan, image: PlanImage, read, *, only_phases: set[str] | None = None) -> bool:
    """Darf dieses Bild mit diesen Rechten über diesen Plan abgerufen werden?"""
    ids = visible_phase_ids(db, plan, read, only_phases=only_phases)
    if image.phase_id in ids:
        return True
    return any(
        pl.phase_id in ids or ids.intersection(pl.extra_phase_ids or [])
        for pl in db.scalars(select(ImagePlacement).where(ImagePlacement.image_id == image.id))
    )


# ─── Kopieren (Klonen, Phase kopieren, Archiv, gelöschter Ursprung) ────────

def layer_map(db: Session, source_plan: str, target_plan: str) -> dict[str, str]:
    """Taktische Ebenen per Name zuordnen."""
    target = {ly.name: ly.id for ly in db.scalars(select(Layer).where(Layer.plan_id == target_plan))}
    return {
        ly.id: target[ly.name]
        for ly in db.scalars(select(Layer).where(Layer.plan_id == source_plan))
        if ly.name in target
    }


def copy_objects(db: Session, src: Phase, dst: Phase, user_id: str | None, layers: dict[str, str],
                 *, images: dict[str, str] | None = None, groups: dict[int, int] | None = None,
                 phase_map: dict[str, str] | None = None) -> dict[str, int]:
    """Alle Objekte der Phase ``src`` nach ``dst`` kopieren (auch in einen anderen Plan).
    ``images``/``groups``/``phase_map`` über mehrere Aufrufe teilen, um einen ganzen Plan zu kopieren."""
    same_plan = src.plan_id == dst.plan_id
    images = {} if images is None else images
    n = {"markers": 0, "strokes": 0, "annotations": 0, "images": 0}

    # Ketten-Gruppen neu nummerieren (sonst verschmelzen Ketten im Zielplan)
    top = int(db.scalar(select(func.coalesce(func.max(Marker.linked_group_id), 0)).where(Marker.plan_id == dst.plan_id)))
    groups = {} if groups is None else groups
    phase_map = phase_map or {}

    def extras(obj) -> list[str]:
        return [phase_map[x] for x in (obj.extra_phase_ids or []) if x in phase_map]

    for m in db.scalars(select(Marker).where(Marker.plan_id == src.plan_id, Marker.phase_id == src.id)):
        d = marker_dict(m)
        d.pop("id")
        d.update(phase_id=dst.id, extra_phase_ids=extras(m), layer_id=layers.get(m.layer_id or ""))
        if not same_plan and m.orbat_node_id:
            node = db.get(OrbatNode, m.orbat_node_id)
            if node is not None and db.get(PlanOrbat, (dst.plan_id, node.orbat_id)) is None:
                db.add(PlanOrbat(plan_id=dst.plan_id, orbat_id=node.orbat_id, added_by=user_id))
                db.flush()
        g = m.linked_group_id
        if g is not None and g >= 0:
            groups.setdefault(g, top + 1 + len(groups))
            d["linked_group_id"] = groups[g]
        db.add(Marker(plan_id=dst.plan_id, created_by=user_id, **d))
        n["markers"] += 1

    for s in db.scalars(select(Stroke).where(Stroke.plan_id == src.plan_id, Stroke.phase_id == src.id)):
        d = stroke_dict(s)
        d.pop("id")
        d.update(phase_id=dst.id, extra_phase_ids=extras(s), layer_id=layers.get(s.layer_id or ""))
        db.add(Stroke(plan_id=dst.plan_id, created_by=user_id, **d))
        n["strokes"] += 1

    for a in db.scalars(select(Annotation).where(Annotation.plan_id == src.plan_id, Annotation.phase_id == src.id)):
        d = annotation_dict(a)
        d.pop("id")
        d.update(phase_id=dst.id, extra_phase_ids=extras(a))
        db.add(Annotation(plan_id=dst.plan_id, created_by=user_id, updated_by=user_id, **d))
        n["annotations"] += 1

    def image_in_target(image_id: str) -> str | None:
        if same_plan:
            return image_id
        if image_id not in images:
            img = db.get(PlanImage, image_id)
            if img is None:
                return None
            copy = PlanImage(
                plan_id=dst.plan_id, phase_id=dst.id, created_by=user_id, updated_by=user_id,
                filename=img.filename, content_type=img.content_type, byte_size=img.byte_size,
                natural_w=img.natural_w, natural_h=img.natural_h, caption=img.caption, note=img.note, data=img.data,
            )
            db.add(copy)
            db.flush()
            images[image_id] = copy.id
        return images[image_id]

    if not same_plan:
        for img in db.scalars(select(PlanImage).where(PlanImage.plan_id == src.plan_id, PlanImage.phase_id == src.id)):
            image_in_target(img.id)
    for pl in db.scalars(select(ImagePlacement).where(
        ImagePlacement.plan_id == src.plan_id, ImagePlacement.phase_id == src.id
    )):
        nid = image_in_target(pl.image_id)
        if nid is None:
            continue
        db.add(ImagePlacement(
            plan_id=dst.plan_id, image_id=nid, phase_id=dst.id, created_by=user_id, updated_by=user_id,
            world_x=pl.world_x, world_y=pl.world_y, map_width=pl.map_width,
            scale_fixed=pl.scale_fixed, ref_zoom=pl.ref_zoom,
        ))
        n["images"] += 1
    return n


def delete_phase_content(db: Session, phase_ids: list[str]) -> list[str]:
    """Phasen samt Objekten endgültig entfernen. Gibt die IDs der gelöschten Notizen zurück
    (für den Verweis-Index der Projekte)."""
    if not phase_ids:
        return []
    ann_ids = list(db.scalars(select(Annotation.id).where(Annotation.phase_id.in_(phase_ids))))
    img_ids = list(db.scalars(select(PlanImage.id).where(PlanImage.phase_id.in_(phase_ids))))
    db.execute(sa_delete(ImagePlacement).where(ImagePlacement.phase_id.in_(phase_ids)))
    if img_ids:
        db.execute(sa_delete(ImagePlacement).where(ImagePlacement.image_id.in_(img_ids)))
    for model in (PlanImage, Marker, Stroke, Annotation):
        db.execute(sa_delete(model).where(model.phase_id.in_(phase_ids)))
    db.execute(sa_delete(InheritLink).where(InheritLink.source_phase_id.in_(phase_ids)))
    db.execute(sa_delete(Phase).where(Phase.id.in_(phase_ids)))
    return ann_ids


def materialize(db: Session, link: InheritLink) -> Phase | None:
    """Geerbten Inhalt als feste Kopie in den erbenden Plan übernehmen."""
    src = db.get(Phase, link.source_phase_id)
    if src is None or src.deleted_at is not None:
        return None
    plane = "global" if src.plane in ("planning", "global") else src.plane
    start, end = span(src)
    dst = Phase(
        plan_id=link.plan_id, name=src.name, plane=plane, start_at=start, end_at=end, notes=src.notes,
        ordering=next_ordering(db, link.plan_id), copy_of=link.id,
    )
    db.add(dst)
    db.flush()
    copy_objects(db, src, dst, link.created_by, layer_map(db, src.plan_id, link.plan_id))
    return dst


def detach_heirs(db: Session, phase_ids: list[str]) -> set[str]:
    """Bevor Quell-Phasen endgültig verschwinden: jeder erbende Plan bekommt eine feste Kopie,
    die Vererbung wird aufgelöst. Ruhende (archivierte) Verknüpfungen haben ihre Kopie schon.
    Gibt die betroffenen Pläne zurück."""
    touched: set[str] = set()
    if not phase_ids:
        return touched
    for link in list(db.scalars(select(InheritLink).where(InheritLink.source_phase_id.in_(phase_ids)))):
        src = db.get(Phase, link.source_phase_id)
        if src is not None and link.plan_id != src.plan_id:
            if link.active:
                was_deleted, src.deleted_at = src.deleted_at, None  # auch aus dem Papierkorb kopieren
                materialize(db, link)
                src.deleted_at = was_deleted
            touched.add(link.plan_id)
        db.delete(link)
    db.flush()
    return touched


def archive(db: Session, plan: Plan, user_id: str) -> None:
    """Archivieren = Stand einfrieren: Geerbtes wird als Kopie übernommen, die Verknüpfungen ruhen."""
    for link in list(db.scalars(select(InheritLink).where(InheritLink.plan_id == plan.id, InheritLink.active.is_(True)))):
        materialize(db, link)
        link.active = False
    plan.archived_at = now()
    plan.archived_by = user_id


def unarchive(db: Session, plan: Plan, *, relink: bool) -> None:
    """``relink`` stellt die Vererbung wieder her (Kopien weg), sonst bleibt der Archivstand."""
    links = list(db.scalars(select(InheritLink).where(InheritLink.plan_id == plan.id)))
    for link in links:
        if link.active:
            continue
        src = db.get(Phase, link.source_phase_id)
        if relink and src is not None:
            copies = list(db.scalars(select(Phase.id).where(Phase.plan_id == plan.id, Phase.copy_of == link.id)))
            delete_phase_content(db, copies)
            link.active = True
        else:
            db.delete(link)
    plan.archived_at = None
    plan.archived_by = None
