// Kartenmaßstab: Balken mit abwechselnd schwarzen und weißen Abschnitten und Entfernungsangabe (ersetzt die
// MapLibre-ScaleControl). Länge = „runde“ Entfernung (1/2/5 × 10^n), die höchstens MAX_PX breit ist.
import type * as maplibregl from "maplibre-gl";

const MAX_PX = 150;
const SEGMENTS = 4;

/** Maßstab in der Bildmitte, aus der Zoomstufe: Bildpunkte neben der Karte liefern im 3D keine brauchbaren Orte. */
function metersPerPixel(map: maplibregl.Map): number {
  const EARTH_M = 2 * Math.PI * 6371008.8; // gleicher Erdradius wie LngLat.distanceTo
  return (EARTH_M * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
}

export function mountScaleBar(map: maplibregl.Map, host: HTMLElement): void {
  const el = document.createElement("div");
  el.className = "scale-bar";
  el.setAttribute("aria-hidden", "true"); // reine Orientierung; Entfernungen liefern HUD und Messwerkzeug
  el.innerHTML =
    `<span class="scale-bar-label"></span>` +
    `<span class="scale-bar-track">${'<span class="scale-bar-seg"></span>'.repeat(SEGMENTS)}</span>`;
  host.appendChild(el);
  const label = el.querySelector<HTMLElement>(".scale-bar-label")!;
  const track = el.querySelector<HTMLElement>(".scale-bar-track")!;
  const update = () => {
    const maxM = metersPerPixel(map) * MAX_PX;
    if (!(maxM > 0)) return;
    const pow = Math.pow(10, Math.floor(Math.log10(maxM)));
    const d = maxM / pow;
    const nice = (d >= 5 ? 5 : d >= 2 ? 2 : 1) * pow;
    track.style.width = `${Math.round((nice / maxM) * MAX_PX)}px`;
    label.textContent = nice >= 1000 ? `${nice / 1000} km` : `${nice} m`;
  };
  map.on("move", update);
  map.on("resize", update);
  map.on("load", update);
  update();
}
