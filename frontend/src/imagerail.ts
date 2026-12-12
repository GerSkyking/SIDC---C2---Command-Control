// Rechte, ausklappbare Bild-Sidebar für die Planansicht. Listet die Bilder der
// aktuellen Phase/Ebene, erlaubt Upload, Beschriftung, Platzieren und Löschen
// (Phase, Beschreibung und Skalierung ändert man am platzierten Bild auf der Karte). Klick aufs Thumbnail öffnet die Lightbox.
import { api, type ImagePlacement, type Layer, type PlanImage } from "./api";
import { t } from "./i18n";
import { icon } from "./icons";
import { esc } from "./esc";
import { confirmDialog, toast, toastError } from "./notify";
import type { LightboxItem } from "./lightbox";
import { type ImgPanelPhase } from "./imagePanel";

/** MIME-Type für die Drag&Drop-Nutzlast (Sidebar -> Karte). */
export const IMAGE_DND_TYPE = "application/x-sidc-image";

export interface ImageRailCtx {
  planId: string;
  images: Map<string, PlanImage>;
  placements: Map<string, ImagePlacement>;
  phases: ImgPanelPhase[];
  viewLayers: () => Layer[];
  layerOf: (phaseId: string | null | undefined) => Layer | undefined;
  canEdit: boolean;
  imageMaxMb: number;
  getCurrentPhaseId: () => string;
  send: (m: { type: string; [k: string]: unknown }) => void;
  map: { getCenter(): { lng: number; lat: number }; getZoom(): number };
  onOpenLightbox: (items: LightboxItem[], start?: number) => void;
}

export interface ImageRail {
  refresh: () => void;
}

const OPEN_KEY = "sidc_imgrail_open";

export function mountImageRail(root: HTMLElement, ctx: ImageRailCtx): ImageRail {
  const rail = document.createElement("aside");
  rail.className = "img-rail ws-palette";
  let open = false;
  try {
    open = localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    /* ignore */
  }

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/gif,image/webp";
  fileInput.hidden = true;

  rail.innerHTML = `
    <div class="ir-head">
      <strong>${t("imgrail.title")}</strong>
      <span class="grow"></span>
      ${ctx.canEdit ? `<button class="icon-btn" data-ir-up title="${t("imgrail.upload")}">${icon("plus", 16)}</button>` : ""}
      <button class="icon-btn" data-ir-close title="${t("lightbox.close")}">${icon("chevron", 16)}</button>
    </div>
    <div class="ir-list"></div>`;
  rail.appendChild(fileInput);
  root.appendChild(rail);

  // Toggle-Griff am rechten Rand
  const tab = document.createElement("button");
  tab.className = "img-rail-tab ws-palette";
  tab.title = t("imgrail.toggle");
  tab.innerHTML = `${icon("back", 16)}<span>${t("imgrail.title")}</span>`; // "<" = Leiste ausklappen (sie fährt von rechts herein)
  root.appendChild(tab);

  const listEl = rail.querySelector<HTMLElement>(".ir-list")!;

  const apply = () => {
    rail.classList.toggle("open", open);
    tab.classList.toggle("hidden", open);
    document.body.classList.toggle("rail-open", open);
    document.dispatchEvent(new Event("sidc-rail"));
    try {
      localStorage.setItem(OPEN_KEY, open ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  const setOpen = (v: boolean) => {
    open = v;
    apply();
    if (open) render();
  };
  tab.addEventListener("click", () => setOpen(true));
  rail.querySelector("[data-ir-close]")!.addEventListener("click", () => setOpen(false));
  rail.querySelector("[data-ir-up]")?.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", async () => {
    const f = fileInput.files?.[0];
    fileInput.value = "";
    if (!f) return;
    if (f.size > ctx.imageMaxMb * 1024 * 1024) {
      toast(t("img.tooLarge").replace("{mb}", String(ctx.imageMaxMb)), { kind: "error" });
      return;
    }
    try {
      const dim = await readDims(f);
      const img = await api.uploadPlanImage(ctx.planId, f, {
        phase_id: ctx.getCurrentPhaseId() || null,
        w: dim?.w,
        h: dim?.h,
      });
      // Server broadcastet image.upsert an alle Peers (auch uns) -> Liste aktualisiert sich.
      ctx.images.set(img.id, img);
      render();
    } catch (e) {
      toastError(e);
    }
  });

  // Alle Bilder, deren Phase in der aktuellen Ansicht vorkommt (der Server liefert nur Lesbares)
  function visibleImages(): PlanImage[] {
    const layers = ctx.viewLayers();
    return [...ctx.images.values()].filter((i) => {
      const layer = ctx.layerOf(i.phase_id);
      return !layer || layers.includes(layer);
    });
  }

  function currentList(): PlanImage[] {
    const pid = ctx.getCurrentPhaseId();
    return visibleImages().filter((i) => i.phase_id === (pid || null) || i.phase_id == null);
  }

  /** Bilder anderer Phasen, nach Ebene gruppiert (in der Reihenfolge der Ansicht). */
  function otherGroups(): { layer: Layer; items: PlanImage[] }[] {
    const pid = ctx.getCurrentPhaseId();
    const other = visibleImages().filter((i) => i.phase_id && i.phase_id !== (pid || null));
    return ctx.viewLayers()
      .map((layer) => ({ layer, items: other.filter((i) => ctx.layerOf(i.phase_id) === layer) }))
      .filter((g) => g.items.length);
  }

  // Reihenfolge, in der die Lightbox beim Klick "vor/zurück" blättert — alle
  // sichtbaren Bilder über alle Gruppen hinweg, in Anzeige-Reihenfolge.
  function flatOrder(): PlanImage[] {
    return [...currentList(), ...otherGroups().flatMap((g) => g.items)];
  }

  function phaseName(id: string | null): string {
    return ctx.phases.find((p) => p.id === id)?.name ?? "";
  }

  function rowHtml(i: PlanImage, faded: boolean): string {
    return `<div class="ir-item${faded ? " ir-other" : ""}" data-iid="${esc(i.id)}">
      <img class="ir-thumb" src="${esc(api.planImageUrl(ctx.planId, i.id))}" alt="${esc(i.caption || i.filename)}"
        tabindex="0" role="button" loading="lazy" data-ir-open ${ctx.canEdit ? 'draggable="true" data-ir-drag' : ""}
        title="${ctx.canEdit ? esc(t("imgrail.dragHint")) + " · " : ""}${esc(t("tip.img.open"))}" />
      <div class="ir-meta">
        <div class="ir-name-row">
          ${
            ctx.canEdit
              ? `<input class="ir-cap" data-ir-cap value="${esc(i.caption)}" placeholder="${t("img.caption")}" title="${t("img.captionHint")}" />`
              : `<div class="ir-cap-ro">${esc(i.caption || i.filename)}</div>`
          }
          ${ctx.canEdit ? `<button class="icon-btn" data-ir-place title="${t("img.placeHere")}" aria-label="${t("img.placeHere")}">${icon("marker", 14)}</button>
          <button class="icon-btn danger" data-ir-del title="${t("img.delete")}" aria-label="${t("img.delete")}">${icon("trash", 14)}</button>` : ""}
        </div>
        ${faded && i.phase_id ? `<div class="ir-phase-badge" title="${t("tip.img.otherPhase")}">${esc(phaseName(i.phase_id))}</div>` : ""}
      </div>
    </div>`;
  }

  function wireRow(row: HTMLElement): void {
    const id = row.dataset.iid!;
    row.querySelector("[data-ir-open]")?.addEventListener("keydown", (e) => {
      const k = (e as KeyboardEvent).key;
      if (k === "Enter" || k === " ") {
        e.preventDefault();
        (e.currentTarget as HTMLElement).click();
      }
    });
    row.querySelector("[data-ir-open]")?.addEventListener("click", () => {
      const order = flatOrder();
      const items = order.map((x) => ({
        url: api.planImageUrl(ctx.planId, x.id),
        caption: x.caption || x.filename,
        note: x.note,
      }));
      ctx.onOpenLightbox(items, order.findIndex((x) => x.id === id));
    });
    row.querySelector<HTMLImageElement>("[data-ir-drag]")?.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData(IMAGE_DND_TYPE, id);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
    });
    row.querySelector<HTMLInputElement>("[data-ir-cap]")?.addEventListener("change", (e) => {
      const v = (e.target as HTMLInputElement).value;
      const cur = ctx.images.get(id);
      if (cur) cur.caption = v;
      ctx.send({ type: "image.modify", id, data: { caption: v, phase_id: cur?.phase_id ?? null } });
    });
    row.querySelector("[data-ir-place]")?.addEventListener("click", () => {
      const c = ctx.map.getCenter();
      ctx.send({
        type: "placement.create",
        data: { image_id: id, phase_id: ctx.getCurrentPhaseId() || null, world_x: c.lng, world_y: c.lat, ref_zoom: ctx.map.getZoom() },
      });
    });
    row.querySelector("[data-ir-del]")?.addEventListener("click", async () => {
      if (!(await confirmDialog(t("img.deleteConfirm"), { danger: true, trash: true, okLabel: t("common.delete") }))) return;
      ctx.send({ type: "image.delete", id });
      render();
    });
  }

  function render(): void {
    if (!open) return;
    const current = currentList();
    const groups = otherGroups();
    if (!current.length && !groups.length) {
      listEl.innerHTML = `<p class="muted" style="padding:.6rem">${t("imgrail.empty")}</p>`;
      return;
    }
    const sections: string[] = [];
    sections.push(current.map((i) => rowHtml(i, false)).join(""));
    if (groups.length) {
      sections.push(`<div class="ir-sep"><span>${t("imgrail.otherPhases")}</span></div>`);
      for (const g of groups) {
        sections.push(`<div class="ir-group-title">${t("layer." + g.layer)}</div>`);
        sections.push(g.items.map((i) => rowHtml(i, true)).join(""));
      }
    }
    listEl.innerHTML = sections.join("");
    listEl.querySelectorAll<HTMLElement>(".ir-item").forEach(wireRow);
  }

  apply();
  render();

  return { refresh: render };
}

/** Größte erlaubte Bilddatei in MB (Bildleiste und Notiz-Bildwähler). */
export const IMAGE_MAX_MB = 10;

export function readDims(f: File): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(f);
    const im = new Image();
    im.onload = () => {
      resolve({ w: im.naturalWidth, h: im.naturalHeight });
      URL.revokeObjectURL(url);
    };
    im.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(url);
    };
    im.src = url;
  });
}
