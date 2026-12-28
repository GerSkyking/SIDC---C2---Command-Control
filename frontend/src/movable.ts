// Verschiebbare Karten-Panels mit optionalem Pin (bleibt offen / an Ort) —
// Position, Größe + Pin-Status pro Benutzer gespeichert (Server, siehe uiStore.ts), in allen Plänen gleich.
import { t } from "./i18n";
import { uiGet, uiRemove, uiSet } from "./uiStore";
import { icon } from "./icons";

export interface Movable {
  isPinned: () => boolean;
  hasPos: () => boolean;
  resetPos: () => void;
  /** Sicherstellen, dass das Panel (wieder) im sichtbaren Bereich liegt. */
  bringIntoView: () => void;
}

// Mindestens so viel vom Panel muss auf dem Bildschirm bleiben:
const KEEP_X = 140;
const KEEP_Y = 70;

// Belegte Ecken links: Oberkanten der unten links und Unterkanten der oben links eingerasteten Panels.
// Die links eingerastete Leiste zentriert sich im freien Raum dazwischen.
// Änderungen melden sich per Ereignis „sidc-dock“ an alle verschiebbaren Panels.
// Panels mit höherem Stapelrang (opts.dockStack) setzen sich an die Panels mit niedrigerem Rang statt in die Ecke.
const bottomLeftTops = new Map<HTMLElement, number>();
const topLeftBottoms = new Map<HTMLElement, number>();
const cornerStack = new Map<HTMLElement, number>();
// Unterkanten der oben mittig eingerasteten Panels (gleiche Stapelregel)
const topCenterBottoms = new Map<HTMLElement, number>();
// Rechte Kanten der links eingerasteten Eck-Panels und Oberkanten oben links (für die Flächen „rechts daneben“)
const bottomLeftRights = new Map<HTMLElement, number>();
const topLeftRights = new Map<HTMLElement, number>();
const topLeftTops = new Map<HTMLElement, number>();
const setCorner = (
  el: HTMLElement,
  bl: number | null,
  tl: number | null,
  tc: number | null = null,
  blr: number | null = null,
  tlr: number | null = null,
  tlt: number | null = null,
): void => {
  const same =
    (bottomLeftTops.get(el) ?? null) === bl &&
    (topLeftBottoms.get(el) ?? null) === tl &&
    (topCenterBottoms.get(el) ?? null) === tc &&
    (bottomLeftRights.get(el) ?? null) === blr &&
    (topLeftRights.get(el) ?? null) === tlr &&
    (topLeftTops.get(el) ?? null) === tlt;
  if (same) return;
  for (const [m, v] of [
    [bottomLeftRights, blr],
    [topLeftRights, tlr],
    [topLeftTops, tlt],
  ] as const) {
    if (v === null) m.delete(el);
    else m.set(el, v);
  }
  for (const [m, v] of [
    [bottomLeftTops, bl],
    [topLeftBottoms, tl],
    [topCenterBottoms, tc],
  ] as const) {
    if (v === null) m.delete(el);
    else m.set(el, v);
  }
  document.dispatchEvent(new Event("sidc-dock"));
};

/** Panel sichtbar? (nicht verborgen, nicht per Ansicht → Bedienelemente ausgeblendet = display:none) */
const shown = (e: HTMLElement): boolean => e.isConnected && !e.hidden && e.getClientRects().length > 0;

export function makeMovable(
  el: HTMLElement,
  opts: {
    plan: string;
    key: string;
    pinnable?: boolean;
    onClose?: () => void;
    resizable?: boolean;
    /** Einrastflächen. left: Abstand vom linken Rand in px, senkrecht und vertikal mittig unter der Topbar.
     *  top: Abstand unter der Topbar in px, horizontal mittig; setzt die Klasse mv-horizontal (CSS je Panel).
     *  bottom: Abstand vom unteren Fensterrand in px, horizontal mittig (Ausrichtung bleibt).
     *  bottomLeft: Ecke unten links, Abstände vom linken und unteren Fensterrand in px.
     *  topLeft: Ecke oben links, Abstand vom linken Rand und unter der Topbar in px.
     *  bottomLeftSide: rechts neben dem untersten unten links eingerasteten Panel (8 px Abstand), gleiche Unterkante;
     *  ohne solches Panel ab ``left`` px vom linken Rand.
     *  topLeftSide: entsprechend rechts neben dem obersten oben links eingerasteten Panel, gleiche Oberkante. */
    docks?: {
      left?: number;
      top?: number;
      bottom?: number;
      bottomLeft?: { left: number; bottom: number };
      topLeft?: { left: number; top: number };
      bottomLeftSide?: { left: number; bottom: number };
      topLeftSide?: { left: number; top: number };
    };
    /** Einrastfläche, die ohne gespeicherte Position (und nach dem Zurücksetzen) gilt. */
    defaultDock?: "left" | "top" | "bottom" | "bottomLeft" | "topLeft" | "bottomLeftSide" | "topLeftSide";
    /** Fest verankertes Panel: kein Griff, nicht verschiebbar, keine gespeicherte Position (Pin/Schließen bleiben).
     *  Die Position setzt der Aufrufer (z. B. neben dem Werkzeugknopf, toolPanels.ts). */
    noDrag?: boolean;
    /** Stapelrang in den Ecken links (Standard 0): höherer Rang stapelt sich über bzw. unter Panels mit niedrigerem. */
    dockStack?: number;
    /** Fläche oben mittig nur, wenn dort kein Panel mit niedrigerem Rang (z. B. die Werkzeugleiste) eingerastet ist —
     *  deren Werkzeug-Panels öffnen darunter. Sonst wird sie nicht angeboten bzw. das Panel weicht auf defaultDock aus. */
    topExclusive?: boolean;
    /** Endet mit der Ansicht, zu der das Panel gehört: Fenster-/Dokument-Listener und Beobachter fallen weg. */
    signal?: AbortSignal;
  },
): Movable {
  const signal = opts.signal;
  const observers: { disconnect(): void }[] = [];
  signal?.addEventListener("abort", () => {
    observers.forEach((o) => o.disconnect());
    for (const map of [bottomLeftTops, topLeftBottoms, cornerStack, topCenterBottoms, bottomLeftRights, topLeftRights, topLeftTops]) map.delete(el);
  });
  // Pro Benutzer (Browser), nicht pro Plan: gleiche Position/Größe/Anheftung in allen Plänen.
  // Alte plan-spezifische Werte dienen als Rückfall, bis neu gespeichert wird.
  const posKey = `sidc_ui_${opts.key}`;
  const pinKey = `sidc_uipin_${opts.key}`;
  const sizeKey = `sidc_uisize_${opts.key}`;
  const legacy = (k: string): string => k.replace(/^(sidc_ui(?:pin|size)?_)/, `$1${opts.plan}_`);
  const rd = (k: string): string | null => uiGet(k) ?? uiGet(legacy(k));

  const bar = document.createElement("div");
  bar.className = "mv-bar";
  bar.innerHTML =
    (opts.noDrag ? "" : `<span class="mv-grip" title="${t("ui.dragHint")}">${icon("drag", 14)}</span>`) +
    `<span class="mv-sp"></span>` +
    (opts.pinnable
      ? `<button type="button" class="mv-pin" title="${t("ui.pin")}">${icon("pin", 14)}</button>`
      : "") +
    (opts.pinnable || opts.onClose
      ? `<button type="button" class="mv-x" title="${t("common.close")}">${icon("x", 14)}</button>`
      : "");
  el.prepend(bar);
  el.classList.add("mv");
  // Fest verankert ohne Anheften/Schließen: Leiste wäre leer → ausblenden
  if (opts.noDrag && !opts.pinnable && !opts.onClose) bar.hidden = true;

  const resizeHandle = opts.resizable ? document.createElement("div") : null;
  if (resizeHandle) {
    resizeHandle.className = "mv-resize";
    el.appendChild(resizeHandle);
  }

  // Panel-Inhalte werden teils per innerHTML neu aufgebaut (Favoriten, ORBAT,
  // Ebenen) — dabei geht die Leiste verloren. Wieder einsetzen, sobald das passiert.
  const ensureBar = () => {
    if (el.firstChild !== bar) {
      el.prepend(bar);
      applyPin();
    }
    if (resizeHandle && !el.contains(resizeHandle)) el.appendChild(resizeHandle);
  };
  const barObserver = new MutationObserver(ensureBar);
  barObserver.observe(el, { childList: true });
  observers.push(barObserver);

  if (resizeHandle) {
    const applySize = () => {
      try {
        const s = JSON.parse(rd(sizeKey) || "null");
        if (s && typeof s.w === "number" && typeof s.h === "number") {
          el.style.width = `${s.w}px`;
          el.style.height = `${s.h}px`;
          el.style.maxWidth = "none";
          el.style.maxHeight = "none";
        }
      } catch {
        /* ignore */
      }
    };
    applySize();
    resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = r.width;
      const startH = r.height;
      const onMove = (ev: MouseEvent) => {
        const w = Math.max(220, startW + (ev.clientX - startX));
        const h = Math.max(140, startH + (ev.clientY - startY));
        el.style.width = `${w}px`;
        el.style.height = `${h}px`;
        el.style.maxWidth = "none";
        el.style.maxHeight = "none";
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        try {
          uiSet(sizeKey, JSON.stringify({ w: el.offsetWidth, h: el.offsetHeight }));
        } catch {
          /* ignore */
        }
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
  }

  const readPin = () => {
    try {
      return rd(pinKey) === "1";
    } catch {
      return false;
    }
  };
  // Ohne Anheften-Knopf nie angeheftet (alte gespeicherte Werte ließen sich sonst nicht mehr lösen)
  let pinned = opts.pinnable ? readPin() : false;
  const applyPin = () => {
    el.classList.toggle("mv-pinned", pinned);
    bar.querySelector(".mv-pin")?.classList.toggle("on", pinned);
  };
  applyPin();

  const topGuard = () => {
    const v = parseInt(getComputedStyle(el).getPropertyValue("--topbar-h"));
    return (Number.isFinite(v) ? v : 48) + 6; // Panels bleiben unter der Topbar
  };
  const clampX = (x: number) => Math.max(4, Math.min(window.innerWidth - KEEP_X, x));
  const clampY = (y: number) => Math.max(topGuard(), Math.min(window.innerHeight - KEEP_Y, y));
  const savePos = (x: number, y: number) => {
    try {
      uiSet(posKey, JSON.stringify({ x: Math.round(x), y: Math.round(y) }));
    } catch {
      /* ignore */
    }
  };
  // Ragt das Panel unten aus dem Fenster, wird es auf den freien Platz begrenzt und scrollbar.
  // Passt es komplett hinein, bleibt es unverändert (Höhe = Inhalt bzw. gespeicherte Größe).
  // Mobil sitzen die Panels als Blatt unten (CSS), dort gilt die CSS-Grenze.
  const fit = () => {
    if (!el.isConnected || el.hidden) return;
    const set = (mh: string, oy: string) => {
      if (el.style.maxHeight !== mh) el.style.maxHeight = mh;
      if (el.style.overflowY !== oy) el.style.overflowY = oy;
    };
    const sized = !!resizeHandle && !!el.style.height;
    const free = sized ? "none" : "";
    if (window.matchMedia("(max-width: 760px)").matches || !el.style.top) return set(free, "");
    const top = el.getBoundingClientRect().top;
    const avail = Math.max(120, window.innerHeight - top - 8);
    const natural = el.scrollHeight + (el.offsetHeight - el.clientHeight);
    if (natural > avail + 1) set(`${avail}px`, "auto");
    else set(free, "");
  };
  const fitObserver = new ResizeObserver(fit);
  fitObserver.observe(el);
  observers.push(fitObserver);
  window.addEventListener("resize", fit, { signal });

  const place = (x: number, y: number, persist = false) => {
    const cx = clampX(x);
    const cy = clampY(y);
    el.style.left = `${cx}px`;
    el.style.top = `${cy}px`;
    el.style.right = "auto";
    el.style.bottom = "auto";
    fit();
    if (persist) {
      delete el.dataset.mvOrigLeft;
      savePos(cx, cy);
    }
  };

  // ── Einrastflächen ─────────────────────────────────────────────────────
  // Beim Ziehen erscheinen gestrichelte Flächen (links senkrecht, oben waagerecht). Wird das
  // Panel mit dem Griff in ihrer Nähe losgelassen, rastet es ein und bleibt bei Fenster- oder
  // Topbar-Änderungen mittig. Loslassen außerhalb speichert wie bisher x/y.
  type Dock = "left" | "top" | "bottom" | "bottomLeft" | "topLeft" | "bottomLeftSide" | "topLeftSide";
  const dockIds = (Object.keys(opts.docks ?? {}) as Dock[]).filter((k) => opts.docks?.[k] !== undefined);
  let docked: Dock | null = null;
  const setHorizontal = (on: boolean) => el.classList.toggle("mv-horizontal", on);
  // Natürliche Größe in der jeweiligen Ausrichtung, ohne die Begrenzung aus fit() (Flex-Kinder stauchen sonst mit)
  const measure = (horizontal: boolean) => {
    const was = el.classList.contains("mv-horizontal");
    const mh = el.style.maxHeight;
    setHorizontal(horizontal);
    el.style.maxHeight = "";
    const size = { w: el.offsetWidth, h: el.offsetHeight };
    el.style.maxHeight = mh;
    setHorizontal(was);
    return size;
  };
  const dockRect = (d: Dock) => {
    const guard = topGuard();
    // Panels mit niedrigerem Stapelrang, die schon an derselben Stelle eingerastet sind, schieben dieses weiter zur Mitte
    const below = (other: HTMLElement) =>
      other !== el && shown(other) && (cornerStack.get(other) ?? 0) < (opts.dockStack ?? 0);
    if (d === "bottomLeftSide") {
      const { w, h } = measure(false);
      const c = opts.docks?.bottomLeftSide ?? { left: 0, bottom: 0 };
      // rechts neben dem untersten Panel der Ecke unten links
      let left = c.left;
      let lowest = -Infinity;
      bottomLeftTops.forEach((t, other) => {
        if (other === el || !shown(other) || t <= lowest) return;
        lowest = t;
        left = Math.max(c.left, (bottomLeftRights.get(other) ?? c.left - 8) + 8);
      });
      return { left, top: Math.max(guard, window.innerHeight - h - c.bottom), width: w, height: h };
    }
    if (d === "topLeftSide") {
      const { w, h } = measure(false);
      const c = opts.docks?.topLeftSide ?? { left: 0, top: 0 };
      // rechts neben dem obersten Panel der Ecke oben links, gleiche Oberkante
      let left = c.left;
      let top = guard - 6 + c.top;
      let highest = Infinity;
      topLeftTops.forEach((t, other) => {
        if (other === el || !shown(other) || t >= highest) return;
        highest = t;
        top = t;
        left = Math.max(c.left, (topLeftRights.get(other) ?? c.left - 8) + 8);
      });
      return { left, top, width: w, height: h };
    }
    if (d === "topLeft") {
      const { w, h } = measure(false);
      const c = opts.docks?.topLeft ?? { left: 0, top: 0 };
      let top = guard - 6 + c.top;
      topLeftBottoms.forEach((b, other) => {
        if (below(other)) top = Math.max(top, b + 8);
      });
      return { left: c.left, top, width: w, height: h };
    }
    if (d === "bottomLeft") {
      const { w, h } = measure(false);
      const c = opts.docks?.bottomLeft ?? { left: 0, bottom: 0 };
      let bottom = window.innerHeight - c.bottom;
      bottomLeftTops.forEach((t, other) => {
        if (below(other)) bottom = Math.min(bottom, t - 8);
      });
      return { left: c.left, top: Math.max(guard, bottom - h), width: w, height: h };
    }
    if (d === "bottom") {
      const { w, h } = measure(false);
      const top = Math.max(guard, window.innerHeight - h - (opts.docks?.bottom ?? 0));
      return { left: Math.max(4, (window.innerWidth - w) / 2), top, width: Math.min(w, window.innerWidth - 8), height: h };
    }
    if (d === "top") {
      const { w, h } = measure(true);
      let top = guard - 6 + (opts.docks?.top ?? 0);
      topCenterBottoms.forEach((b, other) => {
        if (below(other)) top = Math.max(top, b + 8);
      });
      return { left: Math.max(4, (window.innerWidth - w) / 2), top, width: Math.min(w, window.innerWidth - 8), height: h };
    }
    const { w, h } = measure(false);
    let bottom = window.innerHeight - 8;
    let start = guard;
    bottomLeftTops.forEach((t, other) => {
      if (other !== el && shown(other)) bottom = Math.min(bottom, t - 8);
    });
    topLeftBottoms.forEach((b, other) => {
      if (other !== el && shown(other)) start = Math.max(start, b + 8);
    });
    const avail = Math.max(120, bottom - start);
    const top = start + Math.max(0, (avail - h) / 2);
    return { left: opts.docks?.left ?? 0, top, width: w, height: Math.min(h, avail) };
  };
  const dockAllowed = () => dockIds.length > 0 && !window.matchMedia("(max-width: 760px)").matches;
  // Fläche oben mittig belegt durch ein Panel mit niedrigerem Rang (topExclusive)?
  const topTaken = (): boolean => {
    if (!opts.topExclusive) return false;
    let taken = false;
    topCenterBottoms.forEach((_b, other) => {
      if (other !== el && shown(other) && (cornerStack.get(other) ?? 0) < (opts.dockStack ?? 0)) taken = true;
    });
    return taken;
  };
  // Angezeigte Fläche: bei belegter Fläche oben mittig vorübergehend die Standardfläche (gespeichert bleibt „oben“)
  const effectiveDock = (d: Dock): Dock =>
    d === "top" && topTaken() && opts.defaultDock && opts.defaultDock !== "top" ? opts.defaultDock : d;
  const applyDock = () => {
    if (!shown(el)) return;
    if (!docked || !dockAllowed()) {
      if (el.classList.contains("mv-horizontal")) setHorizontal(false);
      return;
    }
    const eff = effectiveDock(docked);
    const d = dockRect(eff);
    setHorizontal(eff === "top");
    el.style.left = `${Math.round(d.left)}px`;
    el.style.top = `${Math.round(d.top)}px`;
    el.style.right = "auto";
    el.style.bottom = "auto";
    fit();
    if (eff === "left" && d.height < el.offsetHeight) {
      // Zu hoch für den Raum über einem Panel unten links: begrenzen und scrollen
      el.style.maxHeight = `${Math.floor(d.height)}px`;
      el.style.overflowY = "auto";
    }
    // „Daneben“-Flächen ohne Nachbar landen selbst in der Ecke: dann belegen sie die Ecke wie bottomLeft/topLeft
    // (sonst rechnet z. B. die links eingerastete Leiste sie beim Zentrieren nicht ein)
    const inCornerBL = eff === "bottomLeftSide" && Math.round(d.left) <= (opts.docks?.bottomLeftSide?.left ?? 0);
    const inCornerTL = eff === "topLeftSide" && Math.round(d.left) <= (opts.docks?.topLeftSide?.left ?? 0);
    setCorner(
      el,
      eff === "bottomLeft" || inCornerBL ? Math.round(d.top) : null,
      eff === "topLeft" || inCornerTL ? Math.round(d.top + el.offsetHeight) : null,
      eff === "top" ? Math.round(d.top + el.offsetHeight) : null,
      eff === "bottomLeft" ? Math.round(d.left + el.offsetWidth) : null,
      eff === "topLeft" ? Math.round(d.left + el.offsetWidth) : null,
      eff === "topLeft" ? Math.round(d.top) : null,
    );
  };
  const zones = new Map<Dock, HTMLElement>();
  const showZones = () => {
    if (!dockAllowed()) return;
    const seen = new Set<string>();
    for (const id of dockIds) {
      if (id === "top" && topTaken()) continue; // oben mittig belegt (Werkzeugleiste) → nicht anbieten
      const d = dockRect(id);
      // Flächen an derselben Stelle (z. B. „daneben“ ohne Bezugs-Panel = Ecke) nur einmal anbieten
      const key = `${Math.round(d.left)}/${Math.round(d.top)}`;
      if (seen.has(key)) {
        zones.get(id)?.remove();
        zones.delete(id);
        continue;
      }
      seen.add(key);
      const z = zones.get(id) ?? document.createElement("div");
      zones.set(id, z);
      z.className = "mv-dock-zone ws-palette";
      z.setAttribute("aria-hidden", "true");
      Object.assign(z.style, { left: `${d.left}px`, top: `${d.top}px`, width: `${d.width}px`, height: `${d.height}px` });
      if (!z.isConnected) document.body.appendChild(z);
    }
  };
  const hideZones = () => zones.forEach((z) => z.remove());
  // Nächste Fläche zum Griff (Mauszeiger), höchstens 60 px entfernt
  const nearestDock = (x: number, y: number): Dock | null => {
    let best: Dock | null = null;
    let bestDist = 60;
    zones.forEach((z, id) => {
      if (!z.isConnected) return;
      const r = z.getBoundingClientRect();
      const dist = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      if (dist <= bestDist) {
        bestDist = dist;
        best = id;
      }
    });
    return best;
  };
  if (dockIds.length) {
    window.addEventListener("resize", applyDock, { signal });
    // Topbar-Höhe (Band ein-/ausgeklappt) steht als Variable am Elternelement
    if (el.parentElement) {
      const parentObserver = new MutationObserver(applyDock);
      parentObserver.observe(el.parentElement, { attributes: true, attributeFilter: ["style"] });
      observers.push(parentObserver);
    }
    const dockObserver = new ResizeObserver(() => applyDock());
    dockObserver.observe(el);
    observers.push(dockObserver);
    cornerStack.set(el, opts.dockStack ?? 0);
    if (dockIds.some((d) => d !== "bottom")) document.addEventListener("sidc-dock", applyDock, { signal });
  }

  const applyPos = () => {
    try {
      const p = JSON.parse(rd(posKey) || "null");
      const d: Dock | null = ["top", "bottom", "bottomLeft", "topLeft", "bottomLeftSide", "topLeftSide"].includes(p?.dock) ? p.dock : p?.dock ? "left" : null; // früher {dock: 1} = links
      if (d && dockIds.includes(d)) {
        docked = d;
        applyDock();
      } else if (p && typeof p.x === "number") place(p.x, p.y);
      else if (opts.defaultDock && dockIds.includes(opts.defaultDock)) {
        docked = opts.defaultDock;
        applyDock();
      }
    } catch {
      /* ignore */
    }
  };
  if (!opts.noDrag) applyPos();

  // Rechte Bilder-Leiste offen: verschobene Fenster weichen nach links aus (nur Anzeige, gespeicherte Position bleibt)
  const avoidRail = () => {
    if (!el.isConnected || el.hidden || !el.style.left) return;
    const rail = document.querySelector<HTMLElement>(".img-rail.open");
    const rw = rail ? rail.offsetWidth : 0;
    const r = el.getBoundingClientRect();
    if (rw && r.right > window.innerWidth - rw - 6) {
      if (el.dataset.mvOrigLeft === undefined) el.dataset.mvOrigLeft = el.style.left;
      el.style.left = `${Math.max(4, window.innerWidth - rw - 6 - r.width)}px`;
    } else if (el.dataset.mvOrigLeft !== undefined) {
      const orig = parseInt(el.dataset.mvOrigLeft);
      // zurück an den alten Platz, solange er die offene Leiste nicht berührt
      if (!rw || orig + r.width <= window.innerWidth - rw - 6) {
        el.style.left = el.dataset.mvOrigLeft;
        delete el.dataset.mvOrigLeft;
      }
    }
  };
  document.addEventListener("sidc-rail", avoidRail, { signal });
  window.addEventListener("resize", avoidRail, { signal });
  setTimeout(avoidRail, 0);

  bar.querySelector(".mv-pin")?.addEventListener("click", (e) => {
    e.stopPropagation();
    pinned = !pinned;
    try {
      uiSet(pinKey, pinned ? "1" : "0");
    } catch {
      /* ignore */
    }
    applyPin();
  });

  bar.querySelector(".mv-x")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (pinned) {
      pinned = false;
      try {
        uiSet(pinKey, "0");
      } catch {
        /* ignore */
      }
      applyPin();
    }
    el.hidden = true;
    opts.onClose?.();
  });

  // Fest verankerte Panels (noDrag) haben keinen Griff: Ziehen/Zurücksetzen entfallen
  const grip = bar.querySelector<HTMLElement>(".mv-grip") ?? document.createElement("span");
  grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    docked = null;
    setCorner(el, null, null);
    if (el.classList.contains("mv-horizontal")) setHorizontal(false); // beim Herausziehen wieder senkrecht
    showZones();
    const onMove = (ev: MouseEvent) => {
      el.style.left = `${ev.clientX - dx}px`;
      el.style.top = `${ev.clientY - dy}px`;
      el.style.right = "auto";
      el.style.bottom = "auto";
      fit();
      const near = nearestDock(ev.clientX, ev.clientY);
      zones.forEach((z, id) => z.classList.toggle("near", id === near));
    };
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      const snap = nearestDock(ev.clientX, ev.clientY);
      hideZones();
      if (snap) {
        docked = snap;
        delete el.dataset.mvOrigLeft;
        el.classList.add("mv-snapping");
        applyDock();
        setTimeout(() => el.classList.remove("mv-snapping"), 200);
        try {
          uiSet(posKey, JSON.stringify({ dock: snap }));
        } catch {
          /* ignore */
        }
      } else place(parseInt(el.style.left) || 0, parseInt(el.style.top) || 0, true);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  // Doppelklick auf den Griff → Position zurücksetzen (falls das Panel verloren ging)
  grip.addEventListener("dblclick", (e) => {
    e.preventDefault();
    e.stopPropagation();
    reset();
  });

  const reset = () => {
    docked = null;
    setCorner(el, null, null);
    setHorizontal(false);
    try {
      for (const k of [posKey, ...(resizeHandle ? [sizeKey] : [])]) {
        uiRemove(k);
        uiRemove(legacy(k));
      }
    } catch {
      /* ignore */
    }
    el.style.left = el.style.top = "";
    el.style.right = el.style.bottom = "";
    if (resizeHandle) {
      el.style.width = el.style.height = "";
      el.style.maxWidth = el.style.maxHeight = "";
    }
    el.style.maxHeight = "";
    el.style.overflowY = "";
    if (opts.defaultDock && dockIds.includes(opts.defaultDock)) {
      docked = opts.defaultDock;
      applyDock();
    }
  };

  return {
    isPinned: () => pinned,
    hasPos: () => {
      try {
        return !!rd(posKey);
      } catch {
        return false;
      }
    },
    resetPos: reset,
    bringIntoView: () => {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      const offscreen =
        r.right < 60 ||
        r.bottom < 60 ||
        r.left > window.innerWidth - 60 ||
        r.top > window.innerHeight - 40;
      if (offscreen) place(24, 72, true);
      else place(el.dataset.mvOrigLeft !== undefined ? parseInt(el.dataset.mvOrigLeft) : r.left, r.top, true);
      avoidRail();
    },
  };
}
