import os
import tempfile
from pathlib import Path

import pytest

_tmp = Path(tempfile.mkdtemp(prefix="sidc-test-"))
os.environ.update(
    DATABASE_URL=f"sqlite:///{_tmp / 'test.db'}",
    SECRET_KEY="test-secret-key-0123456789",
    BOOTSTRAP_ADMIN_USER="admin",
    BOOTSTRAP_ADMIN_PASSWORD="test-admin-pass-123",
    UPLOADS_DIR=str(_tmp),
    MAPS_DIR=str(_tmp / "maps"),
    REDIS_URL="none://",  # ungültig -> sofort In-Process-Fallback (ein toter Port kostet je Test 2 s)
)

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

START_AT = "2026-01-01T08:00:00Z"
_post, _patch, _put = TestClient.post, TestClient.patch, TestClient.put


def _roles(body: dict) -> dict:
    """Die älteren Tests beschreiben Nutzer mit den früheren Häkchen; hier in Rollen übersetzen.
    (Der frühere Missionsbauer entspricht Missionsplaner plus Missionsbau.)"""
    old = {"role", "is_mission_builder", "is_zeus", "is_technician", "can_manage_maps"}
    if not old & body.keys():
        return body
    roles = list(body.get("roles") or [])
    if body.get("role") == "admin":
        roles.append("admin")
    if body.get("is_mission_builder"):
        roles += ["planner", "mb"]
    if body.get("is_zeus"):
        roles.append("zeus")
    if body.get("is_technician") or body.get("can_manage_maps"):
        roles.append("technician")
    return {**{k: v for k, v in body.items() if k not in old}, "roles": sorted(set(roles))}


def _compat_share(self, plan_url: str, body: dict) -> dict:
    """Links der älteren Tests (can_edit / include_builder, ohne Phasenwahl) in die neue Form bringen
    und den Plan dafür freigeben."""
    new = {k: v for k, v in body.items() if k in ("label", "phase_ids", "expires_days", "layers", "all_phases", "can_write", "write_layers")}
    new.setdefault("layers", ["player", "mb"] if body.get("include_builder") else ["player"])
    new.setdefault("can_write", bool(body.get("can_edit")))
    if not new.get("phase_ids"):
        new["all_phases"] = True
    plan = self.get(plan_url).json()
    _put(self, f"{plan_url}/release", json={"released": sorted({*plan.get("released", []), *new["layers"]})})
    return new


def _compat_post(self, url, *args, **kwargs):
    parts = str(url).strip("/").split("/")
    if len(parts) == 3 and parts[0] == "plans" and parts[2] == "shares":
        kwargs["json"] = _compat_share(self, f"/plans/{parts[1]}", kwargs.get("json") or {})
    if str(url) == "/api/admin/users" and isinstance(kwargs.get("json"), dict):
        kwargs["json"] = _roles(kwargs["json"])
    res = _post(self, url, *args, **kwargs)
    if str(url) == "/plans" and res.status_code == 201:  # wie der Dialog beim ersten Öffnen
        _post(self, f"/plans/{res.json()['id']}/start", json={"at": START_AT})
    return res


def _compat_patch(self, url, *args, **kwargs):
    if str(url).startswith("/api/admin/users/") and isinstance(kwargs.get("json"), dict):
        kwargs["json"] = _roles(kwargs["json"])
    return _patch(self, url, *args, **kwargs)


def _compat_put(self, url, *args, **kwargs):
    """„Plan an Person freigeben“ der älteren Tests: Plan für die Rollen freigeben; wer schreiben
    soll, bekommt die Rolle HQ. (Muss als Admin aufgerufen werden.)"""
    parts = str(url).strip("/").split("/")
    if len(parts) == 3 and parts[0] == "plans" and parts[2] == "acl":
        for entry in kwargs.get("json") or []:
            if entry["subject_type"] != "user" or entry["level"] == "viewer":
                continue
            row = next((u for u in self.get("/api/admin/users").json() if u["id"] == entry["subject_id"]), None)
            if row and not row["protected"]:
                _patch(self, f"/api/admin/users/{row['id']}", json={"roles": sorted({*row["roles"], "hq"})})
        return _put(self, f"/plans/{parts[1]}/release", json={"released": ["player", "mb", "zeus"]})
    return _put(self, url, *args, **kwargs)


TestClient.post, TestClient.patch, TestClient.put = _compat_post, _compat_patch, _compat_put


@pytest.fixture(autouse=True)
def _reset_ratelimits():
    """Der Login-Limiter (8/min je Nutzer) würde bei vielen Tests mit Admin-Login anschlagen."""
    from app import ratelimit

    ratelimit._hits.clear()
    yield


def anon_get(client, url):
    """Ohne Anmeldung abrufen (der Testclient ist sonst noch angemeldet)."""
    saved = dict(client.cookies)
    client.cookies.clear()
    try:
        return client.get(url)
    finally:
        client.cookies.update(saved)


def anon_socket(client, url):
    saved = dict(client.cookies)
    client.cookies.clear()
    try:
        return client.websocket_connect(url)  # die Cookies werden beim Aufruf festgehalten
    finally:
        client.cookies.update(saved)


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture
def admin(client):
    client.post("/auth/login", json={"username": "admin", "password": "test-admin-pass-123"})
    return client


class FakeOidcClient:
    """Ersetzt den authlib-Client: liefert die gesetzten Claims so, wie authlib sie nach
    geprüftem ID-Token unter ``token["userinfo"]`` ablegt. Kein Netz, kein Provider."""

    issuer = "https://idp.example.test/application/o/c2/"

    def __init__(self) -> None:
        self.claims: dict = {}

    async def authorize_access_token(self, request, **kwargs):
        return {"access_token": "fake", "userinfo": dict(self.claims)}

    def callback(self, client, **claims):
        """Einen OIDC-Rückruf mit diesen Claims auslösen (ohne Redirects zu folgen)."""
        self.claims = {"iss": self.issuer, **claims}
        return client.get("/auth/oidc/callback?code=fake&state=fake", follow_redirects=False)


@pytest.fixture
def oidc(monkeypatch):
    """OIDC einschalten und den Provider fälschen (authlib wird nicht aufgerufen)."""
    from types import SimpleNamespace

    from app.routers import auth

    fake = FakeOidcClient()
    monkeypatch.setattr(auth, "_OIDC_READY", True)
    monkeypatch.setattr(auth, "_oauth", SimpleNamespace(oidc=fake))
    return fake


@pytest.fixture
def cfg(monkeypatch):
    """Einstellungen für einen Test setzen: ``cfg(oidc_required_groups="a,b")``."""
    from app.config import get_settings

    s = get_settings()

    def _set(**values):
        for key, value in values.items():
            assert hasattr(s, key), key
            monkeypatch.setattr(s, key, value)

    return _set
