"""Zielgruppen-Freigabelinks (Spieler / Missionsbau / Zeus): Anlegen nur mit sharing.*-Recht, Sicht und Bearbeitbarkeit je Zielgruppe."""
import itertools

from fastapi.testclient import TestClient

from app.main import app
from tests.conftest import free_player_phase
from tests.test_plan_images import _make_map

PW = "pw-1234567890"
_n = itertools.count(1)


def _user(admin, **flags):
    name = f"sa{next(_n)}x"
    r = admin.post("/api/admin/users", json={"username": name, "password": PW, **flags})
    assert r.status_code == 201, r.text
    c = TestClient(app)
    assert c.post("/auth/login", json={"username": name, "password": PW}).status_code == 200
    return c, r.json()["id"]


def _world(admin):
    _make_map(admin)
    planner, mu = _user(admin, is_mission_builder=True, can_create_plans=True)
    hq, hu = _user(admin, is_hq=True)
    me = admin.get("/auth/me").json()["id"]
    pid = admin.post("/plans", json={"name": "Links", "map_id": "m1"}).json()["id"]
    r = admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": me, "level": "owner"},
        {"subject_type": "user", "subject_id": mu, "level": "owner"},
        {"subject_type": "user", "subject_id": hu, "level": "owner"},
    ])
    assert r.status_code == 200, r.text
    base = free_player_phase(admin, pid)
    bid = admin.post(f"/plans/{pid}/phases", json={"name": "MB", "plane": "builder", "parent_id": base}).json()["id"]
    zid = admin.post(f"/plans/{pid}/phases", json={"name": "ZE", "plane": "zeus", "parent_id": base}).json()["id"]
    return dict(pid=pid, planner=planner, hq=hq, base=base, bid=bid, zid=zid)


def _public_phase_ids(token):
    with TestClient(app) as anon:
        r = anon.get(f"/public/plans/{token}")
        assert r.status_code == 200, r.text
        return {p["id"] for p in r.json()["phases"]}, r.json()


def test_creating_links_needs_sharing_permission(admin):
    w = _world(admin)
    # Plan-Owner mit HQ-Rolle darf nur Spieler-Links anlegen (sharing.player.create) — die ACL ersetzt die Rolle nicht
    assert w["hq"].post(f"/plans/{w['pid']}/shares", json={"audience": "builder"}).status_code == 403
    assert w["hq"].post(f"/plans/{w['pid']}/shares", json={"audience": "zeus"}).status_code == 403
    assert w["hq"].post(f"/plans/{w['pid']}/shares", json={"audience": "player"}).status_code == 201
    for aud in ("player", "builder", "zeus"):
        r = w["planner"].post(f"/plans/{w['pid']}/shares", json={"audience": aud})
        assert r.status_code == 201 and r.json()["audience"] == aud
    assert w["planner"].post(f"/plans/{w['pid']}/shares", json={"audience": "admin"}).status_code == 400
    # HQ sieht nur Spieler-Links (Tokens sind Zugangsdaten), kann aber widerrufen
    tok = w["planner"].post(f"/plans/{w['pid']}/shares", json={}).json()["token"]
    assert all(x["audience"] == "player" for x in w["hq"].get(f"/plans/{w['pid']}/shares").json())
    assert w["hq"].delete(f"/plans/{w['pid']}/shares/{tok}").status_code == 200
    assert w["planner"].get(f"/plans/{w['pid']}/shares").json()  # der Missionsplaner sieht seine Links


def test_audience_determines_visible_phase_types(admin):
    w = _world(admin)
    mk = lambda aud: admin.post(f"/plans/{w['pid']}/shares", json={"audience": aud}).json()["token"]  # noqa: E731
    player, builder, zeus = mk("player"), mk("builder"), mk("zeus")
    ids, _ = _public_phase_ids(player)
    assert w["base"] in ids and w["bid"] not in ids and w["zid"] not in ids
    ids, _ = _public_phase_ids(builder)
    assert w["bid"] in ids and w["zid"] not in ids  # Missionsbau-Link: nie Zeusphasen
    ids, data = _public_phase_ids(zeus)
    assert {w["base"], w["bid"], w["zid"]} <= ids and data["audience"] == "zeus"
    # alte Clients: include_builder=true -> Zielgruppe Missionsbau
    old = admin.post(f"/plans/{w['pid']}/shares", json={"include_builder": True, "can_edit": True}).json()
    assert old["audience"] == "builder" and old["include_builder"] is True


def test_zeus_link_edits_only_zeus_phase(admin):
    w = _world(admin)
    tok = admin.post(f"/plans/{w['pid']}/shares", json={"audience": "zeus", "can_edit": True}).json()["token"]
    with TestClient(app) as anon, anon.websocket_connect(f"/public/plans/{tok}/live") as ws:
        assert ws.receive_json()["type"] == "hello"
        ws.receive_json()  # presence.join
        ws.send_json({"type": "annotation.create", "cid": "p", "data": {"text": "x", "phase_id": w["base"]}})
        assert ws.receive_json()["type"] == "reject"  # Spielerphase: nicht über Zeus-Link
        ws.send_json({"type": "annotation.create", "cid": "b", "data": {"text": "x", "phase_id": w["bid"]}})
        assert ws.receive_json()["type"] == "reject"  # Missionsbauphase: nicht über Zeus-Link
        ws.send_json({"type": "annotation.create", "cid": "z", "data": {"text": "z", "phase_id": w["zid"]}})
        assert ws.receive_json()["type"] == "annotation.upsert"


def test_player_and_builder_links_cannot_touch_zeus_phase(admin):
    w = _world(admin)
    for aud in ("player", "builder"):
        tok = admin.post(f"/plans/{w['pid']}/shares", json={"audience": aud, "can_edit": True}).json()["token"]
        with TestClient(app) as anon, anon.websocket_connect(f"/public/plans/{tok}/live") as ws:
            ws.receive_json()
            ws.receive_json()
            ws.send_json({"type": "annotation.create", "cid": "z", "data": {"text": "z", "phase_id": w["zid"]}})
            ws.send_json({"type": "annotation.create", "cid": "ok", "data": {"text": "ok", "phase_id": w["base"]}})
            got = ws.receive_json()
            # die Zeusphasen-Nachricht wird still verworfen/abgelehnt; die Spielerphase ist erlaubt
            assert got["type"] == "annotation.upsert" and got["annotation"]["text"] == "ok"


def test_patch_cannot_elevate_audience_without_permission(admin):
    w = _world(admin)
    tok = admin.post(f"/plans/{w['pid']}/shares", json={}).json()["token"]
    assert w["hq"].patch(f"/plans/{w['pid']}/shares/{tok}", json={"audience": "zeus"}).status_code == 403
    assert w["planner"].patch(f"/plans/{w['pid']}/shares/{tok}", json={"audience": "zeus"}).status_code == 200


def test_hq_editor_creates_player_link_but_cannot_revoke_foreign_audience(admin):
    """Mitarbeitende (nicht Owner) mit sharing.player.create legen Spieler-Links an; Links anderer Zielgruppen bleiben tabu."""
    from tests.test_role_groups import _groups, _user, _plan as _p

    g = _groups(admin)
    hq, uid = _user(admin)
    admin.put(f"/api/admin/users/{uid}/groups", json=[g["HQ"]["id"]])
    pid = _p(admin)
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": admin.get("/auth/me").json()["id"], "level": "owner"},
        {"subject_type": "user", "subject_id": uid, "level": "editor"},
    ])
    r = hq.post(f"/plans/{pid}/shares", json={"audience": "player"})
    assert r.status_code == 201, r.text
    assert hq.post(f"/plans/{pid}/shares", json={"audience": "zeus"}).status_code == 403
    zeus_tok = admin.post(f"/plans/{pid}/shares", json={"audience": "zeus"}).json()["token"]
    assert hq.delete(f"/plans/{pid}/shares/{zeus_tok}").status_code == 403
    assert hq.delete(f"/plans/{pid}/shares/{r.json()['token']}").status_code == 200
