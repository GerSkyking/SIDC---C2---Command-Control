"""Bestandsaufnahme einer importierten Karte: welche Daten liefert sie, welche fehlen.

Liest live von der Platte (nicht aus ``Map.meta``), damit man nach einem Import sieht, was wirklich
ausgeliefert wird. Nur lesend; ein Fehler in einer Datei macht diese Zeile zu „defekt“, nicht den Aufruf kaputt.
"""
from __future__ import annotations

import json
import logging
import sqlite3
from pathlib import Path

from .maps_import import map_dir

log = logging.getLogger("sidc.maps")

_TILE_LAYERS = ("sat", "terrain", "grid")
_GEOJSON = ("topo", "contours", "peaks", "buildings", "roads", "water", "powerlines", "trees")
_JSON_PARSE_LIMIT = 60 * 1024 * 1024  # größere GeoJSON nicht komplett einlesen (nur Größe melden)


def _broken(path: Path, exc: Exception) -> str:
    """Kurzer Text für die Oberfläche; der genaue Fehler (kann Pfade enthalten) steht nur im Server-Log."""
    log.warning("Kartendatei %s nicht lesbar: %s", path, exc)
    return "Datei nicht lesbar, Details im Server-Log"


def _tiles(path: Path, dlc: Path, name: str) -> dict:
    out: dict = {"key": name, "kind": "tiles", "present": path.is_file()}
    if not out["present"]:
        return out
    out["bytes"] = path.stat().st_size
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            meta = dict(con.execute("SELECT name, value FROM metadata").fetchall())
            counts = dict(con.execute("SELECT zoom_level, COUNT(*) FROM tiles GROUP BY zoom_level").fetchall())
        finally:
            con.close()
    except sqlite3.Error as exc:
        out["error"] = _broken(path, exc)
        return out
    zooms = sorted(int(z) for z in counts)
    out["zooms"] = {str(z): int(counts[z]) for z in zooms}
    out["tiles"] = sum(int(v) for v in counts.values())
    if "bounds" in meta:
        out["bounds"] = meta["bounds"]
    for k in ("minzoom", "maxzoom"):
        if k in meta:
            out[k] = int(meta[k])
    if zooms:
        out["gaps"] = [z for z in range(zooms[0], zooms[-1] + 1) if z not in counts]
        # laut Metadaten vorhandene Stufen ohne Kacheln (Metadaten stimmen nicht mit den Daten überein)
        lo, hi = out.get("minzoom", zooms[0]), out.get("maxzoom", zooms[-1])
        out["meta_mismatch"] = lo < zooms[0] or hi > zooms[-1]
    else:
        out["empty"] = True
    dlc_z = sorted(
        int(f.stem.rsplit("_z", 1)[1]) for f in dlc.glob(f"{name}_z*.mbtiles") if f.stem.rsplit("_z", 1)[1].isdigit()
    ) if dlc.is_dir() else []
    if dlc_z:
        out["dlc"] = dlc_z
    return out


def _geojson(path: Path, name: str) -> dict:
    out: dict = {"key": name, "kind": "geojson", "present": path.is_file()}
    if not out["present"]:
        return out
    size = path.stat().st_size
    out["bytes"] = size
    if size > _JSON_PARSE_LIMIT:
        return out
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        out["features"] = len(doc.get("features", [])) if isinstance(doc, dict) else 0
        if out["features"] == 0:
            out["empty"] = True
    except (ValueError, OSError) as exc:
        out["error"] = _broken(path, exc)
    return out


def _json_file(path: Path, name: str) -> dict:
    out: dict = {"key": name, "kind": "json", "present": path.is_file()}
    if out["present"]:
        out["bytes"] = path.stat().st_size
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
            if name == "locations" and isinstance(doc, dict):
                out["groups"] = [
                    {"label": g.get("label", g.get("key", "")), "count": len(g.get("items", []))}
                    for g in doc.get("groups", [])
                ]
        except (ValueError, OSError) as exc:
            out["error"] = _broken(path, exc)
    return out


def inventory(map_id: str) -> dict:
    base = map_dir(map_id)
    mb = base / "mbtiles"
    items = [_tiles(mb / f"{ly}.mbtiles", mb / "dlc", ly) for ly in _TILE_LAYERS]
    items += [_geojson(base / f"{g}.geojson", g) for g in _GEOJSON]
    items.append(_json_file(base / "locations.json", "locations"))
    items.append(_json_file(base / "calibration.json", "calibration"))
    by = {i["key"]: i for i in items}
    return {
        "exists": base.is_dir(),
        "items": items,
        # Was die Karte im Plan möglich macht
        "has_3d": bool(by["terrain"]["present"] and not by["terrain"].get("error") and not by["terrain"].get("empty")),
    }
