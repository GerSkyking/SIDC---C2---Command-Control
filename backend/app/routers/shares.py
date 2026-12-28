"""Öffentliche Links: erstellen, sperren, „Meine Links“. Was ein Link darf, entscheidet
rights.link_access bei jedem Aufruf neu (nie mehr als die Person, die ihn erstellt hat)."""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit
from ..deps import CurrentUser, DbDep, PlanCtx, PlanContext, require_open
from ..models import Phase, Plan, PublicShare, User, now
from ..ratelimit import hit_limit
from ..rights import ALWAYS_READ, LINK_LAYERS, Access, link_access, released_of
from ..services import scene

router = APIRouter(prefix="/plans/{plan_id}/shares", tags=["shares"])
mine_router = APIRouter(prefix="/shares", tags=["shares"])

DEFAULT_DAYS = 7


class ShareIn(BaseModel):
    label: str | None = Field(default=None, max_length=128)
    layers: list[str] | None = None
    phase_ids: list[str] | None = Field(default=None, max_length=256)
    all_phases: bool | None = None
    can_write: bool | None = None  # ohne write_layers: in allen gewählten Ebenen, in denen man selbst schreibt
    write_layers: list[str] | None = None
    until_archive: bool | None = None
    expires_days: int | None = Field(default=None, ge=0, le=3650)  # 0 = kein Ablauf


class SharePhaseIn(BaseModel):
    phase_id: str


# ─── Zustand eines Links (auch für public.py) ──────────────────────────────

def _label(db: Session, uid: str | None) -> str:
    u = db.get(User, uid) if uid else None
    return u.label if u else ""


def write_layers_of(share: PublicShare) -> list[str]:
    if share.write_layers is not None:
        return list(share.write_layers)
    return list(share.layers or []) if share.can_write else []


def share_phases(db: Session, share: PublicShare, access: Access) -> set[str]:
    """Phasen, die der Link gerade zeigt."""
    chosen = set(share.phase_ids or [])
    return {
        p.id for p in scene.phases_of(db, share.plan_id)
        if p.plane in access.read and (share.all_phases or p.plane in ALWAYS_READ or p.id in chosen)
    }


def share_state(db: Session, share: PublicShare) -> tuple[str, str, Access]:
    """``(Zustand, wer, Rechte)``. Zustand: active, revoked, expired, deleted, archived,
    unreleased, no_access (Ersteller darf nicht mehr) oder phases_gone."""
    none = Access()
    plan = db.get(Plan, share.plan_id)
    if plan is None:
        return "revoked", "", none
    if share.revoked:
        return "revoked", "", none
    if share.expires_at is not None and scene.utc(share.expires_at) <= now():
        return "expired", "", none
    if plan.deleted_at is not None:
        return "deleted", _label(db, plan.deleted_by), none
    if plan.archived_at is not None:
        return "archived", _label(db, plan.archived_by), none
    creator = db.get(User, share.created_by) if share.created_by else None
    if not set(share.layers or []) & released_of(plan):
        return "unreleased", "", none
    access = link_access(creator, plan, list(share.layers or []), write_layers_of(share))
    if not access:
        return "no_access", "", none
    if not share.all_phases and not share_phases(db, share, access) & set(share.phase_ids or []):
        return "phases_gone", "", none
    return "active", "", access


def share_out(db: Session, s: PublicShare) -> dict:
    state, by, _ = share_state(db, s)
    return {
        "token": s.token, "plan_id": s.plan_id, "label": s.label, "layers": list(s.layers or []),
        "phase_ids": list(s.phase_ids or []), "all_phases": bool(s.all_phases), "can_write": bool(s.can_write), "write_layers": write_layers_of(s),
        "until_archive": bool(s.until_archive), "state": state, "state_by": by, "created_by": s.created_by,
        "creator": _label(db, s.created_by),
        "created_at": scene.utc(s.created_at).isoformat(),
        "expires_at": scene.utc(s.expires_at).isoformat() if s.expires_at else None,
    }


def _require_link_right(ctx: PlanContext) -> None:
    if not ctx.access.can_link:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung für öffentliche Links")


def _own_share(db: Session, ctx: PlanContext, user: User, token: str) -> PublicShare:
    s = db.get(PublicShare, token)
    if s is None or s.plan_id != ctx.plan.id or (s.created_by != user.id and not ctx.access.manage):
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return s


def _apply(db: Session, ctx: PlanContext, s: PublicShare, body: ShareIn) -> None:
    require_open(ctx.plan)
    if body.label is not None:
        s.label = body.label.strip()
    if body.layers is not None:
        layers = [x for x in LINK_LAYERS if x in body.layers]
        if not layers or not set(layers) <= ctx.access.read:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ebenen wählen, die du selbst sehen darfst")
        s.layers = layers
    if body.phase_ids is not None:
        ok = set(db.scalars(select(Phase.id).where(
            Phase.plan_id == ctx.plan.id, Phase.deleted_at.is_(None), Phase.plane.in_(s.layers or [])
        )))
        s.phase_ids = [x for x in body.phase_ids if x in ok]
    if body.all_phases is not None:
        s.all_phases = body.all_phases
    # Schreiben je Ebene: nie in einer Ebene, in der man selbst nicht schreiben darf
    if body.write_layers is not None:
        if not set(body.write_layers) <= set(s.layers or []) & ctx.access.write:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "Schreiben nur in Ebenen, in denen du selbst schreiben darfst")
        s.write_layers = [x for x in LINK_LAYERS if x in body.write_layers]
    elif body.can_write is not None:
        s.write_layers = [x for x in (s.layers or []) if x in ctx.access.write] if body.can_write else []
        if body.can_write and not s.write_layers:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "In diesen Ebenen darfst du selbst nicht schreiben")
    elif body.layers is not None and s.write_layers is not None:
        s.write_layers = [x for x in s.write_layers if x in s.layers]
    s.can_write = bool(write_layers_of(s)) if s.write_layers is not None else bool(s.can_write)
    if body.until_archive is not None:
        s.until_archive = body.until_archive
    if body.expires_days is not None:
        s.expires_at = now() + timedelta(days=body.expires_days) if body.expires_days else None
    if not s.layers:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Keine Ebene gewählt")
    if not s.all_phases and not s.phase_ids:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Keine Phase gewählt")


@router.get("")
def list_shares(ctx: PlanCtx, user: CurrentUser, db: DbDep) -> list[dict]:
    _require_link_right(ctx)
    q = select(PublicShare).where(PublicShare.plan_id == ctx.plan.id, PublicShare.revoked.is_(False))
    if not ctx.access.manage:
        q = q.where(PublicShare.created_by == user.id)
    return [share_out(db, s) for s in db.scalars(q.order_by(PublicShare.created_at.desc()))]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_share(body: ShareIn, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    _require_link_right(ctx)
    # 20 Links / 10 Min. je Person – bremst Massen-Erstellung, stört den Normalbetrieb nicht
    if not hit_limit(f"share-create:{user.id}", 20, 600):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Links erstellt, kurz warten")
    s = PublicShare(token=secrets.token_urlsafe(24), plan_id=ctx.plan.id, created_by=user.id, layers=[],
                    phase_ids=[], all_phases=False, can_write=False, until_archive=False, revoked=False,
                    label="")
    if body.layers is None:
        body.layers = ["player"]
    if body.expires_days is None:
        body.expires_days = 0 if body.until_archive else DEFAULT_DAYS
    _apply(db, ctx, s, body)
    db.add(s)
    db.commit()
    audit.record(db, "plan.share.create", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, link=s.token[:8], layers=s.layers, write=write_layers_of(s))
    return share_out(db, s)


@router.patch("/{token}")
def patch_share(token: str, body: ShareIn, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    _require_link_right(ctx)
    s = _own_share(db, ctx, user, token)
    _apply(db, ctx, s, body)
    db.commit()
    audit.record(db, "plan.share.update", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, link=s.token[:8])
    return share_out(db, s)


@router.post("/{token}/phases")
def add_share_phase(token: str, body: SharePhaseIn, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    """Antwort „ja“ auf: neue Phase dem zuletzt erstellten Link hinzufügen?"""
    _require_link_right(ctx)
    s = _own_share(db, ctx, user, token)
    _apply(db, ctx, s, ShareIn(phase_ids=[*(s.phase_ids or []), body.phase_id]))
    db.commit()
    return share_out(db, s)


@router.delete("/{token}")
def revoke_share(token: str, request: Request, ctx: PlanCtx, user: CurrentUser, db: DbDep) -> dict:
    s = _own_share(db, ctx, user, token)
    s.revoked = True
    db.commit()
    audit.record(db, "plan.share.revoke", user_id=user.id, target_type="plan", target_id=ctx.plan.id,
                 request=request, link=s.token[:8])
    return {"ok": True}


# ─── Meine Links (Dashboard) ───────────────────────────────────────────────

@mine_router.get("/mine")
def my_links(user: CurrentUser, db: DbDep) -> list[dict]:
    out = []
    rows = db.scalars(select(PublicShare).where(
        PublicShare.created_by == user.id, PublicShare.revoked.is_(False)
    ).order_by(PublicShare.created_at.desc()))
    for s in rows:
        plan = db.get(Plan, s.plan_id)
        if plan is not None:
            out.append({**share_out(db, s), "plan_name": plan.name})
    return out


@mine_router.delete("/{token}")
def revoke_my_link(token: str, request: Request, user: CurrentUser, db: DbDep) -> dict:
    """Sperren geht immer – auch wenn der Plan inzwischen weg oder nicht mehr sichtbar ist."""
    s = db.get(PublicShare, token)
    if s is None or s.created_by != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    s.revoked = True
    db.commit()
    audit.record(db, "plan.share.revoke", user_id=user.id, target_type="plan", target_id=s.plan_id,
                 request=request, link=s.token[:8])
    return {"ok": True}
