"""Briefing (OPORD) je Plan. Der Server speichert nur Bausteine; die Automatik-Bausteine füllt
die Oberfläche aus dem Snapshot, der ohnehin nur zeigt, was die lesende Person sehen darf."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field

from .. import audit
from ..config import get_settings
from ..deps import CurrentUser, DbDep, PlanContext, PlanCtx
from ..models import Briefing, User, now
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
