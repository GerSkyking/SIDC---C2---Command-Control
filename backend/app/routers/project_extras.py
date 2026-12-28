"""Projekte: Meilensteine, Datei-Kommentare und Datei-Versionen."""
from __future__ import annotations

import logging
from datetime import date

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..deps import CurrentUser, DbDep
from ..models import (
    DocComment,
    ProjectDoc,
    ProjectDocVersion,
    ProjectMilestone,
    User,
    now,
)
from ..rights import rank
from ..schemas import CommentIn
from ..services import doc_versions as versions_svc
from ..services import mentions as mentions_svc
from ..services import notify
from ..services import refs as refs_svc
from ..services import timeline as timeline_svc
from .projects import (
    _MAX_COMMENTS,
    _act,
    _audit,
    _ctx,
    _doc_out,
    _get_doc,
    _iso,
    _labels,
)

log = logging.getLogger("sidc.projects")
router = APIRouter(prefix="/projects", tags=["projects"])

_MAX_MILESTONES = 200
def _notify_doc_mentions(db, pid: str, doc: ProjectDoc, actor: User, mentions: list[dict], text: str) -> None:
    """Opt-in-Benachrichtigung `doc_mention`: Erwähnte mit Projektzugriff."""
    try:
        rec = mentions_svc.mention_recipients(db, pid, mentions, exclude=actor.id)
        notify.send(db, rec, "doc_mention", actor=actor, title=doc.name, text=text, project_id=pid, plan_id=doc.id)
        db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()
        log.exception("Datei-Erwähnung: Benachrichtigung fehlgeschlagen")


# ─── Meilensteine ──────────────────────────────────────────────────────────

class MilestoneIn(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    due_date: date | None = None


class MilestonePatchIn(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    due_date: date | None = None  # nur wirksam, wenn im Body enthalten (null = Termin entfernen)
    done: bool | None = None
    ordering: int | None = Field(default=None, ge=0, le=100000)


def _milestone_out(m: ProjectMilestone) -> dict:
    return {"id": m.id, "title": m.title, "due_date": m.due_date.isoformat() if m.due_date else None,
            "done": bool(m.done), "ordering": m.ordering}


def _get_milestone(db, pid: str, mid: str) -> ProjectMilestone:
    m = db.get(ProjectMilestone, mid)
    if m is None or m.project_id != pid:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meilenstein nicht gefunden")
    return m


@router.get("/{pid}/milestones")
def list_milestones(pid: str, user: CurrentUser, db: DbDep) -> list[dict]:
    """Nach ``ordering``, bei Gleichstand nach Termin (ohne Termin zuletzt)."""
    _ctx(db, user, pid)
    rows = list(db.scalars(select(ProjectMilestone).where(ProjectMilestone.project_id == pid)))
    rows.sort(key=lambda m: (m.ordering, m.due_date is None, m.due_date or date.max, m.title.lower()))
    return [_milestone_out(m) for m in rows]


@router.post("/{pid}/milestones", status_code=status.HTTP_201_CREATED)
def create_milestone(pid: str, body: MilestoneIn, user: CurrentUser, db: DbDep) -> dict:
    _ctx(db, user, pid, "editor", write=True)
    title = body.title.strip()
    if not title:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Titel fehlt")
    if db.scalar(select(func.count(ProjectMilestone.id)).where(ProjectMilestone.project_id == pid)) >= _MAX_MILESTONES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Zu viele Meilensteine")
    nxt = db.scalar(select(func.coalesce(func.max(ProjectMilestone.ordering), -1)).where(
        ProjectMilestone.project_id == pid))
    m = ProjectMilestone(project_id=pid, title=title, due_date=body.due_date, ordering=int(nxt) + 1)
    db.add(m)
    db.commit()
    return _milestone_out(m)


@router.patch("/{pid}/milestones/{mid}")
def patch_milestone(pid: str, mid: str, body: MilestonePatchIn, user: CurrentUser, db: DbDep) -> dict:
    _ctx(db, user, pid, "editor", write=True)
    m = _get_milestone(db, pid, mid)
    if body.title is not None:
        if not body.title.strip():
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Titel fehlt")
        m.title = body.title.strip()
    if "due_date" in body.model_fields_set:
        m.due_date = body.due_date
    if body.done is not None:
        m.done = body.done
    if body.ordering is not None:
        m.ordering = body.ordering
    db.commit()
    return _milestone_out(m)


@router.delete("/{pid}/milestones/{mid}")
def delete_milestone(pid: str, mid: str, user: CurrentUser, db: DbDep) -> dict:
    _ctx(db, user, pid, "editor", write=True)
    db.delete(_get_milestone(db, pid, mid))
    db.commit()
    return {"ok": True}


# ─── Dokument-Kommentare ───────────────────────────────────────────────────

def _get_text_doc(db, user: User, pid: str, doc_id: str) -> ProjectDoc:
    """Datei mit Missionsbau-Prüfung (404 für Nicht-Missionsbauer); Ordner haben weder Kommentare noch Versionen."""
    d = _get_doc(db, user, pid, doc_id)
    if d.kind != "doc":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Nur für Dateien, nicht für Ordner")
    return d


def _dcomment_out(c: DocComment, labels: dict[str, str], user: User, role: str) -> dict:
    return {
        "id": c.id, "doc_id": c.doc_id, "user_id": c.user_id, "user_label": labels.get(c.user_id or "", None),
        "text": c.text, "mentions": c.mentions or [], "created_at": _iso(c.created_at), "edited_at": _iso(c.edited_at),
        "can_edit": c.user_id == user.id, "can_delete": c.user_id == user.id or rank(role) >= rank("owner"),
    }


def _dcomments_out(db, cs: list[DocComment], user: User, role: str) -> list[dict]:
    labels = _labels(db, [c.user_id for c in cs])
    return [_dcomment_out(c, labels, user, role) for c in cs]


def _get_dcomment(db, pid: str, doc_id: str, cid: str) -> DocComment:
    c = db.get(DocComment, cid)
    if c is None or c.project_id != pid or c.doc_id != doc_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Kommentar nicht gefunden")
    return c


@router.get("/{pid}/docs/{doc_id}/comments")
def list_doc_comments(pid: str, doc_id: str, user: CurrentUser, db: DbDep) -> list[dict]:
    _, role = _ctx(db, user, pid)
    _get_text_doc(db, user, pid, doc_id)
    cs = list(db.scalars(select(DocComment).where(DocComment.doc_id == doc_id).order_by(DocComment.created_at)))
    return _dcomments_out(db, cs, user, role)


@router.post("/{pid}/docs/{doc_id}/comments", status_code=status.HTTP_201_CREATED)
def create_doc_comment(pid: str, doc_id: str, body: CommentIn, user: CurrentUser, db: DbDep) -> dict:
    _, role = _ctx(db, user, pid, "viewer", write=True)  # auch Betrachter dürfen kommentieren
    doc = _get_text_doc(db, user, pid, doc_id)
    text = body.text.strip()
    if not text:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Text fehlt")
    if db.scalar(select(func.count(DocComment.id)).where(DocComment.doc_id == doc_id)) >= _MAX_COMMENTS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Zu viele Kommentare")
    c = DocComment(project_id=pid, doc_id=doc_id, user_id=user.id, text=text,
                   mentions=mentions_svc.resolve_mentions(db, text, pid))
    db.add(c)
    db.commit()
    out = _dcomments_out(db, [c], user, role)[0]
    _notify_doc_mentions(db, pid, doc, user, c.mentions or [], text)
    return out


@router.patch("/{pid}/docs/{doc_id}/comments/{cid}")
def patch_doc_comment(pid: str, doc_id: str, cid: str, body: CommentIn, user: CurrentUser, db: DbDep) -> dict:
    _, role = _ctx(db, user, pid, "viewer", write=True)
    doc = _get_text_doc(db, user, pid, doc_id)
    c = _get_dcomment(db, pid, doc_id, cid)
    if c.user_id != user.id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur eigene Kommentare bearbeitbar")
    text = body.text.strip()
    if not text:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Text fehlt")
    added: list[dict] = []
    if text != c.text:
        old = {(m["type"], m["id"]) for m in (c.mentions or [])}
        c.text = text
        c.mentions = mentions_svc.resolve_mentions(db, text, pid)
        c.edited_at = now()
        added = [m for m in c.mentions if (m["type"], m["id"]) not in old]  # nur neu Erwähnte
    db.commit()
    out = _dcomments_out(db, [c], user, role)[0]
    if added:
        _notify_doc_mentions(db, pid, doc, user, added, text)
    return out


@router.delete("/{pid}/docs/{doc_id}/comments/{cid}")
def delete_doc_comment(pid: str, doc_id: str, cid: str, user: CurrentUser, db: DbDep) -> dict:
    _, role = _ctx(db, user, pid, "viewer", write=True)
    _get_text_doc(db, user, pid, doc_id)
    c = _get_dcomment(db, pid, doc_id, cid)
    if c.user_id != user.id and rank(role) < rank("owner"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur eigene Kommentare löschbar")
    db.delete(c)
    db.commit()
    return {"ok": True}


# ─── Dokument-Versionen ────────────────────────────────────────────────────

def _version_out(v: ProjectDocVersion, labels: dict[str, str], content: bool = False) -> dict:
    out = {"id": v.id, "doc_id": v.doc_id, "name": v.name, "saved_by": v.saved_by,
           "saved_by_label": labels.get(v.saved_by or "", None), "created_at": _iso(v.created_at),
           "byte_size": len((v.content or "").encode("utf-8"))}
    if content:
        out["content"] = v.content
    return out


def _get_version(db, doc_id: str, vid: str) -> ProjectDocVersion:
    v = db.get(ProjectDocVersion, vid)
    if v is None or v.doc_id != doc_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Version nicht gefunden")
    return v


@router.get("/{pid}/docs/{doc_id}/versions")
def list_doc_versions(pid: str, doc_id: str, user: CurrentUser, db: DbDep) -> list[dict]:
    """Gesicherte frühere Stände (ohne Inhalt), neueste zuerst."""
    _ctx(db, user, pid)
    _get_text_doc(db, user, pid, doc_id)
    vs = list(db.scalars(select(ProjectDocVersion).where(ProjectDocVersion.doc_id == doc_id)
                         .order_by(ProjectDocVersion.created_at.desc())))
    labels = _labels(db, [v.saved_by for v in vs])
    return [_version_out(v, labels) for v in vs]


@router.get("/{pid}/docs/{doc_id}/versions/{vid}")
def get_doc_version(pid: str, doc_id: str, vid: str, user: CurrentUser, db: DbDep) -> dict:
    _ctx(db, user, pid)
    _get_text_doc(db, user, pid, doc_id)
    v = _get_version(db, doc_id, vid)
    return _version_out(v, _labels(db, [v.saved_by]), content=True)


@router.post("/{pid}/docs/{doc_id}/versions/{vid}/restore")
def restore_doc_version(pid: str, doc_id: str, vid: str, request: Request, user: CurrentUser, db: DbDep) -> dict:
    """Setzt den Inhalt der Datei auf die Version zurück; der aktuelle Stand wird vorher als Version gesichert.
    Der Dateiname bleibt unverändert. Antwort wie ``GET …/docs/{id}``."""
    _ctx(db, user, pid, "editor", write=True)
    d = _get_text_doc(db, user, pid, doc_id)
    v = _get_version(db, doc_id, vid)
    if d.content != v.content:
        versions_svc.snapshot(db, d, d.name, d.content, user.id, force=True)
        d.content = v.content
        d.byte_size = len(v.content.encode("utf-8"))
        d.updated_by = user.id
        d.updated_at = now()
        _act(db, user, pid, "doc.update", "doc", d.id, d.name)
        refs_svc.rebuild(db, pid, "doc", d.id, d.content)
        timeline_svc.rebuild(db, d)
        db.commit()
        _audit(db, request, user, "project.doc.restore", "project_doc", d.id, project_id=pid, version=vid)
    return _doc_out(d, _labels(db, [user.id]), content=True)
