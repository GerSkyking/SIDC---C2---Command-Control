// Werkzeugleiste: Werkzeug-Modus (setMode), Cursor, Karte fixieren/drehen, „Lock Rotation“,
// Tastenkürzel und Freischaltung der Werkzeuge nach Server-Rechten (applyCaps).
import { t } from "../i18n";
import { makeMovable } from "../movable";
import { anchorToolPanel } from "./toolPanels";
import { registerViewPanel } from "./panelView";
import { toast } from "../notify";
import { actionForKey } from "../settings";
import type { MarkerTemplate } from "../sidc/wizard";
import { markerChain, type Marker, type Mode, type PlanCtx } from "./ctx";
import { openMarkerInfo } from "./markerInfo";

export function initToolbar(ctx: PlanCtx): void {
  const { map, socket, root, planId, markers, canEdit, caps, projectId, sig } = ctx;
  // ── Werkzeugleiste ────────────────────────────────────────────────────
  const toolbar = root.querySelector<HTMLDivElement>("#toolbar")!;
  // Rang -1: oben mittig liegt die Leiste vor der Koordinatenanzeige (die sich darunter setzt)
  // Standard (ohne gespeicherte Position und nach Doppelklick auf den Griff): links eingerastet
  registerViewPanel(
    "toolbar",
    toolbar,
    makeMovable(toolbar, { plan: planId, key: "toolbar", docks: { left: 48, top: 28 }, defaultDock: "left", dockStack: -1 }),
  );
  const lineStylePanel = root.querySelector<HTMLDivElement>("#lineStyle")!;
  // Werkzeug-Panels fest am Knopf (nicht verschiebbar), öffnen mit Zoom aus dem Knopf (toolPanels.ts)
  const mvLine = makeMovable(lineStylePanel, { plan: planId, key: "linestyle", noDrag: true });
  // Punkt-Menü: Farbe/Größe/Text/Phase/Layer für neue Punkte (wie das Linien-Menü)
  const dotStylePanel = root.querySelector<HTMLDivElement>("#dotStyle")!;
  const mvDot = makeMovable(dotStylePanel, { plan: planId, key: "dotstyle", noDrag: true });
  const eraserPanel = root.querySelector<HTMLDivElement>("#eraserPanel")!;
  const mvEraser = makeMovable(eraserPanel, { plan: planId, key: "eraser", noDrag: true });
  for (const [panel, mode] of [
    [lineStylePanel, "line"],
    [dotStylePanel, "dot"],
    [eraserPanel, "erase"],
  ] as const) {
    const btn = toolbar.querySelector<HTMLElement>(`[data-mode="${mode}"]`);
    if (btn) anchorToolPanel(panel, btn, toolbar);
  }
  const eraserRing = root.querySelector<HTMLDivElement>("#eraserRing")!;
  const modeCursor = (m: Mode = ctx.mode): string =>
    m === "place" || m === "line" || m === "dot" || m === "point" || m === "measure" || m === "text" || m === "ref" || m === "area"
      ? "crosshair"
      : m === "erase"
        ? "crosshair"
        : m === "markermove"
          ? "move"
          : "";
  // „Lock Rotation": Karte bleibt immer genordet
  let rotLocked = localStorage.getItem("sidc_rotlock") === "1";
  map.on("rotate", () => {
    if (rotLocked && Math.abs(map.getBearing()) > 0.01) map.setBearing(0);
  });
  // Werkzeuge, bei denen ein Finger/die Maus nicht die Karte schiebt
  const fixesMap = () =>
    ctx.mode === "point" || ctx.mode === "line" || ctx.mode === "erase" || ctx.mode === "measure" || ctx.mode === "markermove";
  const syncDragPan = () => {
    if (fixesMap()) map.dragPan.disable();
    else map.dragPan.enable();
  };
  // Zwei Finger navigieren die Karte immer (auch bei fixierenden Werkzeugen); nach dem Loslassen wieder fixieren
  map.getCanvas().addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length >= 2) map.dragPan.enable();
    },
    { passive: true },
  );
  const reFix = (e: TouchEvent) => {
    if (e.touches.length === 0 && !ctx.vertTouchDrag) syncDragPan();
  };
  map.getCanvas().addEventListener("touchend", reFix, { passive: true });
  map.getCanvas().addEventListener("touchcancel", reFix, { passive: true });
  const setMode = (m: Mode) => {
    ctx.mode = m;
    toolbar.querySelectorAll("[data-mode]").forEach((b) =>
      b.classList.toggle("active", (b as HTMLElement).dataset.mode === m),
    );
    map.getCanvas().style.cursor = modeCursor(m);
    // Zeigen + Linie + Radierer + Messen + Marker-Verschieben: Karte fixieren
    syncDragPan();
    // Drehen nur im normalen Karten-Werkzeug (und nicht bei „Lock Rotation")
    if (m === "move" && !rotLocked) {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
    }
    if (m === "line" || m === "measure" || m === "area") map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
    eraserPanel.hidden = mvEraser.isPinned() ? false : m !== "erase";
    if (m !== "erase") eraserRing.hidden = true;
    toolbar.querySelector("#tool-marker")?.classList.toggle("active", m === "place");
    toolbar.querySelector("#tool-ref")?.classList.toggle("active", m === "ref");
    if (m !== "area" && ctx.areaDraft) {
      // Zeichnen eines Bereichs abgebrochen (anderes Werkzeug, Esc)
      ctx.areaDraft = null;
      ctx.areaCursor = null;
      ctx.ui.renderAreaBar();
      ctx.ui.refreshAreas();
    }
    lineStylePanel.hidden = mvLine.isPinned() ? false : m !== "line";
    dotStylePanel.hidden = mvDot.isPinned() ? false : m !== "dot";
    if (m === "dot") ctx.ui.syncDotPanel();
    if (m === "measure") ctx.measurePhaseId = ctx.currentPhaseId || null;
    if (m === "line") {
      ctx.linePhaseId = ctx.currentPhaseId || null;
    }
    if (m !== "line") {
      ctx.linePts = [];
      ctx.ui.refreshLineDraft();
    }
    if (m !== "move" && m !== "markermove" && m !== "line" && m !== "measure") ctx.ui.setEditStroke(null);
    if (m !== "measure") {
      ctx.measureActive = [];
      ctx.measureCursor = null;
      ctx.ui.redrawMeasure();
    }
    ctx.ui.positionLineDone();
    if (m !== "point") ctx.ui.resetPointer(); // Zeigen beenden (hud.ts)

    if (m !== "place") {
      ctx.pending = null;
      ctx.chainGroup = null;
      ctx.chainLast = null;
      ctx.awaitingPos = false;
      ctx.pendingPos = null;
    }
    ctx.ui.positionLineDone(); // nach dem Zurücksetzen der Kette: Haken ausblenden
  };
  // Erneuter Klick auf das aktive Werkzeug blendet nur dessen Panel aus/ein (ersetzt das frühere ✕);
  // das Werkzeug bleibt aktiv. Beim Werkzeugwechsel erscheint das Panel wieder.
  const toolPanelOf: Partial<Record<Mode, HTMLElement>> = { line: lineStylePanel, dot: dotStylePanel, erase: eraserPanel };
  toolbar.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      const m = b.dataset.mode as Mode;
      const panel = toolPanelOf[m];
      if (m === ctx.mode && panel) {
        panel.hidden = !panel.hidden;
        b.setAttribute("aria-expanded", String(!panel.hidden));
        return;
      }
      setMode(m);
      if (panel) b.setAttribute("aria-expanded", "true");
    }),
  );
  // „Ort markieren": erst auf die Karte klicken (Stern erscheint), dann sagen, was dort ist/passieren soll; Esc bricht ab.
  toolbar.querySelector("#tool-ref")?.addEventListener("click", () => {
    if (!caps.place || !projectId) return;
    setMode("ref");
    toast(t("tool.refPlace"), { kind: "info", timeout: 3500 });
  });
  {
    const button = root.querySelector<HTMLButtonElement>("#rotLock")!;
    const paint = () => {
      button.classList.toggle("active", rotLocked);
      button.setAttribute("aria-pressed", String(rotLocked));
    };
    const apply = () => {
      if (rotLocked) {
        map.easeTo({ bearing: 0, duration: 300 });
        map.dragRotate.disable();
        map.touchZoomRotate.disableRotation();
        map.keyboard.disableRotation();
      } else {
        setMode(ctx.mode); // stellt Drehen je nach Werkzeug wieder her
        map.keyboard.enableRotation();
      }
    };
    button.addEventListener("click", () => {
      rotLocked = !rotLocked;
      try {
        localStorage.setItem("sidc_rotlock", rotLocked ? "1" : "0");
      } catch {
        /* ignore */
      }
      paint();
      apply();
    });
    paint();
    if (rotLocked) apply();
  }
  // Tastenkürzel (pro Nutzer, im Einstellungs-Menü umbelegbar).
  let clipboardMarker: MarkerTemplate | null = null;
  const markerToTpl = (m: Marker): MarkerTemplate => ({
    sidc: m.sidc,
    unit_text: m.unit_text,
    ai_text: m.ai_text,
    layer_id: m.layer_id,
    extra_phase_ids: m.extra_phase_ids ?? [],
    locked: false,
    timestamp_visible: true,
    rotation_degrees: m.rotation_degrees,
    is_multipoint: false,
    max_line_points: 0,
    orbat_node_id: m.orbat_node_id ?? null,
    orbat_strength: m.orbat_strength ?? 1,
    tint: m.tint || "",
  });
  const onHotkey = (ev: KeyboardEvent) => {
    if (document.querySelector(".edit-modal, .wiz-backdrop, dialog[open]")) return; // Dialog offen
    const a = actionForKey(ev);
    if (!a) return;
    const tb = (id: string) => toolbar.querySelector<HTMLButtonElement>(id);
    const setModeBtn = (m: Mode) => {
      const b = toolbar.querySelector<HTMLButtonElement>(`[data-mode="${m}"]`);
      if (b && !b.disabled) setMode(m);
    };
    switch (a) {
      case "undo": if (canEdit) ctx.ui.doUndo(); break;
      case "redo": if (canEdit) ctx.ui.doRedo(); break;
      case "mapMove": setMode("move"); break;
      case "point": setModeBtn("point"); break;
      case "line": if (canEdit) setModeBtn("line"); break;
      case "dot": if (canEdit) setModeBtn("dot"); break;
      case "markermove":
        // Am Desktop gibt es dafür keinen Werkzeugleisten-Knopf (nur mobil), daher direkt den Modus
        // setzen; erneutes Drücken kehrt zum Karten-Werkzeug zurück.
        if (canEdit && caps.move) {
          const on = ctx.mode !== "markermove";
          setMode(on ? "markermove" : "move");
          if (on) toast(t("tool.markermove"), { timeout: 1200 });
        }
        break;
      case "measure": setModeBtn("measure"); break;
      case "erase": setModeBtn("erase"); break;
      case "text": if (canEdit) setModeBtn("text"); break;
      case "fav": if (canEdit && tb("#tool-fav") && !tb("#tool-fav")!.disabled) tb("#tool-fav")!.click(); break;
      case "place":
        ev.preventDefault();
        if (canEdit && tb("#tool-marker") && !tb("#tool-marker")!.disabled) tb("#tool-marker")!.click();
        break;
      case "phasePrev": ev.preventDefault(); ctx.ui.stepPhase(-1); break;
      case "phaseNext": ev.preventDefault(); ctx.ui.stepPhase(1); break;
      case "notes": ctx.ui.toggleNotesWin(); break;
      case "north": map.easeTo({ bearing: 0, duration: 400 }); break;
      case "info": {
        const hm = ctx.hoverMarkerId ? markers.get(ctx.hoverMarkerId) : undefined;
        if (hm) openMarkerInfo(ctx, hm);
        else toast(t("hot.infoNone"), { timeout: 2500 });
        break;
      }
      case "copy":
      case "cut": {
        if (!ctx.hoverMarkerId) return;
        const m = markers.get(ctx.hoverMarkerId);
        if (!m || m.released) return;
        clipboardMarker = markerToTpl(m);
        // Ausschneiden nur mit Löschrecht und ohne Sperre, sonst bleibt es beim Kopieren
        const cut = a === "cut" && caps.delete && !m.locked;
        const msg = cut ? "hot.cutDone" : a === "cut" ? "hot.cutLocked" : "hot.copyDone";
        toast(t(msg), { kind: a === "cut" && !cut ? "info" : "success", timeout: a === "cut" && !cut ? 2500 : 1200 });
        // Marker-Linie (Phase Line): Ausschneiden entfernt alle Punkte
        if (cut) for (const x of markerChain(markers, m)) if (!x.locked) socket.send({ type: "marker.delete", id: x.id });
        break;
      }
      case "paste": {
        if (!clipboardMarker || !ctx.hoverLngLat || !caps.place) return;
        ctx.chainGroup = null;
        ctx.ui.placeMarker([ctx.hoverLngLat.lng, ctx.hoverLngLat.lat], clipboardMarker);
        break;
      }
    }
  };
  document.addEventListener("keydown", onHotkey, { signal: sig });
  function applyCaps(): void {
    const tb = root.querySelector("#toolbar");
    if (!tb) return;
    tb.querySelector<HTMLButtonElement>('[data-mode="line"]')?.toggleAttribute("disabled", !caps.draw);
    tb.querySelector<HTMLButtonElement>('[data-mode="dot"]')?.toggleAttribute("disabled", !caps.draw);
    tb.querySelector<HTMLButtonElement>('[data-mode="markermove"]')?.toggleAttribute("disabled", !caps.move);
    tb.querySelector<HTMLButtonElement>('[data-mode="erase"]')?.toggleAttribute("disabled", !caps.delete);
    tb.querySelector<HTMLButtonElement>('[data-mode="text"]')?.toggleAttribute("disabled", !caps.place);
    tb.querySelector<HTMLButtonElement>("#tool-marker")?.toggleAttribute("disabled", !caps.place);
    // Missionsstern nur zeigen, wenn er verfügbar ist (Plan in einem Projekt + Platzieren erlaubt)
    const refBtn = tb.querySelector<HTMLButtonElement>("#tool-ref");
    if (refBtn) refBtn.hidden = !caps.place || !projectId;
    tb.querySelector<HTMLButtonElement>("#tool-fav")?.toggleAttribute("disabled", !caps.place);
  }
  applyCaps();
  Object.assign(ctx.ui, { setMode, modeCursor, syncDragPan, applyCaps });

  // Ebene ohne Bearbeitungsrecht (Rolle × Phasentyp, z. B. Zeus in der Missionsbau-Ebene): Bearbeiten-Werkzeuge sperren,
  // statt erst beim Klick eine Fehlermeldung zu zeigen. Der Server setzt dieselbe Regel durch.
  const EDIT_SEL = '[data-mode]:not([data-mode="move"]):not([data-mode="measure"]):not([data-mode="point"]), #tool-marker, #tool-ref';
  const syncPlaneLock = () => {
    const blocked = !ctx.model.currentPhaseWritable();
    root.querySelectorAll<HTMLButtonElement>(EDIT_SEL).forEach((b) => {
      b.classList.toggle("plane-locked", blocked);
      if (blocked) {
        b.dataset.lockedBy = "plane";
        b.disabled = true;
      } else if (b.dataset.lockedBy === "plane") {
        delete b.dataset.lockedBy;
        b.disabled = false;
      }
    });
    if (!blocked) ctx.ui.applyCaps(); // Rechte der Plan-Freigabe (Linie/Punkt …) wieder anwenden
    if (blocked && ctx.mode !== "move" && ctx.mode !== "measure" && ctx.mode !== "point") setMode("move");
  };
  ctx.phaseListeners.push(syncPlaneLock);
  syncPlaneLock();
}
