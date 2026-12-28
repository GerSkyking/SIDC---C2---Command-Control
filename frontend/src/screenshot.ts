// Screenshot-Optionen (Auflösung + Format) — geteilt von plan.ts und publicview.ts.
import type { Map as MlMap } from "maplibre-gl";
import { t } from "./i18n";
import { icon } from "./icons";

export type ShotFormat = "png" | "jpeg" | "webp";
export type ShotRes = "current" | "1920" | "2560" | "3840" | "custom";

export interface ShotOpts {
  res: ShotRes;
  fmt: ShotFormat;
  customW: number;
  customH: number;
}

const RES_PX: Record<Exclude<ShotRes, "current" | "custom">, [number, number]> = {
  "1920": [1920, 1080],
  "2560": [2560, 1440],
  "3840": [3840, 2160],
};
const CUSTOM_MIN = 16;
const CUSTOM_MAX = 8000;
const STORE = "sidc_shot_opts";

export function loadShotOpts(): ShotOpts {
  try {
    const o = JSON.parse(localStorage.getItem(STORE) || "");
    if (o && typeof o === "object")
      return {
        res: o.res ?? "current",
        fmt: o.fmt ?? "png",
        customW: clampCustom(o.customW) ?? 1920,
        customH: clampCustom(o.customH) ?? 1080,
      };
  } catch {
    /* ignore */
  }
  return { res: "current", fmt: "png", customW: 1920, customH: 1080 };
}
function clampCustom(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(CUSTOM_MIN, Math.min(CUSTOM_MAX, n)));
}
function save(o: ShotOpts): void {
  try {
    localStorage.setItem(STORE, JSON.stringify(o));
  } catch {
    /* ignore */
  }
}

export function mimeExt(fmt: ShotFormat): { mime: string; ext: string; quality?: number } {
  if (fmt === "jpeg") return { mime: "image/jpeg", ext: "jpg", quality: 0.92 };
  if (fmt === "webp") return { mime: "image/webp", ext: "webp", quality: 0.92 };
  return { mime: "image/png", ext: "png" };
}

/** Caret-Button + Optionspanel, direkt hinter den Kamera-Button einsetzen. */
/** Optionen-Knopf + Panel. Mit `label` als beschrifteter Knopf (Band im Plan), sonst als kleiner Pfeil. */
export function shotOptsMarkup(label?: string): string {
  return `
    ${label
      ? `<button type="button" id="shotOpts" class="rb-big" title="${t("shot.options")}" aria-haspopup="true">${icon("settings", 22)}<span>${label}</span></button>`
      : `<button id="shotOpts" class="shot-caret" title="${t("shot.options")}" aria-haspopup="true">▾</button>`}
    <div id="shotOptsPanel" class="shot-opts" hidden>
      <label>${t("shot.resolution")}
        <select data-so="res">
          <option value="current">${t("shot.current")}</option>
          <option value="1920">1920 × 1080</option>
          <option value="2560">2560 × 1440</option>
          <option value="3840">3840 × 2160</option>
          <option value="custom">${t("shot.custom")}</option>
        </select></label>
      <div class="shot-custom" data-so-custom hidden>
        <label>${t("shot.customW")}
          <input type="number" data-so="customW" min="${CUSTOM_MIN}" max="${CUSTOM_MAX}" step="1" />
        </label>
        <label>${t("shot.customH")}
          <input type="number" data-so="customH" min="${CUSTOM_MIN}" max="${CUSTOM_MAX}" step="1" />
        </label>
      </div>
      <label>${t("shot.format")}
        <select data-so="fmt">
          <option value="png">PNG</option>
          <option value="jpeg">JPEG</option>
          <option value="webp">WebP</option>
        </select></label>
    </div>`;
}

/** Verdrahtet Panel + Persistenz. Gibt einen Getter für die aktuellen Optionen zurück. */
export function wireShotOpts(root: HTMLElement, signal?: AbortSignal): () => ShotOpts {
  const caret = root.querySelector<HTMLButtonElement>("#shotOpts")!;
  const panel = root.querySelector<HTMLElement>("#shotOptsPanel")!;
  const resSel = panel.querySelector<HTMLSelectElement>('[data-so="res"]')!;
  const fmtSel = panel.querySelector<HTMLSelectElement>('[data-so="fmt"]')!;
  const customRow = panel.querySelector<HTMLElement>("[data-so-custom]")!;
  const wIn = panel.querySelector<HTMLInputElement>('[data-so="customW"]')!;
  const hIn = panel.querySelector<HTMLInputElement>('[data-so="customH"]')!;
  const cur = loadShotOpts();
  resSel.value = cur.res;
  fmtSel.value = cur.fmt;
  wIn.value = String(cur.customW);
  hIn.value = String(cur.customH);
  customRow.hidden = resSel.value !== "custom";

  caret.addEventListener("click", (e) => {
    e.stopPropagation();
    panel.hidden = !panel.hidden;
    const ribbon = caret.closest<HTMLElement>(".plan-topbar");
    if (!panel.hidden && ribbon) {
      const zoom = Number.parseFloat(getComputedStyle(ribbon).getPropertyValue("zoom")) || 1;
      const { left, bottom } = caret.getBoundingClientRect();
      const maxLeft = document.documentElement.clientWidth - panel.getBoundingClientRect().width - 8;
      panel.style.top = `${(bottom + 4) / zoom}px`;
      panel.style.left = `${Math.max(8, Math.min(left, maxLeft)) / zoom}px`;
    }
  });
  document.addEventListener("click", (e) => {
    if (!panel.hidden && !panel.contains(e.target as Node) && e.target !== caret) panel.hidden = true;
  }, { signal });
  const current = (): ShotOpts => ({
    res: resSel.value as ShotRes,
    fmt: fmtSel.value as ShotFormat,
    customW: clampCustom(wIn.value) ?? 1920,
    customH: clampCustom(hIn.value) ?? 1080,
  });
  const persist = () => save(current());
  resSel.addEventListener("change", () => {
    customRow.hidden = resSel.value !== "custom";
    persist();
  });
  fmtSel.addEventListener("change", persist);
  wIn.addEventListener("change", persist);
  hIn.addEventListener("change", persist);

  return current;
}

/**
 * Rendert die Karte in eine 2D-Canvas. Bei fester Auflösung wird der
 * Karten-Container kurz auf Zielgröße gesetzt (offscreen), gerendert und
 * danach zurückgestellt. Die Canvas hat das Zielpixelmaß.
 */
export async function renderMapCanvas(map: MlMap, opts: ShotOpts): Promise<HTMLCanvasElement> {
  const idle = () =>
    new Promise<void>((r) => {
      if (map.loaded() && !map.isMoving()) return r();
      map.once("idle", () => r());
      map.triggerRepaint();
    });

  const container = map.getContainer();
  const dpr = window.devicePixelRatio || 1;

  let restore: (() => void) | null = null;
  if (opts.res !== "current") {
    const [tw, th] = opts.res === "custom" ? [opts.customW, opts.customH] : RES_PX[opts.res];
    const prev = container.style.cssText;
    const view = { center: map.getCenter(), zoom: map.getZoom() }; // das große Format kann den Zoom anheben (Kartengrenzen)
    Object.assign(container.style, {
      position: "fixed",
      left: "-99999px",
      top: "0",
      width: `${Math.round(tw / dpr)}px`,
      height: `${Math.round(th / dpr)}px`,
      zIndex: "-1",
    });
    map.resize();
    restore = () => {
      container.style.cssText = prev;
      map.resize();
      map.jumpTo(view);
    };
  }

  try {
    await idle();
    map.redraw();
    const mc = map.getCanvas();
    const out = document.createElement("canvas");
    out.width = mc.width;
    out.height = mc.height;
    out.getContext("2d")!.drawImage(mc, 0, 0);
    return out;
  } finally {
    restore?.();
  }
}
