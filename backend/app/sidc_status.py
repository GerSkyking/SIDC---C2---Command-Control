"""SIDC-Statusstelle (APP6-D Stelle 7, 0-indexiert 6) ↔ ORBAT-Knotenstatus.

`0` einsatzbereit · `3` beschädigt · `4` zerstört (siehe frontend/src/sidc/sidc.ts).
"""
from __future__ import annotations

import re
from typing import Annotated

from pydantic import AfterValidator, Field

_SIDC_CHARS = re.compile(r"[A-Za-z0-9*\-]*")

_DIGIT_TO_STATUS = {"3": "damaged", "4": "destroyed"}
_STATUS_TO_DIGIT = {"active": "0", "damaged": "3", "destroyed": "4"}

# Fallback-Symbol für Spieler, wenn der Typ nicht freigegeben ist: Hostile, unbekannt.
GENERIC_HOSTILE_SIDC = "100600000000000000000000000000"


def plain_sidc(v) -> str:
    """Nur Zeichen, die in einem Symbolcode vorkommen; sonst "" (der Code landet in Bildadressen)."""
    return v if isinstance(v, str) and _SIDC_CHARS.fullmatch(v) else ""


SidcStr = Annotated[str, Field(max_length=64), AfterValidator(plain_sidc)]


def status_from_sidc(sidc: str) -> str:
    if not sidc or len(sidc) < 7:
        return "active"
    return _DIGIT_TO_STATUS.get(sidc[6], "active")


def sidc_with_status(sidc: str, status: str) -> str:
    s = (sidc or "").ljust(30, "0")[:30]
    return s[:6] + _STATUS_TO_DIGIT.get(status, "0") + s[7:]


# ─── Zugehörigkeit (APP6-D Identitätsstelle, 0-indexiert 3) ─────────────────

# Schlüssel höchstens 12 Zeichen (Spalte Orbat.affiliation)
AFFIL_DIGIT = {"pending": "0", "unknown": "1", "assumed": "2", "friend": "3", "neutral": "4", "suspect": "5", "hostile": "6"}
# Eigene Seite: Spieler sehen die ganze Gliederung; alle anderen nur, was freigegeben ist
OWN_SIDE = {"friend", "assumed"}


def sidc_with_affiliation(sidc: str, affiliation: str) -> str:
    s = (sidc or "").ljust(30, "0")[:30]
    return s[:3] + AFFIL_DIGIT.get(affiliation, "1") + s[4:]
