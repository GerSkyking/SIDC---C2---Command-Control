"""WebSocket-Endpoint pro Plan — autoritativer Server.

Client rendert Anlegen/Freihand optimistisch und schickt eine temporäre `cid`;
der Server bestätigt mit der echten ID (`marker.upsert` inkl. `cid`) oder lehnt
mit `reject` ab. Jede Änderung wird gegen die Ebene der betroffenen Phase geprüft
(rights.py); geerbte Inhalte schreibt nur Missionsplaner/Admin, und zwar in den Ursprungsplan.
"""
from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from dataclasses import dataclass

from sqlalchemy import Float, Integer, String, case, func, select, update
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocket, WebSocketDisconnect

from ..db import SessionLocal
from ..models import (
    Annotation, ImagePlacement, InheritLink, Layer, Marker, OrbatNode, Phase, Plan, PlanImage, PlanOrbat, Stroke, User, now,
)
from ..rights import Access, access_for, level_of
from ..security import SESSION_COOKIE, origin_allowed, read_session
from ..services import placed as placed_svc
from ..services import refs as refs_svc
from ..services import scene
from ..services.realtime import hub, broadcast_from_thread
from ..services import marker_extras
from ..sidc_status import plain_sidc, status_from_sidc
from .orbat import can_move_node

log = logging.getLogger("sidc.live")

MARKER_FIELDS = (
    "phase_id", "extra_phase_ids", "layer_id", "orbat_node_id", "orbat_strength", "sidc", "world_x", "world_y",
    "rotation_degrees", "icon_rotation", "scale",
    "unit_text", "ai_text", "channel", "timestamp_visible",
    "linked_group_id", "point_index", "line_color", "line_width", "tint", "area", "extras",
)
ANNOTATION_FIELDS = (
    "world_x", "world_y", "text", "width", "height", "phase_id", "extra_phase_ids", "scale_fixed",
    "ref_zoom", "area", "color",
)

_TINT_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

_TYPES = {
    "marker.create", "marker.move", "marker.modify", "marker.lock", "marker.delete",
    "stroke.commit", "stroke.modify", "stroke.delete",
    "annotation.create", "annotation.move", "annotation.modify", "annotation.delete",
    "image.modify", "image.delete",
    "placement.create", "placement.move", "placement.modify", "placement.delete",
}


def _clean_marker_fields(fields: dict) -> dict:
    """Symbolcode, Farbwert ("#rrggbb" oder "") usw. normalisieren (kommt ungeprüft vom Client)."""
    if "sidc" in fields:
        fields["sidc"] = plain_sidc(fields["sidc"])[:64]
    if "extra_phase_ids" in fields:
        fields["extra_phase_ids"] = _clean_ids(fields["extra_phase_ids"])
    if "tint" in fields:
        v = fields["tint"]
        fields["tint"] = v.lower() if isinstance(v, str) and _TINT_RE.match(v) else ""
    if "area" in fields:
        fields["area"] = _clean_area(fields["area"])
    if "extras" in fields:
        fields["extras"] = marker_extras.clean(fields["extras"])
    return fields


def _marker_out(m: Marker, author: str | None = None) -> dict:
    return {**scene.marker_dict(m), "author": author}


def _guest_of(uid: str | None, data: dict) -> str | None:
    """Name eines Gasts (öffentlicher Link) für neue Objekte; angemeldete Nutzer haben keinen."""
    g = data.get("_guest") if uid is None else None
    return str(g)[:32] if g else None


def _author_of(db, obj: Marker | PlanImage | Stroke | ImagePlacement) -> str | None:
    if not obj.created_by:
        return scene.guest_label(obj)
    u = db.get(User, obj.created_by)
    return u.label if u else None


# ─── Rechteprüfung je Nachricht ────────────────────────────────────────────

@dataclass
class Target:
    """Wo eine Änderung landet: Plan, dem das Objekt gehört, und die Ebenen vor/nach der Änderung."""

    plan_id: str
    phase_id: str | None          # Phase, nach der gesendet wird
    before: tuple[str, ...] = ()  # alle Phasen vor der Änderung
    after: tuple[str, ...] = ()


class Denied(Exception):
    pass


def _clean_ids(v) -> list[str]:
    return [str(x) for x in v if isinstance(x, str)][:32] if isinstance(v, list) else []


def _resolve_phase(db: Session, view_plan: str, phase_id: str, access: Access) -> Phase:
    """Phase, in die geschrieben werden darf: eine eigene des geöffneten Plans oder (nur
    Missionsplaner/Admin) eine geerbte."""
    p = db.get(Phase, phase_id) if isinstance(phase_id, str) else None
    if p is None or p.deleted_at is not None:
        raise Denied("Phase nicht gefunden")
    if p.plan_id != view_plan:
        linked = db.scalar(select(InheritLink.id).where(
            InheritLink.plan_id == view_plan, InheritLink.source_phase_id == p.id, InheritLink.active.is_(True)
        ))
        if linked is None:
            raise Denied("Phase gehört nicht zu diesem Plan")
        if not access.manage:
            raise Denied("Geerbte Inhalte sind gesperrt")
    if p.plane not in access.write:
        raise Denied("Keine Berechtigung für diese Ebene")
    return p


def _default_phase(db: Session, plan_id: str, access: Access) -> Phase:
    """Ohne Angabe: die erste beschreibbare Phase (Spieler vor Missionsbau, Zeus, Planung)."""
    phases = scene.phases_of(db, plan_id)
    for layer in ("player", "mb", "zeus", "planning", "global"):
        if layer not in access.write:
            continue
        for p in phases:
            if p.plane == layer:
                return p
    raise Denied("Keine Phase zum Schreiben vorhanden")


def _check_values(kind: str, data: dict) -> None:
    """Zahlen müssen endlich sein, Texte passen in ihre Spalte. Gilt für alle Objektarten."""
    for col in scene.OBJECT_MODELS[kind].__table__.columns:
        v = data.get(col.name)
        if v is None or col.primary_key or col.foreign_keys:
            continue
        if isinstance(col.type, (Float, Integer)):
            try:
                num = float(v)
            except (TypeError, ValueError):
                raise Denied("Ungültige Zahl") from None
            if not math.isfinite(num) or abs(num) > 1e9:
                raise Denied("Ungültige Zahl")
            data[col.name] = int(num) if isinstance(col.type, Integer) else num
        elif isinstance(col.type, String) and col.type.length and (isinstance(v, str) or kind == "marker"):
            data[col.name] = str(v)[:col.type.length]


def _authorize(plan_id: str, msg: dict, access: Access, only_phases: set[str] | None,
               user_id: str | None = None) -> Target:
    """Prüft die Nachricht und bereinigt ``msg["data"]`` (Phasen). Wirft ``Denied``."""
    t = msg["type"]
    kind = t.split(".")[0]
    data = msg.get("data") if isinstance(msg.get("data"), dict) else {}
    msg["data"] = data
    _check_values(kind, data)
    if only_phases is not None:  # öffentlicher Link: nur die Phasen des Links
        for pid in [data.get("phase_id"), *_clean_ids(data.get("extra_phase_ids"))]:
            if pid and pid not in only_phases:
                raise Denied("Nicht im Link enthalten")

    with SessionLocal() as db:
        # ORBAT-Marker platzieren und bearbeiten: nur Missionsplaner und Admin
        if kind == "marker" and not access.manage and data.get("orbat_node_id"):
            raise Denied("ORBAT-Marker nur für Missionsplaner oder Admin")
        if t in ("marker.create", "stroke.commit", "annotation.create", "placement.create"):
            if data.get("phase_id"):
                phase = _resolve_phase(db, plan_id, data["phase_id"], access)
            else:
                phase = _default_phase(db, plan_id, access)
                if only_phases is not None and phase.id not in only_phases:
                    raise Denied("Keine Phase gewählt")
            data["phase_id"] = phase.id
            extras = _clean_ids(data.get("extra_phase_ids"))
            for x in extras:
                if _resolve_phase(db, plan_id, x, access).plan_id != phase.plan_id:
                    raise Denied("Zusatzphase aus einem anderen Plan")
            if "extra_phase_ids" in data:
                data["extra_phase_ids"] = extras
            if t == "placement.create":
                img = db.get(PlanImage, data.get("image_id"))
                if img is None or img.plan_id != phase.plan_id:
                    raise Denied("Bild nicht gefunden")
                owner = db.get(Phase, img.phase_id) if img.phase_id else None
                if owner is not None and owner.plane not in access.read:
                    raise Denied("Bild nicht gefunden")
            return Target(phase.plan_id, phase.id, after=(phase.id, *extras))

        obj = db.get(scene.OBJECT_MODELS[kind], msg.get("id"))
        if obj is None or not obj.phase_id:
            raise Denied("Nicht vorhanden")
        if kind == "marker" and not access.manage and obj.orbat_node_id:
            # Verschieben darf auch, wem das ORBAT dafür freigegeben ist; alles andere nicht
            who = db.get(User, user_id) if user_id and t == "marker.move" else None
            if who is None or not can_move_node(db, who, obj.orbat_node_id):
                raise Denied("ORBAT-Marker nur für Missionsplaner oder Admin")
        if kind == "annotation" and obj.placed and not access.manage:
            raise Denied("Notizen mit Projektinhalt nur für Missionsplaner oder Admin")
        phase = _resolve_phase(db, plan_id, obj.phase_id, access)
        if phase.plan_id != obj.plan_id:
            raise Denied("Nicht vorhanden")
        old_extras = _clean_ids(getattr(obj, "extra_phase_ids", None))
        if only_phases is not None and not ({obj.phase_id, *old_extras} & only_phases):
            raise Denied("Nicht im Link enthalten")
        before = (obj.phase_id, *old_extras)
        if t == "image.delete":
            # Das Bild verschwindet überall, wo es liegt: dort muss man auch schreiben dürfen
            used = {x for p in db.scalars(select(ImagePlacement).where(ImagePlacement.image_id == obj.id))
                    for x in (p.phase_id, *_clean_ids(p.extra_phase_ids)) if x}
            for x in used:
                ph = db.get(Phase, x)
                if ph is not None and ph.deleted_at is None and (
                        ph.plane not in access.write or (only_phases is not None and x not in only_phases)):
                    raise Denied("Das Bild liegt noch in einer Phase, die du nicht bearbeiten darfst")
            before = tuple(dict.fromkeys((*before, *used)))
        new_phase = obj.phase_id
        if obj.plan_id != plan_id:
            # Geerbtes bearbeiten: die Dialoge schicken als Vorgabe eine Phase des geöffneten Plans
            # mit. Das ist kein Verschieben, das Objekt bleibt in seiner Ursprungsphase.
            for key in ("phase_id", "extra_phase_ids"):
                ids = [data[key]] if key == "phase_id" and data.get(key) else _clean_ids(data.get(key))
                if key in data and any(getattr(db.get(Phase, x), "plan_id", None) == plan_id for x in ids):
                    data.pop(key)
        if "phase_id" in data:
            if data["phase_id"]:
                target = _resolve_phase(db, plan_id, data["phase_id"], access)
                if target.plan_id != obj.plan_id:
                    raise Denied("Verschieben in einen anderen Plan geht nur durch Kopieren")
                new_phase = target.id
            else:
                data.pop("phase_id")
        new_extras = old_extras
        if "extra_phase_ids" in data:
            wanted = _clean_ids(data["extra_phase_ids"])
            for x in wanted:
                if _resolve_phase(db, plan_id, x, access).plan_id != obj.plan_id:
                    raise Denied("Zusatzphase aus einem anderen Plan")
            # Zusatzphasen, die der Absender nicht sehen/ändern kann, bleiben erhalten
            keep = []
            for x in old_extras:
                p = db.get(Phase, x)
                if p is not None and p.plane not in access.write:
                    keep.append(x)
            new_extras = list(dict.fromkeys([*wanted, *keep]))
            data["extra_phase_ids"] = new_extras
        after = () if t.endswith(".delete") else (new_phase, *new_extras)
        return Target(obj.plan_id, new_phase, before=before, after=after)


def _fanout(target: Target) -> list[tuple[str, set[str], set[str], bool]]:
    """``(plan_id, Ebenen vorher, Ebenen nachher, geerbt)`` für alle Pläne, die es betrifft."""
    plans: dict[str, tuple[set[str], set[str], bool]] = {}
    with SessionLocal() as db:
        for when, ids in enumerate((target.before, target.after)):
            for pid in ids:
                for plan_id, layer, inherited in scene.targets_of(db, pid):
                    entry = plans.setdefault(plan_id, (set(), set(), inherited))
                    entry[when].add(layer)
    return [(plan_id, b, a, inh) for plan_id, (b, a, inh) in plans.items()]


async def _emit(target: Target, kind: str, obj_id: str, message: dict | None, by: str) -> None:
    """Änderung an alle verteilen, die sie sehen dürfen. Wer das Objekt vorher sah und jetzt
    nicht mehr, bekommt ein Löschen."""
    for plan_id, before, after, inherited in await run_in_threadpool(_fanout, target):
        if message is not None and after:
            out = {**message, "by": by}
            if inherited:
                key = next((k for k in ("marker", "stroke", "annotation", "image", "placement") if k in out), None)
                if key:
                    out[key] = {**out[key], "inherited": sorted(after)[0]}
            await hub.broadcast(plan_id, out, layers=after)
        gone = before - after
        if gone:
            await hub.broadcast(
                plan_id, {"type": f"{kind}.delete", "id": obj_id, "by": by}, layers=gone, hidden_from=after
            )


def push_from_thread(db: Session, phase_id: str | None, message: dict) -> None:
    """Änderung aus einem Sync-Endpunkt an den Plan der Phase und an alle erbenden Pläne."""
    for plan_id, layer, inherited in scene.targets_of(db, phase_id) if phase_id else []:
        out = dict(message)
        if inherited:
            key = next((k for k in ("marker", "image") if k in out), None)
            if key:
                out[key] = {**out[key], "inherited": layer}
        broadcast_from_thread(plan_id, out, layers={layer})


# ─── Verbindung ────────────────────────────────────────────────────────────

def _auth(cookies: dict[str, str], plan_id: str) -> tuple[User, str, Access] | None:
    token = cookies.get(SESSION_COOKIE)
    sess = read_session(token) if token else None
    if not sess:
        return None
    uid, epoch = sess
    with SessionLocal() as db:
        user = db.get(User, uid)
        plan = db.get(Plan, plan_id)
        if user is None or not user.is_active or epoch != (user.session_epoch or 0):
            return None
        if plan is None or plan.deleted_at is not None:
            return None
        access = access_for(user, plan)
        if not access:
            return None
        return user, level_of(user, plan) or "viewer", access


async def live_ws(websocket: WebSocket) -> None:
    plan_id = websocket.path_params["plan_id"]
    if not origin_allowed(websocket.headers.get("origin"), websocket.headers.get("host")):
        await websocket.close(code=4403)
        return
    auth = await run_in_threadpool(_auth, websocket.cookies, plan_id)
    if auth is None:
        await websocket.close(code=4403)
        return
    user, level, access = auth

    # Rechte können sich während der Verbindung ändern (Freigabe, Rolle, Deaktivierung, Archiv):
    # `st` wird vom Wächter-Task regelmäßig neu ermittelt, ein Entzug schließt den Socket.
    st = {"access": access}
    watcher: asyncio.Task | None = None
    try:
        await websocket.accept()
        await hub.join(plan_id, websocket, read=set(access.read))
        hub.set_who(websocket, user.id, user.label)
        await websocket.send_json(
            {"type": "hello", "level": level, "access": access.out(),
             "peers": [p for p in hub.who(plan_id) if p["uid"] != user.id]}
        )
        await hub.broadcast(plan_id, {"type": "presence.join", "user": user.label, "uid": user.id})
        watcher = asyncio.create_task(_watch_auth(websocket, plan_id, st))

        last_cursor = 0.0
        while True:
            try:
                msg = await websocket.receive_json()
            except (ValueError, TypeError):  # kein gültiges JSON
                continue
            if not isinstance(msg, dict):
                continue
            if msg.get("type") == "presence.cursor":  # Rate-Limit: max. ~25/s je Verbindung
                tnow = time.monotonic()
                if tnow - last_cursor < 0.04:
                    continue
                last_cursor = tnow
            try:
                await _handle(websocket, plan_id, user, st["access"], msg)
            except WebSocketDisconnect:
                raise
            except Exception as exc:  # noqa: BLE001  fehlerhafte Nachricht ≠ Verbindungsende
                log.warning("live_ws Nachricht abgelehnt (plan=%s, type=%s): %r", plan_id, msg.get("type"), exc)
                await _reject(websocket, msg.get("cid"), "Ungültige Nachricht")
    except WebSocketDisconnect:
        pass
    except Exception:  # noqa: BLE001
        log.exception("live_ws Fehler (plan=%s)", plan_id)
    finally:
        if watcher is not None:
            watcher.cancel()
        hub.leave(plan_id, websocket)
        try:
            if not hub.uid_present(plan_id, user.id):  # weiterer Tab desselben Nutzers noch offen → bleibt sichtbar
                await hub.broadcast(plan_id, {"type": "presence.leave", "uid": user.id})
        except Exception:  # noqa: BLE001
            log.exception("presence.leave fehlgeschlagen (plan=%s)", plan_id)


AUTH_RECHECK_SECONDS = 20


async def _watch_auth(websocket: WebSocket, plan_id: str, st: dict) -> None:
    """Berechtigungen offener Sockets periodisch neu prüfen: Entzug → schließen,
    Änderung → übernehmen und den Client neu laden lassen."""
    while True:
        await asyncio.sleep(AUTH_RECHECK_SECONDS)
        try:
            auth = await run_in_threadpool(_auth, websocket.cookies, plan_id)
        except Exception:  # noqa: BLE001  DB kurz weg → beim nächsten Mal erneut
            log.exception("live_ws Rechte-Neuprüfung fehlgeschlagen (plan=%s)", plan_id)
            continue
        if auth is None:
            await websocket.close(code=4403)
            return
        access = auth[2]
        if access != st["access"]:
            st["access"] = access
            hub.set_read(websocket, set(access.read))
            await websocket.send_json({"type": "access.changed", "access": access.out()})


async def _reject(ws: WebSocket, cid: str | None, reason: str) -> None:
    await ws.send_json({"type": "reject", "cid": cid, "reason": reason})


def _num(v) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0
    return f if f == f and abs(f) < 1e9 else 0.0


def _arrow(v) -> list[float] | None:
    if isinstance(v, (list, tuple)) and len(v) == 2:
        return [_num(v[0]), _num(v[1])]
    return None


async def _handle(
    ws: WebSocket, plan_id: str, user: User, access: Access, msg: dict, *, only_phases: set[str] | None = None,
) -> None:
    t = msg.get("type")

    # presence.cursor immer erlaubt (auch für Nur-Leser sinnvoll: "Zeigen")
    if t == "presence.cursor":
        await hub.broadcast(plan_id, {
            "type": "presence.cursor", "uid": user.id, "user": user.label,
            "lng": _num(msg.get("lng")), "lat": _num(msg.get("lat")), "hl": bool(msg.get("hl")),
            "arrow": _arrow(msg.get("arrow")),
        })
        return
    if t not in _TYPES:
        await _reject(ws, msg.get("cid"), f"Unbekannter Typ: {t}")
        return

    # Gäste öffentlicher Links haben keinen Benutzer-Datensatz: created_by/updated_by bleiben leer
    dbuid = None if getattr(user, "is_public", False) else user.id
    data = dict(msg["data"]) if isinstance(msg.get("data"), dict) else {}
    data.pop("_guest", None)
    if t == "marker.move":
        data = {}
    msg = {**msg, "data": data}
    try:
        target = await run_in_threadpool(_authorize, plan_id, msg, access, only_phases, dbuid)
    except Denied as exc:
        await _reject(ws, msg.get("cid"), f"Keine Berechtigung: {exc}")
        return
    data = msg["data"]
    if dbuid is None:
        data["_guest"] = user.label
    owner = target.plan_id
    cid = msg.get("cid")

    if t == "marker.create":
        fields = {k: data.get(k) for k in (*MARKER_FIELDS, "_guest") if k in data}
        m = await run_in_threadpool(_create_marker, owner, dbuid, fields)
        await _emit(target, "marker", m["id"], {"type": "marker.upsert", "cid": cid, "marker": m}, user.id)

    elif t in ("marker.move", "marker.modify", "marker.lock"):
        if t == "marker.move":
            fields = {"world_x": msg["world_x"], "world_y": msg["world_y"]}
        elif t == "marker.lock":
            fields = {"locked": bool(msg.get("locked"))}
        else:
            fields = {k: v for k, v in data.items() if k in MARKER_FIELDS}
        res = await run_in_threadpool(_update_marker, owner, msg["id"], dbuid, access.owner, fields)
        if res is None:
            await _reject(ws, cid, "Marker gesperrt oder nicht vorhanden")
        else:
            await _emit(target, "marker", msg["id"], {"type": "marker.upsert", "marker": res}, user.id)

    elif t == "marker.delete":
        if await run_in_threadpool(_delete_marker, owner, msg["id"], access.owner) is False:
            await _reject(ws, cid, "Marker gesperrt oder nicht vorhanden")
        else:
            await _emit(target, "marker", msg["id"], None, user.id)

    elif t == "stroke.commit":
        s = await run_in_threadpool(_create_stroke, owner, dbuid, data)
        await _emit(target, "stroke", s["id"], {"type": "stroke.upsert", "cid": cid, "stroke": s}, user.id)

    elif t == "stroke.modify":
        s = await run_in_threadpool(_update_stroke, owner, msg["id"], data)
        if s is not None:
            await _emit(target, "stroke", msg["id"], {"type": "stroke.upsert", "stroke": s}, user.id)

    elif t == "stroke.delete":
        await run_in_threadpool(_delete_stroke, owner, msg["id"])
        await _emit(target, "stroke", msg["id"], None, user.id)

    elif t == "annotation.create":
        a = await run_in_threadpool(_create_annotation, owner, dbuid, data, access.manage)
        await _emit(target, "annotation", a["id"], {"type": "annotation.upsert", "cid": cid, "annotation": a}, user.id)

    elif t in ("annotation.move", "annotation.modify"):
        fields = {k: v for k, v in data.items() if k in ANNOTATION_FIELDS}
        res = await run_in_threadpool(_update_annotation, owner, msg["id"], dbuid, fields, access.manage)
        if res is not None:
            await _emit(target, "annotation", msg["id"], {"type": "annotation.upsert", "annotation": res}, user.id)

    elif t == "annotation.delete":
        await run_in_threadpool(_delete_annotation, owner, msg["id"])
        await _emit(target, "annotation", msg["id"], None, user.id)

    elif t == "image.modify":
        fields = {k: v for k, v in data.items() if k in IMAGE_UPDATE_FIELDS}
        res = await run_in_threadpool(_update_image, owner, msg["id"], dbuid, fields)
        if res is not None:
            await _emit(target, "image", msg["id"], {"type": "image.upsert", "image": res}, user.id)

    elif t == "image.delete":
        await run_in_threadpool(_delete_image, owner, msg["id"])
        await _emit(target, "image", msg["id"], None, user.id)

    elif t == "placement.create":
        fields = {k: data.get(k) for k in (*PLACEMENT_UPDATE_FIELDS, "image_id", "_guest") if k in data}
        p = await run_in_threadpool(_create_placement, owner, dbuid, fields)
        if p is None:
            await _reject(ws, cid, "Bild nicht gefunden")
            return
        # Wer die Platzierung sieht, braucht auch den Bild-Datensatz
        img = await run_in_threadpool(_image_record, p["image_id"])
        if img is not None:
            await _emit(target, "image", img["id"], {"type": "image.upsert", "image": img}, user.id)
        await _emit(target, "placement", p["id"], {"type": "placement.upsert", "cid": cid, "placement": p}, user.id)

    elif t in ("placement.move", "placement.modify"):
        fields = {k: v for k, v in data.items() if k in PLACEMENT_UPDATE_FIELDS}
        res = await run_in_threadpool(_update_placement, owner, msg["id"], dbuid, fields)
        if res is not None:
            await _emit(target, "placement", msg["id"], {"type": "placement.upsert", "placement": res}, user.id)

    elif t == "placement.delete":
        await run_in_threadpool(_delete_placement, owner, msg["id"])
        await _emit(target, "placement", msg["id"], None, user.id)


# ─── DB-Operationen (im Threadpool) ────────────────────────────────────────

def _losses(status: str, strength: int) -> int:
    return int(strength or 0) if status == "destroyed" else 0


def _sync_node(db, node_id: str | None, *, delta: int = 0) -> None:
    """ORBAT-Knoten pflegen: ``qty_current`` um ``delta`` verschieben (Verluste
    durch zerstörte Marker; manuelle Korrektur bleibt erhalten), Status = schlimmster
    Status der verknüpften Marker."""
    if not node_id:
        return
    n = db.get(OrbatNode, node_id)
    if n is None:
        return
    if delta:
        # atomar in der DB (kein Read-Modify-Write -> keine Lost Updates bei parallelen Sockets)
        new_qty = func.coalesce(OrbatNode.qty_current, 0) + delta
        db.execute(
            update(OrbatNode).where(OrbatNode.id == node_id)
            .values(qty_current=case((new_qty < 0, 0), else_=new_qty))
            .execution_options(synchronize_session="fetch")
        )
    states = [
        status_from_sidc(m.sidc)
        for m in db.scalars(select(Marker).where(Marker.orbat_node_id == node_id))
    ]
    if states:
        n.status = (
            "destroyed" if "destroyed" in states
            else "damaged" if "damaged" in states
            else "active"
        )
    db.commit()


def _check_phase(db, plan_id: str, pid: str | None) -> str | None:
    """Angegebene Phase muss zu diesem Plan gehören (sonst ValueError -> reject)."""
    if not pid:
        return None
    if not isinstance(pid, str):
        raise ValueError("phase_id")
    p = db.get(Phase, pid)
    if p is None or p.plan_id != plan_id or p.deleted_at is not None:
        raise ValueError("Phase gehört nicht zu diesem Plan")
    return pid


def _need_phase(db, plan_id: str, pid: str | None) -> str:
    """Jedes Element gehört zu einer Phase."""
    checked = _check_phase(db, plan_id, pid)
    if checked is None:
        raise ValueError("phase_id fehlt")
    return checked


AREA_MAX_POINTS = 200


def _clean_area(v) -> dict | None:
    """Bereich eines Pins: höchstens 200 Punkte [lng, lat]; weniger als 2 Punkte = kein Bereich.
    Geschlossen nur ab 3 Punkten."""
    if not isinstance(v, dict) or not isinstance(v.get("pts"), list):
        return None
    pts = []
    for p in v["pts"][:AREA_MAX_POINTS]:
        if isinstance(p, (list, tuple)) and len(p) == 2:
            pts.append([_num(p[0]), _num(p[1])])
    if len(pts) < 2:
        return None
    out: dict = {"pts": pts, "closed": bool(v.get("closed")) and len(pts) >= 3}
    # optionaler Stil: Farbe "#rrggbb", Füllmuster, Stärke in % (wie bei benannten Flächen)
    col = v.get("color")
    if isinstance(col, str) and _TINT_RE.match(col):
        out["color"] = col.lower()
    if v.get("pattern") in FILL_PATTERNS:
        out["pattern"] = v["pattern"]
    if v.get("strength") is not None:
        out["strength"] = _clean_strength(v["strength"])
    try:
        w = float(v["width"]) if v.get("width") is not None else None
    except (TypeError, ValueError):
        w = None
    if w is not None and 0.5 <= w <= 20:
        out["width"] = w
    if v.get("fill") is False:
        out["fill"] = False
    return out


def _plan_node(db, plan_id: str, node_id: str | None) -> str | None:
    """ORBAT-Knoten nur akzeptieren, wenn dessen ORBAT an diesen Plan gehängt ist."""
    if not node_id:
        return None
    n = db.get(OrbatNode, node_id)
    if n is None or db.get(PlanOrbat, (plan_id, n.orbat_id)) is None:
        return None
    return node_id


def _plan_layer(db, plan_id: str, layer_id: str | None) -> str | None:
    """Taktischen Layer nur akzeptieren, wenn er zu diesem Plan gehört."""
    ly = db.get(Layer, layer_id) if isinstance(layer_id, str) and layer_id else None
    return ly.id if ly is not None and ly.plan_id == plan_id else None


def _create_marker(plan_id: str, uid: str, data: dict) -> dict:
    with SessionLocal() as db:
        guest = _guest_of(uid, data)
        data = {k: v for k, v in data.items() if k != "_guest"}
        data = {**data, "phase_id": _need_phase(db, plan_id, data.get("phase_id"))}
        if data.get("orbat_node_id"):
            data["orbat_node_id"] = _plan_node(db, plan_id, data["orbat_node_id"])
        if data.get("layer_id"):
            data["layer_id"] = _plan_layer(db, plan_id, data["layer_id"])
        m = Marker(plan_id=plan_id, created_by=uid, updated_by=uid, guest_name=guest,
                   **_clean_marker_fields(data))
        db.add(m)
        db.commit()
        _sync_node(db, m.orbat_node_id,
                   delta=-_losses(status_from_sidc(m.sidc), m.orbat_strength))
        return _marker_out(m, _author_of(db, m))


def _update_marker(plan_id: str, marker_id: str, uid: str, is_owner: bool, fields: dict) -> dict | None:
    with SessionLocal() as db:
        m = db.get(Marker, marker_id)
        if m is None or m.plan_id != plan_id:
            return None
        if m.locked and not is_owner and "locked" not in fields:
            return None
        old_node = m.orbat_node_id
        old_loss = _losses(status_from_sidc(m.sidc), m.orbat_strength)
        fields = dict(fields)
        if "phase_id" in fields:
            fields["phase_id"] = _need_phase(db, plan_id, fields["phase_id"])
        if fields.get("orbat_node_id"):
            fields["orbat_node_id"] = _plan_node(db, plan_id, fields["orbat_node_id"])
        if fields.get("layer_id"):
            fields["layer_id"] = _plan_layer(db, plan_id, fields["layer_id"])
        if m.area and "area" not in fields and ("world_x" in fields or "world_y" in fields):
            dx = float(fields.get("world_x", m.world_x)) - m.world_x
            dy = float(fields.get("world_y", m.world_y)) - m.world_y
            if dx or dy:  # Bereich wandert mit dem Marker (Client schickt ihn beim Verschieben nicht mit)
                m.area = {**m.area, "pts": [[p[0] + dx, p[1] + dy] for p in m.area.get("pts", [])]}
        for k, v in _clean_marker_fields(fields).items():
            setattr(m, k, v)
        m.updated_by = uid
        m.updated_at = now()
        db.commit()
        new_loss = _losses(status_from_sidc(m.sidc), m.orbat_strength)
        if old_node != m.orbat_node_id:
            _sync_node(db, old_node, delta=old_loss)          # Verlust zieht mit dem Marker weg
            _sync_node(db, m.orbat_node_id, delta=-new_loss)  # am neuen Knoten neu ansetzen (auch wenn vorher unverknüpft)
        else:
            _sync_node(db, m.orbat_node_id, delta=old_loss - new_loss)
        return _marker_out(m, _author_of(db, m))


def _delete_marker(plan_id: str, marker_id: str, is_owner: bool):
    """Gibt die phase_id des gelöschten Markers zurück (kann None sein), oder
    ``False`` wenn nicht gelöscht (gesperrt / nicht vorhanden)."""
    with SessionLocal() as db:
        m = db.get(Marker, marker_id)
        if m is None or m.plan_id != plan_id or (m.locked and not is_owner):
            return False
        pid = m.phase_id
        node_id = m.orbat_node_id
        loss = _losses(status_from_sidc(m.sidc), m.orbat_strength)
        db.delete(m)
        db.commit()
        _sync_node(db, node_id, delta=loss)  # Verlust dieses Markers entfällt
        return pid


MAX_STROKE_POINTS = 5000


def _clean_points(pts) -> list:
    """Punktliste prüfen: Liste von [x, y, ...] mit endlichen Zahlen, max. MAX_STROKE_POINTS."""
    if not isinstance(pts, list) or len(pts) > MAX_STROKE_POINTS:
        raise ValueError("points")
    for p in pts:
        if not isinstance(p, (list, tuple)) or len(p) < 2 or any(
            isinstance(c, bool) or not isinstance(c, (int, float)) or c != c or abs(c) > 1e9 for c in p
        ):
            raise ValueError("points")
    return pts


STROKE_NAME_MAX = 128
# Ziffern-SIDC (APP-6D/2525D: 20 Stellen, 2525E/APP-6E: 30 Stellen) oder 15-stelliger
# Buchstaben-SIDC (2525C: Großbuchstaben, Ziffern, "-" und "*").
_SIDC_NUM_RE = re.compile(r"^(?:\d{20}|\d{30})$")
_SIDC_LETTER_RE = re.compile(r"^[A-Z0-9*\-]{15}$")


def clean_sidc(v) -> str:
    """SIDC einer Fläche prüfen; ungültig/leer -> ""."""
    if not isinstance(v, str):
        return ""
    v = v.strip().upper()
    return v if _SIDC_NUM_RE.match(v) or _SIDC_LETTER_RE.match(v) else ""


def _clean_stroke_name(v) -> str:
    if not isinstance(v, str):
        return ""
    # Steuerzeichen raus, Leerraum zusammenfassen, kürzen
    v = "".join(ch for ch in v if ch >= " " or ch == "\t")
    return " ".join(v.split())[:STROKE_NAME_MAX]


FILL_PATTERNS = ("diag", "vert", "horiz", "cross", "solid")


def _clean_pattern(v) -> str:
    return v if v in FILL_PATTERNS else "diag"


def _clean_strength(v) -> int:
    try:
        return max(5, min(100, int(v)))
    except (TypeError, ValueError):
        return 25


STROKE_DOT = "dot"  # einfacher Punkt: genau 1 Punkt, nie geschlossen, Text = name
STROKE_MEASURE = "measure"  # Lineal: gespeicherte Messlinie (Linie, nie geschlossen)


def _create_stroke(plan_id: str, uid: str, data: dict) -> dict:
    with SessionLocal() as db:
        pts = _clean_points(data.get("points", []))
        kind = str(data.get("kind", "freehand"))[:32]
        if kind == STROKE_DOT and len(pts) != 1:
            raise ValueError("points")
        s = Stroke(
            plan_id=plan_id, created_by=uid, guest_name=_guest_of(uid, data),
            phase_id=_need_phase(db, plan_id, data.get("phase_id")), layer_id=_plan_layer(db, plan_id, data.get("layer_id")),
            extra_phase_ids=_clean_ids(data.get("extra_phase_ids")),
            kind=kind, points=pts,
            channel=str(data.get("channel") or ""),
            color=int(data.get("color", -1)), width=float(data.get("width", -1)),
            closed=kind not in (STROKE_DOT, STROKE_MEASURE) and data.get("closed") is True and len(pts) >= 3,
            name=_clean_stroke_name(data.get("name")),
            sidc=clean_sidc(data.get("sidc")),
            ai_text=_clean_stroke_name(data.get("ai_text")),
            fill=data.get("fill") is not False,
            fill_pattern=_clean_pattern(data.get("fill_pattern")),
            fill_strength=_clean_strength(data.get("fill_strength", 25)),
        )
        db.add(s)
        db.commit()
        return _stroke_out(s, _author_of(db, s))


def _stroke_out(s: Stroke, author: str | None = None) -> dict:
    return {**scene.stroke_dict(s), "author": author}


def _update_stroke(plan_id: str, stroke_id: str, data: dict) -> dict | None:
    with SessionLocal() as db:
        s = db.get(Stroke, stroke_id)
        if s is None or s.plan_id != plan_id:
            return None
        pts = data.get("points")
        is_dot = s.kind == STROKE_DOT
        # Punkt: genau 1 Punkt (Verschieben); Linie: mindestens 2 Punkte
        if isinstance(pts, list) and (len(pts) == 1 if is_dot else len(pts) >= 2):
            s.points = [[float(p[0]), float(p[1])] for p in _clean_points(pts)]
        if data.get("color") is not None:
            s.color = int(data["color"])
        if data.get("width") is not None:
            s.width = float(data["width"])
        if "phase_id" in data:
            s.phase_id = _need_phase(db, plan_id, data["phase_id"])
        if "extra_phase_ids" in data:
            s.extra_phase_ids = _clean_ids(data["extra_phase_ids"])
        if "channel" in data:
            s.channel = str(data["channel"] or "")
        if "layer_id" in data:
            s.layer_id = _plan_layer(db, plan_id, data["layer_id"])
        if "name" in data:
            s.name = _clean_stroke_name(data["name"])
        if "sidc" in data:
            s.sidc = clean_sidc(data["sidc"])
        if "ai_text" in data:
            s.ai_text = _clean_stroke_name(data["ai_text"])
        if "fill" in data:
            s.fill = data["fill"] is not False
        if "fill_pattern" in data:
            s.fill_pattern = _clean_pattern(data["fill_pattern"])
        if "fill_strength" in data:
            s.fill_strength = _clean_strength(data["fill_strength"])
        if "closed" in data:
            s.closed = data["closed"] is True
        # Geschlossen nur mit mindestens 3 Punkten (auch nach Punkt-Änderung)
        s.closed = s.kind not in (STROKE_DOT, STROKE_MEASURE) and bool(s.closed) and len(s.points or []) >= 3
        db.commit()
        return _stroke_out(s, _author_of(db, s))


def _delete_stroke(plan_id: str, stroke_id: str) -> str | None:
    with SessionLocal() as db:
        s = db.get(Stroke, stroke_id)
        if s is None or s.plan_id != plan_id:
            return None
        pid = s.phase_id
        db.delete(s)
        db.commit()
        return pid


def _clean_color(v) -> str:
    """Stern-Farbe: "#rrggbb" oder leer (Standardfarbe)."""
    v = str(v or "").strip().lower()
    return v if re.fullmatch(r"#[0-9a-f]{6}", v) else ""


def _annotation_out(a: Annotation) -> dict:
    return {**scene.annotation_dict(a), "plan_id": a.plan_id}


def _create_annotation(plan_id: str, uid: str, data: dict, manage: bool = False) -> dict:
    with SessionLocal() as db:
        a = Annotation(
            plan_id=plan_id, created_by=uid, updated_by=uid,
            phase_id=_need_phase(db, plan_id, data.get("phase_id")),
            extra_phase_ids=_clean_ids(data.get("extra_phase_ids")),
            world_x=float(data.get("world_x", 0)), world_y=float(data.get("world_y", 0)),
            text=str(data.get("text", ""))[:8000], width=float(data.get("width", 220)),
            height=float(data.get("height", 0)),
            scale_fixed=bool(data.get("scale_fixed", False)),
            ref_zoom=float(data.get("ref_zoom", 0)),
            area=_clean_area(data.get("area")),
            color=_clean_color(data.get("color")),
        )
        a.placed = placed_svc.allowed(a.text) if manage else []
        db.add(a)
        db.flush()
        placed_svc.thaw(db, plan_id, placed_svc.keys_of(a))  # neu platziert = aktueller Stand
        _index_annotation(db, a)
        db.commit()
        return _annotation_out(a)


def _index_annotation(db: Session, a: Annotation) -> None:
    """Verknüpfungs-Codes der Annotation im Projekt-Index führen (nur Pläne in einem Projekt)."""
    plan = db.get(Plan, a.plan_id)
    if plan is not None and plan.project_id:
        refs_svc.rebuild(db, plan.project_id, "annotation", a.id, a.text)


def _update_annotation(plan_id: str, ann_id: str, uid: str | None, fields: dict,
                       manage: bool = False) -> dict | None:
    with SessionLocal() as db:
        a = db.get(Annotation, ann_id)
        if a is None or a.plan_id != plan_id:
            return None
        if "text" in fields:
            fields["text"] = str(fields["text"])[:8000]
            if manage:
                fields["placed"] = placed_svc.allowed(fields["text"], a)
                before = set(a.placed or [])
                placed_svc.thaw(db, plan_id, [k for k in placed_svc.codes(fields["text"])
                                              if ":".join(k) in fields["placed"] and ":".join(k) not in before])
        if "extra_phase_ids" in fields:
            fields["extra_phase_ids"] = _clean_ids(fields["extra_phase_ids"])
        if "phase_id" in fields:
            fields["phase_id"] = _need_phase(db, plan_id, fields["phase_id"])
        if "area" in fields:
            fields["area"] = _clean_area(fields["area"])
        if "color" in fields:
            fields["color"] = _clean_color(fields["color"])
        for k, v in fields.items():
            setattr(a, k, v)
        a.updated_by = uid
        a.updated_at = now()
        if "text" in fields:
            _index_annotation(db, a)
        db.commit()
        return _annotation_out(a)


def _delete_annotation(plan_id: str, ann_id: str) -> None:
    with SessionLocal() as db:
        a = db.get(Annotation, ann_id)
        if a is None or a.plan_id != plan_id:
            return
        refs_svc.drop(db, "annotation", [a.id])
        db.delete(a)
        db.commit()


# ── Plan-Bilder ────────────────────────────────────────────────────────────

# Nur noch Metadaten - Karten-Platzierung läuft über ImagePlacement/image_placements.
IMAGE_UPDATE_FIELDS = ("caption", "note", "phase_id")


def _image_out(i: PlanImage, author: str | None = None) -> dict:
    return {
        "id": i.id, "plan_id": i.plan_id, "phase_id": i.phase_id,
        "filename": i.filename, "content_type": i.content_type, "byte_size": i.byte_size,
        "natural_w": i.natural_w, "natural_h": i.natural_h, "caption": i.caption, "note": i.note,
        "author": author,
    }


def _create_image(plan_id: str, uid: str | None, meta: dict, raw: bytes, sniff: tuple[str, int, int]) -> dict:
    ct, w, h = sniff
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        i = PlanImage(
            plan_id=plan_id, created_by=uid, updated_by=uid,
            project_id=plan.project_id if plan is not None else None,
            phase_id=_need_phase(db, plan_id, meta.get("phase_id")),
            filename=str(meta.get("filename", ""))[:255],
            caption=str(meta.get("caption", ""))[:2000],
            content_type=ct, byte_size=len(raw), natural_w=w, natural_h=h,
            data=raw, guest_name=_guest_of(uid, meta),
        )
        db.add(i)
        db.commit()
        return _image_out(i, _author_of(db, i))


def _update_image(plan_id: str, image_id: str, uid: str | None, fields: dict) -> dict | None:
    with SessionLocal() as db:
        i = db.get(PlanImage, image_id)
        if i is None or i.plan_id != plan_id:
            return None
        if "caption" in fields:
            fields["caption"] = str(fields["caption"])[:2000]
        if "note" in fields:
            fields["note"] = str(fields["note"])[:20000]
        if "phase_id" in fields:
            fields["phase_id"] = _need_phase(db, plan_id, fields["phase_id"])
        for k, v in fields.items():
            setattr(i, k, v)
        i.updated_by = uid
        i.updated_at = now()
        db.commit()
        return _image_out(i, _author_of(db, i))


def _delete_image(plan_id: str, image_id: str) -> str | None:
    with SessionLocal() as db:
        i = db.get(PlanImage, image_id)
        if i is None or i.plan_id != plan_id:
            return None
        pid = i.phase_id
        # Explizit statt nur per DB-CASCADE: SQLite (Tests) erzwingt Fremdschlüssel
        # ohne "PRAGMA foreign_keys=ON" standardmäßig nicht.
        for p in db.scalars(select(ImagePlacement).where(ImagePlacement.image_id == image_id)):
            db.delete(p)
        db.delete(i)
        db.commit()
        return pid


# ── Bild-Platzierungen (ein Bild kann mehrfach/in mehreren Phasen liegen) ──

PLACEMENT_UPDATE_FIELDS = ("world_x", "world_y", "map_width", "scale_fixed", "ref_zoom", "phase_id", "extra_phase_ids")


def _image_record(image_id: str) -> dict | None:
    with SessionLocal() as db:
        i = db.get(PlanImage, image_id)
        return None if i is None else _image_out(i, _author_of(db, i))


def _placement_out(p: ImagePlacement, author: str | None = None) -> dict:
    return {
        "author": author,
        "id": p.id, "image_id": p.image_id, "plan_id": p.plan_id, "phase_id": p.phase_id,
        "world_x": p.world_x, "world_y": p.world_y, "map_width": p.map_width,
        "scale_fixed": p.scale_fixed, "ref_zoom": p.ref_zoom,
        "extra_phase_ids": list(p.extra_phase_ids or []),
    }


def _create_placement(plan_id: str, uid: str | None, data: dict) -> dict | None:
    with SessionLocal() as db:
        img = db.get(PlanImage, data.get("image_id"))
        if img is None or img.plan_id != plan_id:
            return None
        p = ImagePlacement(
            plan_id=plan_id, image_id=img.id, created_by=uid, updated_by=uid, guest_name=_guest_of(uid, data),
            phase_id=_need_phase(db, plan_id, data.get("phase_id")),
            world_x=float(data.get("world_x", 0)), world_y=float(data.get("world_y", 0)),
            map_width=float(data.get("map_width", 240)),
            scale_fixed=bool(data.get("scale_fixed", False)),
            ref_zoom=float(data.get("ref_zoom", 0)),
            extra_phase_ids=_clean_ids(data.get("extra_phase_ids")),
        )
        db.add(p)
        db.commit()
        return _placement_out(p, _author_of(db, p))


def _update_placement(plan_id: str, placement_id: str, uid: str | None, fields: dict) -> dict | None:
    with SessionLocal() as db:
        p = db.get(ImagePlacement, placement_id)
        if p is None or p.plan_id != plan_id:
            return None
        if "phase_id" in fields:
            fields["phase_id"] = _need_phase(db, plan_id, fields["phase_id"])
        if "extra_phase_ids" in fields:
            fields["extra_phase_ids"] = _clean_ids(fields["extra_phase_ids"])
        for k, v in fields.items():
            setattr(p, k, v)
        p.updated_by = uid
        p.updated_at = now()
        db.commit()
        return _placement_out(p, _author_of(db, p))


def _delete_placement(plan_id: str, placement_id: str) -> str | None:
    with SessionLocal() as db:
        p = db.get(ImagePlacement, placement_id)
        if p is None or p.plan_id != plan_id:
            return None
        pid = p.phase_id
        db.delete(p)
        db.commit()
        return pid
