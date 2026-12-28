"""Einstiegspunkt. Serviert API + gebautes Frontend auf einem Port (Default 8080).

Der externe Reverse Proxy (Nginx Proxy Manager) terminiert TLS und leitet auf diesen
Port weiter — deshalb kein Proxy-Container im Stack und keine CORS-Freigaben nötig
(alles same-origin).
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from . import __version__, audit
from .bootstrap import ensure_bootstrap_admin, ensure_public_group, init_db
from .config import get_settings
from .db import SessionLocal
from .services.maps_import import recover_imports
from .routers import (
    admin,
    api_tokens,
    auth,
    bridge,
    client_api,
    catalog,
    chat,
    favorites,
    legal,
    live,
    map_sources,
    maps,
    notify_channels,
    orbat,
    phases,
    plan_images,
    plans,
    project_extras,
    project_folders,
    project_tools,
    projects,
    public,
    shares,
    tiles,
    briefings,
    home,
    symbols,
)
from .services import dispatcher
from .services.realtime import hub

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("sidc")

FRONTEND_DIST = Path(__file__).resolve().parent / "static"
_settings = get_settings()

_RETENTION_INTERVAL_S = 86400  # einmal täglich


async def _audit_retention_loop() -> None:
    """Löscht periodisch Audit-Log-Einträge älter als AUDIT_LOG_RETENTION_DAYS
    (0 = deaktiviert). Läuft einmal beim Start und danach alle 24h."""
    while True:
        try:
            with SessionLocal() as db:
                n = audit.purge_old(db, _settings.audit_log_retention_days)
                if n:
                    log.info("Audit-Log-Retention: %d alte Einträge gelöscht", n)
        except Exception:  # noqa: BLE001
            log.exception("Audit-Log-Retention fehlgeschlagen")
        await asyncio.sleep(_RETENTION_INTERVAL_S)


@asynccontextmanager
async def lifespan(app: FastAPI):
    _settings.maps_dir.mkdir(parents=True, exist_ok=True)
    _settings.uploads_dir.mkdir(parents=True, exist_ok=True)
    init_db()
    ensure_bootstrap_admin()
    ensure_public_group()
    recover_imports()
    await hub.start()
    retention_task = asyncio.create_task(_audit_retention_loop())
    dispatch_task = asyncio.create_task(dispatcher.run())
    log.info("SIDC-C2 %s bereit", __version__)
    yield
    for task in (retention_task, dispatch_task):
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
    await hub.stop()


app = FastAPI(title="SIDC – C2 – Command & Control", version=__version__, lifespan=lifespan)
# Von authlib für den OIDC-State gebraucht; Cookie ist mit SECRET_KEY signiert.
app.add_middleware(
    SessionMiddleware,
    secret_key=_settings.resolved_secret_key(),
    same_site="lax",
    https_only=_settings.cookie_secure != "false",
    max_age=600,  # nur der kurzlebige OIDC-Login-Flow
)

# Content-Security-Policy: mit MapLibre-GL kompatibel (Worker aus blob:, SVG-Icons
# als data:). Kein externes Script/CSS — alles wird gebündelt ausgeliefert.
def _logo_origin() -> str:
    """Ein Verbandslogo (Briefing-PDF) von einer anderen Adresse muss die CSP erlauben."""
    url = urlsplit(get_settings().unit_logo_url)
    return f" {url.scheme}://{url.netloc}" if url.scheme in ("http", "https") and url.netloc else ""


_CSP = (
    "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; "
    "form-action 'self'; img-src 'self' data: blob:" + _logo_origin() + "; worker-src 'self' blob:; "
    "child-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
    "connect-src 'self'; font-src 'self' data:"
)
_SECURITY_HEADERS = {
    "Content-Security-Policy": _CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Strict-Transport-Security": "max-age=31536000",
}


@app.middleware("http")
async def security_headers(request, call_next):
    resp = await call_next(request)
    for k, v in _SECURITY_HEADERS.items():
        resp.headers.setdefault(k, v)
    return resp

app.include_router(auth.router)
app.include_router(symbols.router)
app.include_router(api_tokens.router)
app.include_router(client_api.router)
app.include_router(maps.router)
app.include_router(map_sources.router)
app.include_router(tiles.router)
app.include_router(plans.router)
app.include_router(plans.folders_router)
app.include_router(plan_images.router)
app.include_router(phases.router)
app.include_router(briefings.router)
app.include_router(home.router)
app.include_router(shares.router)
app.include_router(shares.mine_router)
app.include_router(project_folders.router)
app.include_router(projects.router)
app.include_router(project_tools.router)
app.include_router(project_extras.router)
app.include_router(chat.router)
app.include_router(bridge.router)
app.include_router(notify_channels.router)
app.include_router(orbat.router)
app.include_router(orbat.plan_orbat_router)
app.include_router(admin.router)
app.include_router(catalog.router)
app.include_router(favorites.router)
app.include_router(legal.router)
app.include_router(public.router)
app.add_api_websocket_route("/plans/{plan_id}/live", live.live_ws)


@app.get("/api/ui-defaults")
async def ui_defaults() -> JSONResponse:
    """Serverseitige Voreinstellungen für die Oberfläche (aus der .env), ohne Login lesbar."""
    import re

    def col(v: str, fallback: str) -> str:
        return v if re.fullmatch(r"#[0-9a-fA-F]{6}", v or "") else fallback

    return JSONResponse({
        "road_colors": {
            "main": col(_settings.road_color_main, "#000000"),
            "secondary": col(_settings.road_color_secondary, "#4a2e14"),
            "path": col(_settings.road_color_path, "#8c8c8c"),
        }
    })


@app.get("/healthz")
async def healthz() -> JSONResponse:
    return JSONResponse({"status": "ok", "version": __version__})


if FRONTEND_DIST.is_dir():
    _assets = FRONTEND_DIST / "assets"
    if _assets.is_dir():
        app.mount("/assets", StaticFiles(directory=_assets), name="assets")

    _DIST_ROOT = FRONTEND_DIST.resolve()

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str) -> FileResponse:
        if full_path:
            candidate = os.path.realpath(os.path.join(_DIST_ROOT, full_path))
            # Kein Ausbruch aus dem Static-Verzeichnis (z. B. via %2e%2e%2f -> ../).
            if candidate.startswith(str(_DIST_ROOT) + os.sep) and os.path.isfile(candidate):
                return FileResponse(candidate)
        return FileResponse(_DIST_ROOT / "index.html")
