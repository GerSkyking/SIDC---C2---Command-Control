// Panel „Taktischer Layer“: eine gemeinsame Auswahl für alle neuen Elemente (Linie, Punkt, Messlinie,
// Vorauswahl im Marker-Assistenten). Steht dauerhaft auf der Karte wie die Koordinatenanzeige, verschiebbar
// und einrastbar. Nur sichtbar, wenn der Plan eigene taktische Layer hat. Auswahl je Plan im Browser gemerkt.
import { esc } from "../esc";
import { t } from "../i18n";
import { makeMovable } from "../movable";
import { registerViewPanel } from "./panelView";
import type { PlanCtx } from "./ctx";

export function initLayerPick(ctx: PlanCtx): void {
  const { root, planId, layerListeners } = ctx;
  const panel = root.querySelector<HTMLDivElement>("#layerPick");
  const sel = root.querySelector<HTMLSelectElement>("#layerPickSel");
  if (!panel || !sel) return;
  const KEY = `sidc_active_layer_${planId}`;
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && ctx.tacLayers.some((l) => l.id === saved)) ctx.activeLayerId = saved;
  } catch {
    /* ignore */
  }
  const persist = () => {
    try {
      if (ctx.activeLayerId) localStorage.setItem(KEY, ctx.activeLayerId);
      else localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  };
  const fill = () => {
    if (ctx.activeLayerId && !ctx.tacLayers.some((l) => l.id === ctx.activeLayerId)) {
      ctx.activeLayerId = null; // Layer wurde gelöscht
      persist();
    }
    sel.innerHTML =
      `<option value="">${t("tac.autoOpt")}</option>` +
      ctx.tacLayers.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join("");
    sel.value = ctx.activeLayerId ?? "";
    panel.hidden = ctx.tacLayers.length === 0;
  };
  fill();
  layerListeners.push(fill);
  sel.addEventListener("change", () => {
    ctx.activeLayerId = sel.value || null;
    persist();
  });
  // Standard: rechts neben der unten links eingerasteten Anzeigegröße (gleiche Unterkante); ebenso rechts neben ihr
  // oben links (gleiche Oberkante); außerdem links gestapelt (unten darüber, oben darunter)
  const mv = makeMovable(panel, { signal: ctx.sig,
    plan: planId,
    key: "layerpick",
    docks: {
      bottomLeftSide: { left: 48, bottom: 36 },
      topLeftSide: { left: 48, top: 28 },
      bottomLeft: { left: 48, bottom: 36 }, // gestapelt über Anzeigegröße/Koordinaten
      topLeft: { left: 48, top: 28 }, // gestapelt darunter
    },
    defaultDock: "bottomLeftSide",
    dockStack: 2,
  });
  registerViewPanel("layer", panel, mv);
}
