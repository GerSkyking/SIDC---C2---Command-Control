"""Rolle × Phasentyp (Rollenmodell-Umbau, .local/Userrights.md): Spieler-/Missionsbau-/Zeusphasen, Plan-ACL ersetzt keine Rolle."""
import itertools

from fastapi.testclient import TestClient

from app.main import app
from tests.test_plan_images import _make_map

PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, **flags):
    name = f"pr{next(_n)}x"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, **flags})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def _plan(admin, members, level="editor"):
    _make_map(admin)
    pid = admin.post("/plans", json={"name": "Rollen", "map_id": "m1"}).json()["id"]
    me = admin.get("/auth/me").json()["id"]
    r = admin.put(f"/plans/{pid}/acl", json=[{"subject_type": "user", "subject_id": me, "level": "owner"}] + [
        {"subject_type": "user", "subject_id": uid, "level": level} for uid in members
    ])
    assert r.status_code == 200, r.text
    return pid


def _skip_hello(ws):
    assert ws.receive_json()["type"] == "hello"
    assert ws.receive_json()["type"] == "presence.join"


def test_only_hq_and_real_admin_create_player_phases(admin):
    player, pu = _user(admin)
    hq, hu = _user(admin, is_hq=True)
    planner, mu = _user(admin, is_mission_builder=True)
    pid = _plan(admin, [pu, hu, mu])
    assert player.post(f"/plans/{pid}/phases", json={"name": "P"}).status_code == 403
    assert hq.post(f"/plans/{pid}/phases", json={"name": "H"}).status_code == 201
    assert planner.post(f"/plans/{pid}/phases", json={"name": "M"}).status_code == 403  # reines Spieler-/HQ-Recht
    assert admin.post(f"/plans/{pid}/phases", json={"name": "A"}).status_code == 201  # Real Admin


def test_zeus_phase_create_view_and_hidden_for_others(admin):
    zeus, zu = _user(admin, is_zeus=True)
    player, pu = _user(admin)
    hq, hu = _user(admin, is_hq=True)
    pid = _plan(admin, [zu, pu, hu])
    base = admin.get(f"/plans/{pid}/phases").json()[0]["id"]
    # Plan-Owner/HQ/Spieler ohne zeus_phase.edit dürfen keine Zeusphase anlegen
    assert player.post(f"/plans/{pid}/phases", json={"name": "Z", "plane": "zeus", "parent_id": base}).status_code == 403
    assert hq.post(f"/plans/{pid}/phases", json={"name": "Z", "plane": "zeus", "parent_id": base}).status_code == 403
    r = zeus.post(f"/plans/{pid}/phases", json={"name": "Z", "plane": "zeus", "parent_id": base})
    assert r.status_code == 201 and r.json()["plane"] == "zeus"
    zid = r.json()["id"]
    zeus_planes = {p["plane"] for p in zeus.get(f"/plans/{pid}/phases").json()}
    assert "zeus" in zeus_planes
    for c in (player, hq):  # kein zeus_phase.view -> Zeusphase verborgen (Liste + Snapshot)
        assert all(p["plane"] != "zeus" for p in c.get(f"/plans/{pid}/phases").json())
        assert all(p["id"] != zid for p in c.get(f"/plans/{pid}/snapshot").json()["phases"])
    assert any(p["id"] == zid for p in admin.get(f"/plans/{pid}/phases").json())  # Real Admin: alles
    # Ändern/Löschen nur mit zeus_phase.edit
    assert player.patch(f"/plans/{pid}/phases/{zid}", json={"name": "x"}).status_code == 403
    assert zeus.patch(f"/plans/{pid}/phases/{zid}", json={"name": "x"}).status_code == 200
    assert hq.delete(f"/plans/{pid}/phases/{zid}").status_code == 403
    assert zeus.delete(f"/plans/{pid}/phases/{zid}").status_code == 200


def test_builder_role_sees_and_edits_builder_phases(admin):
    viewer, vu = _user(admin, is_builder_viewer=True)
    player, pu = _user(admin)
    pid = _plan(admin, [vu, pu])
    base = admin.get(f"/plans/{pid}/phases").json()[0]["id"]
    bid = admin.post(f"/plans/{pid}/phases", json={"name": "MB", "plane": "builder", "parent_id": base}).json()["id"]
    assert all(p["id"] != bid for p in player.get(f"/plans/{pid}/phases").json())  # Spieler: verborgen
    assert any(p["id"] == bid for p in viewer.get(f"/plans/{pid}/phases").json())  # Missionsbau: sichtbar
    assert viewer.patch(f"/plans/{pid}/phases/{bid}", json={"name": "x"}).status_code == 200  # … und bearbeiten (Standardrecht)


def test_acl_does_not_bypass_role_on_ws(admin):
    """Owner-ACL ohne Spielerrolle darf auf der Spielerebene nichts setzen; mit Spielerrolle schon."""
    nop, nu = _user(admin, is_player=False)
    pl, pu = _user(admin, is_hq=True)
    pid = _plan(admin, [nu, pu], level="owner")
    with nop.websocket_connect(f"/plans/{pid}/live") as ws:
        _skip_hello(ws)
        ws.send_json({"type": "annotation.create", "cid": "a", "data": {"text": "x"}})
        m = ws.receive_json()
        assert m["type"] == "reject" and "Spielerebene" in m["reason"]
    with pl.websocket_connect(f"/plans/{pid}/live") as ws:
        _skip_hello(ws)
        ws.send_json({"type": "annotation.create", "cid": "a", "data": {"text": "x"}})
        assert ws.receive_json()["type"] == "annotation.upsert"


def test_zeus_cannot_edit_player_phase_by_zeus_role_alone(admin):
    zeus, zu = _user(admin, is_player=False, is_zeus=True)
    pid = _plan(admin, [zu])
    base = admin.get(f"/plans/{pid}/phases").json()[0]["id"]
    with zeus.websocket_connect(f"/plans/{pid}/live") as ws:
        _skip_hello(ws)
        ws.send_json({"type": "annotation.create", "cid": "a", "data": {"text": "x", "phase_id": base}})
        assert ws.receive_json()["type"] == "reject"  # Spielerphase: nicht allein wegen Zeus
        zid = zeus.post(f"/plans/{pid}/phases", json={"name": "Z", "plane": "zeus", "parent_id": base}).json()["id"]
        ws.send_json({"type": "annotation.create", "cid": "b", "data": {"text": "y", "phase_id": zid}})
        assert ws.receive_json()["type"] == "annotation.upsert"  # Zeusphase: erlaubt


def test_zeus_plane_content_not_leaked_to_players(admin):
    zeus, zu = _user(admin, is_player=False, is_zeus=True)
    pl, pu = _user(admin, is_hq=True)
    pid = _plan(admin, [zu, pu])
    base = admin.get(f"/plans/{pid}/phases").json()[0]["id"]
    zid = zeus.post(f"/plans/{pid}/phases", json={"name": "Z", "plane": "zeus", "parent_id": base}).json()["id"]
    with zeus.websocket_connect(f"/plans/{pid}/live") as zws, pl.websocket_connect(f"/plans/{pid}/live") as pws:
        _skip_hello(zws)
        _skip_hello(pws)
        assert zws.receive_json()["type"] == "presence.join"  # der Spieler tritt bei
        zws.send_json({"type": "annotation.create", "cid": "z", "data": {"text": "geheim", "phase_id": zid}})
        assert zws.receive_json()["type"] == "annotation.upsert"
        pws.send_json({"type": "annotation.create", "cid": "p", "data": {"text": "offen"}})
        got = pws.receive_json()  # nächste Nachricht beim Spieler ist seine eigene, nicht die Zeus-Notiz
        assert got["type"] == "annotation.upsert" and got["annotation"]["text"] == "offen"
    snap = pl.get(f"/plans/{pid}/snapshot").json()
    assert all(a["text"] != "geheim" for a in snap["annotations"])


def test_real_admin_full_access_oidc_admin_none(admin):
    from app.db import SessionLocal
    from app.models import OidcIdentity

    owner, ou = _user(admin, can_create_plans=True)
    _make_map(admin)
    pid = owner.post("/plans", json={"name": "Fremd", "map_id": "m1"}).json()["id"]
    assert admin.get(f"/plans/{pid}/phases").status_code == 200  # Real Admin: Owner überall
    oa, oid = _user(admin, role="admin")
    with SessionLocal() as db:
        db.add(OidcIdentity(user_id=oid, issuer="https://idp.test", subject="s-" + oid))
        db.commit()
    assert oa.get(f"/plans/{pid}/phases").status_code == 403  # OIDC-Admin: keine fachlichen Planrechte
    t, _ = _user(admin, is_technician=True)
    assert t.get(f"/plans/{pid}/phases").status_code == 200  # Techniker: Altfunktion unverändert


def test_zeus_sees_all_builder_phases_but_edits_none(admin):
    zeus, zu = _user(admin, is_zeus=True)
    pid = _plan(admin, [zu])
    base = admin.get(f"/plans/{pid}/phases").json()[0]["id"]
    bid = admin.post(f"/plans/{pid}/phases", json={"name": "MB", "plane": "builder", "parent_id": base}).json()["id"]
    assert any(p["id"] == bid for p in zeus.get(f"/plans/{pid}/phases").json())  # nicht freigegeben, trotzdem sichtbar
    assert zeus.patch(f"/plans/{pid}/phases/{bid}", json={"name": "x"}).status_code == 403
    # Auch eine Einzelfreigabe macht Missionsbau-/Spielerphasen für Zeus nicht bearbeitbar
    assert admin.patch(f"/plans/{pid}/phases/{bid}", json={"zeus_released": True}).status_code == 200
    with zeus.websocket_connect(f"/plans/{pid}/live") as ws:
        _skip_hello(ws)
        ws.send_json({"type": "annotation.create", "cid": "a", "data": {"text": "x", "phase_id": bid}})
        assert ws.receive_json()["type"] == "reject"
