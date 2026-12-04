// Öffentliche Nur-Lese-Ansicht: fast der volle Plan (Karte, Phasen/Zeitstrahl,
// Ebenen, 2D/3D + Würfel, Screenshot, Präsentation, Dark/Hell, eigener
// Zeiger, lokale Icon-Skalierung) — nur ohne Bearbeiten.
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import { api } from "./api";
import { openPlanView } from "./plan";
import { PlanSocket } from "./ws";
import { ensureMapIcon, mapIconId, markerLabelOffsets } from "./sidc/symbol";
import { isTextMarker, markerLabelCategory } from "./sidc/sidc";
import { getLang, t } from "./i18n";
import { addEnfusionLayers, ENFUSION_MAPLIBRE_IDS, type EnfusionKey } from "./enfusionLayers";
import { icon } from "./icons";
import { iconBtn, themeSwitch, wireThemeSwitch } from "./ui";
import { makeMovable } from "./movable";
import { registerViewPanel, wirePanelView } from "./plan/panelView";
import { wireColorBox } from "./plan/dots";
import { anchorToolPanel } from "./plan/toolPanels";
import { initPublicStrokeEdit } from "./publicStrokeEdit";
import { appendTipRows } from "./plan/tipRows";
import { loadPhaseLineStyle } from "./sidc/catalog";
import { lngLatToWorld } from "./sidc/sidc";
import { renderMarkdown } from "./md";
import { esc } from "./esc";
import { initNavCube } from "./navcube";
import { wireScaleBox } from "./scalebox";
import { mountScaleBar } from "./scalebar";
import { autoRangeFill } from "./rangeFill";
import { shotOptsMarkup, wireShotOpts, renderMapCanvas, mimeExt } from "./screenshot";
import { openLightbox } from "./lightbox";
import { rbBig, rbGroup, rbScrollButtons, rbTabs, wireRibbon, wireStripScroll } from "./ribbon";
import { lineDraftFC, parseNaive } from "./plan/geo";
import { AREA_CLOSE_PX } from "./plan/ctx";
import { defaultAreaFill } from "./plan/strokeArea";
import type { ImagePlacement, PlanImage as PubImage } from "./api";
import {
  addDotLayers,
  AREA_COLORS,
  areaCentroid,
  areaFeatures,
  areaLabelFeature,
  areaSizeText,
  DOT_KIND,
  dotFeature,
  ensureAreaLabelLayer,
  ensureAreaLayers,
  hatchId,
  normPattern,
  normStrength,
  NOT_DOT_FILTER,
  ringOf,
  setAreaData,
  setAreaLabels,
} from "./mapAreas";

/** Bereich eines Pins/Markers inkl. optionalem Stil */
interface PArea {
  pts: [number, number][];
  closed: boolean;
  color?: string;
  pattern?: string;
  strength?: number;
  width?: number;
  fill?: boolean;
}
interface M {
  id: string;
  world_x: number;
  world_y: number;
  sidc: string;
  unit_text: string;
  ai_text: string;
  icon_rotation: number;
  locked: boolean;
  channel?: string;
  phase_id?: string | null;
  extra_phase_ids?: string[];
  /** Bereich um den Marker */
  area?: PArea | null;
  scale?: number;
  tint?: string;
}
interface S {
  id: string;
  points: [number, number][];
  color: number;
  width: number;
  channel?: string;
  phase_id?: string | null;
  extra_phase_ids?: string[];
  // Benannte Fläche (geschlossene Linie): schraffiert gefüllt, Name/Symbol am Schwerpunkt
  closed?: boolean;
  name?: string;
  sidc?: string;
  fill?: boolean;
  fill_pattern?: string;
  fill_strength?: number;
  /** "dot" = einfacher Punkt (1 Punkt, width = Größe, name = Text) */
  kind?: string;
}
interface Ph {
  id: string;
  name: string;
  ordering: number;
  plane?: string;
  role?: string;
  parent_id?: string | null;
  start_at?: string | null;
  end_at?: string | null;
}
interface An {
  id: string;
  phase_id?: string | null;
  world_x: number;
  world_y: number;
  text: string;
  width: number;
  height?: number;
  scale_fixed?: boolean;
  ref_zoom?: number;
  area?: PArea | null;
}

// Strichfarbe: -1 ist Weiß aus der Linienpalette (nicht Gold), nur fehlende Werte fallen auf Gold zurück
function hex(p: number): string {
  return p === undefined || p === null ? "#ffd700" : "#" + (p & 0xffffff).toString(16).padStart(6, "0");
}

export async function renderPublicView(root: HTMLElement, token: string): Promise<void> {
  let snap: any;
  try {
    snap = await api.publicSnapshot(token);
  } catch {
    root.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert"><h1>${t("plan.linkInvalid")}</h1><p class="muted">${t("plan.linkInvalidHint")}</p><a href="#/">${t("plan.linkInvalidBack")}</a></main></div>`;
    return;
  }

  // Links mit Bearbeiten-Recht öffnen dieselbe Ansicht wie der Plan (alle Werkzeuge, Zeitstrahl, Dialoge)
  if (snap.rights?.edit) return openPlanView(root, token, null, { token, snap });

  const markers = new Map<string, M>(snap.markers.map((m: M) => [m.id, m]));
  const strokes = new Map<string, S>(snap.strokes.map((s: S) => [s.id, s]));
  const annots: An[] = snap.annotations ?? [];
  const phases: Ph[] = (snap.phases ?? []).slice().sort((a: Ph, b: Ph) => a.ordering - b.ordering);

  let currentPhaseId = "";
  let outOpacity = Number(localStorage.getItem("sidc_phaseopacity") ?? "20");
  if (!Number.isFinite(outOpacity)) outOpacity = 20;
  let personalScale = Number(localStorage.getItem("sidc_marker_scale") ?? "1");
  if (!Number.isFinite(personalScale) || personalScale <= 0) personalScale = 1;
  let showUnitAiLabels = localStorage.getItem("sidc_labels_on") !== "0";
  const unitAiOpacityExpr = (on: boolean): maplibregl.ExpressionSpecification =>
    on ? ["get", "opacity"] : ["*", ["get", "opacity"], ["match", ["get", "labelcat"], "default", 0, 1]];
  let is3D = false;
  const rights: { point: boolean; edit: boolean; move: boolean } = snap.rights ?? {
    point: true,
    edit: false,
    move: false,
  };
  type PMode = "pan" | "point" | "mmove" | "line" | "erase";
  let mode: PMode = "pan";

  const phaseOpacityOf = (pid: string | null | undefined): number => {
    if (pid == null || !currentPhaseId || pid === currentPhaseId) return 1;
    return Math.max(0, Math.min(100, outOpacity)) / 100;
  };
  const opacityOf = (o: { phase_id?: string | null; extra_phase_ids?: string[] }): number =>
    Math.max(phaseOpacityOf(o.phase_id), ...(o.extra_phase_ids ?? []).map((x) => phaseOpacityOf(x)));

  root.innerHTML = `
    <div class="topbar plan-topbar public-topbar ws-palette">
      <div class="pt-head">
        <a href="#/" class="pt-back" title="${t("nav.back")}" aria-label="${t("nav.back")}">${icon("back")}</a>
        <div class="pub-plan-identity">
          <strong class="pt-name">${esc(snap.plan.name)}</strong>
          <span class="badge" title="${t("tip.pub.badge")}">${t(rights.edit ? "plan.publicEdit" : rights.move ? "plan.publicMove" : "plan.public")}</span>
        </div>
        <span class="grow"></span>
        ${themeSwitch()}
      </div>
      ${rbTabs(["view", "output"])}
      <div class="rb-strip">
        <div class="pt-ribbon" id="rb-view" role="tabpanel" data-rb="view">
          ${rbGroup("rb.g.map",
            rbBig("layers", "3D", { id: "t3d", title: t("map.threeD"), pressed: false }) +
            rbBig("north", t("rb.north"), { id: "compass", cls: "compass", title: t("map.compass") }) +
            rbBig("textbox", t("pub.markerLabels"), { id: "lblToggle", title: t("map.labelsToggle"), pressed: showUnitAiLabels }))}
          ${phases.length ? rbGroup("rb.g.display",
            `<label class="rb-slider" title="${t("phase.outOpacityHint")}"><span>${t("phase.outOpacity")}</span>
              <span class="rb-slider-row"><input type="range" id="ph-op" min="0" max="100" step="5" value="${outOpacity}"><span id="ph-op-v"></span></span>
            </label>`) : ""}
          ${rbGroup("rb.g.panels",
            rbBig("pan", t("rb.vp.toolbar"), { id: "vp-toolbar", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
            rbBig("point", t("rb.vp.hud"), { id: "vp-hud", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
            rbBig("zoomIn", t("rb.vp.scale"), { id: "vp-scale", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
            rbBig("undo", t("rb.vp.reset"), { id: "vp-reset", title: t("rb.vp.resetHint") }))}
          ${rbGroup("rb.g.present", rbBig("present", t("rb.present"), { id: "present", title: t("present.start") }))}
        </div>
        <div class="pt-ribbon" id="rb-output" role="tabpanel" data-rb="output" hidden>
          ${rbGroup("rb.screenshot",
            rbBig("camera", t("rb.screenshot"), { id: "shot", title: t("map.screenshot") }) +
            `<div class="shot-wrap">${shotOptsMarkup(t("rb.shotOpts"))}</div>`)}
        </div>
        ${rbScrollButtons()}
      </div>
      <div class="pub-phase-bar" ${phases.length ? "" : "hidden"}>
        <span class="pub-phase-label" aria-hidden="true">${t("phase.heading")}</span>
        <div class="pub-phase-strip">
          <div class="pub-phase-list" role="group" aria-label="${t("phase.heading")}"></div>
          ${rbScrollButtons("pub.scrollPhasesLeft", "pub.scrollPhasesRight")}
        </div>
      </div>
    </div>
    <div id="map"></div>
    <div id="annots" class="annots"></div>
    <div id="plan-images" class="plan-images"></div>
    <div class="toolbar ws-palette" id="toolbar">
      ${iconBtn("pan", { id: "tool-pan", active: true, title: t("tool.move") })}
      ${rights.point ? iconBtn("point", { id: "tool-point", title: t("tool.point") }) : ""}
      ${rights.move || rights.edit ? iconBtn("markerMove", { id: "tool-mmove", title: t("tool.markermove") }) : ""}
      ${rights.edit ? iconBtn("line", { id: "tool-line", title: t("tool.line") }) : ""}
      ${rights.edit ? iconBtn("eraser", { id: "tool-erase", title: t("tool.erase") }) : ""}
      <span class="tb-sep"></span>
      ${iconBtn("layers", { id: "layersBtn", title: t("tool.layers") })}
    </div>
    ${rights.edit ? `<div class="line-style ws-palette" id="lineStyle" hidden>
      <div class="fav-head ls-head">${t("line.heading")}</div>
      <label>${t("line.color")}</label>
      <div id="lc" class="line-colors"></div>
      <label>${t("line.width")}</label>
      <div class="ls-range"><input type="range" id="lw" min="0" max="0" step="1" aria-label="${t("line.width")}" /><span id="lw-v"></span></div>
    </div>` : ""}
    <div class="hud ws-palette" id="hud"><div class="hud-vals"><span class="hud-k">X</span><span class="hud-v" data-hud="x">–</span><span class="hud-k">Y</span><span class="hud-v" data-hud="y">–</span></div></div>
    <button class="line-done ws-palette" id="lineDone" title="${t("line.finish")}" hidden>${icon("check", 18)}</button>
    <button class="line-done line-gear line-del ws-palette" id="strokeDel" title="${t("line.delete")}" hidden>${icon("trash", 16)}</button>
    <div class="mk-scale ws-palette" id="mkScale" role="group" aria-label="${t("scale.title")}">
      <div class="mk-scale-row" title="${t("marker.scaleLocal")}">
        ${icon("marker", 13)}
        <input type="range" id="mkScaleIn" min="25" max="300" step="5" value="${Math.round(personalScale * 100)}" aria-label="${t("marker.scaleLocal")}" />
        <span id="mkScaleV">${Math.round(personalScale * 100)}%</span>
      </div>
    </div>
    <div class="navcube" id="navcube" hidden></div>
    <div class="layers-panel ws-palette" id="layersPanel" hidden></div>`;

  wireThemeSwitch(root);

  autoRangeFill(root.querySelector<HTMLElement>("#layersPanel")!);
  const topbarEl = root.querySelector<HTMLElement>(".topbar")!;
  const stopRibbon = wireRibbon(topbarEl, "sidc_pub_rb");
  const syncTopbarH = () => {
    const height = topbarEl.getBoundingClientRect().height;
    root.style.setProperty("--topbar-h", `${height}px`);
    map.resize();
  };

  const map = new maplibregl.Map({
    container: "map",
    style: `/public/plans/${token}/style.json`,
    maxPitch: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    attributionControl: false,
    transformRequest: (url) =>
      url.startsWith("/") || url.startsWith(location.origin) ? { url, credentials: "include" } : { url },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
  mountScaleBar(map, map.getContainer()); // eigener Maßstab unten rechts (scalebar.ts)

  syncTopbarH();
  const ro = new ResizeObserver(syncTopbarH);
  ro.observe(topbarEl);
  window.addEventListener("resize", syncTopbarH);

  const applyCameraBounds = () => {
    const src = (map.getStyle()?.sources ?? {}) as Record<string, { bounds?: number[] }>;
    const b = src.sat?.bounds ?? src.grid?.bounds;
    if (!b || b.length !== 4) return;
    const padX = (b[2] - b[0]) * 0.12;
    const padY = (b[3] - b[1]) * 0.12;
    map.setMaxBounds([[b[0] - padX, b[1] - padY], [b[2] + padX, b[3] + padY]]);
    const cam = map.cameraForBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 20 });
    if (cam?.zoom) map.setMinZoom(Math.max(0, cam.zoom - 0.5));
  };
  map.on("load", applyCameraBounds);
  map.on("style.load", applyCameraBounds);

  // ── Marker / Linien ───────────────────────────────────────────────────
  const loaded = new Set<string>();
  const missingIcons = new Set<string>();
  const iconIdOf = (m: M): string => mapIconId(m.sidc, isTextMarker(m.sidc) ? "" : m.tint || "");
  const ensureIcon = async (m: M) => {
    if (isTextMarker(m.sidc)) return;
    const id = iconIdOf(m);
    if (loaded.has(id)) return;
    loaded.add(id);
    if (!(await ensureMapIcon(map, m.sidc, m.tint || ""))) missingIcons.add(id);
  };
  // Flächen mit SIDC-Symbol: normales Marker-Symbol am Schwerpunkt (Einheitstext = Name, Zusatztext = ai_text)
  const areaMarkers = (): (M & { _op: number })[] =>
    [...strokes.values()].flatMap((s) => {
      const op = opacityOf(s);
      const c = isArea(s) && s.sidc ? areaCentroid(s.points as [number, number][], true) : null;
      if (!c || op <= 0.001) return [];
      return [
        { id: `area:${s.id}`, world_x: c[0], world_y: c[1], sidc: s.sidc, unit_text: s.name || "", ai_text: (s as { ai_text?: string }).ai_text || "", _op: op } as unknown as M & { _op: number },
      ];
    });
  const mFC = (): GeoJSON.FeatureCollection => ({
    type: "FeatureCollection",
    features: [...markers.values(), ...areaMarkers()].map((m) => {
      const scale = Math.max(0.25, Math.min(3, m.scale ?? 1)) * personalScale;
      const labelOff = markerLabelOffsets(m.sidc, 0.8 * scale);
      return {
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [m.world_x, m.world_y] },
        properties: {
          id: m.id,
          sidc: m.sidc,
          icon: iconIdOf(m),
          istext: isTextMarker(m.sidc),
          tcolor: isTextMarker(m.sidc) ? m.tint || "" : "",
          labelcat: markerLabelCategory(m.sidc),
          label: isTextMarker(m.sidc) ? m.unit_text || "Text" : m.unit_text || "",
          ai: m.ai_text || "",
          unitOff: labelOff.unit,
          aiOff: labelOff.ai,
          rot: m.icon_rotation || 0,
          dot: missingIcons.has(iconIdOf(m)) && !isTextMarker(m.sidc),
          opacity: "_op" in m ? (m as { _op: number })._op : opacityOf(m),
          scale,
        },
      };
    }),
  });
  const sFC = (): GeoJSON.FeatureCollection => ({
    type: "FeatureCollection",
    features: [...strokes.values()].map(
      (s): GeoJSON.Feature =>
        // Punkt (Punkt-Werkzeug): Kreis + Text über eigene Layer (s-dots)
        s.kind === DOT_KIND
          ? dotFeature(s.id, s.points[0] ?? [0, 0], hex(s.color), s.width, s.name || "", opacityOf(s))
          : {
              type: "Feature",
              geometry: { type: "LineString", coordinates: isArea(s) ? ringOf(s.points) : s.points },
              properties: {
                id: s.id,
                color: hex(s.color),
                width: s.width > 0 ? s.width : 2,
                opacity: opacityOf(s),
              },
            },
    ),
  });

  // ── Flächen: Bereiche von Notizen + geschlossene Linien (benannte Flächen) ──
  // Notiz-Bereiche wie im Editor: Schraffur 25 %, Außenlinie 50 %, pink = Missionsbau-Layer, gelb sonst;
  // offene Bereiche nur als Linie. Geschlossene Strokes: Schraffur in Stroke-Farbe (Außenlinie = Stroke selbst).
  const isArea = (s: S): boolean => s.kind !== DOT_KIND && s.closed === true && (s.points?.length ?? 0) >= 3;
  const isNotesPhase = (pid: string | null | undefined): boolean =>
    !!pid && phases.some((p) => p.id === pid && p.role === "notes");
  const areaFC = (): GeoJSON.Feature[] => {
    const out: GeoJSON.Feature[] = [];
    for (const a of annots) {
      const ar = a.area;
      if (!ar || !Array.isArray(ar.pts) || ar.pts.length < 2) continue;
      const op = phaseOpacityOf(a.phase_id);
      if (op <= 0.001) continue;
      const color = ar.color || (a as { color?: string }).color || (isNotesPhase(a.phase_id) ? AREA_COLORS.mb : AREA_COLORS.all);
      const pk = normPattern(ar.pattern);
      out.push(
        ...areaFeatures(ar.pts, !!ar.closed, {
          aid: a.id,
          color,
          pat: hatchId(color, pk),
          pk,
          fo: normStrength(ar.strength ?? 25) / 100,
          op,
          fill: ar.fill !== false,
          ...(ar.width ? { width: ar.width } : {}),
        }),
      );
    }
    // Bereiche um Marker (gleiche Optik wie bei Notizen; Stil aus dem Bereich)
    for (const m of markers.values()) {
      const ar = m.area;
      if (!ar || !Array.isArray(ar.pts) || ar.pts.length < 2) continue;
      const op = opacityOf(m);
      if (op <= 0.001) continue;
      const color = ar.color || AREA_COLORS.marker;
      const pk = normPattern(ar.pattern);
      out.push(
        ...areaFeatures(ar.pts, !!ar.closed, {
          mid: m.id,
          color,
          pat: hatchId(color, pk),
          pk,
          fo: normStrength(ar.strength ?? 25) / 100,
          op,
          fill: ar.fill !== false,
          lo: 1, // wie eine normale Linie: deckend, Standardstärke 5 (Farbkatalog)
          width: ar.width || 5,
        }),
      );
    }
    for (const s of strokes.values()) {
      if (!isArea(s) || s.fill === false) continue;
      const op = opacityOf(s);
      if (op <= 0.001) continue;
      const color = hex(s.color);
      const pk = normPattern(s.fill_pattern);
      out.push(
        ...areaFeatures(s.points, true, { sid: s.id, color, pat: hatchId(color, pk), pk, fo: normStrength(s.fill_strength) / 100, op }).filter(
          (f) => f.geometry.type === "Polygon",
        ),
      );
    }
    return out;
  };
  // Name + SIDC-Symbol + Größe am Schwerpunkt (gemeinsame Optik mit dem Plan-Editor, siehe mapAreas.ts)
  const areaLabelFC = (): GeoJSON.Feature[] =>
    [...strokes.values()]
      .filter((s) => isArea(s) && opacityOf(s) > 0.001)
      .flatMap((s) => {
        const f = areaLabelFeature(
          map,
          { id: s.id, pts: s.points, name: s.sidc ? "" : s.name || "", sidc: "", symbolAsMarker: !!s.sidc, color: hex(s.color), opacity: opacityOf(s), scale: personalScale },
          snap.map_meta?.calibration ?? null,
        );
        return f ? [f] : [];
      });
  const refreshAreas = () => {
    if (!map.getSource("areas")) return;
    setAreaData(map, "areas", areaFC());
    setAreaLabels(map, "area-labels", areaLabelFC());
  };

  // ── Ebenen-Panel ──────────────────────────────────────────────────────
  const baseVisible: Record<string, boolean> = {
    sat: true, grid: true, contours: true, peaks: true,
    buildings: false, roads: false, water: false, powerlines: false, trees: false,
  };
  const overlay: Record<string, string[]> = {
    contours: ["contours-line", "contours-label"], peaks: ["peaks-sym"], ...ENFUSION_MAPLIBRE_IDS,
  };
  let enfusionPresent: EnfusionKey[] = [];
  let hasContours = false;
  let hasPeaks = false;
  const layersPanel = root.querySelector<HTMLDivElement>("#layersPanel")!;
  const layersBtn = root.querySelector<HTMLButtonElement>("#layersBtn")!;
  const mvLayers = makeMovable(layersPanel, { plan: token, key: "layers", pinnable: true });
  const buildLayers = () => {
    const rows: string[] = [`<div class="fav-head">${t("layers.heading")}</div>`];
    const ents: [string, string][] = [];
    for (const ly of ["sat", "grid"]) if (map.getLayer(ly)) ents.push([ly, t(`layers.${ly}`)]);
    if (hasContours) ents.push(["contours", t("layers.contours")]);
    if (hasPeaks) ents.push(["peaks", t("layers.peaks")]);
    for (const k of enfusionPresent) ents.push([k, t(`layers.${k}`)]);
    for (const [name, label] of ents)
      rows.push(
        `<div class="layer-row"><label${name === "sat" || name === "grid" ? ` title="${t("tip.layers." + name)}"` : ""}><input type="checkbox" class="sw" role="switch" data-base="${name}" ${
          baseVisible[name] !== false ? "checked" : ""
        }/> ${label}</label></div>`,
      );
    layersPanel.innerHTML = rows.join("");
    layersPanel.querySelectorAll<HTMLInputElement>("[data-base]").forEach((cb) =>
      cb.addEventListener("change", () => {
        const name = cb.dataset.base!;
        baseVisible[name] = cb.checked;
        for (const id of overlay[name] ?? [name])
          if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", cb.checked ? "visible" : "none");
      }),
    );
  };
  layersBtn.addEventListener("click", () => {
    layersPanel.hidden = !layersPanel.hidden;
    if (!layersPanel.hidden) {
      if (!mvLayers.hasPos())
        layersPanel.style.top = `${(parseInt(getComputedStyle(root).getPropertyValue("--topbar-h")) || 48) + 6}px`;
      buildLayers();
      mvLayers.bringIntoView();
    }
  });

  async function loadExtras(): Promise<void> {
    try {
      const r = await fetch(`/public/plans/${token}/locations.json`, { credentials: "include" });
      if (r.ok) {
        const doc = await r.json();
        let lang = navigator.language.slice(0, 2);
        lang = doc.langs.find((l: string) => l.startsWith(lang)) ?? (doc.langs.includes("en_us") ? "en_us" : doc.langs[0]);
        const fc: GeoJSON.FeatureCollection = {
          type: "FeatureCollection",
          features: doc.groups.flatMap((g: any) =>
            g.items.map((it: any) => ({
              type: "Feature" as const,
              geometry: { type: "Point" as const, coordinates: [it.lon, it.lat] },
              properties: {
                label: it.names[lang] || it.names.en_us || "",
                color: `rgb(${Math.round(it.color[0] * 255)},${Math.round(it.color[1] * 255)},${Math.round(it.color[2] * 255)})`,
                size: 11 + (it.size - 0.75) * 6,
              },
            })),
          ),
        };
        map.addSource("locations", { type: "geojson", data: fc });
        map.addLayer({
          id: "locations-dots",
          type: "circle",
          source: "locations",
          paint: { "circle-radius": 3, "circle-color": ["get", "color"], "circle-stroke-color": "#000", "circle-stroke-width": 1 },
        });
        map.addLayer({
          id: "locations-labels",
          type: "symbol",
          source: "locations",
          layout: {
            "text-field": ["get", "label"],
            "text-size": ["get", "size"],
            "text-anchor": "top",
            "text-offset": [0, 0.5],
            "text-optional": true,
          },
          paint: { "text-color": ["get", "color"], "text-halo-color": "#000", "text-halo-width": 1.6 },
        });
      }
    } catch {
      /* keine Locations */
    }
    enfusionPresent = await addEnfusionLayers(map, (k) => `/public/plans/${token}/${k}.geojson`);
    for (const [layer, srcName] of [
      ["contours", "contours"],
      ["peaks", "peaks"],
    ] as const) {
      try {
        const r = await fetch(`/public/plans/${token}/${layer}.geojson`, { credentials: "include" });
        if (!r.ok) continue;
        map.addSource(srcName, { type: "geojson", data: await r.json() });
        if (layer === "contours") {
          map.addLayer({
            id: "contours-line",
            type: "line",
            source: "contours",
            layout: { visibility: "visible", "line-join": "round" },
            paint: { "line-color": "#8a6d3b", "line-opacity": ["case", ["get", "bold"], 0.75, 0.45], "line-width": ["case", ["get", "bold"], 1.4, 0.6] },
          });
          map.addLayer({
            id: "contours-label",
            type: "symbol",
            source: "contours",
            filter: ["==", ["get", "bold"], true],
            minzoom: 13,
            layout: { visibility: "visible", "symbol-placement": "line", "text-field": ["concat", ["to-string", ["get", "elev"]], " m"], "text-size": 10 },
            paint: { "text-color": "#fff", "text-halo-color": "#000", "text-halo-width": 2 },
          });
          hasContours = true;
        } else {
          map.addLayer({
            id: "peaks-sym",
            type: "symbol",
            source: "peaks",
            layout: {
              visibility: "visible",
              "text-field": ["concat", "▲ ", ["to-string", ["get", "elev"]], " m"],
              "text-size": 12,
              "text-anchor": "top",
              "text-offset": [0, 0.4],
              "text-optional": true,
            },
            paint: { "text-color": "#fff", "text-halo-color": "#000", "text-halo-width": 2 },
          });
          hasPeaks = true;
        }
      } catch {
        /* egal */
      }
    }
  }

  // ── Annotationen (nur Ansicht) ────────────────────────────────────────
  const annotsEl = root.querySelector<HTMLDivElement>("#annots")!;
  let annotRef = 0;
  const annotScale = (a: An): number => {
    if (!a.scale_fixed) return 1;
    const ref = a.ref_zoom && a.ref_zoom > 0 ? a.ref_zoom : annotRef;
    if (!ref) return 1;
    return Math.max(0.3, Math.min(3, 2 ** (map.getZoom() - ref)));
  };
  const wireNoteRefs = (container: HTMLElement) => {
    container.querySelectorAll<HTMLElement>(".note-img-ref").forEach((el) => {
      const id = el.dataset.img ?? "";
      const img = images.find((x) => x.id === id);
      if (img) el.textContent = "🖼︎ " + (img.caption || img.filename);
      el.addEventListener("click", (e) => {
        e.preventDefault();
        openLightbox([{ url: api.publicImageUrl(token, id), caption: img?.caption || img?.filename || "", note: img?.note }]);
      });
    });
  };
  const renderAnnots = () => {
    if (!annotRef) annotRef = map.getZoom();
    annotsEl.innerHTML = annots
      .map(
        (a) =>
          `<div class="annot" data-aid="${a.id}" style="width:${a.width}px;${a.height ? `height:${a.height}px;` : ""}opacity:${phaseOpacityOf(a.phase_id)}">` +
          `<div class="annot-body">${renderMarkdown(a.text || "")}</div>` +
          // Größe des Bereichs (Fläche bzw. Länge einer offenen Linie) klein unter der Notiz
          (a.area && Array.isArray(a.area.pts) && a.area.pts.length >= 2
            ? `<div class="annot-area-size">${esc(areaSizeText(a.area.pts, !!a.area.closed, snap.map_meta?.calibration ?? null))}</div>`
            : "") +
          `</div>`,
      )
      .join("");
    wireNoteRefs(annotsEl);
    positionAnnots();
    refreshAreas(); // Notiz-Bereiche folgen den Notizen (Phase/Deckkraft, Live-Änderungen)
  };
  const positionAnnots = () => {
    for (const el of Array.from(annotsEl.children) as HTMLElement[]) {
      const a = annots.find((x) => x.id === el.dataset.aid);
      if (!a) continue;
      const p = map.project([a.world_x, a.world_y]);
      el.style.transform = `translate(${p.x}px, ${p.y}px) scale(${annotScale(a)})`;
    }
  };
  map.on("move", positionAnnots);

  // ── Bilder (nur Lesen) ───────────────────────────────────────────────
  const images: PubImage[] = snap.images ?? [];
  const placements: ImagePlacement[] = snap.image_placements ?? [];
  const imagesEl = root.querySelector<HTMLDivElement>("#plan-images")!;
  const renderMapImages = () => {
    imagesEl.innerHTML = placements
      .filter((p) => opacityOf(p) > 0.001 && images.some((i) => i.id === p.image_id))
      .map((p) => {
        const i = images.find((x) => x.id === p.image_id)!;
        return (
          `<div class="pimg" data-pid="${p.id}" style="width:${p.map_width}px;opacity:${opacityOf(p)}">` +
          `<img src="${api.publicImageUrl(token, i.id)}" alt="" draggable="false" /></div>`
        );
      })
      .join("");
    positionImages();
  };
  const positionImages = () => {
    for (const el of Array.from(imagesEl.children) as HTMLElement[]) {
      const p = placements.find((x) => x.id === el.dataset.pid);
      if (!p) continue;
      const pp = map.project([p.world_x, p.world_y]);
      el.style.transform = `translate(${pp.x}px, ${pp.y}px)`;
    }
  };
  imagesEl.addEventListener("dblclick", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(".pimg");
    const p = el && placements.find((x) => x.id === el.dataset.pid);
    const i = p && images.find((x) => x.id === p.image_id);
    if (i) openLightbox([{ url: api.publicImageUrl(token, i.id), caption: i.caption || i.filename, note: i.note }]);
  });
  map.on("move", positionImages);

  // ── Peers / eigener Zeiger ────────────────────────────────────────────
  const peers = new Map<string, { name: string; lng: number; lat: number; ts: number }>();
  const myUid = "me-" + Math.random().toString(36).slice(2, 8);
  const peerFC = (): GeoJSON.FeatureCollection => ({
    type: "FeatureCollection",
    features: [...peers.values()]
      .filter((p) => Date.now() - p.ts < 5000)
      .map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.lng, p.lat] },
        properties: { name: p.name },
      })),
  });
  const refreshPeers = () => (map.getSource("peers") as GeoJSONSource)?.setData(peerFC());

  // Bestehende Linien/Flächen/Punkte bearbeiten und löschen (mit Zeichenrecht), wie im Plan
  const strokeEdit = rights.edit
    ? initPublicStrokeEdit({
        map,
        root,
        strokes: strokes as unknown as Map<string, import("./publicStrokeEdit").PubStroke>,
        phases,
        send: (m) => ws.send(m),
        canSelect: () => mode === "pan" || mode === "mmove" || (mode === "line" && !linePts.length),
        colors: () => styleColors,
        widths: () => styleWidths,
        redraw: () => {
          (map.getSource("s") as GeoJSONSource | undefined)?.setData(sFC());
          refreshAreas();
        },
      })
    : null;

  map.on("load", async () => {
    await Promise.all([...markers.values()].map(ensureIcon));
    void loadExtras();
    if (map.getSource("terrain-dem")) {
      /* Start in 2D: kein Terrain-Mesh */
    }

    ensureAreaLayers(map, "areas");
    map.addSource("s", { type: "geojson", data: sFC() });
    map.addLayer({
      id: "s",
      type: "line",
      source: "s",
      filter: NOT_DOT_FILTER as maplibregl.FilterSpecification, // Punkte haben eigene Layer
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["get", "width"],
        "line-opacity": ["coalesce", ["get", "opacity"], 1],
      },
      layout: { "line-cap": "round", "line-join": "round" },
    });
    // Einfache Punkte (Punkt-Werkzeug): Kreis + Text wie im Editor (unter den Markern)
    addDotLayers(map, "s", "s-dots");
    strokeEdit?.addLayers();

    map.addSource("linedraft", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "linedraft",
      type: "line",
      source: "linedraft",
      paint: { "line-color": "#4c8dff", "line-width": 2, "line-dasharray": [2, 1] },
    });
    map.addLayer({
      id: "linedraft-pts",
      type: "circle",
      source: "linedraft",
      filter: ["==", ["geometry-type"], "Point"],
      // Startpunkt grün und größer, sobald ein Klick die Linie zur Fläche schließen würde (wie im Plan)
      paint: {
        "circle-radius": ["case", ["get", "hot"], 9, ["get", "first"], 5.5, 4],
        "circle-color": ["case", ["get", "hot"], "#3ddc84", "#4c8dff"],
        "circle-stroke-color": "#fff",
        "circle-stroke-width": ["case", ["get", "hot"], 2, 1],
      },
    });

    map.addSource("peers", { type: "geojson", data: peerFC() });
    map.addLayer({
      id: "peers",
      type: "circle",
      source: "peers",
      paint: { "circle-radius": 6, "circle-color": "#ff5bd0", "circle-stroke-color": "#fff", "circle-stroke-width": 2 },
    });
    map.addLayer({
      id: "peers-label",
      type: "symbol",
      source: "peers",
      layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.2] },
      paint: { "text-color": "#ff9be4", "text-halo-color": "#000", "text-halo-width": 1 },
    });

    map.addSource("m", { type: "geojson", data: mFC() });
    map.addLayer({
      id: "m-dot",
      type: "circle",
      source: "m",
      filter: ["==", ["get", "dot"], true],
      paint: {
        "circle-radius": 5,
        "circle-color": "#4c8dff",
        "circle-stroke-color": "#fff",
        "circle-stroke-width": 1.5,
        "circle-opacity": ["get", "opacity"],
      },
    });
    map.addLayer({
      id: "m",
      type: "symbol",
      source: "m",
      filter: ["!=", ["get", "istext"], true],
      layout: {
        "icon-image": ["get", "icon"],
        "icon-size": ["*", 0.8, ["coalesce", ["get", "scale"], 1]],
        "icon-rotate": ["get", "rot"],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true, // Icon soll die danebensitzenden Text-Layer nie blockieren
      },
      paint: {
        "icon-opacity": ["get", "opacity"],
      },
    });
    // Einheitstext/Zusatztext-Positionen je Marker-Kategorie — siehe plan.ts.
    const UNIT_TEXT_ANCHOR: maplibregl.ExpressionSpecification = [
      "match", ["get", "labelcat"],
      "line", "bottom",
      "cm", "left",
      "text", "center",
      "right",
    ];
    // Offset kommt aus der tatsächlichen Icon-Größe (unitOff/aiOff in mFC(),
    // via markerLabelOffsets) — siehe plan.ts.
    const UNIT_TEXT_OFFSET: maplibregl.ExpressionSpecification = ["get", "unitOff"];
    const AI_TEXT_ANCHOR: maplibregl.ExpressionSpecification = [
      "match", ["get", "labelcat"],
      "line", "top",
      "cm", "bottom",
      "text", "top",
      "left",
    ];
    const AI_TEXT_OFFSET: maplibregl.ExpressionSpecification = ["get", "aiOff"];
    const UNIT_TEXT_JUSTIFY: maplibregl.ExpressionSpecification = [
      "match", ["get", "labelcat"],
      "line", "center",
      "text", "center",
      "cm", "left",
      "right",
    ];
    const AI_TEXT_JUSTIFY: maplibregl.ExpressionSpecification = [
      "match", ["get", "labelcat"],
      "line", "center",
      "cm", "center",
      "text", "center",
      "left",
    ];
    map.addLayer({
      id: "m-unittext",
      type: "symbol",
      source: "m",
      layout: {
        "text-field": ["get", "label"],
        "text-size": 11,
        "text-anchor": UNIT_TEXT_ANCHOR,
        "text-offset": UNIT_TEXT_OFFSET,
        "text-justify": UNIT_TEXT_JUSTIFY,
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": ["case", ["!=", ["get", "tcolor"], ""], ["get", "tcolor"], "#e6e9ee"],
        "text-halo-color": "#000",
        "text-halo-width": 1.4,
        "text-opacity": unitAiOpacityExpr(showUnitAiLabels),
      },
    });
    map.addLayer({
      id: "m-aitext",
      type: "symbol",
      source: "m",
      layout: {
        "text-field": ["get", "ai"],
        "text-size": 11,
        "text-anchor": AI_TEXT_ANCHOR,
        "text-offset": AI_TEXT_OFFSET,
        "text-justify": AI_TEXT_JUSTIFY,
        "text-allow-overlap": true,
      },
      paint: {
        "text-color": "#e6e9ee",
        "text-halo-color": "#000",
        "text-halo-width": 1.4,
        "text-opacity": unitAiOpacityExpr(showUnitAiLabels),
      },
    });
    // Name + SIDC-Symbol benannter Flächen am Schwerpunkt
    ensureAreaLabelLayer(map, "area-labels");
    refreshAreas();
    renderAnnots();
    renderMapImages();
  });

  const refreshM = async () => {
    await Promise.all([...markers.values(), ...areaMarkers()].map(ensureIcon));
    (map.getSource("m") as GeoJSONSource)?.setData(mFC());
    refreshAreas(); // Bereiche um Marker folgen den Markern (Phase, Live-Änderungen, Verschieben)
  };
  const refreshS = () => {
    (map.getSource("s") as GeoJSONSource)?.setData(sFC());
    refreshAreas();
    strokeEdit?.refresh();
    void refreshM(); // Flächen-Symbole sind Marker-Features
  };
  const refreshAll = () => {
    void refreshM();
    refreshS();
    renderAnnots();
    renderMapImages();
  };

  // ── Icon-Skalierung ──────────────────────────────────────────────────
  {
    const si = root.querySelector<HTMLInputElement>("#mkScaleIn")!;
    const sv = root.querySelector<HTMLSpanElement>("#mkScaleV")!;
    si.addEventListener("input", () => {
      personalScale = Number(si.value) / 100 || 1;
      sv.textContent = `${si.value}%`;
      try {
        localStorage.setItem("sidc_marker_scale", String(personalScale));
      } catch {
        /* ignore */
      }
      void refreshM();
      refreshAreas();
    });
    const mkScaleEl = root.querySelector<HTMLDivElement>("#mkScale")!;
    registerViewPanel(
      "scale",
      mkScaleEl,
      makeMovable(mkScaleEl, {
        plan: token,
        key: "mkscale",
        docks: { bottomLeft: { left: 48, bottom: 36 }, topLeft: { left: 48, top: 28 } },
        defaultDock: "bottomLeft",
        dockStack: 1,
      }),
    );
    // Koordinaten wie im Plan (ohne Höhe)
    const hudEl = root.querySelector<HTMLDivElement>("#hud")!;
    registerViewPanel(
      "hud",
      hudEl,
      makeMovable(hudEl, {
        plan: token,
        key: "hud",
        docks: { bottom: 36, top: 28, bottomLeft: { left: 48, bottom: 36 }, topLeft: { left: 48, top: 28 } },
        defaultDock: "bottom",
        dockStack: 0,
        topExclusive: true,
      }),
    );
    const hx = hudEl.querySelector<HTMLElement>('[data-hud="x"]')!;
    const hy = hudEl.querySelector<HTMLElement>('[data-hud="y"]')!;
    map.on("mousemove", (e) => {
      const [wx, wy] = lngLatToWorld(snap.map_meta?.calibration ?? null, e.lngLat.lng, e.lngLat.lat);
      hx.textContent = wx.toFixed(0);
      hy.textContent = wy.toFixed(0);
    });
  }

  // ── Zeitstrahl (nur Ansicht) ─────────────────────────────────────────
  const phaseStrip = root.querySelector<HTMLElement>(".pub-phase-strip")!;
  const phaseList = phaseStrip.querySelector<HTMLElement>(".pub-phase-list")!;
  const phaseTime = new Intl.DateTimeFormat(getLang(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const fmtTime = (raw?: string | null) => {
    const date = raw ? parseNaive(raw) : null;
    return date && Number.isFinite(date.getTime()) ? phaseTime.format(date) : "";
  };
  if (phases.length) {
    phaseList.innerHTML = `<button type="button" class="pub-phase" data-ph="" title="${t("tip.pub.global")}">${t("pub.allPhases")}</button>` +
      phases.map((phase) => {
        const time = [fmtTime(phase.start_at), fmtTime(phase.end_at)].filter(Boolean).join("–");
        const builder = phase.plane === "builder";
        return `<button type="button" class="pub-phase${builder ? " pub-phase-builder" : ""}" data-ph="${esc(phase.id)}"
          title="${esc([phase.name, builder ? t("mb.builder") : "", time].filter(Boolean).join(" · "))}">
          ${builder ? icon("layers", 14) : ""}<span class="pub-phase-name">${esc(phase.name)}</span>
          ${time ? `<span class="pub-phase-time">${esc(time)}</span>` : ""}</button>`;
      }).join("");
  }
  const phaseButtons = [...phaseList.querySelectorAll<HTMLButtonElement>("[data-ph]")];
  const updatePhaseSelection = () => {
    phaseList.classList.toggle("has-selection", !!currentPhaseId);
    phaseButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.ph === currentPhaseId)));
  };
  phaseButtons.forEach((button) => button.addEventListener("click", () => {
    currentPhaseId = button.dataset.ph!;
    updatePhaseSelection();
    refreshAll();
  }));
  updatePhaseSelection();
  const phaseScroll = wireStripScroll(phaseStrip, [phaseList]);
  const opacityInput = root.querySelector<HTMLInputElement>("#ph-op");
  if (opacityInput) {
    const output = root.querySelector<HTMLElement>("#ph-op-v")!;
    const syncOpacity = () => {
      outOpacity = opacityInput.valueAsNumber;
      const percent = `${outOpacity}%`;
      output.textContent = percent;
      opacityInput.style.setProperty("--rb-fill", percent);
      phaseList.style.setProperty("--tl-foreign-opacity", percent);
    };
    syncOpacity();
    opacityInput.addEventListener("input", () => {
      syncOpacity();
      localStorage.setItem("sidc_phaseopacity", String(outOpacity));
      refreshAll();
    });
  }

  // ── 2D/3D + Navigations-Würfel ──────────────────────────────────────
  const navcube = root.querySelector<HTMLDivElement>("#navcube")!;
  wireScaleBox(root);
  initNavCube(map, navcube);
  navcube.hidden = false;
  const view3D = root.querySelector<HTMLButtonElement>("#t3d")!;
  view3D.addEventListener("click", () => {
    is3D = !is3D;
    view3D.setAttribute("aria-pressed", String(is3D));
    const hasDem = !!map.getSource("terrain-dem");
    if (is3D) {
      if (hasDem) map.setTerrain({ source: "terrain-dem", exaggeration: 1.5 });
      map.setMaxPitch(85);
      map.easeTo({ pitch: 60, duration: 700 });
    } else {
      map.easeTo({ pitch: 0, duration: 700 });
      map.once("moveend", () => {
        if (!is3D) {
          if (hasDem) map.setTerrain(null);
          map.setMaxPitch(0);
        }
      });
    }
  });

  const labels = root.querySelector<HTMLButtonElement>("#lblToggle")!;
  labels.addEventListener("click", () => {
    showUnitAiLabels = !showUnitAiLabels;
    labels.setAttribute("aria-pressed", String(showUnitAiLabels));
    localStorage.setItem("sidc_labels_on", showUnitAiLabels ? "1" : "0");
    for (const layer of ["m-unittext", "m-aitext"]) {
      if (map.getLayer(layer)) map.setPaintProperty(layer, "text-opacity", unitAiOpacityExpr(showUnitAiLabels));
    }
  });

  // ── Kompass ─────────────────────────────────────────────────────────
  const compass = root.querySelector<HTMLButtonElement>("#compass")!;
  const syncCompass = () => compass.style.setProperty("--rot", `${-map.getBearing()}deg`);
  map.on("rotate", syncCompass);
  map.on("load", syncCompass);
  compass.addEventListener("click", () => map.easeTo({ bearing: 0, duration: 400 }));

  // ── Werkzeuge (zeigen / bewegen / Linie / radieren) ────────────────
  const toolbar = root.querySelector<HTMLDivElement>("#toolbar")!;
  const wsSend = (o: Record<string, any> & { type: string }) => ws.send(o);
  const MODE_BTN: Record<PMode, string> = {
    pan: "tool-pan",
    point: "tool-point",
    mmove: "tool-mmove",
    line: "tool-line",
    erase: "tool-erase",
  };
  const setMode = (m: PMode) => {
    mode = m;
    for (const [mm, bid] of Object.entries(MODE_BTN))
      root.querySelector("#" + bid)?.classList.toggle("active", mm === m);
    map.getCanvas().style.cursor = m === "point" || m === "line" ? "crosshair" : m === "erase" ? "not-allowed" : m === "mmove" ? "move" : "";
    if (m === "pan") map.dragPan.enable();
    else map.dragPan.disable();
    if (m !== "line") {
      linePts = [];
      refreshLineDraft();
    }
    if (lineStylePanel) {
      lineStylePanel.hidden = m !== "line";
    }
    if (m !== "point" && ws.isOpen) {
      peers.delete(myUid);
      wsSend({ type: "presence.leave" });
      refreshPeers();
    }
  };
  root.querySelector("#tool-pan")!.addEventListener("click", () => setMode("pan"));
  root.querySelector("#tool-point")?.addEventListener("click", () => setMode("point"));
  root.querySelector("#tool-mmove")?.addEventListener("click", () => setMode("mmove"));
  root.querySelector("#tool-line")?.addEventListener("click", () => {
    if (mode === "line") {
      const panel = root.querySelector<HTMLElement>("#lineStyle");
      if (panel) panel.hidden = !panel.hidden; // erneuter Klick: nur Panel aus-/einblenden
    } else setMode("line");
  });
  root.querySelector("#tool-erase")?.addEventListener("click", () => setMode("erase"));
  registerViewPanel(
    "toolbar",
    toolbar,
    makeMovable(toolbar, { plan: token, key: "toolbar", docks: { left: 48, top: 28 }, defaultDock: "left", dockStack: -1 }),
  );
  wirePanelView(root);

  // Linien-Stil (wie im Plan): Farbe + Stärke, Panel am Werkzeugknopf; nur mit Bearbeiten-Recht
  let lineColor = -256;
  let styleColors: { name: string; red: number; green: number; blue: number; packedColor: number; isDefault: boolean }[] = [
    { name: "Gelb", red: 255, green: 255, blue: 0, packedColor: -256, isDefault: true },
    { name: "Rot", red: 255, green: 0, blue: 0, packedColor: -65536, isDefault: false },
  ];
  let styleWidths = [2, 4];
  let lineWidth = 2;
  const lineStylePanel = root.querySelector<HTMLDivElement>("#lineStyle");
  if (lineStylePanel) {
    makeMovable(lineStylePanel, { plan: token, key: "linestyle", noDrag: true });
    const lineBtn = toolbar.querySelector<HTMLElement>("#tool-line");
    if (lineBtn) anchorToolPanel(lineStylePanel, lineBtn, toolbar);
    void loadPhaseLineStyle()
      .catch(() => null)
      .then((ls) => {
        if (ls?.colors?.length) styleColors = ls.colors;
        if (ls?.widths?.length) styleWidths = [...new Set(ls.widths.map((w) => w.width))].sort((a, b) => a - b);
        const colors = styleColors;
        const widths = styleWidths;
        lineColor = (colors.find((c) => c.isDefault) ?? colors[0]).packedColor;
        wireColorBox(lineStylePanel.querySelector<HTMLDivElement>("#lc")!, colors, () => lineColor, (c) => (lineColor = c));
        const lw = lineStylePanel.querySelector<HTMLInputElement>("#lw")!;
        const lwV = lineStylePanel.querySelector<HTMLSpanElement>("#lw-v")!;
        const sync = () => {
          const i = Number(lw.value);
          lineWidth = widths[i];
          lwV.textContent = String(widths[i]);
          lw.style.setProperty("--rb-fill", `${widths.length > 1 ? (i / (widths.length - 1)) * 100 : 100}%`);
        };
        lw.max = String(Math.max(0, widths.length - 1));
        const start = widths.indexOf(2);
        lw.value = String(start >= 0 ? start : 0);
        lw.disabled = widths.length < 2;
        sync();
        lw.addEventListener("input", sync);
      });
  }

  let lastSent = 0;
  const sendCursor = (lng: number, lat: number) => {
    if (Date.now() - lastSent < 60 || !ws.isOpen) return;
    lastSent = Date.now();
    wsSend({ type: "presence.cursor", lng, lat, user: t("plan.public") });
    peers.set(myUid, { name: "•", lng, lat, ts: Date.now() });
    refreshPeers();
  };

  // Linien zeichnen (nur mit Bearbeiten-Recht)
  const cid = () => Math.random().toString(36).slice(2);
  let linePts: [number, number][] = [];
  const lineDoneBtn = root.querySelector<HTMLButtonElement>("#lineDone")!;
  const lineDelBtn = root.querySelector<HTMLButtonElement>("#strokeDel")!;
  let lineCursor: [number, number] | null = null;
  const nearStart = (p: [number, number] | null): boolean => {
    if (!p || linePts.length < 3) return false;
    const a = map.project(linePts[0]);
    const b = map.project(p);
    return Math.hypot(a.x - b.x, a.y - b.y) <= AREA_CLOSE_PX;
  };
  const refreshLineDraft = () => {
    const src = map.getSource("linedraft") as GeoJSONSource | undefined;
    src?.setData(lineDraftFC(linePts, lineCursor, nearStart(lineCursor)));
    if (mode === "line" && linePts.length >= 2) {
      // Knopfgruppe mittig über dem letzten Punkt: Haken · Verwerfen (wie im Plan)
      const p = map.project(linePts[linePts.length - 1]);
      const mr = map.getContainer().getBoundingClientRect();
      const rr = root.getBoundingClientRect();
      const bx = mr.left - rr.left + p.x;
      const by = mr.top - rr.top + p.y;
      lineDoneBtn.hidden = false;
      lineDelBtn.hidden = false;
      lineDoneBtn.style.left = `${Math.round(bx - 35)}px`;
      lineDelBtn.style.left = `${Math.round(bx + 3)}px`;
      lineDoneBtn.style.top = lineDelBtn.style.top = `${Math.round(by - 50)}px`;
    } else {
      lineDoneBtn.hidden = true;
      lineDelBtn.hidden = true;
    }
  };
  const finishLine = (closed = false) => {
    if (linePts.length >= 2)
      wsSend({
        type: "stroke.commit",
        cid: cid(),
        data: {
          kind: "phaseline",
          points: linePts,
          color: lineColor,
          width: lineWidth,
          phase_id: currentPhaseId || null,
          ...(closed ? { closed: true, name: "", ai_text: "", sidc: "", ...defaultAreaFill() } : {}),
        },
      });
    linePts = [];
    lineCursor = null;
    refreshLineDraft();
  };
  lineDelBtn.addEventListener("click", () => {
    linePts = [];
    lineCursor = null;
    refreshLineDraft();
  });
  lineDoneBtn.addEventListener("click", () => finishLine());
  map.on("move", refreshLineDraft);

  map.on("mousemove", (e) => {
    if (mode === "point") sendCursor(e.lngLat.lng, e.lngLat.lat);
    if (mode === "line" && linePts.length) {
      lineCursor = [e.lngLat.lng, e.lngLat.lat];
      refreshLineDraft();
    }
  });
  map.on("click", (e) => {
    if (mode === "line") {
      // Klick auf eine bestehende Linie (ohne laufende Linie) wählt sie aus, statt einen Punkt zu setzen
      if (strokeEdit && !linePts.length && map.queryRenderedFeatures(e.point, { layers: ["s", "s-dots", "pverts-hit", "pmids-hit"].filter((l) => map.getLayer(l)) }).length) return;
      // Klick nahe am Startpunkt (ab 3 Punkten) schließt die Linie zur Fläche
      if (nearStart([e.lngLat.lng, e.lngLat.lat])) {
        finishLine(true);
        return;
      }
      linePts.push([e.lngLat.lng, e.lngLat.lat]);
      refreshLineDraft();
    }
  });
  map.on("contextmenu", (e) => {
    if (mode === "line" && linePts.length) {
      e.preventDefault();
      linePts = [];
      refreshLineDraft();
    }
  });
  map.on("dblclick", (e) => {
    if (mode === "line") {
      e.preventDefault();
      finishLine();
    }
  });

  // Marker verschieben / radieren
  const onMarkerDown = (e: maplibregl.MapLayerMouseEvent) => {
    if (mode !== "mmove") return;
    const id = e.features?.[0]?.properties?.id as string | undefined;
    const m = id ? markers.get(id) : undefined;
    if (!m || m.locked) return;
    e.preventDefault();
    map.dragPan.disable();
    const onMove = (ev: maplibregl.MapMouseEvent) => {
      m.world_x = ev.lngLat.lng;
      m.world_y = ev.lngLat.lat;
      void refreshM();
    };
    const onUp = (ev: maplibregl.MapMouseEvent) => {
      map.off("mousemove", onMove);
      wsSend({ type: "marker.move", id: m.id, world_x: ev.lngLat.lng, world_y: ev.lngLat.lat });
    };
    map.on("mousemove", onMove);
    map.once("mouseup", onUp);
  };
  const onMarkerClick = (e: maplibregl.MapLayerMouseEvent) => {
    if (mode !== "erase") return;
    const id = e.features?.[0]?.properties?.id as string | undefined;
    if (id && rights.edit) wsSend({ type: "marker.delete", id });
  };
  // Marker anklicken: Infokarte wie im Plan (nur Anzeige; ohne Bearbeiten-Recht keine Aktionen)
  const infoPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 21, maxWidth: "min(36rem, 92vw)", className: "mk-popup ws-palette" });
  const showMarkerCard = (m: M) => {
    const tip = document.createElement("div");
    tip.className = "mk-tip";
    const card = document.createElement("div");
    card.className = "mk-tip-card";
    const b = document.createElement("b");
    b.className = "mk-tip-title";
    b.textContent = [m.unit_text, m.ai_text].filter(Boolean).join(" · ") || "—";
    card.append(b);
    tip.append(card);
    const ph = phases.find((x) => x.id === m.phase_id)?.name;
    appendTipRows(card, [{ ic: "clock", label: t("phase.assign"), value: ph ?? t("phase.global") }]);
    infoPopup.setLngLat([m.world_x, m.world_y]).setDOMContent(tip).addTo(map);
  };
  for (const ly of ["m", "m-dot"]) {
    map.on("mousedown", ly, onMarkerDown);
    map.on("click", ly, onMarkerClick);
    map.on("click", ly, (e) => {
      if (mode !== "pan" && mode !== "mmove") return;
      const id = e.features?.[0]?.properties?.id as string | undefined;
      const m = id ? markers.get(id) : undefined;
      if (m) showMarkerCard(m);
    });
    map.on("mouseenter", ly, () => {
      if (mode === "pan" || mode === "mmove") map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", ly, () => {
      if (mode === "pan") map.getCanvas().style.cursor = "";
    });
  }
  map.on("click", (e) => {
    if (!map.queryRenderedFeatures(e.point, { layers: ["m", "m-dot"].filter((l) => map.getLayer(l)) }).length) infoPopup.remove();
  });
  for (const ly of ["s", "s-dots"])
    map.on("click", ly, (e) => {
      if (mode === "erase" && rights.edit) {
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) wsSend({ type: "stroke.delete", id });
      }
    });

  // ── Präsentationsmodus ──────────────────────────────────────────────
  let presentBar: HTMLElement | null = null;
  const playerPhases = () => phases.filter((p) => (p.plane ?? "player") !== "builder");
  const stepPresent = (dir: number) => {
    const list = playerPhases();
    if (!list.length) return;
    let i = list.findIndex((p) => p.id === currentPhaseId);
    if (i < 0) i = 0;
    const nxt = list[(i + dir + list.length) % list.length];
    currentPhaseId = nxt.id;
    updatePhaseSelection();
    refreshAll();
    updatePb();
  };
  const updatePb = () => {
    if (!presentBar) return;
    const list = playerPhases();
    const idx = list.findIndex((p) => p.id === currentPhaseId);
    presentBar.querySelector(".pb-name")!.textContent = `${list[idx]?.name ?? "—"}  (${idx + 1}/${list.length || 1})`;
  };
  const onPresentKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") exitPresent();
    else if (e.key === "ArrowRight" || e.key === "PageDown") stepPresent(1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") stepPresent(-1);
  };
  const exitPresent = () => {
    root.classList.remove("presenting");
    presentBar?.remove();
    presentBar = null;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    document.removeEventListener("keydown", onPresentKey);
    map.resize();
  };
  root.querySelector("#present")!.addEventListener("click", () => {
    root.classList.add("presenting");
    presentBar = document.createElement("div");
    presentBar.className = "present-bar";
    presentBar.innerHTML =
      `<button class="icon-btn" data-pb="prev" title="${t("common.prev")}">${icon("back")}</button>` +
      `<span class="pb-name"></span>` +
      `<button class="icon-btn" data-pb="next" title="${t("common.next")}">${icon("chevron")}</button>` +
      `<button class="icon-btn" data-pb="exit" title="${t("present.exit")}">${icon("x")}</button>`;
    root.appendChild(presentBar);
    presentBar.querySelector('[data-pb="prev"]')!.addEventListener("click", () => stepPresent(-1));
    presentBar.querySelector('[data-pb="next"]')!.addEventListener("click", () => stepPresent(1));
    presentBar.querySelector('[data-pb="exit"]')!.addEventListener("click", exitPresent);
    document.addEventListener("keydown", onPresentKey);
    document.documentElement.requestFullscreen?.().catch(() => {});
    updatePb();
    setTimeout(() => map.resize(), 60);
  });

  // ── Screenshot ──────────────────────────────────────────────────────
  const shotBtn = root.querySelector<HTMLButtonElement>("#shot")!;
  const getShotOpts = wireShotOpts(root);
  shotBtn.addEventListener("click", async () => {
    shotBtn.disabled = true;
    try {
      const opts = getShotOpts();
      const out = await renderMapCanvas(map, opts);
      const { mime, ext, quality } = mimeExt(opts.fmt);
      const a = document.createElement("a");
      a.href = out.toDataURL(mime, quality);
      const safe = (s: string) => s.replace(/[^\w.-]+/g, "_") || "map";
      a.download = `${safe(snap.plan.name)}_${Date.now()}.${ext}`;
      a.click();
    } finally {
      shotBtn.disabled = false;
    }
  });

  // ── Live-WebSocket ──────────────────────────────────────────────────
  const ws = new PlanSocket(token, `/public/plans/${token}/live`);
  const resync = async () => {
    try {
      const fresh = await api.publicSnapshot(token);
      markers.clear();
      for (const m of fresh.markers as M[]) markers.set(m.id, m);
      strokes.clear();
      for (const s of fresh.strokes as S[]) strokes.set(s.id, s);
      annots.splice(0, annots.length, ...(fresh.annotations ?? []));
      images.splice(0, images.length, ...(fresh.images ?? []));
      placements.splice(0, placements.length, ...(fresh.image_placements ?? []));
      await refreshM();
      refreshS();
      renderAnnots();
      renderMapImages();
    } catch {
      /* Link evtl. widerrufen – naechster Reconnect versucht es erneut */
    }
  };
  ws.on((msg) => {
    switch (msg.type) {
      case "_open":
        if (msg.reconnect) void resync();
        break;
      case "marker.upsert":
        markers.set(msg.marker.id, msg.marker);
        void refreshM();
        break;
      case "marker.delete":
        markers.delete(msg.id);
        void refreshM();
        break;
      case "stroke.upsert":
        strokes.set(msg.stroke.id, msg.stroke);
        refreshS();
        break;
      case "stroke.delete":
        strokes.delete(msg.id);
        refreshS();
        break;
      case "annotation.upsert": {
        const i = annots.findIndex((a) => a.id === msg.annotation.id);
        if (i >= 0) annots[i] = msg.annotation;
        else annots.push(msg.annotation);
        renderAnnots();
        break;
      }
      case "annotation.delete": {
        const i = annots.findIndex((a) => a.id === msg.id);
        if (i >= 0) annots.splice(i, 1);
        renderAnnots();
        break;
      }
      case "image.upsert": {
        const i = images.findIndex((x) => x.id === msg.image.id);
        if (i >= 0) images[i] = msg.image;
        else images.push(msg.image);
        renderMapImages();
        break;
      }
      case "image.delete": {
        const i = images.findIndex((x) => x.id === msg.id);
        if (i >= 0) images.splice(i, 1);
        for (let j = placements.length - 1; j >= 0; j--) if (placements[j].image_id === msg.id) placements.splice(j, 1);
        renderMapImages();
        break;
      }
      case "placement.upsert": {
        const i = placements.findIndex((x) => x.id === msg.placement.id);
        if (i >= 0) placements[i] = msg.placement;
        else placements.push(msg.placement);
        renderMapImages();
        break;
      }
      case "placement.delete": {
        const i = placements.findIndex((x) => x.id === msg.id);
        if (i >= 0) placements.splice(i, 1);
        renderMapImages();
        break;
      }
      case "presence.cursor":
        if (msg.uid !== myUid)
          peers.set(msg.uid, { name: msg.user || "•", lng: msg.lng, lat: msg.lat, ts: Date.now() });
        refreshPeers();
        break;
      case "presence.leave":
        peers.delete(msg.uid);
        refreshPeers();
        break;
    }
  });
  ws.connect();
  const peerTimer = window.setInterval(refreshPeers, 2000);
  window.addEventListener(
    "hashchange",
    () => {
      ws.close();
      document.removeEventListener("keydown", onPresentKey);
      ro.disconnect();
      stopRibbon();
      phaseScroll.stop();
      window.clearInterval(peerTimer);
      window.removeEventListener("resize", syncTopbarH);
      root.style.removeProperty("--topbar-h");
    },
    { once: true },
  );
}
