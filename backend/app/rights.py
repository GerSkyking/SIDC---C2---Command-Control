"""Das Rechtesystem. Alle Regeln stehen oben als Tabellen; wer sie ändern will, ändert die
Tabellen. REST, WebSocket, Snapshot und öffentliche Links fragen ausschließlich dieses Modul.

Begriffe
- Rolle    : was eine Person ist (``hq``, ``mb`` …). Zuweisungen haben eine Quelle (manuell/OIDC).
- Ebene    : ``player``, ``mb``, ``zeus``, ``planning`` und ``global`` (feste Kopien von
             "Missionsplanung Global"). Jede Phase gehört zu genau einer Ebene.
- Freigabe : ein Plan wird pro Rollenfamilie freigegeben (``player``, ``mb``, ``zeus``).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import get_settings
from .models import Group, GroupMember, Plan, ProjectMember, RoleGrant, User

# ─── Rollen ─────────────────────────────────────────────────────────────────

ROLES = ("hq", "mb", "mb_lead", "zeus", "zeus_lead", "planner", "admin", "technician", "local_admin")
# Unterrollen enthalten ihre Grundrolle
IMPLIES: dict[str, tuple[str, ...]] = {
    "mb_lead": ("mb",),
    "zeus_lead": ("zeus",),
    # Der Local-Admin hat alle Rollen (``expand`` geht nur eine Stufe, deshalb alle ausgeschrieben)
    "local_admin": ("hq", "mb", "mb_lead", "zeus", "zeus_lead", "planner", "admin", "technician"),
}
OIDC_ROLES = ("hq", "mb", "zeus", "technician")  # nur diese darf der OIDC-Abgleich vergeben

MANAGERS = {"planner", "admin"}  # "Missionsplaner und Admin"

# Wer darf welche Rolle vergeben
GRANTABLE: dict[str, tuple[str, ...]] = {
    "planner": ("hq",),
    "admin": ("hq", "mb", "mb_lead", "zeus", "zeus_lead", "planner", "technician"),
    "local_admin": ("hq", "mb", "mb_lead", "zeus", "zeus_lead", "planner", "technician", "admin"),
}

# ─── Ebenen ─────────────────────────────────────────────────────────────────

LAYERS = ("player", "mb", "zeus", "planning", "global")
PHASE_LAYERS = ("player", "mb", "zeus", "planning")  # in diesen legt man Phasen an
RELEASES = ("player", "mb", "zeus")

_ALL_RW = dict.fromkeys(LAYERS, "rw")

# Diese Ebenen liest jeder, der den Plan (oder einen Link darauf) öffnen darf
ALWAYS_READ = ("global", "planning")

# Rolle -> Ebene -> "r" | "rw"   (Rollen addieren sich)
LAYER_RIGHTS: dict[str, dict[str, str]] = {
    "player": {"player": "r"},
    "hq": {"player": "rw"},
    "mb": {"player": "r", "mb": "rw"},
    "mb_lead": {"player": "r", "mb": "rw"},
    "zeus": {"player": "r", "mb": "r", "zeus": "rw"},
    "zeus_lead": {"player": "r", "mb": "r", "zeus": "rw"},
    "planner": _ALL_RW,
    "admin": _ALL_RW,
}

PHASE_CREATE: dict[str, tuple[str, ...]] = {
    "hq": ("player",),
    "mb_lead": ("mb",),
    "zeus_lead": ("zeus",),
    "planner": PHASE_LAYERS,
    "admin": PHASE_LAYERS,
}

LINK_ROLES = {"hq", "mb_lead", "zeus_lead", "planner", "admin"}
LINK_LAYERS = RELEASES

# Wer eine Führung hat, darf den Plan für genau seine Rollenfamilie freigeben (Planer, Admin, Ersteller für alle)
RELEASE_BY = {"hq": "player", "mb_lead": "mb", "zeus_lead": "zeus"}

# Welche Freigabe braucht eine Rolle, damit der Plan für sie geöffnet ist
RELEASE_FOR = {
    "player": "player", "hq": "player",
    "mb": "mb", "mb_lead": "mb",
    "zeus": "zeus", "zeus_lead": "zeus",
}

# Ansicht -> (benötigte Rolle, Ebenen, die sie zeigt)
VIEWS: dict[str, tuple[str, tuple[str, ...]]] = {
    "player": ("player", ("global", "planning", "player")),
    "mb": ("mb", ("global", "planning", "mb")),
    "zeus": ("zeus", ("global", "planning", "zeus", "mb", "player")),
    "planning": ("planner", ("global", "planning", "player", "mb", "zeus")),
}


# Briefings (OPORD): wer liest, wer schreibt. "player" hat jeder, der den Plan öffnen darf.
BRIEFINGS: dict[str, dict[str, tuple[str, ...]]] = {
    "opord": {"read": ("player",), "write": ("hq", "planner", "admin")},
    "mb": {"read": ("mb", "zeus", "planner", "admin"), "write": ("mb_lead", "planner", "admin")},
    "zeus": {"read": ("zeus", "planner", "admin"), "write": ("zeus_lead", "planner", "admin")},
}


# ─── Globale Rechte ─────────────────────────────────────────────────────────

def expand(roles: set[str]) -> set[str]:
    out = set(roles)
    for r in roles:
        out.update(IMPLIES.get(r, ()))
    return out


def roles_of(user: User | None) -> set[str]:
    """Alle globalen Rollen (inklusive Grundrollen). Jeder angemeldete Nutzer ist "player"."""
    if user is None or not getattr(user, "is_active", False):
        return set()
    return expand({g.role for g in user.grants}) | {"player"}


def has_role(user: User | None, *roles: str) -> bool:
    return bool(roles_of(user) & set(roles))


def can_use_api(user: User | None) -> bool:
    """API-Schlüssel: alle außer reinen Spielern (Rechte v2, Abschnitt 7)."""
    return bool(roles_of(user) - {"player"})


def is_manager(user: User | None) -> bool:
    """Missionsplaner oder Admin: Pläne, Freigaben, Papierkorb, ORBAT, Vorlagen, Projekte."""
    return has_role(user, *MANAGERS)


def is_admin(user: User | None) -> bool:
    return has_role(user, "admin")


def is_local_admin(user: User | None) -> bool:
    return has_role(user, "local_admin")


def can_manage_settings(user: User | None) -> bool:
    """Einstellungen und Karten: Admin und Techniker."""
    return has_role(user, "admin", "technician")


def grantable_roles(actor: User | None) -> set[str]:
    out: set[str] = set()
    for r in roles_of(actor):
        out.update(GRANTABLE.get(r, ()))
    return out


def default_create_roles() -> set[str]:
    raw = get_settings().create_plan_roles or ""
    return {p.strip() for p in raw.split(",") if p.strip()}


def can_create_plans(user: User | None) -> bool:
    """Standard aus der Rolle ODER von Hand gesetzt; eins von beidem reicht."""
    if user is None or not user.is_active:
        return False
    return bool(user.can_create_plans) or bool(roles_of(user) & default_create_roles())


# ─── Rechte im Plan ─────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Access:
    """Was eine Person (oder ein Link) in einem Plan darf."""

    roles: frozenset[str] = frozenset()
    read: frozenset[str] = frozenset()
    write: frozenset[str] = frozenset()
    phase_create: frozenset[str] = frozenset()
    manage: bool = False          # Missionsplaner/Admin
    owner: bool = False           # manage oder Ersteller: umbenennen, Missionsbeginn, Papierkorb
    can_link: bool = False
    release: frozenset[str] = frozenset()  # Rollenfamilien, für die man freigeben darf
    views: tuple[str, ...] = field(default_factory=tuple)

    def __bool__(self) -> bool:
        return bool(self.read)

    def out(self) -> dict:
        return {
            "roles": sorted(self.roles), "read": sorted(self.read), "write": sorted(self.write),
            "phase_create": sorted(self.phase_create), "manage": self.manage, "owner": self.owner,
            "can_link": self.can_link, "release": sorted(self.release), "views": list(self.views),
        }


NO_ACCESS = Access()


def released_of(plan: Plan) -> set[str]:
    return {r for r in (plan.released or []) if r in RELEASES}


def access_for(user: User | None, plan: Plan) -> Access:
    mine = roles_of(user)
    if not mine:
        return NO_ACCESS
    manage = bool(mine & MANAGERS)
    creator = plan.created_by == user.id
    if manage:
        roles = (mine & (MANAGERS | {"hq", "mb", "mb_lead", "zeus", "zeus_lead"})) | {"player"}
        if creator:
            roles = roles | {"hq"}
    elif plan.archived_at is not None:
        return NO_ACCESS  # Archiv sehen nur Planer und Admin
    else:
        released = released_of(plan)
        if creator:  # der Ersteller ist HQ seines Plans und kommt immer hinein
            mine = mine | {"hq"}
            released = released | {"player"} | {RELEASE_FOR[r] for r in mine if r in RELEASE_FOR}
        roles = {r for r in mine if RELEASE_FOR.get(r) in released}
        if not roles:
            return NO_ACCESS

    read: set[str] = set()
    write: set[str] = set()
    for r in roles:
        for layer, right in LAYER_RIGHTS.get(r, {}).items():
            read.add(layer)
            if "w" in right:
                write.add(layer)
    read.update(ALWAYS_READ)
    if plan.archived_at is not None:
        write = set()
    create: set[str] = set()
    for r in roles:
        create.update(PHASE_CREATE.get(r, ()))
    create &= write
    if manage:
        views = tuple(VIEWS)
    else:
        views = tuple(v for v, (need, _layers) in VIEWS.items() if need == "player" or need in roles)
    return Access(
        roles=frozenset(roles), read=frozenset(read), write=frozenset(write),
        phase_create=frozenset(create), manage=manage, owner=manage or creator,
        can_link=bool(roles & LINK_ROLES), views=views,
        release=frozenset(RELEASES) if manage or creator else frozenset(RELEASE_BY[r] for r in roles if r in RELEASE_BY),
    )


def link_access(creator: User | None, plan: Plan, layers: list[str], can_write: bool) -> Access:
    """Rechte eines öffentlichen Links: nie mehr, als die Person, die ihn erstellt hat, JETZT darf."""
    own = access_for(creator, plan)
    if not own.can_link:
        return NO_ACCESS
    wanted = {x for x in (layers or []) if x in LINK_LAYERS}
    read = wanted & own.read & released_of(plan)  # ohne Freigabe ruht der Link
    if not read:
        return NO_ACCESS
    write = (read & own.write) if can_write else set()
    return Access(roles=frozenset(), read=frozenset(read | set(ALWAYS_READ)), write=frozenset(write))


def merge(a: Access, b: Access) -> Access:
    """Angemeldet über einen Link: Rollenrechte plus die Rechte des Links."""
    return Access(
        roles=a.roles | b.roles, read=a.read | b.read, write=a.write | b.write,
        phase_create=a.phase_create, manage=a.manage, owner=a.owner, can_link=a.can_link, views=a.views,
        release=a.release,
    )


_RANK = {"viewer": 0, "editor": 1, "owner": 2}


def rank(level: str | None) -> int:
    return _RANK.get(level or "", -1)


def level_of(user: User | None, plan: Plan) -> str | None:
    """Grobe Stufe für Listen und ältere Aufrufer: owner > editor > viewer > None."""
    a = access_for(user, plan)
    if not a:
        return None
    return "owner" if a.owner else "editor" if a.write else "viewer"


# ─── Projekte ───────────────────────────────────────────────────────────────

def project_role(db: Session, user: User | None, project_id: str | None) -> str | None:
    """Projekte sehen nur Missionsplaner und Admin, und zwar alle. Wer als Mitglied eingetragen ist,
    hat die eingetragene Rolle (viewer < editor < owner), alle übrigen Planer/Admin sind owner."""
    if not project_id or not is_manager(user):
        return None
    subjects = subjects_of(db, user)
    best: str | None = None
    for m in db.scalars(select(ProjectMember).where(ProjectMember.project_id == project_id)):
        if (m.subject_type, m.subject_id) in subjects and rank(m.role) > rank(best):
            best = m.role
    return best or "owner"


# ─── Gruppen (nur noch Chat) ────────────────────────────────────────────────

def subjects_of(db: Session, user: User) -> list[tuple[str, str]]:
    """Er selbst, seine Gruppen und die Systemgruppe „public“ (für Chat und Projektfreigaben)."""
    out = [("user", user.id)]
    out += [("group", gid) for gid in db.scalars(select(GroupMember.group_id).where(GroupMember.user_id == user.id))]
    for gid in db.scalars(select(Group.id).where(Group.is_system.is_(True))):
        if ("group", gid) not in out:
            out.append(("group", gid))
    return out


def users_with_role(db: Session, *roles: str) -> list[str]:
    """Aktive Nutzer mit einer dieser Rollen (Unterrollen zählen mit)."""
    wanted = set(roles) | {sub for sub, base in IMPLIES.items() if set(base) & set(roles)}
    return list(db.scalars(
        select(User.id).join(RoleGrant, RoleGrant.user_id == User.id)
        .where(User.is_active.is_(True), RoleGrant.role.in_(wanted)).distinct()
    ))


def assign_default_group(db: Session, user_id: str) -> None:
    """Neuen Nutzer der konfigurierten Default-Gruppe zuordnen (falls gesetzt/vorhanden)."""
    name = (get_settings().default_user_group or "").strip()
    if not name:
        return
    g = db.scalar(select(Group).where(Group.name == name))
    if g is None:
        return
    exists = db.scalar(
        select(GroupMember.group_id).where(GroupMember.group_id == g.id, GroupMember.user_id == user_id)
    )
    if not exists:
        db.add(GroupMember(group_id=g.id, user_id=user_id))
