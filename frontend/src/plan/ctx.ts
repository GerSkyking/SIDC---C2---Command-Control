// Gemeinsamer Zustand der Plan-Ansicht (plan.ts + Module in plan/).
//
// Regeln:
//  - Feste Werte (map, socket, Daten-Maps, phases-Array, model …) ändern ihre Identität nie und
//    dürfen in einem Modul per Destrukturierung übernommen werden.
//  - Veränderlicher Zustand (mode, currentPhaseId, actAs …) wird IMMER über `ctx.<feld>` gelesen
//    und geschrieben — nie in eine lokale Variable kopieren, sonst hält das Modul eine veraltete Kopie.
//  - Funktionen, die ein Modul anderen bereitstellt, hängen an `ctx.ui` und werden IMMER als
//    `ctx.ui.<name>()` aufgerufen (Standard: No-op, bis das Modul initialisiert ist).
//  - Werkzeuge melden ihren Karten-Klick in `ctx.tools[mode]` an (siehe interaction.ts).
import type { Extras } from "../sidc/amplifiers";
import type * as maplibregl from "maplibre-gl";
import type { Access, ImagePlacement, Layer, Me, Orbat, Phase, PlanImage, View } from "../api";
import type { ModifierCatalog, PhaseLineStyle } from "../sidc/catalog";
import type { Calibration } from "../sidc/sidc";
import type { MarkerTemplate } from "../sidc/wizard";
import type { PlanSocket } from "../ws";
import type { PlanModel } from "./model";

export interface Marker {
  id: string;
  world_x: number;
  world_y: number;
  sidc: string;
  unit_text: string;
  ai_text: string;
  extras?: Extras;
  channel?: string;
  author?: string;
  locked: boolean;
  timestamp_visible?: boolean;
  rotation_degrees: number;
  icon_rotation: number;
  scale?: number;
  tint?: string;
  phase_id: string | null;
  extra_phase_ids?: string[];
  layer_id: string | null;
  orbat_node_id?: string | null;
  orbat_strength?: number;
  released?: boolean;
  /** aus einem anderen Plan geerbt: Ebene, unter der es erscheint */
  inherited?: Layer;
  linked_group_id: number;
  point_index: number;
  line_color: number;
  line_width: number;
  /** Bereich um den Marker (Linie/Fläche) */
  area?: AnnotArea | null;
}
export interface Stroke {
  id: string;
  points: [number, number][];
  color: number;
  width: number;
  phase_id?: string | null;
  extra_phase_ids?: string[];
  layer_id?: string | null;
  channel?: string;
  /** Benannte Fläche: geschlossene Linie (Punkte offen gespeichert, ohne wiederholten Startpunkt). */
  closed?: boolean;
  name?: string;
  sidc?: string;
  /** Schraffur-Füllung (Standard an) */
  fill?: boolean;
  /** Füllmuster ("diag" | "vert" | "horiz" | "cross" | "solid") und Stärke in % */
  fill_pattern?: string;
  fill_strength?: number;
  /** Art: "phaseline" (Linie/Fläche) oder "dot" (einfacher Punkt: 1 Punkt, width = Größe, name = Text) */
  kind?: string;
  /** Zusatztext zum Flächen-Symbol */
  ai_text?: string;
  /** Ersteller (Anzeigename), vom Server angereichert */
  author?: string | null;
  inherited?: Layer;
}
export type Mode = "move" | "markermove" | "point" | "line" | "dot" | "erase" | "place" | "measure" | "text" | "ref" | "area";
/** Stern-Pin auf der Karte (Farbe per CSS: gelb = für alle, pink = nur Missionsbau). */
export const STAR_SVG =
  '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M12 2.2l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z"/></svg>';

// Touch-Gerät erkannt → "Marker verschieben" als Werkzeug anzeigen (am Desktop genügt die mittlere Maustaste).
export const IS_MOBILE =
  /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent) ||
  (matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints > 0);

export interface Annot {
  id: string;
  phase_id: string | null;
  extra_phase_ids?: string[];
  world_x: number;
  world_y: number;
  text: string;
  width: number;
  height?: number;
  scale_fixed?: boolean;
  ref_zoom?: number;
  inherited?: Layer;
  area?: AnnotArea | null; // Bereich um den Pin
  color?: string; // eigene Stern-Farbe "#rrggbb" (leer = Standard)
  placed?: string[]; // freigegebene Projektinhalte ("doc:<id>" …), schreibt nur der Server
}
/** Bereich um einen Pin: offene Linie oder (closed) schraffierte Fläche, Punkte als [lng, lat]. */
export interface AnnotArea {
  pts: [number, number][];
  closed: boolean;
  /** optionaler Stil: Farbe "#rrggbb", Füllmuster, Stärke in % */
  color?: string;
  pattern?: string;
  strength?: number;
  /** Linienbreite (Standard 2,5) und Füllung an/aus (Standard an) */
  width?: number;
  fill?: boolean;
}
/** Farben der Bereiche: wie die Sterne (gelb = alle, pink = nur Missionsbau). */
export const AREA_COL = { mb: "#ff2d95", all: "#ffc21a" };
export const AREA_CLOSE_PX = 12; // so nah am Startpunkt = Fläche schließen
export const AREA_MAX_POINTS = 200; // wie im Backend

// Phasen / Zeitstrahl: jede Phase gehört zu genau einer Ebene (Spieler, Missionsbau, Zeus, Planung, Global)
export type PhaseT = Phase;

// ── Taktische Layer: Auto-Layer nach Identität + eigene Layer pro Plan ──
export interface TacLayer {
  id: string;
  name: string;
  color: number;
  ordering: number;
  is_default?: boolean;
}
export type TacAuto = "bluefor" | "redfor" | "civgreen" | "unknown";
export const TAC_AUTO: TacAuto[] = ["bluefor", "redfor", "civgreen", "unknown"];

// hl: Zeitstempel bis zu dem der Punkt gelb hervorgehoben ist (Infinity = Linksklick gehalten);
// arrow: Startpunkt des Pfeils, solange diese Person rechts klickt+zieht.
export type Peer = { name: string; lng: number; lat: number; t: number; color: string; hl: number; arrow: [number, number] | null };

export interface Cmd {
  undo: () => void;
  redo: () => void;
}
export type Span = { s: number; e: number };
export type LngLat2 = [number, number];

/** Kartenort aus locations.json (siehe layers.ts). */
export interface PlaceInfo {
  name: string;
  names: string[];
  lng: number;
  lat: number;
}

/** Karten-Klick eines Werkzeugs (nach der gemeinsamen Linien-Auswahl, siehe interaction.ts). */
export interface ToolHandlers {
  click?: (e: maplibregl.MapMouseEvent) => void;
}

/** Funktionen, die Module einander bereitstellen (spät gebunden, Standard = No-op). */
export interface PlanUi {
  // render.ts
  refreshMarkers: () => Promise<void>;
  refreshStrokes: () => void;
  /** Karten-Beschriftungen/Höhenlinien unter markierten Flächen abdunkeln (layers.ts) */
  refreshMapDim: () => void;
  refreshDir: () => void;
  redrawMarkersOnly: () => void;
  refreshChains: () => void;
  refreshStrokeVerts: () => void;
  setEditStroke: (id: string | null) => void;
  editPts: () => LngLat2[] | undefined;
  refreshPeers: () => void;
  // live.ts
  resync: () => Promise<void>;
  // undo.ts
  pushCmd: (c: Cmd) => void;
  doUndo: () => void;
  doRedo: () => void;
  // hud.ts
  resetPointer: () => void;
  sampleElevation: (lng: number, lat: number) => number | null;
  // timeline.ts
  renderTimeline: () => void;
  applyPhase: () => void;
  selectPhase: (id: string) => void;
  stepPhase: (dir: number) => void;
  startPresent: () => void;
  /** Plan-Ansicht mit der gewählten Ansicht neu aufbauen (Karte bleibt). */
  switchView: () => Promise<void>;
  patchPhaseTimes: (id: string, s: number, e: number) => void;
  computeSpans: () => Map<string, Span>;
  // phaseNotes.ts
  toggleNotesWin: () => void;
  repaintNotesTimes: () => void;
  // layers.ts
  flyToPlace: (mid: string, name: string) => boolean;
  /** Kartenorte (für die Suche): Anzeigename, alle Sprachvarianten, Position. */
  listPlaces: () => PlaceInfo[];
  belowTopbar: () => number;
  placeNextToTool: (panel: HTMLElement, btn: HTMLElement) => void;
  // tactical.ts
  /** Taktischen Layer (auto:<x>, Layer-ID oder "mbnotes") sichtbar schalten. */
  showTacLayer: (key: string) => void;
  // orbatPanel.ts
  ensureOrbatCache: () => Promise<void>;
  /** Fenster „Einheit bearbeiten“ aus dem ORBAT (nur Missionsplaner/Admin) */
  /** false = Einheit ist nicht (mehr) in diesem Plan */
  editOrbatNode: (nodeId: string, extra?: { label: string; run: () => void }) => Promise<boolean>;
  // grid.ts
  updateGrid: () => void;
  // toolbar.ts
  setMode: (m: Mode) => void;
  modeCursor: (m?: Mode) => string;
  syncDragPan: () => void;
  applyCaps: () => void;
  // strokes.ts
  positionLineDone: () => void;
  redrawMeasure: () => void;
  commitMeasure: () => void;
  finishLine: () => void;
  cancelLine: () => void;
  refreshLineDraft: () => void;
  /** Server hat einen Stroke mit dieser cid angelegt (Undo/Redo der Anlage). */
  strokeCommitted: (cid: string, id: string) => void;
  /** Stroke anlegen / Felder ändern / löschen — jeweils mit Undo/Redo. */
  commitStroke: (data: Record<string, unknown>) => void;
  modifyStroke: (id: string, data: Record<string, unknown>) => void;
  deleteStroke: (id: string) => void;
  // dots.ts
  /** Punkt-Panel beim Wechsel ins Punkt-Werkzeug auf die aktuelle Phase setzen. */
  syncDotPanel: () => void;
  placeDot: (pos: LngLat2) => void;
  openDotSettings: (id: string) => void;
  // markers.ts
  placeMarker: (pos: LngLat2, tpl: MarkerTemplate) => void;
  startPlaceAt: (pos: LngLat2) => void;
  openEditPanel: (m: Marker) => Promise<void>;
  // favorites.ts
  reloadFavs: () => Promise<void>;
  // annots.ts
  renderAnnots: () => void;
  positionAnnots: () => void;
  openAnnotEditor: (id: string, isNew?: boolean) => void;
  annotVisHtml: (a: Pick<Annot, "phase_id" | "extra_phase_ids">, mke?: boolean) => string;
  wireAnnotVis: (host: HTMLElement) => void;
  readAnnotVis: (host: HTMLElement, a: Annot | null) => Record<string, unknown>;
  starColorHtml: (cur: string) => string;
  starColorMke: (cur: string) => string;
  wireStarColor: (host: HTMLElement) => void;
  readStarColor: (host: HTMLElement) => string;
  createAnnotAt: (pos: LngLat2) => void;
  // areas.ts
  refreshAreas: () => void;
  renderAreaBar: () => void;
  startAreaDraw: (aid: string) => void;
  setEditArea: (id: string | null) => void;
  canEditArea: (a: Annot | Marker | undefined) => boolean;
  shiftMarkerArea: (m: Marker, lng: number, lat: number) => void;
  // images.ts
  renderMapImages: () => void;
  positionImages: () => void;
  refreshImageRail: () => void;
}

const noop = (): void => {};
const noopAsync = async (): Promise<void> => {};

export function createUi(): PlanUi {
  return {
    refreshMarkers: noopAsync,
    refreshStrokes: noop,
    refreshMapDim: noop,
    refreshDir: noop,
    redrawMarkersOnly: noop,
    refreshChains: noop,
    refreshStrokeVerts: noop,
    setEditStroke: noop,
    editPts: () => undefined,
    refreshPeers: noop,
    resync: noopAsync,
    pushCmd: noop,
    doUndo: noop,
    doRedo: noop,
    resetPointer: noop,
    sampleElevation: () => null,
    renderTimeline: noop,
    applyPhase: noop,
    selectPhase: noop,
    stepPhase: noop,
    startPresent: noop,
    switchView: noopAsync,
    patchPhaseTimes: noop,
    computeSpans: () => new Map(),
    toggleNotesWin: noop,
    repaintNotesTimes: noop,
    flyToPlace: () => false,
    listPlaces: () => [],
    belowTopbar: () => 54,
    placeNextToTool: noop,
    showTacLayer: noop,
    ensureOrbatCache: noopAsync,
    editOrbatNode: async () => false,
    updateGrid: noop,
    setMode: noop,
    modeCursor: () => "",
    syncDragPan: noop,
    applyCaps: noop,
    positionLineDone: noop,
    redrawMeasure: noop,
    commitMeasure: noop,
    finishLine: noop,
    cancelLine: noop,
    refreshLineDraft: noop,
    strokeCommitted: noop,
    commitStroke: noop,
    modifyStroke: noop,
    deleteStroke: noop,
    syncDotPanel: noop,
    placeDot: noop,
    openDotSettings: noop,
    placeMarker: noop,
    startPlaceAt: noop,
    openEditPanel: noopAsync,
    reloadFavs: noopAsync,
    renderAnnots: noop,
    positionAnnots: noop,
    openAnnotEditor: noop,
    annotVisHtml: () => "",
    wireAnnotVis: noop,
    readAnnotVis: () => ({}),
    createAnnotAt: noop,
    starColorHtml: () => "",
    starColorMke: () => "",
    wireStarColor: noop,
    readStarColor: () => "",
    refreshAreas: noop,
    renderAreaBar: noop,
    startAreaDraw: noop,
    setEditArea: noop,
    canEditArea: () => false,
    shiftMarkerArea: noop,
    renderMapImages: noop,
    positionImages: noop,
    refreshImageRail: noop,
  };
}

export type LineColor = PhaseLineStyle["colors"][number];

export interface InheritedSource {
  layer: Layer;
  phase_id: string;
  phase_name: string;
  plan_name: string;
}

export interface PlanCtx {
  // ── feste Werte ──
  root: HTMLElement;
  planId: string;
  me: Me;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  snap: any;
  mapId: string;
  cal: Calibration | null;
  markers: Map<string, Marker>;
  strokes: Map<string, Stroke>;
  annots: Map<string, Annot>;
  images: Map<string, PlanImage>;
  placements: Map<string, ImagePlacement>;
  /** Phasen-Liste — wird nur in place verändert (push/splice/sort), nie neu zugewiesen. */
  phases: PhaseT[];
  projectId: string | null;
  /** Rechte in diesem Plan (bei Änderungen lädt die Ansicht neu) */
  /** Rechte in der gewählten Ansicht */
  access: Access;
  /** Rechte laut Server, unabhängig von der Ansicht */
  serverAccess: Access;
  /** Gesetzt, wenn die Ansicht über einen öffentlichen Link läuft */
  pub: { token: string } | null;
  canEdit: boolean;
  /** phase_id → Ebene für geerbte Inhalte (deren Phasen liegen in anderen Plänen) */
  inheritedPhases: Map<string, Layer>;
  /** Herkunft geerbter Phasen (nur Planer/Admin) und die gewählte Zielphase für Neues ("" = aktuelle Phase). */
  /** ORBAT-Einheiten, deren Marker man verschieben (nicht ändern) darf */
  movableNodes: Set<string>;
  inheritedSources: InheritedSource[];
  originTarget: string;
  caps: { place: boolean; move: boolean; delete: boolean; draw: boolean };
  lineColors: LineColor[];
  lineWidths: { width: number; isDefault: boolean }[];
  modCat: ModifierCatalog | null;
  subCatBySidc: Map<string, string>;
  nameBySidc: Map<string, string>;
  langKeyBySidc: Map<string, string>;
  /** Alle document/window-Listener der Plan-Ansicht hängen an diesem Signal (Abbau bei hashchange). */
  sig: AbortSignal;
  map: maplibregl.Map;
  socket: PlanSocket;
  peers: Map<string, Peer>;
  /** z. B. Notiz-Fenster bei Phasenwechsel */
  phaseListeners: (() => void)[];
  layerListeners: (() => void)[];
  tacKey: string;
  tacState: Record<string, { on?: boolean; op?: number }>;
  baseLayerVisible: Record<string, boolean>;
  /** Terrain-/Enfusion-Overlays müssen UNTER "strokes" liegen → warten, bis render.ts den Layer angelegt hat. */
  strokesLayer: { ready: Promise<void>; done: () => void };
  /** Stern-Dialog: „Danach Bereich zeichnen“ je cid, bis der Server den Pin bestätigt. */
  pendingStarArea: Set<string>;
  /** Marker-Anlege-cids, nach denen gleich ein Bereich gezeichnet werden soll */
  pendingMarkerArea: Set<string>;
  model: PlanModel;
  ui: PlanUi;
  tools: Partial<Record<Mode, ToolHandlers>>;

  // ── veränderlicher Zustand (immer über ctx lesen/schreiben) ──
  mode: Mode;
  pending: MarkerTemplate | null;
  is3D: boolean;
  currentPhaseId: string;
  /** Ansicht: Spieler / Missionsbau / Zeus / Planer */
  view: View;
  /** Aufnahme des Vorschaubilds läuft: die Karte zeichnet so lange die Spieler-Ansicht, die Oberfläche bleibt */
  shot: boolean;
  lineColor: number;
  lineWidth: number;
  outOpacity: number;
  /** Sichtbarkeit fremder Ebenen in % */
  layerOpacity: Record<Layer, number>;
  personalScale: number;
  textScale: number;
  showUnitAiLabels: boolean;
  showMarkerInfo: boolean;
  tacLayers: TacLayer[];
  /** Taktischer Layer für neue Elemente (null = Auto), gewählt im Panel „Taktischer Layer“. */
  activeLayerId: string | null;
  planOrbatCache: Orbat[];
  hoverLngLat: { lng: number; lat: number } | null;
  hoverMarkerId: string | null;
  // Linien / Lineal
  measureActive: LngLat2[];
  measureCursor: LngLat2 | null;
  measurePhaseId: string | null;
  editStrokeId: string | null;
  linePts: LngLat2[];
  lineCursor: LngLat2 | null; // Mauszeiger für die Vorschau-Linie
  linePhaseId: string | null;
  vertTouchDrag: boolean;
  // Marker setzen: erst Position klicken, dann Wizard (awaitingPos = warte auf den Positions-Klick)
  chainGroup: number | null;
  chainIndex: number;
  /** Position des zuletzt gesetzten Marker-Kettenpunkts (Anker für Haken/Papierkorb) */
  chainLast: LngLat2 | null;
  awaitingPos: boolean;
  pendingPos: LngLat2 | null;
  /** Marker wird gerade gezogen */
  dragId: string | null;
  // Annotationen / Bereiche / Bilder
  annotResizingId: string | null;
  pendingAnnotCid: string | null;
  areaDraft: { aid: string; pts: LngLat2[] } | null;
  areaCursor: LngLat2 | null;
  editAreaId: string | null;
  imgResizingId: string | null;
}

/** Alle Punkte einer Marker-Linie (gleiche linked_group_id, z. B. Phase Line), nach point_index —
 * sonst nur der Marker selbst. Eine solche Linie gilt beim Bearbeiten und Löschen als ein Objekt. */
export function markerChain(markers: Map<string, Marker>, m: Marker): Marker[] {
  if (m.linked_group_id == null || m.linked_group_id < 0) return [m];
  const list = [...markers.values()].filter((x) => x.linked_group_id === m.linked_group_id);
  return list.length ? list.sort((a, b) => a.point_index - b.point_index) : [m];
}
