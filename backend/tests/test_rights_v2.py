"""Rechtesystem v2: Rollen, Freigabe pro Rolle, Ebenen, Phasen, Vererbung, Links, Archiv."""
import itertools

from fastapi.testclient import TestClient

from app.main import app
from conftest import _post, anon_get, anon_socket

PW = "pw-1234567890"
SIDC = "100310000011010000000000000000"
_n = itertools.count(1)


def _map(admin, map_id="rv"):
    admin.post("/api/maps", json={"id": map_id, "name": map_id, "url": "http://x.invalid/a.zip"})
    from app.db import SessionLocal
    from app.models import Map, now

    with SessionLocal() as db:
        m = db.get(Map, map_id)
        m.status, m.imported_at = "ready", now()
        db.commit()
    return map_id


def _user(admin, *roles):
    name = f"v2{next(_n)}x"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, "roles": list(roles)})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def _plan(admin, name="R", **kw):
    r = admin.post("/plans", json={"name": name, "map_id": _map(admin), **kw})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _release(admin, pid, *roles):
    r = admin.put(f"/plans/{pid}/release", json={"released": list(roles)})
    assert r.status_code == 200, r.text


def _phase(admin, pid, plane):
    return next(p for p in admin.get(f"/plans/{pid}/phases").json() if p["plane"] == plane)


def _send(client, pid, msg, want=None):
    """Eine Nachricht senden und die Antwort (Upsert/Delete oder Ablehnung) zurückgeben."""
    with client.websocket_connect(f"/plans/{pid}/live") as ws:
        ws.send_json(msg)
        kind = msg["type"].split(".")[0]
        while True:
            m = ws.receive_json()
            if m["type"] == "reject" or m["type"].startswith(kind + "."):
                return m


def _marker(client, pid, phase_id, x=1.0):
    return _send(client, pid, {"type": "marker.create", "cid": "c", "data": {
        "sidc": SIDC, "world_x": x, "world_y": 2.0, "phase_id": phase_id}})


def _xs(client, pid):
    return sorted(m["world_x"] for m in client.get(f"/plans/{pid}/snapshot").json()["markers"])


def test_role_grant_rules(admin):
    planner, _ = _user(admin, "planner")
    plain, uid = _user(admin)
    other_admin, aid = _user(admin, "admin")
    me = plain.get("/auth/me").json()
    assert me["roles"] == ["player"] and me["can_create_plans"] is False and me["grantable_roles"] == []
    assert planner.get("/auth/me").json()["grantable_roles"] == ["hq"]
    assert planner.patch(f"/api/admin/users/{uid}", json={"roles": ["hq"]}).status_code == 200
    planner.patch(f"/api/admin/users/{uid}", json={"roles": ["hq", "zeus"]})
    assert "zeus" not in plain.get("/auth/me").json()["roles"]  # Planer vergibt nur HQ
    assert other_admin.patch(f"/api/admin/users/{uid}", json={"roles": ["hq", "admin"]}).status_code == 403
    assert other_admin.patch(f"/api/admin/users/{uid}", json={"roles": ["zeus_lead"]}).status_code == 200
    roles = plain.get("/auth/me").json()["roles"]
    assert {"zeus", "zeus_lead"} <= set(roles) and "admin" not in roles  # Admin nur durch Local-Admin
    assert plain.patch(f"/api/admin/users/{aid}", json={"roles": []}).status_code == 403


def test_release_per_role_and_layers(admin):
    pid = _plan(admin)
    ph = {p: _phase(admin, pid, p)["id"] for p in ("player", "mb", "zeus", "planning")}
    for i, key in enumerate(("player", "mb", "zeus", "planning")):
        assert _marker(admin, pid, ph[key], i + 1)["type"] == "marker.upsert"

    player, _ = _user(admin)
    hq, _ = _user(admin, "hq")
    mb, _ = _user(admin, "mb")
    zeus, _ = _user(admin, "zeus")
    for c in (player, hq, mb, zeus):
        assert c.get(f"/plans/{pid}/snapshot").status_code == 403

    _release(admin, pid, "player")
    # Die Missionsplanung (4) ist für alle sichtbar, die den Plan öffnen dürfen
    assert _xs(player, pid) == [1, 4] and _xs(hq, pid) == [1, 4] and _xs(mb, pid) == [1, 4]
    assert _marker(player, pid, ph["player"], 9)["type"] == "reject"
    assert _marker(hq, pid, ph["player"], 5)["type"] == "marker.upsert"
    assert _marker(mb, pid, ph["mb"], 9)["type"] == "reject"  # Plan nicht für Missionsbau freigegeben

    _release(admin, pid, "player", "mb", "zeus")
    assert _xs(player, pid) == [1, 4, 5]
    assert _xs(mb, pid) == [1, 2, 4, 5]
    assert _xs(zeus, pid) == [1, 2, 3, 4, 5]
    for c in (player, hq, mb, zeus):  # sehen ja, ändern nein
        assert _marker(c, pid, ph["planning"], 9)["type"] == "reject"
    assert _xs(admin, pid) == [1, 2, 3, 4, 5]
    assert _marker(mb, pid, ph["mb"], 6)["type"] == "marker.upsert"
    assert _marker(mb, pid, ph["player"], 9)["type"] == "reject"
    assert _marker(zeus, pid, ph["mb"], 9)["type"] == "reject"
    assert _marker(zeus, pid, ph["zeus"], 7)["type"] == "marker.upsert"


def test_phase_rights_times_and_trash(admin):
    pid = _plan(admin)
    hq, _ = _user(admin, "hq")
    lead, _ = _user(admin, "mb_lead")
    mb, _ = _user(admin, "mb")
    _release(admin, pid, "player", "mb")
    first = _phase(admin, pid, "player")

    r = hq.post(f"/plans/{pid}/phases", json={"name": "HQ 2"})
    assert r.status_code == 201 and r.json()["plane"] == "player" and r.json()["start_at"] == first["end_at"]
    assert hq.post(f"/plans/{pid}/phases", json={"name": "x", "plane": "mb"}).status_code == 403
    assert mb.post(f"/plans/{pid}/phases", json={"name": "x", "plane": "mb"}).status_code == 403
    assert lead.post(f"/plans/{pid}/phases", json={"name": "B2", "plane": "mb"}).status_code == 201
    short = hq.post(f"/plans/{pid}/phases", json={
        "name": "kurz", "start_at": "2026-01-02T10:00:00Z", "end_at": "2026-01-02T10:01:00Z"}).json()
    assert short["end_at"].startswith("2026-01-02T10:05")  # mindestens 5 Minuten

    assert _marker(hq, pid, short["id"], 3)["type"] == "marker.upsert"
    assert hq.delete(f"/plans/{pid}/phases/{short['id']}").status_code == 200
    assert _xs(admin, pid) == []
    assert hq.delete(f"/plans/{pid}/phases/{short['id']}/purge").status_code == 403
    assert hq.post(f"/plans/{pid}/phases/{short['id']}/restore").status_code == 200
    assert _xs(admin, pid) == [3]


def test_inheritance(admin):
    source = _plan(admin, "Missionsplanung")
    target = _plan(admin, "Mission 1")
    planning = _phase(admin, source, "planning")["id"]
    assert _marker(admin, source, planning, 11)["type"] == "marker.upsert"
    hq, _ = _user(admin, "hq")
    player, _ = _user(admin)
    _release(admin, target, "player")

    cands = admin.get(f"/plans/{target}/inherit/candidates")
    assert cands.status_code == 200
    assert hq.post(f"/plans/{target}/inherit", json={"phase_ids": [planning]}).status_code == 403
    r = admin.post(f"/plans/{target}/inherit", json={"phase_ids": [planning]})
    assert r.status_code == 201, r.text

    snap = player.get(f"/plans/{target}/snapshot").json()
    assert [(m["world_x"], m["inherited"]) for m in snap["markers"]] == [(11, "global")]
    assert player.get(f"/plans/{source}/snapshot").status_code == 403  # Quelle bleibt unsichtbar
    mid = snap["markers"][0]["id"]
    assert _send(hq, target, {"type": "marker.move", "id": mid, "world_x": 1, "world_y": 1})["type"] == "reject"
    moved = _send(admin, target, {"type": "marker.move", "id": mid, "world_x": 12, "world_y": 1})
    assert moved["type"] == "marker.upsert"
    assert _xs(admin, source) == [12]  # Änderung landet im Ursprung
    assert admin.get(f"/plans/{target}/inherit/affected/{planning}").json()["count"] >= 1

    # Ursprung endgültig weg -> Erbe behält eine feste Kopie
    admin.delete(f"/plans/{source}")
    assert _xs(player, target) == [12]
    assert admin.delete(f"/plans/{source}/purge").status_code == 200
    assert _xs(player, target) == [12]


def test_links(admin, client):
    pid = _plan(admin)
    hq, hq_id = _user(admin, "hq")
    player, _ = _user(admin)
    mb, _ = _user(admin, "mb")
    ph = _phase(admin, pid, "player")["id"]
    _marker(admin, pid, ph, 1)
    _marker(admin, pid, _phase(admin, pid, "mb")["id"], 2)

    _release(admin, pid, "player")
    assert player.post(f"/plans/{pid}/shares", json={}).status_code == 403
    assert mb.post(f"/plans/{pid}/shares", json={}).status_code == 403
    assert hq.post(f"/plans/{pid}/shares", json={"layers": ["mb"], "all_phases": True}).status_code == 400
    r = hq.post(f"/plans/{pid}/shares", json={"layers": ["player"], "all_phases": True, "can_write": True})
    assert r.status_code == 201, r.text
    tok = r.json()["token"]
    assert r.json()["state"] == "active" and r.json()["expires_at"]
    assert [s["token"] for s in hq.get("/shares/mine").json()] == [tok]

    anon = TestClient(app)
    data = anon.get(f"/public/plans/{tok}").json()
    assert [m["world_x"] for m in data["markers"]] == [1] and data["readonly"] is False

    _release(admin, pid)  # Freigabe weg -> Link ruht und sagt warum
    gone = anon.get(f"/public/plans/{tok}")
    assert gone.status_code >= 400 and gone.json()["detail"]["state"] == "unreleased"
    _release(admin, pid, "player")
    assert anon.get(f"/public/plans/{tok}").status_code == 200

    admin.patch(f"/api/admin/users/{hq_id}", json={"roles": []})  # Ersteller verliert die Rolle
    assert anon.get(f"/public/plans/{tok}").json()["detail"]["state"] == "no_access"


def test_archive(admin):
    pid = _plan(admin)
    hq, _ = _user(admin, "hq")
    _release(admin, pid, "player")
    assert hq.post(f"/plans/{pid}/archive").status_code == 403
    assert admin.post(f"/plans/{pid}/archive").status_code == 200
    assert hq.get(f"/plans/{pid}/snapshot").status_code == 403
    assert pid in [p["id"] for p in admin.get("/plans", params={"archived": True}).json()]
    assert pid not in [p["id"] for p in admin.get("/plans").json()]
    assert _marker(admin, pid, _phase(admin, pid, "player")["id"])["type"] == "reject"
    assert admin.post(f"/plans/{pid}/unarchive", json={"relink": False}).status_code == 200
    assert hq.get(f"/plans/{pid}/snapshot").status_code == 200


def test_new_plan_needs_start(admin):
    """Ohne die Automatik der Testhilfe: erst der Missionsbeginn legt die Phasen an."""
    _map(admin)
    pid = _post(admin, "/plans", json={"name": "Neu", "map_id": "rv"}).json()["id"]
    snap = admin.get(f"/plans/{pid}/snapshot").json()
    assert snap["needs_start"] is True and snap["phases"] == []
    with admin.websocket_connect(f"/plans/{pid}/live") as ws:
        ws.send_json({"type": "marker.create", "cid": "c", "data": {"sidc": SIDC, "world_x": 1, "world_y": 1}})
        msg = ws.receive_json()
        while msg["type"] in ("hello", "presence.join"):
            msg = ws.receive_json()
        assert msg["type"] == "reject"
    r = admin.post(f"/plans/{pid}/start", json={"at": "2026-03-01T19:00:00Z"})
    assert r.status_code == 201, r.text
    snap = admin.get(f"/plans/{pid}/snapshot").json()
    assert snap["needs_start"] is False
    assert sorted(p["plane"] for p in snap["phases"]) == ["mb", "planning", "player", "zeus"]

    hq, uid = _user(admin, "hq")
    assert admin.patch(f"/api/admin/users/{uid}", json={"can_create_plans": True}).status_code == 200
    own = _post(hq, "/plans", json={"name": "HQ", "map_id": "rv"}).json()["id"]
    assert hq.post(f"/plans/{own}/start", json={"at": "2026-03-01T19:00:00Z"}).status_code == 201
    assert [p["plane"] for p in hq.get(f"/plans/{own}/phases").json()] == ["player"]


def test_briefing_and_home(admin):
    pid = _plan(admin, "Briefing")
    hq, _ = _user(admin, "hq")
    player, _ = _user(admin)
    zeus, _ = _user(admin, "zeus")
    _release(admin, pid, "player", "zeus")

    assert [b["kind"] for b in player.get(f"/plans/{pid}/briefings").json()] == ["opord"]
    assert player.get(f"/plans/{pid}/briefings/zeus").status_code == 404
    assert player.put(f"/plans/{pid}/briefings/opord", json={"blocks": []}).status_code == 403
    assert zeus.get(f"/plans/{pid}/briefings/zeus").status_code == 200
    assert zeus.put(f"/plans/{pid}/briefings/zeus", json={"blocks": []}).status_code == 403
    first = player.get(f"/plans/{pid}/briefings/opord").json()
    assert first["saved"] is False and first["blocks"]
    r = hq.put(f"/plans/{pid}/briefings/opord", json={"blocks": [{"type": "field", "title": "Feind", "text": "x"}]})
    assert r.status_code == 200, r.text
    assert player.get(f"/plans/{pid}/briefings/opord").json()["blocks"][0]["text"] == "x"

    player.get(f"/plans/{pid}/snapshot")
    home = player.get("/home").json()
    assert pid in [x["plan_id"] for x in home["recent"]] and pid in [x["plan_id"] for x in home["shared"]]
    assert home["stale"] == []


def test_role_chats_and_mentions(admin):
    plain, _ = _user(admin)
    zeus, zid = _user(admin, "zeus_lead")  # Unterrolle zählt zur Grundrolle
    assert "zeus" in plain.get("/chat/users").json()["roles"]
    r = plain.post("/chat/conversations", json={"kind": "group", "name": "Zeus", "source_type": "role", "source_id": "zeus"})
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    assert zid in [m["user_id"] for m in zeus.get(f"/chat/conversations/{cid}/members").json()]
    msg = plain.post(f"/chat/conversations/{cid}/messages", json={"text": "Hallo @zeus"}).json()
    assert [(m["type"], m["id"]) for m in msg["mentions"]] == [("role", "zeus")]


def test_briefing_save_has_timezone(admin):
    pid = _plan(admin)
    doc = admin.put(f"/plans/{pid}/briefings/opord", json={"blocks": [{"type": "heading", "title": "Lage"}]})
    assert doc.status_code == 200, doc.text
    assert doc.json()["updated_at"].endswith("+00:00")
    assert admin.get(f"/plans/{pid}/briefings/opord").json()["blocks"][0]["title"] == "Lage"


def test_orbat_markers_only_for_managers(admin):
    pid = _plan(admin)
    orbat = admin.post("/api/orbats", json={"name": "Alpha"})
    assert orbat.status_code == 201, orbat.text
    oid = orbat.json()["id"]
    node = admin.post(f"/api/orbats/{oid}/nodes", json={"name": "1st", "qty_planned": 8}).json()["id"]
    ph = _phase(admin, pid, "player")["id"]
    hq, _ = _user(admin, "hq")
    _release(admin, pid, "player")

    assert hq.post(f"/plans/{pid}/orbats", json={"orbat_id": oid}).status_code == 403
    assert admin.post(f"/plans/{pid}/orbats", json={"orbat_id": oid}).status_code == 201
    create = {"type": "marker.create", "cid": "c", "data": {
        "phase_id": ph, "sidc": SIDC, "world_x": 1, "world_y": 1, "orbat_node_id": node}}
    assert _send(hq, pid, create)["type"] == "reject"
    placed = _send(admin, pid, create)
    assert placed["type"] == "marker.upsert", placed
    mid = placed["marker"]["id"]
    assert _send(hq, pid, {"type": "marker.move", "id": mid, "world_x": 2, "world_y": 2})["type"] == "reject"
    assert _send(hq, pid, {"type": "marker.delete", "id": mid})["type"] == "reject"
    assert _send(admin, pid, {"type": "marker.move", "id": mid, "world_x": 3, "world_y": 3})["type"] == "marker.upsert"


def test_inherit_outgoing(admin):
    source = _plan(admin, "Grob")
    target = _plan(admin, "Einsatz")
    hq, _ = _user(admin, "hq")
    _release(admin, source, "player")
    assert hq.get(f"/plans/{source}/inherit/outgoing").status_code == 403
    out = admin.get(f"/plans/{source}/inherit/outgoing").json()
    assert {p["layer"] for p in out["phases"]} == {"planning", "player", "mb", "zeus"}
    assert target in [t["id"] for t in out["targets"]] and source not in [t["id"] for t in out["targets"]]
    ids = [p["phase_id"] for p in out["phases"] if p["layer"] in ("planning", "mb")]
    assert admin.post(f"/plans/{target}/inherit", json={"phase_ids": ids}).status_code == 201
    heirs = [h["plan_id"] for p in admin.get(f"/plans/{source}/inherit/outgoing").json()["phases"] for h in p["heirs"]]
    assert heirs == [target, target]



def test_placed_project_content(admin, client):
    """Zeus liest platzierte Projektinhalte über den Plan, ohne Zugriff auf das Projekt."""
    proj = admin.post("/projects", json={"name": "Inhalte"}).json()["id"]
    doc = admin.post(f"/projects/{proj}/docs", json={"space": "builder", "kind": "doc", "name": "Funkspruch"}).json()["id"]
    hidden = admin.post(f"/projects/{proj}/docs", json={"space": "builder", "kind": "doc", "name": "Geheim"}).json()["id"]
    pid = _plan(admin, "Platziert", project_id=proj)
    admin.post(f"/plans/{pid}/start", json={"at": "2030-01-01T10:00:00Z"})
    _release(admin, pid, "player", "zeus")
    zeus, _ = _user(admin, "zeus")
    player, _ = _user(admin)
    phase = _phase(admin, pid, "zeus")["id"]
    r = _send(admin, pid, {"type": "annotation.create", "cid": "a", "data": {
        "world_x": 1, "world_y": 1, "phase_id": phase, "text": "{{doc:%s}}" % doc}})
    assert r["type"] == "annotation.upsert", r

    assert zeus.get(f"/projects/{proj}/docs/{doc}").status_code in (403, 404)
    assert [x["label"] for x in zeus.get(f"/plans/{pid}/content").json()] == ["Funkspruch"]
    assert zeus.get(f"/plans/{pid}/content/doc/{doc}").status_code == 200
    assert zeus.get(f"/plans/{pid}/content/doc/{hidden}").status_code == 404
    assert player.get(f"/plans/{pid}/content").json() == []  # Zeus-Ebene bleibt für Spieler zu

    link = admin.post(f"/plans/{pid}/shares", json={"layers": ["zeus"], "all_phases": True}).json()["token"]
    assert anon_get(client, f"/public/plans/{link}/content/doc/{doc}").status_code == 200


def test_api_keys_and_player_view(admin):
    player, uid = _user(admin)
    assert player.post("/api/tokens", json={"name": "x"}).status_code == 403
    mb, mid = _user(admin, "mb")
    r = mb.post("/api/tokens", json={"name": "x"})
    assert r.status_code == 201, r.text
    head = {"Authorization": "Bearer " + r.json()["token"]}
    anon = TestClient(app)
    assert anon.get("/api/client/ping", headers=head).status_code == 200
    assert admin.patch(f"/api/admin/users/{mid}", json={"roles": []}).status_code == 200
    assert anon.get("/api/client/ping", headers=head).status_code == 401  # Rechte werden live geprüft

    pid = _plan(admin, "Stärke")
    orbat = admin.post("/api/orbats", json={"name": "Feind", "affiliation": "hostile"}).json()["id"]
    admin.post(f"/api/orbats/{orbat}/nodes", json={"name": "Zug", "qty_planned": 30})
    assert admin.post(f"/plans/{pid}/orbats", json={"orbat_id": orbat}).status_code == 201
    assert len(admin.get(f"/plans/{pid}/orbats").json()[0]["nodes"]) == 1
    assert admin.get(f"/plans/{pid}/orbats?view=player").json()[0]["nodes"] == []


def test_edit_inherited_keeps_origin_phase(admin):
    """Speichern eines geerbten Objekts schickt die aktuelle Phase mit; es bleibt im Ursprung."""
    src = _plan(admin, "Ursprung")
    dst = _plan(admin, "Erbt")
    for p in (src, dst):
        admin.post(f"/plans/{p}/start", json={"at": "2030-01-01T10:00:00Z"})
    origin = _phase(admin, src, "planning")["id"]
    assert admin.post(f"/plans/{dst}/inherit", json={"phase_ids": [origin]}).status_code in (200, 201)
    made = _send(admin, dst, {"type": "annotation.create", "cid": "a", "data": {
        "world_x": 1, "world_y": 1, "phase_id": origin, "text": ""}})
    assert made["type"] == "annotation.upsert", made
    r = _send(admin, dst, {"type": "annotation.modify", "id": made["annotation"]["id"], "data": {
        "text": "Neu", "phase_id": _phase(admin, dst, "planning")["id"], "extra_phase_ids": []}})
    assert r["type"] == "annotation.upsert", r
    note = admin.get(f"/plans/{src}/snapshot").json()["annotations"][0]
    assert note["text"] == "Neu" and note["phase_id"] == origin


def test_local_admin_has_every_role(admin):
    me = admin.get("/auth/me").json()
    assert {"hq", "mb", "mb_lead", "zeus", "zeus_lead", "planner", "admin", "technician", "local_admin"} <= set(me["roles"])


def test_briefing_templates(admin):
    pid = _plan(admin, name="Vorlagen")
    hq, _ = _user(admin, "hq")
    hq2, _ = _user(admin, "hq")
    player, _ = _user(admin)
    _release(admin, pid, "player")
    url = f"/plans/{pid}/briefings/opord/templates"
    body = {"name": "Standard Airborne", "blocks": [{"type": "text", "title": "ROE", "text": "abc", "image_id": "x" * 32}]}
    r = hq.post(url, json=body)
    assert r.status_code == 200, r.text
    tid = r.json()["id"]
    assert r.json()["blocks"][0]["image_id"] == "" and r.json()["created_by"]
    assert hq.post(url, json=body).status_code == 409
    assert hq.post(url + "?replace=true", json=body).status_code == 200
    seen = hq2.get(url).json()
    assert [t["id"] for t in seen] == [tid] and seen[0]["can_change"] is False
    assert hq2.post(url + "?replace=true", json=body).status_code == 403
    assert hq2.delete(f"{url}/{tid}").status_code == 403
    assert player.get(url).status_code == 403
    assert admin.delete(f"{url}/{tid}").status_code == 200


def test_orbat_shares_by_role_read_and_move(admin):
    pid = _plan(admin, name="Bewegen")
    hq, _ = _user(admin, "hq")
    _release(admin, pid, "player")
    oid = admin.post("/api/orbats", json={"name": "Bluefor"}).json()["id"]
    node = admin.post(f"/api/orbats/{oid}/nodes", json={"name": "1st"}).json()["id"]
    assert admin.post(f"/plans/{pid}/orbats", json={"orbat_id": oid}).status_code == 201
    ph = _phase(admin, pid, "player")["id"]
    m = _send(admin, pid, {"type": "marker.create", "data": {"phase_id": ph, "world_x": 1.0, "world_y": 1.0, "sidc": "1" * 30,
                                                           "orbat_node_id": node}}, "marker.upsert")["marker"]["id"]
    move = {"type": "marker.move", "id": m, "world_x": 7.0, "world_y": 1.0}
    assert hq.get("/api/orbats").status_code == 403
    assert _send(hq, pid, move, "reject")["type"] == "reject"

    share = lambda can_move: admin.put(f"/api/orbats/{oid}/acl", json=[
        {"subject_type": "role", "subject_id": "hq", "can_move": can_move}])
    assert share(False).status_code == 200
    assert [o["id"] for o in hq.get("/api/orbats").json()] == [oid]
    assert hq.get("/auth/me").json()["has_orbats"] is True
    assert _send(hq, pid, move, "reject")["type"] == "reject"

    assert share(True).status_code == 200
    assert node in hq.get(f"/plans/{pid}/snapshot").json()["movable_orbat_nodes"]
    assert _send(hq, pid, move, "marker.upsert")["marker"]["world_x"] == 7.0
    for msg in ({"type": "marker.modify", "id": m, "data": {"unit_text": "x"}}, {"type": "marker.delete", "id": m}):
        assert _send(hq, pid, msg, "reject")["type"] == "reject"
    assert hq.patch(f"/api/orbats/{oid}/nodes/{node}", json={"name": "neu"}).status_code == 403


def test_orbat_symbol_change_reaches_markers(admin):
    pid = _plan(admin, name="Symbol")
    oid = admin.post("/api/orbats", json={"name": "S"}).json()["id"]
    old, new, own = "10031000001211000000", "10031000001212000000", "10031000001213000000"
    node = admin.post(f"/api/orbats/{oid}/nodes", json={"name": "1st", "sidc": old}).json()
    assert admin.post(f"/plans/{pid}/orbats", json={"orbat_id": oid}).status_code == 201
    ph = _phase(admin, pid, "player")["id"]
    ids = [_send(admin, pid, {"type": "marker.create", "data": {
        "phase_id": ph, "world_x": 1.0, "world_y": 1.0, "sidc": sidc, "orbat_node_id": node["id"]}},
        "marker.upsert")["marker"]["id"] for sidc in (node["sidc"], own)]
    assert admin.patch(f"/api/orbats/{oid}/nodes/{node['id']}", json={"sidc": new}).status_code == 200
    got = {m["id"]: m["sidc"] for m in admin.get(f"/plans/{pid}/snapshot").json()["markers"]}
    assert got[ids[0]][10:16] == new[10:16] and got[ids[1]][10:16] == own[10:16]


def test_orbat_seven_affiliations(admin):
    """Alle sieben Identitäten sind wählbar; das Symbol jeder Einheit folgt der Seite."""
    digits = {"pending": "0", "unknown": "1", "assumed": "2", "friend": "3", "neutral": "4", "suspect": "5", "hostile": "6"}
    for name, digit in digits.items():
        r = admin.post("/api/orbats", json={"name": name, "affiliation": name})
        assert r.status_code == 201, r.text
        node = admin.post(f"/api/orbats/{r.json()['id']}/nodes", json={"name": "x", "sidc": "16031000001211000000"}).json()
        assert node["sidc"][3] == digit, name
    # Unbekannte Werte fallen wie bisher auf „Freund“ zurück
    assert admin.post("/api/orbats", json={"name": "x", "affiliation": "other"}).json()["affiliation"] == "friend"


def test_release_only_planner_admin_creator(admin):
    """Freigeben: Planer/Admin und Ersteller; Führungen nicht (sie könnten sich aussperren)."""
    pid = _plan(admin)
    _release(admin, pid, "player", "mb", "zeus")
    for role in ((), ("hq",), ("mb",), ("mb_lead",), ("zeus",), ("zeus_lead",)):
        member, uid = _user(admin, *role)
        assert member.get(f"/plans/{pid}/snapshot").json()["access"]["release"] == []
        assert member.put(f"/plans/{pid}/release", json={"released": []}).status_code == 403
        listed = next(p for p in member.get("/plans").json() if p["id"] == pid)
        assert listed["release"] == [] and listed["can_link"] is bool(role and role[0] in ("hq", "mb_lead", "zeus_lead"))
    assert admin.patch(f"/api/admin/users/{uid}", json={"can_create_plans": True}).status_code == 200
    own = member.post("/plans", json={"name": "Eigen", "map_id": _map(admin), "released": ["player"]})
    assert own.status_code == 201, own.text
    access = member.get(f"/plans/{own.json()['id']}/snapshot").json()["access"]
    assert "hq" in access["roles"] and access["release"] == ["mb", "player", "zeus"] and access["can_link"] is True


def test_phase_notes_follow_write_right(admin):
    pid = _plan(admin)
    _release(admin, pid, "player", "mb", "zeus")
    mine = {"hq": "player", "mb": "mb", "mb_lead": "mb", "zeus": "zeus", "zeus_lead": "zeus"}
    for role in ("", "hq", "mb", "mb_lead", "zeus", "zeus_lead"):
        c, _ = _user(admin, *([role] if role else []))
        for layer in ("player", "mb", "zeus"):
            ph = _phase(admin, pid, layer)["id"]
            want = 200 if mine.get(role) == layer else 403
            assert c.patch(f"/plans/{pid}/phases/{ph}", json={"notes": "x"}).status_code == want, (role, layer)
    zeus, _ = _user(admin, "zeus")  # Name und Zeit bleiben Sache der Führung
    ph = _phase(admin, pid, "zeus")["id"]
    assert zeus.patch(f"/plans/{pid}/phases/{ph}", json={"notes": "y", "name": "Neu"}).status_code == 403


def test_link_write_per_layer(admin):
    pid = _plan(admin)
    _release(admin, pid, "player", "mb")
    lead, _ = _user(admin, "mb_lead")
    body = {"layers": ["player", "mb"], "all_phases": True}
    assert lead.post(f"/plans/{pid}/shares", json={**body, "write_layers": ["player"]}).status_code == 400
    r = lead.post(f"/plans/{pid}/shares", json={**body, "write_layers": ["mb"]})
    assert r.status_code == 201, r.text
    tok = r.json()["token"]
    assert r.json()["write_layers"] == ["mb"] and r.json()["can_write"] is True
    access = TestClient(app).get(f"/public/plans/{tok}").json()["access"]
    assert "mb" in access["write"] and "player" not in access["write"] and "player" in access["read"]
    changed = lead.patch(f"/plans/{pid}/shares/{tok}", json={"layers": ["player"]}).json()
    assert changed["write_layers"] == [] and changed["can_write"] is False
