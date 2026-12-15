// Karten-Check: zeigt, welche Zoomstufen die Karte hat und ob 3D (Höhenmodell) vorhanden ist, und prüft per
// Stichprobe, ob die Kacheln dazu wirklich ausgeliefert werden. So fällt eine Karte mit falschen/fehlenden
// Daten (z. B. ohne Höhenmodell → kein 3D) sofort auf. Eigenständig: liest nur den Karten-Style.
import type { Map as MlMap } from "maplibre-gl";
import { esc } from "../esc";
import { t } from "../i18n";

type Src = { type?: string; tiles?: string[]; minzoom?: number; maxzoom?: number; bounds?: number[] };
type Probe = { z: number; ok: boolean; info: string };

const NAMES: Record<string, string> = { sat: "sat", satsimple: "satsimple", grid: "grid", "terrain-dem": "terrain" };

function tileXY(lng: number, lat: number, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return [Math.min(n - 1, Math.max(0, x)), Math.min(n - 1, Math.max(0, y))];
}

// Höhe in der Bildmitte einer terrarium-Kachel (Stichprobe: nur Sinnprüfung der Daten)
async function demCenter(blob: Blob): Promise<number | null> {
  try {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    const cx = c.getContext("2d", { willReadFrequently: true })!;
    cx.drawImage(bmp, 0, 0);
    const d = cx.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data;
    return d[0] * 256 + d[1] + d[2] / 256 - 32768;
  } catch {
    return null;
  }
}

async function probe(src: Src, name: string, z: number, lng: number, lat: number): Promise<Probe> {
  const tpl = src.tiles?.[0];
  if (!tpl) return { z, ok: false, info: "–" };
  const [x, y] = tileXY(lng, lat, z);
  const url = new URL(tpl.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)), location.href);
  try {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) return { z, ok: false, info: String(res.status) };
    const blob = await res.blob();
    if (name === "terrain-dem") {
      const h = await demCenter(blob);
      return { z, ok: true, info: h == null ? "OK" : `${Math.round(h)} m` };
    }
    return { z, ok: true, info: "OK" };
  } catch {
    return { z, ok: false, info: t("mapcheck.noAnswer") };
  }
}

export function buildMapCheck(map: MlMap): HTMLElement {
  const box = document.createElement("details");
  box.className = "map-check";
  const style = (() => {
    try {
      return map.getStyle();
    } catch {
      return undefined;
    }
  })();
  const sources = (style?.sources ?? {}) as Record<string, Src>;
  const has3d = !!sources["terrain-dem"];

  const zoomRow = () =>
    `<div class="layer-row"><span>${t("mapcheck.camera")}</span><b>${map.getMinZoom().toFixed(1)} – ${map.getMaxZoom().toFixed(1)}</b> <span class="muted">(${t("mapcheck.now")} ${map.getZoom().toFixed(1)})</span></div>`;

  const rows: string[] = [];
  for (const [id, src] of Object.entries(sources)) {
    if (id === "composite" || !src.tiles) continue;
    rows.push(
      `<div class="layer-row" data-mc-src="${esc(id)}"><span>${esc(NAMES[id] ? t(`layers.${NAMES[id]}`) : id)}</span><b>${src.minzoom ?? 0} – ${src.maxzoom ?? 22}</b> <span class="muted" data-mc-res></span></div>`,
    );
  }

  box.innerHTML =
    `<summary>${t("mapcheck.title")}</summary>` +
    zoomRow() +
    rows.join("") +
    `<div class="layer-row"><span>${t("mapcheck.3d")}</span><b class="${has3d ? "" : "mc-bad"}">${has3d ? t("mapcheck.3dYes") : t("mapcheck.3dNo")}</b></div>` +
    (has3d ? "" : `<div class="muted">${t("mapcheck.3dWhy")}</div>`) +
    `<div class="layer-row"><button type="button" data-mc-run title="${t("mapcheck.runTip")}">${t("mapcheck.run")}</button></div>`;

  const run = box.querySelector<HTMLButtonElement>("[data-mc-run]")!;
  run.addEventListener("click", async () => {
    run.disabled = true;
    const b = (sources.sat ?? sources.grid)?.bounds;
    const lng = b && b.length === 4 ? (b[0] + b[2]) / 2 : map.getCenter().lng;
    const lat = b && b.length === 4 ? (b[1] + b[3]) / 2 : map.getCenter().lat;
    for (const row of box.querySelectorAll<HTMLElement>("[data-mc-src]")) {
      const id = row.dataset.mcSrc!;
      const src = sources[id];
      const res = row.querySelector<HTMLElement>("[data-mc-res]")!;
      res.textContent = "…";
      const zs = [...new Set([src.minzoom ?? 0, src.maxzoom ?? 18])];
      const out = await Promise.all(zs.map((z) => probe(src, id, z, lng, lat)));
      res.innerHTML = out
        .map((p) => `<span class="${p.ok ? "mc-ok" : "mc-bad"}" title="${t("mapcheck.zoomTip")}">z${p.z}: ${p.ok ? "✓" : "✗"} ${esc(p.info)}</span>`)
        .join(" ");
    }
    run.disabled = false;
  });
  return box;
}
