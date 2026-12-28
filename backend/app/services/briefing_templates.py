"""Startvorlagen für Briefings. Reine Daten: neue Bausteine oder Sprachen hier ergänzen.

Baustein: ``{"type": …, "title": …, "text": …, "source": …}``
- heading  Überschrift
- text     fester Text
- field    Textfeld zum Ausfüllen (``text`` = Inhalt)
- auto     aus dem Plan erzeugt (``source``: period | phases | units)
- image    Bild aus dem Plan (``image_id``)
- page     Seitenumbruch
"""
from __future__ import annotations

BLOCK_TYPES = ("heading", "text", "field", "auto", "image", "page")
AUTO_SOURCES = ("period", "phases", "units")


def _h(title: str) -> dict:
    return {"type": "heading", "title": title}


def _f(title: str, text: str = "") -> dict:
    return {"type": "field", "title": title, "text": text}


def _a(source: str, title: str) -> dict:
    return {"type": "auto", "source": source, "title": title}


_PAGE = {"type": "page"}

TEMPLATES: dict[str, dict[str, list[dict]]] = {
    "de": {
        "opord": [
            _a("period", "Zeitraum"),
            _h("1. Lage"), _f("Feind"), _f("Eigene Kräfte"), _f("Zivilbevölkerung"), _f("Unterstellungen / Abgaben"),
            _h("2. Auftrag"), _f("Wer / Was / Wann / Wo / Wozu"),
            _h("3. Durchführung"), _f("Absicht"), _a("phases", "Ablauf je Phase"), _f("Aufträge an die Teileinheiten"), _f("ROE"),
            _h("4. Einsatzunterstützung"), _f("Versorgung"), _f("Luft"), _f("Artillerie"), _f("Kriegsgefangene"),
            _h("5. Führung und Verbindung"), _f("Rufnamen"), _f("Funk"),
            _PAGE, _h("Anlage: Kräfte"), _a("units", "Gliederung"),
        ],
        "mb": [
            _a("period", "Zeitraum"),
            _h("Aufbau"), _f("Ziel der Mission"), _a("phases", "Phasen"), _f("Objekte und Kräfte"), _f("Besonderheiten"),
        ],
        "zeus": [
            _a("period", "Zeitraum"),
            _h("Logistik / Support"), _f("Nachschub, Fahrzeuge, Respawn"),
            _h("Missionsablauf"), _a("phases", "Phasen"), _f("Feindlegende"),
            _PAGE, _h("Abschnitt"), _f("Zeit / Feindstärke / Zeus-Aufgabe"), _f("Hinweise"),
            _PAGE, _h("Anlage: RP-Unterlagen"), _f("Handouts"),
        ],
    },
    "en": {
        "opord": [
            _a("period", "Period"),
            _h("1. Situation"), _f("Enemy"), _f("Friendly"), _f("Civilians"), _f("Attachments / detachments"),
            _h("2. Mission"), _f("Who / What / When / Where / Why"),
            _h("3. Execution"), _f("Intent"), _a("phases", "Concept of operations per phase"), _f("Tasks to subunits"), _f("ROE"),
            _h("4. Service and support"), _f("Supply"), _f("Air"), _f("Artillery"), _f("Prisoners of war"),
            _h("5. Command and signal"), _f("Callsigns"), _f("Signal"),
            _PAGE, _h("Annex: forces"), _a("units", "Task organisation"),
        ],
        "mb": [
            _a("period", "Period"),
            _h("Build"), _f("Mission goal"), _a("phases", "Phases"), _f("Objects and forces"), _f("Special notes"),
        ],
        "zeus": [
            _a("period", "Period"),
            _h("Logistics / support"), _f("Resupply, vehicles, respawn"),
            _h("Mission flow"), _a("phases", "Phases"), _f("Enemy legend"),
            _PAGE, _h("Section"), _f("Time / enemy count / Zeus task"), _f("Notes"),
            _PAGE, _h("Annex: RP material"), _f("Handouts"),
        ],
    },
}


def template(kind: str, lang: str) -> list[dict]:
    blocks = TEMPLATES.get(lang, TEMPLATES["de"]).get(kind, [])
    return [dict(b) for b in blocks]
