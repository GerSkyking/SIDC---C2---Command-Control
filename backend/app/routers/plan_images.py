"""Plan-Bilder: Upload (BLOB in der DB), Auslieferung, Auflistung.

Bearbeiten/Löschen/Platzieren laufen — wie bei Annotationen — über den
WebSocket (`image.move` / `image.modify` / `image.delete` in ``live.py``).
"""
from __future__ import annotations

import struct
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from ..config import get_settings
from ..db import SessionLocal
from ..deps import CurrentUser, DbDep, PlanCtx
from ..models import Phase, PlanImage
from ..services import scene
from ..services.realtime import hub
from .live import _create_image

router = APIRouter(prefix="/plans", tags=["plan-images"])
_settings = get_settings()

_ALLOWED = {"image/png", "image/jpeg", "image/gif", "image/webp"}


def _sniff(raw: bytes) -> tuple[str, int, int] | None:
    """(content_type, width, height) für PNG/JPEG/GIF/WebP — reine Stdlib.
    Bei erkanntem Typ aber unparsbaren Maßen: (typ, 0, 0)."""
    try:
        if raw[:8] == b"\x89PNG\r\n\x1a\n" and raw[12:16] == b"IHDR":
            w, h = struct.unpack(">II", raw[16:24])
            return "image/png", w, h
        if raw[:6] in (b"GIF87a", b"GIF89a"):
            w, h = struct.unpack("<HH", raw[6:10])
            return "image/gif", w, h
        if raw[:2] == b"\xff\xd8":
            i, n = 2, len(raw)
            while i + 9 < n:
                if raw[i] != 0xFF:
                    i += 1
                    continue
                m = raw[i + 1]
                if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", raw[i + 5:i + 9])
                    return "image/jpeg", w, h
                if m in (0xD8, 0xD9) or 0xD0 <= m <= 0xD7:
                    i += 2
                    continue
                seg = struct.unpack(">H", raw[i + 2:i + 4])[0]
                i += 2 + seg
            return "image/jpeg", 0, 0
        if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            fmt = raw[12:16]
            if fmt == b"VP8 ":
                w = struct.unpack("<H", raw[26:28])[0] & 0x3FFF
                h = struct.unpack("<H", raw[28:30])[0] & 0x3FFF
                return "image/webp", w, h
            if fmt == b"VP8L":
                b0, b1, b2, b3 = raw[21], raw[22], raw[23], raw[24]
                w = 1 + (((b1 & 0x3F) << 8) | b0)
                h = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6))
                return "image/webp", w, h
            if fmt == b"VP8X":
                w = 1 + (raw[24] | (raw[25] << 8) | (raw[26] << 16))
                h = 1 + (raw[27] | (raw[28] << 8) | (raw[29] << 16))
                return "image/webp", w, h
            return "image/webp", 0, 0
    except (struct.error, IndexError):
        return None
    return None


def _upload_phase(plan_id: str, pid: str, write: frozenset[str]) -> str | None:
    """Zielphase des Uploads (ohne Angabe die erste Spieler-Phase); None = nicht erlaubt."""
    with SessionLocal() as db:
        if not pid:
            return next((p.id for p in scene.phases_of(db, plan_id) if p.plane == "player" and p.plane in write), None)
        p = db.get(Phase, pid)
        ok = p is not None and p.plan_id == plan_id and p.deleted_at is None and p.plane in write
        return pid if ok else None


@router.post("/{plan_id}/images", status_code=status.HTTP_201_CREATED)
async def upload_image(
    ctx: PlanCtx, request: Request, user: CurrentUser,
    phase_id: str = "", caption: str = "", w: int = 0, h: int = 0,
) -> dict:
    raw, sniff = await read_image(request, w, h)
    phase_id = await run_in_threadpool(_upload_phase, ctx.plan.id, phase_id, ctx.access.write)
    if phase_id is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "In diese Phase darfst du nicht schreiben")
    fname = unquote(request.headers.get("x-filename", ""))[:255]
    meta = {"phase_id": phase_id, "caption": caption, "filename": fname}
    try:
        out = await run_in_threadpool(_create_image, ctx.plan.id, user.id, meta, raw, sniff)
    except ValueError:  # phase_id gehört nicht zu diesem Plan
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ungültige Phase")
    await broadcast_image(phase_id, out)
    return out


async def read_image(request: Request, w: int, h: int) -> tuple[bytes, tuple[str, int, int]]:
    """Upload-Rumpf lesen und prüfen (angemeldet und über öffentliche Links gleich)."""
    limit = _settings.image_max_mb * 1024 * 1024
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > limit:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Bild zu groß")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Bild zu groß")
    raw = bytes(buf)
    if not raw:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Leerer Upload")
    sniff = _sniff(raw)
    if sniff is None or sniff[0] not in _ALLOWED:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Nur PNG, JPEG, GIF oder WebP")
    ct, sw, sh = sniff
    if (sw == 0 or sh == 0) and w > 0 and h > 0:
        sniff = (ct, max(1, min(w, 20000)), max(1, min(h, 20000)))
    return raw, sniff


async def broadcast_image(phase_id: str, image: dict) -> None:
    for plan_id, layer, inherited in await run_in_threadpool(_targets, phase_id):
        payload = {**image, "inherited": layer} if inherited else image
        await hub.broadcast(plan_id, {"type": "image.upsert", "image": payload}, layers={layer})


def _targets(phase_id: str) -> list[tuple[str, str, bool]]:
    with SessionLocal() as db:
        return scene.targets_of(db, phase_id)


@router.get("/{plan_id}/images")
def list_images(ctx: PlanCtx, db: DbDep) -> list[dict]:
    snap = scene.snapshot(db, ctx.plan, ctx.access.read)
    return snap["images"]


@router.get("/{plan_id}/images/{image_id}/raw")
def image_raw(ctx: PlanCtx, image_id: str, db: DbDep) -> Response:
    i = db.get(PlanImage, image_id)
    if i is None or not scene.visible_image(db, ctx.plan, i, ctx.access.read):
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return Response(
        i.data, media_type=i.content_type,
        headers={"Cache-Control": "private, max-age=300"},
    )


__all__ = ["router", "_sniff"]
