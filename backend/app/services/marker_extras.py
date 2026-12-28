"""Zusatzfelder eines Markers, wie sie das SIDC-Framework kennt (Schlüssel wie in ``SIDC_PlacedMarkers.json``).

Welche Felder eine Marker-Gruppe zeigt, entscheidet die Oberfläche (``frontend/src/sidc/amplifiers.ts``);
hier wird nur bereinigt. Kennung und Zusatztext sind eigene Spalten (``unit_text``, ``ai_text``).
"""
from __future__ import annotations

TEXT_KEYS = {
    "quantity": 64, "equipmentType": 64, "speed": 64, "altitude": 64, "country": 64,
    "combatEffectiveness": 64, "staffComments": 255,
}
FLAG_KEYS = ("reinforced", "reduced")


def clean(value) -> dict:
    """Nur bekannte Schlüssel, begrenzte Länge, leere Felder fallen weg."""
    if not isinstance(value, dict):
        return {}
    out: dict = {}
    for key, size in TEXT_KEYS.items():
        text = value.get(key)
        if isinstance(text, str):
            # "|" und "^" trennen die Felder im Netzprotokoll des Spiels
            text = text.replace("|", "").replace("^", "").strip()[:size]
            if text:
                out[key] = text
    out.update({key: True for key in FLAG_KEYS if value.get(key) is True})
    return out
