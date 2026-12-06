"""Harte Zugriffs-Gates: projects.access (Projekte, Projektordner) und orbat.access (ORBAT) — Rollenmodell-Umbau."""
import itertools

from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.main import app
from app.models import OidcIdentity

PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, **flags):
    name = f"gt{next(_n)}"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, "role": flags.pop("role", "user"), **flags})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def test_projects_gate_roles(admin):
    planner, _ = _user(admin, is_mission_builder=True, can_create_plans=True)
    player, _ = _user(admin, is_player=True)
    hq, _ = _user(admin, is_hq=True)
    zeus, _ = _user(admin, is_zeus=True)
    viewer, _ = _user(admin, is_builder_viewer=True)
    for c in (player, hq, viewer):
        assert c.get("/projects").status_code == 403
        assert c.post("/projects", json={"name": "x"}).status_code == 403
        assert c.get("/project-folders").status_code == 403
    # Zeus: Projekte ansehen (Gesamtumfang der Planung), aber nicht anlegen
    assert zeus.get("/projects").status_code == 200
    assert zeus.post("/projects", json={"name": "x"}).status_code == 403
    assert planner.get("/projects").status_code == 200
    assert planner.post("/projects", json={"name": "ok"}).status_code == 201
    assert admin.get("/projects").status_code == 200  # Real Admin


def test_projects_gate_oidc_admin_and_member(admin):
    pid = admin.post("/projects", json={"name": "Op Gate"}).json()["id"]
    oa, oaid = _user(admin, role="admin")
    with SessionLocal() as db:
        db.add(OidcIdentity(user_id=oaid, issuer="https://idp.test", subject="s-" + oaid))
        db.commit()
    assert oa.get("/projects").status_code == 403
    # reines Mitglied (viewer) ohne Rolle kommt nicht mehr durch
    member, mid = _user(admin, is_player=True)
    owner, oid = _user(admin, is_mission_builder=True)
    r = admin.put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": oid, "role": "owner"},
        {"subject_type": "user", "subject_id": mid, "role": "viewer"},
    ])
    assert r.status_code == 200, r.text
    assert member.get(f"/projects/{pid}").status_code == 403
    assert member.get(f"/projects/{pid}/tasks").status_code == 403


def test_projects_gate_project_builder_only_in_own_project(admin):
    pid = admin.post("/projects", json={"name": "Op A"}).json()["id"]
    other = admin.post("/projects", json={"name": "Op B"}).json()["id"]
    pb, pbid = _user(admin, is_player=True)
    owner, oid = _user(admin, is_mission_builder=True)
    r = admin.put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": oid, "role": "owner"},
        {"subject_type": "user", "subject_id": pbid, "role": "editor", "is_builder": True},
    ])
    assert r.status_code == 200, r.text
    assert pb.get(f"/projects/{pid}").status_code == 200
    assert pb.get(f"/projects/{other}").status_code == 403
    assert pb.get("/projects").status_code == 403  # Liste/Anlegen: nur globale Rolle


def test_orbat_gate(admin):
    planner, _ = _user(admin, is_mission_builder=True)
    player, _ = _user(admin, is_player=True)
    hq, _ = _user(admin, is_hq=True)
    assert player.get("/api/orbats").status_code == 403
    assert player.post("/api/orbats", json={"name": "x", "affiliation": "friend"}).status_code == 403
    assert hq.get("/api/orbats").status_code == 200  # HQ hat orbat.access (Einheiten aus dem ORBAT in den Plan holen)
    assert planner.get("/api/orbats").status_code == 200
    assert admin.get("/api/orbats").status_code == 200


def test_orbat_access_sees_all_orbats_but_edits_only_shared(admin):
    """orbat.access = alle ORBATs sehen (nicht nur eigene/freigegebene); Bearbeiten bleibt an die ORBAT-Freigabe gebunden."""
    a, _ = _user(admin, is_mission_builder=True)
    b, _ = _user(admin, is_mission_builder=True)
    oid = a.post("/api/orbats", json={"name": "Alpha", "affiliation": "friend"}).json()["id"]
    assert any(o["id"] == oid for o in b.get("/api/orbats").json())
    got = b.get(f"/api/orbats/{oid}")
    assert got.status_code == 200 and got.json()["level"] == "viewer"
    assert b.patch(f"/api/orbats/{oid}", json={"name": "B"}).status_code == 403


def test_orbat_access_alone_is_enough(admin):
    """Ein eigenes Recht orbat.access ohne weitere Missionsplanungsrechte genügt zum Ansehen und Anlegen."""
    g = admin.post("/api/admin/groups", json={"name": "nur-orbat", "permissions": ["orbat.access"]}).json()
    c, uid = _user(admin, is_player=False)
    admin.put(f"/api/admin/groups/{g['id']}/members", json=[uid])
    assert c.post("/api/orbats", json={"name": "Solo", "affiliation": "friend"}).status_code == 201
    assert c.get("/api/orbats").status_code == 200


def test_projects_access_groups_see_every_project(admin):
    """Wer projects.access über eine Gruppe hat (Missionsplanung: editor, Zeus: viewer), sieht jedes Projekt – auch neu
    angelegte ohne Mitgliedereintrag. Ohne das Recht bleibt es bei der Mitgliedschaft."""
    zeus, _ = _user(admin, is_player=False, is_zeus=True)
    planner, _ = _user(admin, is_mission_builder=True)
    player, _ = _user(admin, is_player=True)
    pid = admin.post("/projects", json={"name": "Op Alle"}).json()["id"]
    zl = {p["id"]: p for p in zeus.get("/projects").json()}
    pl = {p["id"]: p for p in planner.get("/projects").json()}
    assert zl[pid]["role"] == "viewer" and pl[pid]["role"] == "editor"
    assert zeus.get(f"/projects/{pid}").status_code == 200
    assert pid not in {p["id"] for p in (player.get("/projects").json() if player.get("/projects").status_code == 200 else [])}


def test_project_plans_follow_project_baseline(admin):
    """Projektpläne: Missionsplanung = editor, Zeus = editor (Grundstufe über projects.access), Spieler/Fremde nichts.
    Pläne ohne Projekt bleiben reine ACL."""
    zeus, _ = _user(admin, is_player=False, is_zeus=True)
    planner, _ = _user(admin, is_mission_builder=True)
    player, _ = _user(admin, is_player=True)
    pid = admin.post("/projects", json={"name": "Op Plan"}).json()["id"]
    from app.db import SessionLocal
    from app.models import Plan

    with SessionLocal() as db:
        plan = Plan(name="PP", map_id="m1", project_id=pid, created_by=None)
        free = Plan(name="Frei", map_id="m1", created_by=None)
        db.add_all([plan, free])
        db.commit()
        plan_id, free_id = plan.id, free.id
    lv = lambda c: {p["id"]: p["level"] for p in c.get("/plans", params={"project_id": pid}).json()}  # noqa: E731
    assert lv(planner) == {plan_id: "editor"} and lv(zeus) == {plan_id: "editor"}
    assert planner.get(f"/plans/{plan_id}").status_code == 200 and zeus.get(f"/plans/{plan_id}").status_code == 200
    assert player.get(f"/plans/{plan_id}").status_code == 403
    assert planner.get(f"/plans/{free_id}").status_code == 403
    assert plan_id in {p["id"] for p in planner.get("/plans", params={"project_id": pid}).json()}
