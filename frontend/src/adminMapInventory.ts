// Admin → Karten: aufklappbare Datenübersicht je Karte („Was liefert die Karte, was fehlt?“).
// Liest /api/maps/<id>/inventory (live von der Platte) und zeigt je Datei: vorhanden / fehlt / defekt, Zoomstufen,
// Anzahl und wofür sie im Plan gebraucht wird. Eigenständig: der Aufrufer reicht nur die Zeile herein.
import { api, type MapInventory, type MapInventoryItem } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { toastError } from "./notify";

const REQUIRED = new Set(["sat"]);
const ORDER = ["sat", "terrain", "grid", "topo", "contours", "peaks", "buildings", "roads", "water", "powerlines", "trees", "locations", "calibration"];

const fmtBytes = (n?: number): string => (n == null ? "" : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function detail(i: MapInventoryItem): string {
  const parts: string[] = [];
  if (i.kind === "tiles" && i.present && i.zooms) {
    const zs = Object.keys(i.zooms).map(Number);
    if (zs.length) parts.push(`${t("mapinv.zoom")} ${zs[0]}–${zs[zs.length - 1]}`);
    if (i.tiles != null) parts.push(`${i.tiles.toLocaleString()} ${t("mapinv.tiles")}`);
    if (i.dlc?.length) parts.push(`DLC z${i.dlc.join(", z")}`);
  }
  if (i.features != null) parts.push(`${i.features.toLocaleString()} ${t("mapinv.features")}`);
  if (i.groups?.length) parts.push(i.groups.map((g) => `${esc(g.label)} ${g.count}`).join(", "));
  if (i.present) parts.push(fmtBytes(i.bytes));
  return parts.filter(Boolean).join(" · ");
}

function problems(i: MapInventoryItem): string[] {
  const out: string[] = [];
  if (i.error) out.push(`${t("mapinv.broken")}: ${esc(i.error)}`);
  if (i.empty) out.push(t("mapinv.empty"));
  if (i.gaps?.length) out.push(`${t("mapinv.gaps")} z${i.gaps.join(", z")}`);
  if (i.meta_mismatch) out.push(t("mapinv.metaMismatch"));
  return out;
}

export function renderInventory(inv: MapInventory): string {
  const by = new Map(inv.items.map((i) => [i.key, i]));
  const rows = ORDER.map((k) => by.get(k)).filter((i): i is MapInventoryItem => !!i).map((i) => {
    const bad = problems(i);
    const state = !i.present
      ? REQUIRED.has(i.key) ? `<b class="mc-bad">✗ ${t("mapinv.missingReq")}</b>` : `<span class="muted">– ${t("mapinv.missing")}</span>`
      : bad.length ? `<b class="mc-bad">⚠ ${t("mapinv.problem")}</b>` : `<b class="mc-ok">✓ ${t("mapinv.ok")}</b>`;
    return `<tr><td>${t("mapinv.name." + i.key)}</td><td>${state}</td><td>${detail(i)}${bad.length ? `<div class="mc-bad">${bad.join("<br>")}</div>` : ""}</td><td class="muted">${t("mapinv.use." + i.key)}</td></tr>`;
  });
  return `<div class="mapinv-sum ${inv.has_3d ? "mc-ok" : "mc-bad"}">${t("mapinv.3d")}: <b>${inv.has_3d ? t("mapinv.3dYes") : t("mapinv.3dNo")}</b></div>` +
    `<table class="mapinv"><thead><tr><th>${t("mapinv.col.data")}</th><th>${t("mapinv.col.state")}</th><th>${t("mapinv.col.detail")}</th><th>${t("mapinv.col.use")}</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

// Fügt „Daten“-Knopf und aufklappbares Feld an die Kartenzeile; lädt erst beim ersten Aufklappen.
export function wireMapInventory(row: HTMLElement): void {
  const id = row.dataset.configMap!;
  const panel = document.createElement("div");
  panel.className = "mapinv-panel";
  panel.hidden = true;
  row.after(panel);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mapinv-btn";
  btn.textContent = t("mapinv.button");
  btn.title = t("mapinv.tip");
  btn.setAttribute("aria-expanded", "false");
  row.querySelector(".config-map-status")?.before(btn);
  btn.addEventListener("click", async () => {
    const open = panel.hidden;
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (!open) return;
    panel.textContent = "…";
    try {
      panel.innerHTML = renderInventory(await api.mapInventory(id));
    } catch (e) {
      panel.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      toastError(e);
    }
  });
}
