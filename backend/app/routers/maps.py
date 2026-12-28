"""Karten: Liste (alle angemeldeten User) + Import/Löschen (Admin).

Import wahlweise per Download-Link ODER Direkt-Upload (gestreamt auf Platte).
"""
from __future__ import annotations

import shutil

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from pydantic import AnyHttpUrl, BaseModel
from sqlalchemy import select

from urllib.parse import urlparse

from .. import audit
from ..config import get_settings
from ..deps import MapManager, DbDep, MapsReader
from ..models import AuditLog, Map, MapSource, Plan, now
from ..schemas import MapImportFromSourceIn, MapImportIn, MapOut
from .map_sources import _list_files
from .tiles import invalidate_map
from ..services.map_inventory import inventory
from ..services.maps_import import import_tmp, map_dir, run_import

router = APIRouter(prefix="/api/maps", tags=["maps"])
_settings = get_settings()
_ID_RE = r"^[a-z0-9][a-z0-9_-]{1,63}$"


class MapImportSource(BaseModel):
    url: str | None
    zip_filename: str | None
    zip_uploaded_at: str | None


class MapImportSourceUpdate(BaseModel):
    url: AnyHttpUrl | None


def _map_import_source(m: Map) -> MapImportSource:
    meta = m.meta or {}
    return MapImportSource(
        url=m.source_url, zip_filename=meta.get("upload_filename"),
        zip_uploaded_at=meta.get("upload_timestamp"),
    )


@router.get("", response_model=list[MapOut])
def list_maps(auth: MapsReader, db: DbDep) -> list[Map]:
    return list(db.scalars(select(Map).order_by(Map.name)))


@router.get("/import-methods")
def map_import_methods(auth: MapsReader, db: DbDep) -> dict[str, str]:
    # Bei älteren Karten stammt die Importart aus dem Audit-Eintrag vor dem letzten erfolgreichen Import.
    previous_import = (
        select(AuditLog.detail)
        .where(
            AuditLog.target_type == "map", AuditLog.target_id == Map.id,
            AuditLog.action.in_(("map.import", "map.update")), AuditLog.ts <= Map.imported_at,
        )
        .order_by(AuditLog.ts.desc())
        .limit(1)
        .scalar_subquery()
    )
    methods = {}
    for map_id, meta, detail in db.execute(select(Map.id, Map.meta, previous_import)):
        method = (meta or {}).get("import_method") or (detail or {}).get("via")
        if method in ("upload", "url", "source"):
            methods[map_id] = method
    return methods


@router.get("/{map_id}/inventory")
def map_inventory(map_id: str, auth: MapsReader, db: DbDep) -> dict:
    """Welche Daten die Karte wirklich liefert (live von der Platte gelesen)."""
    if db.get(Map, map_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return inventory(map_id)


@router.get("/{map_id}/source", response_model=MapImportSource)
def get_map_import_source(map_id: str, admin: MapManager, db: DbDep) -> MapImportSource:
    m = db.get(Map, map_id)
    if m is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    return _map_import_source(m)


@router.patch("/{map_id}/source", response_model=MapImportSource)
def update_map_import_source(
    map_id: str, body: MapImportSourceUpdate, request: Request, admin: MapManager, db: DbDep,
) -> MapImportSource:
    m = db.get(Map, map_id)
    if m is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    url = str(body.url) if body.url else None
    if url != m.source_url:
        m.source_url = url
        db.commit()
        audit.record(db, "map.source.update", user_id=admin.id, target_type="map", target_id=map_id,
                     request=request, has_url=bool(url))
    return _map_import_source(m)


@router.post("", response_model=MapOut, status_code=status.HTTP_202_ACCEPTED)
def import_map(
    body: MapImportIn, request: Request, bg: BackgroundTasks, admin: MapManager, db: DbDep
) -> Map:
    if db.get(Map, body.id) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Karten-ID existiert bereits")
    m = Map(id=body.id, name=body.name, status="importing", source_url=body.url, created_at=now())
    db.add(m)
    db.commit()
    audit.record(db, "map.import", user_id=admin.id, target_type="map", target_id=body.id,
                 request=request, name=body.name, via="url")
    bg.add_task(run_import, body.id, url=body.url)
    return m


def _register_upload(db, existing, map_id: str, name: str, admin, request: Request, written: int) -> Map:
    if existing is not None:
        existing.status = "importing"
        existing.error = None
        if name:
            existing.name = name
        m = existing
    else:
        m = Map(id=map_id, name=name or map_id, status="importing", source_url=None, created_at=now())
        db.add(m)
    db.commit()
    audit.record(db, "map.import" if existing is None else "map.update", user_id=admin.id,
                 target_type="map", target_id=map_id, request=request, via="upload", bytes=written)
    return m


@router.post("/{map_id}/upload", response_model=MapOut, status_code=status.HTTP_202_ACCEPTED)
async def upload_map(
    map_id: str, request: Request, bg: BackgroundTasks, admin: MapManager, db: DbDep,
    name: str = "", filename: str = "",
) -> Map:
    """Rohen ZIP-Body streamen (Direkt-Upload/-Update). `name` als Query-Parameter,
    bei vorhandener Karte optional."""
    import re

    if not re.match(_ID_RE, map_id):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ungültige Karten-ID")
    existing = await run_in_threadpool(db.get, Map, map_id)

    dest = import_tmp(map_id)
    await run_in_threadpool(lambda: dest.parent.mkdir(parents=True, exist_ok=True))
    limit = _settings.map_import_max_mb * 1024 * 1024
    written = 0
    try:
        with dest.open("wb") as f:
            async for chunk in request.stream():
                written += len(chunk)
                if written > limit:
                    raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Datei zu groß")
                await run_in_threadpool(f.write, chunk)
    except BaseException:  # auch wenn der Browser mittendrin abbricht
        dest.unlink(missing_ok=True)
        raise
    if written == 0:
        dest.unlink(missing_ok=True)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Leerer Upload")

    m = await run_in_threadpool(_register_upload, db, existing, map_id, name, admin, request, written)
    upload_filename = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()[:255] or None
    bg.add_task(run_import, map_id, zip_path=str(dest), upload_filename=upload_filename,
                upload_timestamp=now().isoformat())
    return m


@router.post("/import-from-source", response_model=MapOut, status_code=status.HTTP_202_ACCEPTED)
def import_from_source(
    body: MapImportFromSourceIn, request: Request, bg: BackgroundTasks, admin: MapManager, db: DbDep
) -> Map:
    src = db.get(MapSource, body.source_id)
    if src is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Quelle unbekannt")

    files = {f.name: f for f in _list_files(src)}
    entry = files.get(body.file)
    if entry is None or not entry.download_url:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Datei nicht in der Quelle")

    # SSRF-Schutz: nur der konfigurierte Host bekommt den Token / wird geladen.
    if urlparse(entry.download_url).netloc != urlparse(src.base_url).netloc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Download-URL außerhalb der Quelle")
    headers = {"Authorization": f"token {src.token}"} if src.token else None

    existing = db.get(Map, body.id)
    if existing is not None:
        # gleiche ID → vorhandene Karte ersetzen/erneuern
        existing.name = body.name or existing.name
        existing.status = "importing"
        existing.error = None
        existing.source_url = entry.download_url
        m = existing
    else:
        m = Map(id=body.id, name=body.name, status="importing",
                source_url=entry.download_url, created_at=now())
        db.add(m)
    db.commit()
    audit.record(db, "map.update" if existing is not None else "map.import", user_id=admin.id,
                 target_type="map", target_id=body.id, request=request, name=body.name,
                 via="source", source=src.repo)
    bg.add_task(run_import, body.id, url=entry.download_url, headers=headers, import_method="source")
    return m


@router.post("/{map_id}/reimport", response_model=MapOut, status_code=status.HTTP_202_ACCEPTED)
def reimport_map(map_id: str, bg: BackgroundTasks, admin: MapManager, db: DbDep) -> Map:
    m = db.get(Map, map_id)
    if m is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if not m.source_url:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Keine Quell-URL hinterlegt (nur Upload)")
    # Token der passenden Quelle (gleicher Host) wieder mitsenden, sonst scheitern private Repos
    headers = None
    host = urlparse(m.source_url).netloc
    for s in db.scalars(select(MapSource)):
        if s.token and urlparse(s.base_url).netloc == host:
            headers = {"Authorization": f"token {s.token}"}
            break
    m.status = "importing"
    db.commit()
    bg.add_task(run_import, map_id, url=m.source_url, headers=headers)
    return m


@router.delete("/{map_id}")
def delete_map(map_id: str, request: Request, admin: MapManager, db: DbDep) -> None:
    m = db.get(Map, map_id)
    if m is None:
        return
    in_use = db.scalar(select(Plan.id).where(Plan.map_id == map_id))
    if in_use:
        raise HTTPException(status.HTTP_409_CONFLICT, "Karte wird von Plänen genutzt")
    db.delete(m)
    db.commit()
    invalidate_map(map_id)
    audit.record(db, "map.delete", user_id=admin.id, target_type="map", target_id=map_id, request=request)
    d = map_dir(map_id)
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)
