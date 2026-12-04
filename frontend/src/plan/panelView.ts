// Ansicht → Bedienelemente: Kartenpanels (Werkzeugleiste, Koordinaten, Anzeigegröße, Layer) ein-/ausblenden und
// die Standardanordnung (Einrastflächen) wiederherstellen. Sichtbarkeit pro Benutzer gespeichert (uiStore).
import type { Movable } from "../movable";
import { uiGet, uiRemove, uiSet } from "../uiStore";

interface ViewPanel {
  el: HTMLElement;
  mv: Movable;
}
const panels = new Map<string, ViewPanel>();
const visKey = (key: string) => `sidc_uivis_${key}`;
const isOff = (key: string): boolean => {
  try {
    return uiGet(visKey(key)) === "0";
  } catch {
    return false;
  }
};
const apply = (key: string): void => {
  const p = panels.get(key);
  if (!p) return;
  p.el.classList.toggle("ui-off", isOff(key));
  const btn = document.getElementById(`vp-${key}`);
  btn?.setAttribute("aria-pressed", String(!isOff(key)));
  document.dispatchEvent(new Event("sidc-dock")); // übrige Panels rücken nach
};

/** Panel anmelden (bei jedem Planaufbau); setzt den gespeicherten Sichtbarkeitszustand. */
export function registerViewPanel(key: string, el: HTMLElement, mv: Movable): void {
  panels.set(key, { el, mv });
  apply(key);
}

/** Knöpfe der Gruppe „Bedienelemente“ verdrahten (nach dem Anmelden aller Panels). */
export function wirePanelView(root: HTMLElement): void {
  for (const btn of root.querySelectorAll<HTMLButtonElement>("[id^='vp-']")) {
    const key = btn.id.slice(3);
    if (key === "reset") continue;
    const p = panels.get(key);
    const present = !!p && p.el.isConnected;
    btn.hidden = !present; // z. B. Layer nur beim Bearbeiten
    if (!present) continue;
    btn.setAttribute("aria-pressed", String(!isOff(key)));
    btn.addEventListener("click", () => {
      try {
        if (isOff(key)) uiRemove(visKey(key));
        else uiSet(visKey(key), "0");
      } catch {
        /* ignore */
      }
      apply(key);
    });
  }
  root.querySelector("#vp-reset")?.addEventListener("click", () => {
    for (const [key, p] of panels) {
      if (!p.el.isConnected) continue;
      try {
        uiRemove(visKey(key));
      } catch {
        /* ignore */
      }
      p.el.classList.remove("ui-off");
      document.getElementById(`vp-${key}`)?.setAttribute("aria-pressed", "true");
      p.mv.resetPos();
    }
    document.dispatchEvent(new Event("sidc-dock"));
  });
}
