"""Rollen als Gruppen: vordefinierte Gruppen mit änderbaren Rechten, Verschachtelung Konto -> Gruppe -> Systemgruppe."""
import itertools

from fastapi.testclient import TestClient

from app.main import app

PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, **flags):
    name = f"rg{next(_n)}x"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, **flags})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def _perms(c):
    return set(c.get("/auth/me").json()["permissions"])


def _groups(admin):
    return {g["name"]: g for g in admin.get("/api/admin/groups").json()}


def _mk(admin, **body):
    body.setdefault("name", f"grp{next(_n)}")
    r = admin.post("/api/admin/groups", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_system_groups_exist_with_defaults(admin):
    g = _groups(admin)
    assert {"Spieler", "HQ", "Missionsbau", "Zeus", "Missionsplanung", "Admin", "Techniker"} <= set(g)
    assert "Planersteller" not in g and "Kartenverwalter" not in g  # Einzelrechte, keine Gruppen
    assert g["Spieler"]["system_key"] == "player"
    assert set(g["Spieler"]["permissions"]) == {"player_phase.view", "player_phase.edit"}
    cat = admin.get("/api/admin/permission-catalog").json()
    assert {p["key"] for p in cat["permissions"]} >= {"plans.create", "maps.manage", "zeus_phase.edit"}


def test_system_group_cannot_be_renamed_or_deleted(admin):
    g = _groups(admin)["Zeus"]
    assert admin.patch(f"/api/admin/groups/{g['id']}", json={"name": "Anders"}).status_code == 409
    assert admin.delete(f"/api/admin/groups/{g['id']}").status_code == 409


def test_extend_system_group_changes_member_rights_and_reset(admin):
    spieler = _groups(admin)["Spieler"]
    c, uid = _user(admin)
    assert "projects.access" not in _perms(c)
    r = admin.patch(f"/api/admin/groups/{spieler['id']}", json={
        "name": "Spieler", "permissions": spieler["permissions"] + ["projects.access"]})
    assert r.status_code == 200, r.text
    assert "projects.access" in _perms(c)
    r = admin.post(f"/api/admin/groups/{spieler['id']}/reset")
    assert r.status_code == 200 and "projects.access" not in r.json()["permissions"]
    assert "projects.access" not in _perms(c)


def test_nested_group_inherits_system_group_plus_extra(admin):
    """Konto -> eigene Gruppe -> Systemgruppe (+ zusätzliche Rechte)."""
    zeus = _groups(admin)["Zeus"]
    mine = _mk(admin, parent_ids=[zeus["id"]], permissions=["plans.create"])
    assert set(mine["effective_permissions"]) == set(zeus["permissions"]) | {"plans.create"}
    c, uid = _user(admin, is_player=False)
    assert _perms(c) == set()
    assert admin.put(f"/api/admin/groups/{mine['id']}/members", json=[uid]).status_code == 200
    assert _perms(c) == set(zeus["permissions"]) | {"plans.create"}
    # mehrstufig: Gruppe B enthält Gruppe A
    b = _mk(admin, parent_ids=[mine["id"]], permissions=["maps.manage"])
    assert "maps.manage" in b["effective_permissions"] and "zeus_phase.edit" in b["effective_permissions"]


def test_nesting_cycle_rejected(admin):
    a = _mk(admin, permissions=["plans.create"])
    b = _mk(admin, parent_ids=[a["id"]])
    r = admin.patch(f"/api/admin/groups/{a['id']}", json={"name": a["name"], "parent_ids": [b["id"]]})
    assert r.status_code == 400
    r = admin.patch(f"/api/admin/groups/{a['id']}", json={"name": a["name"], "parent_ids": [a["id"]]})
    assert r.status_code == 400


def test_unknown_permission_rejected_and_admin_keeps_permission_admin(admin):
    r = admin.post("/api/admin/groups", json={"name": "x-bad", "permissions": ["gibt.es.nicht"]})
    assert r.status_code == 400
    adm = _groups(admin)["Admin"]
    r = admin.patch(f"/api/admin/groups/{adm['id']}", json={"name": "Admin", "permissions": ["admin.logs"]})
    assert r.status_code == 200 and "admin.permissions" in r.json()["permissions"]


def test_only_real_admin_edits_group_rights(admin):
    t, _ = _user(admin, is_technician=True)
    r = t.post("/api/admin/groups", json={"name": "t-grp", "permissions": ["plans.create"]})
    assert r.status_code == 403
    assert t.post("/api/admin/groups", json={"name": "t-plain"}).status_code == 201  # rechtelose Gruppe: Staff darf


def test_legacy_flag_is_membership_in_role_group(admin):
    c, uid = _user(admin, is_zeus=True)
    row = next(u for u in admin.get("/api/admin/users").json() if u["id"] == uid)
    assert row["is_zeus"] is True
    zeus = _groups(admin)["Zeus"]
    assert uid in zeus["member_ids"]
    assert admin.patch(f"/api/admin/users/{uid}", json={"is_zeus": False}).status_code == 200
    assert uid not in _groups(admin)["Zeus"]["member_ids"]


def test_set_user_groups_and_create_with_groups(admin):
    g = _groups(admin)
    own = _mk(admin, parent_ids=[g["Zeus"]["id"]])
    c, uid = _user(admin, can_create_plans=True)
    r = admin.put(f"/api/admin/users/{uid}/groups", json=[own["id"]])
    assert r.status_code == 200, r.text
    perms = _perms(c)
    assert "zeus_phase.edit" in perms and "plans.create" in perms and "player_phase.edit" not in perms
    # Zurücknehmen
    assert admin.put(f"/api/admin/users/{uid}/groups", json=[]).status_code == 200
    assert _perms(c) == {"plans.create"}  # nur das Einzelrecht am Konto bleibt
    # Anlegen mit Gruppen
    name = f"rg{next(_n)}c"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, "group_ids": [g["HQ"]["id"]]})
    assert r.status_code == 201 and r.json()["is_hq"] is True and r.json()["is_player"] is False


def test_staff_cannot_assign_rights_groups_to_users(admin):
    t, tid = _user(admin, is_technician=True)
    c, uid = _user(admin)
    zeus = _groups(admin)["Zeus"]["id"]
    assert t.put(f"/api/admin/users/{uid}/groups", json=[zeus]).status_code == 403
    plain = _mk(admin)  # rechtelose Gruppe
    spieler = _groups(admin)["Spieler"]["id"]  # das Konto ist Spieler: diese Rolle bleibt unverändert
    assert t.put(f"/api/admin/users/{uid}/groups", json=[spieler, plain["id"]]).status_code == 200


def test_single_rights_on_account_and_group(admin):
    """„Pläne erstellen“/„Karten verwalten“ sind Einzelrechte: am Konto (Altfeld) oder als Recht einer Gruppe."""
    c, uid = _user(admin)
    assert not {"plans.create", "maps.manage"} & _perms(c)
    assert admin.patch(f"/api/admin/users/{uid}", json={"can_manage_maps": True}).status_code == 200
    assert "maps.manage" in _perms(c)
    row = next(u for u in admin.get("/api/admin/users").json() if u["id"] == uid)
    assert row["can_manage_maps"] is True and row["can_create_plans"] is False
    grp = _mk(admin, permissions=["plans.create"])
    assert admin.put(f"/api/admin/groups/{grp['id']}/members", json=[uid]).status_code == 200
    assert {"plans.create", "maps.manage"} <= _perms(c)
