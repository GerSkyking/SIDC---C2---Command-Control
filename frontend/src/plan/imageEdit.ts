// Bild bearbeiten (Zahnrad am Kartenbild): Beschriftung, Beschreibung, Phase und Skalierung dieser
// Platzierung. Gleicher Dialogstil wie „Marker bearbeiten“. Änderungen gelten erst mit „Übernehmen“.
import type { PlanImage } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { phaseOptions, type ImgPanelPhase, type PlacementLike } from "../imagePanel";
import { confirmDialog } from "../notify";

export interface ImageEditCtx {
  isMB: boolean;
  phases: ImgPanelPhase[];
  send: (m: { type: string; [k: string]: unknown }) => void;
  getMapZoom: () => number;
  /** Nach „Übernehmen“ oder Entfernen: Karte und Bildleiste neu zeichnen. */
  onChanged: () => void;
}

export function openImageEdit(p: PlacementLike, img: PlanImage, ctx: ImageEditCtx): void {
  document.querySelector(".img-edit-dlg")?.remove();
  const back = document.createElement("div");
  back.className = "edit-modal img-edit-dlg";
  back.innerHTML = `<div class="edit-panel mk-edit ws-palette" role="dialog" aria-modal="true" aria-labelledby="ie-title">
    <div class="mke-head">
      <span class="mke-ic">${icon("image", 18)}</span>
      <strong id="ie-title">${t("img.editTitle")}</strong>
      <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
    </div>
    <section class="mke-sec">
      <div class="mke-f"><label for="ie-cap">${t("img.caption")}</label><input id="ie-cap" data-cap maxlength="200" value="${esc(img.caption)}" placeholder="${esc(img.filename)}" autocomplete="off" /></div>
      <div class="mke-f"><label for="ie-note">${t("img.note")}</label><textarea id="ie-note" data-note rows="3" placeholder="${esc(t("img.noteHint"))}">${esc(img.note || "")}</textarea></div>
    </section>
    <section class="mke-sec">
      <h3>${t("img.secPlacement")}</h3>
      <div class="mke-f" title="${esc(t("tip.img.placePhase"))}"><label for="ie-ph">${t("phase.assign")}</label><select id="ie-ph" data-phase>${phaseOptions(ctx.phases, ctx.isMB, p.phase_id)}</select></div>
      <label class="chk mke-lock" title="${esc(t("tip.img.scale"))}"><input type="checkbox" class="sw" role="switch" data-scale ${p.scale_fixed ? "checked" : ""}/> <span>${t("img.scaleWithMap")}</span></label>
    </section>
    <div class="mke-foot">
      <button type="button" class="icon-btn danger" data-del title="${t("img.removePlacement")}" aria-label="${t("img.removePlacement")}">${icon("trash", 16)}</button>
      <span class="grow"></span>
      <button type="button" data-cancel>${t("common.cancel")}</button>
      <button type="button" class="primary" data-save>${t("common.apply")}</button>
    </div>
  </div>`;
  document.body.appendChild(back);
  const q = <T extends HTMLElement>(s: string) => back.querySelector<T>(s)!;

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    back.remove();
  };
  back.addEventListener("mousedown", (e) => e.target === back && close());
  q("[data-x]").addEventListener("click", close);
  q("[data-cancel]").addEventListener("click", close);
  q<HTMLInputElement>("[data-cap]").addEventListener("keydown", (e) => {
    if (e.key === "Enter") q<HTMLButtonElement>("[data-save]").click();
  });

  q("[data-del]").addEventListener("click", async () => {
    if (!(await confirmDialog(t("img.removePlacementConfirm"), { danger: true, trash: true, okLabel: t("common.delete") }))) return;
    ctx.send({ type: "placement.delete", id: p.id });
    close();
    ctx.onChanged();
  });
  q("[data-save]").addEventListener("click", () => {
    const caption = q<HTMLInputElement>("[data-cap]").value.trim();
    const note = q<HTMLTextAreaElement>("[data-note]").value;
    if (caption !== img.caption || note !== (img.note || "")) {
      img.caption = caption;
      img.note = note;
      ctx.send({ type: "image.modify", id: img.id, data: { caption, note, phase_id: img.phase_id } });
    }
    const phase = q<HTMLSelectElement>("[data-phase]").value || null;
    const scale = q<HTMLInputElement>("[data-scale]").checked;
    if (phase !== p.phase_id || scale !== p.scale_fixed) {
      p.phase_id = phase;
      p.scale_fixed = scale;
      const data: Record<string, unknown> = { scale_fixed: scale, phase_id: phase };
      if (scale && (!p.ref_zoom || p.ref_zoom <= 0)) {
        p.ref_zoom = ctx.getMapZoom();
        data.ref_zoom = p.ref_zoom;
      }
      ctx.send({ type: "placement.modify", id: p.id, data });
    }
    close();
    ctx.onChanged();
  });
  q<HTMLInputElement>("[data-cap]").focus();
}
