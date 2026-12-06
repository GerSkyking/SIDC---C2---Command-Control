"""WebSocket-Endpoint pro Plan — autoritativer Server.

Client rendert Anlegen/Freihand optimistisch und schickt eine temporäre `cid`;
der Server bestätigt mit der echten ID (`marker.upsert` inkl. `cid`) oder lehnt
mit `reject` ab. Verschieben/Ändern/Löschen/Sperren laufen ausschließlich über den
Server und werden gegen Rechte + Marker-Lock geprüft.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import timedelta, timezone

from sqlalchemy import case, func, select, update
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocket, WebSocketDisconnect

from ..db import SessionLocal
from ..models import Annotation, ImagePlacement, Marker, OrbatNode, Phase, Plan, PlanImage, PlanOrbat, Stroke, User, now
from ..sidc_status import status_from_sidc
from ..permissions import (
    effective_caps,
    effective_level,
    effective_mission_builder,
    effective_zeus,
    plane_allowed,
    sees_all_builder_phases,
    rank,
)
from ..security import SESSION_COOKIE, origin_allowed, read_session
from ..services import refs as refs_svc
from ..services.notes_layer import annotation_zeus_open, ensure_notes_phase, get_notes_phase
from ..services.realtime import hub

log = logging.getLogger("sidc.live")

MARKER_FIELDS = (
    "phase_id", "extra_phase_ids", "layer_id", "orbat_node_id", "orbat_strength", "sidc", "world_x", "world_y",
    "rotation_degrees", "icon_rotation", "scale",
    "unit_text", "ai_text", "channel", "timestamp_visible",
    "linked_group_id", "point_index", "line_color", "line_width", "tint", "area",
)

_TINT_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def _clean_marker_fields(fields: dict) -> dict:
    """Farbwert auf "#rrggbb" oder "" normalisieren (kommt ungeprüft vom Client)."""
    if "extra_phase_ids" in fields:
        v = fields["extra_phase_ids"]
        fields["extra_phase_ids"] = [str(x) for x in v if isinstance(x, str)][:32] if isinstance(v, list) else []
    if "tint" in fields:
        v = fields["tint"]
        fields["tint"] = v.lower() if isinstance(v, str) and _TINT_RE.match(v) else ""
    if "area" in fields:
        fields["area"] = _clean_area(fields["area"])
    return fields


def _auth(cookies: dict[str, str], plan_id: str) -> tuple[User, Plan, str, dict, bool, bool, dict] | None:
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
        level = effective_level(db, user, plan)
        if level is None:
            return None
        pj = plan.project_id
        # Rollen × Phasentyp (zusätzlich zur Plan-ACL): wer darf welche Phasentypen sehen/bearbeiten
        perm = {
            "see_builder": sees_all_builder_phases(db, user, pj),
            "player_edit": plane_allowed(db, user, pj, "player", "edit"),
            "player_create": plane_allowed(db, user, pj, "player", "create"),
            "zeus_view": plane_allowed(db, user, pj, "zeus", "view"),
            "zeus_edit": plane_allowed(db, user, pj, "zeus", "edit"),
        }
        return (
            user, plan, level, effective_caps(db, user, plan),
            effective_mission_builder(db, user, pj), effective_zeus(db, user), perm,
        )


_BUILDER_PHASES: dict[str, set[str]] = {}
_KNOWN_PHASES: dict[str, set[str]] = {}  # alle bekannten Phasen-IDs (Spieler + Builder) je Plan
_RELEASED_BUILDER_PHASES: dict[str, set[str]] = {}
_LOCKED_PLAYER: dict[str, set[str]] = {}  # gesperrte Spielerphasen (Base): für alle schreibgeschützt
_ZEUS_PHASES: dict[str, set[str]] = {}  # Phasen des Typs „zeus“ je Plan
_NOTES_PHASES: dict[str, set[str]] = {}  # feste Phase des Layers „Missionsbau-Notizen“ je Plan


def _refresh_builder_phases(plan_id: str) -> set[str]:
    with SessionLocal() as db:
        rows = list(
            db.scalars(select(Phase).where(Phase.plan_id == plan_id, Phase.plane == "builder"))
        )
        ids = {p.id for p in rows}
        _NOTES_PHASES[plan_id] = {p.id for p in rows if p.role == "notes"}
        _ZEUS_PHASES[plan_id] = set(
            db.scalars(select(Phase.id).where(Phase.plan_id == plan_id, Phase.plane == "zeus"))
        )
        _KNOWN_PHASES[plan_id] = set(db.scalars(select(Phase.id).where(Phase.plan_id == plan_id)))
        locked_ids = set(
            db.scalars(
                select(Phase.id).where(
                    Phase.plan_id == plan_id, Phase.plane == "player", Phase.locked.is_(True)
                )
            )
        )
        _LOCKED_PLAYER[plan_id] = locked_ids
        # 1:1 gepaarte "Spiegel"-Phase (sub_ordering 0) einer gesperrten Spieler-
        # Phase — für alle sichtbar. Echte Zwischenphasen (sub_ordering >= 1)
        # bleiben builder-only, auch unter derselben Spieler-Phase.
        released = {
            p.id for p in rows
            if p.player_released or (p.parent_id in locked_ids and (p.sub_ordering or 0) == 0)
        }
    _BUILDER_PHASES[plan_id] = ids
    _RELEASED_BUILDER_PHASES[plan_id] = released
    return ids


def _phase_is_builder(plan_id: str, phase_id: str | None) -> bool:
    """Für's Bearbeiten-Gate: JEDE Builder-Phase, auch die freigegebene."""
    if not phase_id:
        return False
    ids = _BUILDER_PHASES.get(plan_id)
    # nur bei UNBEKANNTER Phase (neu angelegt) neu laden - nicht bei jeder Spieler-Phase
    if ids is None or phase_id not in _KNOWN_PHASES.get(plan_id, ()):
        ids = _refresh_builder_phases(plan_id)
    return phase_id in ids


def _phase_is_notes(plan_id: str, phase_id: str | None) -> bool:
    """Phase des Layers „Missionsbau-Notizen“ (nur Missionsbau, Zeus nur per Einzelfreigabe)."""
    return bool(phase_id) and _phase_is_builder(plan_id, phase_id) and phase_id in _NOTES_PHASES.get(plan_id, ())


def _phase_plane(plan_id: str, phase_id: str | None) -> str:
    """Phasentyp einer Phase: ‚builder‘, ‚zeus‘ oder ‚player‘ (auch ohne Phase = global)."""
    if _phase_is_builder(plan_id, phase_id):
        return "builder"
    return "zeus" if phase_id and phase_id in _ZEUS_PHASES.get(plan_id, ()) else "player"


async def _prime_phases(plan_id: str, phase_ids) -> None:
    """Phasen-Cache im Threadpool auffrischen, damit die synchronen Gates im Event-Loop
    nicht auf die DB warten."""
    known = _KNOWN_PHASES.get(plan_id)
    if known is None or any(isinstance(x, str) and x and x not in known for x in phase_ids):
        await run_in_threadpool(_refresh_builder_phases, plan_id)


def _zeus_phase_open(plan_id: str, phase_id: str | None) -> bool:
    """Missionsbau-Phase ist jetzt für Zeus freigegeben (und die Frist nicht abgelaufen)."""
    if not phase_id:
        return False
    with SessionLocal() as db:
        p = db.get(Phase, phase_id)
        if p is None or p.plan_id != plan_id or (p.plane or "player") != "builder" or not p.zeus_released:
            return False
        if p.zeus_until is None:
            return True
        until = p.zeus_until if p.zeus_until.tzinfo else p.zeus_until.replace(tzinfo=timezone.utc)
        return until > now()


def _phase_is_hidden_builder(plan_id: str, phase_id: str | None) -> bool:
    """Für die Broadcast-Sichtbarkeit: Builder-Phase, AUSSER der an eine gesperrte
    Spieler-Phase gekoppelten "Spiegel"-Phase (die geht an alle Sockets)."""
    if not _phase_is_builder(plan_id, phase_id):
        return False
    return phase_id not in _RELEASED_BUILDER_PHASES.get(plan_id, set())


def _marker_out(m: Marker, author: str | None = None) -> dict:
    return {
        "id": m.id, "phase_id": m.phase_id, "extra_phase_ids": list(m.extra_phase_ids or []),
        "layer_id": m.layer_id,
        "orbat_node_id": m.orbat_node_id, "orbat_strength": m.orbat_strength, "sidc": m.sidc,
        "world_x": m.world_x, "world_y": m.world_y,
        "rotation_degrees": m.rotation_degrees, "icon_rotation": m.icon_rotation, "scale": m.scale,
        "unit_text": m.unit_text, "ai_text": m.ai_text, "channel": m.channel,
        "author": author,
        "locked": m.locked, "timestamp_visible": m.timestamp_visible,
        "linked_group_id": m.linked_group_id, "point_index": m.point_index,
        "line_color": m.line_color, "line_width": m.line_width, "tint": m.tint or "", "area": m.area,
    }


def _guest_label(obj) -> str | None:
    g = getattr(obj, "guest_name", None)
    return f"{g} (Gast)" if g else None


def _guest_of(uid: str | None, data: dict) -> str | None:
    """Name eines Gasts (öffentlicher Link) für neue Objekte; angemeldete Nutzer haben keinen."""
    g = data.get("_guest") if uid is None else None
    return str(g)[:32] if g else None


def _author_of(db, obj: Marker | PlanImage | Stroke | ImagePlacement) -> str | None:
    if not obj.created_by:
        return _guest_label(obj)
    u = db.get(User, obj.created_by)
    return u.label if u else None


async def live_ws(websocket: WebSocket) -> None:
    plan_id = websocket.path_params["plan_id"]
    if not origin_allowed(websocket.headers.get("origin"), websocket.headers.get("host")):
        await websocket.close(code=4403)
        return
    auth = await run_in_threadpool(_auth, websocket.cookies, plan_id)
    if auth is None:
        await websocket.close(code=4403)
        return
    user, _plan, level, caps, is_builder, is_zeus, perm = auth
    is_owner = rank(level) >= rank("owner")

    # Rechte können sich während der Verbindung ändern (ACL, Deaktivierung, Plan gelöscht):
    # `st` wird vom Wächter-Task regelmäßig neu ermittelt, ein Entzug schließt den Socket.
    st = {"caps": caps, "is_owner": is_owner, "is_builder": is_builder, "is_zeus": is_zeus, "perm": perm}
    watcher: asyncio.Task | None = None
    try:
        await websocket.accept()
        await hub.join(
            plan_id, websocket, is_builder=perm["see_builder"], is_zeus=is_zeus, zeus_view=perm["zeus_view"], is_mb=is_builder
        )
        hub.set_who(websocket, user.id, user.label)
        await websocket.send_json(
            {"type": "hello", "level": level, "caps": caps, "mission_builder": is_builder, "zeus": is_zeus, "perm": perm,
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
                await _handle(
                    websocket, plan_id, user, st["caps"], st["is_owner"], st["is_builder"], st["is_zeus"], msg,
                    st["perm"],
                )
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
    Änderung (Rolle/Caps/Missionsbau/Zeus) → übernehmen."""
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
        _u, _p, level, caps, is_builder, is_zeus, perm = auth
        if (is_builder, is_zeus, perm) != (st["is_builder"], st["is_zeus"], st["perm"]):
            hub.set_roles(  # Hub-Mitgliedschaft nachziehen
                websocket, is_builder=perm["see_builder"], is_zeus=is_zeus, zeus_view=perm["zeus_view"], is_mb=is_builder
            )
        st.update(caps=caps, is_owner=rank(level) >= rank("owner"), is_builder=is_builder, is_zeus=is_zeus, perm=perm)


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
    ws: WebSocket, plan_id: str, user: User, caps: dict, is_owner: bool,
    is_builder: bool, is_zeus: bool, msg: dict, perm: dict | None = None,
) -> None:
    perm = perm or {"player_edit": True, "zeus_edit": False}
    t = msg.get("type")
    # Gäste öffentlicher Links haben keinen Benutzer-Datensatz: created_by/updated_by bleiben leer
    dbuid = None if getattr(user, "is_public", False) else user.id
    if dbuid is None and isinstance(msg.get("data"), dict):  # Gast: Name am Objekt vermerken
        msg = {**msg, "data": {**msg["data"], "_guest": user.label}}

    def bo(phase_id: str | None) -> bool:
        """Bearbeiten-Gate: JEDE Builder-Phase (auch die freigegebene) ist Missionsbauern
        vorbehalten."""
        return _phase_is_builder(plan_id, phase_id)

    def hb(phase_id: str | None) -> bool:
        """builder_only fürs Broadcasten: Builder-Phase, AUSSER der an eine gesperrte
        Spieler-Phase gekoppelten "Spiegel"-Phase → die geht an alle Sockets."""
        return _phase_is_hidden_builder(plan_id, phase_id)

    async def bflags(phase_id: str | None) -> dict:
        """Broadcast-Flags: Builder-Phasen nur an Missionsbauer — und an Zeus, solange freigegeben."""
        hidden = hb(phase_id)
        return {
            "builder_only": hidden, "zeus_ok": hidden and await run_in_threadpool(_zeus_phase_open, plan_id, phase_id),
            "zeus_plane": _phase_plane(plan_id, phase_id) == "zeus",
            "notes_layer": _phase_is_notes(plan_id, phase_id),
        }

    async def blocked(phase_id: str | None) -> bool:
        """Nicht-Missionsplaner: Missionsbauphasen sind nicht bearbeitbar (auch nicht für Zeus: eigene Zeusphasen)."""
        return bo(phase_id)

    _d = msg.get("data") if isinstance(msg.get("data"), dict) else {}
    _ex = _d.get("extra_phase_ids")
    await _prime_phases(plan_id, [_d.get("phase_id"), *(_ex if isinstance(_ex, list) else [])])

    # presence.cursor immer erlaubt (auch für Nur-Leser sinnvoll: "Zeigen")
    if t == "presence.cursor":
        await hub.broadcast(plan_id, {
            "type": "presence.cursor", "uid": user.id, "user": user.label,
            "lng": _num(msg.get("lng")), "lat": _num(msg.get("lat")), "hl": bool(msg.get("hl")),
            "arrow": _arrow(msg.get("arrow")),
        })
        return

    need = {
        "marker.create": "place",
        "marker.move": "move",
        "marker.modify": "move",
        "marker.lock": "move",
        "marker.delete": "delete",
        "stroke.commit": "draw",
        "stroke.modify": "draw",
        "stroke.delete": "draw",
        "annotation.create": "place",
        "annotation.move": "move",
        "annotation.modify": "move",
        "annotation.delete": "delete",
        "image.modify": "move",
        "image.delete": "delete",
        "placement.create": "place",
        "placement.move": "move",
        "placement.modify": "move",
        "placement.delete": "delete",
    }.get(t or "")
    if need is None:
        await _reject(ws, msg.get("cid"), f"Unbekannter Typ: {t}")
        return
    if not caps.get(need):
        await _reject(ws, msg.get("cid"), f"Keine Berechtigung: {need}")
        return

    # Projekt-Pläne: Annotationen sind entweder normale Notizen (Phase wie jedes andere Objekt) oder
    # liegen auf dem Layer "Missionsbau-Notizen" (feste notes-Phase, nur Missionsbau). Den Layer wählt
    # nur ein Missionsbauer ausdrücklich per ``mb_layer: true``. MUSS vor der Builder-Gate-Prüfung passieren.
    # Ohne ``mb_layer`` behält eine bestehende Annotation ihre Phase: der Client schickt sie beim
    # Verschieben/Skalieren mit, das darf eine Notiz nicht still auf eine andere Ebene heben.
    annot_was_hidden: bool | None = None
    if t in ("annotation.create", "annotation.move", "annotation.modify"):
        d = msg.get("data")
        if not isinstance(d, dict):
            d = msg["data"] = {}
        want_mb = d.pop("mb_layer", None)
        in_project = await run_in_threadpool(_plan_has_project, plan_id)
        if t == "annotation.move":
            if in_project:
                d.pop("phase_id", None)
                d.pop("extra_phase_ids", None)
        elif in_project and is_builder and want_mb:
            notes_id, created = await run_in_threadpool(_project_notes_phase, plan_id)
            if notes_id:
                d["phase_id"] = notes_id
                d["extra_phase_ids"] = []
                await _prime_phases(plan_id, [notes_id])
                if created:
                    await hub.broadcast(plan_id, {"type": "phases.changed"})
        elif in_project and t == "annotation.modify" and want_mb is False and is_builder:
            # Vom Layer zurück auf eine normale Phase: die notes-Phase selbst ist dafür kein Ziel
            notes_id, _c = await run_in_threadpool(_project_notes_phase, plan_id)
            if d.get("phase_id") in (None, "", notes_id):
                d.pop("phase_id", None)
                d.pop("extra_phase_ids", None)
        if t == "annotation.modify" and isinstance(msg.get("id"), str) and "phase_id" in d:
            old = await run_in_threadpool(_existing_phases, plan_id, t, msg["id"])
            await _prime_phases(plan_id, old)
            annot_was_hidden = bool(old) and hb(old[0])

    # Nicht-Missionsbauer dürfen keine Objekte auf Builder-Phasen anlegen/ändern.
    if not is_builder and t in (
        "marker.create", "marker.modify", "stroke.commit", "stroke.modify",
        "annotation.create", "annotation.move", "annotation.modify",
        "image.modify", "placement.create", "placement.move", "placement.modify",
    ):
        pid = (msg.get("data") or {}).get("phase_id")
        extras = (msg.get("data") or {}).get("extra_phase_ids") or []
        if await blocked(pid) or any([await blocked(x) for x in extras if isinstance(x, str)]):
            await _reject(ws, msg.get("cid"), "Keine Berechtigung: Missionsbau-Ebene")
            return

    # Auch das BESTEHENDE Objekt darf nicht auf einer Builder-Phase liegen (move/lock/
    # delete haben keine phase_id im Payload, modify kann sie weglassen).
    if not is_builder and isinstance(msg.get("id"), str):
        existing = await run_in_threadpool(_existing_phases, plan_id, t, msg["id"])
        await _prime_phases(plan_id, existing)
        if any([await blocked(x) for x in existing]):
            await _reject(ws, msg.get("cid"), "Keine Berechtigung: Missionsbau-Ebene")
            return

    # Rolle × Phasentyp (zusätzlich zu den ACL-Caps oben): Spielerphasen brauchen player_phase.edit,
    # Zeusphasen zeus_phase.edit — eine Plan-ACL (auch owner) ersetzt das nicht.
    if t != "presence.cursor":
        dmsg = msg.get("data") if isinstance(msg.get("data"), dict) else {}
        want: list = [dmsg.get("phase_id"), *(dmsg.get("extra_phase_ids") or [])] if "phase_id" in dmsg else []
        if t and t.endswith(".create") and "phase_id" not in dmsg:
            want = [None]  # ohne Phase = global = Spielerebene
        existing_p = await run_in_threadpool(_existing_phases, plan_id, t, msg["id"]) if isinstance(msg.get("id"), str) else []
        want = [x for x in want if x is None or isinstance(x, str)] + existing_p
        await _prime_phases(plan_id, [x for x in want if x])
        for x in want:
            plane = _phase_plane(plan_id, x)
            if plane == "player" and x and x in _LOCKED_PLAYER.get(plan_id, ()):
                # Base: der Inhalt kommt aus der Missionsbau-Base (Planung), die Spieler-Base ist für alle schreibgeschützt
                await _reject(ws, msg.get("cid"), "Keine Berechtigung: Base-Phase der Spieler ist schreibgeschützt")
                return
            if (plane == "player" and not perm.get("player_edit")) or (plane == "zeus" and not perm.get("zeus_edit")):
                await _reject(ws, msg.get("cid"), f"Keine Berechtigung: {'Zeusebene' if plane == 'zeus' else 'Spielerebene'}")
                return

    if t == "marker.create":
        data = {k: msg["data"].get(k) for k in (*MARKER_FIELDS, "_guest") if k in msg.get("data", {})}
        m = await run_in_threadpool(_create_marker, plan_id, dbuid, data)
        await hub.broadcast(
            plan_id, {"type": "marker.upsert", "cid": msg.get("cid"), "marker": m},
            **await bflags(m.get("phase_id")),
        )

    elif t == "marker.move":
        res = await run_in_threadpool(
            _update_marker, plan_id, msg["id"], dbuid, is_owner,
            {"world_x": msg["world_x"], "world_y": msg["world_y"]},
        )
        await _emit_update(ws, plan_id, msg, res)

    elif t == "marker.modify":
        fields = {k: v for k, v in msg.get("data", {}).items() if k in MARKER_FIELDS}
        res = await run_in_threadpool(_update_marker, plan_id, msg["id"], dbuid, is_owner, fields)
        await _emit_update(ws, plan_id, msg, res)

    elif t == "marker.lock":
        res = await run_in_threadpool(
            _update_marker, plan_id, msg["id"], dbuid, is_owner, {"locked": bool(msg.get("locked"))}
        )
        await _emit_update(ws, plan_id, msg, res)

    elif t == "marker.delete":
        pid = await run_in_threadpool(_delete_marker, plan_id, msg["id"], is_owner)
        if pid is not False:
            await hub.broadcast(
                plan_id, {"type": "marker.delete", "id": msg["id"]}, **await bflags(pid)
            )
        else:
            await _reject(ws, msg.get("cid"), "Marker gesperrt oder nicht vorhanden")

    elif t == "stroke.commit":
        s = await run_in_threadpool(_create_stroke, plan_id, dbuid, msg.get("data", {}))
        await hub.broadcast(
            plan_id, {"type": "stroke.upsert", "cid": msg.get("cid"), "stroke": s},
            **await bflags(s.get("phase_id")),
        )

    elif t == "stroke.modify":
        s = await run_in_threadpool(_update_stroke, plan_id, msg["id"], msg.get("data", {}))
        if s is not None:
            await hub.broadcast(
                plan_id, {"type": "stroke.upsert", "stroke": s},
                **await bflags(s.get("phase_id")),
            )

    elif t == "stroke.delete":
        pid = await run_in_threadpool(_delete_stroke, plan_id, msg["id"])
        await hub.broadcast(
            plan_id, {"type": "stroke.delete", "id": msg["id"]}, **await bflags(pid)
        )

    elif t == "annotation.create":
        a = await run_in_threadpool(_create_annotation, plan_id, dbuid, msg.get("data", {}))
        await hub.broadcast(
            plan_id, {"type": "annotation.upsert", "cid": msg.get("cid"), "annotation": a},
            **await bflags(a.get("phase_id")),
        )

    elif t in ("annotation.move", "annotation.modify"):
        fields = {
            k: v for k, v in msg.get("data", {}).items()
            if k in ("world_x", "world_y", "text", "width", "height", "phase_id", "extra_phase_ids", "scale_fixed",
                     "ref_zoom", "zeus_released", "zeus_hours", "area", "color")
        }
        if not is_builder:  # Einzelfreigabe für Zeus: nur Missionsbau
            fields.pop("zeus_released", None)
            fields.pop("zeus_hours", None)
        res = await run_in_threadpool(_update_annotation, plan_id, msg["id"], dbuid, fields)
        if res is not None:
            was_open = res.pop("_was_open", False)
            await _prime_phases(plan_id, [res.get("phase_id")])
            fl = await bflags(res.get("phase_id"))
            if fl["builder_only"] and res.get("zeus_released"):
                fl["zeus_ok"] = True  # einzeln für Zeus freigegeben
            if fl["builder_only"] and annot_was_hidden is False:
                # Notiz wandert auf den Missionsbau-Layer: bei allen anderen verschwinden lassen
                await hub.broadcast(plan_id, {"type": "annotation.delete", "id": msg["id"]})
            await hub.broadcast(plan_id, {"type": "annotation.upsert", "annotation": res}, **fl)
            if was_open and not res.get("zeus_released") and not fl["zeus_ok"]:
                # Freigabe zurückgenommen: bei Zeus ausblenden (Missionsbau behält die Notiz)
                await hub.broadcast(
                    plan_id, {"type": "annotation.delete", "id": msg["id"]}, builder_only=True, zeus_only=True,
                    notes_layer=fl["notes_layer"],
                )

    elif t == "annotation.delete":
        pid, was_open = await run_in_threadpool(_delete_annotation, plan_id, msg["id"])
        fl = await bflags(pid)
        if fl["builder_only"] and was_open:
            fl["zeus_ok"] = True
        await hub.broadcast(plan_id, {"type": "annotation.delete", "id": msg["id"]}, **fl)

    elif t == "image.modify":
        fields = {k: v for k, v in msg.get("data", {}).items() if k in IMAGE_UPDATE_FIELDS}
        res = await run_in_threadpool(_update_image, plan_id, msg["id"], dbuid, fields)
        if res is not None:
            await hub.broadcast(
                plan_id, {"type": "image.upsert", "image": res},
                **await bflags(res.get("phase_id")),
            )

    elif t == "image.delete":
        pid = await run_in_threadpool(_delete_image, plan_id, msg["id"])
        await hub.broadcast(
            plan_id, {"type": "image.delete", "id": msg["id"]}, **await bflags(pid)
        )

    elif t == "placement.create":
        data = {k: msg["data"].get(k) for k in (*PLACEMENT_UPDATE_FIELDS, "image_id", "_guest") if k in msg.get("data", {})}
        p = await run_in_threadpool(_create_placement, plan_id, dbuid, data)
        if p is not None:
            await hub.broadcast(
                plan_id, {"type": "placement.upsert", "cid": msg.get("cid"), "placement": p},
                **await bflags(p.get("phase_id")),
            )
        else:
            await _reject(ws, msg.get("cid"), "Bild nicht gefunden")

    elif t in ("placement.move", "placement.modify"):
        fields = {k: v for k, v in msg.get("data", {}).items() if k in PLACEMENT_UPDATE_FIELDS}
        res = await run_in_threadpool(_update_placement, plan_id, msg["id"], dbuid, fields)
        if res is not None:
            await hub.broadcast(
                plan_id, {"type": "placement.upsert", "placement": res},
                **await bflags(res.get("phase_id")),
            )

    elif t == "placement.delete":
        pid = await run_in_threadpool(_delete_placement, plan_id, msg["id"])
        await hub.broadcast(
            plan_id, {"type": "placement.delete", "id": msg["id"]}, **await bflags(pid)
        )


async def _bflags(plan_id: str, phase_id: str | None) -> dict:
    hidden = _phase_is_hidden_builder(plan_id, phase_id)
    return {
        "builder_only": hidden, "zeus_ok": hidden and await run_in_threadpool(_zeus_phase_open, plan_id, phase_id),
        "zeus_plane": _phase_plane(plan_id, phase_id) == "zeus",
        "notes_layer": _phase_is_notes(plan_id, phase_id),
    }


async def _emit_update(ws: WebSocket, plan_id: str, msg: dict, res: dict | None) -> None:
    if res is None:
        await _reject(ws, msg.get("cid"), "Marker gesperrt oder nicht vorhanden")
    else:
        await hub.broadcast(
            plan_id, {"type": "marker.upsert", "marker": res},
            **await _bflags(plan_id, res.get("phase_id")),
        )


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
    if p is None or p.plan_id != plan_id:
        raise ValueError("Phase gehört nicht zu diesem Plan")
    return pid


def _need_phase(db, plan_id: str, pid: str | None) -> str | None:
    """Jedes Element gehört zu einer Phase: ohne Angabe die erste beschreibbare Spieler-Phase (die gesperrte Base nur,
    wenn es keine andere gibt)."""
    if pid:
        return _check_phase(db, plan_id, pid)
    q = select(Phase.id).where(Phase.plan_id == plan_id, Phase.plane == "player").order_by(Phase.ordering)
    return db.scalar(q.where(Phase.locked.is_(False)).limit(1)) or db.scalar(q.limit(1))


def _clean_ids(v) -> list[str]:
    return [str(x) for x in v if isinstance(x, str)][:32] if isinstance(v, list) else []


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


def _create_marker(plan_id: str, uid: str, data: dict) -> dict:
    with SessionLocal() as db:
        guest = _guest_of(uid, data)
        data = {k: v for k, v in data.items() if k != "_guest"}
        data = {**data, "phase_id": _need_phase(db, plan_id, data.get("phase_id"))}
        if data.get("orbat_node_id"):
            data["orbat_node_id"] = _plan_node(db, plan_id, data["orbat_node_id"])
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
            phase_id=_need_phase(db, plan_id, data.get("phase_id")), layer_id=data.get("layer_id"),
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
    return {
        "author": author,
        "id": s.id, "phase_id": s.phase_id, "layer_id": s.layer_id, "kind": s.kind,
        "channel": s.channel, "points": s.points, "color": s.color, "width": s.width,
        "extra_phase_ids": list(s.extra_phase_ids or []),
        "closed": bool(s.closed), "name": s.name or "", "sidc": s.sidc or "", "ai_text": s.ai_text or "",
        "fill": s.fill is not False,
        "fill_pattern": s.fill_pattern or "diag", "fill_strength": s.fill_strength or 25,
    }


def _existing_phases(plan_id: str, msg_type: str | None, obj_id: str) -> list[str]:
    """Alle Phasen (Haupt- + Zusatzphasen) des bestehenden Objekts, auf das sich eine
    Mutation bezieht. Leer, wenn nicht gefunden."""
    model = {
        "marker": Marker, "stroke": Stroke, "annotation": Annotation,
        "image": PlanImage, "placement": ImagePlacement,
    }.get((msg_type or "").split(".")[0])
    if model is None:
        return []
    with SessionLocal() as db:
        o = db.get(model, obj_id)
        if o is None or o.plan_id != plan_id:
            return []
        ids = [o.phase_id, *(getattr(o, "extra_phase_ids", None) or [])]
        if isinstance(o, ImagePlacement):
            img = db.get(PlanImage, o.image_id)
            if img is not None:
                ids.append(img.phase_id)
        return [x for x in ids if x]


def _stroke_phase(plan_id: str, stroke_id: str | None) -> str | None:
    if not stroke_id:
        return None
    with SessionLocal() as db:
        s = db.get(Stroke, stroke_id)
        return s.phase_id if s and s.plan_id == plan_id else None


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
            s.layer_id = data["layer_id"] or None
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


def _plan_has_project(plan_id: str) -> bool:
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        return bool(plan is not None and plan.project_id)


def _project_notes_phase(plan_id: str) -> tuple[str | None, bool]:
    """(notes-Phase-ID, neu angelegt) für Pläne in einem Projekt; (None, False) sonst."""
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        if plan is None or not plan.project_id:
            return None, False
        had = get_notes_phase(db, plan_id) is not None
        p = ensure_notes_phase(db, plan)
        if not had:
            db.commit()
        return p.id, not had


def _clean_color(v) -> str:
    """Stern-Farbe: "#rrggbb" oder leer (Standardfarbe)."""
    v = str(v or "").strip().lower()
    return v if re.fullmatch(r"#[0-9a-f]{6}", v) else ""


def _annotation_out(a: Annotation) -> dict:
    return {
        "id": a.id, "plan_id": a.plan_id, "phase_id": a.phase_id,
        "extra_phase_ids": list(a.extra_phase_ids or []),
        "world_x": a.world_x, "world_y": a.world_y, "text": a.text,
        "width": a.width, "height": a.height,
        "scale_fixed": a.scale_fixed, "ref_zoom": a.ref_zoom, "area": a.area, "color": a.color or "",
        "zeus_released": annotation_zeus_open(a),
        "zeus_until": a.zeus_until.isoformat() if a.zeus_released and a.zeus_until is not None else None,
    }


def _create_annotation(plan_id: str, uid: str, data: dict) -> dict:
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
        db.add(a)
        db.flush()
        _index_annotation(db, a)
        db.commit()
        return _annotation_out(a)


def _index_annotation(db: Session, a: Annotation) -> None:
    """Verknüpfungs-Codes der Annotation im Projekt-Index führen (nur Pläne in einem Projekt)."""
    plan = db.get(Plan, a.plan_id)
    if plan is not None and plan.project_id:
        refs_svc.rebuild(db, plan.project_id, "annotation", a.id, a.text)


def _update_annotation(plan_id: str, ann_id: str, uid: str, fields: dict) -> dict | None:
    """Ergebnis enthält ``_was_open`` (Zeus-Freigabe VOR der Änderung) für den Aufrufer."""
    with SessionLocal() as db:
        a = db.get(Annotation, ann_id)
        if a is None or a.plan_id != plan_id:
            return None
        was_open = annotation_zeus_open(a)
        release = fields.pop("zeus_released", None)
        hours = fields.pop("zeus_hours", None)
        if release is not None:
            a.zeus_released = bool(release)
            try:
                h = min(float(hours or 0), 24 * 365)
            except (TypeError, ValueError):
                h = 0.0
            a.zeus_until = now() + timedelta(hours=h) if a.zeus_released and h > 0 else None
        if "text" in fields:
            fields["text"] = str(fields["text"])[:8000]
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
        return {**_annotation_out(a), "_was_open": was_open}


def _delete_annotation(plan_id: str, ann_id: str) -> tuple[str | None, bool]:
    """(Phase-ID, war für Zeus freigegeben)."""
    with SessionLocal() as db:
        a = db.get(Annotation, ann_id)
        if a is None or a.plan_id != plan_id:
            return None, False
        pid, was_open = a.phase_id, annotation_zeus_open(a)
        refs_svc.drop(db, "annotation", [a.id])
        db.delete(a)
        db.commit()
        return pid, was_open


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
            phase_id=_check_phase(db, plan_id, meta.get("phase_id")),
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
            fields["phase_id"] = _check_phase(db, plan_id, fields["phase_id"])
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


def _image_owner_phase(plan_id: str, image_id: str) -> tuple[bool, str | None]:
    """(gefunden?, phase_id des Bilds) — für die Sichtbarkeitsprüfung vor
    ``placement.create`` im öffentlichen Link."""
    with SessionLocal() as db:
        i = db.get(PlanImage, image_id)
        if i is None or i.plan_id != plan_id:
            return False, None
        return True, i.phase_id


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
            phase_id=_check_phase(db, plan_id, data.get("phase_id")),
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
            fields["phase_id"] = _check_phase(db, plan_id, fields["phase_id"])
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
