// Abgeleitete Hilfsfunktionen der Plan-Ansicht: Phasen-/Ebenen-Logik, Sichtbarkeit (Deckkraft),
// Marker-Beschriftung, Notiz-Verweise. Liest den veränderlichen Zustand immer frisch aus ctx.
import type * as maplibregl from "maplibre-gl";
import { api, type Access, type Layer, type Role, type View } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { openLightbox } from "../lightbox";
import { IMAGE_MAX_MB, readDims } from "../imagerail";
import { toast, toastError } from "../notify";
import { wireRefChips } from "../projectRefs";
import { openPlaced, placedRefOpts, projectRefOpts } from "./placed";
import { getKeybinds, keyLabel, type HotAction } from "../settings";
import { describe } from "../sidc/catalog";
import { phaseMultiHtml, readPhaseMulti, type PhaseOpt, type TplCtx } from "../sidc/layerui";
import { isTextMarker } from "../sidc/sidc";
import type { Annot, Marker, PhaseT, PlanCtx, TacAuto } from "./ctx";
import { parseNaive } from "./geo";

export type PlanModel = ReturnType<typeof createModel>;

/** Ansicht → eigene Ebene und alle angezeigten Ebenen (wie VIEWS in backend/app/rights.py). */
export const VIEW_HOME: Record<View, Layer> = { player: "player", mb: "mb", zeus: "zeus", planning: "planning" };
export const VIEW_LAYERS: Record<View, Layer[]> = {
  player: ["player", "planning", "global"],
  mb: ["mb", "planning", "global"],
  zeus: ["zeus", "mb", "player", "planning", "global"],
  planning: ["planning", "player", "mb", "zeus", "global"],
};
/** Deckkraft anderer Phasen derselben Ebene, die sich mit der gewählten überschneiden. */
export const OVERLAP_OPACITY = 0.9;
/** Rechte je Ansicht: man hat nur die Rechte der gewählten Rolle. „Spieler“ heißt für HQ: Spieler plus HQ.
 * Missionsplaner/Admin sind in jeder Ansicht die Führung dieser Rolle (schreiben, Phasen, Links);
 * alle anderen haben in einer fremden Ansicht nur, was sie dort wirklich dürfen.
 * ``lead`` ist die Rolle, mit der man in dieser Ansicht Phasen und Links anlegen darf. */
const VIEW_RIGHTS: Record<Exclude<View, "planning">, { layer: Layer; writeNeeds?: Role; lead: Role }> = {
  player: { layer: "player", writeNeeds: "hq", lead: "hq" },
  mb: { layer: "mb", lead: "mb_lead" },
  zeus: { layer: "zeus", lead: "zeus_lead" },
};
/** Die Serverrechte auf die gewählte Ansicht eingeschränkt. Die Planung behält alles. */
export function viewAccess(access: Access, view: View): Access {
  if (view === "planning" || !access.views.length) return { ...access, orbat: access.manage };
  const rule = VIEW_RIGHTS[view];
  const may = access.manage || !rule.writeNeeds || access.roles.includes(rule.writeNeeds);
  const lead = access.manage || access.roles.includes(rule.lead);
  return {
    ...access,
    write: may ? access.write.filter((l) => l === rule.layer) : [],
    phase_create: lead ? access.phase_create.filter((l) => l === rule.layer) : [],
    manage: false,
    orbat: false,
    owner: access.owner && !access.manage,
    can_link: access.can_link && lead,
    // Freigeben: Planer/Admin in der Planer-Ansicht, Ersteller in jeder
    release: access.manage ? [] : access.release,
  };
}
export const layerLabel = (l: Layer): string => t("layer." + l);

export function createModel(ctx: PlanCtx) {
  const { planId, phases, images, peers, access, projectId, tacState } = ctx;

  // Bild-Wähler für „Bild in Notiz einfügen“: Bilder der Phase zuerst, dann die übrigen des Plans;
  // neues Bild direkt hochladen und einfügen. Missionsbau-Bilder nur für Missionsbauer.
  const pickPlanImage = (phaseId: string = ctx.currentPhaseId): Promise<string | null> =>
    new Promise((resolve) => {
      const list = [...images.values()];
      const here = list.filter((i) => i.phase_id === (phaseId || null) || i.phase_id == null);
      const other = list.filter((i) => !here.includes(i));
      const tile = (i: (typeof list)[number]) =>
        `<button type="button" class="ir-pick-item" data-pick="${esc(i.id)}" title="${esc(i.caption || i.filename)}">
           <img src="${esc(api.planImageUrl(planId, i.id))}" alt="" loading="lazy" />
           <span>${esc(i.caption || i.filename)}</span></button>`;
      const group = (h: string, xs: typeof list) =>
        xs.length ? `<section class="mke-sec"><h3>${h}</h3><div class="ir-pick">${xs.map(tile).join("")}</div></section>` : "";
      const back = document.createElement("div");
      back.className = "edit-modal";
      back.innerHTML = `<div class="edit-panel mk-edit ws-palette img-pick" role="dialog" aria-modal="true" aria-labelledby="ipk-title">
        <div class="mke-head">
          <span class="mke-ic">${icon("image", 18)}</span>
          <strong id="ipk-title">${t("img.pickTitle")}</strong>
          <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
        </div>
        <div class="ipk-body">${
          list.length
            ? group(t("img.pickThisPhase"), here) + group(t("imgrail.otherPhases"), other)
            : `<div class="ipk-empty">${icon("image", 28)}<p>${t("img.pickEmpty")}</p></div>`
        }</div>
        <div class="mke-foot">
          <button type="button" data-up>${icon("upload", 15)} ${t("img.pickUpload")}</button>
          <span class="grow"></span>
          <button type="button" data-cancel>${t("common.cancel")}</button>
        </div>
        <input type="file" accept="image/*" data-file hidden />
      </div>`;
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        done(null);
      };
      const done = (v: string | null) => {
        document.removeEventListener("keydown", onKey, true);
        back.remove();
        resolve(v);
      };
      document.addEventListener("keydown", onKey, true);
      back.addEventListener("mousedown", (e) => {
        if (e.target === back) done(null);
      });
      back.querySelector("[data-x]")!.addEventListener("click", () => done(null));
      back.querySelector("[data-cancel]")!.addEventListener("click", () => done(null));
      back.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) =>
        b.addEventListener("click", () => done(b.dataset.pick!)),
      );
      const file = back.querySelector<HTMLInputElement>("[data-file]")!;
      const upBtn = back.querySelector<HTMLButtonElement>("[data-up]")!;
      upBtn.addEventListener("click", () => file.click());
      file.addEventListener("change", async () => {
        const f = file.files?.[0];
        file.value = "";
        if (!f) return;
        if (f.size > IMAGE_MAX_MB * 1024 * 1024) {
          toast(t("img.tooLarge").replace("{mb}", String(IMAGE_MAX_MB)), { kind: "error" });
          return;
        }
        upBtn.disabled = true;
        try {
          const dim = await readDims(f);
          const img = await api.uploadPlanImage(planId, f, { phase_id: phaseId || null, w: dim?.w, h: dim?.h });
          images.set(img.id, img);
          ctx.ui.refreshImageRail();
          done(img.id);
        } catch (e) {
          upBtn.disabled = false;
          toastError(e);
        }
      });
      document.body.appendChild(back);
      (back.querySelector<HTMLElement>("[data-pick]") ?? upBtn).focus();
    });

  // Notiz-Bild-Chips ({{img:id}}) mit Text füllen + Klick -> Lightbox.
  const wireNoteImageRefs = (container: HTMLElement): void => {
    container.querySelectorAll<HTMLElement>(".note-img-ref").forEach((el) => {
      const id = el.dataset.img ?? "";
      const img = images.get(id);
      if (img) el.textContent = "🖼︎ " + (img.caption || img.filename);
      el.addEventListener("click", (e) => {
        e.preventDefault();
        if (!img) return void openPlaced(ctx, "img", id); // Projektbild, das nur platziert ist
        openLightbox([
          { url: api.planImageUrl(planId, id), caption: img?.caption || img?.filename || "" },
        ]);
      });
    });
  };
  // Projekt-Verweise: gehört der Plan zu einem Projekt, werden {{…}}-Codes in Textfeldern/Phasen-Notizen
  // zu Chips (Ziele öffnen im Fenster oder neuem Tab, damit hier nichts verloren geht); sonst bleiben sie inaktiv.
  const wireRefs = (el: HTMLElement): void => {
    // Ohne Projektrechte (Zeus, Missionsbau, Link) laufen die Verweise über den Plan
    if (ctx.pub || !ctx.serverAccess.manage) void wireRefChips(el, planId, placedRefOpts(ctx));
    else if (projectId) void wireRefChips(el, projectId, projectRefOpts(ctx));
  };

  const markerInfoText = (sidc: string): string =>
    describe(ctx.langKeyBySidc.get(sidc.slice(4, 6) + sidc.slice(10, 16)));

  // Marker-Beschriftung: Name + (falls gesetzt) Modifikatoren, per Komma getrennt.
  const MOD_SLOTS: [string, (s: string) => string][] = [
    ["modifier1", (s) => s.slice(16, 18)],
    ["modifier2", (s) => s.slice(18, 20)],
    ["modifier3", (s) => s.slice(7, 8)],
    ["modifier4", (s) => s.slice(6, 7)],
  ];
  const markerModifierLabels = (sidc: string): string[] => {
    const sub = ctx.subCatBySidc.get(sidc.slice(4, 6) + sidc.slice(10, 16));
    const defs = sub && ctx.modCat ? ctx.modCat[sub] : undefined;
    if (!defs) return [];
    const out: string[] = [];
    for (const [slot, pick] of MOD_SLOTS) {
      const code = Number(pick(sidc) || "0");
      if (!code) continue;
      const opt = (defs[slot] ?? []).find((o) => Number(o.code) === code);
      if (opt?.description) out.push(opt.description);
    }
    return out;
  };
  const markerLabel = (m: Marker): string => {
    if (isTextMarker(m.sidc)) return m.unit_text || "Text";
    const base = m.unit_text || ctx.nameBySidc.get(m.sidc.slice(4, 6) + m.sidc.slice(10, 16)) || "";
    return [base, ...markerModifierLabels(m.sidc)].filter(Boolean).join(", ");
  };

  // Jede Person bekommt eine eigene, aus der User-ID abgeleitete Farbe.
  const peerColor = (uid: string): string => {
    let h = 0;
    for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) >>> 0;
    return `hsl(${Math.round((h * 137.508) % 360)} 85% 62%)`;
  };
  const upsertPeer = (uid: string, name: string, lng: number, lat: number, hl: boolean, arrow: [number, number] | null) => {
    const prev = peers.get(uid);
    const hlUntil = hl ? Infinity : prev && prev.hl === Infinity ? Date.now() + 1200 : (prev?.hl ?? 0);
    peers.set(uid, { name, lng, lat, t: Date.now(), color: peerColor(uid), hl: hlUntil, arrow });
  };

  // ── Rechte & Ebenen ──
  const rememberInherited = (o: { phase_id?: string | null; inherited?: Layer }): void => {
    if (o.inherited && o.phase_id) ctx.inheritedPhases.set(o.phase_id, o.inherited);
  };
  const phaseById = (id: string | null | undefined): PhaseT | undefined =>
    id ? phases.find((p) => p.id === id) : undefined;
  const layerOfPhase = (id: string | null | undefined): Layer | undefined =>
    id ? ctx.inheritedPhases.get(id) ?? phaseById(id)?.plane : undefined;
  // Öffentlicher Link: alle Ebenen, die er zu lesen erlaubt (VIEW_LAYERS.planning nennt alle)
  const viewLayers = (): Layer[] => VIEW_LAYERS[ctx.pub ? "planning" : ctx.view].filter((l) => access.read.includes(l));
  /** Ebenen mit eigener Spur: die Missionsplanung nur in der Planung, sonst ist sie immer da. */
  const laneLayers = (): Layer[] => viewLayers().filter((l) => ctx.view === "planning" || l !== "planning");
  /** Darf in diese Phase geschrieben werden? Geerbtes nur Planer/Admin. Ohne Phase wählt der Server. */
  const canWritePhase = (id: string | null | undefined): boolean => {
    if (!id) return access.write.length > 0;
    if (ctx.inheritedPhases.has(id) && !ctx.serverAccess.manage) return false;
    const layer = layerOfPhase(id);
    return !!layer && access.write.includes(layer);
  };
  /** ORBAT-Marker bearbeiten nur Missionsplaner und Admin. */
  /** Notizen mit freigegebenen Projektinhalten fassen nur Missionsplaner und Admin an. */
  const canWriteObj = (o: { phase_id?: string | null; orbat_node_id?: string | null; placed?: string[] }): boolean =>
    canWritePhase(o.phase_id) && (!o.orbat_node_id || !!access.orbat) && (!o.placed?.length || ctx.serverAccess.manage);
  /** Verschieben darf man zusätzlich ORBAT-Marker, deren ORBAT dafür freigegeben ist. */
  const canMoveObj = (o: { phase_id?: string | null; orbat_node_id?: string | null }): boolean =>
    canWritePhase(o.phase_id) && (!o.orbat_node_id || !!access.orbat || ctx.movableNodes.has(o.orbat_node_id));
  /** Setzen/Zeichnen in der aktuellen Phase nicht erlaubt → Hinweis zeigen. */
  const writeBlocked = (): boolean => {
    if (canWritePhase(ctx.currentPhaseId)) return false;
    toast(t("rights.noWrite"), { kind: "error" });
    return true;
  };
  const span = (p: PhaseT): { s: number; e: number } => {
    const s = p.start_at ? parseNaive(p.start_at).getTime() : 0;
    return { s, e: p.end_at ? parseNaive(p.end_at).getTime() : s + 3600e3 };
  };
  /** Nahtlos aneinander anschließende Phasen überschneiden sich nicht. */
  const overlaps = (a: PhaseT, b: PhaseT): boolean => span(a).s < span(b).e && span(b).s < span(a).e;
  /** Phasen einer Ebene in zeitlicher Folge. */
  const layerPhases = (l: Layer): PhaseT[] =>
    phases.filter((p) => p.plane === l).sort((a, b) => span(a).s - span(b).s || a.ordering - b.ordering);
  /** Ebene, in der man sich gerade bewegt (die der aktuellen Phase). */
  const currentLayer = (): Layer => phaseById(ctx.currentPhaseId)?.plane ?? VIEW_HOME[ctx.view];
  const defaultPhaseId = (): string =>
    [VIEW_HOME[ctx.view], ...laneLayers()].map((l) => layerPhases(l)[0]?.id).find(Boolean) ?? "";
  const phaseLabel = (p: PhaseT): string =>
    viewLayers().length > 2 ? `${layerLabel(p.plane)} · ${p.name}` : p.name;
  const unitAiOpacityExpr = (on: boolean): maplibregl.ExpressionSpecification =>
    on ? ["get", "opacity"] : ["*", ["get", "opacity"], ["match", ["get", "labelcat"], "default", 0, 1]];

  const autoLayerOf = (sidc: string): TacAuto | null => {
    if (isTextMarker(sidc)) return null;
    const id = sidc[3];
    if (id === "2" || id === "3") return "bluefor";
    if (id === "5" || id === "6" || id === "7" || id === "8") return "redfor";
    if (id === "4") return "civgreen";
    return "unknown";
  };
  const tacVis = (key: string): number => {
    const st = tacState[key];
    if (!st || ctx.shot) return 1;
    return st.on === false ? 0 : Math.max(0, Math.min(100, st.op ?? 100)) / 100;
  };
  const tacOpacity = (sidc: string | null, layerId: string | null | undefined): number => {
    const a = sidc ? autoLayerOf(sidc) : null;
    return (a ? tacVis("auto:" + a) : 1) * (layerId && ctx.tacLayers.some((l) => l.id === layerId) ? tacVis(layerId) : 1);
  };
  // Phasen derselben Ebene zur Mehrfach-Auswahl
  const samePlanePhases = (pid: string | null | undefined): PhaseOpt[] => {
    const layer = layerOfPhase(pid) ?? currentLayer();
    return selectablePhases().filter((p) => p.plane === layer).map((p) => ({ id: p.id, name: p.name }));
  };
  // Phasen, die ich zuordnen darf: beschreibbare Phasen der gezeigten Ebenen
  const selectablePhases = (): PhaseT[] =>
    phases.filter((p) => viewLayers().includes(p.plane) && access.write.includes(p.plane));
  // Mehrfach-Phasen-Auswahl in einem Container: folgt der gewählten Hauptphase, speichert über set()
  const bindXPhases = (
    host: HTMLElement,
    getPid: () => string | null,
    get: () => string[],
    set: (v: string[]) => void,
  ): (() => void) => {
    const render = (): void => {
      const pid = getPid();
      const opts = samePlanePhases(pid);
      const valid = get().filter((x) => x !== pid && opts.some((p) => p.id === x));
      set(valid);
      host.innerHTML = phaseMultiHtml("data-xphases", opts, valid, pid);
      host.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((cb) =>
        cb.addEventListener("change", () => set(readPhaseMulti(host, "data-xphases"))),
      );
    };
    render();
    return render;
  };
  // `live`: tatsächliche Ansicht auch während einer Aufnahme (Klicks, Listen, Notizen im DOM)
  const multiPhaseOpacity = (pid: string | null | undefined, extras?: string[], live = false): number =>
    Math.max(phaseOpacityOf(pid, live), ...(extras ?? []).map((x) => phaseOpacityOf(x, live)));
  const tplCtx = (): TplCtx => ({
    layers: ctx.tacLayers.map((l) => ({ id: l.id, name: l.name })),
    layerId: ctx.activeLayerId, // Vorauswahl aus dem Panel „Taktischer Layer“
    phases: samePlanePhases(ctx.currentPhaseId),
    phaseId: ctx.currentPhaseId,
    allPhases: selectablePhases().map((p) => ({ id: p.id, name: phaseLabel(p) })),
    planePhases: samePlanePhases,
  });

  // Deckkraft-Quelle: 1 = voll, 0 = unsichtbar, sonst der Regler (fremde Phasen bzw. fremde Ebene)
  const phaseOpacitySource = (phaseId: string | null | undefined): number | "outOpacity" | Layer => {
    if (phaseId == null) return 1;
    const layer = layerOfPhase(phaseId);
    if (!layer || !viewLayers().includes(layer)) return 0;
    const home = currentLayer();
    // Geerbtes ist voll deckend, bis man den Regler der Ebene selbst verstellt
    if (ctx.inheritedPhases.has(phaseId))
      return layer === home || localStorage.getItem("sidc_layerop_" + layer) == null ? 1 : layer;
    // Missionsplanung ist außerhalb der Planung für alle immer da (ein Regler, keine Zeitprüfung)
    if (layer === "global" || (layer === "planning" && ctx.view !== "planning")) return "global";
    if (phaseId === ctx.currentPhaseId) return 1;
    const cur = phaseById(ctx.currentPhaseId);
    const other = phaseById(phaseId);
    const together = !!cur && !!other && overlaps(cur, other);
    if (layer === home) return together ? OVERLAP_OPACITY : "outOpacity";
    if (together) return layer;
    // Ohne Überschneidung: die Planung sieht alles, Zeus sieht die fremde Ebene nicht
    return ctx.view === "planning" ? "outOpacity" : 0;
  };
  /** Spieler-Ansicht der ersten Spieler-Phase, ohne persönliche Regler: für das gemeinsame Vorschaubild. */
  const playerOpacity = (phaseId: string | null | undefined): number => {
    if (phaseId == null) return 1;
    const layer = layerOfPhase(phaseId);
    if (!layer || !VIEW_LAYERS.player.includes(layer)) return 0;
    const first = layerPhases("player")[0];
    if (layer !== "player" || ctx.inheritedPhases.has(phaseId) || phaseId === first?.id) return 1;
    const own = phaseById(phaseId);
    return own && first && overlaps(own, first) ? OVERLAP_OPACITY : 0.2;
  };
  const phaseOpacityOf = (phaseId: string | null | undefined, live = false): number => {
    if (ctx.shot && !live) return playerOpacity(phaseId);
    const source = phaseOpacitySource(phaseId);
    if (typeof source === "number") return source;
    const percent = source === "outOpacity" ? ctx.outOpacity : ctx.layerOpacity[source];
    return Math.max(0, Math.min(100, percent)) / 100;
  };
  const phaseOpacity = (m: Marker, live = false): number =>
    multiPhaseOpacity(m.phase_id, m.extra_phase_ids, live) *
    (m.released ? 0.6 : 1) *
    tacOpacity(m.sidc, m.layer_id);
  const phaseNameOf = (id: string | null): string => {
    if (!id) return t("phase.global");
    if (ctx.inheritedPhases.has(id)) return layerLabel(ctx.inheritedPhases.get(id)!);
    return phaseById(id)?.name ?? "—";
  };
  // Hotkey-Hinweis " (Taste)" für Tooltips, aus den (änderbaren) Nutzer-Keybinds.
  const hk = (action: HotAction): string => {
    const k = getKeybinds()[action];
    return k ? ` (${keyLabel(k)})` : "";
  };
  // Messlinie sichtbar? (Phase/Ebene wie Phasenlinien, plus taktischer Layer)
  const measureVisible = (ml: { phase_id: string | null; extra_phase_ids: string[]; layer_id: string | null }): boolean =>
    multiPhaseOpacity(ml.phase_id, ml.extra_phase_ids) * tacOpacity(null, ml.layer_id) > 0;

  const annotOpacity = (a: Annot, live = false): number => multiPhaseOpacity(a.phase_id, a.extra_phase_ids, live);

  return {
    pickPlanImage,
    wireNoteImageRefs,
    wireRefs,
    markerInfoText,
    markerModifierLabels,
    markerLabel,
    upsertPeer,
    rememberInherited,
    phaseById,
    layerOfPhase,
    viewLayers,
    laneLayers,
    canWritePhase,
    canWriteObj,
    canMoveObj,
    writeBlocked,
    overlaps,
    layerPhases,
    currentLayer,
    defaultPhaseId,
    phaseLabel,
    unitAiOpacityExpr,
    tacVis,
    tacOpacity,
    samePlanePhases,
    selectablePhases,
    bindXPhases,
    multiPhaseOpacity,
    tplCtx,
    phaseOpacityOf,
    phaseOpacitySource,
    phaseOpacity,
    phaseNameOf,
    hk,
    measureVisible,
    annotOpacity,
  };
}
