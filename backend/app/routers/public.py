"""Plan über einen öffentlichen Link. Anmeldung ist möglich, aber nicht nötig: Gäste wählen
einen Anzeigenamen (dazu eine Kennung je Browser, beides nur im Browser gespeichert);
Angemeldete behalten ihren Namen und bekommen Rollenrechte plus Linkrechte."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass
from types import SimpleNamespace
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool
from starlette.websockets import WebSocket, WebSocketDisconnect

from .. import audit
from ..db import SessionLocal
from ..deps import DbDep
from ..models import Layer, Map, Plan, PlanImage, PublicShare, User
from ..ratelimit import hit_limit
from ..rights import Access, access_for, merge, released_of
from ..security import SESSION_COOKIE, origin_allowed, read_session
from ..services import placed, scene
from ..services.maps_import import map_dir
from ..services.realtime import hub
from .live import _arrow, _create_image, _handle, _num
from .plan_images import broadcast_image, read_image
from .shares import share_phases, share_state
from .tiles import ENFUSION_LAYERS, build_style, read_tile

log = logging.getLogger("sidc.public")
router = APIRouter(prefix="/public/plans", tags=["public"])

_WS_MAX_BYTES = 256 * 1024     # größere Nachrichten von Gästen werden verworfen
_WS_MAX_PER_SEC = 40           # Mutationen je Verbindung und Sekunde
_WS_CURSOR_GAP = 0.04          # min. Abstand der Cursor-Nachrichten
_SHARE_RECHECK_SECONDS = 20

_GONE = {
    "revoked": (404, "Freigabe nicht gefunden"),
    "expired": (410, "Freigabe abgelaufen"),
    "deleted": (410, "Der Plan liegt im Papierkorb"),
    "archived": (410, "Der Plan ist archiviert"),
    "unreleased": (410, "Der Plan ist derzeit nicht freigegeben"),
    "no_access": (410, "Der Link ruht: wer ihn erstellt hat, hat dieses Recht nicht mehr"),
    "phases_gone": (410, "Die Phase wurde gelöscht, ein Zugriff ist nicht mehr möglich"),
}


@dataclass
class Visit:
    plan: Plan
    share: PublicShare
    access: Access
    phases: set[str]      # eigene Phasen, die dieser Besuch zeigt
    user: User | None     # angemeldet?


def _gone(state: str, by: str = "") -> HTTPException:
    code, text = _GONE.get(state, _GONE["revoked"])
    return HTTPException(code, {"state": state, "by": by, "message": text})


def _session_user(db: Session, cookies) -> User | None:
    token = cookies.get(SESSION_COOKIE)
    sess = read_session(token) if token else None
    user = db.get(User, sess[0]) if sess else None
    if user is None or not user.is_active or sess[1] != (user.session_epoch or 0):
        return None
    return user


def _visit(db: Session, token: str, cookies) -> Visit:
    share = db.get(PublicShare, token)
    if share is None:
        raise _gone("revoked")
    state, by, access = share_state(db, share)
    if state != "active":
        raise _gone(state, by)
    plan = db.get(Plan, share.plan_id)
    phases = share_phases(db, share, access)
    user = _session_user(db, cookies)
    if user is not None:
        own = access_for(user, plan)
        if own:
            phases |= {p.id for p in scene.phases_of(db, plan.id) if p.plane in own.read}
            access = merge(own, access)
    return Visit(plan, share, access, phases, user)


def _plan_of(token: str, db: Session) -> Plan:
    """Leichte Prüfung für Kartendaten (Kacheln, GeoJSON)."""
    share = db.get(PublicShare, token)
    if share is None or share.revoked:
        raise _gone("revoked")
    if share.expires_at is not None and scene.utc(share.expires_at) <= scene.now():
        raise _gone("expired")
    plan = db.get(Plan, share.plan_id)
    if plan is None or plan.deleted_at is not None or plan.archived_at is not None:
        raise _gone("deleted")
    if not set(share.layers or []) & released_of(plan):
        raise _gone("unreleased")
    return plan


def _guest_name(raw: str | None) -> str:
    return " ".join(unquote(str(raw or "")).split())[:24] or "Gast"


@router.get("/{token}")
def public_snapshot(token: str, request: Request, db: DbDep) -> dict:
    v = _visit(db, token, request.cookies)
    plan = v.plan
    mp = db.get(Map, plan.map_id)
    snap = scene.snapshot(db, plan, v.access.read, only_phases=v.phases)
    shown = scene.visible_phase_ids(db, plan, v.access.read, only_phases=v.phases)
    snap["markers"] = [
        m for m in snap["markers"]
        if m.get("phase_id") in shown or shown.intersection(m.get("extra_phase_ids") or [])
    ]
    if v.user is not None:
        scene.remember_open(db, v.user.id, plan.id, token)
    return {
        "plan": {
            "id": plan.id, "name": plan.name, "map_id": plan.map_id,
            "h_hour": plan.h_hour.isoformat() if plan.h_hour else None,
        },
        "map_meta": (mp.meta if mp else {}),
        "map_missing": mp is None,
        "access": v.access.out(),
        "readonly": not v.access.write,
        "link": {"label": v.share.label, "layers": list(v.share.layers or []), "can_write": bool(v.share.can_write)},
        "user": {"id": v.user.id, "label": v.user.label} if v.user else None,
        "layers": [
            {"id": ly.id, "name": ly.name, "color": ly.color, "ordering": ly.ordering,
             "group_id": ly.group_id, "is_default": ly.is_default}
            for ly in db.scalars(select(Layer).where(Layer.plan_id == plan.id).order_by(Layer.ordering))
        ],
        **snap,
    }


@router.get("/{token}/catalog/{name}")
def public_catalog(token: str, name: str, db: DbDep) -> JSONResponse:
    """Marker-/Linien-Kataloge für die Bearbeiten-Ansicht eines Links (gleiche Daten wie /catalog/{name})."""
    from .catalog import CATALOGS, read_catalog

    _plan_of(token, db)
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
    """Bild hochladen (nur Links mit Schreibrecht); gleiche Prüfungen wie beim angemeldeten Upload."""
    v = _visit(db, token, request.cookies)
    writable = {p.id for p in scene.phases_of(db, v.plan.id) if p.plane in v.access.write} & v.phases
    if phase_id not in writable:
        raise HTTPException(403, "In diese Phase darfst du nicht schreiben")
    if v.user is None:  # je Gast und zusätzlich je Link, damit wechselnde Adressen nichts bringen
        ip = request.client.host if request.client else "unknown"
        if not (hit_limit(f"guest-img:{v.share.token}:{ip}", 20, 600)
                and hit_limit(f"guest-img:{v.share.token}", 60, 600)):
            raise HTTPException(429, "Zu viele Bilder hochgeladen, kurz warten")
    raw, sniff = await read_image(request, w, h)
    meta = {
        "phase_id": phase_id, "caption": caption,
        "filename": unquote(request.headers.get("x-filename", ""))[:255],
    }
    if v.user is None:
        meta["_guest"] = _guest_name(request.headers.get("x-guest-name"))
    try:
        out = await run_in_threadpool(_create_image, v.plan.id, v.user.id if v.user else None, meta, raw, sniff)
    except ValueError:
        raise HTTPException(400, "Ungültige Phase")
    await broadcast_image(phase_id, out)
    return out


@router.get("/{token}/images/{image_id}/raw")
def public_image_raw(token: str, image_id: str, request: Request, db: DbDep) -> Response:
    v = _visit(db, token, request.cookies)
    i = db.get(PlanImage, image_id)
    if i is None or not scene.visible_image(db, v.plan, i, v.access.read, only_phases=v.phases):
        raise HTTPException(404)
    return Response(i.data, media_type=i.content_type, headers={"Cache-Control": "private, max-age=300"})


@router.get("/{token}/content")
def public_placed(token: str, request: Request, db: DbDep) -> list[dict]:
    v = _visit(db, token, request.cookies)
    return placed.listing(db, v.plan, v.access.read, only_phases=v.phases)


@router.get("/{token}/content/{typ}/{tid}")
def public_placed_item(token: str, typ: str, tid: str, request: Request, db: DbDep) -> dict:
    v = _visit(db, token, request.cookies)
    out = placed.item(db, v.plan, typ, tid, v.access.read, only_phases=v.phases)
    if out is None:
        raise HTTPException(404)
    return out


@router.get("/{token}/style.json")
def public_style(token: str, db: DbDep) -> JSONResponse:
    plan = _plan_of(token, db)
    return JSONResponse(
        build_style(plan.map_id, f"/public/plans/{token}/tiles"),
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/{token}/tiles/{layer}/{z}/{x}/{y}.png")
def public_tile(token: str, layer: str, z: int, x: int, y: int, request: Request, db: DbDep) -> Response:
    plan = _plan_of(token, db)
    # Pro Client-IP (nicht pro Link: sonst bremsen sich mehrere Betrachter gegenseitig aus).
    # Kacheln kommen mit max-age=86400 aus dem Browser-Cache; das Limit stoppt nur Massenabruf.
    ip = request.client.host if request.client else "unknown"
    if not hit_limit(f"sharetile:{ip}:{token}", 900, 60):
        raise HTTPException(429, "Zu viele Anfragen")
    data = read_tile(plan.map_id, layer, z, x, y)
    if data is None:
        raise HTTPException(404)
    return Response(data, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


def _map_file(token: str, db: Session, name: str, media: str) -> Response:
    plan = _plan_of(token, db)
    p = map_dir(plan.map_id) / name
    if not p.is_file():
        raise HTTPException(404)
    return Response(p.read_bytes(), media_type=media)


@router.get("/{token}/topo.geojson")
def public_topo(token: str, db: DbDep) -> Response:
    return _map_file(token, db, "topo.geojson", "application/geo+json")


@router.get("/{token}/locations.json")
def public_locations(token: str, db: DbDep) -> Response:
    return _map_file(token, db, "locations.json", "application/json")


@router.get("/{token}/contours.geojson")
def public_contours(token: str, db: DbDep) -> Response:
    return _map_file(token, db, "contours.geojson", "application/geo+json")


@router.get("/{token}/peaks.geojson")
def public_peaks(token: str, db: DbDep) -> Response:
    return _map_file(token, db, "peaks.geojson", "application/geo+json")


@router.get("/{token}/{layer}.geojson")
def public_enfusion_layer(token: str, layer: str, db: DbDep) -> Response:
    if layer not in ENFUSION_LAYERS:
        raise HTTPException(404)
    return _map_file(token, db, f"{layer}.geojson", "application/geo+json")


@router.websocket("/{token}/live")
async def public_live(websocket: WebSocket, token: str) -> None:
    import secrets

    if not origin_allowed(websocket.headers.get("origin"), websocket.headers.get("host")):
        await websocket.close(code=4403)
        return

    def check() -> tuple[Visit, set[str]] | None:
        with SessionLocal() as db:
            try:
                v = _visit(db, token, websocket.cookies)
            except HTTPException:
                return None
            return v, scene.visible_phase_ids(db, v.plan, v.access.read, only_phases=v.phases)

    first = await run_in_threadpool(check)
    if first is None:
        await websocket.close(code=4404)
        return
    state = {"visit": first[0], "shown": first[1]}
    visit = first[0]
    plan_id = visit.plan.id
    recheck_now = asyncio.Event()

    gname = _guest_name(websocket.query_params.get("name"))
    guest_id = str(websocket.query_params.get("gid") or "")[:40]
    if visit.user is not None:
        actor = visit.user
        uid, label = visit.user.id, visit.user.label
    else:
        uid, label = "pub-" + (guest_id or secrets.token_hex(6)), gname
        actor = SimpleNamespace(id=uid, label=label, is_public=True)

    def shown_filter(msg: dict) -> dict | None:
        """Live-Updates wie der Snapshot filtern: Objekte außerhalb des Links nicht ausliefern."""
        if msg.get("type") == "phases.changed":
            recheck_now.set()
            return msg
        for key in ("marker", "stroke", "annotation", "image", "placement"):
            obj = msg.get(key)
            if isinstance(obj, dict):
                ids = {obj.get("phase_id"), *(obj.get("extra_phase_ids") or [])}
                if not ids & state["shown"]:
                    return None
        return msg

    async def watch_share() -> None:
        """Ablauf, Widerruf und Rechteänderungen auch auf offenen Verbindungen durchsetzen."""
        while True:
            try:
                await asyncio.wait_for(recheck_now.wait(), _SHARE_RECHECK_SECONDS)
            except asyncio.TimeoutError:
                pass
            recheck_now.clear()
            try:
                fresh = await run_in_threadpool(check)
            except Exception:  # noqa: BLE001  DB kurz weg -> später erneut
                log.exception("Link-Neuprüfung fehlgeschlagen (plan=%s)", plan_id)
                continue
            if fresh is None:  # widerrufen / abgelaufen / Plan weg oder nicht mehr freigegeben
                await websocket.close(code=4404)
                return
            state["visit"], state["shown"] = fresh
            hub.set_read(websocket, set(fresh[0].access.read))

    def log_open() -> None:
        with SessionLocal() as db:
            audit.record(
                db, "share.open", user_id=visit.user.id if visit.user else None, target_type="plan",
                target_id=plan_id, name=label, guest=guest_id if visit.user is None else "", link=token[:8],
            )

    watcher: asyncio.Task | None = None
    try:
        await websocket.accept()
        await hub.join(plan_id, websocket, read=set(visit.access.read), visible=shown_filter)
        hub.set_who(websocket, uid, label)
        await websocket.send_json({
            "type": "hello", "level": "viewer", "access": visit.access.out(),
            "peers": [p for p in hub.who(plan_id) if p["uid"] != uid],
        })
        await hub.broadcast(plan_id, {"type": "presence.join", "user": label, "uid": uid})
        await run_in_threadpool(log_open)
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
            try:
                if typ == "presence.cursor":
                    if tnow - last_cursor < _WS_CURSOR_GAP:
                        continue
                    last_cursor = tnow
                    await hub.broadcast(plan_id, {
                        "type": "presence.cursor", "uid": uid, "user": label,
                        "lng": _num(msg.get("lng")), "lat": _num(msg.get("lat")),
                        "hl": bool(msg.get("hl")), "arrow": _arrow(msg.get("arrow")),
                    })
                    continue
                now_visit = state["visit"]
                await _handle(websocket, plan_id, actor, now_visit.access, msg, only_phases=now_visit.phases)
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
