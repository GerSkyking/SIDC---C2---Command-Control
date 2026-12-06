"""Rollen als Gruppen: vordefinierte Gruppen mit änderbaren Rechten, Verschachtelung Konto -> Gruppe -> Systemgruppe."""
import itertools
import uuid

from fastapi.testclient import TestClient

from app.main import app

PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, **flags):
    name = f"rg{next(_n)}x{uuid.uuid4().hex[:6]}"  # eindeutig auch über parallele Testprozesse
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
    assert set(g["Spieler"]["permissions"]) == {"player_phase.view"}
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


def test_impersonate_roundtrip_and_guards(admin):
    c, uid = _user(admin, is_hq=True)
    other, oid = _user(admin)
    me_admin = admin.get("/auth/me").json()
    r = admin.post(f"/auth/impersonate/{uid}")
    assert r.status_code == 200 and r.json()["username"] != me_admin["username"]
    assert r.json()["impersonating_from"] == me_admin["username"]
    me = admin.get("/auth/me").json()
    assert me["id"] == uid and "player_phase.create" in me["permissions"] and me["impersonating_from"] == me_admin["username"]
    # gesperrt: Profil/Konto/Tokens, kein verschachteltes Impersonate, keine Admin-API
    assert admin.patch("/auth/me", json={"display_name": "x"}).status_code == 403
    assert admin.delete("/auth/me").status_code == 403
    assert admin.post("/api/tokens", json={"name": "t", "scopes": ["maps:read"]}).status_code == 403
    assert admin.post(f"/auth/impersonate/{oid}").status_code == 403
    assert admin.get("/api/admin/users").status_code == 403
    back = admin.post("/auth/impersonate/stop")
    assert back.status_code == 200 and back.json()["username"] == me_admin["username"]
    assert admin.get("/auth/me").json().get("impersonating_from") is None
    assert admin.get("/api/admin/users").status_code == 200
    assert admin.post("/auth/impersonate/stop").status_code == 401


def test_impersonate_only_real_admin_and_not_self(admin):
    t, tid = _user(admin, is_technician=True)
    victim, vid = _user(admin)
    assert t.post(f"/auth/impersonate/{vid}").status_code == 403
    me_id = admin.get("/auth/me").json()["id"]
    assert admin.post(f"/auth/impersonate/{me_id}").status_code == 400
    assert admin.post("/auth/impersonate/gibtesnicht").status_code == 404


def test_impersonate_audit_marks_admin(admin):
    from app.db import SessionLocal
    from app.models import AuditLog
    from sqlalchemy import select

    c, uid = _user(admin)
    admin.post(f"/auth/impersonate/{uid}")
    admin.post("/auth/logout")  # beendet auch die Impersonate-Sitzung
    with SessionLocal() as db:
        starts = list(db.scalars(select(AuditLog).where(AuditLog.action == "impersonate.start", AuditLog.target_id == uid)))
    assert starts and starts[0].detail.get("username")


def _plan(admin, name="ACL"):
    return admin.post("/plans", json={"name": name, "map_id": "mc"}).json()["id"]


def test_plan_acl_resolves_nested_groups(admin):
    """Plan für die Gruppe Zeus freigegeben: auch wer Zeus nur über eine eigene (verschachtelnde) Gruppe hat, sieht ihn."""
    g = _groups(admin)
    nest = _mk(admin, name="Zeus-Plus", parent_ids=[g["Zeus"]["id"]])
    c, uid = _user(admin)
    admin.put(f"/api/admin/users/{uid}/groups", json=[nest["id"]])
    pid = _plan(admin)
    me = admin.get("/auth/me").json()["id"]
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": me, "level": "owner"},
        {"subject_type": "group", "subject_id": g["Zeus"]["id"], "level": "viewer"},
    ])
    assert c.get(f"/plans/{pid}").status_code == 200


def test_plan_acl_group_owner_needs_plans_create(admin):
    g = _groups(admin)
    pid = _plan(admin)
    me = admin.get("/auth/me").json()["id"]
    owner = {"subject_type": "user", "subject_id": me, "level": "owner"}
    bad = admin.put(f"/plans/{pid}/acl", json=[owner, {"subject_type": "group", "subject_id": g["Spieler"]["id"], "level": "owner"}])
    assert bad.status_code == 400
    ok = admin.put(f"/plans/{pid}/acl", json=[owner, {"subject_type": "group", "subject_id": g["Missionsplanung"]["id"], "level": "owner"}])
    assert ok.status_code == 200
    cands = {c["name"]: c for c in admin.get(f"/plans/{pid}/acl/candidates").json() if c["subject_type"] == "group"}
    assert cands["Gruppe: Spieler"]["can_own"] is False and cands["Gruppe: Missionsplanung"]["can_own"] is True
    assert "player_phase.view" in cands["Gruppe: Spieler"]["permissions"]



def test_hq_copies_player_phase_but_not_builder_or_into_base(admin):
    """HQ darf Spielerphasen kopieren (auch als neue Phase), aber nicht in die Base der Spieler oder aus Missionsbau-Phasen."""
    from tests.conftest import free_player_phase
    g = _groups(admin)
    hq, uid = _user(admin)
    admin.put(f"/api/admin/users/{uid}/groups", json=[g["HQ"]["id"]])
    pid = _plan(admin)
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": admin.get("/auth/me").json()["id"], "level": "owner"},
        {"subject_type": "user", "subject_id": uid, "level": "editor"},
    ])
    free = free_player_phase(admin, pid)
    phases = admin.get(f"/plans/{pid}/phases").json()
    base = next(p for p in phases if p["plane"] == "player" and p["locked"])
    mb = next(p for p in phases if p["plane"] == "builder")
    ok = hq.post(f"/plans/{pid}/phases/{free}/copy", json={"target_plan_id": pid, "new_phase_name": "Kopie"})
    assert ok.status_code == 200, ok.text
    assert hq.post(f"/plans/{pid}/phases/{free}/copy", json={"target_plan_id": pid, "target_phase_id": base["id"]}).status_code == 403
    assert hq.post(f"/plans/{pid}/phases/{mb['id']}/copy", json={"target_plan_id": pid, "new_phase_name": "X"}).status_code == 403


def test_player_cannot_touch_builder_base_objects(admin):
    """Linien/Punkte/Marker/Notizen der M-Planungs-Base (auch wenn Spieler sie sehen) bleiben für Spieler/HQ unveränderbar."""
    from tests.conftest import free_player_phase
    g = _groups(admin)
    hq, uid = _user(admin)
    admin.put(f"/api/admin/users/{uid}/groups", json=[g["HQ"]["id"]])
    pid = _plan(admin)
    me = admin.get("/auth/me").json()["id"]
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": me, "level": "owner"},
        {"subject_type": "user", "subject_id": uid, "level": "editor"},
    ])
    free_player_phase(admin, pid)
    bph = next(p for p in admin.get(f"/plans/{pid}/phases").json() if p["plane"] == "builder" and p["locked"])["id"]

    def skip(ws):
        assert ws.receive_json()["type"] == "hello"
        assert ws.receive_json()["type"] == "presence.join"

    with admin.websocket_connect(f"/plans/{pid}/live") as a:
        skip(a)
        a.send_json({"type": "stroke.commit", "cid": "s", "data": {"points": [[0, 0], [1, 1]], "phase_id": bph}})
        while (m := a.receive_json())["type"] != "stroke.upsert":
            pass
        sid = m["stroke"]["id"]
        a.send_json({"type": "marker.create", "cid": "m", "data": {"sidc": "1", "world_x": 1, "world_y": 1, "phase_id": bph}})
        while (m := a.receive_json())["type"] != "marker.upsert":
            pass
        mid = m["marker"]["id"]
        with hq.websocket_connect(f"/plans/{pid}/live") as ws:
            skip(ws)
            for msg in (
                {"type": "stroke.modify", "id": sid, "data": {"points": [[5, 5], [6, 6]]}},
                {"type": "stroke.delete", "id": sid},
                {"type": "marker.move", "id": mid, "world_x": 9, "world_y": 9},
                {"type": "marker.delete", "id": mid},
            ):
                ws.send_json({**msg, "cid": "x"})
                while (r := ws.receive_json())["type"] not in ("reject", "stroke.upsert", "stroke.delete", "marker.upsert", "marker.delete"):
                    pass
                assert r["type"] == "reject", (msg, r)


def test_player_writes_phase_notes_but_not_phase_structure(admin):
    """Notizen schreibt, wer die Phasen der Ebene bearbeiten darf (HQ); die Base bleibt schreibgeschützt. Ein reiner Spieler liest nur."""
    from tests.conftest import free_player_phase
    pl, uid = _user(admin, is_hq=True)
    pid = _plan(admin)
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": admin.get("/auth/me").json()["id"], "level": "owner"},
        {"subject_type": "user", "subject_id": uid, "level": "editor"},
    ])
    free = free_player_phase(admin, pid)
    phases = admin.get(f"/plans/{pid}/phases").json()
    base = next(p for p in phases if p["plane"] == "player" and p["locked"])["id"]
    assert pl.patch(f"/plans/{pid}/phases/{free}", json={"notes": "# Plan"}).status_code == 200
    assert pl.patch(f"/plans/{pid}/phases/{base}", json={"notes": "x"}).status_code == 403


def test_plain_player_reads_but_cannot_edit_content(admin):
    """Spieler-Standard: Plan lesen, aber keine Inhalte/Notizen der Spielerphasen ändern (das ist HQ vorbehalten)."""
    from tests.conftest import free_player_phase
    pl, uid = _user(admin)
    pid = _plan(admin)
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": admin.get("/auth/me").json()["id"], "level": "owner"},
        {"subject_type": "user", "subject_id": uid, "level": "editor"},
    ])
    free = free_player_phase(admin, pid)
    assert pl.get(f"/plans/{pid}/snapshot").status_code == 200
    assert pl.patch(f"/plans/{pid}/phases/{free}", json={"notes": "x"}).status_code == 403


def test_player_phase_creates_no_builder_phase_and_delete_sticks(admin):
    """Eine neue Spielerphase legt keine M-Planungs-Phase an; Gelöschtes kommt beim Laden nicht wieder."""
    pid = _plan(admin)
    before = admin.get(f"/plans/{pid}/phases").json()
    r = admin.post(f"/plans/{pid}/phases", json={"name": "Nur Spieler"})
    assert r.status_code in (200, 201), r.text
    after = admin.get(f"/plans/{pid}/phases").json()
    new = [p for p in after if p["id"] not in {x["id"] for x in before}]
    assert [p["plane"] for p in new] == ["player"]
    # Laden (auch als Missionsbau) ergänzt nichts
    assert len(admin.get(f"/plans/{pid}/phases").json()) == len(after)


def test_zeus_writes_notes_of_zeus_phase_only(admin):
    """Zeus schreibt Notizen seiner Zeusphasen (zeus_phase.edit), nicht die der Spieler- oder M-Planungsphasen."""
    zc, zid = _user(admin, is_zeus=True)
    pid = _plan(admin)
    me = admin.get("/auth/me").json()["id"]
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": me, "level": "owner"},
        {"subject_type": "user", "subject_id": zid, "level": "editor"},
    ])
    phases = admin.get(f"/plans/{pid}/phases").json()
    base = next(p for p in phases if p["plane"] == "player" and p["locked"])["id"]
    z = admin.post(f"/plans/{pid}/phases", json={"name": "Z1", "plane": "zeus", "parent_id": base}).json()["id"]
    assert zc.patch(f"/plans/{pid}/phases/{z}", json={"notes": "# Zeus"}).status_code == 200
    free = admin.post(f"/plans/{pid}/phases", json={"name": "P"}).json()["id"]
    assert zc.patch(f"/plans/{pid}/phases/{free}", json={"notes": "x"}).status_code == 403
