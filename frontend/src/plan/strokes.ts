// Linien und Lineal: Phasenlinien zeichnen (Linien-Stil-Panel, ✓/Zahnrad/Papierkorb am Endpunkt),
// Linien-Einstellungen, Stützpunkte ziehen, Messlinien (Schrägentfernung) mit eigenem Phasen-/Layer-Menü.
import type { GeoJSONSource } from "maplibre-gl";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog } from "../notify";
import { layerSelectHtml, phaseMultiHtml, readPhaseMulti } from "../sidc/layerui";
import { lngLatToWorld } from "../sidc/sidc";
import { cid } from "../ws";
import { AREA_CLOSE_PX, type LngLat2, type PlanCtx, type Stroke } from "./ctx";
import { wireColorBox } from "./dots";
import { areaFillHtml, areaLabelHtml, defaultAreaFill, wireAreaFields } from "./strokeArea";
import { editPaneOpen, editTabsHtml, wireEditTabs } from "./editTabs";
import { MEASURE_KIND, normPattern, normStrength } from "../mapAreas";
import { fmtDist, hexToPacked, lineDraftFC } from "./geo";
import { isStrokeDot } from "./render";
import { afterDraw, appendTipRows } from "./tipRows";

export function initStrokes(ctx: PlanCtx): void {
  const { map, socket, root, strokes, canEdit, caps, cal, sig, lineColors, lineWidths, phaseListeners } = ctx;
  const { planeBlocked, selectablePhases, samePlanePhases, measureVisible } = ctx.model;
  ctx.measurePhaseId = ctx.currentPhaseId || null;
  // Phase: immer die aktive Phase; taktischer Layer: gemeinsame Auswahl im Panel „Taktischer Layer“ (layerPick.ts)
  {
    phaseListeners.push(() => {
      ctx.measurePhaseId = ctx.currentPhaseId || null;
      redrawMeasure();
    });
  }
  ctx.linePhaseId = ctx.currentPhaseId || null;

  const lineDoneBtn = root.querySelector<HTMLButtonElement>("#lineDone")!;
  const strokeGearBtn = root.querySelector<HTMLButtonElement>("#strokeGear")!;
  const strokeDelBtn = root.querySelector<HTMLButtonElement>("#strokeDel")!;
  // Punkt bearbeiten: statt des Hakens ein „i“, dessen Hover eine Infokarte zum Punkt zeigt (wie beim Marker)
  const strokeInfoBtn = document.createElement("button");
  strokeInfoBtn.type = "button";
  strokeInfoBtn.className = "line-done line-gear ws-palette";
  strokeInfoBtn.id = "strokeInfo";
  strokeInfoBtn.title = t("common.info");
  strokeInfoBtn.setAttribute("aria-expanded", "false");
  strokeInfoBtn.innerHTML = icon("info", 16);
  strokeInfoBtn.hidden = true;
  const strokeInfoCard = document.createElement("div");
  strokeInfoCard.className = "mk-tip-card stroke-info-card ws-palette";
  strokeInfoCard.hidden = true;
  strokeDelBtn.after(strokeInfoBtn, strokeInfoCard);
  let groupMidX = 0; // Mitte der Knopfgruppe (= Ankerpunkt), gesetzt in positionLineDone
  const showStrokeInfo = (on: boolean) => {
    const s = ctx.editStrokeId ? strokes.get(ctx.editStrokeId) : undefined;
    strokeInfoBtn.setAttribute("aria-expanded", String(on && !!s));
    if (!on || !s) {
      strokeInfoCard.hidden = true;
      return;
    }
    const tip = document.createElement("div");
    tip.className = "mk-tip";
    const b = document.createElement("b");
    b.className = "mk-tip-title";
    b.textContent = s.name?.trim() || t(isStrokeDot(s) ? "dot.title" : s.kind === MEASURE_KIND ? "measure.title" : "line.title");
    tip.append(b);
    const lyName = ctx.tacLayers.find((l) => l.id === s.layer_id)?.name;
    appendTipRows(tip, [
      ...(lyName ? [{ ic: "layers", label: t("wiz.layer"), value: lyName }] : []),
      { ic: "user", label: t("marker.author"), value: s.author || "—" },
      { ic: "clock", label: t("phase.assign"), value: ctx.model.phaseNameOf(s.phase_id ?? null) },
    ]);
    strokeInfoCard.replaceChildren(tip);
    strokeInfoCard.hidden = false;
    // mittig über der Knopfgruppe, 6 px Abstand
    const br = strokeInfoBtn.getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    strokeInfoCard.style.left = `${Math.round(groupMidX - strokeInfoCard.offsetWidth / 2)}px`;
    strokeInfoCard.style.top = `${Math.round(br.top - rr.top - 6 - strokeInfoCard.offsetHeight)}px`;
  };
  strokeInfoBtn.addEventListener("mouseenter", () => showStrokeInfo(true));
  strokeInfoBtn.addEventListener("mouseleave", () => showStrokeInfo(false));
  strokeInfoBtn.addEventListener("focus", () => showStrokeInfo(true));
  strokeInfoBtn.addEventListener("blur", () => showStrokeInfo(false));
  // Anker für den grünen Haken (und das Zahnrad): letzter Punkt der laufenden
  // Linie bzw. der gerade bearbeiteten Linie/Messlinie.
  // Marker-Kette (Phasenlinie aus Markern) läuft: Haken/Papierkorb am letzten gesetzten Punkt
  const chainRunning = (): boolean => ctx.mode === "place" && ctx.chainGroup != null && ctx.chainIndex >= 1 && !!ctx.chainLast;
  const doneAnchor = (): [number, number] | null => {
    if (chainRunning()) return ctx.chainLast;
    if (ctx.mode === "line" && ctx.linePts.length >= 2) return ctx.linePts[ctx.linePts.length - 1];
    if (ctx.mode === "measure" && ctx.measureActive.length >= 2) return ctx.measureActive[ctx.measureActive.length - 1];
    if (ctx.editStrokeId) {
      const p = strokes.get(ctx.editStrokeId)?.points;
      if (p && p.length) return p[p.length - 1] as [number, number];
    }
    return null;
  };
  const positionLineDone = () => {
    const a = doneAnchor();
    // Zahnrad nur beim Bearbeiten einer bestehenden Phasenlinie, Papierkorb auch bei Messlinien
    const running = (ctx.mode === "line" && ctx.linePts.length >= 2) || (ctx.mode === "measure" && ctx.measureActive.length >= 2);
    const es = ctx.editStrokeId ? strokes.get(ctx.editStrokeId) : undefined;
    const ro = !!es && ctx.model.elementReadonly(es.phase_id, es.extra_phase_ids); // andere Ebene: nur das „i“
    const showGear = !!ctx.editStrokeId && !running && !ro;
    const showDel = (!!ctx.editStrokeId && !ro) || running || chainRunning(); // laufend: Löschen = verwerfen
    // bestehender Punkt / bestehende Linie ausgewählt: „i“ statt Haken (Haken nur beim laufenden Zeichnen)
    const dotEdit = !!es && !running && !chainRunning();
    if (!a) {
      lineDoneBtn.hidden = true;
      strokeGearBtn.hidden = true;
      strokeDelBtn.hidden = true;
      strokeInfoBtn.hidden = true;
      strokeInfoCard.hidden = true;
      return;
    }
    const p = map.project(a);
    // #map ist um die Topbar-Höhe nach unten versetzt — die Buttons liegen in
    // #app, also den Versatz addieren (fester Bildschirm-Abstand, skaliert nicht).
    const mr = map.getContainer().getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    const bx = mr.left - rr.left + p.x;
    const by = mr.top - rr.top + p.y;
    // Knopfgruppe mittig über dem Ankerpunkt (wie das Marker-Menü): 32 px Knöpfe, 6 px Abstand
    const first = dotEdit ? strokeInfoBtn : lineDoneBtn;
    const btns = [first, ...(showGear ? [strokeGearBtn] : []), ...(showDel ? [strokeDelBtn] : [])];
    lineDoneBtn.hidden = dotEdit;
    strokeInfoBtn.hidden = !dotEdit;
    if (!dotEdit) strokeInfoCard.hidden = true;
    strokeGearBtn.hidden = !showGear;
    strokeDelBtn.hidden = !showDel;
    const total = btns.length * 32 + (btns.length - 1) * 6;
    groupMidX = bx;
    btns.forEach((b, i) => {
      b.style.left = `${Math.round(bx - total / 2 + i * 38)}px`;
      b.style.top = `${Math.round(by - 50)}px`;
    });
  };
  lineDoneBtn.addEventListener("click", () => {
    if (chainRunning()) ctx.ui.setMode("move"); // Kette fertig
    else if (ctx.mode === "line" && ctx.linePts.length >= 2) finishLine();
    else if (ctx.mode === "measure" && ctx.measureActive.length >= 2) commitMeasure();
    else if (ctx.editStrokeId) ctx.ui.setEditStroke(null);
  });
  strokeGearBtn.addEventListener("click", () => {
    if (ctx.editStrokeId) openStrokeSettings(ctx.editStrokeId);
  });
  strokeDelBtn.addEventListener("click", async () => {
    if (chainRunning()) {
      // laufende Marker-Kette verwerfen: alle Punkte dieser Kette löschen
      for (const m of [...ctx.markers.values()]) if (m.linked_group_id === ctx.chainGroup) socket.send({ type: "marker.delete", id: m.id });
      ctx.ui.setMode("move");
      return;
    }
    const saved = !(ctx.mode === "line" && ctx.linePts.length >= 2) && !(ctx.mode === "measure" && ctx.measureActive.length >= 2);
    const editDot = !!ctx.editStrokeId && isStrokeDot(strokes.get(ctx.editStrokeId) ?? ({} as Stroke));
    const ask = t(editDot ? "dot.confirmDelete" : "line.confirmDelete");
    if (saved && ctx.editStrokeId && !(await confirmDialog(ask, { danger: true, trash: true }))) return;
    if (ctx.mode === "line" && ctx.linePts.length >= 2) {
      cancelLine(); // laufende Linie verwerfen
    } else if (ctx.mode === "measure" && ctx.measureActive.length >= 2) {
      ctx.measureActive = [];
      ctx.measureCursor = null;
      redrawMeasure();
    } else if (ctx.editStrokeId) {
      const es = strokes.get(ctx.editStrokeId);
      if (caps.draw && !(es && ctx.model.elementReadonly(es.phase_id, es.extra_phase_ids))) deleteStroke(ctx.editStrokeId);
      ctx.ui.setEditStroke(null);
    }
  });
  // ── Fläche schließen: Klick nahe am Startpunkt (ab 3 Punkten) schließt die Linie zur Fläche ──
  const nearStart = (p: LngLat2 | null): boolean => {
    if (!p || ctx.linePts.length < 3) return false;
    const a = map.project(ctx.linePts[0]);
    const b = map.project(p);
    return Math.hypot(a.x - b.x, a.y - b.y) <= AREA_CLOSE_PX;
  };
  const refreshLineDraft = () => {
    const src = map.getSource("linedraft") as GeoJSONSource | undefined;
    src?.setData(lineDraftFC(ctx.linePts, ctx.lineCursor, nearStart(ctx.lineCursor)));
    positionLineDone();
  };

  // ── Undo/Redo für Linien: Anlegen, Löschen, Einstellungen, Stützpunkte ──
  // Wird eine gelöschte Linie per Undo/Redo neu angelegt, bekommt sie eine neue ID — ``alias`` führt die
  // ursprüngliche ID auf die aktuelle, damit ältere Befehle (z. B. Einstellungen) weiter greifen.
  const alias = new Map<string, string>();
  const resolve = (id: string): string => {
    let cur = id;
    for (let i = 0; i < 50 && alias.has(cur); i++) cur = alias.get(cur)!;
    return cur;
  };
  const pendingCommits = new Map<string, (id: string) => void>();
  const sendCommit = (data: Record<string, unknown>, onId: (id: string) => void): void => {
    const c = cid();
    pendingCommits.set(c, onId);
    socket.send({ type: "stroke.commit", cid: c, data });
  };
  const strokeCommitted = (c: string, id: string): void => {
    const f = pendingCommits.get(c);
    if (!f) return;
    pendingCommits.delete(c);
    f(id);
  };
  /** Linie anlegen (mit Undo = löschen, Redo = neu anlegen). */
  const commitStroke = (data: Record<string, unknown>, onCreated?: (id: string) => void): void => {
    let origId: string | null = null;
    const onId = (id: string) => {
      if (!origId) {
        origId = id;
        onCreated?.(id);
      } else if (id !== origId) alias.set(resolve(origId), id);
    };
    sendCommit(data, onId);
    ctx.ui.pushCmd({
      undo: () => {
        if (!origId) return;
        const id = resolve(origId);
        if (ctx.editStrokeId === id) ctx.ui.setEditStroke(null);
        socket.send({ type: "stroke.delete", id });
      },
      redo: () => sendCommit(data, onId),
    });
  };
  /** Daten einer bestehenden Linie zum Neu-Anlegen (Undo des Löschens). */
  const strokeData = (s: Stroke): Record<string, unknown> => ({
    kind: s.kind || "phaseline", // Punkte bleiben Punkte (kind "dot")
    points: s.points.map((p) => [p[0], p[1]]),
    color: s.color,
    width: s.width,
    phase_id: s.phase_id ?? null,
    extra_phase_ids: [...(s.extra_phase_ids ?? [])],
    layer_id: s.layer_id ?? null,
    closed: s.closed === true,
    name: s.name ?? "",
    sidc: s.sidc ?? "",
    ai_text: s.ai_text ?? "",
    fill: s.fill !== false,
    fill_pattern: normPattern(s.fill_pattern),
    fill_strength: normStrength(s.fill_strength),
  });
  const deleteStroke = (id: string): void => {
    const s = strokes.get(id);
    socket.send({ type: "stroke.delete", id });
    if (!s) return;
    const data = strokeData(s);
    ctx.ui.pushCmd({
      undo: () => sendCommit(data, (nid) => alias.set(resolve(id), nid)),
      redo: () => socket.send({ type: "stroke.delete", id: resolve(id) }),
    });
  };
  /** Felder einer Linie ändern (mit Undo auf den vorherigen Stand der geänderten Felder). */
  const modifyStroke = (id: string, data: Record<string, unknown>): void => {
    const s = strokes.get(id) as unknown as Record<string, unknown> | undefined;
    const norm = (v: unknown): string => JSON.stringify(v === undefined ? null : v);
    const changed: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};
    for (const k of Object.keys(data)) {
      const prev = k === "fill" ? s?.[k] !== false : k === "closed" ? s?.[k] === true : s?.[k];
      if (s && norm(data[k]) === norm(prev)) continue;
      changed[k] = data[k];
      before[k] = prev === undefined ? (k === "name" || k === "sidc" ? "" : null) : JSON.parse(norm(prev));
    }
    if (!Object.keys(changed).length) return;
    socket.send({ type: "stroke.modify", id, data: changed });
    ctx.ui.pushCmd({
      undo: () => socket.send({ type: "stroke.modify", id: resolve(id), data: before }),
      redo: () => socket.send({ type: "stroke.modify", id: resolve(id), data: changed }),
    });
  };

  // Höhe an einem Punkt — dieselbe Quelle wie im HUD (2D: DEM-Kacheln, 3D: Terrain-Mesh).
  const elevationAt = (lng: number, lat: number): number => {
    try {
      const el = ctx.is3D
        ? (map.queryTerrainElevation({ lng, lat }) ?? 0) / 1.5
        : ctx.ui.sampleElevation(lng, lat);
      return el ?? 0;
    } catch {
      return 0;
    }
  };
  // Lineal misst die tatsächliche Schrägentfernung (Horizontaldistanz + Höhenunterschied),
  // nicht nur die 2D-Kartendistanz.
  const pathLen = (pts: [number, number][]): number => {
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = lngLatToWorld(cal, pts[i - 1][0], pts[i - 1][1]);
      const [bx, by] = lngLatToWorld(cal, pts[i][0], pts[i][1]);
      const horiz = Math.hypot(bx - ax, by - ay);
      const dz = elevationAt(pts[i][0], pts[i][1]) - elevationAt(pts[i - 1][0], pts[i - 1][1]);
      s += Math.hypot(horiz, dz);
    }
    return s;
  };
  const redrawMeasure = () => {
    const src = map.getSource("measure") as GeoJSONSource | undefined;
    if (!src) return;
    const feats: GeoJSON.Feature[] = [];
    // Alle Messlinien gestrichelt (wie die Vorschau). Zwischen je zwei Punkten die
    // Teilstrecke, am Ende zusätzlich die Gesamtstrecke.
    const addLine = (id: string, pts: [number, number][]) => {
      if (pts.length >= 2)
        feats.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: pts },
          properties: { kind: "line", mid: id, dashed: true },
        });
      for (const p of pts)
        feats.push({ type: "Feature", geometry: { type: "Point", coordinates: p }, properties: { kind: "pt", mid: id } });
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        feats.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] },
          properties: { kind: "label", label: fmtDist(pathLen([a, b])) },
        });
      }
      if (pts.length >= 3)
        feats.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: pts[pts.length - 1] },
          properties: { kind: "label", label: `Σ ${fmtDist(pathLen(pts))}` },
        });
    };
    for (const st of strokes.values())
      if (st.kind === MEASURE_KIND && measureVisible(st as { phase_id: string | null; extra_phase_ids: string[]; layer_id: string | null }))
        addLine(st.id, st.points as [number, number][]);
    if (ctx.measureActive.length) {
      const live = ctx.measureCursor ? [...ctx.measureActive, ctx.measureCursor] : ctx.measureActive;
      addLine("__active", live);
    }
    src.setData({ type: "FeatureCollection", features: feats });
    positionLineDone();
  };
  const commitMeasure = () => {
    // Doppelklick setzt den letzten Punkt doppelt — Duplikat entfernen
    const n = ctx.measureActive.length;
    if (n >= 2 && ctx.measureActive[n - 1][0] === ctx.measureActive[n - 2][0] && ctx.measureActive[n - 1][1] === ctx.measureActive[n - 2][1])
      ctx.measureActive.pop();
    if (ctx.measureActive.length >= 2 && caps.draw && !planeBlocked())
      commitStroke({
        kind: MEASURE_KIND, // gespeichert + synchronisiert wie eine Zeichenlinie, mit Distanz-Labels
        points: ctx.measureActive.map((p) => [p[0], p[1]]),
        color: hexToPacked("#ffd166"),
        width: 2,
        name: "",
        phase_id: ctx.measurePhaseId ?? ctx.currentPhaseId ?? null,
        extra_phase_ids: [], // weitere Phasen erst nach dem Platzieren (Bearbeiten-Menü)
        layer_id: ctx.activeLayerId,
      });
    ctx.measureActive = [];
    ctx.measureCursor = null;
    redrawMeasure();
  };
  // Linien-Stil-Panel
  // Farbe: Linienpalette plus freie Farbwahl (wie beim Punkt-Werkzeug)
  wireColorBox(root.querySelector<HTMLDivElement>("#lc")!, lineColors, () => ctx.lineColor, (c) => (ctx.lineColor = c));
  // Stärke als Regler über die erlaubten Linienstärken (Stufen aus der Linienkonfiguration, aufsteigend)
  {
    const widths = [...new Set(lineWidths.map((w) => w.width))].sort((a, b) => a - b);
    const lw = root.querySelector<HTMLInputElement>("#lw")!;
    const lwV = root.querySelector<HTMLSpanElement>("#lw-v")!;
    const sync = () => {
      const i = Number(lw.value);
      lwV.textContent = String(widths[i]);
      lw.setAttribute("aria-valuetext", String(widths[i]));
      lw.style.setProperty("--rb-fill", `${widths.length > 1 ? (i / (widths.length - 1)) * 100 : 100}%`);
    };
    lw.max = String(Math.max(0, widths.length - 1));
    const start = widths.indexOf(ctx.lineWidth);
    lw.value = String(start >= 0 ? start : 0);
    lw.disabled = widths.length < 2;
    sync();
    lw.addEventListener("input", () => {
      ctx.lineWidth = widths[Number(lw.value)];
      sync();
    });
  }
  // Phase: immer die aktive Phase (Auswahl im Panel entfernt)
  phaseListeners.push(() => {
    ctx.linePhaseId = ctx.currentPhaseId || null;
  });
  const finishLine = () => {
    if (ctx.linePts.length >= 2 && planeBlocked()) return;
    if (ctx.linePts.length >= 2) commitStroke(lineData(ctx.linePts));
    ctx.linePts = [];
    refreshLineDraft();
  };
  function lineData(pts: LngLat2[]): Record<string, unknown> {
    return {
      kind: "phaseline",
      points: pts,
      color: ctx.lineColor,
      width: ctx.lineWidth,
      phase_id: ctx.linePhaseId ?? ctx.currentPhaseId ?? null,
      extra_phase_ids: [], // weitere Phasen erst nach dem Platzieren (Bearbeiten-Menü)
      layer_id: ctx.activeLayerId,
    };
  }
  // Linie zur Fläche geschlossen → gleich als Fläche speichern (Standardfüllung) und den normalen
  // Linien-Dialog öffnen; Name, Symbol und Füllung werden dort gesetzt (kein eigener Benennen-Dialog mehr)
  const closeLine = () => {
    if (ctx.linePts.length < 3 || planeBlocked()) return;
    const base = lineData([...ctx.linePts]);
    ctx.linePts = [];
    ctx.lineCursor = null;
    refreshLineDraft();
    commitStroke({ ...base, closed: true, name: "", ai_text: "", sidc: "", ...defaultAreaFill() }, (id) => openStrokeSettings(id));
  };
  // Laufende Linie verwerfen (Rechtsklick / Escape) — ohne sie zu setzen.
  const cancelLine = () => {
    ctx.linePts = [];
    refreshLineDraft();
  };
  // Zahnrad an einer bestehenden Phasenlinie: Phase/Ebene, Channel, Farbe, Breite
  function openStrokeSettings(strokeId: string): void {
    const s = strokes.get(strokeId);
    if (!s) return;
    if (isStrokeDot(s)) {
      ctx.ui.openDotSettings(strokeId); // Punkt: eigener kleiner Dialog (dots.ts)
      return;
    }
    const isClosed = s.closed === true && s.points.length >= 3;
    const back = document.createElement("div");
    back.className = "edit-modal area-name-dlg";
    const isMeasure = s.kind === MEASURE_KIND;
    const title = t(isMeasure ? "measure.title" : "line.title");
    // Stärke als Regler über die festen Linienstärken (wie im Linien-Panel)
    const widths = lineWidths.map((w) => w.width);
    if (!widths.includes(s.width)) widths.push(s.width);
    widths.sort((a, b) => a - b);
    const wIdx = Math.max(0, widths.indexOf(s.width));
    back.innerHTML = `<div class="edit-panel mk-edit ws-palette" role="dialog" aria-label="${esc(title)}">
      <div class="mke-head">
        <span class="mke-ic">${icon(isMeasure ? "ruler" : "line", 20)}</span>
        <strong>${esc(title)}</strong>
        <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
      </div>
      ${isMeasure ? "" : editTabsHtml("lne", esc(title), [["gen", t("mke.tab.general")], ["asg", t("mke.sec.assign")]])}
      <div class="mke-panes">
      ${isMeasure ? "" : `${editPaneOpen("lne", "gen", true)}
      <section class="mke-sec" data-area-block ${isClosed ? "" : "hidden"}>
        <h3>${t("mke.sec.label")}</h3>
        ${areaLabelHtml({ name: s.name ?? "", ai_text: s.ai_text ?? "", sidc: s.sidc ?? "", fill: s.fill !== false, fill_pattern: normPattern(s.fill_pattern), fill_strength: normStrength(s.fill_strength) })}
      </section>
      <section class="mke-sec">
        <h3>${t("mke.sec.look")}</h3>
        <div class="mke-f"><label>${t("line.color")}</label><div class="line-colors mke-colors" data-scolorbox></div></div>
        <div class="mke-f"><label>${t("line.width")}</label>
          <div class="mke-range"><input type="range" data-swidth min="0" max="${widths.length - 1}" step="1" value="${wIdx}" aria-label="${t("line.width")}" aria-valuetext="${widths[wIdx]}" />
            <span data-swidthv>${widths[wIdx]}</span></div></div>
        <label class="chk mke-lock" title="${t("areaName.closedHint")}"><input type="checkbox" class="sw" role="switch" data-sclosed ${isClosed ? "checked" : ""} ${
          s.points.length < 3 ? "disabled" : ""
        }/> <span>${t("areaName.closed")}</span></label>
        <div data-area-fillblock ${isClosed ? "" : "hidden"}>${areaFillHtml({ name: s.name ?? "", ai_text: s.ai_text ?? "", sidc: s.sidc ?? "", fill: s.fill !== false, fill_pattern: normPattern(s.fill_pattern), fill_strength: normStrength(s.fill_strength) })}</div>
      </section>
      </div>`}
      ${isMeasure ? `<div class="mke-pane">` : editPaneOpen("lne", "asg", false)}
      <section class="mke-sec">
        <div class="mke-grid">
          <div class="mke-f" title="${t("tip.draw.phase")}"><label>${t("phase.assign")}</label>
            <select data-sphase aria-label="${t("phase.assign")}">
              ${selectablePhases()
                .map(
                  (ph) =>
                    `<option value="${esc(ph.id)}" ${ph.id === s.phase_id ? "selected" : ""}>${ph.plane === "builder" ? "⚑ " : ""}${esc(ph.name)}</option>`,
                )
                .join("")}
            </select></div>
          <div class="mke-f"><label>${t("wiz.layer")}</label>${layerSelectHtml("data-slayer", ctx.tacLayers, s.layer_id)}</div>
        </div>
        <div class="mke-f"><label>${t("phase.extra")}</label><div data-sx>${phaseMultiHtml("data-xphases", samePlanePhases(s.phase_id), s.extra_phase_ids ?? [], s.phase_id, true)}</div></div>
      </section>
      </div>
      </div>
      <div class="mke-foot"><span class="grow"></span><button type="button" class="primary" data-save>${t("common.save")}</button></div>
    </div>`;
    document.body.appendChild(back);
    wireEditTabs(back);
    let pickedColor = s.color;
    const colorBox = back.querySelector<HTMLElement>("[data-scolorbox]");
    if (colorBox) wireColorBox(colorBox, lineColors, () => pickedColor, (c) => (pickedColor = c));
    // Lineal: nur Phase/Zusatzphasen/Ebene sinnvoll — Abschnitt Darstellung ist dort ausgeblendet (data-slook)
    {
      const wr = back.querySelector<HTMLInputElement>("[data-swidth]");
      const wv = back.querySelector<HTMLElement>("[data-swidthv]");
      const fill = () => {
        if (!wr || !wv) return;
        const w = widths[Number(wr.value)] ?? s.width;
        wv.textContent = String(w);
        wr.setAttribute("aria-valuetext", String(w));
        wr.style.setProperty("--rb-fill", `${widths.length > 1 ? (Number(wr.value) / (widths.length - 1)) * 100 : 100}%`);
      };
      wr?.addEventListener("input", fill);
      fill();
    }
    const readArea = isMeasure ? null : wireAreaFields(back, { name: s.name ?? "", ai_text: s.ai_text ?? "", sidc: s.sidc ?? "", fill: s.fill !== false, fill_pattern: normPattern(s.fill_pattern), fill_strength: normStrength(s.fill_strength) }, root, back);
    const closedIn = back.querySelector<HTMLInputElement>("[data-sclosed]");
    closedIn?.addEventListener("change", () => {
      for (const el of back.querySelectorAll<HTMLElement>("[data-area-block], [data-area-fillblock]")) el.hidden = !closedIn.checked;
    });
    const close = () => back.remove();
    back.addEventListener("mousedown", (e) => e.target === back && close());
    back.querySelector("[data-x]")!.addEventListener("click", close);
    {
      const sp = back.querySelector<HTMLSelectElement>("[data-sphase]")!;
      sp.addEventListener("change", () => {
        const host = back.querySelector<HTMLElement>("[data-sx]")!;
        host.innerHTML = phaseMultiHtml("data-xphases", samePlanePhases(sp.value), readPhaseMulti(back, "data-xphases"), sp.value, true);
      });
    }
    back.querySelector("[data-save]")!.addEventListener("click", () => {
      const data: Record<string, unknown> = {
        phase_id: back.querySelector<HTMLSelectElement>("[data-sphase]")!.value || ctx.currentPhaseId || null,
        extra_phase_ids: readPhaseMulti(back, "data-xphases"),
        layer_id: back.querySelector<HTMLSelectElement>("[data-slayer]")
          ? back.querySelector<HTMLSelectElement>("[data-slayer]")!.value || null
          : (s.layer_id ?? null),
        color: pickedColor,
        width: widths[Number(back.querySelector<HTMLInputElement>("[data-swidth]")?.value ?? wIdx)] ?? s.width,
        closed: (closedIn ? closedIn.checked : isClosed) && s.points.length >= 3,
      };
      // Name/Symbol/Füllung nur bei geschlossener Fläche (bei offener Linie bleiben sie gespeichert)
      if (data.closed && readArea) Object.assign(data, readArea());
      modifyStroke(strokeId, data);
      close();
    });
  }
  // Linie zum Bearbeiten wählen (Verschieben-Modus), Stützpunkte ziehen
  // (im Zeichnen-Werkzeug nur, wenn gerade keine neue Linie läuft — sonst setzt der Klick einen Punkt)
  const roStroke = (id: string | undefined): boolean => {
    const s = id ? strokes.get(id) : undefined;
    return !!s && ctx.model.elementReadonly(s.phase_id, s.extra_phase_ids); // Inhalte einer anderen Ebene nur ansehen
  };
  map.on("click", "strokes", (e) => {
    if (!canEdit) return;
    if (ctx.mode !== "move" && ctx.mode !== "markermove" && !(ctx.mode === "line" && !ctx.linePts.length)) return;
    e.preventDefault();
    ctx.ui.setEditStroke((e.features?.[0]?.properties?.id as string) ?? null);
  });
  map.on("click", "measure-line", (e) => {
    if (!canEdit) return;
    if (ctx.mode !== "move" && ctx.mode !== "markermove" && !(ctx.mode === "measure" && !ctx.measureActive.length)) return;
    e.preventDefault();
    const mid = e.features?.[0]?.properties?.mid as string | undefined;
    ctx.ui.setEditStroke(mid && mid !== "__active" ? mid : null);
  });
  // Stützpunkte gespeichert → Undo auf die Punkte vor dem Ziehen (Fläche/Schraffur folgt über refreshStrokes)
  const saveVerts = (id: string, before: LngLat2[], pts: LngLat2[]): void => {
    const after = pts.map((p) => [p[0], p[1]] as LngLat2);
    socket.send({ type: "stroke.modify", id, data: { points: after } });
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    ctx.ui.pushCmd({
      undo: () => socket.send({ type: "stroke.modify", id: resolve(id), data: { points: before } }),
      redo: () => socket.send({ type: "stroke.modify", id: resolve(id), data: { points: after } }),
    });
  };
  map.on("mouseenter", "strokeverts-hit", () => (map.getCanvas().style.cursor = "grab"));
  map.on("mouseleave", "strokeverts-hit", () => (map.getCanvas().style.cursor = ctx.ui.modeCursor()));
  // Mittelpunkt eines Segments greifen: fügt dort einen neuen Stützpunkt ein, der sofort gezogen werden kann
  const insertAtMid = (seg: number): { idx: number; before: LngLat2[] } | null => {
    const pts = ctx.ui.editPts();
    if (!pts || seg == null || seg < 0 || seg >= pts.length) return null;
    const before = pts.map((p) => [p[0], p[1]] as LngLat2);
    const a = pts[seg];
    const b = pts[(seg + 1) % pts.length];
    const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const idx = seg + 1; // geschlossen: Segment letzter→erster → idx == length → hinten anhängen
    pts.splice(idx, 0, mid);
    return { idx, before };
  };
  map.on("mouseenter", "strokemids-hit", () => (map.getCanvas().style.cursor = "copy"));
  map.on("mouseleave", "strokemids-hit", () => (map.getCanvas().style.cursor = ctx.ui.modeCursor()));
  map.on("mousedown", "strokemids-hit", (e) => {
    const ins = insertAtMid(e.features?.[0]?.properties?.i as number);
    if (ins) startVertDrag(e, ins.idx, ins.before);
  });
  map.on("mousedown", "strokeverts-hit", (e) => {
    if (roStroke(ctx.editStrokeId ?? undefined)) return;
    const idx = e.features?.[0]?.properties?.i as number;
    const pts = ctx.ui.editPts();
    if (!pts || idx == null) return;
    startVertDrag(e, idx, pts.map((p) => [p[0], p[1]] as LngLat2));
  });
  function startVertDrag(e: maplibregl.MapMouseEvent, idx: number, before: LngLat2[]): void {
    const pts = ctx.ui.editPts();
    if (!pts) return;
    e.preventDefault();
    map.dragPan.disable();
    map.getCanvas().style.cursor = "grabbing";
    // Punkt: Auswahlring und Knöpfe würden dem Punkt vorauseilen (eigene kleine Quelle bzw. DOM,
    // der Punkt selbst hängt an der großen Linienquelle) — beim Ziehen ausblenden, danach neu setzen.
    const es = ctx.editStrokeId ? strokes.get(ctx.editStrokeId) : undefined;
    const isDot = !!es && isStrokeDot(es);
    let hidden = false;
    const onMove = (ev: maplibregl.MapMouseEvent) => {
      pts[idx] = [ev.lngLat.lng, ev.lngLat.lat];
      if (ctx.editStrokeId) ctx.ui.refreshStrokes();
      else redrawMeasure();
      if (isDot) {
        if (!hidden) {
          hidden = true;
          (map.getSource("strokeverts") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [] });
          for (const b of [lineDoneBtn, strokeGearBtn, strokeDelBtn, strokeInfoBtn]) b.hidden = true;
          strokeInfoCard.hidden = true;
        }
        return;
      }
      ctx.ui.refreshStrokeVerts();
      positionLineDone(); // Haken/Zahnrad/Papierkorb folgen dem Punkt
    };
    const onUp = () => {
      map.off("mousemove", onMove);
      map.dragPan.enable();
      map.getCanvas().style.cursor = ctx.ui.modeCursor();
      if (ctx.editStrokeId) saveVerts(ctx.editStrokeId, before, pts);
      // erst nach dem Zeichnen des Punkts an der neuen Lage wieder einblenden
      if (hidden)
        afterDraw(map, () => {
          ctx.ui.refreshStrokeVerts();
          positionLineDone();
        });
    };
    map.on("mousemove", onMove);
    // document statt map: Loslassen außerhalb der Karte darf den Drag nicht hängen lassen
    document.addEventListener("mouseup", onUp, { once: true, signal: sig });
    ctx.ui.refreshStrokes();
    ctx.ui.refreshStrokeVerts();
  }

  // Touch: Stützpunkt mit einem Finger ziehen (zweiter Finger = Karte navigieren)
  map.on("touchstart", "strokemids-hit", (e) => {
    if (e.points.length !== 1) return;
    const ins = insertAtMid(e.features?.[0]?.properties?.i as number);
    if (ins) startVertTouch(e, ins.idx, ins.before);
  });
  map.on("touchstart", "strokeverts-hit", (e) => {
    if (roStroke(ctx.editStrokeId ?? undefined)) return;
    if (e.points.length !== 1) return;
    const idx = e.features?.[0]?.properties?.i as number;
    const pts = ctx.ui.editPts();
    if (!pts || idx == null) return;
    startVertTouch(e, idx, pts.map((p) => [p[0], p[1]] as LngLat2));
  });
  function startVertTouch(e: maplibregl.MapTouchEvent, idx: number, before: LngLat2[]): void {
    const pts = ctx.ui.editPts();
    if (!pts) return;
    e.preventDefault();
    ctx.vertTouchDrag = true;
    map.dragPan.disable();
    const onMove = (ev: maplibregl.MapTouchEvent) => {
      if (ev.points.length !== 1) return;
      pts[idx] = [ev.lngLat.lng, ev.lngLat.lat];
      if (ctx.editStrokeId) ctx.ui.refreshStrokes();
      else redrawMeasure();
      ctx.ui.refreshStrokeVerts();
      positionLineDone(); // Haken/Zahnrad/Papierkorb folgen dem Punkt
    };
    map.on("touchmove", onMove);
    const end = () => {
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
      map.off("touchmove", onMove);
      ctx.vertTouchDrag = false;
      ctx.ui.syncDragPan();
      // bei touchcancel (Systemgeste/Anruf) trotzdem speichern — lokal ist der Punkt schon verschoben
      if (ctx.editStrokeId) saveVerts(ctx.editStrokeId, before, pts);
    };
    document.addEventListener("touchend", end, { signal: sig });
    document.addEventListener("touchcancel", end, { signal: sig });
    ctx.ui.refreshStrokes();
    ctx.ui.refreshStrokeVerts();
  }
  // Punkte (Punkt-Werkzeug) wie Marker behandeln: im Karten-Modus mit gehaltener mittlerer Maustaste
  // (bzw. im Modus "Marker verschieben" mit links) direkt ziehen — ohne vorher auswählen zu müssen.
  // Die Bestätigungs-Symbole (Haken/Zahnrad/Papierkorb) folgen dem Punkt.
  map.on("mousedown", "stroke-dots", (e) => {
    const midBtn = e.originalEvent.button === 1;
    const wantDrag = canEdit && caps.draw && (ctx.mode === "markermove" || (ctx.mode === "move" && midBtn));
    if (!wantDrag) return;
    const id = e.features?.[0]?.properties?.id as string | undefined;
    const s = id ? strokes.get(id) : undefined;
    if (!id || !s || !isStrokeDot(s) || !s.points.length || ctx.model.elementReadonly(s.phase_id, s.extra_phase_ids)) return;
    if (ctx.editStrokeId === id) return; // ausgewählter Punkt: sein Stützpunkt-Griff (strokeverts-hit) übernimmt
    e.preventDefault();
    e.originalEvent.preventDefault(); // Mittelklick-Autoscroll unterdrücken
    const before = s.points.map((p) => [p[0], p[1]] as LngLat2);
    map.dragPan.disable();
    map.getCanvas().style.cursor = "grabbing";
    const onMove = (ev: maplibregl.MapMouseEvent) => {
      s.points[0] = [ev.lngLat.lng, ev.lngLat.lat];
      ctx.ui.refreshStrokes();
      if (ctx.editStrokeId === id) ctx.ui.refreshStrokeVerts();
      positionLineDone();
    };
    const onUp = () => {
      map.off("mousemove", onMove);
      if (ctx.mode === "move") map.dragPan.enable();
      map.getCanvas().style.cursor = ctx.ui.modeCursor();
      saveVerts(id, before, s.points as LngLat2[]);
    };
    map.on("mousemove", onMove);
    document.addEventListener("mouseup", onUp, { once: true, signal: sig });
  });
  map.on("dblclick", (e) => {
    if (ctx.mode === "line") {
      e.preventDefault();
      finishLine();
    } else if (ctx.mode === "measure") {
      e.preventDefault();
      commitMeasure();
    }
  });
  ctx.tools.line = {
    click: (e) => {
      const p: LngLat2 = [e.lngLat.lng, e.lngLat.lat];
      if (nearStart(p)) {
        closeLine(); // Klick auf den Startpunkt → Fläche
        return;
      }
      ctx.linePts.push(p);
      refreshLineDraft();
    },
  };
  ctx.tools.measure = {
    click: (e) => {
      ctx.measureActive.push([e.lngLat.lng, e.lngLat.lat]); // Linksklick verlängert
      redrawMeasure();
    },
  };
  Object.assign(ctx.ui, {
    positionLineDone,
    redrawMeasure,
    commitMeasure,
    finishLine,
    cancelLine,
    refreshLineDraft,
    strokeCommitted,
    commitStroke,
    modifyStroke,
    deleteStroke,
  });
}
