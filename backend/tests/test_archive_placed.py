"""Archivstand, platzierte Projektinhalte, Projekt-Papierkorb, Klonen und Versionen mit OPORD."""
from test_rights_v2 import SIDC, _phase, _plan, _release, _send, _user, _xs
from test_rights_v2 import _marker


def _doc(admin, proj, name="Funkspruch", content="alt"):
    r = admin.post(f"/projects/{proj}/docs", json={"kind": "doc", "name": name, "content": content})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _project(admin):
    return admin.post("/projects", json={"name": "P"}).json()["id"]


def _note(client, pid, phase, text):
    return _send(client, pid, {"type": "annotation.create", "cid": "a", "data": {
        "world_x": 1, "world_y": 1, "phase_id": phase, "text": text}})


def _content(client, pid, doc):
    r = client.get(f"/plans/{pid}/content/doc/{doc}")
    return r.json()["text"] if r.status_code == 200 else r.status_code


def _orbat(admin, name="Alpha"):
    oid = admin.post("/api/orbats", json={"name": name}).json()["id"]
    top = admin.post(f"/api/orbats/{oid}/nodes", json={"name": "Zug", "qty_planned": 8}).json()["id"]
    sub = admin.post(f"/api/orbats/{oid}/nodes", json={"name": "Trupp", "qty_planned": 4, "parent_id": top}).json()["id"]
    return oid, top, sub


def _unit(admin, pid, phase, node):
    r = _send(admin, pid, {"type": "marker.create", "cid": "c", "data": {
        "phase_id": phase, "sidc": SIDC, "world_x": 1, "world_y": 1, "orbat_node_id": node}})
    assert r["type"] == "marker.upsert", r
    return r["marker"]["id"]


def test_only_managers_release_content(admin):
    proj = _project(admin)
    doc, other = _doc(admin, proj), _doc(admin, proj, "Zweites")
    pid = _plan(admin, "Freigabe", project_id=proj)
    ph = _phase(admin, pid, "player")["id"]
    hq, _ = _user(admin, "hq")
    planner, plid = _user(admin, "planner")
    _release(admin, pid, "player")

    # HQ schreibt den Code hinein: nichts wird freigegeben, auch nicht über ein mitgeschicktes Feld
    mine = _send(hq, pid, {"type": "annotation.create", "cid": "a", "data": {
        "world_x": 1, "world_y": 1, "phase_id": ph, "text": "{{doc:%s}}" % doc, "placed": ["doc:" + doc]}})["annotation"]
    assert mine["placed"] == [] and _content(hq, pid, doc) == 404
    r = _send(hq, pid, {"type": "annotation.modify", "id": mine["id"], "data": {"placed": ["doc:" + doc], "text": "{{doc:%s}} x" % doc}})
    assert r["annotation"]["placed"] == [] and _content(hq, pid, doc) == 404
    # Ein Planer speichert dieselbe Notiz mit einem weiteren Code: nur sein eigener zählt
    r = _send(planner, pid, {"type": "annotation.modify", "id": mine["id"], "data": {"text": "{{doc:%s}} {{doc:%s}}" % (doc, other)}})
    assert r["annotation"]["placed"] == ["doc:" + other]
    assert _content(hq, pid, doc) == 404 and _content(hq, pid, other) == "alt"
    # Diese Notiz ist jetzt für HQ gesperrt: ändern, verschieben, löschen
    for msg in ({"type": "annotation.modify", "data": {"text": "weg"}}, {"type": "annotation.move", "world_x": 5, "world_y": 5},
                {"type": "annotation.delete"}):
        assert _send(hq, pid, {**msg, "id": mine["id"]})["type"] == "reject", msg
    # Der Planer verliert seine Rolle: der Inhalt bleibt lesbar
    admin.patch(f"/api/admin/users/{plid}", json={"roles": []})
    assert _content(hq, pid, other) == "alt"


def test_placed_content_survives_inheritance_and_project_trash(admin):
    proj = _project(admin)
    doc = _doc(admin, proj)
    src = _plan(admin, "Quelle", project_id=proj)
    dst = _plan(admin, "Erbe")
    ph = _phase(admin, src, "player")["id"]
    assert _note(admin, src, ph, "{{doc:%s}}" % doc)["annotation"]["placed"] == ["doc:" + doc]
    assert admin.post(f"/plans/{dst}/inherit", json={"phase_ids": [ph]}).status_code == 201
    hq, _ = _user(admin, "hq")
    _release(admin, dst, "player")
    assert _content(hq, dst, doc) == "alt"

    assert admin.get(f"/projects/{proj}/usage").json()["placed"] == 1
    admin.delete(f"/projects/{proj}")
    assert _content(hq, dst, doc) == "alt"
    assert admin.delete(f"/projects/{proj}/purge").status_code == 200
    assert _content(hq, dst, doc) == "alt" and _content(admin, src, doc) == "alt"
    # Auch ein Klon nimmt die feste Kopie mit
    clone = admin.post(f"/plans/{src}/clone", json={"name": "Klon"}).json()["id"]
    assert _content(admin, clone, doc) == "alt"
    admin.delete(f"/plans/{src}")
    admin.delete(f"/plans/{src}/purge")
    assert _content(admin, clone, doc) == "alt" and _content(hq, dst, doc) == "alt"


def test_images_inside_placed_doc(admin):
    proj = _project(admin)
    pid = _plan(admin, "Bilder", project_id=proj)
    ph = _phase(admin, pid, "player")["id"]
    png = (b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + (1).to_bytes(4, "big") * 2 + b"\x08\x06\x00\x00\x00" + b"0" * 20)
    linked, coded, other = (admin.post(f"/plans/{pid}/images?phase_id={ph}", content=png).json()["id"] for _ in range(3))
    doc = _doc(admin, proj, content="![Karte](/plans/%s/images/%s/raw) {{img:%s}} [x](/plans/%s/images/%s/raw)" % (pid, linked, coded, pid, other))
    _note(admin, pid, ph, "{{doc:%s}}" % doc)
    hq, _ = _user(admin, "hq")
    _release(admin, pid, "player")
    assert [hq.get(f"/plans/{pid}/content/img/{i}").status_code for i in (linked, coded, other)] == [200, 200, 404]


def _archive_world(admin):
    proj = _project(admin)
    doc = _doc(admin, proj)
    src = _plan(admin, "Quelle")
    pid = _plan(admin, "Einsatz", project_id=proj)
    sph = _phase(admin, src, "player")["id"]
    _marker(admin, src, sph, 11.0)
    admin.post(f"/plans/{pid}/inherit", json={"phase_ids": [sph]})
    ph = _phase(admin, pid, "player")["id"]
    _note(admin, pid, ph, "{{doc:%s}}" % doc)
    oid, _top, node = _orbat(admin)
    admin.post(f"/plans/{pid}/orbats", json={"orbat_id": oid})
    _unit(admin, pid, ph, node)
    assert admin.post(f"/plans/{pid}/archive").status_code == 200
    # Danach ändert sich alles an den Quellen
    _marker(admin, src, sph, 12.0)
    assert admin.patch(f"/projects/{proj}/docs/{doc}", json={"content": "neu"}).status_code == 200
    assert admin.patch(f"/api/orbats/{oid}/nodes/{node}", json={"name": "Umbenannt"}).status_code == 200
    return proj, doc, src, pid, oid, node


def _names(admin, pid):
    return sorted(n["name"] for o in admin.get(f"/plans/{pid}/orbats").json() for n in o["nodes"])


def test_archive_keeps_state(admin):
    proj, doc, src, pid, oid, _node = _archive_world(admin)
    assert _xs(admin, pid) == [1.0, 11.0]
    assert _content(admin, pid, doc) == "alt"
    assert _names(admin, pid) == ["Trupp", "Zug"]
    copy = admin.get(f"/plans/{pid}/orbats").json()[0]["id"]
    assert copy != oid and copy not in [o["id"] for o in admin.get("/api/orbats").json()]
    assert admin.post(f"/api/orbats/{copy}/nodes", json={"name": "x"}).status_code == 403
    info = admin.get(f"/plans/{pid}/archive").json()
    assert info["can_relink"] and info["orbats"] == 1 and info["contents"] == 1 and info["lost"] == []


def test_unarchive_old_state(admin):
    proj, doc, src, pid, oid, _node = _archive_world(admin)
    assert admin.post(f"/plans/{pid}/unarchive", json={"relink": False}).status_code == 200
    assert _xs(admin, pid) == [1.0, 11.0] and _content(admin, pid, doc) == "alt"
    assert _names(admin, pid) == ["Trupp", "Zug"]
    copy = admin.get(f"/plans/{pid}/orbats").json()[0]
    assert copy["id"] != oid and copy["id"] in [o["id"] for o in admin.get("/api/orbats").json()]


def test_unarchive_relink(admin):
    proj, doc, src, pid, oid, node = _archive_world(admin)
    assert admin.post(f"/plans/{pid}/unarchive", json={"relink": True}).status_code == 200
    assert _xs(admin, pid) == [1.0, 11.0, 12.0] and _content(admin, pid, doc) == "neu"
    assert [o["id"] for o in admin.get(f"/plans/{pid}/orbats").json()] == [oid]
    assert _names(admin, pid) == ["Umbenannt", "Zug"]
    marks = admin.get(f"/plans/{pid}/snapshot").json()["markers"]
    assert node in [m.get("orbat_node_id") for m in marks]


def test_relink_with_trashed_source_keeps_copy(admin):
    _proj, _doc_, src, pid, _oid, _node = _archive_world(admin)
    admin.delete(f"/plans/{src}")
    assert admin.get(f"/plans/{pid}/archive").json()["lost"]
    assert admin.post(f"/plans/{pid}/unarchive", json={"relink": True}).status_code == 200
    assert _xs(admin, pid) == [1.0, 11.0]


def test_archive_is_locked(admin):
    proj, doc, src, pid, oid, _node = _archive_world(admin)
    ph = _phase(admin, pid, "player")["id"]
    sph = _phase(admin, src, "mb")["id"]
    blocked = [
        admin.patch(f"/plans/{pid}", json={"h_hour": "2030-01-01T10:00:00Z"}),
        admin.put(f"/plans/{pid}/release", json={"released": ["player"]}),
        admin.post(f"/plans/{pid}/inherit", json={"phase_ids": [sph]}),
        admin.post(f"/plans/{pid}/versions", json={"label": "x"}),
        admin.post(f"/plans/{pid}/layers", json={"name": "x"}),
        admin.post(f"/plans/{pid}/phases", json={"name": "x", "layer": "player"}),
        admin.patch(f"/plans/{pid}/phases/{ph}", json={"name": "x"}),
        admin.delete(f"/plans/{pid}/phases/{ph}"),
        admin.post(f"/plans/{pid}/orbats", json={"orbat_id": oid}),
        admin.put(f"/plans/{pid}/briefings/opord", json={"blocks": []}),
    ]
    assert [r.status_code for r in blocked] == [403] * len(blocked), [r.text for r in blocked]
    assert admin.post(f"/plans/{pid}/shares", json={"layers": ["player"], "all_phases": True}).status_code == 403
    assert admin.patch(f"/plans/{pid}", json={"name": "Neuer Name"}).status_code == 200
    folder = admin.post("/folders", json={"name": "F", "project_id": proj}).json()["id"]
    assert admin.post(f"/plans/{pid}/move", json={"folder_id": folder}).status_code == 200
    clone = admin.post(f"/plans/{pid}/clone", json={"name": "Klon"})
    assert clone.status_code == 201, clone.text
    cid = clone.json()["id"]
    assert [o["id"] for o in admin.get(f"/plans/{cid}/orbats").json()] == [oid]  # Klon hängt am Original
    assert admin.delete(f"/plans/{pid}").status_code == 200
    assert admin.delete(f"/plans/{pid}/purge").status_code == 200
    from app.db import SessionLocal
    from app.models import Orbat, PlacedCopy

    with SessionLocal() as db:
        assert db.query(Orbat).filter(Orbat.archive_plan_id == pid).count() == 0
        assert db.query(PlacedCopy).filter(PlacedCopy.plan_id == pid).count() == 0


def test_archive_takes_objects_of_extra_phases_once(admin):
    src, pid = _plan(admin, "Quelle"), _plan(admin, "Erbe")
    first = _phase(admin, src, "player")["id"]
    r = admin.post(f"/plans/{src}/phases", json={"name": "Zwei", "layer": "player"})
    assert r.status_code == 201, r.text
    second = next(p["id"] for p in admin.get(f"/plans/{src}/phases").json() if p["name"] == "Zwei")
    r = _send(admin, src, {"type": "marker.create", "cid": "c", "data": {
        "sidc": SIDC, "world_x": 7.0, "world_y": 2.0, "phase_id": first, "extra_phase_ids": [second]}})
    assert r["marker"]["extra_phase_ids"] == [second], r
    # Nur die Zusatzphase wird geerbt: der Marker muss trotzdem ins Archiv
    admin.post(f"/plans/{pid}/inherit", json={"phase_ids": [second]})
    admin.post(f"/plans/{pid}/archive")
    assert _xs(admin, pid) == [7.0]
    admin.post(f"/plans/{pid}/unarchive", json={"relink": True})
    admin.post(f"/plans/{pid}/inherit", json={"phase_ids": [first]})
    admin.post(f"/plans/{pid}/archive")
    assert _xs(admin, pid) == [7.0]


def _opord(client, pid):
    return [b.get("text") for b in client.get(f"/plans/{pid}/briefings/opord").json()["blocks"]]


def _set_opord(client, pid, text):
    r = client.put(f"/plans/{pid}/briefings/opord", json={"blocks": [{"type": "field", "title": "Lage", "text": text}]})
    assert r.status_code == 200, r.text


def test_clone_and_versions_with_opord(admin):
    pid = _plan(admin, "Mit OPORD")
    _set_opord(admin, pid, "eins")
    with_it = admin.post(f"/plans/{pid}/clone", json={"name": "A"}).json()["id"]
    without = admin.post(f"/plans/{pid}/clone", json={"name": "B", "copy_briefings": False}).json()["id"]
    assert _opord(admin, with_it) == ["eins"] and _opord(admin, without) != ["eins"]

    assert admin.post(f"/plans/{pid}/versions", json={"label": "v"}).status_code in (200, 201)
    ver = admin.get(f"/plans/{pid}/versions").json()[0]
    assert ver["has_briefings"] is True
    _set_opord(admin, pid, "zwei")
    assert admin.post(f"/plans/{pid}/restore/{ver['id']}").status_code == 200
    assert _opord(admin, pid) == ["zwei"]
    assert admin.post(f"/plans/{pid}/restore/{ver['id']}", json={"briefings": True}).status_code == 200
    assert _opord(admin, pid) == ["eins"]


def test_restore_keeps_released_content(admin):
    proj = _project(admin)
    doc = _doc(admin, proj)
    pid = _plan(admin, "Version", project_id=proj)
    hq, _ = _user(admin, "hq")
    _release(admin, pid, "player")
    _note(admin, pid, _phase(admin, pid, "player")["id"], "{{doc:%s}}" % doc)
    admin.post(f"/plans/{pid}/versions", json={"label": "v"})
    ver = admin.get(f"/plans/{pid}/versions").json()[0]["id"]
    assert admin.post(f"/plans/{pid}/restore/{ver}").status_code == 200
    assert _content(hq, pid, doc) == "alt"


def test_foreign_layer_is_ignored(admin):
    a, b = _plan(admin, "A"), _plan(admin, "B")
    layer = admin.post(f"/plans/{b}/layers", json={"name": "Fremd"}).json()["id"]
    r = _send(admin, a, {"type": "marker.create", "cid": "c", "data": {
        "sidc": SIDC, "world_x": 1.0, "world_y": 2.0, "phase_id": _phase(admin, a, "player")["id"], "layer_id": layer}})
    assert r["marker"]["layer_id"] is None


def test_concurrent_edits_are_reported(admin):
    pid = _plan(admin, "Gleichzeitig")
    planner, _ = _user(admin, "planner")
    url = f"/plans/{pid}/briefings/opord"
    block = lambda t: [{"type": "field", "title": "Lage", "text": t}]  # noqa: E731
    first = admin.put(url, json={"blocks": block("a"), "expected_updated_at": None})
    assert first.status_code == 200, first.text
    stale = planner.put(url, json={"blocks": block("b"), "expected_updated_at": None})
    assert stale.status_code == 409 and stale.json()["detail"]["changed_by"]
    assert _opord(admin, pid) == ["a"]
    assert planner.put(url, json={"blocks": block("b"), "expected_updated_at": first.json()["updated_at"]}).status_code == 200

    ph = f"/plans/{pid}/phases/{_phase(admin, pid, 'player')['id']}"
    assert admin.patch(ph, json={"notes": "eins", "expected_notes": ""}).status_code == 200
    r = planner.patch(ph, json={"notes": "zwei", "expected_notes": ""})
    assert r.status_code == 409 and r.json()["detail"]["notes"] == "eins" and r.json()["detail"]["changed_by"]
    assert planner.patch(ph, json={"notes": "zwei", "expected_notes": "eins"}).status_code == 200


def test_guest_image_limit(admin, client, monkeypatch):
    from app import ratelimit
    from app.routers import public
    from conftest import anon_get  # noqa: F401
    from fastapi.testclient import TestClient
    from app.main import app

    pid = _plan(admin, "Gast")
    _release(admin, pid, "player")
    ph = _phase(admin, pid, "player")["id"]
    r = admin.post(f"/plans/{pid}/shares", json={"layers": ["player"], "all_phases": True, "can_write": True,
                                                  "write_layers": ["player"]})
    assert r.status_code == 201, r.text
    monkeypatch.setattr(public, "hit_limit", lambda key, limit, window: ratelimit.hit_limit(key, 2, window))
    guest = TestClient(app)
    png = (b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + (1).to_bytes(4, "big") * 2 + b"\x08\x06\x00\x00\x00" + b"0" * 20)
    codes = [guest.post(f"/public/plans/{r.json()['token']}/images?phase_id={ph}", content=png).status_code for _ in range(3)]
    assert codes == [201, 201, 429]


def test_data_export_has_everything(admin):
    import io
    import json
    import zipfile

    proj = _project(admin)
    _doc(admin, proj, "Mein Text", "Inhalt")
    z = zipfile.ZipFile(io.BytesIO(admin.get("/auth/me/export").content))
    assert {"account.json", "chat.json", "projects.json", "orbats_briefings.json", "profile.json"} <= set(z.namelist())
    assert "Mein Text" in [d["name"] for d in json.loads(z.read("projects.json"))["docs"]]
