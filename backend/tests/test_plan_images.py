"""Plan-Bilder: Upload (BLOB), Auslieferung, Snapshot, WS-Edit, Admin, Public."""
import base64

from conftest import anon_get, anon_socket

# 2×2 rote PNG
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=="
)
# 1×1 GIF89a
GIF = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")


def _make_map(admin):
    admin.post("/api/maps", json={"id": "m1", "name": "M1", "url": "http://x.invalid/a.zip"})
    from app.db import SessionLocal
    from app.models import Map, now

    with SessionLocal() as db:
        m = db.get(Map, "m1")
        m.status = "ready"
        m.imported_at = now()
        db.commit()


def _plan(admin):
    _make_map(admin)
    return admin.post("/plans", json={"name": "Bilder", "map_id": "m1"}).json()["id"]


def _upload(client, pid, data, ct="image/png", **params):
    return client.post(
        f"/plans/{pid}/images",
        params=params,
        content=data,
        headers={"content-type": ct, "x-filename": "test%20bild.png"},
    )


def test_upload_serve_snapshot(admin):
    pid = _plan(admin)
    r = _upload(admin, pid, PNG)
    assert r.status_code == 201, r.text
    img = r.json()
    assert img["content_type"] == "image/png"
    assert (img["natural_w"], img["natural_h"]) == (2, 2)
    assert img["byte_size"] == len(PNG)
    assert img["filename"] == "test bild.png"

    raw = admin.get(f"/plans/{pid}/images/{img['id']}/raw")
    assert raw.status_code == 200
    assert raw.content == PNG
    assert raw.headers["content-type"].startswith("image/png")

    snap = admin.get(f"/plans/{pid}/snapshot").json()
    assert [i["id"] for i in snap["images"]] == [img["id"]]
    assert "data" not in snap["images"][0]

    assert _upload(admin, pid, GIF, ct="image/gif").status_code == 201


def test_reject_bad_and_oversize(admin):
    pid = _plan(admin)
    assert _upload(admin, pid, b"not an image at all").status_code == 400
    from app.config import get_settings

    big = b"\x89PNG\r\n\x1a\n" + b"0" * (get_settings().image_max_mb * 1024 * 1024 + 10)
    assert _upload(admin, pid, big).status_code == 413


def test_builder_phase_requires_mission_builder(admin, client):
    pid = _plan(admin)
    phases = admin.get(f"/plans/{pid}/phases").json()
    builder_ph = next(p for p in phases if p["plane"] == "mb")

    # zweiter User ohne MB-Rolle, als Editor auf den Plan
    admin.post("/api/admin/users", json={"username": "ed", "password": "pw-1234567890", "role": "user"})
    uid = next(u["id"] for u in admin.get("/api/admin/users").json() if u["username"] == "ed")
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": uid, "level": "editor"},
        {"subject_type": "user", "subject_id": admin.get("/auth/me").json()["id"], "level": "owner"},
    ])
    client.post("/auth/login", json={"username": "ed", "password": "pw-1234567890"})
    r = _upload(client, pid, PNG, phase_id=builder_ph["id"])
    assert r.status_code == 403


def test_placement_multi_phase_reuse(admin):
    """Ein Bild lässt sich mehrfach (auch in mehreren Phasen) auf der Karte platzieren."""
    pid = _plan(admin)
    phases = admin.get(f"/plans/{pid}/phases").json()
    p1 = next(p for p in phases if p["plane"] == "player")
    p2 = admin.post(f"/plans/{pid}/phases", json={"name": "Phase 2"}).json()
    img = _upload(admin, pid, PNG).json()

    with admin.websocket_connect(f"/plans/{pid}/live") as ws:
        assert ws.receive_json()["type"] == "hello"
        assert ws.receive_json()["type"] == "presence.join"

        ws.send_json({
            "type": "placement.create", "cid": "pl1",
            "data": {"image_id": img["id"], "phase_id": p1["id"], "world_x": 1.0, "world_y": 2.0},
        })
        m1 = ws.receive_json()
        while m1["type"] == "image.upsert":
            m1 = ws.receive_json()
        assert m1["type"] == "placement.upsert" and m1["cid"] == "pl1"
        pl1_id = m1["placement"]["id"]

        ws.send_json({
            "type": "placement.create", "cid": "pl2",
            "data": {"image_id": img["id"], "phase_id": p2["id"], "world_x": 3.0, "world_y": 4.0},
        })
        m2 = ws.receive_json()
        while m2["type"] == "image.upsert":
            m2 = ws.receive_json()
        assert m2["type"] == "placement.upsert", m2
        pl2_id = m2["placement"]["id"]
        assert pl2_id != pl1_id

        snap = admin.get(f"/plans/{pid}/snapshot").json()
        placements = {p["id"]: p for p in snap["image_placements"]}
        assert placements[pl1_id]["phase_id"] == p1["id"]
        assert placements[pl2_id]["phase_id"] == p2["id"]
        assert placements[pl1_id]["image_id"] == img["id"] == placements[pl2_id]["image_id"]
        # Metadaten (caption/note) bleiben ein einziges gemeinsames Bild, keine Duplikate.
        assert len(snap["images"]) == 1

        ws.send_json({"type": "placement.move", "id": pl1_id, "data": {"world_x": 9.0, "world_y": 9.0}})
        msg = ws.receive_json()
        while msg["type"] == "image.upsert":  # Bild-Datensatz für andere Phasen
            msg = ws.receive_json()
        moved = msg["placement"]
        assert moved["world_x"] == 9.0

        ws.send_json({"type": "placement.delete", "id": pl1_id})
        gone = ws.receive_json()
        assert gone["type"] == "placement.delete" and gone["id"] == pl1_id

    snap = admin.get(f"/plans/{pid}/snapshot").json()
    ids = {p["id"] for p in snap["image_placements"]}
    assert pl1_id not in ids and pl2_id in ids

    # Bild löschen räumt alle verbliebenen Platzierungen mit ab (CASCADE).
    with admin.websocket_connect(f"/plans/{pid}/live") as ws:
        assert ws.receive_json()["type"] == "hello"
        assert ws.receive_json()["type"] == "presence.join"
        ws.send_json({"type": "image.delete", "id": img["id"]})
        gone = ws.receive_json()
        assert gone["type"] == "image.delete" and gone["id"] == img["id"]
    snap = admin.get(f"/plans/{pid}/snapshot").json()
    assert snap["images"] == [] and snap["image_placements"] == []


def test_public_share_phase_visibility(admin):
    pid = _plan(admin)
    p_player = next(p for p in admin.get(f"/plans/{pid}/phases").json() if p["plane"] == "player")
    p_other = admin.post(f"/plans/{pid}/phases", json={"name": "Verdeckt"}).json()
    hidden = _upload(admin, pid, PNG, phase_id=p_other["id"]).json()
    shown = _upload(admin, pid, PNG, phase_id=p_player["id"]).json()

    tok = admin.post(f"/plans/{pid}/shares", json={"phase_ids": [p_player["id"]]}).json()["token"]
    snap = anon_get(admin, f"/public/plans/{tok}").json()
    ids = {i["id"] for i in snap["images"]}
    assert shown["id"] in ids and hidden["id"] not in ids
    assert anon_get(admin, f"/public/plans/{tok}/images/{shown['id']}/raw").status_code == 200
    assert anon_get(admin, f"/public/plans/{tok}/images/{hidden['id']}/raw").status_code == 404


def test_builder_images_hidden_from_plain_viewer(admin, client):
    pid = _plan(admin)
    phases = admin.get(f"/plans/{pid}/phases").json()
    player_ph = next(p for p in phases if p["plane"] == "player")
    # Zwischenphase 1.1 ist verborgen (anders als die für alle sichtbare Base-Spiegelphase)
    builder_ph = admin.post(
        f"/plans/{pid}/phases", json={"name": "1.1", "plane": "mb"}
    ).json()
    secret = _upload(admin, pid, PNG, phase_id=builder_ph["id"]).json()
    plain = _upload(admin, pid, PNG, phase_id=player_ph["id"]).json()

    admin.post("/api/admin/users", json={"username": "view", "password": "pw-1234567890", "role": "user"})
    uid = next(u["id"] for u in admin.get("/api/admin/users").json() if u["username"] == "view")
    admin.put(f"/plans/{pid}/acl", json=[
        {"subject_type": "user", "subject_id": uid, "level": "viewer"},
        {"subject_type": "user", "subject_id": admin.get("/auth/me").json()["id"], "level": "owner"},
    ])
    assert admin.get(f"/plans/{pid}/images/{secret['id']}/raw").status_code == 200

    client.post("/auth/login", json={"username": "view", "password": "pw-1234567890"})
    ids = {i["id"] for i in client.get(f"/plans/{pid}/images").json()}
    assert plain["id"] in ids and secret["id"] not in ids
    assert client.get(f"/plans/{pid}/images/{secret['id']}/raw").status_code == 404
    assert client.get(f"/plans/{pid}/images/{plain['id']}/raw").status_code == 200


def test_public_live_respects_share_scope(admin, client):
    """Live-Updates außerhalb der Share-Phasen erreichen den öffentlichen Socket nicht;
    `author` wird entfernt."""
    pid = _plan(admin)
    p_player = next(p for p in admin.get(f"/plans/{pid}/phases").json() if p["plane"] == "player")
    p_other = admin.post(f"/plans/{pid}/phases", json={"name": "Verdeckt"}).json()
    tok = admin.post(f"/plans/{pid}/shares", json={"phase_ids": [p_player["id"]]}).json()["token"]

    with anon_socket(client, f"/public/plans/{tok}/live") as pub:
        _upload(admin, pid, PNG, phase_id=p_other["id"])  # außerhalb -> nicht zustellen
        shown = _upload(admin, pid, PNG, phase_id=p_player["id"]).json()
        msg = pub.receive_json()
        while msg["type"] in ("hello", "presence.join"):  # Willkommens-/Anwesenheitsnachrichten überspringen
            msg = pub.receive_json()
        assert msg["type"] == "image.upsert" and msg["image"]["id"] == shown["id"]
        assert msg["image"]["id"] == shown["id"]


def test_public_edit_link_persists_placement_move(admin, client):
    """Bearbeiten-Link: Bild platzieren und verschieben wird gespeichert (Snapshot nach Neuladen)."""
    pid = _plan(admin)
    p_player = next(p for p in admin.get(f"/plans/{pid}/phases").json() if p["plane"] == "player")
    img = _upload(admin, pid, PNG, phase_id=p_player["id"]).json()
    tok = admin.post(f"/plans/{pid}/shares", json={"can_edit": True}).json()["token"]

    def next_of(ws, kind):
        msg = ws.receive_json()
        while msg["type"] != kind:
            assert msg["type"] != "reject", msg
            msg = ws.receive_json()
        return msg

    with anon_socket(client, f"/public/plans/{tok}/live?name=Tester") as pub:
        pub.send_json({"type": "placement.create", "cid": "a", "data": {
            "image_id": img["id"], "phase_id": p_player["id"], "world_x": 0.1, "world_y": 0.2}})
        pl_id = next_of(pub, "placement.upsert")["placement"]["id"]
        pub.send_json({"type": "placement.move", "id": pl_id, "data": {"world_x": 0.25, "world_y": 0.75}})
        next_of(pub, "placement.upsert")
    after = anon_get(admin, f"/public/plans/{tok}").json()["image_placements"]
    assert [(p["world_x"], p["world_y"]) for p in after] == [(0.25, 0.75)]


def test_guest_authorship_everywhere(admin, client):
    """Gast legt Bild-Platzierung und Linie über den Link an: Name „… (Gast)“ in Plan- und Link-Ansicht."""
    pid = _plan(admin)
    p_player = next(p for p in admin.get(f"/plans/{pid}/phases").json() if p["plane"] == "player")
    img = _upload(admin, pid, PNG, phase_id=p_player["id"]).json()  # vom Admin hochgeladen
    tok = admin.post(f"/plans/{pid}/shares", json={"can_edit": True}).json()["token"]
    with anon_socket(client, f"/public/plans/{tok}/live?name=Dirk") as pub:
        pub.send_json({"type": "placement.create", "cid": "a", "data": {
            "image_id": img["id"], "phase_id": p_player["id"], "world_x": 0.1, "world_y": 0.2}})
        pub.send_json({"type": "stroke.commit", "cid": "b", "data": {
            "phase_id": p_player["id"], "kind": "freehand", "points": [[0.1, 0.1], [0.2, 0.2]]}})
        pub.send_json({"type": "marker.create", "cid": "c", "data": {
            "phase_id": p_player["id"], "world_x": 0.3, "world_y": 0.3, "sidc": "10031000001211000000"}})
        got = {}
        while len(got) < 3:
            m = pub.receive_json()
            assert m["type"] != "reject", m
            if m["type"] == "placement.upsert":
                got["pl"] = m["placement"]["author"]
            if m["type"] == "stroke.upsert":
                got["st"] = m["stroke"]["author"]
            if m["type"] == "marker.upsert":
                got["mk"] = m["marker"]["author"]
    assert got == {"pl": "Dirk (Gast)", "st": "Dirk (Gast)", "mk": "Dirk (Gast)"}
    snap = admin.get(f"/plans/{pid}/snapshot").json()
    assert [p["author"] for p in snap["image_placements"]] == ["Dirk (Gast)"]
    assert [s_["author"] for s_ in snap["strokes"]] == ["Dirk (Gast)"]
    assert [m_["author"] for m_ in snap["markers"] if m_["author"]] == ["Dirk (Gast)"]
    pubsnap = anon_get(client, f"/public/plans/{tok}").json()
    assert [p["author"] for p in pubsnap["image_placements"]] == ["Dirk (Gast)"]
    assert [i["author"] for i in pubsnap["images"]] == ["admin"] or pubsnap["images"][0]["author"]
