// Öffentliche Ansicht: bestehende Linien/Flächen/Punkte auswählen, Stützpunkte ziehen, bearbeiten und löschen
// (nur mit Zeichenrecht). Optik und Bedienung wie im Plan (plan/strokes.ts); ohne Ebenen und Undo.
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import { esc } from "./esc";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog } from "./notify";
import { normPattern, normStrength } from "./mapAreas";
import { wireColorBox } from "./plan/dots";
import { editPaneOpen, editTabsHtml, wireEditTabs } from "./plan/editTabs";
import { areaFillHtml, areaLabelHtml, wireAreaFields } from "./plan/strokeArea";
import { phaseMultiHtml, readPhaseMulti } from "./sidc/layerui";

type Pt = [number, number];
export interface PubStroke {
  id: string;
  points: Pt[];
  color: number;
  width: number;
  phase_id?: string | null;
  extra_phase_ids?: string[];
  closed?: boolean;
  name?: string;
  ai_text?: string;
  sidc?: string;
  fill?: boolean;
  fill_pattern?: string;
  fill_strength?: number;
  kind?: string;
}
export interface PubPhase {
  id: string;
  name: string;
  plane?: string;
}
export interface PubStrokeEditOpts {
  map: maplibregl.Map;
  root: HTMLElement;
  strokes: Map<string, PubStroke>;
  phases: PubPhase[];
  send: (m: { type: string; [k: string]: unknown }) => void;
  /** Auswahl nur in diesen Modi (Karte bewegen, Marker verschieben, Linie ohne laufende Linie) */
  canSelect: () => boolean;
  colors: () => { name: string; red: number; green: number; blue: number; packedColor: number; isDefault: boolean }[];
  widths: () => number[];
  /** Linien und Flächen nach lokaler Änderung neu zeichnen */
  redraw: () => void;
}

export function initPublicStrokeEdit(o: PubStrokeEditOpts) {
  const { map, root, strokes, send } = o;
  let selId: string | null = null;
  const isDot = (s: PubStroke) => s.kind === "dot";
  const btns = document.createElement("div");
  btns.innerHTML =
    `<button class="line-done line-gear ws-palette" data-ps-gear title="${t("line.edit")}" hidden>${icon("settings", 16)}</button>` +
    `<button class="line-done line-gear line-del ws-palette" data-ps-del title="${t("line.delete")}" hidden>${icon("trash", 16)}</button>`;
  const gearBtn = btns.querySelector<HTMLButtonElement>("[data-ps-gear]")!;
  const delBtn = btns.querySelector<HTMLButtonElement>("[data-ps-del]")!;
  root.append(gearBtn, delBtn);

  const position = () => {
    const s = selId ? strokes.get(selId) : undefined;
    if (!s || !s.points.length) {
      gearBtn.hidden = delBtn.hidden = true;
      return;
    }
    const p = map.project(s.points[s.points.length - 1]);
    const mr = map.getContainer().getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    const bx = mr.left - rr.left + p.x;
    const by = mr.top - rr.top + p.y;
    const list = isDot(s) ? [delBtn] : [gearBtn, delBtn];
    gearBtn.hidden = isDot(s);
    delBtn.hidden = false;
    const total = list.length * 32 + (list.length - 1) * 6;
    list.forEach((b, i) => {
      b.style.left = `${Math.round(bx - total / 2 + i * 38)}px`;
      b.style.top = `${Math.round(by - 50)}px`;
    });
  };
  const drawVerts = () => {
    const s = selId ? strokes.get(selId) : undefined;
    const feats: GeoJSON.Feature[] = [];
    if (s) {
      const pts = s.points;
      const closed = !!s.closed && pts.length >= 3;
      pts.forEach((pt, i) => feats.push({ type: "Feature", geometry: { type: "Point", coordinates: pt }, properties: isDot(s) ? { i, dotR: Math.min(30, s.width > 0 ? s.width : 8) } : { i } }));
      const segs = pts.length < 2 ? 0 : closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }, properties: { mid: 1, i } });
      }
    }
    (map.getSource("pverts") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: feats });
    position();
  };
  const select = (id: string | null) => {
    selId = id && strokes.has(id) ? id : null;
    drawVerts();
  };

  const addLayers = () => {
    map.addSource("pverts", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "pverts-ring",
      type: "circle",
      source: "pverts",
      filter: ["has", "dotR"],
      paint: { "circle-radius": ["+", ["get", "dotR"], 2], "circle-color": "rgba(255,211,79,0.12)", "circle-stroke-color": "#ffd34f", "circle-stroke-width": 2 },
    });
    map.addLayer({
      id: "pverts",
      type: "circle",
      source: "pverts",
      filter: ["all", ["!", ["has", "mid"]], ["!", ["has", "dotR"]]],
      paint: { "circle-radius": 8, "circle-color": "#ffc720", "circle-stroke-color": "#fff", "circle-stroke-width": 2 },
    });
    map.addLayer({ id: "pverts-hit", type: "circle", source: "pverts", filter: ["!", ["has", "mid"]], paint: { "circle-radius": 18, "circle-color": "#000", "circle-opacity": 0 } });
    map.addLayer({
      id: "pmids",
      type: "circle",
      source: "pverts",
      filter: ["has", "mid"],
      paint: { "circle-radius": 4, "circle-color": "#ffc720", "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 },
    });
    map.addLayer({ id: "pmids-hit", type: "circle", source: "pverts", filter: ["has", "mid"], paint: { "circle-radius": 12, "circle-color": "#000", "circle-opacity": 0 } });
    for (const l of ["pverts-hit"]) {
      map.on("mouseenter", l, () => (map.getCanvas().style.cursor = "grab"));
      map.on("mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }
    map.on("mouseenter", "pmids-hit", () => (map.getCanvas().style.cursor = "copy"));
    map.on("mouseleave", "pmids-hit", () => (map.getCanvas().style.cursor = ""));
    const startDrag = (e: maplibregl.MapMouseEvent, idx: number, insert: boolean, seg: number) => {
      const s = selId ? strokes.get(selId) : undefined;
      if (!s) return;
      e.preventDefault();
      if (insert) {
        const a = s.points[seg];
        const b = s.points[(seg + 1) % s.points.length];
        s.points.splice(seg + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        idx = seg + 1;
      }
      map.dragPan.disable();
      const onMove = (ev: maplibregl.MapMouseEvent) => {
        s.points[idx] = [ev.lngLat.lng, ev.lngLat.lat];
        o.redraw();
        drawVerts();
      };
      const onUp = () => {
        map.off("mousemove", onMove);
        send({ type: "stroke.modify", id: s.id, data: { points: s.points.map((p) => [p[0], p[1]]) } });
      };
      map.on("mousemove", onMove);
      document.addEventListener("mouseup", onUp, { once: true });
    };
    map.on("mousedown", "pverts-hit", (e) => startDrag(e, e.features?.[0]?.properties?.i as number, false, 0));
    map.on("mousedown", "pmids-hit", (e) => startDrag(e, 0, true, e.features?.[0]?.properties?.i as number));
    // Linie wählen
    for (const l of ["s", "s-dots"])
      map.on("click", l, (e) => {
        if (!o.canSelect()) return;
        e.preventDefault();
        select((e.features?.[0]?.properties?.id as string) ?? null);
      });
    map.on("click", (e) => {
      if (!selId) return;
      const hit = map.queryRenderedFeatures(e.point, { layers: ["s", "s-dots", "pverts-hit", "pmids-hit"].filter((l) => map.getLayer(l)) });
      if (!hit.length) select(null);
    });
    map.on("move", position);
  };

  delBtn.addEventListener("click", async () => {
    const s = selId ? strokes.get(selId) : undefined;
    if (!s) return;
    if (!(await confirmDialog(t(isDot(s) ? "dot.confirmDelete" : "line.confirmDelete"), { danger: true, trash: true }))) return;
    send({ type: "stroke.delete", id: s.id });
    select(null);
  });
  gearBtn.addEventListener("click", () => selId && openDialog(selId));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selId) select(null);
  });

  function openDialog(id: string): void {
    const s = strokes.get(id);
    if (!s) return;
    const isClosed = s.closed === true && s.points.length >= 3;
    const title = t("line.title");
    const widths = [...o.widths()];
    if (!widths.includes(s.width)) widths.push(s.width);
    widths.sort((a, b) => a - b);
    const wIdx = Math.max(0, widths.indexOf(s.width));
    const fields = { name: s.name ?? "", ai_text: s.ai_text ?? "", sidc: s.sidc ?? "", fill: s.fill !== false, fill_pattern: normPattern(s.fill_pattern), fill_strength: normStrength(s.fill_strength) };
    const pls = o.phases.filter((p) => p.plane !== "builder");
    const samePlane = () => pls.map((p) => ({ id: p.id, name: p.name, builder: false }));
    const back = document.createElement("div");
    back.className = "edit-modal area-name-dlg";
    back.innerHTML = `<div class="edit-panel mk-edit ws-palette" role="dialog" aria-label="${esc(title)}">
      <div class="mke-head">
        <span class="mke-ic">${icon("line", 20)}</span>
        <strong>${esc(title)}</strong>
        <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
      </div>
      ${editTabsHtml("lne", esc(title), [["gen", t("mke.tab.general")], ["asg", t("mke.sec.assign")]])}
      <div class="mke-panes">
      ${editPaneOpen("lne", "gen", true)}
      <section class="mke-sec" data-area-block ${isClosed ? "" : "hidden"}>
        <h3>${t("mke.sec.label")}</h3>
        ${areaLabelHtml(fields)}
      </section>
      <section class="mke-sec">
        <h3>${t("mke.sec.look")}</h3>
        <div class="mke-f"><label>${t("line.color")}</label><div class="line-colors mke-colors" data-scolorbox></div></div>
        <div class="mke-f"><label>${t("line.width")}</label>
          <div class="mke-range"><input type="range" data-swidth min="0" max="${widths.length - 1}" step="1" value="${wIdx}" aria-label="${t("line.width")}" />
            <span data-swidthv>${widths[wIdx]}</span></div></div>
        <label class="chk mke-lock" title="${t("areaName.closedHint")}"><input type="checkbox" class="sw" role="switch" data-sclosed ${isClosed ? "checked" : ""} ${s.points.length < 3 ? "disabled" : ""}/> <span>${t("areaName.closed")}</span></label>
        <div data-area-fillblock ${isClosed ? "" : "hidden"}>${areaFillHtml(fields)}</div>
      </section>
      </div>
      ${editPaneOpen("lne", "asg", false)}
      <section class="mke-sec">
        <div class="mke-f" title="${t("tip.draw.phase")}"><label>${t("phase.assign")}</label>
          <select data-sphase aria-label="${t("phase.assign")}"><option value="" ${s.phase_id ? "" : "selected"}>${t("phase.global")}</option>${pls
            .map((ph) => `<option value="${esc(ph.id)}" ${ph.id === s.phase_id ? "selected" : ""}>${esc(ph.name)}</option>`)
            .join("")}</select></div>
        <div class="mke-f"><label>${t("phase.extra")}</label><div data-sx>${phaseMultiHtml("data-xphases", samePlane(), s.extra_phase_ids ?? [], s.phase_id, true)}</div></div>
      </section>
      </div>
      </div>
      <div class="mke-foot"><span class="grow"></span><button type="button" class="primary" data-save>${t("common.save")}</button></div>
    </div>`;
    document.body.appendChild(back);
    wireEditTabs(back);
    let picked = s.color;
    wireColorBox(back.querySelector<HTMLElement>("[data-scolorbox]")!, o.colors(), () => picked, (c) => (picked = c));
    const wr = back.querySelector<HTMLInputElement>("[data-swidth]")!;
    const wv = back.querySelector<HTMLElement>("[data-swidthv]")!;
    const fillW = () => {
      wv.textContent = String(widths[Number(wr.value)] ?? s.width);
      wr.style.setProperty("--rb-fill", `${widths.length > 1 ? (Number(wr.value) / (widths.length - 1)) * 100 : 100}%`);
    };
    wr.addEventListener("input", fillW);
    fillW();
    const readArea = wireAreaFields(back, fields, document.body, back.firstElementChild as HTMLElement);
    const closedIn = back.querySelector<HTMLInputElement>("[data-sclosed]")!;
    closedIn.addEventListener("change", () => {
      for (const el of back.querySelectorAll<HTMLElement>("[data-area-block], [data-area-fillblock]")) el.hidden = !closedIn.checked;
    });
    const close = () => back.remove();
    back.addEventListener("mousedown", (e) => e.target === back && close());
    back.querySelector("[data-x]")!.addEventListener("click", close);
    const sp = back.querySelector<HTMLSelectElement>("[data-sphase]")!;
    sp.addEventListener("change", () => {
      back.querySelector<HTMLElement>("[data-sx]")!.innerHTML = phaseMultiHtml("data-xphases", samePlane(), readPhaseMulti(back, "data-xphases"), sp.value, true);
    });
    back.querySelector("[data-save]")!.addEventListener("click", () => {
      const data: Record<string, unknown> = {
        phase_id: sp.value || null,
        extra_phase_ids: readPhaseMulti(back, "data-xphases"),
        color: picked,
        width: widths[Number(wr.value)] ?? s.width,
        closed: closedIn.checked && s.points.length >= 3,
      };
      if (data.closed) Object.assign(data, readArea());
      send({ type: "stroke.modify", id, data });
      close();
    });
  }

  return { addLayers, select, refresh: () => (selId && !strokes.has(selId) ? select(null) : drawVerts()) };
}
