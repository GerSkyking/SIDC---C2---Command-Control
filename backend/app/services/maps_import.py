"""Karten-Import: Mappack-ZIP von einer URL laden ODER direkt hochgeladen, dann
ins Datenverzeichnis entpacken und aufbereiten.

ZIP-Struktur (ATAKmaps-Mappack, erweitert):
    mappack.json                         (optional Manifest)
    calibration.json                     (optional)
    mbtiles/sat.mbtiles                  (Pflicht)
    mbtiles/terrain.mbtiles              (optional)
    mbtiles/grid.mbtiles                 (optional)
    mbtiles/dlc/<layer>_z<N>.mbtiles     (optional, hochauflösende Zoomstufen)
    topo.geojson                         (optional, Vektor-Overlay Straßen/Gewässer/…)
    buildings|roads|water|powerlines|trees.geojson  (optional, Enfusion-TopoExport-Layer)
    mapLocations_locations.json          (optional, benannte Orte)
    mapLocations_translations.json       (optional, Ortsnamen je Sprache)
"""
from __future__ import annotations

import os
import json
import logging
import re
import shutil
import sqlite3
import threading
import uuid
import zipfile
from pathlib import Path

import httpx
from fastapi import HTTPException
from sqlalchemy import select

from ..config import get_settings
from ..db import SessionLocal
from ..models import Map, now

log = logging.getLogger("sidc.maps")
_UNPACK_FACTOR = 4  # MBTiles sind schon komprimiert; großzügiges Limit gegen ZIP-Bomben
_settings = get_settings()
_swap_lock = threading.Lock()


_MAP_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")


def dir_bytes(path: Path) -> int:
    """Gesamtgröße aller Dateien unter ``path`` (Karten-Speicherverbrauch)."""
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def map_dir(map_id: str) -> Path:
    """Kartenverzeichnis; die ID kommt teils roh aus der URL -> kein "..", "." o. Ä."""
    if not _MAP_ID_RE.match(map_id):
        raise HTTPException(404, "Karte nicht gefunden")
    return _settings.maps_dir / map_id


def import_tmp(map_id: str) -> Path:
    """Eigene Datei je Import, damit sich gleichzeitige Uploads derselben Karte nicht überschreiben."""
    return _settings.maps_dir / f".import_{map_id}.{uuid.uuid4().hex}.zip"


def _read_mbtiles_meta(path: Path) -> dict:
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        rows = dict(con.execute("SELECT name, value FROM metadata").fetchall())
        con.close()
    except sqlite3.Error:
        return {}
    out: dict = {}
    if "bounds" in rows:
        out["bounds"] = [float(v) for v in rows["bounds"].split(",")]
    for k in ("minzoom", "maxzoom"):
        if k in rows:
            out[k] = int(rows[k])
    return out


def effective_maxzoom(map_id: str, layer: str, base_maxzoom: int) -> int:
    """Höchste Zoomstufe mit lückenlosen DLC-Paketen (ATAKmaps-Logik)."""
    return _maxzoom_in(map_dir(map_id), layer, base_maxzoom)


def _maxzoom_in(root: Path, layer: str, base_maxzoom: int) -> int:
    dlc = root / "mbtiles" / "dlc"
    z = base_maxzoom
    while (dlc / f"{layer}_z{z + 1}.mbtiles").is_file():
        z += 1
    return z


def download_to_tmp(map_id: str, url: str, headers: dict | None = None) -> Path:
    """Streamt die URL auf Platte (kein Voll-Puffer) und gibt den Pfad zurück."""
    tmp = import_tmp(map_id)
    tmp.parent.mkdir(parents=True, exist_ok=True)
    limit = _settings.map_import_max_mb * 1024 * 1024
    written = 0
    try:
        with httpx.stream("GET", url, follow_redirects=True, timeout=None, headers=headers or {}) as r:
            r.raise_for_status()
            with tmp.open("wb") as f:
                for chunk in r.iter_bytes():
                    written += len(chunk)
                    if written > limit:
                        raise ValueError(f"ZIP größer als {_settings.map_import_max_mb} MB")
                    f.write(chunk)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return tmp


def _has_map(root: Path) -> bool:
    return (root / "mbtiles" / "sat.mbtiles").is_file()


def _swap(map_id: str, new: Path) -> None:
    """Geprüften neuen Stand an die Stelle des alten setzen; klappt das nicht, bleibt der alte."""
    from ..routers.tiles import invalidate_map  # tiles importiert dieses Modul

    dest = map_dir(map_id)
    old = _settings.maps_dir / f".old_{map_id}"
    with _swap_lock:
        invalidate_map(map_id)  # offene Kachel-Dateien schließen
        if dest.exists():
            shutil.rmtree(old, ignore_errors=True)
            dest.rename(old)
        try:
            new.rename(dest)
        except OSError:
            if old.exists():
                old.rename(dest)
            raise
        invalidate_map(map_id)
        shutil.rmtree(old, ignore_errors=True)


def recover_imports() -> None:
    """Beim Start: Reste abgebrochener Importe wegräumen. Läuft kein Import mehr, darf auch
    keine Karte auf „importing“ stehen bleiben."""
    for p in _settings.maps_dir.glob(".old_*"):
        dest = _settings.maps_dir / p.name.removeprefix(".old_")
        if dest.exists():
            shutil.rmtree(p, ignore_errors=True)
        else:
            p.rename(dest)  # Abbruch mitten im Tausch: alter Stand gilt
    for p in _settings.maps_dir.glob(".new_*"):
        shutil.rmtree(p, ignore_errors=True)
    for p in _settings.maps_dir.glob(".import_*.zip"):
        p.unlink(missing_ok=True)
    with SessionLocal() as db:
        for m in db.scalars(select(Map).where(Map.status == "importing")):
            m.status = "ready" if m.imported_at and _has_map(map_dir(m.id)) else "error"
            m.error = "Import durch Neustart abgebrochen"
        db.commit()


def run_import(
    map_id: str, *, url: str | None = None, zip_path: str | None = None, upload_filename: str | None = None,
    import_method: str | None = None,
    upload_timestamp: str | None = None,
    headers: dict | None = None,
) -> None:
    """Blockierend — vom Router in einem Thread/Task ausgeführt. Genau eins von
    url / zip_path angeben. zip_path (Direkt-Upload) wird nach dem Import gelöscht."""
    src: Path | None = Path(zip_path) if zip_path else None
    # Erst hier entpacken und prüfen, dann tauschen: ein kaputtes Archiv lässt die alte Karte in Betrieb
    dest = _settings.maps_dir / f".new_{map_id}.{uuid.uuid4().hex}"
    with SessionLocal() as db:
        m = db.get(Map, map_id)
        if m is None:
            if src is not None:
                src.unlink(missing_ok=True)
            return
        try:
            if src is None:
                src = download_to_tmp(map_id, url or "", headers)
            if not src.is_file():
                raise ValueError("Upload-Datei fehlt")

            dest.mkdir(parents=True)
            with zipfile.ZipFile(src) as zf:
                _safe_extract(zf, dest)

            sat = dest / "mbtiles" / "sat.mbtiles"
            if not _has_map(dest):
                raise ValueError("mbtiles/sat.mbtiles fehlt im Archiv")

            meta = _read_mbtiles_meta(sat)
            meta["layers"] = [
                ly for ly in ("sat", "terrain", "grid") if (dest / "mbtiles" / f"{ly}.mbtiles").is_file()
            ]
            meta["sat_maxzoom_effective"] = _maxzoom_in(
                dest, "sat", int(meta.get("maxzoom", 18))
            )
            meta["dlc"] = _dlc_inventory(dest)

            calib = dest / "calibration.json"
            if calib.is_file():
                meta["calibration"] = json.loads(calib.read_text(encoding="utf-8"))

            pack = dest / "mappack.json"
            if pack.is_file():
                try:
                    meta["mappack"] = json.loads(pack.read_text(encoding="utf-8"))
                except ValueError:
                    pass

            # topo.geojson + locations.json kommen FERTIG aus dem ATAKmaps-Pack
            # (pipeline/topo_convert.py + locations_convert.py) — hier nur validieren.
            meta["has_topo"] = _validate_json(dest / "topo.geojson", "FeatureCollection")
            # Hoehenlinien + dominante Hoehenpunkte (pipeline/terrain_features.py)
            meta["has_contours"] = _validate_json(dest / "contours.geojson", "FeatureCollection")
            meta["has_peaks"] = _validate_json(dest / "peaks.geojson", "FeatureCollection")
            # Enfusion-TopoExport-Layer (Gebaeude/Strassen/Wasser/Strom/Baeume)
            meta["enfusion_layers"] = [
                ly for ly in ("buildings", "roads", "water", "powerlines", "trees")
                if _validate_json(dest / f"{ly}.geojson", "FeatureCollection")
            ]
            loc = _validate_locations(dest)
            meta["has_locations"] = loc is not None
            if loc is not None:
                meta["location_langs"] = loc.get("langs", [])
                meta["location_groups"] = [
                    {"key": g["key"], "label": g["label"], "count": len(g.get("items", []))}
                    for g in loc.get("groups", [])
                ]

            meta["bytes"] = dir_bytes(dest)  # Speicherverbrauch einmalig beim Einrichten festhalten
            meta["import_method"] = import_method or ("upload" if zip_path else "url")
            if zip_path and upload_filename:
                meta["upload_filename"] = upload_filename
                meta["upload_timestamp"] = upload_timestamp
            _swap(map_id, dest)
            m.status = "ready"
            m.error = None
            m.meta = meta
            m.imported_at = now()
            db.commit()
            log.info("Karte '%s' importiert (Layer %s, DLC %s)", map_id, meta["layers"], meta["dlc"])
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            m = db.get(Map, map_id)
            if m is not None:
                # Die bisherige Karte läuft weiter, der Fehler steht trotzdem in der Verwaltung
                m.status = "ready" if m.imported_at and _has_map(map_dir(map_id)) else "error"
                m.error = str(exc)[:2000]
                db.commit()
            log.exception("Karten-Import '%s' fehlgeschlagen", map_id)
        finally:
            if src is not None:
                src.unlink(missing_ok=True)
            shutil.rmtree(dest, ignore_errors=True)


def _dlc_inventory(dest: Path) -> dict[str, list[int]]:
    out: dict[str, list[int]] = {}
    dlc = dest / "mbtiles" / "dlc"
    if not dlc.is_dir():
        return out
    for f in dlc.glob("*_z*.mbtiles"):
        try:
            layer, z = f.stem.rsplit("_z", 1)
            out.setdefault(layer, []).append(int(z))
        except ValueError:
            continue
    for v in out.values():
        v.sort()
    return out


def _validate_json(p: Path, expect_type: str | None = None) -> bool:
    if not p.is_file():
        return False
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        p.unlink(missing_ok=True)
        return False
    if expect_type and isinstance(doc, dict) and doc.get("type") != expect_type:
        return False
    return True


def _validate_locations(dest: Path) -> dict | None:
    p = dest / "locations.json"
    if not p.is_file():
        return None
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        p.unlink(missing_ok=True)
        return None
    return doc if isinstance(doc, dict) and "groups" in doc else None


def _safe_extract(zf: zipfile.ZipFile, dest: Path) -> None:
    dest = dest.resolve()
    total = 0
    limit = _settings.map_import_max_mb * 1024 * 1024 * _UNPACK_FACTOR
    for member in zf.infolist():
        target = (dest / member.filename).resolve()
        if not target.is_relative_to(dest):
            raise ValueError("Zip-Slip abgewehrt")
        total += member.file_size
        if total > limit:
            raise ValueError("Archiv entpackt zu groß")
    zf.extractall(dest)
