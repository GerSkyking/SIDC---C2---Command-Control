"""Öffentliche Nur-Lese-Ansicht eines Plans über einen Freigabe-Token (ohne Login)."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocket, WebSocketDisconnect

from ..db import SessionLocal
from ..deps import DbDep
from ..models import Annotation, ImagePlacement, Layer, Map, Marker, Phase, Plan, PlanImage, PublicShare, Stroke
from ..services.maps_import import map_dir
from ..services.realtime import hub
from .live import _author_of, _marker_out
from .plans import _builder_phase_ids, _image_dict, _zeus_plane_phase_ids, _placement_dict, _stroke_dict, released_markers
from ..ratelimit import hit_limit
from .tiles import ENFUSION_LAYERS, build_style, read_tile

log = logging.getLogger("sidc.public")
router = APIRouter(prefix="/public/plans", tags=["public"])

_WS_MAX_BYTES = 256 * 1024     # größere Nachrichten von Gästen werden verworfen
_WS_MAX_PER_SEC = 40           # Mutationen je Verbindung und Sekunde
_WS_CURSOR_GAP = 0.04          # min. Abstand der Cursor-Nachrichten
_SHARE_RECHECK_SECONDS = 20


def _resolve_share(token: str, db) -> tuple[Plan, PublicShare]:
    sh = db.get(PublicShare, token)
    if sh is None or sh.revoked:
        raise HTTPException(404, "Freigabe nicht gefunden")
    if sh.expires_at and sh.expires_at < datetime.now(timezone.utc):
        raise HTTPException(410, "Freigabe abgelaufen")
    plan = db.get(Plan, sh.plan_id)
    if plan is None or plan.deleted_at is not None:
        raise HTTPException(404, "Plan nicht gefunden")
    return plan, sh


def _resolve(token: str, db) -> Plan:
    return _resolve_share(token, db)[0]


def _phase_spans(db, plan_id: str, h_hour) -> dict[str, tuple]:
    """Effektives [Start, Ende] je Phase — Spieler-Phasen ketten sich 1h ab der
    H-Stunde, wenn keine eigene Zeit gesetzt ist (wie im Frontend-Zeitstrahl)."""
    from datetime import timedelta

    base = h_hour or datetime.now(timezone.utc).replace(hour=8, minute=0, second=0, microsecond=0)
    rows = list(db.scalars(
        select(Phase).where(Phase.plan_id == plan_id).order_by(Phase.ordering, Phase.sub_ordering)
    ))
    out: dict[str, tuple] = {}
    cursor = base
    for p in sorted([r for r in rows if (r.plane or "player") != "builder"], key=lambda x: x.ordering):
        s = p.start_at or cursor
        e = p.end_at or (s + timedelta(hours=1))
        out[p.id] = (s, e)
        cursor = e
    for p in [r for r in rows if r.plane == "builder"]:
        par = out.get(p.parent_id or "")
        s = p.start_at or (par[0] if par else base)
        e = p.end_at or (par[1] if par else s + timedelta(hours=1))
        out[p.id] = (s, e)
    return out


def _allowed_phases(db, plan, sh) -> set[str] | None:
    """None = alle Phasen erlaubt; sonst die erlaubte Menge an Phasen-IDs."""
    if sh.phase_ids:
        return {str(x) for x in sh.phase_ids}
    if sh.date_from or sh.date_to:
        spans = _phase_spans(db, plan.id, plan.h_hour)
        lo = sh.date_from or datetime.min.replace(tzinfo=timezone.utc)
        hi = sh.date_to or datetime.max.replace(tzinfo=timezone.utc)
        return {pid for pid, (s, e) in spans.items() if s <= hi and e >= lo}
    return None


def _hidden_phases(db, plan_id: str, sh) -> set[str]:
    """Für Gäste eines Links verborgene Phasen nach Zielgruppe: Spieler → weder Missionsbau- noch Zeusphasen;
    Missionsbau → keine Zeusphasen; Zeus → alles außer nichts (sieht Spieler-, Missionsbau- und Zeusphasen)."""
    aud = sh.audience or "player"
    zeus = _zeus_plane_phase_ids(db, plan_id)
    if aud == "zeus":
        return set()
    return zeus | (set() if aud == "builder" else _builder_phase_ids(db, plan_id) - zeus)


@router.get("/{token}")
def public_snapshot(token: str, db: DbDep) -> dict:
    plan, sh = _resolve_share(token, db)
    mp = db.get(Map, plan.map_id)
    incl = bool(sh.include_builder)
    hide: set[str] = _hidden_phases(db, plan.id, sh)
    allow = _allowed_phases(db, plan, sh)  # None = alle

    def ok(pid) -> bool:
        if pid in hide:
            return False
        if allow is None or pid is None:
            return True
        return pid in allow

    markers = [
        _marker_out(m, _author_of(db, m))
        for m in db.scalars(select(Marker).where(Marker.plan_id == plan.id))
        if ok(m.phase_id)
    ]
    if not incl:
        markers += [rm for rm in released_markers(db, plan.id) if ok(rm.get("phase_id"))]
    visible_images = [
        i for i in db.scalars(select(PlanImage).where(PlanImage.plan_id == plan.id)) if ok(i.phase_id)
    ]
    visible_image_ids = {i.id for i in visible_images}
    phase_q = select(Phase).where(Phase.plan_id == plan.id)
    if sh.audience != "zeus":
        phase_q = phase_q.where(Phase.plane.is_distinct_from("zeus"))
    if not incl:
        phase_q = phase_q.where(Phase.plane.is_distinct_from("builder"))
    return {
        "plan": {
            "id": plan.id, "name": plan.name, "map_id": plan.map_id,
            "h_hour": plan.h_hour.isoformat() if plan.h_hour else None,
        },
        "map_meta": (mp.meta if mp else {}),
        "readonly": not sh.can_edit,
        # Rechte eines Links: Lesen < Bearbeiten (inkl. Zeigen/Verschieben) < Missionsbau
        "rights": {
            "edit": bool(sh.can_edit), "builder": bool(sh.can_edit and sh.audience == "builder"),
            "zeus": bool(sh.can_edit and sh.audience == "zeus"),
        },
        "audience": sh.audience or "player",
        "include_builder": incl,
        "phases": [
            {"id": p.id, "name": p.name, "ordering": p.ordering,
             "plane": p.plane or "player", "role": p.role or "", "parent_id": p.parent_id,
             "sub_ordering": p.sub_ordering or 0,
             "start_at": p.start_at.isoformat() if p.start_at else None,
             "end_at": p.end_at.isoformat() if p.end_at else None}
            for p in db.scalars(phase_q.order_by(Phase.ordering, Phase.sub_ordering))
            if allow is None or p.id in allow
        ],
        "layers": [
            {"id": ly.id, "name": ly.name, "color": ly.color, "ordering": ly.ordering,
             "group_id": ly.group_id, "is_default": ly.is_default}
            for ly in db.scalars(select(Layer).where(Layer.plan_id == plan.id).order_by(Layer.ordering))
        ],
        "markers": markers,
        "strokes": [
            {**_stroke_dict(s), "author": _author_of(db, s)}
            for s in db.scalars(select(Stroke).where(Stroke.plan_id == plan.id))
            if ok(s.phase_id)
        ],
        "annotations": [
            {"id": a.id, "phase_id": a.phase_id, "world_x": a.world_x, "world_y": a.world_y,
             "text": a.text, "width": a.width, "height": a.height,
             "scale_fixed": a.scale_fixed, "ref_zoom": a.ref_zoom, "area": a.area, "color": a.color or ""}
            for a in db.scalars(select(Annotation).where(Annotation.plan_id == plan.id))
            if ok(a.phase_id)
        ],
        "images": [
            {**_image_dict(i), "author": _author_of(db, i)}
            for i in visible_images
        ],
        "image_placements": [
            {**_placement_dict(p), "author": _author_of(db, p), "extra_phase_ids": [x for x in (p.extra_phase_ids or []) if ok(x)]}
            for p in db.scalars(select(ImagePlacement).where(ImagePlacement.plan_id == plan.id))
            if ok(p.phase_id) and p.image_id in visible_image_ids
        ],
    }


@router.get("/{token}/catalog/{name}")
def public_catalog(token: str, name: str, db: DbDep) -> JSONResponse:
    """Marker-/Linien-Kataloge für die Bearbeiten-Ansicht eines Links (gleiche Daten wie /catalog/{name})."""
    from .catalog import CATALOGS, read_catalog

    _resolve_share(token, db)
    if name not in CATALOGS:
        raise HTTPException(404)
    data = read_catalog(name)
    if data is None:
        raise HTTPException(404)
    return JSONResponse(data)


@router.post("/{token}/images", status_code=201)
async def public_upload_image(
    token: str, request: Request, db: DbDep, phase_id: str = "", caption: str = "", w: int = 0, h: int = 0,
) -> dict:
    """Bild hochladen (nur Links mit Bearbeiten-Recht); gleiche Prüfungen wie beim angemeldeten Upload."""
    from urllib.parse import unquote

    from ..config import get_settings
    from .live import _create_image
    from .plan_images import _ALLOWED, _sniff

    plan, sh = _resolve_share(token, db)
    if not sh.can_edit:
        raise HTTPException(403)
    pid = phase_id or None
    hide = _hidden_phases(db, plan.id, sh)
    allow = _allowed_phases(db, plan, sh)
    if pid in hide or (allow is not None and pid is not None and pid not in allow):
        raise HTTPException(403, "Phase nicht freigegeben")
    from .live import _phase_plane

    plane = await run_in_threadpool(_phase_plane, plan.id, pid)
    aud = sh.audience or "player"
    if (aud == "zeus" and plane != "zeus") or (aud != "zeus" and plane == "zeus"):  # Zielgruppe bearbeitet nur ihren Typ
        raise HTTPException(403, "Phase nicht freigegeben")
    if plane == "builder" and aud != "builder":
        raise HTTPException(403, "Phase nicht freigegeben")
    limit = get_settings().image_max_mb * 1024 * 1024
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise HTTPException(413, "Bild zu groß")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            raise HTTPException(413, "Bild zu groß")
    raw = bytes(buf)
    if not raw:
        raise HTTPException(400, "Leerer Upload")
    sniff = _sniff(raw)
    if sniff is None or sniff[0] not in _ALLOWED:
        raise HTTPException(400, "Nur PNG, JPEG, GIF oder WebP")
    ct, sw, sh_ = sniff
    if (sw == 0 or sh_ == 0) and w > 0 and h > 0:
        sniff = (ct, max(1, min(w, 20000)), max(1, min(h, 20000)))
    fname = unquote(request.headers.get("x-filename", ""))[:255]
    gname = " ".join(unquote(request.headers.get("x-guest-name", "")).split())[:24] or "Gast"
    try:
        out = await run_in_threadpool(_create_image, plan.id, None, {"phase_id": pid, "caption": caption, "filename": fname, "_guest": gname}, raw, sniff)
    except ValueError:
        raise HTTPException(400, "Ungültige Phase")
    from .live import _bflags

    await hub.broadcast(plan.id, {"type": "image.upsert", "image": out}, **await _bflags(plan.id, pid))
    return out


@router.get("/{token}/images/{image_id}/raw")
def public_image_raw(token: str, image_id: str, db: DbDep) -> Response:
    plan, sh = _resolve_share(token, db)
    i = db.get(PlanImage, image_id)
    if i is None or i.plan_id != plan.id:
        raise HTTPException(404)
    incl = bool(sh.include_builder)
    hide: set[str] = _hidden_phases(db, plan.id, sh)
    allow = _allowed_phases(db, plan, sh)
    if i.phase_id in hide or not (allow is None or i.phase_id is None or i.phase_id in allow):
        raise HTTPException(404)
    return Response(i.data, media_type=i.content_type, headers={"Cache-Control": "public, max-age=300"})


@router.get("/{token}/style.json")
def public_style(token: str, db: DbDep) -> JSONResponse:
    plan = _resolve(token, db)
    return JSONResponse(
        build_style(plan.map_id, f"/public/plans/{token}/tiles"),
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/{token}/tiles/{layer}/{z}/{x}/{y}.png")
def public_tile(token: str, layer: str, z: int, x: int, y: int, request: Request, db: DbDep) -> Response:
    plan = _resolve(token, db)
    # Pro Client-IP (nicht pro Link: sonst bremsen sich mehrere Betrachter gegenseitig aus).
    # Kacheln kommen mit max-age=86400 aus dem Browser-Cache; das Limit stoppt nur Massenabruf.
    ip = request.client.host if request.client else "unknown"
    if not hit_limit(f"sharetile:{ip}:{token}", 900, 60):
        raise HTTPException(429, "Zu viele Anfragen")
    data = read_tile(plan.map_id, layer, z, x, y)
    if data is None:
        raise HTTPException(404)
    return Response(data, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/{token}/topo.geojson")
def public_topo(token: str, db: DbDep) -> Response:
    plan = _resolve(token, db)
    p = map_dir(plan.map_id) / "topo.geojson"
    if not p.is_file():
        raise HTTPException(404)
    return Response(p.read_bytes(), media_type="application/geo+json")


@router.get("/{token}/locations.json")
def public_locations(token: str, db: DbDep) -> Response:
    plan = _resolve(token, db)
    p = map_dir(plan.map_id) / "locations.json"
    if not p.is_file():
        raise HTTPException(404)
    return Response(p.read_bytes(), media_type="application/json")


@router.get("/{token}/contours.geojson")
def public_contours(token: str, db: DbDep) -> Response:
    plan = _resolve(token, db)
    p = map_dir(plan.map_id) / "contours.geojson"
    if not p.is_file():
        raise HTTPException(404)
    return Response(p.read_bytes(), media_type="application/geo+json")


@router.get("/{token}/peaks.geojson")
def public_peaks(token: str, db: DbDep) -> Response:
    plan = _resolve(token, db)
    p = map_dir(plan.map_id) / "peaks.geojson"
    if not p.is_file():
        raise HTTPException(404)
    return Response(p.read_bytes(), media_type="application/geo+json")


@router.get("/{token}/{layer}.geojson")
def public_enfusion_layer(token: str, layer: str, db: DbDep) -> Response:
    if layer not in ENFUSION_LAYERS:
        raise HTTPException(404)
    plan = _resolve(token, db)
    p = map_dir(plan.map_id) / f"{layer}.geojson"
    if not p.is_file():
        raise HTTPException(404)
    return Response(p.read_bytes(), media_type="application/geo+json")


@router.websocket("/{token}/live")
async def public_live(websocket: WebSocket, token: str) -> None:
    import secrets

    from ..security import origin_allowed

    if not origin_allowed(websocket.headers.get("origin"), websocket.headers.get("host")):
        await websocket.close(code=4403)
        return

    from .live import _arrow, _existing_phases, _handle, _num

    def _init_share():
        with SessionLocal() as db:
            try:
                plan, sh = _resolve_share(token, db)
            except HTTPException:
                return None
            incl = bool(sh.include_builder)
            return (
                plan.id, True, bool(sh.can_edit), bool(sh.can_edit), incl,  # Zeigen (Mauszeiger) dürfen auch Leser
                _hidden_phases(db, plan.id, sh), _allowed_phases(db, plan, sh), sh.audience or "player",
            )

    init = await run_in_threadpool(_init_share)
    if init is None:
        await websocket.close(code=4404)
        return
    plan_id, can_point, can_edit, can_move, incl, hide, allow, aud = init

    def phase_ok(pid) -> bool:
        if pid in hide:
            return False
        return allow is None or pid is None or pid in allow

    def visible(msg: dict) -> dict | None:
        """Live-Updates wie der Snapshot filtern: Objekte außerhalb der Freigabe-Phasen
        nicht ausliefern."""
        for key in ("marker", "stroke", "annotation", "image", "placement"):
            obj = msg.get(key)
            if isinstance(obj, dict):
                if not phase_ok(obj.get("phase_id")):
                    return None
        return msg

    async def watch_share() -> None:
        """Ablauf/Widerruf/Rechte-Änderung des Links auch auf offenen Sockets durchsetzen."""
        nonlocal can_point, can_edit, can_move, hide, allow, incl, aud

        def recheck():
            with SessionLocal() as db2:
                plan2, sh2 = _resolve_share(token, db2)
                hide2 = _hidden_phases(db2, plan2.id, sh2)
                return (True, bool(sh2.can_edit), bool(sh2.can_edit), hide2, _allowed_phases(db2, plan2, sh2),
                        bool(sh2.include_builder), sh2.audience or "player")

        while True:
            await asyncio.sleep(_SHARE_RECHECK_SECONDS)
            try:
                can_point, can_edit, can_move, hide, allow, incl, aud = await run_in_threadpool(recheck)
            except HTTPException:  # widerrufen / abgelaufen / Plan weg
                await websocket.close(code=4404)
                return
            except Exception:  # noqa: BLE001  DB kurz weg -> später erneut
                log.exception("Share-Neuprüfung fehlgeschlagen (plan=%s)", plan_id)

    uid = "pub-" + secrets.token_hex(6)
    from types import SimpleNamespace

    gname = " ".join(str(websocket.query_params.get("name") or "").split())[:24] or "Gast"
    guest = SimpleNamespace(id=uid, label=gname, is_public=True)
    watcher: asyncio.Task | None = None
    try:
        await websocket.accept()
        await hub.join(  # Sicht-Zielgruppe (Missionsbau-/Zeusphasen); Bearbeiten regelt die Zielgruppe unten
            plan_id, websocket, visible=visible, is_builder=incl, zeus_view=(aud == "zeus"),
        )
        hub.set_who(websocket, uid, guest.label)
        await websocket.send_json({
            "type": "hello", "level": "viewer",
            "caps": {"place": can_edit, "move": can_edit or can_move, "delete": can_edit, "draw": can_edit},
            "mission_builder": bool(aud == "builder" and can_edit), "zeus": bool(aud == "zeus" and can_edit),
            "audience": aud,
            "peers": [p for p in hub.who(plan_id) if p["uid"] != uid],
        })
        await hub.broadcast(plan_id, {"type": "presence.join", "user": guest.label, "uid": uid})
        watcher = asyncio.create_task(watch_share())
        last_cursor = 0.0
        win_start, win_count = time.monotonic(), 0
        while True:
            try:
                raw = await websocket.receive_text()
                if len(raw) > _WS_MAX_BYTES:
                    continue
                msg = json.loads(raw)
            except (ValueError, TypeError):
                continue
            if not isinstance(msg, dict):
                continue
            typ = msg.get("type")
            tnow = time.monotonic()
            if tnow - win_start >= 1.0:
                win_start, win_count = tnow, 0
            win_count += 1
            if win_count > _WS_MAX_PER_SEC:
                continue
            if typ == "presence.cursor":
                if tnow - last_cursor < _WS_CURSOR_GAP:
                    continue
                last_cursor = tnow

            try:
                if typ == "presence.cursor" and can_point:
                    await hub.broadcast(plan_id, {
                        "type": "presence.cursor", "uid": uid,
                        "user": guest.label,
                        "lng": _num(msg.get("lng")), "lat": _num(msg.get("lat")),
                        "hl": bool(msg.get("hl")), "arrow": _arrow(msg.get("arrow")),
                    })
                    continue

                data = msg.get("data") or {}
                # Bestehendes Objekt muss in einer freigegebenen Phase liegen (nicht in verborgenen
                # Missionsbau-/nicht freigegebenen Phasen) – VOR jeder Änderung prüfen.
                if isinstance(msg.get("id"), str) and typ and not typ.startswith("presence."):
                    existing = await run_in_threadpool(_existing_phases, plan_id, typ, msg["id"])
                    if not all(phase_ok(x) for x in existing):
                        continue
                # Alles Weitere läuft über denselben Handler wie im Plan; die Rechte des Links bilden die Caps.
                if typ == "presence.cursor" or typ is None:
                    continue
                payload_phases = [data.get("phase_id"), *(data.get("extra_phase_ids") or [])] if isinstance(data, dict) else []
                if not all(phase_ok(x) for x in payload_phases if isinstance(x, str) or x is None):
                    continue
                caps = {"place": can_edit, "move": can_edit or can_move, "delete": can_edit, "draw": can_edit}
                # Nur der Phasentyp der Zielgruppe ist bearbeitbar; ein Link vergibt nie mehr (kein Zeus-/Admin-Recht)
                perm = {"player_edit": aud != "zeus", "zeus_edit": aud == "zeus" and can_edit}
                await _handle(websocket, plan_id, guest, caps, False, bool(aud == "builder" and can_edit), False, msg, perm)
            except WebSocketDisconnect:
                raise
            except Exception as exc:  # noqa: BLE001  fehlerhafte Nachricht beendet die Verbindung nicht
                log.warning("public_live Nachricht verworfen (plan=%s, type=%s): %r", plan_id, typ, exc)
    except WebSocketDisconnect:
        pass
    finally:
        if watcher is not None:
            watcher.cancel()
        hub.leave(plan_id, websocket)
        try:
            await hub.broadcast(plan_id, {"type": "presence.leave", "uid": uid})
        except Exception:  # noqa: BLE001
            log.exception("presence.leave fehlgeschlagen (plan=%s)", plan_id)
