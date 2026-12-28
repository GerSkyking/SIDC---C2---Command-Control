"""FastAPI-Dependencies: aktueller User, Adminzwang, Plan-Level-Prüfung."""
from __future__ import annotations

from dataclasses import dataclass

from typing import Annotated

from fastapi import Depends, HTTPException, Path, Request, Response, status
from sqlalchemy.orm import Session

from .db import get_db
from .models import ApiToken, Plan, User
from . import rights
from .security import SESSION_COOKIE, needs_renewal, read_session_aged, set_session_cookie
from .ratelimit import hit_limit
from .tokens import SCOPE_MAPS_READ, resolve_token

DbDep = Annotated[Session, Depends(get_db)]


def get_current_user(request: Request, response: Response, db: DbDep) -> User:
    token = request.cookies.get(SESSION_COOKIE)
    sess = read_session_aged(token) if token else None
    user = db.get(User, sess[0]) if sess else None
    if user is None or not user.is_active or sess[1] != (user.session_epoch or 0):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Nicht angemeldet")
    # Gleitende Sitzung: aktive Nutzer bekommen das Cookie regelmäßig neu ausgestellt.
    if needs_renewal(sess[2]):
        set_session_cookie(request, response, user.id, user.session_epoch or 0)
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


class ClientAuth:
    """Ergebnis der Client-Authentifizierung: Nutzer + (bei Bearer) der verwendete Token."""

    def __init__(self, user: User, token: ApiToken | None):
        self.user = user
        self.token = token

    def has_scope(self, scope: str) -> bool:
        # Cookie-Session (eingeloggter Browser) hat volle Rechte des Nutzers.
        return self.token is None or scope in (self.token.scopes or [])


def get_client_auth(request: Request, response: Response, db: DbDep) -> ClientAuth:
    """Für die Client-API (/api/client/*): ``Authorization: Bearer <token>`` ODER die
    normale Cookie-Session. Alle *anderen* Routen bleiben Cookie-only (``CurrentUser``) —
    ein API-Token kommt dort nie durch."""
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        found = resolve_token(db, header[7:].strip())
        if found is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Ungültiger oder abgelaufener Token")
        return ClientAuth(found[1], found[0])
    return ClientAuth(get_current_user(request, response, db), None)


def require_client_scope(scope: str):
    def _dep(auth: Annotated[ClientAuth, Depends(get_client_auth)]) -> ClientAuth:
        if not auth.has_scope(scope):
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Token-Scope '{scope}' fehlt")
        return auth

    return _dep


def require_admin(user: CurrentUser) -> User:
    if not user.is_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Adminrechte erforderlich")
    return user


AdminUser = Annotated[User, Depends(require_admin)]


def require_staff(user: CurrentUser) -> User:
    """Einstellungen und Karten: Admin oder Techniker."""
    if not rights.can_manage_settings(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin- oder Techniker-Rechte erforderlich")
    return user


def require_local_admin(user: CurrentUser) -> User:
    if not rights.is_local_admin(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur der Local-Admin darf das")
    return user


def require_manager(user: CurrentUser) -> User:
    if not rights.is_manager(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Missionsplaner- oder Admin-Rechte erforderlich")
    return user


StaffUser = Annotated[User, Depends(require_staff)]
MapManager = Annotated[User, Depends(require_staff)]
LocalAdmin = Annotated[User, Depends(require_local_admin)]
ManagerUser = Annotated[User, Depends(require_manager)]


def load_plan(plan_id: Annotated[str, Path()], db: DbDep) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None or plan.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Plan nicht gefunden")
    return plan


_LEVEL_RANK = {None: -1, "viewer": 0, "editor": 1, "owner": 2}


def require_open(plan: Plan) -> None:
    """Im Archiv ändert sich am Plan nichts mehr; erlaubt bleiben Umbenennen, Verschieben und Löschen."""
    if plan.archived_at is not None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Der Plan ist archiviert")


def require_plan_level(min_level: str, *, archived_ok: bool = False):
    def _dep(plan: Annotated[Plan, Depends(load_plan)], user: CurrentUser) -> Plan:
        if _LEVEL_RANK[rights.level_of(user, plan)] < _LEVEL_RANK[min_level]:
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Recht '{min_level}' erforderlich")
        if min_level != "viewer" and not archived_ok:
            require_open(plan)
        return plan

    return _dep


@dataclass(frozen=True)
class PlanContext:
    plan: Plan
    access: rights.Access


def plan_context(plan: Annotated[Plan, Depends(load_plan)], user: CurrentUser) -> PlanContext:
    """Plan samt den Rechten des Anfragenden darin (403, wenn er ihn nicht sehen darf)."""
    access = rights.access_for(user, plan)
    if not access:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Kein Zugriff auf diesen Plan")
    return PlanContext(plan, access)


PlanCtx = Annotated[PlanContext, Depends(plan_context)]


# Pro Token und Minute. Eine Karte scrollend braucht ein paar Dutzend Kacheln; das Limit
# bremst nur Massen-Abruf. Cookie-Sessions (Browser) bleiben unbegrenzt wie bisher.
_TOKEN_MAPS_LIMIT = 6000


def _maps_reader(auth: Annotated[ClientAuth, Depends(require_client_scope(SCOPE_MAPS_READ))]) -> ClientAuth:
    if auth.token is not None and not hit_limit(f"maps:{auth.token.id}", _TOKEN_MAPS_LIMIT, 60):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Anfragen")
    return auth


# Lesezugriff auf Kartendaten: Cookie-Session ODER Bearer-Token mit Scope maps:read.
# Nur an reinen Karten-GET-Routen verwendet (Kacheln, style.json, Zusatzdaten, Kartenliste).
MapsReader = Annotated[ClientAuth, Depends(_maps_reader)]
