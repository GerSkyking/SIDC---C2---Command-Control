// Plan-Ansicht: Karte + Werkzeugleiste + HUD + Marker/Zeichnen/Präsenz live.
// Nähert sich der ATAKmaps-UI an (D:\Mods\ATAKmaps).
//
// Dieses Gerüst lädt den Plan, baut den gemeinsamen Kontext (plan/ctx.ts) und die Seite auf und startet
// die Feature-Module unter plan/ in fester Reihenfolge (die Reihenfolge bestimmt, in welcher Reihenfolge
// Karten-/Dokument-Listener registriert werden — siehe Kommentare bei den init-Aufrufen).
import * as maplibregl from "maplibre-gl";
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { openLinks, openRelease } from "./acl";
import { api, type Access, type ImagePlacement, type Layer, type Me, type PlanImage, type View } from "./api";
import { loadAllMarkers, loadModifiers, loadPhaseLineStyle, loadTranslations, translate } from "./sidc/catalog";
import type { Calibration } from "./sidc/sidc";
import { openHelp } from "./help";
import { t } from "./i18n";
import { icon } from "./icons";
import { formDialog, toastError } from "./notify";
import { hoverHint, iconBtn, themeSwitch, userMenu, wireThemeSwitch, wireUserMenu } from "./ui";
import { mapAssetUrl, pubMode } from "./pubmode";
import { mountScaleBar } from "./scalebar";
import { autoRangeFill } from "./rangeFill";
import { PlanSocket } from "./ws";
import { esc } from "./esc";
import { logoSvg } from "./logo";
import { shotOptsMarkup } from "./screenshot";
import { rbBig, rbGroup, rbScrollButtons, rbTabs, wireRibbon } from "./ribbon";
import {
  createUi,
  IS_MOBILE,
  type Annot,
  type Marker,
  type Peer,
  type PhaseT,
  type PlanCtx,
  type Stroke,
  type TacLayer,
} from "./plan/ctx";
import { createMapHost, type MapHost } from "./plan/mapScope";
import { createModel, VIEW_LAYERS, viewAccess, type PlanModel } from "./plan/model";
import { fmtInput } from "./plan/geo";
import { askGuestName, guestId } from "./publicview";
import { initRender } from "./plan/render";
import { initLive } from "./plan/live";
import { initUndo } from "./plan/undo";
import { initHud } from "./plan/hud";
import { initExport } from "./plan/export";
import { initTimeline } from "./plan/timeline";
import { initPhaseNotes } from "./plan/phaseNotes";
import { initLayers } from "./plan/layers";
import { initTactical } from "./plan/tactical";
import { initOrbatPanel } from "./plan/orbatPanel";
import { initGrid } from "./plan/grid";
import { initToolbar } from "./plan/toolbar";
import { initLayerPick } from "./plan/layerPick";
import { wirePanelView } from "./plan/panelView";
import { initStrokes } from "./plan/strokes";
import { initDots } from "./plan/dots";
import { initEraser } from "./plan/eraser";
import { initFavorites } from "./plan/favorites";
import { initMarkers } from "./plan/markers";
import { initContextMenu, initMapClicks } from "./plan/interaction";
import { initAreas } from "./plan/areas";
import { initAnnots } from "./plan/annots";
import { initImages } from "./plan/images";
import { initStarDialog } from "./plan/starDialog";
import { initSearch } from "./plan/search";
/** Öffentlicher Link: dieselbe Ansicht wie im Plan, Rechte und Daten kommen vom Link statt von der Anmeldung. */
export interface PubOpen {
  token: string;
  snap: any;
  name?: string;
}
const GUEST: Me = {
  id: "pub-guest",
  username: "gast",
  display_name: "Gast",
  roles: [],
  can_create_plans: false,
  is_manager: false,
  is_admin: false,
  is_local_admin: false,
  can_manage_settings: false,
  grantable_roles: [],
};

/** Neuer Plan beim ersten Öffnen: Missionsbeginn festlegen (daraus entstehen die ersten Phasen). */
function askStart(planId: string): Promise<boolean> {
  return new Promise((resolve) => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(19, 0, 0, 0);
    const { dialog, form, close } = formDialog({
      title: t("start.title"),
      okLabel: t("start.ok"),
      okIcon: "check",
      body: `<p class="muted">${t("start.hint")}</p>
        <div class="mke-f"><label for="start-at">${t("start.at")}</label><input id="start-at" type="datetime-local" required value="${fmtInput(d)}" /></div>`,
    });
    let done = false;
    dialog.addEventListener("close", () => resolve(done));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = form.querySelector<HTMLInputElement>("#start-at")!.value;
      if (!v) return;
      try {
        await api.startPlan(planId, new Date(v).toISOString());
        done = true;
        close();
      } catch (error) {
        toastError(error);
      }
    });
  });
}

/** Rollen für das kleine Schild neben dem Plannamen: Admin hat ohnehin alles, Führungen schließen die Grundrolle ein. */
function badgeRoles(roles: string[]): string {
  const top = roles.includes("local_admin") || roles.includes("admin") ? ["admin"]
    : roles.filter((r) => r !== "player" && !roles.includes(r + "_lead"));
  return top.map((r) => t("role." + r)).join(", ") || t("role.player");
}

/** Ansichtswechsel: die bestehende Karte weiterverwenden, Planstand schon geholt. */
interface Remount {
  host: MapHost;
  snap: any;
}

export async function openPlanView(root: HTMLElement, planIdArg: string, meArg: Me | null, pub?: PubOpen, remount?: Remount): Promise<void> {
  const me: Me = meArg ?? (pub?.snap.user
    ? { ...GUEST, id: pub.snap.user.id, display_name: pub.snap.user.label }
    : { ...GUEST, id: "pub-" + guestId(), display_name: pub?.name ?? GUEST.display_name });
  if (pub) {
    pubMode.token = pub.token;
    pubMode.name = pub.name ?? "";
    window.addEventListener("hashchange", () => (pubMode.token = ""), { once: true });
  }
  let snap = remount?.snap ?? (pub ? pub.snap : await api.snapshot(planIdArg));
  if (!pub && snap.needs_start && (await askStart(planIdArg))) snap = await api.snapshot(planIdArg);
  const serverAccess: Access = snap.access;
  // Gewählte Ansicht zuerst: sie bestimmt, welche Rechte die Oberfläche benutzt
  const viewKey = `sidc_view_${snap.plan.id}`;
  let view: View = serverAccess.views[0] ?? "player";
  try {
    const saved = localStorage.getItem(viewKey) as View | null;
    if (saved && serverAccess.views.includes(saved)) view = saved;
    else if (serverAccess.views.includes("planning")) view = "planning";
    else view = serverAccess.views[serverAccess.views.length - 1] ?? "player";
  } catch {
    /* Speicher gesperrt */
  }
  // Ein öffentlicher Link hat keine Ansichten: dort gilt, was Link und eigene Rollen zusammen erlauben
  const access: Access = pub ? { ...serverAccess, orbat: serverAccess.manage } : viewAccess(serverAccess, view);
  const planId: string = pub ? (snap.plan.id as string) : planIdArg;
  const mapId: string = snap.plan.map_id;
  const cal: Calibration | null = snap.map_meta?.calibration ?? null;
  const markers = new Map<string, Marker>(snap.markers.map((m: Marker) => [m.id, m]));
  const strokes = new Map<string, Stroke>(snap.strokes.map((s: Stroke) => [s.id, s]));
  const annots = new Map<string, Annot>(
    (snap.annotations ?? []).map((a: Annot) => [a.id, a]),
  );
  const images = new Map<string, PlanImage>(
    (snap.images ?? []).map((i: PlanImage) => [i.id, i]),
  );
  // Ein Bild kann beliebig oft (auch in mehreren Phasen) auf der Karte platziert
  // sein — jede Platzierung ist ein eigener Eintrag mit eigener Position/Größe.
  const placements = new Map<string, ImagePlacement>(
    (snap.image_placements ?? []).map((p: ImagePlacement) => [p.id, p]),
  );
  // Alle document/window-Listener dieser Plan-Ansicht hängen an diesem Signal und
  // werden beim Verlassen (hashchange) gemeinsam abgeräumt.
  const life = new AbortController();
  const sig = life.signal;
  // Projekt-Verweise: gehört der Plan zu einem Projekt, werden {{…}}-Codes in Textfeldern/Phasen-Notizen
  // zu Chips (siehe model.wireRefs); sonst bleiben sie inaktiv.
  const projectId: string | null = snap.plan.project_id ?? null;
  const canEdit = access.write.length > 0;
  const lineStyle = await loadPhaseLineStyle();
  const modCat = await loadModifiers();
  // SIDC (Symbolset + Entity) → subCategory, um die Modifikatoren eines
  // platzierten Markers im Bearbeiten-Panel zu kennen.
  const subCatBySidc = new Map<string, string>();
  const nameBySidc = new Map<string, string>();
  const langKeyBySidc = new Map<string, string>();
  await loadTranslations();
  for (const c of (await loadAllMarkers()) ?? [])
    for (const e of c.entries) {
      const key = e.sidc.slice(4, 6) + e.sidc.slice(10, 16);
      if (e.subCategory) subCatBySidc.set(key, e.subCategory);
      if (e.name && !nameBySidc.has(key)) nameBySidc.set(key, translate(e.name));
      if (e.languageKey && !langKeyBySidc.has(key)) langKeyBySidc.set(key, e.languageKey);
    }

  const lineColors = lineStyle?.colors ?? [
    { name: "Gelb", red: 255, green: 255, blue: 0, packedColor: -256, isDefault: true },
    { name: "Rot", red: 255, green: 0, blue: 0, packedColor: -65536, isDefault: false },
  ];
  const lineWidths = lineStyle?.widths ?? [{ width: 2, isDefault: true }, { width: 4, isDefault: false }];
  const peers = new Map<string, Peer>();
  // Werkzeuge gibt es, wenn man irgendeine Ebene beschreiben darf; ob es in der aktuellen Phase geht, prüft das Modell
  const caps = { place: canEdit, move: canEdit, delete: canEdit, draw: canEdit };
  const phases: PhaseT[] = [...(snap.phases ?? [])];
  let outOpacity = Number(localStorage.getItem("sidc_phaseopacity") ?? "20"); // % fremde Phasen
  if (!Number.isFinite(outOpacity)) outOpacity = 20;
  const layerOpacity = { player: 90, mb: 90, zeus: 90, planning: 90, global: 100 } as Record<Layer, number>;
  for (const l of VIEW_LAYERS.planning) {
    const v = Number(localStorage.getItem("sidc_layerop_" + l) ?? NaN);
    if (Number.isFinite(v)) layerOpacity[l] = v;
  }
  let personalScale = Number(localStorage.getItem("sidc_marker_scale") ?? "1"); // nur für mich
  if (!Number.isFinite(personalScale) || personalScale <= 0) personalScale = 1;
  let textScale = Number(localStorage.getItem("sidc_text_scale") ?? "1"); // nur für mich
  if (!Number.isFinite(textScale) || textScale <= 0) textScale = 1;
  const phaseListeners: (() => void)[] = []; // z. B. Notiz-Fenster bei Phasenwechsel
  // ── Taktische Layer: Auto-Layer nach Identität + eigene Layer pro Plan ──
  const layerListeners: (() => void)[] = [];
  const tacKey = `sidc_tac_${planId}`;
  const tacState: Record<string, { on?: boolean; op?: number }> = (() => {
    try {
      return JSON.parse(localStorage.getItem(tacKey) || "{}") || {};
    } catch {
      return {};
    }
  })();
  const baseLayerVisible: Record<string, boolean> = {
    sat: true, satsimple: false, grid: true, contours: true, peaks: true, locations: true,
    buildings: false, roads: false, water: false, powerlines: false, trees: false,
  };

  const ctx: PlanCtx = {
    root,
    planId,
    me,
    snap,
    mapId,
    cal,
    markers,
    strokes,
    annots,
    images,
    placements,
    phases,
    projectId,
    access,
    serverAccess,
    canEdit,
    inheritedPhases: new Map(),
    inheritedSources: snap.inherited_sources ?? [],
    movableNodes: new Set<string>(snap.movable_orbat_nodes ?? []),
    originTarget: localStorage.getItem("sidc_origin_" + planId) ?? "",
    caps,
    lineColors,
    lineWidths,
    modCat,
    subCatBySidc,
    nameBySidc,
    langKeyBySidc,
    sig,
    map: null as unknown as maplibregl.Map, // wird direkt nach dem Seitenaufbau gesetzt
    socket: pub ? new PlanSocket(planId, `/public/plans/${pub.token}/live?name=${encodeURIComponent(pub.name ?? "")}&gid=${encodeURIComponent(guestId())}`) : new PlanSocket(planId),
    pub: pub ? { token: pub.token } : null,
    peers,
    phaseListeners,
    layerListeners,
    tacKey,
    tacState,
    baseLayerVisible,
    strokesLayer: (() => {
      let done: () => void = () => {};
      const ready = new Promise<void>((r) => (done = r));
      return { ready, done: () => done() };
    })(),
    pendingStarArea: new Set(),
    pendingMarkerArea: new Set(),
    model: null as unknown as PlanModel, // direkt darunter gesetzt
    ui: createUi(),
    tools: {},
    // veränderlicher Zustand
    mode: "move",
    pending: null,
    is3D: false,
    currentPhaseId: "",
    view,
    shot: false,
    lineColor: (lineColors.find((c) => c.isDefault) ?? lineColors[0]).packedColor,
    lineWidth: (lineWidths.find((w) => w.isDefault) ?? lineWidths[0]).width,
    outOpacity,
    layerOpacity,
    personalScale,
    textScale,
    // Einheits-/Zusatztext ein-/ausblenden — Control-Measure-Beschriftung (cm/line)
    // bleibt dabei immer stehen, nur der Text an normalen Einheiten wird versteckt.
    showUnitAiLabels: localStorage.getItem("sidc_labels_on") !== "0",
    // Großer Beschreibungsblock im Marker-Hover — standardmäßig aus.
    showMarkerInfo: localStorage.getItem("sidc_markerinfo") === "1",
    tacLayers: ((snap.layers ?? []) as TacLayer[]).filter((l) => !l.is_default),
    activeLayerId: null, // gemeinsame Auswahl „Taktischer Layer“ für neue Elemente (layerPick.ts)
    planOrbatCache: [],
    hoverLngLat: null,
    hoverMarkerId: null,
    measureActive: [],
    measureCursor: null,
    measurePhaseId: null,
    editStrokeId: null,
    linePts: [],
    lineCursor: null,
    linePhaseId: null,
    vertTouchDrag: false,
    chainGroup: null,
    chainIndex: 0,
    chainLast: null,
    awaitingPos: false,
    pendingPos: null,
    dragId: null,
    annotResizingId: null,
    pendingAnnotCid: null,
    areaDraft: null,
    areaCursor: null,
    editAreaId: null,
    imgResizingId: null,
  };
  ctx.model = createModel(ctx);
  const { defaultPhaseId, phaseById, laneLayers, rememberInherited, hk } = ctx.model;
  for (const list of [markers, strokes, annots, images, placements])
    for (const o of list.values()) rememberInherited(o);
  ctx.currentPhaseId = defaultPhaseId();
  try {
    const saved = sessionStorage.getItem(`sidc_active_phase_${planId}`);
    const phase = phaseById(saved);
    if (phase && laneLayers().includes(phase.plane)) ctx.currentPhaseId = phase.id;
  } catch {
    // Session storage may be unavailable.
  }

  const keptMap = remount?.host.map.getContainer(); // vor dem Neuaufbau aus der Seite nehmen
  keptMap?.remove();
  root.innerHTML = `
    <div class="topbar plan-topbar ws-palette">
      <div class="pt-header-band">
        <div class="pt-head">
          <div class="pt-nav">
            <a href="#/" class="pt-back" title="${t("nav.back")}" aria-label="${t("nav.back")}">${icon("back")}</a>
          </div>
          <div class="pt-identity">
            ${logoSvg(22)}
            <strong class="pt-name" title="${esc(snap.plan.name)}">${esc(snap.plan.name)}</strong>
            <span class="badge" title="${pub ? t("tip.pub.badge") : t("plan.yourRole")}">${pub ? t(canEdit ? "plan.publicEdit" : "plan.public") : esc(badgeRoles(access.roles))}</span>
            ${snap.map_missing ? `<span class="badge" title="${t("plan.mapMissingHint")}">${t("plan.mapMissing")}</span>` : ""}
            ${snap.plan.archived_at ? `<span class="badge">${t("archive.badge")}</span>` : ""}
          </div>
          <div class="pt-controls">
            <span class="presence" id="presence" ${pub ? "hidden" : ""}></span>
            ${iconBtn("search", { id: "planSearchBtn", title: t("search.openKey") })}
            ${iconBtn("help", { id: "help", title: t("help.open") })}
            ${pub ? `<button type="button" class="user-menu-btn" id="pubName" title="${esc(t("pub.nameChange"))}" aria-label="${esc(t("pub.nameChange"))}: ${esc(me.display_name || "")}">${icon("users", 16)}<span class="user-menu-name">${esc(me.display_name || "")}</span>${snap.user ? "" : icon("edit", 14)}</button>` + `<button type="button" class="icon-btn" data-open-settings="display" title="${t("settings.title")}" aria-label="${t("settings.title")}">${icon("settings", 16)}</button>` + themeSwitch() : userMenu(me)}
          </div>
        </div>
      </div>
      ${rbTabs(["start", "view", "output"])}
      <div class="rb-strip">
      <div class="pt-ribbon" id="rb-start" role="tabpanel" data-rb="start">
        ${canEdit ? rbGroup("rb.g.edit", rbBig("undo", t("edit.undo"), { id: "undo", title: t("edit.undo") + hk("undo") }) + rbBig("redo", t("edit.redo"), { id: "redo", title: t("edit.redo") + hk("redo") })) : ""}
        ${rbGroup("rb.g.plane", `<div id="rb-plane"></div>`, "rb-plane-grp")}
        ${rbGroup("rb.g.phases", `<div class="rb-row" id="rb-phases-ctl"></div>`)}
        ${rbGroup("rb.g.display", `<div class="rb-row" id="rb-opacity"></div>`)}
        ${pub ? "" : rbGroup("rb.g.versions", rbBig("versions", t("rb.versions"), { id: "versions", title: t("versions.open") }))}
        ${rbGroup("rb.g.settings", rbBig("map", t("rb.mapSettings"), { attrs: 'data-open-settings="map"', title: t("tip.rb.mapSettings") }))}
      </div>
      <div class="pt-ribbon" id="rb-view" role="tabpanel" data-rb="view" hidden>
        ${rbGroup("rb.g.map",
          rbBig("layers", "3D", { id: "t3d", title: t("map.threeD") }) +
          rbBig("north", t("rb.north"), { id: "compass", cls: "compass", title: t("map.compass") + hk("north") }) +
          rbBig("lock", t("rb.lockRot"), { id: "rotLock", title: t("map.lockRotHint") }))}
        ${rbGroup("rb.g.lang", `<select id="maplang" title="${t("map.lang")}" aria-label="${t("map.lang")}"></select>`)}
        ${rbGroup("rb.g.panels",
          rbBig("pan", t("rb.vp.toolbar"), { id: "vp-toolbar", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
          rbBig("point", t("rb.vp.hud"), { id: "vp-hud", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
          rbBig("zoomIn", t("rb.vp.scale"), { id: "vp-scale", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
          rbBig("tactical", t("rb.vp.layer"), { id: "vp-layer", cls: "vp-toggle", pressed: true, title: t("rb.vp.toggleHint") }) +
          rbBig("undo", t("rb.vp.reset"), { id: "vp-reset", title: t("rb.vp.resetHint") }))}
        ${rbGroup("rb.g.present", rbBig("present", t("rb.present"), { id: "present", title: t("present.start") }))}
      </div>
      <div class="pt-ribbon" id="rb-output" role="tabpanel" data-rb="output" hidden>
        ${rbGroup("rb.g.export",
          rbBig("pdf", t("rb.pdf"), { id: "briefing", title: t("briefing.export") }) +
          `<div class="rb-stack"><input type="datetime-local" id="dtg" title="${t("map.dtg")}" aria-label="${t("map.dtg")}" /></div>`)}
        ${rbGroup("rb.screenshot",
          rbBig("camera", t("rb.screenshot"), { id: "shot", title: t("map.screenshot") }) +
          `<div class="shot-wrap">${shotOptsMarkup(t("rb.shotOpts"))}</div>`)}
        ${!pub && (access.release.length || access.can_link) ? rbGroup("rb.g.sharing",
          (access.release.length ? rbBig("users", t("rb.permissions"), { id: "plan-permissions", title: t("plans.sharesHint") }) : "") +
          (access.can_link ? rbBig("link", t("rb.share"), { id: "plan-sharing", title: t("acl.publicLink") }) : "")) : ""}
      </div>
      ${rbScrollButtons()}
      </div>
      <div id="timeline" class="timeline"></div>
    </div>
    <div id="map"></div>
    <div id="annots" class="annots"></div>
    <div id="plan-images" class="plan-images"></div>
    <div class="toolbar ws-palette" id="toolbar">
      ${
        canEdit || pub
          ? iconBtn("pan", { data: { mode: "move" }, active: true, title: t("tool.move") + hk("mapMove") }) +
            (IS_MOBILE && canEdit ? iconBtn("markerMove", { data: { mode: "markermove" }, title: t("tool.markermove") + hk("markermove") }) : "") +
            iconBtn("point", { data: { mode: "point" }, title: t("tool.point") + hk("point") }) +
            (caps.draw ? iconBtn("line", { data: { mode: "line" }, title: t("tool.line") + hk("line") }) : "") +
            (caps.draw ? iconBtn("dot", { data: { mode: "dot" }, title: t("tool.dot") + hk("dot") }) : "") +
            (caps.delete ? iconBtn("eraser", { data: { mode: "erase" }, title: t("tool.erase") + hk("erase") }) : "") +
            (caps.draw ? iconBtn("ruler", { data: { mode: "measure" }, title: t("tool.measure") + hk("measure") }) : "") +
            (caps.place ? iconBtn("textbox", { data: { mode: "text" }, title: t("tool.text") + hk("text") }) : "") +
            (caps.place ? iconBtn("marker", { id: "tool-marker", title: t("tool.marker") + hk("place") }) : "") +
            // Verweise setzen braucht nur der Missionsbau, daher eigene Gruppe; ohne Projekt gesperrt
            (access.manage
              ? `<span class="tb-sep"></span>` +
                iconBtn("spot", { id: "tool-ref", title: projectId ? t("tool.ref") : t("tool.refNoProject") })
              : "") +
            `<span class="tb-sep"></span>`
          : ""
      }
      ${iconBtn("layers", { id: "layersBtn", title: t("tool.layers") })}
      ${iconBtn("tactical", { id: "tacBtn", title: t("tool.tactical") })}
      ${pub ? "" : iconBtn("groups", { id: "orbatBtn", title: t("orbat.inPlan") })}
      ${canEdit && !pub ? iconBtn("star", { id: "tool-fav", title: t("tool.fav") + hk("fav") }) : ""}
    </div>
    ${
      canEdit || pub
        ? `<div class="fav-panel ws-palette" id="favPanel" hidden></div>
           <div class="line-style ws-palette" id="lineStyle" hidden>
             <div class="fav-head ls-head">${t("line.heading")}<span data-ls-hint="${esc(`${t("line.rmbHint")}\n${t("line.closeHint")}`)}"></span></div>
             <label>${t("line.color")}</label>
             <div id="lc" class="line-colors"></div>
             <label>${t("line.width")}</label>
             <div class="ls-range"><input type="range" id="lw" min="0" max="0" step="1" aria-label="${t("line.width")}" /><span id="lw-v"></span></div>
           </div>
           <div class="line-style ws-palette" id="dotStyle" hidden>
             <div class="fav-head ls-head">${t("dot.heading")}<span data-ls-hint="${esc(t("dot.hint"))}"></span></div>
             <label>${t("line.color")}</label>
             <div id="dc" class="line-colors" title="${t("tip.dot.color")}"></div>
             <label>${t("dot.size")}</label>
             <div class="ls-range ls-range-word" title="${t("tip.dot.size")}"><input type="range" id="dSize" min="0" max="0" step="1" aria-label="${t("dot.size")}" /><span id="dSize-v"></span></div>
             <label>${t("dot.text")}</label>
             <input type="text" id="dText" maxlength="128" placeholder="${t("dot.textPh")}" aria-label="${t("dot.text")}" title="${t("tip.dot.text")}" />
           </div>
           <div class="layer-pick ws-palette" id="layerPick" hidden>
             <label for="layerPickSel">${t("layerPick.label")}</label>
             <select id="layerPickSel" title="${t("tip.layerPick")}"></select>
           </div>`
        : ""
    }
    <div class="hud ws-palette" id="hud"><div class="hud-vals"><span class="hud-k">X</span><span class="hud-v" data-hud="x">–</span><span class="hud-k">Y</span><span class="hud-v" data-hud="y">–</span><span class="hud-k">H</span><span class="hud-v hud-h" data-hud="h">–</span></div></div>
    <div class="mk-scale ws-palette" id="mkScale" role="group" aria-label="${t("scale.title")}">
      <div class="mk-scale-row" title="${t("marker.scaleLocal")}">
        ${icon("marker", 13)}
        <input type="range" id="mkScaleIn" min="25" max="300" step="5" value="${Math.round(ctx.personalScale * 100)}" aria-label="${t("marker.scaleLocal")}" />
        <span id="mkScaleV">${Math.round(ctx.personalScale * 100)}%</span>
      </div>
      <div class="mk-scale-row" title="${t("marker.textScaleLocal")}">
        ${icon("textbox", 13)}
        <input type="range" id="mkTextScaleIn" min="25" max="300" step="5" value="${Math.round(ctx.textScale * 100)}" aria-label="${t("marker.textScaleLocal")}" />
        <span id="mkTextScaleV">${Math.round(ctx.textScale * 100)}%</span>
      </div>
    </div>
    <button class="line-done ws-palette" id="lineDone" title="${t("line.finish")}" hidden>${icon("check", 18)}</button>
    <button class="line-done line-gear ws-palette" id="strokeGear" title="${t("line.edit")}" hidden>${icon("settings", 16)}</button>
    <button class="line-done line-gear line-del ws-palette" id="strokeDel" title="${t("line.delete")}" hidden>${icon("trash", 16)}</button>
    <div class="eraser-ring" id="eraserRing" hidden></div>
    <div class="eraser-panel line-style ws-palette" id="eraserPanel" hidden>
      <div class="fav-head ls-head">${t("tool.erase").split(" – ")[0]}<span data-ls-hint="${esc(t("tip.erase.size"))}"></span></div>
      <label for="eraserSize">${t("erase.diameter")}</label>
      <div class="ls-range ls-range-word"><input type="range" id="eraserSize" min="8" max="150" step="1" /><span id="eraserInfo"></span></div>
    </div>
    <div class="navcube" id="navcube" hidden></div>
    <div class="layers-panel ws-palette" id="layersPanel" hidden></div>
    <div class="layers-panel ws-palette" id="tacPanel" hidden></div>
    <div class="layers-panel orbat-panel ws-palette" id="orbatPanel" hidden></div>
    <canvas class="grid-canvas" id="gridCanvas"></canvas>`;

  if (keptMap) root.querySelector("#map")!.replaceWith(keptMap);
  maplibregl.setWorkerUrl(mapWorkerUrl); // ab MapLibre 6 eigene Datei, die Vite mitliefert
  const host = remount?.host ?? createMapHost(new maplibregl.Map({
    container: "map",
    style: mapAssetUrl(mapId, "style.json"),
    maxPitch: 0, // 2D: nur Drehen, kein Kippen — der 3D-Schalter hebt das an
    canvasContextAttributes: { preserveDrawingBuffer: true }, // für Screenshots (toDataURL)
    attributionControl: false, // kein MapLibre-Logo / Attribution-Box
    transformRequest: (url) =>
      url.startsWith("/") || url.startsWith(location.origin) ? { url, credentials: "include" } : { url },
  }));
  const scope = host.scope(); // alles, was diese Ansicht an der Karte anmeldet
  const map = (ctx.map = scope.map);
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
  mountScaleBar(map, map.getContainer()); // eigener Maßstab unten rechts (scalebar.ts)

  // Topbar bricht je nach Fensterbreite/Zeitleiste auf mehrere Zeilen um — die
  // Karte darunter richtet sich nach der tatsächlichen Topbar-Höhe (CSS-Variable).
  // Bedienhinweise der Zeichen-Panels als Fragezeichen mit Hover-Text neben der Überschrift
  root.querySelectorAll<HTMLElement>("[data-ls-hint]").forEach((slot) => slot.replaceWith(hoverHint(slot.dataset.lsHint!)));
  // Regler in den Panels „Karte“ und „Layer“ wie im Band füllen
  for (const id of ["layersPanel", "tacPanel"]) {
    const el = root.querySelector<HTMLElement>(`#${id}`);
    if (el) autoRangeFill(el);
  }
  const topbarEl = root.querySelector<HTMLElement>(".topbar")!;
  const syncTopbarH = () => {
    if (topbarEl.classList.contains("tb-open")) return; // aufgeklapptes Mobil-Menü überdeckt die Karte nur
    root.style.setProperty("--topbar-h", `${Math.ceil(topbarEl.getBoundingClientRect().height)}px`); // inkl. Zoom (Topbar-Größe)
    map.resize();
  };
  syncTopbarH();
  const stopRibbon = wireRibbon(topbarEl);
  if (pub) {
    wireThemeSwitch(root);
    root.querySelector("#pubName")?.addEventListener("click", async () => {
      if (snap.user) return; // angemeldet: Name kommt aus dem Konto
      const name = await askGuestName(me.display_name ?? "");
      if (name && name !== me.display_name) location.reload(); // Verbindung mit neuem Namen aufbauen
    });
  }
  else wireUserMenu(topbarEl);
  const wireAccessButton = (id: string, open: () => Promise<void>) => {
    const button = topbarEl.querySelector<HTMLButtonElement>(`#${id}`);
    button?.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await open();
      } catch (error) {
        toastError(error);
      } finally {
        button.disabled = false;
      }
    });
  };
  const released = [...(snap.plan.released ?? [])];
  wireAccessButton("plan-permissions", async () => openRelease(planId, snap.plan.name, released, access));
  wireAccessButton("plan-sharing", () => openLinks(planId, snap.plan.name, access, ctx.currentPhaseId));
  const topbarRO = new ResizeObserver(syncTopbarH);
  topbarRO.observe(topbarEl);
  topbarRO.observe(root.querySelector("#timeline")!);
  window.addEventListener("resize", syncTopbarH);
  const leaving = new AbortController();
  const teardown = (keepMap: boolean): void => {
    leaving.abort();
    topbarRO.disconnect();
    stopRibbon();
    window.removeEventListener("resize", syncTopbarH);
    root.style.removeProperty("--topbar-h");
    life.abort(); // Module räumen auf, solange die Karte noch da ist
    scope.dispose();
    if (keepMap) return;
    try {
      host.map.remove(); // WebGL-Kontext freigeben
    } catch {
      /* schon entfernt */
    }
  };
  window.addEventListener("hashchange", () => teardown(false), { once: true, signal: leaving.signal });

  // Ansicht wechseln: komplett neu aufbauen (neue Rechte, wie frisch geladen), nur die Karte bleibt
  let switching = false;
  ctx.ui.switchView = async () => {
    if (switching) return;
    switching = true;
    let next: any;
    try {
      next = await api.snapshot(planId);
    } catch (error) {
      switching = false;
      return toastError(error);
    }
    if (sig.aborted) return; // inzwischen die Seite gewechselt
    teardown(true);
    try {
      await openPlanView(root, planId, me, undefined, { host, snap: next });
    } catch (error) {
      console.error(error);
      location.reload();
    }
  };

  // Kamera-Grenzen: nicht endlos von der Karte wegscrollen/-zoomen (wie ATAKmaps).
  function applyCameraBounds(): void {
    const src = (map.getStyle()?.sources ?? {}) as Record<string, { bounds?: number[] }>;
    const b = src.sat?.bounds ?? src.grid?.bounds;
    if (!b || b.length !== 4) return;
    const padX = (b[2] - b[0]) * 0.12;
    const padY = (b[3] - b[1]) * 0.12;
    map.setMaxBounds([
      [b[0] - padX, b[1] - padY],
      [b[2] + padX, b[3] + padY],
    ]);
    const cam = map.cameraForBounds(
      [
        [b[0], b[1]],
        [b[2], b[3]],
      ],
      { padding: 20 },
    );
    if (cam?.zoom) map.setMinZoom(Math.max(0, cam.zoom - 0.5));
  }
  map.on("load", applyCameraBounds);
  // Deep-Link aus dem Projekt-Verzeichnis („Auf der Karte“): #/plans/<id>?annot=<id> fliegt zur Annotation
  if (!remount) map.once("load", () => { // beim Ansichtswechsel bleibt der Ausschnitt
    const aid = location.hash.match(/[?&]annot=([0-9a-f]{32})/)?.[1];
    const a = aid ? annots.get(aid) : undefined;
    if (a) map.flyTo({ center: [a.world_x, a.world_y], essential: true });
  });
  map.on("style.load", applyCameraBounds);

  initRender(ctx);

  initLive(ctx);
  initUndo(ctx);


  initHud(ctx);

  initExport(ctx);

  root.querySelector("#help")!.addEventListener("click", openHelp);
  root.querySelector("#present")!.addEventListener("click", () => ctx.ui.startPresent());


  initTimeline(ctx);
  syncTopbarH();
  initPhaseNotes(ctx);

  await initLayers(ctx);
  initTactical(ctx);
  if (!pub) initOrbatPanel(ctx);
  initGrid(ctx);
  initSearch(ctx); // auch für Nur-Lesen-Zugriff

  if (!canEdit) {
    if (pub) {
      // Link mit Lesen: Werkzeugleiste, Zeigen und Rechtsklick-Menü wie im Plan
      initToolbar(ctx);
      initContextMenu(ctx);
    }
    // Notizen, Bilder und Bereiche gehören zum Planinhalt: auch wer nur liest, muss sie sehen
    initAreas(ctx);
    initAnnots(ctx);
    initImages(ctx);
    wirePanelView(root); // Ansicht → Bedienelemente (ohne Werkzeugleiste/Layer)
    scope.replayLoad();
    return;
  }

  initToolbar(ctx);
  initLayerPick(ctx);
  wirePanelView(root);
  initStrokes(ctx);
  initDots(ctx);
  initEraser(ctx);
  if (!pub) await initFavorites(ctx);
  initMarkers(ctx);
  initContextMenu(ctx);
  initAreas(ctx);
  initAnnots(ctx);
  initImages(ctx);
  initStarDialog(ctx);
  initMapClicks(ctx);
  scope.replayLoad(); // nach dem Verdrahten aller Module
}
