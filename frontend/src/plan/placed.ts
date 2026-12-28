// Platzierte Projektinhalte im Plan: Fenster zum Lesen, dazu die eigene Seite in einem neuen Browserfenster.
import { api, type PlacedItem } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { formDialog, toast } from "../notify";
import { mountPlaced, placedHref, type PlacedSource, resolvePlaced } from "../placedView";
import type { WireOpts } from "../projectRefs";
import type { PlanCtx } from "./ctx";

const sourceOf = (ctx: PlanCtx): PlacedSource => ({ planId: ctx.planId, token: ctx.pub?.token });

/** Adresse des Originals im Projekt (nur für Planer und Admins). */
function projectHref(ctx: PlanCtx, type: string, id: string): string {
  const base = `#/projects/${ctx.projectId}`;
  if (type === "plan") return `#/plans/${id}`;
  if (type === "task") return `${base}/tasks?task=${id}`;
  if (type === "note") return `${base}/whiteboard?note=${id}`;
  return `${base}/files?${type}=${id}`;
}
const openTab = (href: string): void => void window.open(`${location.pathname}${location.search}${href}`, "_blank", "noopener");

export async function openPlaced(ctx: PlanCtx, type: string, id: string): Promise<void> {
  const src = sourceOf(ctx);
  const own = !ctx.pub && ctx.serverAccess.manage && !!ctx.projectId;
  let item: PlacedItem;
  try {
    item = await api.placedItem(src.planId, type, id, src.token);
  } catch {
    // Steht nur in einer Phasen-Notiz, ist also nicht platziert: Planer kommen über das Projekt hin
    if (own) return openTab(projectHref(ctx, type, id));
    toast(t("ref.unavailableHint"), { kind: "error" });
    return;
  }
  const { dialog } = formDialog({
    title: item.label.replace(/\.md$/i, "") || t("ref.type." + item.type),
    cls: "placed-dlg",
    body: `<div class="notes-view" data-body></div>
      <p class="placed-links"><a href="${placedHref(src, type, id)}" target="_blank" rel="noopener">${icon("monitor", 14)} ${t("placed.window")}</a>
        ${own ? `<a href="${projectHref(ctx, type, id)}" target="_blank" rel="noopener">${icon("edit", 14)} ${t("placed.inProject")}</a>` : ""}</p>`,
  });
  await mountPlaced(dialog.querySelector<HTMLElement>("[data-body]")!, src, item, placedRefOpts(ctx));
}

/** Chip-Verhalten über den Plan: nur, was in ihm platziert und hier sichtbar ist. */
export function placedRefOpts(ctx: PlanCtx): WireOpts {
  return {
    skipImg: true,
    onPlace: (map, name) => ctx.ui.flyToPlace(map, name),
    onOpen: (type, id) => void openPlaced(ctx, type, id),
    resolve: (refs) => resolvePlaced(sourceOf(ctx), refs),
  };
}

/** Planer und Admins: Dateien im Fenster lesen, alles andere gleich im Projekt öffnen. */
export function projectRefOpts(ctx: PlanCtx): WireOpts {
  return {
    skipImg: true,
    onPlace: (map, name) => ctx.ui.flyToPlace(map, name),
    onOpen: (type, id) => (type === "doc" ? void openPlaced(ctx, type, id) : openTab(projectHref(ctx, type, id))),
  };
}
