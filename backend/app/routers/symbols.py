"""Symbolbilder. Öffentlich wie die übrigen Grafiken: sie enthalten nichts aus den Plänen."""
from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, HTTPException, Response, status

from ..services import symbols

router = APIRouter(prefix="/api/symbols", tags=["symbols"])

# Ältere Bilder (APP-6D) aus dem Frontend-Build; sie behalten für Bestandscodes den Vorrang
_OLD = Path(__file__).resolve().parent.parent / "static" / "assets" / "app6d-icons"
_SIDC = re.compile(r"[0-9]{20,30}")
_TINT = re.compile(r"[0-9a-fA-F]{6}")


@router.get("/{sidc}.png")
def symbol(sidc: str, tint: str = "") -> Response:
    if not _SIDC.fullmatch(sidc):
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    old = _OLD / f"{sidc}.png"
    png = old.read_bytes() if not sidc.startswith("16") and old.is_file() else symbols.render(sidc)
    if png is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if _TINT.fullmatch(tint):
        png = symbols.recolor_dark(png, tint)
    return Response(png, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})
