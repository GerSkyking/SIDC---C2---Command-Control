// Plan-Ansicht: Karte + Werkzeugleiste + HUD + Marker/Zeichnen/Präsenz live.
// Nähert sich der ATAKmaps-UI an (D:\Mods\ATAKmaps).
//
// Dieses Gerüst lädt den Plan, baut den gemeinsamen Kontext (plan/ctx.ts) und die Seite auf und startet
// die Feature-Module unter plan/ in fester Reihenfolge (die Reihenfolge bestimmt, in welcher Reihenfolge
// Karten-/Dokument-Listener registriert werden — siehe Kommentare bei den init-Aufrufen).
import * as maplibregl from "maplibre-gl";
import { openAclEditor } from "./acl";
import { api, can as can_, type ImagePlacement, type Me, type PlanImage } from "./api";
import { loadAllMarkers, loadModifiers, loadPhaseLineStyle, loadTranslations, translate } from "./sidc/catalog";
import type { Calibration } from "./sidc/sidc";
import { openHelp } from "./help";
import { t } from "./i18n";
import { icon } from "./icons";
import { promptDialog, toastError } from "./notify";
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
  type ActAs,
  type PlaneCaps,
  type Annot,
  type Marker,
  type Peer,
  type PhaseT,
  type PlanCtx,
  type Stroke,
  type TacLayer,
} from "./plan/ctx";
import { createModel, type PlanModel } from "./plan/model";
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
  role: "user",
  can_create_plans_effective: false,
  is_mission_builder_effective: false,
};
export async function openPlanView(root: HTMLElement, planIdArg: string, meArg: Me | null, pub?: PubOpen): Promise<void> {
  const me: Me = meArg ?? (pub?.name ? { ...GUEST, display_name: pub.name } : GUEST);
  if (pub) {
    pubMode.token = pub.token;
    pubMode.name = pub.name ?? "";
    pubMode.rights = {
      edit: !!pub.snap.rights?.edit, builder: !!pub.snap.rights?.builder, zeus: !!pub.snap.rights?.zeus,
      audience: pub.snap.audience === "builder" || pub.snap.audience === "zeus" ? pub.snap.audience : "player",
    };
    window.addEventListener("hashchange", () => (pubMode.token = ""), { once: true });
  }
  const snap = pub ? pub.snap : await api.snapshot(planIdArg);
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
  // `/plans` listet nur Pläne ohne Projekt; Projekt-Pläne stehen in `/plans/in-projects`.
  const myPlan = pub
    ? undefined
    : projectId
      ? (await api.plansInProjects()).find((p) => p.id === planId)
      : (await api.plans()).find((p) => p.id === planId);
  // Öffentliche Links: die Rechte des Links (Zeigen / Verschieben / Bearbeiten) bestimmen, welche Werkzeuge es gibt;
  // die Oberfläche ist dieselbe wie im Plan, der Server setzt die Rechte durch.
  const pr = pubMode.rights;
  const canEdit = pub ? pr.edit : myPlan?.level === "editor" || myPlan?.level === "owner";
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
  const caps = pub
    ? { place: pr.edit, move: pr.edit, delete: pr.edit, draw: pr.edit }
    : { place: canEdit, move: canEdit, delete: canEdit, draw: canEdit };

  const isMB: boolean = pub ? pr.builder : !!me.is_mission_builder_effective;
  // Rollen × Phasentyp: erster Stand aus /auth/me bzw. der Link-Zielgruppe; der Live-Socket (hello.perm) liefert den
  // für diesen Plan gültigen Stand (inkl. Projekt-Missionsplaner). Der Server setzt alles durch.
  const roleSet = new Set(me.roles ?? []);
  const can: PlaneCaps = pub
    ? {
        viewBuilder: pr.audience !== "player", viewZeus: pr.audience === "zeus", editPlayer: pr.edit && pr.audience !== "zeus",
        editBuilder: pr.builder, editZeus: pr.zeus, createPlayerPhase: false,
      }
    : {
        viewBuilder: isMB || roleSet.has("builder_viewer") || roleSet.has("zeus"),
        viewZeus: isMB || can_(me, "zeus_phase.view"),
        editPlayer: isMB || can_(me, "player_phase.edit"),
        editBuilder: isMB || can_(me, "builder_phase.edit"),
        editZeus: isMB || can_(me, "zeus_phase.edit"),
        createPlayerPhase: can_(me, "player_phase.create"),
        orbat: isMB || can_(me, "orbat.access"),
      };
  const phases: PhaseT[] = [...(snap.phases ?? [])].sort(
    (a: PhaseT, b: PhaseT) => a.ordering - b.ordering || (a.sub_ordering ?? 0) - (b.sub_ordering ?? 0),
  );
  let outOpacity = Number(localStorage.getItem("sidc_phaseopacity") ?? "20"); // % fremde Phasen
  if (!Number.isFinite(outOpacity)) outOpacity = 20;
  let crossOpacity = Number(localStorage.getItem("sidc_crossopacity") ?? "20"); // % andere Ebene
  if (!Number.isFinite(crossOpacity)) crossOpacity = 20;
  let zeusPlayerOpacity = Number(localStorage.getItem("sidc_zeusplayeropacity") ?? "20");
  if (!Number.isFinite(zeusPlayerOpacity)) zeusPlayerOpacity = 20;
  let zeusBuilderOpacity = Number(localStorage.getItem("sidc_zeusbuilderopacity") ?? "20");
  if (!Number.isFinite(zeusBuilderOpacity)) zeusBuilderOpacity = 20;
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
    myPlan,
    canEdit,
    isMB,
    can,
    caps,
    lineColors,
    lineWidths,
    modCat,
    subCatBySidc,
    nameBySidc,
    langKeyBySidc,
    sig,
    map: null as unknown as maplibregl.Map, // wird direkt nach dem Seitenaufbau gesetzt
    socket: pub ? new PlanSocket(planId, `/public/plans/${pub.token}/live?name=${encodeURIComponent(pub.name ?? "")}`) : new PlanSocket(planId),
    pub: pub ? { token: pub.token, rights: pubMode.rights } : null,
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
    pendingStarZeus: new Map(),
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
    actAs: (() => {
      // Missionsbau/Missionsplanung starten in der Missionsbau-Ebene, alle anderen in der zuletzt gewählten
      if (can.editBuilder) return "builder";
      if (can.editZeus && !can.editPlayer) return "zeus"; // nur Zeusphasen bearbeitbar → direkt dort
      const v = localStorage.getItem(`sidc_actas_${planId}`);
      return v === "builder" && can.viewBuilder ? "builder" : v === "zeus" && can.viewZeus ? "zeus" : "player";
    })() as ActAs,
    lineColor: (lineColors.find((c) => c.isDefault) ?? lineColors[0]).packedColor,
    lineWidth: (lineWidths.find((w) => w.isDefault) ?? lineWidths[0]).width,
    outOpacity,
    crossOpacity,
    zeusPlayerOpacity,
    zeusBuilderOpacity,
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
  const { playerPhases, hk } = ctx.model;
  // Vorauswahl: die erste Phase der aktiven Ebene, die ich bearbeiten kann (nicht die gesperrte Base, nicht die Notiz-Ebene);
  // erst wenn es keine gibt, die Base bzw. die erste Phase
  const firstWritable = phases.find((p) => !p.locked && !ctx.model.isNotesPhase(p) && (p.plane ?? "player") === ctx.actAs && ctx.model.canEditPlane(ctx.actAs));
  const firstPlayer = playerPhases().find((p) => !p.locked) ?? playerPhases()[0];
  ctx.currentPhaseId = firstWritable?.id ?? firstPlayer?.id ?? phases[0]?.id ?? "";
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
            <span class="badge" title="${pub ? t("tip.pub.badge") : t("plan.yourRole")}">${pub ? t(pr.builder ? "plan.publicBuilder" : pr.edit ? "plan.publicEdit" : "plan.public") : esc(myPlan?.level ?? "?")}</span>
          </div>
          <div class="pt-controls">
            <span class="presence" id="presence" ${pub ? "hidden" : ""}></span>
            ${iconBtn("search", { id: "planSearchBtn", title: t("search.openKey") })}
            ${iconBtn("help", { id: "help", title: t("help.open") })}
            ${pub ? `<button type="button" class="user-menu-btn" id="pubName" title="${esc(t("pub.nameChange"))}" aria-label="${esc(t("pub.nameChange"))}: ${esc(me.display_name || "")}">${icon("users", 16)}<span class="user-menu-name">${esc(me.display_name || "")}</span>${icon("edit", 14)}</button>` + themeSwitch() : userMenu(me)}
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
        ${(() => {
          // Berechtigungen: Plan-Owner. Freigabelinks: mit sharing.*-Recht (Missionsplanung, HQ für Spieler, Real Admin), auch als Mitarbeitende; der Server prüft dasselbe
          const owner = myPlan?.level === "owner";
          const share =
            (owner || myPlan?.level === "editor") &&
            (isMB || (["player", "builder", "zeus"] as const).some((a) => can_(me, `sharing.${a}.create`)));
          if (!owner && !share) return "";
          return rbGroup("rb.g.sharing",
            (owner ? rbBig("users", t("rb.permissions"), { id: "plan-permissions", title: t("plans.sharesHint") }) : "") +
            (share ? rbBig("link", t("rb.share"), { id: "plan-sharing", title: t("acl.publicLink") }) : ""));
        })()}
      </div>
      ${rbScrollButtons()}
      </div>
      <div id="timeline" class="timeline"></div>
    </div>
    <div id="map"></div>
    <div id="annots" class="annots"></div>
    <div id="plan-images" class="plan-images"></div>
    <div class="toolbar ws-palette" id="toolbar">
      ${iconBtn("pan", { data: { mode: "move" }, active: true, title: t("tool.move") + hk("mapMove") })}
      ${iconBtn("point", { data: { mode: "point" }, title: t("tool.point") + hk("point") })}
      ${
        canEdit || pub
          ? (IS_MOBILE && canEdit ? iconBtn("markerMove", { data: { mode: "markermove" }, title: t("tool.markermove") + hk("markermove") }) : "") +
            (caps.draw ? iconBtn("line", { data: { mode: "line" }, title: t("tool.line") + hk("line") }) : "") +
            (caps.draw ? iconBtn("dot", { data: { mode: "dot" }, title: t("tool.dot") + hk("dot") }) : "") +
            (caps.delete ? iconBtn("eraser", { data: { mode: "erase" }, title: t("tool.erase") + hk("erase") }) : "") +
            (caps.draw ? iconBtn("ruler", { data: { mode: "measure" }, title: t("tool.measure") + hk("measure") }) : "") +
            (caps.place ? iconBtn("textbox", { data: { mode: "text" }, title: t("tool.text") + hk("text") }) : "") +
            (caps.place ? iconBtn("marker", { id: "tool-marker", title: t("tool.marker") + hk("place") }) : "") +
            // Verweise setzen braucht nur der Missionsbau, daher eigene Gruppe; ohne Projekt gesperrt
            (isMB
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

  const map = (ctx.map = new maplibregl.Map({
    container: "map",
    style: mapAssetUrl(mapId, "style.json"),
    maxPitch: 0, // 2D: nur Drehen, kein Kippen — der 3D-Schalter hebt das an
    canvasContextAttributes: { preserveDrawingBuffer: true }, // für Screenshots (toDataURL)
    attributionControl: false, // kein MapLibre-Logo / Attribution-Box
    transformRequest: (url) =>
      url.startsWith("/") || url.startsWith(location.origin) ? { url, credentials: "include" } : { url },
  }));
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
      const v = await promptDialog(t("pub.nameAsk"), { title: t("pub.nameTitle"), value: me.display_name ?? "", okLabel: t("common.save"), required: true });
      const name = (v ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
      if (!name || name === me.display_name) return;
      try { sessionStorage.setItem("pubname:" + pub.token, name); } catch { /* ignore */ }
      location.reload(); // Name gilt für Zeiger und neue Objekte: Verbindung mit neuem Namen aufbauen
    });
  }
  else wireUserMenu(topbarEl);
  const wireAccessButton = (id: string, mode: "permissions" | "sharing") => {
    const button = topbarEl.querySelector<HTMLButtonElement>(`#${id}`);
    button?.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await openAclEditor(planId, snap.plan.name, mode, () => button.focus());
      } catch (error) {
        toastError(error);
      } finally {
        button.disabled = false;
      }
    });
  };
  wireAccessButton("plan-permissions", "permissions");
  wireAccessButton("plan-sharing", "sharing");
  const topbarRO = new ResizeObserver(syncTopbarH);
  topbarRO.observe(topbarEl);
  topbarRO.observe(root.querySelector("#timeline")!);
  window.addEventListener("resize", syncTopbarH);
  window.addEventListener(
    "hashchange",
    () => {
      topbarRO.disconnect();
      stopRibbon();
      window.removeEventListener("resize", syncTopbarH);
      root.style.removeProperty("--topbar-h");
      life.abort();
      try {
        map.remove(); // WebGL-Kontext freigeben
      } catch {
        /* schon entfernt */
      }
    },
    { once: true },
  );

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
  map.once("load", () => {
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
    wirePanelView(root); // Ansicht → Bedienelemente (ohne Werkzeugleiste/Layer)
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
}
