"""Projektinhalte, die in einem Plan platziert sind (Rechte v2, Abschnitt 9).

Platziert ist ein Inhalt, wenn eine Notiz auf der Karte seinen Code ({{doc|task|note|img:…}})
enthält. Wer diese Notiz sehen darf, darf den Inhalt lesen, auch ohne Zugriff auf das Projekt.
Zwei Bedingungen halten das eng: die Notiz hat ein Missionsplaner oder Admin angelegt, und das
Ziel gehört zum Projekt des Plans.
"""
from __future__ import annotations

import base64

from sqlalchemy.orm import Session

from ..models import Annotation, Plan, PlanImage, ProjectDoc, ProjectNote, ProjectTask, User
from ..rights import is_manager
from . import refs, scene

TYPES = ("doc", "task", "note", "img")
_MODELS = {"doc": ProjectDoc, "task": ProjectTask, "note": ProjectNote, "img": PlanImage}


def _target(db: Session, plan: Plan, typ: str, tid: str):
    obj = db.get(_MODELS[typ], tid)
    if obj is None or obj.project_id != plan.project_id or (typ == "doc" and obj.kind != "doc"):
        return None
    return obj


def _label(typ: str, obj) -> str:
    if typ == "doc":
        return obj.name
    if typ == "task":
        return obj.title
    if typ == "note":
        return (obj.text or "").strip().split("\n")[0][:80]
    return obj.caption or obj.filename


def visible(db: Session, plan: Plan, read, only_phases: set[str] | None = None) -> dict[tuple[str, str], object]:
    """Alle (Typ, ID) → Zielobjekt, die über die sichtbaren Notizen dieses Plans erreichbar sind."""
    if not plan.project_id:
        return {}
    snap = scene.snapshot(db, plan, read, only_phases=only_phases, authors=False)
    out: dict[tuple[str, str], object] = {}
    managers: dict[str, bool] = {}
    for d in snap.get("annotations", []):
        note = db.get(Annotation, d["id"])
        if note is None or not note.created_by:
            continue
        if note.created_by not in managers:
            managers[note.created_by] = is_manager(db.get(User, note.created_by))
        if not managers[note.created_by]:
            continue
        for typ, tid in refs.extract(note.text or ""):
            obj = _target(db, plan, typ, tid) if typ in TYPES else None
            if obj is not None:
                out[(typ, tid)] = obj
    # Bilder, die in einem platzierten Dokument stehen, gehören zum Dokument
    for (typ, _tid), obj in list(out.items()):
        if typ != "doc":
            continue
        for sub, sid in refs.extract(obj.content or ""):
            img = _target(db, plan, sub, sid) if sub == "img" else None
            if img is not None:
                out[(sub, sid)] = img
    return out


def listing(db: Session, plan: Plan, read, only_phases: set[str] | None = None) -> list[dict]:
    return [{"type": typ, "id": tid, "label": _label(typ, obj)}
            for (typ, tid), obj in visible(db, plan, read, only_phases).items()]


def item(db: Session, plan: Plan, typ: str, tid: str, read,
         only_phases: set[str] | None = None) -> dict | None:
    obj = visible(db, plan, read, only_phases).get((typ, tid))
    if obj is None:
        return None
    out = {"type": typ, "id": tid, "label": _label(typ, obj), "text": "", "image": ""}
    if typ == "doc":
        out["text"] = obj.content or ""
    elif typ == "task":
        out["text"] = obj.description or ""
    elif typ == "note":
        out["text"] = obj.text or ""
    else:
        out["image"] = f"data:{obj.content_type};base64,{base64.b64encode(obj.data).decode('ascii')}"
        out["text"] = obj.note or ""
    return out
