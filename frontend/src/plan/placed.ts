// Platzierte Projektinhalte: lesen über den Plan statt über das Projekt (Zeus, Missionsbau,
// öffentliche Links). Planer und Admin springen weiter direkt ins Projekt.
import { api, type PlacedItem } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { renderMarkdown } from "../md";
import { formDialog, toast } from "../notify";
import type { RefInfo, WireOpts } from "../projectRefs";
import type { PlanCtx } from "./ctx";

export async function openPlaced(ctx: PlanCtx, type: string, id: string): Promise<void> {
  let item: PlacedItem;
  try {
    item = await api.placedItem(ctx.planId, type, id, ctx.pub?.token);
  } catch {
    toast(t("ref.unavailableHint"), { kind: "error" });
    return;
  }
  const image = /^data:image\//.test(item.image) ? `<img src="${esc(item.image)}" alt="${esc(item.label)}" style="max-width:100%">` : "";
  formDialog({
    title: item.label || t("ref.type." + item.type),
    body: `<div class="notes-view">${image}${item.text ? renderMarkdown(item.text) : ""}</div>`,
  });
}

/** Chip-Verhalten über den Plan: nur, was in ihm platziert und hier sichtbar ist. */
export function placedRefOpts(ctx: PlanCtx): WireOpts {
  return {
    skipImg: true,
    onPlace: (map, name) => ctx.ui.flyToPlace(map, name),
    onOpen: (type, id) => void openPlaced(ctx, type, id),
    resolve: async (refs): Promise<RefInfo[]> => {
      const list = await api.placedList(ctx.planId, ctx.pub?.token);
      const found = new Map(list.map((x) => [`${x.type}|${x.id}`, x.label]));
      return refs.map((r) =>
        r.type === "place"
          ? { ...r, label: r.id.slice(r.id.indexOf(":") + 1), ok: true }
          : { ...r, label: found.get(`${r.type}|${r.id}`) ?? "", ok: found.has(`${r.type}|${r.id}`) });
    },
  };
}
