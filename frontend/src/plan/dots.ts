// Punkt-Werkzeug: einfachen Punkt in beliebiger Farbe mit frei wählbarem Text setzen.
// Gespeichert als Stroke kind "dot" (genau 1 Punkt, color = Farbe, width = Größe, name = Text) — Anlegen,
// Ändern, Löschen, Verschieben und Undo/Redo laufen über die Linien-Logik in strokes.ts.
// Panel #dotStyle (wie #lineStyle): Farbe (Linienpalette + freie Farbwahl), Größe, Text, Phase, Zusatzphasen, Layer.
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog } from "../notify";
import { DOT_DEFAULT_SIZE, DOT_KIND, DOT_SIZES } from "../mapAreas";
import { layerSelectHtml, phaseMultiHtml, readPhaseMulti } from "../sidc/layerui";
import type { LineColor, LngLat2, PlanCtx } from "./ctx";
import { hexToPacked, packedToHex } from "./geo";
import { isStrokeDot } from "./render";

const STYLE_KEY = "sidc_dot_style"; // zuletzt gewählte Farbe/Größe (nur für mich)

/** Nächstliegende Standardgröße (für ältere/fremde Werte). */
const nearestSize = (w: number): number =>
  DOT_SIZES.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a), DOT_DEFAULT_SIZE as number);

/** Farbfeld: Linienpalette als Knöpfe + freie Farbwahl; ``data-pc`` = gepackte Farbe. */
export function colorBoxHtml(colors: LineColor[], cur: number): string {
  const inPalette = colors.some((c) => c.packedColor === cur);
  return (
    colors
      .map(
        (c) =>
          `<button type="button" data-pc="${c.packedColor}" title="${esc(c.name)}" style="background:rgb(${c.red},${c.green},${c.blue})" class="${
            c.packedColor === cur ? "active" : ""
          }"></button>`,
      )
      .join("") +
    `<input type="color" data-dfree value="${packedToHex(cur)}" class="${inPalette ? "" : "active"}" title="${t("dot.freeColor")}" aria-label="${t("dot.freeColor")}" />`
  );
}
/** Farbfeld verdrahten; ``onPick`` erhält die gepackte Farbe. */
export function wireColorBox(box: HTMLElement, colors: LineColor[], get: () => number, onPick: (c: number) => void): void {
  const redraw = () => (box.innerHTML = colorBoxHtml(colors, get()));
  redraw();
  box.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-pc]");
    if (!b) return;
    onPick(Number(b.dataset.pc));
    redraw();
  });
  // "input" während des Ziehens im Farbwähler, ohne das Feld neu aufzubauen (sonst schließt der Wähler)
  box.addEventListener("input", (e) => {
    const inp = e.target as HTMLInputElement;
    if (!inp.matches("[data-dfree]")) return;
    onPick(hexToPacked(inp.value));
    box.querySelectorAll("[data-pc]").forEach((x) => x.classList.remove("active"));
    inp.classList.add("active");
  });
}

export function initDots(ctx: PlanCtx): void {
  const { root, strokes, lineColors, caps, phaseListeners } = ctx;
  const { planeBlocked, selectablePhases, samePlanePhases } = ctx.model;

  // ── Panel-Zustand (nur dieses Modul) ──
  const saved = ((): { color?: number; size?: number } => {
    try {
      return JSON.parse(localStorage.getItem(STYLE_KEY) || "{}") || {};
    } catch {
      return {};
    }
  })();
  let dotColor: number =
    typeof saved.color === "number" ? saved.color : (lineColors.find((c) => c.isDefault) ?? lineColors[0]).packedColor;
  let dotSize: number = typeof saved.size === "number" ? nearestSize(saved.size) : DOT_DEFAULT_SIZE;
  let dotPhaseId: string | null = ctx.currentPhaseId || null;
  const persist = () => {
    try {
      localStorage.setItem(STYLE_KEY, JSON.stringify({ color: dotColor, size: dotSize }));
    } catch {
      /* ignore */
    }
  };

  const colorBox = root.querySelector<HTMLDivElement>("#dc")!;
  wireColorBox(colorBox, lineColors, () => dotColor, (c) => {
    dotColor = c;
    persist();
  });
  // Größe als Regler über die Stufen klein/mittel/groß
  const sizeIn = root.querySelector<HTMLInputElement>("#dSize")!;
  const sizeV = root.querySelector<HTMLSpanElement>("#dSize-v")!;
  const syncSize = () => {
    const i = Math.max(0, DOT_SIZES.indexOf(dotSize as (typeof DOT_SIZES)[number]));
    const label = t(["dot.sizeS", "dot.sizeM", "dot.sizeL"][i]);
    sizeIn.value = String(i);
    sizeV.textContent = label;
    sizeIn.setAttribute("aria-valuetext", label);
    sizeIn.style.setProperty("--rb-fill", `${DOT_SIZES.length > 1 ? (i / (DOT_SIZES.length - 1)) * 100 : 100}%`);
  };
  sizeIn.max = String(DOT_SIZES.length - 1);
  syncSize();
  sizeIn.addEventListener("input", () => {
    dotSize = DOT_SIZES[Number(sizeIn.value)] ?? DOT_DEFAULT_SIZE;
    syncSize();
    persist();
  });
  const textIn = root.querySelector<HTMLInputElement>("#dText")!;
  // Enter im Textfeld: zurück zur Karte (nächster Klick setzt den Punkt)
  textIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") textIn.blur();
  });
  // Phase: immer die aktive Phase (Auswahl im Panel entfernt); beim Öffnen des Werkzeugs / Phasenwechsel übernehmen
  const syncDotPanel = () => {
    dotPhaseId = ctx.currentPhaseId || null;
  };
  phaseListeners.push(syncDotPanel);

  // ── Punkt setzen ──
  const placeDot = (pos: LngLat2) => {
    if (!caps.draw || planeBlocked()) return;
    ctx.ui.commitStroke({
      kind: DOT_KIND,
      points: [[pos[0], pos[1]]],
      color: dotColor,
      width: dotSize,
      name: textIn.value.trim(),
      phase_id: dotPhaseId ?? ctx.currentPhaseId ?? null,
      extra_phase_ids: [], // weitere Phasen erst nach dem Platzieren (Bearbeiten-Menü)
      layer_id: ctx.activeLayerId, // gemeinsame Auswahl „Taktischer Layer“ (layerPick.ts)
    });
  };
  ctx.tools.dot = { click: (e) => placeDot([e.lngLat.lng, e.lngLat.lat]) };

  // ── Bestehenden Punkt bearbeiten (Zahnrad am gewählten Punkt) ──
  function openDotSettings(id: string): void {
    const s = strokes.get(id);
    if (!s || !isStrokeDot(s)) return;
    let color = s.color;
    const back = document.createElement("div");
    back.className = "edit-modal area-name-dlg";
    const sizeIdx = Math.max(0, DOT_SIZES.indexOf(nearestSize(s.width) as (typeof DOT_SIZES)[number]));
    const sizeWord = (i: number): string => t(["dot.sizeS", "dot.sizeM", "dot.sizeL"][i] ?? "dot.sizeM");
    back.innerHTML = `<div class="edit-panel mk-edit ws-palette" role="dialog" aria-label="${t("dot.title")}">
      <div class="mke-head">
        <span class="mke-ic">${icon("dot", 20)}</span>
        <strong>${t("dot.title")}</strong>
        <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
      </div>
      <section class="mke-sec">
        <h3>${t("mke.sec.label")}</h3>
        <div class="mke-f" title="${t("tip.dot.text")}"><label>${t("dot.text")}</label>
          <input data-dtext maxlength="128" value="${esc(s.name ?? "")}" placeholder="${t("dot.textPh")}" aria-label="${t("dot.text")}" /></div>
      </section>
      <section class="mke-sec">
        <h3>${t("mke.sec.look")}</h3>
        <div class="mke-f"><label>${t("line.color")}</label><div class="line-colors mke-colors" data-dcolors></div></div>
        <div class="mke-f" title="${t("tip.dot.size")}"><label>${t("dot.size")}</label>
          <div class="mke-range mke-range-word"><input type="range" data-dsize min="0" max="${DOT_SIZES.length - 1}" step="1" value="${sizeIdx}" aria-label="${t("dot.size")}" aria-valuetext="${sizeWord(sizeIdx)}" />
            <span data-dsizev>${sizeWord(sizeIdx)}</span></div></div>
      </section>
      <section class="mke-sec">
        <h3>${t("mke.sec.assign")}</h3>
        <div class="mke-grid">
          <div class="mke-f" title="${t("tip.draw.phase")}"><label>${t("phase.assign")}</label>
            <select data-sphase aria-label="${t("phase.assign")}">${selectablePhases()
              .map(
                (ph) =>
                  `<option value="${esc(ph.id)}" ${ph.id === s.phase_id ? "selected" : ""}>${ph.plane === "builder" ? "⚑ " : ""}${esc(ph.name)}</option>`,
              )
              .join("")}</select></div>
          <div class="mke-f" title="${t("tip.draw.layer")}"><label>${t("wiz.layer")}</label>${layerSelectHtml("data-slayer", ctx.tacLayers, s.layer_id ?? null)}</div>
        </div>
        <div class="mke-f" title="${t("tip.draw.extra")}"><label>${t("phase.extra")}</label><div data-sx>${phaseMultiHtml("data-xphases", samePlanePhases(s.phase_id ?? null), s.extra_phase_ids ?? [], s.phase_id ?? null, true)}</div></div>
      </section>
      <div class="mke-foot">
        <button type="button" class="icon-btn mke-del" data-del title="${t("dot.delete")}" aria-label="${t("dot.delete")}">${icon("trash", 16)}</button>
        <span class="grow"></span>
        <button type="button" class="primary" data-save>${t("common.save")}</button>
      </div>
    </div>`;
    document.body.appendChild(back);
    wireColorBox(back.querySelector<HTMLElement>("[data-dcolors]")!, lineColors, () => color, (c) => (color = c));
    const close = () => back.remove();
    back.addEventListener("mousedown", (e) => e.target === back && close());
    back.querySelector("[data-x]")!.addEventListener("click", close);
    back.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
    });
    {
      const dr = back.querySelector<HTMLInputElement>("[data-dsize]")!;
      const dv = back.querySelector<HTMLElement>("[data-dsizev]")!;
      const fill = () => {
        const i = Number(dr.value);
        dv.textContent = sizeWord(i);
        dr.setAttribute("aria-valuetext", sizeWord(i));
        dr.style.setProperty("--rb-fill", `${DOT_SIZES.length > 1 ? (i / (DOT_SIZES.length - 1)) * 100 : 100}%`);
      };
      dr.addEventListener("input", fill);
      fill();
    }
    const sp = back.querySelector<HTMLSelectElement>("[data-sphase]")!;
    sp.addEventListener("change", () => {
      back.querySelector<HTMLElement>("[data-sx]")!.innerHTML = phaseMultiHtml(
        "data-xphases",
        samePlanePhases(sp.value),
        readPhaseMulti(back, "data-xphases"),
        sp.value,
        true,
      );
    });
    back.querySelector("[data-del]")!.addEventListener("click", async () => {
      if (!(await confirmDialog(t("dot.confirmDelete"), { danger: true, trash: true }))) return;
      close();
      if (ctx.editStrokeId === id) ctx.ui.setEditStroke(null);
      ctx.ui.deleteStroke(id);
    });
    back.querySelector("[data-save]")!.addEventListener("click", () => {
      ctx.ui.modifyStroke(id, {
        color,
        width: DOT_SIZES[Number(back.querySelector<HTMLInputElement>("[data-dsize]")!.value)] ?? DOT_DEFAULT_SIZE,
        name: back.querySelector<HTMLInputElement>("[data-dtext]")!.value.trim(),
        phase_id: sp.value || ctx.currentPhaseId || null,
        extra_phase_ids: readPhaseMulti(back, "data-xphases"),
        layer_id: back.querySelector<HTMLSelectElement>("[data-slayer]")?.value || null,
      });
      close();
    });
    back.querySelector<HTMLInputElement>("[data-dtext]")!.focus();
  }

  Object.assign(ctx.ui, { syncDotPanel, placeDot, openDotSettings });
}
