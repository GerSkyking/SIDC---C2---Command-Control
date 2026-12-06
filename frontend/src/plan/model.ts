// Abgeleitete Hilfsfunktionen der Plan-Ansicht: Phasen-/Ebenen-Logik, Sichtbarkeit (Deckkraft),
// Marker-Beschriftung, Notiz-Verweise. Liest den veränderlichen Zustand immer frisch aus ctx.
import type * as maplibregl from "maplibre-gl";
import { api } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { openLightbox } from "../lightbox";
import { IMAGE_MAX_MB, readDims } from "../imagerail";
import { toast, toastError } from "../notify";
import { wireRefChips, type WireOpts } from "../projectRefs";
import { getKeybinds, keyLabel, type HotAction } from "../settings";
import { describe } from "../sidc/catalog";
import { phaseMultiHtml, readPhaseMulti, type PhaseOpt, type TplCtx } from "../sidc/layerui";
import { isTextMarker } from "../sidc/sidc";
import type { Annot, Marker, PhaseT, PlanCtx, TacAuto } from "./ctx";
import { parseUtc } from "./geo";

export type PlanModel = ReturnType<typeof createModel>;

export function createModel(ctx: PlanCtx) {
  const { planId, phases, images, peers, isMB, projectId, tacState } = ctx;

  // Bild-Wähler für „Bild in Notiz einfügen“: Bilder der Phase zuerst, dann die übrigen des Plans;
  // neues Bild direkt hochladen und einfügen. Missionsbau-Bilder nur für Missionsbauer.
  const pickPlanImage = (phaseId: string = ctx.currentPhaseId): Promise<string | null> =>
    new Promise((resolve) => {
      const builderIds = new Set(phases.filter((p) => p.plane === "builder").map((p) => p.id));
      const list = [...images.values()].filter((i) => isMB || !i.phase_id || !builderIds.has(i.phase_id));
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
        openLightbox([
          { url: api.planImageUrl(planId, id), caption: img?.caption || img?.filename || "" },
        ]);
      });
    });
  };
  // Projekt-Verweise: gehört der Plan zu einem Projekt, werden {{…}}-Codes in Textfeldern/Phasen-Notizen
  // zu Chips (Ziele öffnen in neuem Tab, damit hier nichts verloren geht); sonst bleiben sie inaktiv.
  const refOpts: WireOpts = { newTab: true, skipImg: true, onPlace: (m, n) => ctx.ui.flyToPlace(m, n) };
  const wireRefs = (el: HTMLElement): void => {
    if (projectId) void wireRefChips(el, projectId, refOpts);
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

  const isNotesPhase = (p: PhaseT | undefined): boolean => p?.role === "notes";
  const isBuilderPhase = (id: string | null | undefined): boolean =>
    !!id && phases.some((p) => p.id === id && p.plane === "builder");
  // Die an eine gesperrte Spieler-Phase (aktuell nur "Base") gekoppelte Missionsbau-
  // "Spiegel"-Phase ist für ALLE dauerhaft sichtbar (Server liefert sie non-MB-Usern
  // ohnehin mit) — Bearbeiten bleibt server- wie clientseitig Missionsbauern vorbehalten.
  const isReleasedBuilderPhase = (id: string | null | undefined): boolean => {
    const p = id ? phases.find((x) => x.id === id) : undefined;
    if (!p || p.plane !== "builder") return false;
    if (p.player_released) return true;
    const parent = phases.find((x) => x.id === p.parent_id);
    return !!parent?.locked && (p.sub_ordering ?? 0) === 0; // nur die Base-Phase, wie im Server (live.py)
  };
  const phasePlane = (id: string | null | undefined): "player" | "builder" | "zeus" =>
    phases.find((p) => p.id === id)?.plane ?? "player";
  const playerPhases = (): PhaseT[] => phases.filter((p) => (p.plane ?? "player") === "player");
  const builderChildren = (playerId: string): PhaseT[] =>
    phases
      .filter((p) => p.plane === "builder" && p.parent_id === playerId)
      .sort((a, b) => (a.sub_ordering ?? 0) - (b.sub_ordering ?? 0));

  // Zeusphasen (eigener Phasentyp, parallel zur Spielerphase). Die frühere Zeus-Freigabe je Missionsbau-Phase hat keine Wirkung
  // mehr (Zeus sieht alle Missionsbauphasen); die Felder bleiben als Hook für eine spätere Einschränkung.
  const zeusChildren = (playerId: string): PhaseT[] =>
    phases
      .filter((p) => p.plane === "zeus" && p.parent_id === playerId)
      .sort((a, b) => (a.sub_ordering ?? 0) - (b.sub_ordering ?? 0));
  // Darf ich in Phasen dieses Typs bearbeiten? (Rolle; die Plan-ACL kommt zusätzlich — der Server setzt beides durch)
  const canEditPlane = (plane: "player" | "builder" | "zeus"): boolean =>
    plane === "player" ? ctx.can.editPlayer : plane === "builder" ? ctx.can.editBuilder : ctx.can.editZeus;
  // Phasenstruktur (Name, Zeit, Löschen): Spielerphasen nur mit player_phase.create (HQ), sonst wie canEditPlane
  const canEditPhase = (plane: "player" | "builder" | "zeus"): boolean =>
    plane === "player" ? ctx.can.createPlayerPhase : canEditPlane(plane);
  // Aktuelle Phase gehört zu einem Phasentyp, den ich nicht bearbeiten darf → nichts setzen/zeichnen.
  // Base der Spieler (gesperrte Spielerphase) ist für alle schreibgeschützt: der Inhalt kommt aus der Missionsbau-Base.
  const isPlayerBase = (id: string | null | undefined): boolean => {
    const p = phases.find((x) => x.id === id);
    return !!p && (p.plane ?? "player") === "player" && !!p.locked;
  };
  const currentPhaseWritable = (): boolean =>
    canEditPlane(phasePlane(ctx.currentPhaseId)) && !isPlayerBase(ctx.currentPhaseId);
  // Ein Objekt ist nur in „seiner“ Ebene änderbar: Inhalte einer M-Planungs-Phase (auch die für Spieler freigegebenen,
  // „wirkt wie Base“) sind in der Spieler- und Zeus-Ansicht schreibgeschützt; dazu Spieler-Base und fehlendes Ebenenrecht.
  const elementReadonly = (phaseId: string | null | undefined, extra?: string[]): boolean =>
    [phaseId, ...(extra ?? [])].some((id) => {
      if (!id) return false;
      const plane = phasePlane(id);
      return !canEditPlane(plane) || isPlayerBase(id) || (plane === "builder" && ctx.actAs !== "builder");
    });
  const planeBlocked = (): boolean => {
    if (currentPhaseWritable()) return false;
    toast(t(isPlayerBase(ctx.currentPhaseId) ? "phase.baseReadonly" : "phase.noPlaneRight"), { kind: "error" });
    return true;
  };
  const activePlayerId = (): string => {
    const cur = phases.find((p) => p.id === ctx.currentPhaseId);
    return cur?.plane === "builder" || cur?.plane === "zeus" ? cur.parent_id ?? "" : ctx.currentPhaseId;
  };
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
    if (!st) return 1;
    return st.on === false ? 0 : Math.max(0, Math.min(100, st.op ?? 100)) / 100;
  };
  const tacOpacity = (sidc: string | null, layerId: string | null | undefined): number => {
    const a = sidc ? autoLayerOf(sidc) : null;
    return (a ? tacVis("auto:" + a) : 1) * (layerId && ctx.tacLayers.some((l) => l.id === layerId) ? tacVis(layerId) : 1);
  };
  // Phasen derselben Ebene (Spieler/Missionsbau) zur Mehrfach-Auswahl
  const samePlanePhases = (pid: string | null | undefined): PhaseOpt[] => {
    const plane = phasePlane(pid);
    return phases
      .filter((p) => !isNotesPhase(p) && (p.plane ?? "player") === plane)
      .map((p) => ({ id: p.id, name: p.name, builder: p.plane === "builder" }));
  };
  // Phasen, die ich sehen darf: Spielerphasen immer, Missionsbau-/Zeusphasen je nach Rolle
  const selectablePhases = (): PhaseT[] =>
    phases.filter(
      (p) => !isNotesPhase(p) && (p.plane === "builder" ? ctx.can.viewBuilder : p.plane === "zeus" ? ctx.can.viewZeus : true),
    );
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
  const multiPhaseOpacity = (pid: string | null | undefined, extras?: string[]): number =>
    Math.max(phaseOpacityOf(pid), ...(extras ?? []).map((x) => phaseOpacityOf(x)));
  const tplCtx = (): TplCtx => ({
    layers: ctx.tacLayers.map((l) => ({ id: l.id, name: l.name })),
    layerId: ctx.activeLayerId, // Vorauswahl aus dem Panel „Taktischer Layer“
    phases: samePlanePhases(ctx.currentPhaseId),
    phaseId: ctx.currentPhaseId,
    allPhases: selectablePhases().map((p) => ({ id: p.id, name: p.name, builder: p.plane === "builder" })),
    planePhases: samePlanePhases,
  });

  const phaseOpacitySource = (phaseId: string | null | undefined): number | "outOpacity" | "crossOpacity" => {
    if (phaseId == null) return 1;
    const plane = phasePlane(phaseId);
    const view = ctx.actAs;
    // Phasentypen, die ich gar nicht sehen darf
    // (für Spieler freigegebene Missionsbau-Phasen sind davon ausgenommen: sie werden vom Server nur geliefert, wenn sichtbar)
    if ((plane === "builder" && !ctx.can.viewBuilder && !isReleasedBuilderPhase(phaseId)) || (plane === "zeus" && !ctx.can.viewZeus)) return 0;
    // Freigegebene Base-Missionsbau-Phase: immer voll sichtbar, auch in der
    // echten Spieler-Vorschau — unabhängig von der aktuell gewählten Phase.
    // Base der Spieler: Inhalt ist der Spiegel der M-Planungs-Base (z. B. freigegebene ORBAT-Marker) → gleicher Regler
    if (view === "player" && isPlayerBase(phaseId)) return "crossOpacity";
    // Für Spieler freigegebene Phasen samt Base (gehört organisatorisch zur Planung): in der Spieler-Ansicht folgt die Darstellung
    // dem Regler „M-Planung“; in den anderen Ansichten gelten die normalen Regeln (eigene Phase voll, andere Phasen gedimmt)
    if (plane === "builder" && isReleasedBuilderPhase(phaseId) && view === "player") return "crossOpacity";
    // Feste Ebene „Karten-Notizen“: ohne Phasen-Abdunklung, solange sie in der aktuellen Ansicht überhaupt sichtbar ist
    if (isNotesPhase(phases.find((x) => x.id === phaseId))) return view === "builder" ? 1 : 0;
    // Spieler-Ansicht = echte Spieler-Vorschau: Missionsbau- und Zeusinhalte weg
    if (view === "player" && plane !== "player") return 0;
    // Zeusphasen nur in der Zeus-Ansicht
    if (plane === "zeus" && view !== "zeus") return 0;
    // Zeus-Ansicht: Spielerinhalt der aktiven Phase voll, Missionsbau gedimmt, eigene Phasen voll
    if (view === "zeus" && plane === "player") return phaseId === activePlayerId() || phaseId === ctx.currentPhaseId ? 1 : "outOpacity";
    if (view === "zeus" && plane === "builder") return "crossOpacity";
    if (plane !== view) return "crossOpacity"; // andere Ebene
    if (phaseId === ctx.currentPhaseId) return 1;
    return "outOpacity"; // Fremdphase (gleiche Ebene)
  };
  const phaseOpacityOf = (phaseId: string | null | undefined): number => {
    const source = phaseOpacitySource(phaseId);
    return typeof source === "number" ? source : Math.max(0, Math.min(100, ctx[source])) / 100;
  };
  const phaseOpacity = (m: Marker): number =>
    Math.max(phaseOpacityOf(m.phase_id), ...(m.extra_phase_ids ?? []).map((x) => phaseOpacityOf(x))) *
    (m.released ? 0.6 : 1) *
    tacOpacity(m.sidc, m.layer_id);
  const phaseNameOf = (id: string | null): string => {
    const ph = id ? phases.find((p) => p.id === id) : undefined;
    if (!id) return t("phase.global");
    // Für Spieler freigegebene Missionsbau-Phase: erscheint als die Spieler-Phase darüber
    if (ph && ph.plane === "builder" && !isMB) return phases.find((p) => p.id === ph.parent_id)?.name ?? ph.name;
    return ph?.name ?? "—";
  };
  // Hotkey-Hinweis " (Taste)" für Tooltips, aus den (änderbaren) Nutzer-Keybinds.
  const hk = (action: HotAction): string => {
    const k = getKeybinds()[action];
    return k ? ` (${keyLabel(k)})` : "";
  };
  // Messlinie sichtbar? (Phase/Ebene wie Phasenlinien, plus taktischer Layer)
  const measureVisible = (ml: { phase_id: string | null; extra_phase_ids: string[]; layer_id: string | null }): boolean =>
    multiPhaseOpacity(ml.phase_id, ml.extra_phase_ids) * tacOpacity(null, ml.layer_id) > 0;

  // Einzelfreigabe für Zeus: aktiv, solange keine Frist gesetzt ist oder sie noch nicht abgelaufen ist.
  const annotZeusOpen = (a: Annot): boolean =>
    !!a.zeus_released && (!a.zeus_until || parseUtc(a.zeus_until) > Date.now());
  // Karten-Notiz = Pin auf der festen Ebene; Zeus kennt die Ebene selbst nicht (nur die freigegebenen Pins).
  const isNotesAnnot = (a: Annot): boolean =>
    isNotesPhase(phases.find((x) => x.id === a.phase_id)) ||
    (!!a.phase_id && !phases.some((x) => x.id === a.phase_id) && !!a.zeus_released);
  const annotOpacity = (a: Annot): number => {
    if (isNotesAnnot(a)) {
      // Layer „Missionsbau-Notizen“: der Missionsbau sieht ihn in jeder Ansicht (pink markiert, im Layer-Menü abschaltbar)
      return ctx.can.viewBuilder ? tacVis("mbnotes") : 0;
    }
    return multiPhaseOpacity(a.phase_id, a.extra_phase_ids);
  };

  return {
    pickPlanImage,
    wireNoteImageRefs,
    wireRefs,
    markerInfoText,
    markerModifierLabels,
    markerLabel,
    upsertPeer,
    isNotesPhase,
    isBuilderPhase,
    playerPhases,
    builderChildren,
    phasePlane,
    canEditPlane,
    canEditPhase,
    currentPhaseWritable,
    isPlayerBase,
    elementReadonly,
    zeusChildren,
    planeBlocked,
    activePlayerId,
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
    annotZeusOpen,
    isNotesAnnot,
    annotOpacity,
  };
}
