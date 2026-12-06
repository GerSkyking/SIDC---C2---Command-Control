"""FastAPI-Dependencies: aktueller User, Adminzwang, Plan-Level-Prüfung."""
from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Path, Request, Response, status
from sqlalchemy.orm import Session

from .db import get_db
from .models import ApiToken, Plan, User
from .permissions import effective_level, rank
from .security import IMP_COOKIE, SESSION_COOKIE, needs_renewal, read_imp, read_session_aged, set_session_cookie
from .ratelimit import hit_limit
from .tokens import SCOPE_MAPS_READ, resolve_token

DbDep = Annotated[Session, Depends(get_db)]


_IMP_BLOCKED = ("/auth/me", "/api/tokens")  # Profil/Einstellungen/Konto löschen, API-Tokens


def get_current_user(request: Request, response: Response, db: DbDep) -> User:
    token = request.cookies.get(SESSION_COOKIE)
    sess = read_session_aged(token) if token else None
    user = db.get(User, sess[0]) if sess else None
    if user is None or not user.is_active or sess[1] != (user.session_epoch or 0):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Nicht angemeldet")
    # Impersonate: ein echter Admin sieht die App als dieser Nutzer. Sensible Konto-Aktionen des Nutzers bleiben gesperrt,
    # und das Audit-Log vermerkt den Admin (``audit.record`` liest ``request.state.impersonator``).
    imp = read_imp(request.cookies.get(IMP_COOKIE))
    if imp is not None and imp[0] != user.id:
        request.state.impersonator = imp[0]
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path.startswith(_IMP_BLOCKED):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Im Modus „Als Benutzer anzeigen“ nicht erlaubt")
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


def require_permission(perm: str):
    """Zentrale Prüfung einer funktionalen Berechtigung (permissions.ALL_PERMISSIONS). Deny by default."""
    from .permissions import ALL_PERMISSIONS, has_permission

    assert perm in ALL_PERMISSIONS, perm

    def _dep(user: CurrentUser, db: DbDep) -> User:
        if not has_permission(db, user, perm):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung")
        return user

    return _dep


def require_project_access(request: Request, user: CurrentUser, db: DbDep) -> User:
    """projects.access hart erzwungen: Rolle (Missionsplanung/Real Admin) oder — nur für das Projekt in der URL —
    Projekt-Missionsplaner (``is_builder`` am Mitglied). Reine Projektmitglieder (viewer/editor) kommen nicht mehr durch."""
    from .permissions import has_permission, permissions_in_project

    if has_permission(db, user, "projects.access"):
        return user
    pid = request.path_params.get("pid")
    if pid and "projects.access" in permissions_in_project(db, user, pid):
        return user
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Keine Berechtigung")


def require_admin(user: CurrentUser, db: DbDep) -> User:
    return require_permission("admin.permissions")(user, db)


AdminUser = Annotated[User, Depends(require_admin)]
LogsUser = Annotated[User, Depends(require_permission("admin.logs"))]
StorageUser = Annotated[User, Depends(require_permission("admin.storage"))]
SettingsUser = Annotated[User, Depends(require_permission("admin.settings"))]


def require_staff(user: CurrentUser, db: DbDep) -> User:
    """Admin oder Techniker (Speicher, Einstellungen, Nutzerliste lesen)."""
    from .permissions import is_staff

    if not is_staff(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin- oder Techniker-Rechte erforderlich")
    return user


def require_map_manager(user: CurrentUser, db: DbDep) -> User:
    """Karten verwalten: Admin oder das Recht „Karten verwalten“ (Techniker allein nicht)."""
    from .permissions import effective_map_manager

    if not effective_map_manager(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Recht „Karten verwalten“ erforderlich")
    return user


def require_local_admin(user: CurrentUser, db: DbDep) -> User:
    """Rechte vergeben darf nur ein lokaler Admin (bei OIDC kommen Rechte aus der Anmeldung)."""
    from .permissions import is_local_admin

    if not is_local_admin(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur ein lokaler Admin darf Rechte vergeben")
    return user


StaffUser = Annotated[User, Depends(require_staff)]
MapManager = Annotated[User, Depends(require_map_manager)]
LocalAdmin = Annotated[User, Depends(require_local_admin)]


def load_plan(plan_id: Annotated[str, Path()], db: DbDep) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None or plan.deleted_at is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Plan nicht gefunden")
    return plan


def require_plan_level(min_level: str):
    def _dep(plan: Annotated[Plan, Depends(load_plan)], user: CurrentUser, db: DbDep) -> Plan:
        level = effective_level(db, user, plan)
        if rank(level) < rank(min_level):
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Recht '{min_level}' erforderlich")
        return plan

    return _dep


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
