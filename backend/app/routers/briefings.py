"""Briefing (OPORD) je Plan. Der Server speichert nur Bausteine; die Automatik-Bausteine füllt
die Oberfläche aus dem Snapshot, der ohnehin nur zeigt, was die lesende Person sehen darf."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from .. import audit
from ..config import get_settings
from ..deps import CurrentUser, DbDep, PlanContext, PlanCtx
from ..models import Briefing, BriefingTemplate, User, now, uuid_str
from ..rights import BRIEFINGS
from ..services.briefing_templates import AUTO_SOURCES, BLOCK_TYPES, template
from ..services.scene import utc

router = APIRouter(prefix="/plans/{plan_id}/briefings", tags=["briefings"])

_settings = get_settings()


class Block(BaseModel):
    type: Literal["heading", "text", "field", "auto", "image", "page"]
    title: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=20000)
    source: str = Field(default="", max_length=16)
    image_id: str = Field(default="", max_length=32)


class BriefingIn(BaseModel):
    blocks: list[Block] = Field(max_length=200)
    # Stand, auf dem die Änderung beruht (``updated_at``; None = noch nie gespeichert). Fehlt das Feld,
    # wird ohne Prüfung gespeichert.
    expected_updated_at: str | None = None


assert set(BLOCK_TYPES) == set(Block.model_fields["type"].annotation.__args__)


def _may(ctx: PlanContext, kind: str, what: str) -> bool:
    rule = BRIEFINGS.get(kind)
    if rule is None or not set(rule[what]) & ctx.access.roles:
        return False
    return what == "read" or ctx.plan.archived_at is None


def _require(ctx: PlanContext, kind: str, what: str) -> None:
    if not _may(ctx, kind, "read"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Briefing nicht gefunden")
    if what == "write" and not _may(ctx, kind, "write"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Dieses Briefing darfst du nicht bearbeiten")


def _out(db, ctx: PlanContext, kind: str, lang: str) -> dict:
    row = db.get(Briefing, (ctx.plan.id, kind))
    who = db.get(User, row.updated_by) if row and row.updated_by else None
    return {
        "kind": kind,
        "blocks": row.blocks if row else template(kind, lang),
        "saved": row is not None,
        "can_write": _may(ctx, kind, "write"),
        "updated_at": utc(row.updated_at).isoformat() if row else None,
        "updated_by": who.label if who else "",
        "unit": {"name": _settings.unit_name, "url": _settings.unit_url, "logo_url": _settings.unit_logo_url},
    }


@router.get("")
def list_briefings(ctx: PlanCtx) -> list[dict]:
    return [{"kind": k, "can_write": _may(ctx, k, "write")} for k in BRIEFINGS if _may(ctx, k, "read")]


class TemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    blocks: list[Block] = Field(max_length=200)


def _check_sources(blocks: list[dict]) -> None:
    if any(b["type"] == "auto" and b["source"] not in AUTO_SOURCES for b in blocks):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unbekannte Automatik-Quelle")


def _may_change(ctx: PlanContext, user: User, row: BriefingTemplate) -> bool:
    return row.created_by == user.id or ctx.access.manage


def _template_out(db, ctx: PlanContext, user: User, row: BriefingTemplate) -> dict:
    who = db.get(User, row.created_by) if row.created_by else None
    return {
        "id": row.id, "name": row.name, "blocks": row.blocks,
        "created_by": who.label if who else "",
        "updated_at": utc(row.updated_at).isoformat(),
        "can_change": _may_change(ctx, user, row),
    }


# Vorlagen: wer das Briefing schreiben darf, speichert und lädt; ändern/löschen nur eigene (Planer/Admin alle)
@router.get("/{kind}/templates")
def list_templates(kind: str, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> list[dict]:
    _require(ctx, kind, "write")
    rows = db.scalars(select(BriefingTemplate).where(BriefingTemplate.kind == kind).order_by(BriefingTemplate.name))
    return [_template_out(db, ctx, user, r) for r in rows]


@router.post("/{kind}/templates")
def save_template(kind: str, body: TemplateIn, ctx: PlanCtx, user: CurrentUser, db: DbDep,
                  replace: bool = False) -> dict:
    """Unter dem Namen speichern. Vorhandenes wird nur mit ``replace`` überschrieben."""
    _require(ctx, kind, "write")
    name = body.name.strip()
    if not name:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Name fehlt")
    # Bilder gehören zum einzelnen Plan und bleiben deshalb nicht in der Vorlage
    blocks = [{**b.model_dump(), "image_id": ""} for b in body.blocks]
    _check_sources(blocks)
    row = db.scalar(select(BriefingTemplate).where(BriefingTemplate.kind == kind, BriefingTemplate.name == name))
    if row is None:
        row = BriefingTemplate(id=uuid_str(), kind=kind, name=name, created_by=user.id)
        db.add(row)
    elif not _may_change(ctx, user, row):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Den Namen verwendet schon eine fremde Vorlage")
    elif not replace:
        raise HTTPException(status.HTTP_409_CONFLICT, "Vorlage mit diesem Namen gibt es schon")
    row.blocks, row.updated_at = blocks, now()
    db.commit()
    return _template_out(db, ctx, user, row)


@router.delete("/{kind}/templates/{template_id}")
def delete_template(kind: str, template_id: str, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    _require(ctx, kind, "write")
    row = db.get(BriefingTemplate, template_id)
    if row is None or row.kind != kind:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if not _may_change(ctx, user, row):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Fremde Vorlage")
    db.delete(row)
    db.commit()
    return {"ok": True}


@router.get("/{kind}")
def get_briefing(kind: str, ctx: PlanCtx, db: DbDep, lang: str = "de") -> dict:
    _require(ctx, kind, "read")
    return _out(db, ctx, kind, lang)


@router.put("/{kind}")
def put_briefing(kind: str, body: BriefingIn, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    _require(ctx, kind, "write")
    blocks = [b.model_dump(exclude_defaults=False) for b in body.blocks]
    if any(b["type"] == "auto" and b["source"] not in AUTO_SOURCES for b in blocks):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unbekannte Automatik-Quelle")
    row = db.get(Briefing, (ctx.plan.id, kind))
    current = utc(row.updated_at).isoformat() if row else None
    if "expected_updated_at" in body.model_fields_set and current != body.expected_updated_at:
        who = db.get(User, row.updated_by) if row and row.updated_by else None
        raise HTTPException(status.HTTP_409_CONFLICT, {"changed_by": who.label if who else ""})
    if row is None:
        row = Briefing(plan_id=ctx.plan.id, kind=kind)
        db.add(row)
    row.blocks, row.updated_by, row.updated_at = blocks, user.id, now()
    db.commit()
    audit.record(db, "plan.briefing.save", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, kind=kind)
    return _out(db, ctx, kind, "de")


@router.delete("/{kind}")
def reset_briefing(kind: str, ctx: PlanCtx, db: DbDep, lang: str = "de") -> dict:
    """Zurück zur Vorlage."""
    _require(ctx, kind, "write")
    row = db.get(Briefing, (ctx.plan.id, kind))
    if row is not None:
        db.delete(row)
        db.commit()
    return _out(db, ctx, kind, lang)
