"""APP-6E-Symbole aus den Ebenen in ``app/symbols`` zusammensetzen (wie im Spiel und im SIDC-Builder).

Jede Ebene ist eine PNG, deren Name die SIDC mit nur den Feldern dieser Ebene ist. Alle Ebenen
haben dieselbe Pixeldichte und denselben Mittelpunkt, sie werden also nur übereinandergelegt.
Stellen (0-basiert): 0-1 Version, 3 Identität, 4-5 Symbolset, 6 Status, 7 HQ/TF/Dummy,
8-9 Echelon bzw. Mobilität, 10-15 Hauptsymbol, 16-17 / 18-19 Modifier, 20 / 21 gemeinsamer Modifier.
"""
from __future__ import annotations

import io
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageChops

LAYER_DIR = Path(__file__).resolve().parent.parent / "symbols"

# Identität -> Rahmenfarbe wie im Spiel und Gruppe, für die Icons und Zusätze gezeichnet sind
_FRAME_COLOR = {"0": (255, 255, 128), "1": (255, 255, 128), "2": (128, 224, 255), "3": (128, 224, 255),
                "4": (170, 255, 170), "5": (255, 128, 128), "6": (255, 128, 128)}
_GROUP = {"0": "1", "1": "1", "2": "3", "3": "3", "4": "4", "5": "6", "6": "6"}
_NO_FRAME = {"25"}  # taktische Zeichen sind schon gefärbt
_CANVAS = 576
_SCALE = 0.38  # Rahmenbreite wie bisher auf der Karte (Bild wird mit pixelRatio 2 gezeigt)


def _name(ident: str, symbolset: str, status="0", hqtfd="0", echelon="00", entity="000000",
          mod1="00", mod2="00", common1="0", common2="0") -> str:
    code = f"16{'0'}{ident}{symbolset}{status}{hqtfd}{echelon}{entity}{mod1}{mod2}{common1}{common2}"
    return code.ljust(30, "0")


@lru_cache(maxsize=None)
def _available() -> frozenset[str]:
    return frozenset(p.stem for p in LAYER_DIR.glob("*.png"))


def _first(*names: str) -> str | None:
    return next((n for n in names if n in _available()), None)


def layers(sidc: str) -> list[tuple[str, tuple[int, int, int] | None]] | None:
    """Ebenen (Dateiname, Färbung) von unten nach oben; None, wenn das Hauptsymbol fehlt."""
    s = sidc.ljust(30, "0")[:30]
    ident, sset, status, hqtfd, ech, entity = s[3], s[4:6], s[6], s[7], s[8:10], s[10:16]
    if ident not in _GROUP:
        return None
    group = _GROUP[ident]
    out: list[tuple[str, tuple[int, int, int] | None]] = []
    if sset not in _NO_FRAME:
        frame = _first(_name(ident, sset, status="1" if status == "1" else "0"), _name(ident, sset))
        if frame is None:
            return None
        out.append((frame, _FRAME_COLOR[ident]))
    if entity != "000000":
        icon = _first(_name(group, sset, entity=entity), _name("0", sset, entity=entity))
        if icon is None:
            return None
        out.append((icon, None))
    elif sset in _NO_FRAME:
        return None
    wanted = []
    for field, value, common in (("mod1", s[16:18], s[20]), ("mod2", s[18:20], s[21])):
        if value == "00" and common != "1":
            continue
        kw = {field: value, "common1" if field == "mod1" else "common2": "1" if common == "1" else "0"}
        where = "00" if common == "1" else sset
        wanted.append((_name(group, where, **kw), _name("0", where, **kw)))
    if ech != "00":
        wanted.append((_name(group, sset, echelon=ech),))
    if hqtfd != "0":
        wanted.append((_name(group, sset, hqtfd=hqtfd),))
    if status in "2345":
        wanted.append((_name(group, sset, status=status),))
    out += [(found, None) for names in wanted if (found := _first(*names))]
    return out


@lru_cache(maxsize=4000)
def render(sidc: str) -> bytes | None:
    """PNG des Symbols, symmetrisch um die Mitte beschnitten (der Ankerpunkt bleibt die Bildmitte)."""
    parts = layers(sidc)
    if not parts:
        return None
    canvas = Image.new("RGBA", (_CANVAS, _CANVAS), (0, 0, 0, 0))
    for name, color in parts:
        with Image.open(LAYER_DIR / f"{name}.png") as src:
            img = src.convert("RGBA")
        if color:
            tinted = ImageChops.multiply(img, Image.new("RGBA", img.size, (*color, 255)))
            tinted.putalpha(img.getchannel("A"))
            img = tinted
        canvas.alpha_composite(img, ((_CANVAS - img.width) // 2, (_CANVAS - img.height) // 2))
    box = canvas.getchannel("A").getbbox()
    if box is None:
        return None
    mid = _CANVAS // 2
    half_x, half_y = max(mid - box[0], box[2] - mid), max(mid - box[1], box[3] - mid)
    img = canvas.crop((mid - half_x, mid - half_y, mid + half_x, mid + half_y))
    img = img.resize((max(1, round(img.width * _SCALE)), max(1, round(img.height * _SCALE))), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def recolor_dark(png: bytes, hex_color: str) -> bytes:
    """Dunkle Anteile umfärben (Vorschauen mit eigener Farbe)."""
    img = Image.open(io.BytesIO(png)).convert("RGBA")
    r, g, b, a = img.split()
    dark = ImageChops.lighter(ImageChops.lighter(r, g), b).point(lambda v: 255 if v < 90 else 0)
    color = tuple(int(hex_color[i:i + 2], 16) for i in (0, 2, 4))
    img.paste(Image.new("RGB", img.size, color), (0, 0), dark)
    img.putalpha(a)
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()
