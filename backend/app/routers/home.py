"""Daten für die Startseite: zuletzt geöffnet, für mich freigegeben, erhaltene Links und (für
Planer/Admin) lange nicht angesehene Pläne. „Meine Links“ liefert ``shares.mine_router``."""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter
from sqlalchemy import func, select

from ..deps import CurrentUser, DbDep
from ..models import Plan, PlanFolder, Project, PublicShare, RecentOpen, now
from ..rights import access_for, is_manager
from ..services import scene
from .shares import share_state

router = APIRouter(prefix="/home", tags=["home"])

RECENT_LIMIT = 10
STALE_DAYS = 30


@router.get("")
def home(user: CurrentUser, db: DbDep) -> dict:
    plans = list(db.scalars(select(Plan).where(Plan.deleted_at.is_(None), Plan.archived_at.is_(None))))
    access = {p.id: a for p in plans if (a := access_for(user, p))}
    visible = {p.id: p for p in plans if p.id in access}
    projects = {p.id: p.name for p in db.scalars(select(Project).where(Project.deleted_at.is_(None)))}
    folders = {f.id: f.name for f in db.scalars(select(PlanFolder))}

    def item(p: Plan, **extra) -> dict:
        return {
            "plan_id": p.id, "name": p.name, "map_id": p.map_id,
            "project": projects.get(p.project_id or "", ""),
            "folder": folders.get(p.folder_id or "", "") if not p.project_id or p.project_id in projects else "",
            "released": sorted(p.released or []), "updated_at": scene.utc(p.updated_at).isoformat(), **extra,
        }

    opens = list(db.scalars(select(RecentOpen).where(RecentOpen.user_id == user.id).order_by(RecentOpen.at.desc())))
    recent = [
        item(visible[o.plan_id], at=scene.utc(o.at).isoformat())
        for o in opens if not o.share_token and o.plan_id in visible
    ][:RECENT_LIMIT]

    links = []
    for o in (o for o in opens if o.share_token):
        share = db.get(PublicShare, o.share_token)
        plan = db.get(Plan, o.plan_id)
        if share is None or plan is None or share.created_by == user.id:
            continue
        state, by, _access = share_state(db, share)
        links.append({"token": share.token, "label": share.label, "name": plan.name, "state": state, "state_by": by,
                      "at": scene.utc(o.at).isoformat()})

    shared = [
        item(p, roles=sorted(access[p.id].roles - {"player"}) or ["player"])
        for p in visible.values() if p.created_by != user.id and p.released
    ]
    shared.sort(key=lambda x: (x["project"].lower(), x["folder"].lower(), x["name"].lower()))

    stale = []
    if is_manager(user):
        cut = now() - timedelta(days=STALE_DAYS)
        seen = {pid: scene.utc(at) for pid, at in db.execute(
            select(RecentOpen.plan_id, func.max(RecentOpen.at)).group_by(RecentOpen.plan_id))}
        stale = [
            item(p, at=seen[p.id].isoformat() if p.id in seen else None)
            for p in visible.values()
            if (seen.get(p.id) or scene.utc(p.created_at)) < cut
        ]
    return {"recent": recent, "shared": shared, "links": links, "stale": stale}
