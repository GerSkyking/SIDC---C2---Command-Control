// Zeilen im Hover-Fenster (Marker, Kartenbilder): Symbol statt Beschriftung, Beschriftung als Tooltip und für Screenreader.
import { icon } from "../icons";

export type TipRow = { ic: string; label: string; value: string };

export function appendTipRows(tip: HTMLElement, rows: TipRow[]): void {
  const box = document.createElement("div");
  box.className = "mk-tip-rows";
  for (const r of rows) {
    const row = document.createElement("div");
    row.className = "mk-tip-row";
    row.title = r.label;
    row.innerHTML = icon(r.ic, 14);
    const sr = document.createElement("span");
    sr.className = "visually-hidden";
    sr.textContent = `${r.label}: `;
    const v = document.createElement("span");
    v.className = "mk-tip-val";
    v.textContent = r.value;
    row.append(sr, v);
    box.append(row);
  }
  tip.append(box);
}

/** Ruft fn auf, sobald die Karte fertig gezeichnet hat (idle), spätestens nach 500 ms. */
export function afterDraw(map: { once: (ev: "idle", fn: () => void) => unknown }, fn: () => void): void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  map.once("idle", run);
  window.setTimeout(run, 500);
}
