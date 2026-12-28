// Ansichtswechsel ohne Neuladen: Die Karte bleibt bestehen, alles andere wird neu aufgebaut.
// Jeder Aufbau bekommt die Karte nur durch einen „Geltungsbereich“, der mitschreibt, was er an ihr
// anmeldet (Listener, Layer, Quellen, Steuerelemente). ``dispose`` entfernt genau das wieder; danach
// bleibt der Bereich tot, damit nachlaufende Rückrufe der alten Ansicht (mit alten Rechten) nichts tun.
import type * as maplibregl from "maplibre-gl";

export interface MapScope {
  map: maplibregl.Map;
  /** „load“/„style.load“ für einen Aufbau auf der schon geladenen Karte nachholen. */
  replayLoad(): void;
  dispose(): void;
}
export interface MapHost {
  map: maplibregl.Map;
  scope(): MapScope;
}

/** Aufrufe, die an der Karte nichts mehr ändern dürfen, sobald der Bereich beendet ist. */
const MUTATORS = new Set([
  "addLayer", "addSource", "addControl", "removeLayer", "removeSource", "removeControl", "moveLayer",
  "setPaintProperty", "setLayoutProperty", "setFilter", "setFeatureState", "setTerrain", "setMaxPitch",
  "setMaxBounds", "setMinZoom", "setStyle", "easeTo", "flyTo", "jumpTo", "fitBounds", "setBearing",
  "setPitch", "setCenter", "setZoom", "resize",
]);

export function createMapHost(real: maplibregl.Map): MapHost {
  let loaded = false;
  real.once("load", () => (loaded = true));
  // Was von Anfang an im Karten-Container steckt, bleibt; alles spätere gehört einer Ansicht
  const base = new Set(real.getContainer().children);

  function scope(): MapScope {
    const replay = loaded;
    let dead = false;
    let listeners: unknown[][] = []; // [Typ, (Layer,) Funktion]
    let pending: (() => void)[] = [];
    const layers: string[] = [];
    const sources: string[] = [];
    const controls: maplibregl.IControl[] = [];
    const raw = real as unknown as Record<string, (...a: unknown[]) => unknown>;
    const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x, i) => x === b[i]);

    const proxy: maplibregl.Map = new Proxy(real, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== "function" || typeof prop !== "string") return value;
        return (...args: unknown[]) => {
          if (dead) {
            if (prop === "on" || prop === "once") return { unsubscribe: () => {} };
            if (prop === "getSource" || prop === "getLayer") return undefined;
            if (MUTATORS.has(prop)) return proxy;
          }
          const fn = args[args.length - 1];
          if ((prop === "on" || prop === "once") && typeof fn === "function") {
            listeners.push(args);
            if (replay && prop === "on" && (args[0] === "load" || args[0] === "style.load"))
              pending.push(() => (fn as (e: unknown) => void)({ type: args[0], target: real }));
          }
          if (prop === "off") listeners = listeners.filter((l) => !same(l, args));
          if (prop === "addLayer") layers.push((args[0] as { id: string }).id);
          if (prop === "addSource") sources.push(args[0] as string);
          if (prop === "addControl") controls.push(args[0] as maplibregl.IControl);
          const out = (value as (...a: unknown[]) => unknown).apply(target, args);
          return out === target ? proxy : out; // verkettete Aufrufe bleiben im Bereich
        };
      },
    });

    return {
      map: proxy,
      replayLoad() {
        const run = pending;
        pending = [];
        run.forEach((f) => f());
      },
      dispose() {
        if (dead) return;
        dead = true;
        pending = [];
        for (const args of listeners) raw.off.apply(real, args);
        listeners = [];
        for (const c of controls) if (real.hasControl(c)) real.removeControl(c);
        real.stop();
        if (real.getTerrain()) real.setTerrain(null);
        for (const id of [...layers].reverse()) if (real.getLayer(id)) real.removeLayer(id);
        for (const id of sources) if (real.getSource(id)) real.removeSource(id);
        // Werkzeuge und 3D der alten Ansicht zurücksetzen (wie bei einer neuen Karte)
        real.setPitch(0);
        real.setMaxPitch(0);
        real.dragPan.enable();
        real.dragRotate.enable();
        real.doubleClickZoom.enable();
        real.touchZoomRotate.enableRotation();
        real.keyboard.enableRotation();
        real.getCanvas().style.cursor = "";
        const container = real.getContainer();
        container.querySelectorAll(".maplibregl-marker, .maplibregl-popup").forEach((el) => el.remove());
        for (const el of [...container.children]) if (!base.has(el)) el.remove();
      },
    };
  }
  return { map: real, scope };
}
