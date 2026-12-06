"""Zentrale Berechtigungen (Rollenmodell-Umbau, .local/Userrights.md): Rolle -> Rechte, Vererbung, Kombination."""
import itertools

from fastapi.testclient import TestClient

from app.main import app
from app.permissions import ALL_PERMISSIONS

PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, **flags):
    name = f"pc{next(_n)}x"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, **flags})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def _perms(c):
    me = c.get("/auth/me").json()
    return set(me["permissions"]), set(me["roles"])


PLAYER = {"player_phase.view"}  # Spieler: nur lesen
HQ_BASE = PLAYER | {"player_phase.edit"}


def test_player_has_only_player_rights(admin):
    c, _ = _user(admin)
    perms, roles = _perms(c)
    assert roles == {"player"} and perms == PLAYER


def test_hq_inherits_player_and_adds_create_and_opord(admin):
    c, _ = _user(admin, is_hq=True)
    perms, _ = _perms(c)
    assert perms == HQ_BASE | {"player_phase.create", "opord.generate", "orbat.access", "sharing.player.create"}


def test_builder_role_has_builder_phase_rights_only(admin):
    c, _ = _user(admin, is_player=False, is_builder_viewer=True)
    # is_player=False weicht vom Standard ab -> nur lokaler Admin darf das (admin-Fixture ist lokal)
    perms, _ = _perms(c)
    assert perms == {"builder_phase.view", "builder_phase.edit"}


def test_zeus_views_all_but_edits_only_zeus_phases(admin):
    c, _ = _user(admin, is_player=False, is_zeus=True)
    perms, _ = _perms(c)
    assert {"player_phase.view", "builder_phase.view", "zeus_phase.view", "zeus_phase.edit", "projects.access", "orbat.access"} <= perms
    assert not perms & {"player_phase.edit", "builder_phase.edit", "player_phase.create"}


def test_planner_rights_without_open_fields(admin):
    c, _ = _user(admin, is_player=False, is_mission_builder=True)
    perms, _ = _perms(c)
    assert {"projects.access", "orbat.access", "builder_phase.edit", "zeus_phase.edit",
            "sharing.player.create", "sharing.builder.create", "sharing.zeus.create"} <= perms
    assert "opord.generate" not in perms  # offen, nie vorhanden gewesen -> nicht vergeben
    assert not any(p.startswith("admin.") for p in perms)


def _oidc(uid):
    from app.db import SessionLocal
    from app.models import OidcIdentity

    with SessionLocal() as db:
        db.add(OidcIdentity(user_id=uid, issuer="https://idp.test", subject="s-" + uid))
        db.commit()


def test_admin_has_only_admin_rights(admin):
    """„Admin“ = Admin mit OIDC-Identität (kein lokaler Admin): nur Verwaltung, keine fachlichen Rechte."""
    a, aid = _user(admin, role="admin")
    perms, roles = _perms(a)
    assert "real_admin" in roles and perms == set(ALL_PERMISSIONS)  # lokaler Admin = Real Admin
    _oidc(aid)
    perms, roles = _perms(a)
    assert "admin" in roles and "real_admin" not in roles and "player" not in roles
    assert perms == {"admin.permissions", "admin.logs", "admin.storage", "admin.settings", "maps.manage"}


def test_new_admin_account_starts_without_player_role(admin):
    a, aid = _user(admin, role="admin")
    assert a.get("/auth/me").json()["is_player"] is False


def test_real_admin_has_everything(admin):
    perms, roles = _perms(admin)
    assert "real_admin" in roles and perms == set(ALL_PERMISSIONS)


def test_multiple_roles_add_up(admin):
    c, _ = _user(admin, is_hq=True, is_zeus=True)
    perms, roles = _perms(c)
    assert {"hq", "zeus", "player"} <= roles
    assert perms >= {"player_phase.create", "opord.generate", "zeus_phase.edit", "builder_phase.view"}


def test_group_flag_grants_role(admin):
    c, uid = _user(admin, is_player=False)
    g = admin.post("/api/admin/groups", json={"name": "hqgrp", "is_hq": True})
    assert g.status_code == 201, g.text
    gid = g.json()["id"]
    assert admin.put(f"/api/admin/groups/{gid}/members", json=[uid]).status_code == 200
    perms, roles = _perms(c)
    assert "hq" in roles and "opord.generate" in perms


def test_new_flags_need_local_admin(admin):
    # Techniker (kein lokaler Admin) darf die neuen Rechte nicht vergeben
    t, _ = _user(admin, is_technician=True)
    u, uid = _user(admin)
    assert t.patch(f"/api/admin/users/{uid}", json={"is_hq": True}).status_code == 403
    assert admin.patch(f"/api/admin/users/{uid}", json={"is_hq": True}).status_code == 200
