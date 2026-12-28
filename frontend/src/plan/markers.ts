// Marker: setzen (Position → Wizard, Favoriten/Vorlagen, Mehrpunkt-Ketten), Hover-Info mit Aktions-Icons,
// Ziehen (Werkzeug „Marker verschieben“ / mittlere Maustaste) und das Marker-Bearbeiten-Panel.
import { extrasHtml, loadAmplifiers, readExtras } from "../sidc/amplifiers";
import * as maplibregl from "maplibre-gl";
import { api } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog, promptDialog, toastError } from "../notify";
import { layerSelectHtml, phaseMultiHtml, readPhaseMulti } from "../sidc/layerui";
import { isForceSymbol, isTextMarker, markerLabelCategory } from "../sidc/sidc";
import { iconSrc, tintedPngSrc } from "../sidc/symbol";
import { openWizard, type MarkerTemplate } from "../sidc/wizard";
import { cid } from "../ws";
import { afterDraw, appendTipRows } from "./tipRows";
import { hexToPacked, packedToHex } from "./geo";
import { wireEditTabs } from "./editTabs";
import { markerChain, type Marker, type PlanCtx } from "./ctx";

export function initMarkers(ctx: PlanCtx): void {
  const { map, socket, root, markers, caps, sig } = ctx;
  const { writeBlocked, canWriteObj, canMoveObj, tplCtx, phaseOpacity, markerLabel, markerInfoText, phaseNameOf, selectablePhases, samePlanePhases } = ctx.model;
  function placeMarker(pos: [number, number], tpl: MarkerTemplate): void {
    if (writeBlocked()) return;
    const data: Record<string, unknown> = {
      sidc: tpl.sidc,
      world_x: pos[0],
      world_y: pos[1],
      unit_text: tpl.unit_text,
      ai_text: tpl.ai_text,
      extras: tpl.extras ?? {},
      locked: tpl.locked,
      timestamp_visible: tpl.timestamp_visible,
      rotation_degrees: tpl.rotation_degrees,
      phase_id: tpl.phase_id || ctx.currentPhaseId || null,
    };
    if (tpl.layer_id) data.layer_id = tpl.layer_id;
    if (tpl.extra_phase_ids?.length) data.extra_phase_ids = tpl.extra_phase_ids;
    if (tpl.tint) data.tint = tpl.tint;
    if (tpl.orbat_node_id) {
      data.orbat_node_id = tpl.orbat_node_id;
      data.orbat_strength = tpl.orbat_strength ?? 1;
    }
    if (ctx.chainGroup != null) {
      data.linked_group_id = ctx.chainGroup;
      data.point_index = ctx.chainIndex;
      if (ctx.chainIndex === 0) {
        data.line_color = ctx.lineColor;
        data.line_width = ctx.lineWidth;
      }
      ctx.chainIndex++;
      ctx.chainLast = [pos[0], pos[1]];
    }
    const createCid = cid();
    if (tpl.draw_area && ctx.chainGroup == null) ctx.pendingMarkerArea.add(createCid);
    socket.send({ type: "marker.create", cid: createCid, data });
    if (ctx.chainGroup != null) ctx.ui.positionLineDone(); // Haken/Papierkorb am letzten Kettenpunkt
  }
  /** Geklonte Marker-Linie (Phase Line) als Ganzes setzen: neue Gruppe, alle Punkte um den Klickpunkt. */
  function placeChainClone(pos: [number, number], tpl: MarkerTemplate): void {
    const cc = tpl.clone_chain;
    if (!cc || writeBlocked()) return;
    const group = Math.floor(Math.random() * 1e9);
    cc.points.forEach((pt, i) => {
      const data: Record<string, unknown> = {
        sidc: tpl.sidc,
        world_x: pos[0] + pt.dx,
        world_y: pos[1] + pt.dy,
        unit_text: tpl.unit_text,
        ai_text: tpl.ai_text,
        extras: tpl.extras ?? {},
        locked: tpl.locked,
        timestamp_visible: tpl.timestamp_visible,
        rotation_degrees: tpl.rotation_degrees,
        icon_rotation: pt.icon_rotation,
        scale: cc.scale,
        phase_id: tpl.phase_id || ctx.currentPhaseId || null,
        linked_group_id: group,
        point_index: i,
        line_color: cc.line_color,
        line_width: cc.line_width,
      };
      if (tpl.layer_id) data.layer_id = tpl.layer_id;
      if (tpl.extra_phase_ids?.length) data.extra_phase_ids = tpl.extra_phase_ids;
      if (tpl.tint) data.tint = tpl.tint;
      socket.send({ type: "marker.create", cid: cid(), data });
    });
  }
  root.querySelector("#tool-marker")?.addEventListener("click", () => {
    ctx.pending = null;
    ctx.pendingPos = null;
    ctx.ui.setMode("place"); // Karte fixiert, Fadenkreuz — jetzt Position klicken
    ctx.awaitingPos = true;
  });
  // ── Karten-Interaktion ────────────────────────────────────────────────
  let suppressClick = false;
  // Touch: ein Tipp auf einen Marker wählt ihn in jedem Modus aus (Menü mit den runden Knöpfen)
  let lastTouchAt = 0;
  map.getCanvas().addEventListener("touchstart", () => (lastTouchAt = Date.now()), { passive: true, signal: sig });
  const isTouchTap = () => Date.now() - lastTouchAt < 1000;
  // Anklickbare Teile eines Markers: unsichtbare Trefferfläche, Symbol, Punkt, Nur-Text und die
  // Beschriftungen (bei der Phase Line z. B. „PL“ und „A“). Liegen mehrere übereinander, feuert
  // MapLibre je Layer — onePerEvent sorgt dafür, dass ein Ereignis nur einmal behandelt wird.
  const HIT_LAYERS = ["marker-hit", "marker-icon", "marker-dot", "marker-textmark", "marker-unittext", "marker-aitext", "chains-hit"];
  // Die Verbindungslinie einer Phase Line wählt nur aus — Ziehen und Drehen bleiben an den Punkten
  const onLineOnly = (e: maplibregl.MapLayerMouseEvent) => e.features?.[0]?.layer?.id === "chains-hit";
  const onePerEvent = (fn: (e: maplibregl.MapLayerMouseEvent) => void) => {
    const seen = new WeakSet<Event>();
    return (e: maplibregl.MapLayerMouseEvent) => {
      if (seen.has(e.originalEvent)) return;
      seen.add(e.originalEvent);
      fn(e);
    };
  };
  const hitMarkerAt = (pt: maplibregl.PointLike): Marker | undefined => {
    for (const f of map.queryRenderedFeatures(pt, { layers: HIT_LAYERS })) {
      const m = markers.get(f.properties?.id as string);
      if (m && phaseOpacity(m, true) > 0) return m;
    }
    return undefined;
  };
  // Klick auf einen Marker wählt ihn aus und zeigt sein Menü (runde Knöpfe). Bearbeiten nur noch über das Zahnrad.
  const onMarkerClick = (e: maplibregl.MapLayerMouseEvent) => {
    if (ctx.dragId || suppressClick) return; // gerade verschoben
    const id = e.features?.[0]?.properties?.id as string;
    const m = markers.get(id);
    if (!m) return; // z. B. Flächen-Symbol (nur Anzeige): Klick geht an die Karte durch
    if (phaseOpacity(m, true) <= 0) return;
    if (ctx.mode !== "move" && ctx.mode !== "markermove" && !isTouchTap()) return;
    e.preventDefault();
    selectMarker(m.id);
  };
  {
    const h = onePerEvent(onMarkerClick);
    for (const ly of HIT_LAYERS) map.on("click", ly, h);
  }

  // Klick ins Leere hebt die Auswahl auf
  map.on("click", (e) => {
    if (!selId) return;
    if (!hitMarkerAt(e.point)) selectMarker(null);
  });

  // Menü des ausgewählten Markers: Infokarte hinter „i“ und runde Aktionsknöpfe
  // maxWidth: Der Standard (240px) schneidet lange Titel ab; das Fenster darf mit dem Titel wachsen
  const selPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 21, maxWidth: "min(36rem, 92vw)", className: "mk-popup ws-palette" });
  let selId: string | null = null;
  const buildMenu = (m: Marker): HTMLElement => {
    const info = ctx.showMarkerInfo ? markerInfoText(m.sidc) : "";
    // setDOMContent statt setHTML: keine HTML-Zeichenkette -> kein Sanitizer-Pfad,
    // Werte landen ausschließlich als textContent.
    const tip = document.createElement("div");
    tip.className = "mk-tip";
    const b = document.createElement("b");
    b.textContent = markerLabel(m) || "—";
    b.className = "mk-tip-title";
    // Infokarte; die Aktionen schweben als runde Knöpfe daneben (wie bei Punkten und Linien)
    const card = document.createElement("div");
    card.className = "mk-tip-card";
    card.append(b);
    tip.append(card);
    const lyName = ctx.tacLayers.find((l) => l.id === m.layer_id)?.name;
    appendTipRows(card, [
      ...(lyName ? [{ ic: "layers", label: t("wiz.layer"), value: lyName }] : []),
      { ic: "user", label: t("marker.author"), value: m.author || "—" },
      { ic: "clock", label: t("phase.assign"), value: phaseNameOf(m.phase_id) },
    ]);
    if (info) {
      const d = document.createElement("div");
      d.className = "mk-tip-info";
      d.textContent = info;
      card.append(d);
    }
    // Runde Knöpfe am ausgewählten Marker: Info (Karte nur beim Hover auf „i“) · Bearbeiten · Löschen; verschoben wird durch Ziehen
    tip.classList.add("mk-tip-compact");
    const acts = document.createElement("div");
    acts.className = "mk-acts";
    const mkBtn = (ic: string, title: string, ok: boolean, cls = ""): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `icon-btn ${cls}`.trim();
      b.title = title;
      b.disabled = !ok;
      b.innerHTML = icon(ic, 16);
      return b;
    };
    const inf = mkBtn("info", t("common.info"), true, "mk-act-info");
    inf.setAttribute("aria-expanded", "false");
    const setInfo = (on: boolean) => {
      tip.classList.toggle("info-on", on);
      inf.setAttribute("aria-expanded", String(on));
    };
    inf.addEventListener("mouseenter", () => setInfo(true));
    inf.addEventListener("mouseleave", () => setInfo(false));
    inf.addEventListener("focus", () => setInfo(true));
    inf.addEventListener("blur", () => setInfo(false));
    acts.append(inf);
    tip.append(acts);
    if (!m.released && canWriteObj(m)) {
      const del = mkBtn("trash", t("common.delete"), caps.delete && !m.locked, "mk-act-del");
      const ed = mkBtn("settings", t("common.edit"), caps.move);
      del.addEventListener("click", async () => {
        selectMarker(null);
        if (!(await confirmDialog(t("marker.confirmDelete"), { danger: true, trash: true }))) return;
        for (const x of chainOf(m)) socket.send({ type: "marker.delete", id: x.id });
      });
      ed.addEventListener("click", () => {
        selectMarker(null);
        void editMarker(m);
      });
      acts.append(ed, del);
    }
    return tip;
  };
  // Auswahlrahmen: dezente goldene Umrandung um das Symbol (ohne Text), Größe und Drehung wie das Symbol
  const ringEl = document.createElement("div");
  ringEl.className = "mk-sel-ring ws-palette"; // Gold der Arbeitsfläche
  const selRing = new maplibregl.Marker({ element: ringEl, rotationAlignment: "viewport", pitchAlignment: "viewport" });
  const placeRing = (m: Marker): void => {
    const f = map.querySourceFeatures("markers", { filter: ["==", ["get", "id"], m.id] })[0];
    const pr = f?.properties ?? {};
    const img = pr.icon && !pr.dot && !pr.istext ? map.getImage(String(pr.icon)) : null;
    const k = 0.8 * Number(pr.scale ?? 1);
    // Symbolgröße in CSS-Pixeln; ohne Bild (Punkt-/Text-Marker) ein kleiner Kreis
    const w = img ? (img.data.width / img.pixelRatio) * k : 18;
    const h = img ? (img.data.height / img.pixelRatio) * k : 18;
    ringEl.style.width = `${Math.round(w + 4)}px`;
    ringEl.style.height = `${Math.round(h + 4)}px`;
    ringEl.classList.toggle("round", !img);
    selRing.setLngLat([m.world_x, m.world_y]).setRotation(Number(pr.rot ?? 0)).addTo(map);
  };
  function selectMarker(id: string | null): void {
    const m = id ? markers.get(id) : undefined;
    selId = m ? m.id : null;
    if (!m) {
      selPopup.remove();
      selRing.remove();
      return;
    }
    // Immer nur ein ausgewähltes Element: Punkt/Linie/Fläche abwählen (der Marker-Klick erreicht den Karten-Klick nicht)
    if (ctx.editStrokeId) ctx.ui.setEditStroke(null);
    if (ctx.editAreaId) ctx.ui.setEditArea(null);
    selPopup.setLngLat([m.world_x, m.world_y]).setDOMContent(buildMenu(m)).addTo(map);
    placeRing(m);
  }
  // Marker verschoben (auch von anderen), gelöscht oder ausgeblendet: Menü nachführen
  map.on("sourcedata", (e) => {
    if (!selId || e.sourceId !== "markers" || ctx.dragId) return;
    const m = markers.get(selId);
    if (!m || phaseOpacity(m, true) <= 0) selectMarker(null);
    else {
      selPopup.setLngLat([m.world_x, m.world_y]);
      placeRing(m);
    }
  });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || !selId) return;
      const tg = e.target;
      if (tg instanceof Element && tg.closest("input, textarea, select, [contenteditable]")) return;
      selectMarker(null);
    },
    { signal: sig },
  );
  // Hover: nur Zeiger und Ziel für Tastenkürzel (Kopieren, Info …), kein Menü
  for (const ly of HIT_LAYERS) {
    map.on("mouseenter", ly, (e: maplibregl.MapLayerMouseEvent) => {
      if (ctx.dragId) return;
      const id = e.features?.[0]?.properties?.id as string | undefined;
      const m = id ? markers.get(id) : undefined;
      if (!m || phaseOpacity(m, true) <= 0) return;
      ctx.hoverMarkerId = m.id;
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", ly, (e: maplibregl.MapLayerMouseEvent) => {
      // Beim Wechsel zwischen überlappenden Teilen (Fläche → Beschriftung) bleibt der Marker aktiv
      const still = hitMarkerAt(e.point);
      if (still) {
        ctx.hoverMarkerId = still.id;
        return;
      }
      ctx.hoverMarkerId = null;
      if (!ctx.dragId) map.getCanvas().style.cursor = ctx.ui.modeCursor();
    });
  }

  // Marker ziehen: im Modus "markermove" (linke Taste) ODER im Karten-Modus mit
  // gehaltener mittlerer Maustaste.
  const onMarkerMouseDown = (e: maplibregl.MapLayerMouseEvent) => {
    if (onLineOnly(e)) return;
    const midBtn = e.originalEvent.button === 1;
    const id = e.features?.[0]?.properties?.id as string;
    const leftOnSel = e.originalEvent.button === 0 && !!id && id === selId;
    const wantDrag = caps.move && (ctx.mode === "markermove" || (ctx.mode === "move" && (midBtn || leftOnSel)));
    if (!wantDrag) return;
    const m = id ? markers.get(id) : undefined;
    if (!m || m.locked || !canMoveObj(m)) return;
    e.preventDefault();
    e.originalEvent.preventDefault(); // Mittelklick-Autoscroll unterdrücken
    const dragFromX = m.world_x;
    const dragFromY = m.world_y;
    ctx.dragId = id;
    map.dragPan.disable();
    map.getCanvas().style.cursor = "grabbing";
    let moved = false;
    const onMove = (ev: maplibregl.MapMouseEvent) => {
      const mm = markers.get(ctx.dragId!);
      if (!mm) return;
      if (!moved) {
        moved = true;
        if (selId === mm.id) {
          selPopup.remove();
          selRing.remove();
        }
      }
      ctx.ui.shiftMarkerArea(mm, ev.lngLat.lng, ev.lngLat.lat);
      mm.world_x = ev.lngLat.lng;
      mm.world_y = ev.lngLat.lat;
      ctx.ui.redrawMarkersOnly();
    };
    const onUp = (ev: MouseEvent) => {
      map.off("mousemove", onMove);
      const finished = ctx.dragId;
      ctx.dragId = null;
      suppressClick = true;
      setTimeout(() => (suppressClick = false), 0);
      if (ctx.mode === "move") map.dragPan.enable();
      map.getCanvas().style.cursor = ctx.ui.modeCursor();
      // Menü und Rahmen erst wieder zeigen, wenn die Karte den Marker an der neuen Lage gezeichnet hat
      if (finished && selId === finished) {
        if (moved) afterDraw(map, () => selId === finished && !ctx.dragId && selectMarker(finished));
        else selectMarker(finished);
      }
      if (finished && moved) {
        const cr = map.getCanvas().getBoundingClientRect();
        const ll = map.unproject([ev.clientX - cr.left, ev.clientY - cr.top]);
        const ax = ll.lng;
        const ay = ll.lat;
        socket.send({ type: "marker.move", id: finished, world_x: ax, world_y: ay });
        ctx.ui.pushCmd({
          undo: () => socket.send({ type: "marker.move", id: finished, world_x: dragFromX, world_y: dragFromY }),
          redo: () => socket.send({ type: "marker.move", id: finished, world_x: ax, world_y: ay }),
        });
      }
    };
    map.on("mousemove", onMove);
    // document statt map: Loslassen außerhalb der Karte darf dragId nicht hängen lassen
    document.addEventListener("mouseup", onUp, { once: true, signal: sig });
  };
  {
    const h = onePerEvent(onMarkerMouseDown);
    for (const ly of HIT_LAYERS) map.on("mousedown", ly, h);
  }
  // Rechte Taste auf einem Marker halten und die Maus bewegen: Marker dreht sich um sich selbst
  // (ein eventueller Bereich bleibt stehen). Funktioniert für alle Marker, auch Text-Marker.
  const onMarkerRotateDown = (e: maplibregl.MapLayerMouseEvent) => {
    if (e.originalEvent.button !== 2 || !caps.move || ctx.mode !== "move" || onLineOnly(e)) return;
    const id = e.features?.[0]?.properties?.id as string;
    const m = id ? markers.get(id) : undefined;
    if (!m || m.locked || !canWriteObj(m)) return;
    e.preventDefault();
    const c = map.project([m.world_x, m.world_y]);
    const rect = map.getCanvas().getBoundingClientRect();
    const angleAt = (ev: MouseEvent): number =>
      (Math.atan2(ev.clientX - rect.left - c.x, -(ev.clientY - rect.top - c.y)) * 180) / Math.PI;
    const start = angleAt(e.originalEvent);
    const from = m.icon_rotation || 0;
    const sx = e.originalEvent.clientX;
    const sy = e.originalEvent.clientY;
    let moved = false;
    let cur = from;
    map.dragRotate.disable();
    map.dragPan.disable();
    map.getCanvas().style.cursor = "alias";
    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      moved = true;
      let d = angleAt(ev) - start;
      d = ((((from + d) % 360) + 540) % 360) - 180; // -180..180
      cur = ev.shiftKey ? Math.round(d / 15) * 15 : Math.round(d);
      m.icon_rotation = cur;
      ctx.ui.redrawMarkersOnly();
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      map.dragRotate.enable();
      if (ctx.mode === "move") map.dragPan.enable();
      map.getCanvas().style.cursor = ctx.ui.modeCursor();
      if (!moved) return;
      suppressCtx = true;
      setTimeout(() => (suppressCtx = false), 0);
      socket.send({ type: "marker.modify", id, data: { icon_rotation: cur } });
      ctx.ui.pushCmd({
        undo: () => socket.send({ type: "marker.modify", id, data: { icon_rotation: from } }),
        redo: () => socket.send({ type: "marker.modify", id, data: { icon_rotation: cur } }),
      });
    };
    document.addEventListener("mousemove", onMove, { signal: sig });
    document.addEventListener("mouseup", onUp, { once: true, signal: sig });
  };
  let suppressCtx = false;
  {
    const h = onePerEvent(onMarkerRotateDown);
    for (const ly of HIT_LAYERS) map.on("mousedown", ly, h);
  }
  map.getCanvas().addEventListener("contextmenu", (ev) => suppressCtx && ev.preventDefault(), { signal: sig });
  // Mittelklick auf dem Canvas nie als Browser-Autoscroll interpretieren
  map.getCanvas().addEventListener("mousedown", (ev) => {
    if (ev.button === 1) ev.preventDefault();
  }, { signal: sig });
  // Mittlere Maustaste ziehen = Karte schieben, auch wenn das Werkzeug die Karte fixiert
  // (Zeigen, Linie, Lineal, Radierer …). Im Karten-Werkzeug wird so ein Marker gezogen — dort nicht.
  map.getCanvas().addEventListener("mousedown", (ev) => {
    if (ev.button !== 1 || ctx.mode === "move" || ctx.dragId) return;
    let lx = ev.clientX;
    let ly = ev.clientY;
    const onMove = (e: MouseEvent) => {
      map.panBy([lx - e.clientX, ly - e.clientY], { animate: false });
      lx = e.clientX;
      ly = e.clientY;
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove, { signal: sig });
    document.addEventListener("mouseup", onUp, { signal: sig });
  }, { signal: sig });
  // Marker-Wizard an einer bereits gewählten Position öffnen (Klick im Platzier-Modus / Rechtsklick-Menü)
  function startPlaceAt(pos: [number, number]): void {
    ctx.awaitingPos = false;
    ctx.pendingPos = pos;
    let picked = false;
    openWizard(root, (tpl) => {
      picked = true;
      ctx.pending = tpl;
      ctx.chainGroup = tpl.is_multipoint ? Math.floor(Math.random() * 1e9) : null;
      ctx.chainIndex = 0;
      placeMarker(ctx.pendingPos ?? pos, tpl); // sofort an der geklickten Position
      if (!tpl.is_multipoint) ctx.ui.setMode("move");
    }, {
      ...tplCtx(),
      onClose: () => {
        if (!picked && ctx.mode === "place") ctx.awaitingPos = true; // Abbruch: gleich wieder Position wählen
      },
    });
  }
  // ── Marker-Edit-Panel (zentriertes Fenster, Klick außerhalb schließt) ──
  const chainOf = (m: Marker): Marker[] => markerChain(markers, m);
  /** Felder, die für eine ganze Marker-Linie gelten (Beschriftung, Darstellung, Zuordnung) —
   * Position und Icon-Drehung bleiben je Punkt. */
  const CHAIN_SHARED = ["unit_text", "ai_text", "extras", "phase_id", "extra_phase_ids", "layer_id", "scale", "tint", "line_color", "sidc", "timestamp_visible"] as const;

  /** Zahnrad: ORBAT-Marker öffnen dasselbe Einheiten-Fenster wie das ORBAT-Menü; die Einstellungen
   * nur dieses Markers (Ebene, Phase, Größe …) liegen dort hinter einem eigenen Knopf. */
  async function editMarker(m: Marker): Promise<void> {
    if (m.orbat_node_id && ctx.access.orbat && !ctx.pub
      && (await ctx.ui.editOrbatNode(m.orbat_node_id, { label: t("orbat.markerSettings"), run: () => void openEditPanel(m) }))) return;
    await openEditPanel(m);
  }

  async function openEditPanel(m: Marker): Promise<void> {
    await loadAmplifiers();
    root.querySelector("#editModal")?.remove();
    const orbatOk = !ctx.pub && !!ctx.access.orbat && canWriteObj(m);
    if (orbatOk) await ctx.ui.ensureOrbatCache();
    root.querySelector("#editModal")?.remove(); // Doppelklick: zweiter Aufruf ist während des await dazugekommen
    const m0 = { ...m }; // Stand beim Öffnen des Formulars
    // ORBAT-Verknüpfung nur bei Einheiten-/Gerätesymbolen; bestehende Verknüpfung bleibt lösbar
    const showOrbat = orbatOk && (isForceSymbol(m.sidc) || !!m.orbat_node_id);
    const orbatNodeOpts = showOrbat
      ? ctx.planOrbatCache
          .flatMap((o) => (o.nodes ?? []).map((n) => ({ id: n.id, label: `${o.name} · ${n.name}` })))
      : [];
    const back = document.createElement("div");
    back.className = "edit-modal";
    back.id = "editModal";
    const p = document.createElement("div");
    p.className = "edit-panel";

    // Symbol, Modifikatoren, Größenordnung, Richtung: im Baukasten (Marker-Ansicht von „Marker setzen“)
    const advHtml = isTextMarker(m.sidc)
      ? ""
      : `<section class="mke-sec"><h3>${t("wz.tab.symbol")}</h3><button type="button" class="mke-builder" data-tobuilder title="${t("tip.mk.toBuilder")}">${icon("edit", 14)}<span>${t("mke.toBuilder")}</span>${icon("chevron", 14)}</button></section>`;

    const chain = chainOf(m);
    // Linienhafte Führungszeichen (Phase Line …): Farbe = Linienfarbe (Strich am Symbol + Verbindungslinie)
    const isLineCm = markerLabelCategory(m.sidc) === "line";
    const chainLineColor = chain[0]?.line_color ?? -1;
    const tintDefault = isTextMarker(m.sidc)
      ? "#e6e9ee"
      : isLineCm
        ? chainLineColor === -1 ? "#000000" : packedToHex(chainLineColor)
        : "#000000";
    const tintLbl = isTextMarker(m.sidc) ? t("marker.textColor") : isLineCm ? t("marker.lineColor") : t("marker.color");
    const scalePct = Math.round((m.scale ?? 1) * 100);
    p.classList.add("mk-edit", "ws-palette");
    p.setAttribute("role", "dialog");
    p.setAttribute("aria-label", t("marker.heading"));
    p.innerHTML = `
      <div class="mke-head">
        <img class="edit-ico" src="${esc(iconSrc(m.sidc))}" width="28" height="28" alt="" data-hide-on-error/>
        <strong>${t("marker.heading")}</strong>
        <button type="button" class="icon-btn mke-x" data-close title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
      </div>
      <div class="mke-tabs" role="tablist" aria-label="${t("marker.heading")}">
        <button type="button" role="tab" id="mke-tab-gen" aria-controls="mke-pane-gen" aria-selected="true" data-mtab="gen">${t("mke.tab.general")}</button>
        <button type="button" role="tab" id="mke-tab-asg" aria-controls="mke-pane-asg" aria-selected="false" tabindex="-1" data-mtab="asg">${t("mke.sec.assign")}</button>
      </div>
      <div class="mke-panes">
      <div class="mke-pane" role="tabpanel" id="mke-pane-gen" aria-labelledby="mke-tab-gen" data-mpane="gen">
      ${chain.length > 1 ? `<p class="mke-note">${icon("line", 14)} ${t("marker.chainNote").replace("{n}", String(chain.length))}</p>` : ""}
      <section class="mke-sec">
        <h3>${t("mke.sec.label")}</h3>
        <div class="mke-grid">
          <div class="mke-f"><label>${t("marker.unitText")}</label><input data-unit value="${esc(m.unit_text)}" aria-label="${t("marker.unitText")}" title="${t("tip.mk.unit")}" /></div>
          <div class="mke-f"><label>${t("marker.aiText")}</label><input data-ai value="${esc(m.ai_text)}" aria-label="${t("marker.aiText")}" title="${t("tip.mk.ai")}" /></div>
        </div>
        ${extrasHtml(m.sidc, m.extras)}
      </section>
      <section class="mke-sec">
        <h3>${t("mke.sec.look")}</h3>
        <div class="mke-grid">
          <div class="mke-f"><label>${tintLbl}</label>
            <div class="mke-color"><input type="color" data-tint value="${esc(m.tint || tintDefault)}" aria-label="${tintLbl}" />
              <button type="button" data-tint-reset title="${t("tip.mk.colorReset")}">${t("marker.colorReset")}</button></div></div>
          <div class="mke-f"><label>${t("marker.iconRot")}</label>
            <div class="mke-unit"><input data-rot type="number" value="${m.icon_rotation || 0}" aria-label="${t("marker.iconRot")}" title="${t("tip.mk.rot")}" /><span>°</span></div></div>
        </div>
        <div class="mke-f" title="${t("tip.mk.scale")}"><label>${t("marker.scale")}</label>
          <div class="mke-range"><input type="range" min="25" max="300" step="5" data-mscale value="${scalePct}" aria-label="${t("marker.scale")}" />
            <span data-mscalev>${scalePct}%</span></div></div>
        <label class="chk mke-lock" title="${t("tip.mk.lock")}"><input type="checkbox" class="sw" role="switch" data-lock ${m.locked ? "checked" : ""}/> <span>${icon("lock", 14)} ${t("marker.locked")}</span></label>
        ${isTextMarker(m.sidc) ? "" : `<label class="chk mke-lock" title="${t("tip.wiz.ts")}"><input type="checkbox" class="sw" role="switch" data-ts ${m.timestamp_visible !== false ? "checked" : ""}/> <span>${icon("clock", 14)} ${t("wiz.timestamp")}</span></label>`}
      </section>
      ${advHtml}
      </div>
      <div class="mke-pane" role="tabpanel" id="mke-pane-asg" aria-labelledby="mke-tab-asg" data-mpane="asg" hidden>
      <section class="mke-sec">
        <div class="mke-grid">
          <div class="mke-f"><label>${t("phase.assign")}</label>
            <select data-phase title="${t("tip.draw.phase")}" aria-label="${t("phase.assign")}">
              ${selectablePhases()
                .map(
                  (ph) =>
                    `<option value="${esc(ph.id)}" ${ph.id === m.phase_id ? "selected" : ""}>${esc(ctx.model.phaseLabel(ph))}</option>`,
                )
                .join("")}
            </select></div>
          <div class="mke-f"><label>${t("wiz.layer")}</label>${layerSelectHtml("data-layer", ctx.tacLayers, m.layer_id)}</div>
        </div>
        <div class="mke-f"><label>${t("phase.extra")}</label>
          ${phaseMultiHtml("data-xphases", samePlanePhases(m.phase_id), m.extra_phase_ids ?? [], m.phase_id, true)}</div>
        ${
          showOrbat
            ? `<div class="mke-grid mke-grid-orbat">
                 <div class="mke-f"><label>${t("orbat.nodeLink")}</label>
                   <select data-onode title="${t("tip.mk.onode")}" aria-label="${t("orbat.nodeLink")}">
                     <option value="">${t("orbat.nodeNone")}</option>
                     ${orbatNodeOpts
                       .map((o) => `<option value="${esc(o.id)}" ${o.id === m.orbat_node_id ? "selected" : ""}>${esc(o.label)}</option>`)
                       .join("")}
                   </select></div>
                 <button type="button" data-onode-edit ${m.orbat_node_id ? "" : "hidden"}>${icon("settings", 14)} ${t("orbat.editNode")}</button>
               <div class="mke-f" data-ostr-f ${m.orbat_node_id ? "" : "hidden"}><label>${t("orbat.markerStrength")}</label>
                   <input data-ostr type="number" min="1" value="${m.orbat_strength ?? 1}" aria-label="${t("orbat.markerStrength")}" aria-describedby="mke-ostr-hint" title="${t("tip.mk.ostr")}" /></div>
               </div>
               <p class="mke-hint" id="mke-ostr-hint" data-ostr-hint ${m.orbat_node_id ? "" : "hidden"}>${t("orbat.strengthHint")}</p>`
            : ""
        }
      </section>
      ${
        ctx.ui.canEditArea(m)
          ? `<button type="button" class="mke-area" data-area title="${t("area.markerHint")}">${icon("line", 14)} ${t(m.area ? "area.edit" : "area.draw")}</button>`
          : ""
      }
      </div>
      </div>
      <div class="mke-foot">
        <button type="button" class="icon-btn mke-del" data-del title="${t("common.delete")}" aria-label="${t("common.delete")}">${icon("trash", 16)}</button>
        <span class="grow"></span>
        <button type="button" data-fav title="${t("tip.mk.fav")}">${t("fav.add")}</button>
        <button type="button" data-clone title="${t("tip.mk.clone")}">${t("marker.clone")}</button>
        <button type="button" class="primary" data-apply>${t("common.apply")}</button>
      </div>`;
    back.appendChild(p);

    // Ergebnis aus dem Baukasten: wird erst mit „Übernehmen“ gespeichert
    let pendingSidc: string | null = null;
    let pendingDir: number | null = null;
    const nextSidc = () => pendingSidc ?? m.sidc;
    let tint = m.tint || "";
    const tintIn = p.querySelector<HTMLInputElement>("[data-tint]")!;
    const refreshIco = () => {
      const ico = p.querySelector<HTMLImageElement>(".edit-ico")!;
      const sidc = nextSidc();
      const want = tint;
      delete ico.dataset.msFallback; // neues Symbol: milsymbol-Ersatz darf wieder greifen
      ico.src = iconSrc(sidc, 28, want || undefined);
      // milsymbol kennt nicht jedes Zeichen (z. B. Phase Line) → dann das PNG selbst einfärben
      if (want && !ico.src.startsWith("data:"))
        void tintedPngSrc(sidc, want).then((src) => {
          if (src && tint === want) ico.src = src;
        });
    };
    tintIn.addEventListener("input", () => {
      tint = tintIn.value;
      refreshIco();
    });
    p.querySelector("[data-tint-reset]")!.addEventListener("click", () => {
      // Linien-Zeichen: Standard = schwarz (Strich und Verbindungslinie), sonst eigene Farbe entfernen
      tint = isLineCm ? "#000000" : "";
      tintIn.value = isLineCm ? "#000000" : tintDefault;
      refreshIco();
    });
    p.querySelector("[data-tobuilder]")?.addEventListener("click", () => {
      const unitIn = p.querySelector<HTMLInputElement>("[data-unit]")!;
      const aiIn = p.querySelector<HTMLInputElement>("[data-ai]")!;
      void openWizard(
        root,
        (tpl) => {
          pendingSidc = tpl.sidc;
          pendingDir = tpl.rotation_degrees;
          unitIn.value = tpl.unit_text;
          aiIn.value = tpl.ai_text;
          refreshIco();
        },
        { edit: { sidc: nextSidc(), unit_text: unitIn.value, ai_text: aiIn.value, rotation_degrees: pendingDir ?? m.rotation_degrees ?? -1 } },
        t("common.apply"),
      );
    });
    refreshIco();
    root.appendChild(back);
    {
      wireEditTabs(p); // Allgemein | Zuordnung, Höhe bleibt beim Wechsel gleich
    }
    p.querySelector("[data-onode-edit]")?.addEventListener("click", () => {
      const id = p.querySelector<HTMLSelectElement>("[data-onode]")!.value;
      if (id) void ctx.ui.editOrbatNode(id);
    });
    p.querySelector("[data-onode]")?.addEventListener("change", (e) => {
      p.querySelector<HTMLElement>("[data-onode-edit]")!.hidden = !(e.target as HTMLSelectElement).value;
    });
    {
      // Stärke erst zeigen, wenn ein ORBAT-Knoten gewählt ist
      const on = p.querySelector<HTMLSelectElement>("[data-onode]");
      on?.addEventListener("change", () => {
        const off = !on.value;
        p.querySelector<HTMLElement>("[data-ostr-f]")!.hidden = off;
        p.querySelector<HTMLElement>("[data-ostr-hint]")!.hidden = off;
      });
    }
    {
      const phSel = p.querySelector<HTMLSelectElement>("[data-phase]")!;
      phSel.addEventListener("change", () => {
        const host = p.querySelector<HTMLElement>("[data-xphases]");
        if (!host) return;
        const cur = readPhaseMulti(p, "data-xphases");
        host.outerHTML = phaseMultiHtml("data-xphases", samePlanePhases(phSel.value || null), cur, phSel.value || null, true);
      });
    }
    {
      const ms = p.querySelector<HTMLInputElement>("[data-mscale]")!;
      const mv = p.querySelector<HTMLSpanElement>("[data-mscalev]")!;
      const fill = () => {
        mv.textContent = `${ms.value}%`;
        ms.style.setProperty("--rb-fill", `${((Number(ms.value) - 25) / (300 - 25)) * 100}%`);
      };
      ms.addEventListener("input", fill);
      fill();
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const close = () => {
      back.remove();
      document.removeEventListener("keydown", onEsc); // auch beim Schließen per Übernehmen/Löschen/Klick daneben
    };
    back.addEventListener("mousedown", (e) => {
      if (e.target === back) close();
    });
    p.querySelector("[data-close]")?.addEventListener("click", () => close());
    document.addEventListener("keydown", onEsc, { signal: sig });
    p.querySelector("[data-apply]")!.addEventListener("click", () => {
      const data: Record<string, unknown> = {
        unit_text: p.querySelector<HTMLInputElement>("[data-unit]")!.value,
        ai_text: p.querySelector<HTMLInputElement>("[data-ai]")!.value,
        extras: readExtras(p, m.extras),
        icon_rotation: Number(p.querySelector<HTMLInputElement>("[data-rot]")!.value) || 0,
        phase_id: p.querySelector<HTMLSelectElement>("[data-phase]")!.value || ctx.currentPhaseId || null,
        layer_id: p.querySelector<HTMLSelectElement>("[data-layer]")
          ? p.querySelector<HTMLSelectElement>("[data-layer]")!.value || null
          : (m.layer_id ?? null),
        extra_phase_ids: readPhaseMulti(p, "data-xphases"),
        scale: Math.max(0.25, Math.min(3, Number(p.querySelector<HTMLInputElement>("[data-mscale]")!.value) / 100 || 1)),
        tint,
        ...(p.querySelector("[data-ts]") ? { timestamp_visible: p.querySelector<HTMLInputElement>("[data-ts]")!.checked } : {}),
        // Linienfarbe gilt auch für die Verbindungslinie; ohne eigene Farbe bleibt die beim Zeichnen gewählte
        ...(isLineCm ? { line_color: tint ? hexToPacked(tint) : chainLineColor } : {}),
        ...(pendingSidc ? { sidc: pendingSidc } : {}),
        ...(pendingDir !== null ? { rotation_degrees: pendingDir } : {}),
        ...(showOrbat
          ? {
              orbat_node_id: p.querySelector<HTMLSelectElement>("[data-onode]")!.value || null,
              orbat_strength: Math.max(1, Number(p.querySelector<HTMLInputElement>("[data-ostr]")!.value) || 1),
            }
          : {}),
      };
      const wantLock = p.querySelector<HTMLInputElement>("[data-lock]")!.checked;
      // Nur Felder senden, die im Formular tatsächlich geändert wurden (m0 = Stand beim Öffnen) —
      // sonst überschreibt "Übernehmen" zwischenzeitliche Änderungen anderer Spieler mit dem alten Stand.
      const norm = (v: unknown): string => JSON.stringify(v === "" || v === undefined ? null : v);
      const m0r = m0 as unknown as Record<string, unknown>;
      const changed = Object.keys(data).filter((k) => norm(data[k]) !== norm(m0r[k]));
      const lockChanged = wantLock !== !!m0.locked;
      // Marker-Linie (Phase Line): gemeinsame Felder an ALLE Punkte, damit Beschriftung,
      // Phase usw. nie auseinanderlaufen — auch bisher abweichende Punkte werden angeglichen.
      type Step = { id: string; data: Record<string, unknown>; before: Record<string, unknown>; lock?: [boolean, boolean] };
      const steps: Step[] = [];
      for (const x of chain) {
        const cur = (markers.get(x.id) ?? x) as unknown as Record<string, unknown>;
        const d: Record<string, unknown> = {};
        if (x.id === m.id) for (const k of changed) d[k] = data[k];
        else for (const k of CHAIN_SHARED) if (k in data && norm(data[k]) !== norm(cur[k])) d[k] = data[k];
        const before: Record<string, unknown> = {};
        for (const k of Object.keys(d)) before[k] = cur[k];
        const lk: [boolean, boolean] | undefined =
          lockChanged || (chain.length > 1 && !!cur.locked !== wantLock) ? [!!cur.locked, wantLock] : undefined;
        if (Object.keys(d).length || lk) steps.push({ id: x.id, data: d, before, lock: lk });
      }
      if (!steps.length) {
        close();
        return;
      }
      const run = (undo: boolean) => {
        for (const st of steps) {
          const d = undo ? st.before : st.data;
          if (Object.keys(d).length) socket.send({ type: "marker.modify", id: st.id, data: d });
          if (st.lock) socket.send({ type: "marker.lock", id: st.id, locked: undo ? st.lock[0] : st.lock[1] });
        }
      };
      run(false);
      ctx.ui.pushCmd({ undo: () => run(true), redo: () => run(false) });
      close();
    });
    p.querySelector("[data-area]")?.addEventListener("click", () => {
      close();
      if (m.area) ctx.ui.setEditArea(m.id);
      else ctx.ui.startAreaDraw(m.id);
    });
    p.querySelector("[data-del]")!.addEventListener("click", () => {
      for (const x of chain) socket.send({ type: "marker.delete", id: x.id });
      close();
    });
    p.querySelector("[data-clone]")!.addEventListener("click", () => {
      ctx.chainGroup = null;
      // Marker-Linie: ganze Linie klonen — der Klick setzt den geöffneten Punkt, die übrigen folgen im gleichen Abstand
      const cloneChain =
        chain.length > 1
          ? {
              points: chain.map((x) => ({ dx: x.world_x - m.world_x, dy: x.world_y - m.world_y, icon_rotation: x.icon_rotation || 0 })),
              line_color: chain[0].line_color,
              line_width: chain[0].line_width,
              scale: m.scale ?? 1,
            }
          : undefined;
      ctx.ui.setMode("place");
      ctx.awaitingPos = false;
      ctx.pending = {
        sidc: m.sidc,
        unit_text: m.unit_text,
        ai_text: m.ai_text,
        extras: m.extras,
        layer_id: m.layer_id,
        extra_phase_ids: m.extra_phase_ids ?? [],
        locked: m.locked,
        timestamp_visible: true,
        rotation_degrees: m.rotation_degrees,
        tint: m.tint || "",
        is_multipoint: false,
        max_line_points: 0,
        clone_chain: cloneChain,
      };
      close();
    });
    p.querySelector("[data-fav]")!.addEventListener("click", async () => {
      const label = await promptDialog(t("fav.labelPrompt"), { value: m.unit_text || m.sidc.slice(0, 8) });
      if (!label) return;
      try {
        await api.addFavorite({
          label,
          sidc: m.sidc,
          rotation_degrees: m.rotation_degrees,
          unit_text: m.unit_text,
          ai_text: m.ai_text,
          channel: m.channel,
          tint: m.tint || "",
          is_multipoint: m.linked_group_id != null && m.linked_group_id >= 0,
          max_line_points: 0,
        });
        await ctx.ui.reloadFavs();
      } catch (err) {
        toastError(err);
      }
    });
  }
  ctx.tools.place = {
    click: (e) => {
      const pos: [number, number] = [e.lngLat.lng, e.lngLat.lat];
      if (ctx.awaitingPos) {
        startPlaceAt(pos);
        return;
      }
      if (ctx.pending?.clone_chain) {
        placeChainClone(pos, ctx.pending);
        ctx.ui.setMode("move");
        return;
      }
      if (ctx.pending) {
        placeMarker(pos, ctx.pending);
        const done =
          !ctx.pending.is_multipoint || (ctx.pending.max_line_points > 0 && ctx.chainIndex >= ctx.pending.max_line_points);
        if (done) ctx.ui.setMode("move");
      }
    },
  };
  Object.assign(ctx.ui, { placeMarker, startPlaceAt, openEditPanel });
}
