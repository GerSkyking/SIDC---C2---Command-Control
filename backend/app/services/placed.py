"""Projektinhalte, die in einem Plan platziert sind (Rechte v2, Abschnitt 9).

Platziert ist ein Inhalt, wenn eine Notiz auf der Karte seinen Code ({{doc|task|note|img:…}})
enthält **und** ein Missionsplaner oder Admin ihn dort eingetragen hat. Letzteres hält
``Annotation.placed`` fest; das Feld schreibt nur der Server. Wer die Notiz sehen darf, darf den
Inhalt lesen, auch ohne Zugriff auf das Projekt und auch in erbenden Plänen.

``PlacedCopy`` hält den Inhalt als feste Kopie je Plan: beim Archivieren und bevor ein Projekt
endgültig gelöscht wird. Gibt es eine Kopie, gilt sie; sonst wird der aktuelle Stand gelesen.
"""
from __future__ import annotations

import base64
import re
from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy import delete as sa_delete
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Annotation, PlacedCopy, Plan, PlanImage, ProjectDoc, ProjectNote, ProjectTask
from . import refs, scene

TYPES = ("doc", "task", "note", "img")
_MODELS = {"doc": ProjectDoc, "task": ProjectTask, "note": ProjectNote, "img": PlanImage}
Key = tuple[str, str]
# Bilder stehen in Dokumenten auch als Adresse des Projektbilds
_IMG_URL = re.compile(r"!\[[^\]\n]*\]\(/plans/[0-9a-f]{32}/images/([0-9a-f]{32})/raw\)")


@dataclass
class Item:
    label: str
    text: str
    content_type: str = ""
    data: bytes | None = None
    project_id: str | None = None  # nur beim aktuellen Stand


def codes(text: str | None) -> list[Key]:
    return [(t, i) for t, i in refs.extract(text or "") if t in TYPES]


def allowed(text: str | None, before: Annotation | None = None) -> list[str]:
    """``placed`` nach dem Speichern durch einen Planer/Admin: was schon freigegeben war, und was
    diese Person gerade eingetragen hat. Ein Code, den vorher jemand anderes ohne Recht
    hineingeschrieben hat, wird durch bloßes Speichern nicht freigegeben."""
    old = set(before.placed or []) if before is not None else set()
    foreign = {f"{t}:{i}" for t, i in codes(before.text)} - old if before is not None else set()
    return [k for k in (f"{t}:{i}" for t, i in codes(text)) if k not in foreign]


def keys_of(note: Annotation) -> list[Key]:
    ok = set(note.placed or [])
    return [(t, i) for t, i in codes(note.text) if f"{t}:{i}" in ok]


def _live(db: Session, typ: str, tid: str) -> Item | None:
    obj = db.get(_MODELS[typ], tid)
    if obj is None or not obj.project_id or (typ == "doc" and obj.kind != "doc"):
        return None
    pid = obj.project_id
    if typ == "doc":
        return Item(obj.name, obj.content or "", project_id=pid)
    if typ == "task":
        return Item(obj.title, obj.description or "", project_id=pid)
    if typ == "note":
        text = obj.text or ""
        return Item(text.strip().split("\n")[0][:80], text, project_id=pid)
    return Item(obj.caption or obj.filename, obj.note or "", obj.content_type, obj.data, pid)


def _copy_of(db: Session, plan_id: str, key: Key) -> PlacedCopy | None:
    return db.scalar(select(PlacedCopy).where(
        PlacedCopy.plan_id == plan_id, PlacedCopy.type == key[0], PlacedCopy.target_id == key[1]))


def _resolve(db: Session, plan_id: str, key: Key) -> Item | None:
    c = _copy_of(db, plan_id, key)
    if c is not None:
        return Item(c.label, c.text, c.content_type, c.data)
    return _live(db, *key)


def _doc_images(db: Session, plan_id: str, item: Item) -> dict[Key, Item]:
    """Bilder, die in einem platzierten Dokument stehen, gehören zum Dokument."""
    out: dict[Key, Item] = {}
    ids = [i for t, i in codes(item.text) if t == "img"] + _IMG_URL.findall(item.text)
    for key in dict.fromkeys(("img", i) for i in ids):
        img = _resolve(db, plan_id, key)
        if img is not None and (img.project_id is None or item.project_id is None or img.project_id == item.project_id):
            out[key] = img
    return out


def visible(db: Session, plan: Plan, read, only_phases: set[str] | None = None) -> dict[Key, Item]:
    """Alles, was über die sichtbaren Notizen dieses Plans (auch geerbte) erreichbar ist."""
    snap = scene.snapshot(db, plan, read, only_phases=only_phases, authors=False)
    out: dict[Key, Item] = {}
    for d in snap.get("annotations", []):
        note = db.get(Annotation, d["id"])
        if note is None or not note.placed:
            continue
        for key in keys_of(note):
            item = None if key in out else _resolve(db, note.plan_id, key)
            if item is None:
                continue
            out[key] = item
            if key[0] == "doc":
                for k, img in _doc_images(db, note.plan_id, item).items():
                    out.setdefault(k, img)
    return out


def listing(db: Session, plan: Plan, read, only_phases: set[str] | None = None) -> list[dict]:
    return [{"type": typ, "id": tid, "label": it.label}
            for (typ, tid), it in visible(db, plan, read, only_phases).items()]


def item(db: Session, plan: Plan, typ: str, tid: str, read,
         only_phases: set[str] | None = None) -> dict | None:
    it = visible(db, plan, read, only_phases).get((typ, tid))
    if it is None:
        return None
    image = ""
    if it.data is not None:
        image = f"data:{it.content_type};base64,{base64.b64encode(it.data).decode('ascii')}"
    return {"type": typ, "id": tid, "label": it.label, "text": it.text, "image": image}


# ─── Feste Kopien ───────────────────────────────────────────────────────────

def _notes(db: Session, plan_id: str | None = None) -> list[Annotation]:
    q = select(Annotation).where(Annotation.text.like("%{{%"))
    if plan_id is not None:
        q = q.where(Annotation.plan_id == plan_id)
    return [a for a in db.scalars(q) if a.placed]


def _store(db: Session, plan_id: str, key: Key, it: Item) -> None:
    if _copy_of(db, plan_id, key) is None:
        db.add(PlacedCopy(plan_id=plan_id, type=key[0], target_id=key[1], label=(it.label or "")[:300],
                          text=it.text, content_type=it.content_type, data=it.data))
        db.flush()


def freeze(db: Session, plan_id: str, project_id: str | None = None) -> None:
    """Platzierte Inhalte eines Plans festschreiben (mit ``project_id`` nur die dieses Projekts)."""
    for note in _notes(db, plan_id):
        for key in keys_of(note):
            it = _resolve(db, plan_id, key)
            if it is None or (project_id is not None and it.project_id != project_id):
                continue
            if key[0] == "doc":
                for k, img in _doc_images(db, plan_id, it).items():
                    _store(db, plan_id, k, img)
            _store(db, plan_id, key, it)


def thaw(db: Session, plan_id: str, keys: Iterable[Key] | None = None) -> None:
    """Kopien fallen lassen, deren Original es noch gibt: ab dann gilt wieder der aktuelle Stand."""
    wanted = None if keys is None else set(keys)
    for c in list(db.scalars(select(PlacedCopy).where(PlacedCopy.plan_id == plan_id))):
        key = (c.type, c.target_id)
        if (wanted is None or key in wanted) and _live(db, *key) is not None:
            db.delete(c)
    db.flush()


def carry(db: Session, source_plan: str, target_plan: str, note: Annotation) -> None:
    """Eine Notiz wurde in einen anderen Plan kopiert: ihre festen Kopien gehen mit."""
    if source_plan == target_plan:
        return
    for key in keys_of(note):
        c = _copy_of(db, source_plan, key)
        if c is None:
            continue
        it = Item(c.label, c.text, c.content_type, c.data)
        for k, img in _doc_images(db, source_plan, it).items():
            _store(db, target_plan, k, img)
        _store(db, target_plan, key, it)


def drop_copies(db: Session, plan_id: str) -> None:
    db.execute(sa_delete(PlacedCopy).where(PlacedCopy.plan_id == plan_id))


def plans_showing(db: Session, project_id: str) -> set[str]:
    """Pläne, in denen Inhalte dieses Projekts platziert sind."""
    out: set[str] = set()
    for note in _notes(db):
        if note.plan_id in out:
            continue
        for key in keys_of(note):
            it = _live(db, *key)
            if it is not None and it.project_id == project_id:
                out.add(note.plan_id)
                break
    return out
