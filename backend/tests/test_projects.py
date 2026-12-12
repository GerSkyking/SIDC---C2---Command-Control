"""Missionsbau-Projekte: Rechte, Missionsbau-Bereich, Dateien, Aufgaben, Pläne, Bilder, Speicher."""
import base64
import itertools

import pytest
from fastapi.testclient import TestClient

from app.main import app

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=="
)
PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, name, **flags):
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, "roles": ["planner"], **flags})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def _names():
    k = next(_n)
    return f"u{k}a", f"u{k}b", f"u{k}c"


def _map(admin):
    admin.post("/api/maps", json={"id": "m1", "name": "M1", "url": "http://x.invalid/a.zip"})
    from app.db import SessionLocal
    from app.models import Map, now

    with SessionLocal() as db:
        m = db.get(Map, "m1")
        if m is not None:
            m.status = "ready"
            m.imported_at = now()
            db.commit()


@pytest.fixture
def world(admin):
    """builder (Missionsbauer, owner), ed (editor, kein Builder), vw (viewer), out (Außenstehender)."""
    a, b, c = _names()
    builder, bid = _user(admin, a, is_mission_builder=True, can_create_plans=True)
    ed, eid = _user(admin, b)
    vw, vid = _user(admin, c)
    out, oid = _user(admin, a + "x", roles=[])
    pid = builder.post("/projects", json={"name": "Op Test"}).json()["id"]
    r = builder.put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": bid, "role": "owner"},
        {"subject_type": "user", "subject_id": eid, "role": "editor"},
        {"subject_type": "user", "subject_id": vid, "role": "viewer"},
    ])
    assert r.status_code == 200, r.text
    return dict(admin=admin, builder=builder, ed=ed, vw=vw, out=out, pid=pid, bid=bid, eid=eid, vid=vid, oid=oid)


def test_create_and_visibility(world):
    w = world
    pid = w["pid"]
    non_builder, _ = _user(w["admin"], _names()[0] + "n", roles=[])
    assert non_builder.post("/projects", json={"name": "x"}).status_code == 403
    assert w["out"].get(f"/projects/{pid}").status_code == 404
    assert all(p["id"] != pid for p in w["out"].get("/projects").json())
    assert w["vw"].get(f"/projects/{pid}").json()["role"] == "viewer"
    # Planer/Admin sehen alle Projekte, auch ohne Mitgliedschaft
    assert w["admin"].get(f"/projects/{pid}").json()["role"] == "owner"
    assert any(p["id"] == pid for p in w["ed"].get("/projects").json())
    # nur owner ändert
    assert w["ed"].patch(f"/projects/{pid}", json={"name": "neu"}).status_code == 403
    assert w["builder"].patch(f"/projects/{pid}", json={"name": "neu"}).json()["name"] == "neu"
    assert w["builder"].get(f"/projects/{pid}").json()["is_builder"] is True


def test_members_validation(world):
    w = world
    pid = w["pid"]
    assert w["ed"].put(f"/projects/{pid}/members", json=[]).status_code == 403
    # kein owner -> 400
    r = w["builder"].put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": w["eid"], "role": "editor"}])
    assert r.status_code == 400
    # unbekannte Rolle -> 422
    r = w["builder"].put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": w["bid"], "role": "god"}])
    assert r.status_code == 422
    # unbekannter Nutzer
    r = w["builder"].put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": w["bid"], "role": "owner"},
        {"subject_type": "user", "subject_id": "0" * 32, "role": "viewer"}])
    assert r.status_code == 400
    assert w["builder"].get(f"/projects/{pid}/members/candidates").status_code == 200
    assert w["vw"].get(f"/projects/{pid}/members/candidates").status_code == 403


def test_doc_conflict_cycle_and_scope(world):
    w = world
    pid = w["pid"]
    c = w["builder"]
    f1 = c.post(f"/projects/{pid}/docs", json={"space": "public", "kind": "folder", "name": "A"}).json()
    f2 = c.post(f"/projects/{pid}/docs", json={"space": "public", "kind": "folder", "name": "B", "parent_id": f1["id"]}).json()
    # Zyklus: A in B verschieben
    assert c.patch(f"/projects/{pid}/docs/{f1['id']}", json={"parent_id": f2["id"]}).status_code == 400
    assert c.patch(f"/projects/{pid}/docs/{f1['id']}", json={"parent_id": f1["id"]}).status_code == 400
    # anderer Bereich -> 404
    fb = c.post(f"/projects/{pid}/docs", json={"space": "builder", "kind": "folder", "name": "BF"}).json()
    doc = c.post(f"/projects/{pid}/docs", json={"space": "public", "kind": "doc", "name": "D", "content": "v1"}).json()
    assert c.patch(f"/projects/{pid}/docs/{doc['id']}", json={"parent_id": fb["id"]}).status_code == 404
    # Doc als Parent -> 404
    assert c.post(f"/projects/{pid}/docs", json={"space": "public", "kind": "doc", "name": "x", "parent_id": doc["id"]}).status_code == 404
    # Konflikt
    ok = c.patch(f"/projects/{pid}/docs/{doc['id']}", json={"content": "v2", "expected_updated_at": doc["updated_at"]})
    assert ok.status_code == 200, ok.text
    stale = c.patch(f"/projects/{pid}/docs/{doc['id']}", json={"content": "v3", "expected_updated_at": doc["updated_at"]})
    assert stale.status_code == 409
    assert c.get(f"/projects/{pid}/docs/{doc['id']}").json()["content"] == "v2"
    # Verschieben + rekursives Löschen
    assert c.patch(f"/projects/{pid}/docs/{doc['id']}", json={"parent_id": f2["id"]}).status_code == 200
    assert c.delete(f"/projects/{pid}/docs/{f1['id']}").status_code == 200
    assert c.get(f"/projects/{pid}/docs/{doc['id']}").status_code == 404
    # Länge
    big = "x" * 200001
    assert c.post(f"/projects/{pid}/docs", json={"space": "public", "kind": "doc", "name": "big", "content": big}).status_code == 422
    # Dokument eines anderen Projekts nicht erreichbar
    p2 = c.post("/projects", json={"name": "P2"}).json()["id"]
    d2 = c.post(f"/projects/{p2}/docs", json={"space": "public", "kind": "doc", "name": "o"}).json()
    assert c.get(f"/projects/{pid}/docs/{d2['id']}").status_code == 404


def test_tasks_and_refs(world):
    w = world
    pid = w["pid"]
    ed = w["ed"]
    t = ed.post(f"/projects/{pid}/tasks", json={"title": "Eins", "assignee_id": w["eid"], "due_date": "2000-01-01"})
    assert t.status_code == 201, t.text
    tid = t.json()["id"]
    assert t.json()["assignee_label"]
    # Außenstehender als Zuständiger -> 400
    assert ed.post(f"/projects/{pid}/tasks", json={"title": "x", "assignee_id": w["oid"]}).status_code == 400
    # Fremdes Dokument/Plan -> 400
    p2 = w["builder"].post("/projects", json={"name": "P2"}).json()["id"]
    d2 = w["builder"].post(f"/projects/{p2}/docs", json={"space": "public", "kind": "doc", "name": "o"}).json()
    assert ed.post(f"/projects/{pid}/tasks", json={"title": "x", "doc_id": d2["id"]}).status_code == 400
    # Dokument aus dem Missionsbau-Bereich referenzieren
    bd = w["builder"].post(f"/projects/{pid}/docs", json={"space": "builder", "kind": "doc", "name": "Geheim"}).json()
    bt = w["builder"].post(f"/projects/{pid}/tasks", json={"title": "mit Bezug", "doc_id": bd["id"]}).json()
    assert bt["doc_name"] == "Geheim"
    seen = next(x for x in ed.get(f"/projects/{pid}/tasks").json() if x["id"] == bt["id"])
    assert seen["doc_name"] == "Geheim" and seen["doc_id"] == bd["id"]
    # Filter
    assert [x["id"] for x in ed.get(f"/projects/{pid}/tasks", params={"assignee": "me"}).json()] == [tid]
    # Verschieben + done_at
    mv = ed.post(f"/projects/{pid}/tasks/{tid}/move", json={"status": "done", "ordering": 0})
    assert mv.json()["status"] == "done" and mv.json()["done_at"]
    assert ed.get(f"/projects/{pid}/tasks", params={"status": "bogus"}).status_code == 422
    # Viewer liest nur
    assert w["vw"].get(f"/projects/{pid}/tasks").status_code == 200
    assert w["vw"].post(f"/projects/{pid}/tasks", json={"title": "x"}).status_code == 403
    assert w["vw"].delete(f"/projects/{pid}/tasks/{tid}").status_code == 403
    # Übersicht
    ov = ed.get(f"/projects/{pid}/overview").json()
    assert ov["counts"]["tasks_open"] >= 1
    assert ed.delete(f"/projects/{pid}/tasks/{tid}").status_code == 200


def test_notes(world):
    w = world
    pid = w["pid"]
    n = w["ed"].post(f"/projects/{pid}/notes", json={"text": "hi", "color": "pink", "x": 10, "y": 20}).json()
    assert n["color"] == "pink" and n["w"] == 220
    assert w["ed"].post(f"/projects/{pid}/notes", json={"color": "neon"}).status_code == 422
    assert w["ed"].post(f"/projects/{pid}/notes", json={"text": "x" * 4001}).status_code == 422
    assert w["ed"].patch(f"/projects/{pid}/notes/{n['id']}", json={"x": 55, "text": "neu"}).json()["x"] == 55
    assert w["vw"].patch(f"/projects/{pid}/notes/{n['id']}", json={"x": 1}).status_code == 403
    assert len(w["vw"].get(f"/projects/{pid}/notes").json()) == 1
    assert w["ed"].delete(f"/projects/{pid}/notes/{n['id']}").status_code == 200


def test_delete_project_keeps_plans(world):
    w = world
    pid = w["pid"]
    _map(w["admin"])
    plan = w["ed"].post("/plans", json={"name": "Bleibt", "map_id": "m1", "project_id": pid}).json()
    f = w["ed"].post("/folders", json={"name": "F", "project_id": pid}).json()
    w["ed"].post(f"/plans/{plan['id']}/move", json={"folder_id": f["id"]})
    assert w["builder"].delete(f"/projects/{pid}").status_code == 200
    got = w["ed"].get(f"/plans/{plan['id']}")
    assert got.status_code == 200 and got.json()["project_id"] is None and got.json()["folder_id"] is None


def test_archived_is_readonly(world):
    w = world
    pid = w["pid"]
    w["builder"].patch(f"/projects/{pid}", json={"archived": True})
    assert w["ed"].post(f"/projects/{pid}/notes", json={"text": "x"}).status_code == 403
    assert w["ed"].get(f"/projects/{pid}/notes").status_code == 200
    assert w["builder"].patch(f"/projects/{pid}", json={"archived": False}).status_code == 200


def test_last_project_setting(world):
    w = world
    r = w["builder"].patch("/auth/me/settings", json={"last_project": w["pid"]})
    assert r.status_code == 200 and r.json()["ui_settings"]["last_project"] == w["pid"]


def test_panel_positions_setting(world):
    b = world["builder"]
    pn = {"sidc_ui_toolbar": '{"x":10,"y":20}', "sidc_uipin_fav": "1"}
    r = b.patch("/auth/me/settings", json={"panels": pn})
    assert r.status_code == 200 and r.json()["ui_settings"]["panels"] == pn
    assert b.patch("/auth/me/settings", json={"panels": {"k": 5}}).status_code == 422
    assert b.patch("/auth/me/settings", json={"panels": "x"}).status_code == 422


def test_whiteboard_links_and_refs(world):
    w = world
    pid = w["pid"]
    b = w["builder"]
    n1 = b.post(f"/projects/{pid}/notes", json={"text": "A"}).json()
    n2 = b.post(f"/projects/{pid}/notes", json={"text": "B", "x": 300}).json()
    # Pfeil anlegen (idempotent), Selbstverweis abgelehnt, Viewer darf nicht
    r = b.post(f"/projects/{pid}/note-links", json={"from_id": n1["id"], "to_id": n2["id"]})
    assert r.status_code == 201, r.text
    lid = r.json()["id"]
    assert b.post(f"/projects/{pid}/note-links", json={"from_id": n1["id"], "to_id": n2["id"]}).json()["id"] == lid
    assert b.post(f"/projects/{pid}/note-links", json={"from_id": n1["id"], "to_id": n1["id"]}).status_code == 400
    assert w["vw"].post(f"/projects/{pid}/note-links", json={"from_id": n2["id"], "to_id": n1["id"]}).status_code == 403
    assert [x["id"] for x in w["vw"].get(f"/projects/{pid}/note-links").json()] == [lid]
    assert w["out"].get(f"/projects/{pid}/note-links").status_code == 404
    # Aufgabe + Nutzer verknüpfen
    task = b.post(f"/projects/{pid}/tasks", json={"title": "Fliegen"}).json()
    r = b.patch(f"/projects/{pid}/notes/{n1['id']}", json={"task_id": task["id"], "user_id": w["eid"]})
    assert r.status_code == 200, r.text
    assert r.json()["task_title"] == "Fliegen" and r.json()["user_id"] == w["eid"] and r.json()["user_label"]
    assert b.patch(f"/projects/{pid}/notes/{n1['id']}", json={"user_id": w["oid"]}).status_code == 400  # kein Projektzugriff
    assert b.patch(f"/projects/{pid}/notes/{n1['id']}", json={"task_id": "x" * 32}).status_code == 400
    r = b.patch(f"/projects/{pid}/notes/{n1['id']}", json={"task_id": ""})  # entfernen
    assert r.json()["task_id"] is None and r.json()["user_id"] == w["eid"]
    # Notiz löschen entfernt ihre Pfeile
    assert b.delete(f"/projects/{pid}/notes/{n2['id']}").status_code == 200
    assert b.get(f"/projects/{pid}/note-links").json() == []


def _builder(admin, name):
    return _user(admin, name, is_mission_builder=True)


def test_project_folders(admin):
    a, b, c = _names()
    b1, b1id = _builder(admin, a)
    b2, b2id = _builder(admin, b)
    plain, plainid = _user(admin, c)
    nobody, _ = _user(admin, c + "n", roles=[])
    # Anlegen: nur Builder/Admin
    assert nobody.post("/project-folders", json={"name": "X"}).status_code == 403
    assert nobody.get("/project-folders").json() == []
    f1 = b1.post("/project-folders", json={"name": "Einsatz"}).json()
    f2 = b1.post("/project-folders", json={"name": "Unter", "parent_id": f1["id"]}).json()
    assert f2["parent_id"] == f1["id"]
    # leere fremde Ordner sind fuer b2 nicht sichtbar, fuer Admin schon
    assert {f["id"] for f in admin.get("/project-folders").json()} >= {f1["id"], f2["id"]}
    # Projekt im Unterordner -> Ordner + Vorfahr fuer Mitglied sichtbar, andere nicht
    pr = b1.post("/projects", json={"name": "P1", "folder_id": f2["id"]})
    assert pr.status_code == 201 and pr.json()["folder_id"] == f2["id"]
    pid = pr.json()["id"]
    assert b1.put(f"/projects/{pid}/members", json=[
        {"subject_type": "user", "subject_id": b1id, "role": "owner"},
        {"subject_type": "user", "subject_id": plainid, "role": "viewer"}]).status_code == 200
    assert {f["id"] for f in plain.get("/project-folders").json()} == {f1["id"], f2["id"]}
    assert f2["id"] in [p["folder_id"] for p in plain.get("/projects").json()]  # Planer sehen alle
    # Rechte: nur Ersteller/Admin aendern; Sichtbarkeit ohne Zugriff -> 404
    assert plain.patch(f"/project-folders/{f1['id']}", json={"name": "Z"}).status_code == 403
    assert plain.delete(f"/project-folders/{f1['id']}").status_code == 403
    assert b2.patch(f"/project-folders/{f1['id']}", json={"name": "Z"}).status_code == 403
    assert nobody.patch(f"/project-folders/{f1['id']}", json={"name": "Z"}).status_code == 404
    assert b1.patch(f"/project-folders/{f1['id']}", json={"name": "Neu"}).json()["name"] == "Neu"
    # Zyklus
    assert b1.patch(f"/project-folders/{f1['id']}", json={"parent_id": f2["id"]}).status_code == 400
    assert b1.patch(f"/project-folders/{f1['id']}", json={"parent_id": f1["id"]}).status_code == 400
    # Projekt verschieben: nur owner; viewer 403
    assert plain.patch(f"/projects/{pid}", json={"folder_id": None}).status_code == 403
    assert b1.patch(f"/projects/{pid}", json={"folder_id": "gibts-nicht"}).status_code == 404
    assert b1.patch(f"/projects/{pid}", json={"description": "d"}).json()["folder_id"] == f2["id"]
    # Loeschen von f1: Unterordner rueckt in die Wurzel, f2 behaelt Projekt
    assert b1.delete(f"/project-folders/{f1['id']}").status_code == 200
    got = {f["id"]: f for f in b1.get("/project-folders").json()}
    assert f1["id"] not in got and got[f2["id"]]["parent_id"] is None
    # Loeschen von f2: Projekt rueckt auf oberste Ebene (folder_id = NULL)
    f3 = b1.post("/project-folders", json={"name": "Mitte"}).json()
    assert b1.patch(f"/project-folders/{f2['id']}", json={"parent_id": f3["id"]}).json()["parent_id"] == f3["id"]
    assert b1.delete(f"/project-folders/{f3['id']}").status_code == 200
    assert b1.get(f"/project-folders").json()[0]["parent_id"] is None
    assert b1.delete(f"/project-folders/{f2['id']}").status_code == 200
    assert b1.get(f"/projects/{pid}").json()["folder_id"] is None
    # Verschieben zurueck per move_to_root / null
    f4 = b1.post("/project-folders", json={"name": "A"}).json()
    assert b1.patch(f"/projects/{pid}", json={"folder_id": f4["id"]}).json()["folder_id"] == f4["id"]
    assert b1.patch(f"/projects/{pid}", json={"folder_id": None}).json()["folder_id"] is None
    # Admin darf fremde Ordner loeschen
    assert admin.delete(f"/project-folders/{f4['id']}").status_code == 200


def test_plan_folder_rights(admin):
    a, b, c = _names()
    u1, _ = _user(admin, a, can_create_plans=True, roles=[])
    u2, _ = _user(admin, b, can_create_plans=True, roles=[])
    nope, _ = _user(admin, c, roles=[])
    assert nope.post("/folders", json={"name": "X"}).status_code == 403
    f = u1.post("/folders", json={"name": "Meiner"}).json()
    assert f["created_by"]
    # fremder Ordner -> 403 (auch mit can_create_plans)
    assert u2.patch(f"/folders/{f['id']}", json={"name": "Z"}).status_code == 403
    assert u2.delete(f"/folders/{f['id']}").status_code == 403
    assert nope.delete(f"/folders/{f['id']}").status_code == 403
    assert u1.patch(f"/folders/{f['id']}", json={"name": "Neu"}).json()["name"] == "Neu"
    # Ordner im Ordner eines anderen anlegen ist erlaubt (Anlegen = can_create_plans)
    sub = u2.post("/folders", json={"name": "Sub", "parent_id": f["id"]})
    assert sub.status_code == 201
    # Admin darf alles
    assert admin.patch(f"/folders/{sub.json()['id']}", json={"name": "A"}).status_code == 200
    assert admin.delete(f"/folders/{sub.json()['id']}").status_code == 200
    assert u1.delete(f"/folders/{f['id']}").status_code == 200
    # Alt-Ordner (created_by NULL): Admin + can_create_plans; sonst 403
    from app.db import SessionLocal
    from app.models import PlanFolder

    with SessionLocal() as db:
        old = PlanFolder(name="Alt", ordering=99)
        db.add(old)
        db.commit()
        oid = old.id
    assert nope.patch(f"/folders/{oid}", json={"name": "z"}).status_code == 403
    assert nope.delete(f"/folders/{oid}").status_code == 403
    assert u2.patch(f"/folders/{oid}", json={"name": "z"}).status_code == 200
    assert u1.delete(f"/folders/{oid}").status_code == 200


def test_activity_feed(world):
    w = world
    pid = w["pid"]
    tid = w["ed"].post(f"/projects/{pid}/tasks", json={"title": "Briefing"}).json()["id"]
    assert w["ed"].patch(f"/projects/{pid}/tasks/{tid}", json={"status": "doing", "assignee_id": w["bid"]}).status_code == 200
    assert w["ed"].patch(f"/projects/{pid}/tasks/{tid}", json={"priority": "high"}).status_code == 200
    w["ed"].post(f"/projects/{pid}/tasks/{tid}/move", json={"status": "review", "ordering": 0})

    feed = w["vw"].get(f"/projects/{pid}/activity", params={"task_id": tid}).json()
    kinds = [e["kind"] for e in feed]
    assert kinds.count("task.create") == 1
    for k in ("task.status", "task.assignee", "task.priority"):
        assert k in kinds
    assign = next(e for e in feed if e["kind"] == "task.assignee")
    assert assign["detail"]["new"] and assign["user_id"] == w["eid"]
    # neueste zuerst
    assert feed[0]["kind"] == "task.status" and feed[0]["detail"] == {"old": "doing", "new": "review"}

    summ = w["vw"].get(f"/projects/{pid}/activity/summary").json()
    me = next(r for r in summ if r["user_id"] == w["eid"])
    assert me["count"] >= 4

    # Außenstehende sehen nichts
    assert w["out"].get(f"/projects/{pid}/activity").status_code == 404

    # Löschen bleibt im Feed sichtbar
    w["ed"].delete(f"/projects/{pid}/tasks/{tid}")
    top = w["vw"].get(f"/projects/{pid}/activity").json()[0]
    assert top["kind"] == "task.delete" and top["target_title"] == "Briefing"


def test_task_thread_and_mentions(world, admin):
    w = world
    pid = w["pid"]
    tid = w["ed"].post(f"/projects/{pid}/tasks", json={"title": "Frage"}).json()["id"]
    base = f"/projects/{pid}/tasks/{tid}/comments"

    cands = w["vw"].get(f"/projects/{pid}/mentionables").json()
    types = {c["type"] for c in cands}
    assert {"user", "project"} <= types
    bh = next(c["handle"] for c in cands if c["id"] == w["bid"])
    assert all(c["id"] != w["oid"] for c in cands)  # Außenstehende nicht vorschlagen

    # Betrachter dürfen kommentieren
    r = w["vw"].post(base, json={"text": f"Hallo @{bh} und @projekt, siehe @gibtsnicht"})
    assert r.status_code == 201, r.text
    c = r.json()
    assert {(m["type"], m["id"]) for m in c["mentions"]} == {("user", w["bid"]), ("project", pid)}
    assert c["can_edit"] and c["user_label"]

    # Außenstehende kommen nicht heran
    assert w["out"].get(base).status_code == 404
    assert w["out"].post(base, json={"text": "x"}).status_code == 404

    # Bearbeiten nur eigene; Löschen: eigene oder Projekt-Eigentümer
    assert w["ed"].patch(f"{base}/{c['id']}", json={"text": "fremd"}).status_code == 403
    assert w["ed"].delete(f"{base}/{c['id']}").status_code == 403
    r = w["vw"].patch(f"{base}/{c['id']}", json={"text": "nur noch @projekt"})
    assert r.status_code == 200 and r.json()["edited_at"] and len(r.json()["mentions"]) == 1
    listed = w["builder"].get(base).json()
    assert len(listed) == 1 and listed[0]["can_delete"] and not listed[0]["can_edit"]

    # Eintrag im Aufgaben-Verlauf
    assert "task.comment" in [e["kind"] for e in w["ed"].get(f"/projects/{pid}/activity", params={"task_id": tid}).json()]

    assert w["builder"].delete(f"{base}/{c['id']}").status_code == 200
    assert w["ed"].get(base).json() == []


def test_mention_recipients(world):
    from app.db import SessionLocal
    from app.services.mentions import mention_recipients, resolve_mentions

    w = world
    with SessionLocal() as db:
        ms = resolve_mentions(db, "@projekt bitte", w["pid"])
        got = mention_recipients(db, w["pid"], ms, exclude=w["eid"])
        assert got == {w["bid"], w["vid"]}  # ohne Autor, ohne Außenstehende
