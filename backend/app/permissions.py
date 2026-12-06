"""Effektive Rechte: Plan-ACL (User + Gruppen + Systemgruppe "public"), globale Flags, Projekt-Missionsbau.

Rollenmodell (Admin ist reine Verwaltung, kein Missionsbau/Zeus):
- admin        Nutzer anlegen/deaktivieren, Log, Discord-Brücke; sieht/verwaltet die normalen (nicht projektbezogenen) Pläne
- technician   Speicher + Einstellungen (Kataloge, Rechtstexte, Neustart), Nutzer/Rechte nur lesen,
               Gruppen anlegen; Pläne wie Admin. KEINE Kartenverwaltung — dafür can_manage_maps.
- mission_builder / zeus / can_create_plans / can_manage_maps: eigene Flags am Nutzer oder an einer Gruppe
- Projektbezogene Pläne und Projekte sehen nur Mitglieder (bzw. wer per ACL/„public“ Zugriff bekam) — auch Admins nicht.
- Rechte vergeben darf nur ein lokaler Admin (``is_local_admin``); Rechte aus Gruppen/Projekten lassen sich nicht weitergeben.
"""
from __future__ import annotations

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from .models import Group, GroupMember, GroupParent, GroupPermission, OidcIdentity, Plan, PlanACL, ProjectMember, User, UserPermission

LEVELS = ("viewer", "editor", "owner")
_RANK = {name: i for i, name in enumerate(LEVELS)}


def rank(level: str | None) -> int:
    return _RANK.get(level or "", -1)


def subjects_of(db: Session, user: User) -> list[tuple[str, str]]:
    """Alle Träger, über die ein Nutzer Rechte erben kann: er selbst, seine Gruppen und die
    Systemgruppe „public“ (jeder Nutzer gehört implizit dazu)."""
    out = [("user", user.id)]
    # eigene Gruppen samt verschachtelten Elterngruppen (Konto → eigene Gruppe → Systemgruppe)
    out += [("group", gid) for gid in sorted(_closure(db, user)[0])]
    for gid in db.scalars(select(Group.id).where(Group.is_system.is_(True))):
        if ("group", gid) not in out:
            out.append(("group", gid))
    return out


# Altfelder an Nutzer/Gruppe -> Kennung der vordefinierten Rollengruppe. Die Spalten bleiben nur für die
# Migration (0058) und den Rückbau; gelesen wird ausschließlich die Gruppenzugehörigkeit.
FLAG_ROLE = {
    "is_player": "player", "is_hq": "hq", "is_builder_viewer": "builder_viewer", "is_zeus": "zeus",
    "is_mission_builder": "planner", "is_technician": "technician",
}
# Altfelder, die ein Einzelrecht sind (am Konto bzw. an der Gruppe), keine Rollengruppe
FLAG_PERM = {"can_create_plans": "plans.create", "can_manage_maps": "maps.manage"}
ALL_FLAGS = tuple(FLAG_ROLE) + tuple(FLAG_PERM)


def _closure(db: Session, user: User) -> tuple[frozenset[str], frozenset[str], frozenset[str]]:
    """(Gruppen-IDs, Rollenkennungen, Rechte) eines Nutzers: eigene Gruppen, die Gruppe „Admin“ bei Kontorolle
    admin und alles, was darüber verschachtelt ist. Pro Sitzung zwischengespeichert (Änderungen leeren sie)."""
    cache = db.info.setdefault("_perm_cache", {})
    hit = cache.get(user.id)
    if hit is not None:
        return hit
    ids = set(db.scalars(select(GroupMember.group_id).where(GroupMember.user_id == user.id)))
    if user.is_admin:
        gid = db.scalar(select(Group.id).where(Group.system_key == "admin"))
        if gid:
            ids.add(gid)
    parents: dict[str, list[str]] = {}
    for g, p in db.execute(select(GroupParent.group_id, GroupParent.parent_id)):
        parents.setdefault(g, []).append(p)
    todo = list(ids)
    while todo:
        for p in parents.get(todo.pop(), ()):
            if p not in ids:
                ids.add(p)
                todo.append(p)
    keys = frozenset(db.scalars(select(Group.system_key).where(Group.id.in_(ids), Group.system_key.is_not(None)))) if ids else frozenset()
    perms = frozenset(db.scalars(select(GroupPermission.permission).where(GroupPermission.group_id.in_(ids)))) if ids else frozenset()
    perms |= frozenset(db.scalars(select(UserPermission.permission).where(UserPermission.user_id == user.id)))
    out = (frozenset(ids), keys, perms & ALL_PERMISSIONS)
    cache[user.id] = out
    return out


@event.listens_for(Session, "after_flush")
def _drop_perm_cache(session: Session, _ctx) -> None:
    session.info.pop("_perm_cache", None)


def _flag(db: Session, user: User, name: str) -> bool:
    """Gehört der Nutzer (auch über verschachtelte Gruppen) zur vordefinierten Rollengruppe dieses Altfelds?"""
    return FLAG_ROLE[name] in _closure(db, user)[1]


def effective_technician(db: Session, user: User) -> bool:
    """Alle normalen (nicht projektbezogenen) Pläne verwalten — Recht ``plans.manage_all`` (Rolle Techniker)."""
    return PERM_PLANS_MANAGE_ALL in permissions_of(db, user)


def is_staff(db: Session, user: User) -> bool:
    """Verwaltungszugriff (Speicher, Einstellungen, Nutzerliste lesen): irgendein ``admin.*``-Recht oder
    ``plans.manage_all``."""
    perms = permissions_of(db, user)
    return bool(perms & _STAFF_PERMS)


def effective_map_manager(db: Session, user: User) -> bool:
    """Karten verwalten: Recht ``maps.manage`` (Rolle Admin/Kartenverwalter, Real Admin)."""
    return PERM_MAPS_MANAGE in permissions_of(db, user)


def is_local_admin(db: Session, user: User) -> bool:
    """Admin mit lokalem Konto (ohne OIDC-Identität): nur er vergibt Rechte. Bei OIDC kommen Rechte
    aus der Anmeldung."""
    return user.is_admin and db.scalar(select(OidcIdentity.id).where(OidcIdentity.user_id == user.id)) is None


def is_real_admin(db: Session, user: User) -> bool:
    """„The Real Admin“ = lokaler Admin (siehe ``is_local_admin``): Vollzugriff auf alle Pläne, Projekte,
    Phasentypen und die Rechteverwaltung. Ein OIDC-Admin ist nur „Admin“ (reine Verwaltung)."""
    return is_local_admin(db, user)


def project_baseline_role(db: Session, user: User) -> str | None:
    """Grundrolle in JEDEM Projekt, allein über die Gruppenrechte: wer ``projects.access`` hat, sieht alle Projekte
    (auch neu angelegte, ohne Mitgliedereintrag). Mit ``builder_phase.edit`` (Missionsplanung) „editor“, sonst „viewer“
    (z. B. Zeus: Gesamtumfang kennen). Eine Projekt-Mitgliedschaft kann nur darüber hinausgehen, nie darunter."""
    perms = permissions_of(db, user)
    if PERM_PROJECTS not in perms:
        return None
    return "editor" if PERM_BUILDER_EDIT in perms else "viewer"


def project_plan_baseline(db: Session, user: User) -> str | None:
    """Grundstufe in Projektplänen: wer Projekte sieht (``projects.access``) und in irgendeinem Phasentyp bearbeiten darf
    (Missionsplanung, Zeus), arbeitet als „editor“; was er wirklich darf, bestimmt weiter die Rolle je Phasentyp."""
    perms = permissions_of(db, user)
    if PERM_PROJECTS not in perms:
        return None
    return "editor" if perms & {PERM_PLAYER_EDIT, PERM_BUILDER_EDIT, PERM_ZEUS_EDIT} else "viewer"


def project_role(db: Session, user: User, project_id: str | None) -> str | None:
    """Rolle des Users in einem Projekt (viewer < editor < owner). Nur der Real Admin hat Sonderrechte
    (owner in jedem Projekt); Admin/Techniker nicht."""
    if not project_id:
        return None
    if is_real_admin(db, user):
        return "owner"
    subjects = subjects_of(db, user)
    best: str | None = project_baseline_role(db, user)
    for m in db.scalars(select(ProjectMember).where(ProjectMember.project_id == project_id)):
        if (m.subject_type, m.subject_id) in subjects and rank(m.role) > rank(best):
            best = m.role
    return best


def project_builder(db: Session, user: User, project_id: str | None) -> bool:
    """Missionsbau-Recht aus der Projektmitgliedschaft (nur in diesem Projekt)."""
    if not project_id:
        return False
    subjects = subjects_of(db, user)
    return any(
        (m.subject_type, m.subject_id) in subjects
        for m in db.scalars(select(ProjectMember).where(ProjectMember.project_id == project_id, ProjectMember.is_builder.is_(True)))
    )


def effective_level(db: Session, user: User, plan: Plan) -> str | None:
    """Höchstes Recht des Users auf den Plan, oder None wenn kein Zugriff.
    Plan-ACL (inkl. Gruppe „public“) zählt; zusätzlich gilt in Projektplänen die Grundrolle aus den Gruppenrechten
    (``project_plan_baseline``: Missionsplanung und Zeus editor). Eine Projekt-Mitgliedschaft allein öffnet keinen Plan.
    Der Real Admin ist überall owner. Der Techniker verwaltet (Altfunktion, offene Entscheidung) weiter die
    normalen Pläne; ein OIDC-Admin hat KEINE fachlichen Planrechte. Projektbezogene Pläne sonst nur über ACL."""
    if is_real_admin(db, user) or (plan.project_id is None and effective_technician(db, user)):
        return "owner"

    subjects = subjects_of(db, user)

    best: str | None = None
    if plan.project_id:  # Projektpläne: wer das Projekt über die Gruppenrechte sieht, hat mindestens diese Stufe im Plan
        best = project_plan_baseline(db, user)
    rows = db.scalars(select(PlanACL).where(PlanACL.plan_id == plan.id))
    for acl in rows:
        if (acl.subject_type, acl.subject_id) in subjects and rank(acl.level) > rank(best):
            best = acl.level
    return best


CAP_KEYS = ("place", "move", "delete", "draw")


def effective_caps(db: Session, user: User, plan: Plan) -> dict[str, bool]:
    """Marker-/Zeichen-Rechte im Plan: ab „Mitarbeiten“ (editor) alles, „Nur ansehen“ nichts. Was jemand in welcher Phase
    wirklich darf, bestimmt die Rolle (plane_allowed); die früheren Einzelhäkchen der Freigabe gelten nicht mehr."""
    level = effective_level(db, user, plan)
    return dict.fromkeys(CAP_KEYS, level is not None and rank(level) >= rank("editor"))


def can_create_plans(db: Session, user: User) -> bool:
    return PERM_PLANS_CREATE in permissions_of(db, user)


def assign_default_group(db: Session, user_id: str) -> None:
    """Neuen Nutzer der konfigurierten Default-Gruppe zuordnen (falls gesetzt/vorhanden)."""
    from .config import get_settings
    from .models import Group, GroupMember

    name = (get_settings().default_user_group or "").strip()
    if not name:
        return
    g = db.scalar(select(Group).where(Group.name == name))
    if g is None:
        return
    exists = db.scalar(
        select(GroupMember.group_id).where(
            GroupMember.group_id == g.id, GroupMember.user_id == user_id
        )
    )
    if not exists:
        db.add(GroupMember(group_id=g.id, user_id=user_id))


def effective_mission_builder(db: Session, user: User, project_id: str | None = None) -> bool:
    """Globale Missionsbau-Rolle: User-Flag ODER Gruppen-Flag. Die Adminrolle schließt sie NICHT ein.
    Mit ``project_id`` zählt zusätzlich ein Projekt-Missionsbauer (nur für dieses Projekt/seine Pläne)."""
    return PERM_BUILDER_EDIT in permissions_of(db, user) or project_builder(db, user, project_id)


def effective_zeus(db: Session, user: User) -> bool:
    """Zeus-Rolle: User-Flag ODER Gruppen-Flag (Admins/Missionsbauer haben sie nicht automatisch)."""
    return not is_local_admin(db, user) and PERM_ZEUS_EDIT in permissions_of(db, user)


# ─── Zentrale Berechtigungsprüfung (Rollenmodell-Umbau, siehe .local/Userrights.md) ─────────────────────
# Funktionale Rollen (Ebene 1). Zugriff auf konkrete Projekte/Pläne (Ebenen 2/3) bleibt Sache von
# Projekt-Mitgliedschaft und Plan-ACL und wird NICHT hier gewährt: eine Rolle öffnet keine Pläne,
# eine ACL überschreibt keine Rolle.
PERM_PLAYER_VIEW = "player_phase.view"
PERM_PLAYER_EDIT = "player_phase.edit"
PERM_PLAYER_CREATE = "player_phase.create"
PERM_BUILDER_VIEW = "builder_phase.view"
PERM_BUILDER_EDIT = "builder_phase.edit"
PERM_ZEUS_VIEW = "zeus_phase.view"
PERM_ZEUS_EDIT = "zeus_phase.edit"
PERM_OPORD = "opord.generate"
PERM_PROJECTS = "projects.access"
PERM_ORBAT = "orbat.access"
PERM_SHARE_PLAYER = "sharing.player.create"
PERM_SHARE_BUILDER = "sharing.builder.create"
PERM_SHARE_ZEUS = "sharing.zeus.create"
PERM_ADMIN_PERMISSIONS = "admin.permissions"
PERM_ADMIN_LOGS = "admin.logs"
PERM_ADMIN_STORAGE = "admin.storage"
PERM_ADMIN_SETTINGS = "admin.settings"
PERM_PLANS_CREATE = "plans.create"
PERM_PLANS_MANAGE_ALL = "plans.manage_all"
PERM_MAPS_MANAGE = "maps.manage"

ALL_PERMISSIONS: frozenset[str] = frozenset({
    PERM_PLAYER_VIEW, PERM_PLAYER_EDIT, PERM_PLAYER_CREATE, PERM_BUILDER_VIEW, PERM_BUILDER_EDIT,
    PERM_ZEUS_VIEW, PERM_ZEUS_EDIT, PERM_OPORD, PERM_PROJECTS, PERM_ORBAT,
    PERM_SHARE_PLAYER, PERM_SHARE_BUILDER, PERM_SHARE_ZEUS,
    PERM_ADMIN_PERMISSIONS, PERM_ADMIN_LOGS, PERM_ADMIN_STORAGE, PERM_ADMIN_SETTINGS,
    PERM_PLANS_CREATE, PERM_PLANS_MANAGE_ALL, PERM_MAPS_MANAGE,
})
_STAFF_PERMS = frozenset({PERM_ADMIN_PERMISSIONS, PERM_ADMIN_LOGS, PERM_ADMIN_STORAGE, PERM_ADMIN_SETTINGS,
                          PERM_PLANS_MANAGE_ALL})

# Darstellung im Admin-Bereich: (Recht, Bereich, Bezeichnung). Reihenfolge = Anzeige.
CATALOG: tuple[tuple[str, str, str], ...] = (
    (PERM_PLAYER_VIEW, "Spielerphasen", "Ansehen"),
    (PERM_PLAYER_EDIT, "Spielerphasen", "Bearbeiten"),
    (PERM_PLAYER_CREATE, "Spielerphasen", "Anlegen"),
    (PERM_BUILDER_VIEW, "Missionsbauphasen", "Ansehen"),
    (PERM_BUILDER_EDIT, "Missionsbauphasen", "Bearbeiten (Missionsplanung)"),
    (PERM_ZEUS_VIEW, "Zeusphasen", "Ansehen"),
    (PERM_ZEUS_EDIT, "Zeusphasen", "Bearbeiten"),
    (PERM_SHARE_PLAYER, "Freigabelinks", "Für Spieler anlegen"),
    (PERM_SHARE_BUILDER, "Freigabelinks", "Für Missionsbau anlegen"),
    (PERM_SHARE_ZEUS, "Freigabelinks", "Für Zeus anlegen"),
    (PERM_PROJECTS, "Bereiche", "Projekte"),
    (PERM_ORBAT, "Bereiche", "ORBAT"),
    (PERM_OPORD, "Bereiche", "OPORD erzeugen"),
    (PERM_PLANS_CREATE, "Pläne und Karten", "Pläne erstellen"),
    (PERM_PLANS_MANAGE_ALL, "Pläne und Karten", "Pläne verwalten"),
    (PERM_MAPS_MANAGE, "Pläne und Karten", "Karten verwalten"),
    (PERM_ADMIN_PERMISSIONS, "Verwaltung", "Nutzer, Gruppen und Rechte"),
    (PERM_ADMIN_LOGS, "Verwaltung", "Protokoll"),
    (PERM_ADMIN_STORAGE, "Verwaltung", "Speicher"),
    (PERM_ADMIN_SETTINGS, "Verwaltung", "Einstellungen"),
)

# Vordefinierte Rollengruppen (Standardrechte). Beim ersten Start angelegt (``ensure_system_groups``); danach
# gehören die Rechte dem Admin (Verwaltung > Gruppen), „Auf Standard zurücksetzen“ nimmt diese Werte.
# „Real Admin“ (lokaler Admin) ist keine Gruppe: er hat immer ALL_PERMISSIONS (siehe ``permissions_of``).
# Entscheidungen: Missionsplanung ohne player_phase.create (HQ-Recht) und ohne opord.generate, Missionsbau ohne projects.access.
# Spieler: nur lesen (und Zeigen); Phaseninhalte bearbeiten bleibt HQ und Planung vorbehalten.
_PLAYER = frozenset({PERM_PLAYER_VIEW})
_HQ = _PLAYER | {PERM_PLAYER_EDIT, PERM_PLAYER_CREATE, PERM_OPORD, PERM_ORBAT, PERM_SHARE_PLAYER}
SYSTEM_ROLES: dict[str, tuple[str, str, frozenset[str]]] = {
    "player": ("Spieler", "Plan nur ansehen und zeigen; Inhalte bearbeitet das HQ", _PLAYER),
    "hq": ("HQ", "Spielerphasen bearbeiten und anlegen, OPORD erzeugen, ORBAT und Freigabelinks für Spieler",
           _HQ),
    "builder_viewer": ("Missionsbau", "Missionsbauphasen ansehen und bearbeiten",
                       frozenset({PERM_BUILDER_VIEW, PERM_BUILDER_EDIT})),
    "zeus": ("Zeus", "Eigene Zeusphasen bearbeiten; Spieler- und Missionsbauphasen nur ansehen; Projekte (wie Missionsplanung) und ORBAT",
             frozenset({PERM_PLAYER_VIEW, PERM_BUILDER_VIEW, PERM_ZEUS_VIEW, PERM_ZEUS_EDIT, PERM_PROJECTS, PERM_ORBAT})),
    "planner": ("Missionsplanung", "Spieler-, Missionsbau- und Zeusphasen bearbeiten, Projekte, ORBAT, Freigabelinks",
                frozenset({PERM_PLAYER_VIEW, PERM_PLAYER_EDIT, PERM_BUILDER_VIEW, PERM_BUILDER_EDIT,
                           PERM_ZEUS_VIEW, PERM_ZEUS_EDIT, PERM_PROJECTS, PERM_ORBAT, PERM_PLANS_CREATE,
                           PERM_SHARE_PLAYER, PERM_SHARE_BUILDER, PERM_SHARE_ZEUS})),
    "admin": ("Admin", "Nutzer, Gruppen, Rechte, Protokoll, Speicher, Einstellungen, Karten",
              frozenset({PERM_ADMIN_PERMISSIONS, PERM_ADMIN_LOGS, PERM_ADMIN_STORAGE, PERM_ADMIN_SETTINGS, PERM_MAPS_MANAGE})),
    "technician": ("Techniker", "Speicher und Einstellungen, alle normalen Pläne verwalten",
                   frozenset({PERM_ADMIN_STORAGE, PERM_ADMIN_SETTINGS, PERM_PLANS_CREATE, PERM_PLANS_MANAGE_ALL})),
}
# Rückwärtskompatibel: Rolle -> Standardrechte
ROLE_PERMISSIONS: dict[str, frozenset[str]] = {k: v[2] for k, v in SYSTEM_ROLES.items()}


def ensure_system_groups(db: Session) -> None:
    """Vordefinierte Rollengruppen anlegen, falls sie fehlen (idempotent; vorhandene Rechte bleiben unberührt).
    Eine frei angelegte Gruppe mit gleichem Namen wird zu „<Name> (alt)“ umbenannt."""
    changed = False
    for key, (name, desc, perms) in SYSTEM_ROLES.items():
        g = db.scalar(select(Group).where(Group.system_key == key))
        if g is not None:
            continue
        clash = db.scalar(select(Group).where(Group.name == name))
        if clash is not None:
            clash.name = f"{name} (alt)"[:64]
            db.flush()
        g = Group(name=name, description=desc, system_key=key)
        db.add(g)
        db.flush()
        db.add_all(GroupPermission(group_id=g.id, permission=p) for p in sorted(perms))
        changed = True
    if changed:
        db.commit()


def reset_system_group(db: Session, group: Group) -> None:
    """Rechte einer vordefinierten Gruppe auf den Standard zurücksetzen."""
    spec = SYSTEM_ROLES.get(group.system_key or "")
    if spec is None:
        return
    for gp in db.scalars(select(GroupPermission).where(GroupPermission.group_id == group.id)):
        db.delete(gp)
    db.flush()
    db.add_all(GroupPermission(group_id=group.id, permission=p) for p in sorted(spec[2]))
    group.description = spec[1]


def group_permissions(db: Session, group_id: str) -> frozenset[str]:
    """Rechte einer Gruppe samt Elterngruppen (ohne Nutzerbezug)."""
    parents: dict[str, list[str]] = {}
    for g, p in db.execute(select(GroupParent.group_id, GroupParent.parent_id)):
        parents.setdefault(g, []).append(p)
    ids, todo = {group_id}, [group_id]
    while todo:
        for p in parents.get(todo.pop(), ()):
            if p not in ids:
                ids.add(p)
                todo.append(p)
    return frozenset(db.scalars(select(GroupPermission.permission).where(GroupPermission.group_id.in_(ids)))) & ALL_PERMISSIONS


def would_cycle(db: Session, group_id: str, parent_id: str) -> bool:
    """Würde ``parent_id`` als Elterngruppe von ``group_id`` einen Zyklus ergeben?"""
    if group_id == parent_id:
        return True
    children: dict[str, list[str]] = {}
    for g, p in db.execute(select(GroupParent.group_id, GroupParent.parent_id)):
        children.setdefault(p, []).append(g)
    seen, todo = set(), [group_id]
    while todo:
        cur = todo.pop()
        for c in children.get(cur, ()):
            if c == parent_id:
                return True
            if c not in seen:
                seen.add(c)
                todo.append(c)
    return False


# ─── Altfelder als Sicht auf die Gruppenzugehörigkeit (Verwaltung, OIDC-Abgleich) ─────────────────────────
def _role_gid(db: Session, key: str) -> str | None:
    return db.scalar(select(Group.id).where(Group.system_key == key))


def direct_role_keys(db: Session, kind: str, subject_id: str) -> set[str]:
    """Vordefinierte Rollengruppen, in denen ein Nutzer direkt Mitglied ist (kind="user") bzw. die eine Gruppe
    direkt als Elterngruppe hat (kind="group")."""
    if kind == "user":
        q = select(Group.system_key).join(GroupMember, GroupMember.group_id == Group.id).where(
            GroupMember.user_id == subject_id, Group.system_key.is_not(None))
    else:
        q = select(Group.system_key).join(GroupParent, GroupParent.parent_id == Group.id).where(
            GroupParent.group_id == subject_id, Group.system_key.is_not(None))
    return set(db.scalars(q))


def set_direct_role(db: Session, kind: str, subject_id: str, key: str, on: bool) -> None:
    """Nutzer in eine Rollengruppe aufnehmen/entfernen bzw. sie einer Gruppe als Elterngruppe geben/nehmen."""
    gid = _role_gid(db, key)
    if gid is None:
        return
    if kind == "user":
        row = db.get(GroupMember, (gid, subject_id))
        if on and row is None:
            db.add(GroupMember(group_id=gid, user_id=subject_id))
        elif not on and row is not None:
            db.delete(row)
    else:
        row = db.get(GroupParent, (subject_id, gid))
        if on and row is None:
            db.add(GroupParent(group_id=subject_id, parent_id=gid))
        elif not on and row is not None:
            db.delete(row)
    db.flush()


def _perm_row(db: Session, kind: str, subject_id: str, perm: str):
    return db.get(UserPermission, (subject_id, perm)) if kind == "user" else db.get(GroupPermission, (subject_id, perm))


def flag_value(db: Session, kind: str, subject_id: str, flag: str) -> bool:
    if flag in FLAG_PERM:
        return _perm_row(db, kind, subject_id, FLAG_PERM[flag]) is not None
    return FLAG_ROLE[flag] in direct_role_keys(db, kind, subject_id)


def set_flag(db: Session, kind: str, subject_id: str, flag: str, on: bool) -> None:
    if flag in FLAG_PERM:
        perm = FLAG_PERM[flag]
        row = _perm_row(db, kind, subject_id, perm)
        if on and row is None:
            db.add(UserPermission(user_id=subject_id, permission=perm) if kind == "user"
                   else GroupPermission(group_id=subject_id, permission=perm))
        elif not on and row is not None:
            db.delete(row)
        db.flush()
        return
    set_direct_role(db, kind, subject_id, FLAG_ROLE[flag], on)


def roles_of(db: Session, user: User) -> set[str]:
    """Kennungen der vordefinierten Rollengruppen, zu denen der Nutzer gehört (auch verschachtelt);
    „admin“ bei Kontorolle admin, „real_admin“ beim lokalen Admin."""
    roles = set(_closure(db, user)[1])
    if user.is_admin:
        roles.add("admin")
        if is_local_admin(db, user):
            roles.add("real_admin")
    return roles


def permissions_of(db: Session, user: User) -> frozenset[str]:
    """Alle funktionalen Berechtigungen: Vereinigung der Rechte aller Gruppen des Nutzers (inkl. verschachtelter
    Elterngruppen). Deny by default. Der Real Admin hat alle."""
    if is_local_admin(db, user):
        return ALL_PERMISSIONS
    return _closure(db, user)[2]


def has_permission(db: Session, user: User, perm: str) -> bool:
    return perm in permissions_of(db, user)


# ─── Phasentypen (Ebene 4): Rolle × Plan-ACL ───────────────────────────────────────────────────────────
PLANES = ("player", "builder", "zeus")
_PLANE_PERM = {
    ("player", "view"): PERM_PLAYER_VIEW, ("player", "edit"): PERM_PLAYER_EDIT, ("player", "create"): PERM_PLAYER_CREATE,
    ("builder", "view"): PERM_BUILDER_VIEW, ("builder", "edit"): PERM_BUILDER_EDIT,
    ("zeus", "view"): PERM_ZEUS_VIEW, ("zeus", "edit"): PERM_ZEUS_EDIT,
}


def permissions_in_project(db: Session, user: User, project_id: str | None) -> frozenset[str]:
    """Rollenrechte plus — nur in diesem Projekt — die Rechte eines Projekt-Missionsplaners (``is_builder``)."""
    perms = permissions_of(db, user)
    if project_id and project_builder(db, user, project_id):
        gid = db.scalar(select(Group.id).where(Group.system_key == "planner"))
        perms = perms | (group_permissions(db, gid) if gid else ROLE_PERMISSIONS["planner"])
    return perms


def plane_allowed(db: Session, user: User, project_id: str | None, plane: str, action: str) -> bool:
    """Darf der Nutzer in Phasen dieses Typs ansehen/bearbeiten/erstellen? Nur die Rolle zählt; die Plan-ACL
    (Zugriff auf den Plan, Marker-Einzelrechte) kommt zusätzlich und kann diese Prüfung nicht ersetzen.
    „delete“ ist an „edit“ gekoppelt (keine eigene Berechtigung erfunden)."""
    perm = _PLANE_PERM.get((plane, "edit" if action == "delete" else action))
    return perm is not None and perm in permissions_in_project(db, user, project_id)


def sees_all_builder_phases(db: Session, user: User, project_id: str | None) -> bool:
    """Alle Missionsbauphasen sichtbar (Missionsplanung, Missionsbau, Zeus, Real Admin). Entscheidung 2026-12-06:
    Zeus sieht sie generell (Einschränkung ggf. später); die Einzelfreigaben je Phase/Notiz bleiben gespeichert."""
    return (
        effective_mission_builder(db, user, project_id)
        or PERM_BUILDER_VIEW in permissions_of(db, user)
    )

