"""Zusatzfelder des SIDC-Frameworks: speichern, bereinigen und beim Kopieren mitnehmen."""
from test_rights_v2 import _phase, _plan, _send

from app.services import marker_extras


def test_clean_keeps_only_known_fields():
    dirty = {"quantity": " 3|^ ", "speed": "", "staffComments": "x" * 300, "reinforced": True, "reduced": "yes", "evil": "1"}
    assert marker_extras.clean(dirty) == {"quantity": "3", "staffComments": "x" * 255, "reinforced": True}
    assert marker_extras.clean("nope") == {}


def test_extras_are_stored_and_survive_copies(admin):
    pid = _plan(admin, name="Felder")
    ph = _phase(admin, pid, "player")["id"]
    fields = {"quantity": "3", "equipmentType": "T-72", "reduced": True}
    m = _send(admin, pid, {"type": "marker.create", "data": {
        "phase_id": ph, "world_x": 1.0, "world_y": 1.0, "sidc": "1" * 30, "extras": fields}}, "marker.upsert")["marker"]
    assert m["extras"] == fields
    changed = _send(admin, pid, {"type": "marker.modify", "id": m["id"], "data": {"extras": {"speed": "30 km/h"}}},
                    "marker.upsert")["marker"]
    assert changed["extras"] == {"speed": "30 km/h"}
    clone = admin.post(f"/plans/{pid}/clone", json={"name": "Kopie"})
    assert clone.status_code == 201, clone.text
    copied = admin.get(f"/plans/{clone.json()['id']}/snapshot").json()["markers"]
    assert [x["extras"] for x in copied] == [{"speed": "30 km/h"}]
