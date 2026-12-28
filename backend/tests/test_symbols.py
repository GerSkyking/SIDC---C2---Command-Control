"""APP-6E-Symbole: Ebenen werden gefunden und zusammengesetzt."""
import io

from PIL import Image

from app.services import symbols

INFANTRY = "160310000012110000000000000000"


def _open(png):
    return Image.open(io.BytesIO(png)).convert("RGBA")


def test_frame_icon_and_amplifiers():
    assert len(symbols.layers(INFANTRY)) == 2
    with_extras = INFANTRY[:6] + "3" + "2" + "14" + INFANTRY[10:]  # beschädigt, HQ, Zug
    assert len(symbols.layers(with_extras)) == 5
    img = _open(symbols.render(INFANTRY))
    assert 60 < img.width < 130 and img.height < img.width


def test_seven_identities_and_unknown_code():
    colors = set()
    for ident in "0123456":
        png = symbols.render(INFANTRY[:3] + ident + INFANTRY[4:])
        assert png, ident
        img = _open(png)
        colors.add(img.getpixel((img.width // 4, img.height // 2))[:3])
    assert len(colors) >= 4
    assert symbols.render("160310000099999900000000000000") is None


def test_route(client):
    r = client.get(f"/api/symbols/{INFANTRY}.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert client.get(f"/api/symbols/{INFANTRY}.png?tint=ff0000").content != r.content
    assert client.get("/api/symbols/abc.png").status_code == 404
