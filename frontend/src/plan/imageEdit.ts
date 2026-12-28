// Bild bearbeiten (Zahnrad am Kartenbild): wie „Marker bearbeiten“ mit den Reitern Allgemein | Zuordnung.
// Gilt für diese PLATZIERUNG (dasselbe Bild kann mehrfach/in mehreren Phasen stehen); Beschriftung und
// Beschreibung gehören zum Bild. Änderungen gelten erst mit „Übernehmen“.
import type { PlanImage } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import type { PlacementLike } from "../imagePanel";
import { confirmDialog } from "../notify";
import { phaseMultiHtml, readPhaseMulti, type PhaseOpt } from "../sidc/layerui";
import type { PhaseT } from "./ctx";
import { editPaneOpen, editTabsHtml, wireEditTabs } from "./editTabs";

export interface ImageEditCtx {
  /** Phasen, die der Nutzer zuordnen darf (Spieler-Phasen, für Missionsbauer auch deren Phasen). */
  selectablePhases: () => PhaseT[];
  /** Phasen derselben Ebene wie die gewählte Hauptphase (für „Weitere Phasen“). */
  samePlanePhases: (pid: string | null | undefined) => PhaseOpt[];
  send: (m: { type: string; [k: string]: unknown }) => void;
  getMapZoom: () => number;
  /** Nach „Übernehmen“ oder Entfernen: Karte und Bildleiste neu zeichnen. */
  onChanged: () => void;
  phaseLabel: (p: PhaseT) => string;
}

export function openImageEdit(p: PlacementLike, img: PlanImage, ctx: ImageEditCtx): void {
  document.querySelector(".img-edit-dlg")?.remove();
  const back = document.createElement("div");
  back.className = "edit-modal img-edit-dlg";
  const title = t("img.editTitle");
  const phaseOpts = ctx
    .selectablePhases()
    .map((ph) => `<option value="${esc(ph.id)}" ${ph.id === p.phase_id ? "selected" : ""}>${esc(ctx.phaseLabel(ph))}</option>`)
    .join("");
  back.innerHTML = `<div class="edit-panel mk-edit ws-palette img-edit" role="dialog" aria-modal="true" aria-labelledby="ie-title">
    <div class="mke-head">
      <span class="mke-ic">${icon("image", 20)}</span>
      <strong id="ie-title">${esc(title)}</strong>
      <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
    </div>
    ${editTabsHtml("ime", esc(title), [["gen", t("mke.tab.general")], ["asg", t("mke.sec.assign")]])}
    <div class="mke-panes">
    ${editPaneOpen("ime", "gen", true)}
    <section class="mke-sec">
      <div class="mke-f"><label for="ie-cap">${t("img.caption")}</label><input id="ie-cap" data-cap maxlength="200" value="${esc(img.caption)}" placeholder="${esc(img.filename)}" autocomplete="off" /></div>
      <div class="mke-f"><label for="ie-note">${t("img.note")}</label><textarea id="ie-note" data-note rows="4" placeholder="${esc(t("img.noteHint"))}">${esc(img.note || "")}</textarea></div>
    </section>
    <section class="mke-sec">
      <h3>${t("mke.sec.look")}</h3>
      <label class="chk mke-lock" title="${esc(t("tip.img.scale"))}"><input type="checkbox" class="sw" role="switch" data-scale ${p.scale_fixed ? "checked" : ""}/> <span>${t("img.scaleWithMap")}</span></label>
    </section>
    </div>
    ${editPaneOpen("ime", "asg", false)}
    <section class="mke-sec">
      <div class="mke-f" title="${esc(t("tip.img.placePhase"))}"><label>${t("phase.assign")}</label>
        <select data-phase aria-label="${t("phase.assign")}"><option value="" ${p.phase_id ? "" : "selected"}>${t("phase.global")}</option>${phaseOpts}</select></div>
      <div class="mke-f"><label>${t("phase.extra")}</label><div data-xwrap></div></div>
    </section>
    </div>
    </div>
    <div class="mke-foot">
      <button type="button" class="icon-btn mke-del" data-del title="${t("img.removePlacement")}" aria-label="${t("img.removePlacement")}">${icon("trash", 16)}</button>
      <span class="grow"></span>
      <button type="button" class="primary" data-save>${t("common.apply")}</button>
    </div>
  </div>`;
  document.body.appendChild(back);
  const q = <T extends HTMLElement>(s: string) => back.querySelector<T>(s)!;
  wireEditTabs(back);

  // „Weitere Phasen“ folgt der gewählten Hauptphase (nur gleiche Ebene)
  const phaseSel = q<HTMLSelectElement>("[data-phase]");
  const xwrap = q("[data-xwrap]");
  let extras = [...(p.extra_phase_ids ?? [])];
  const paintExtras = () => {
    const pid = phaseSel.value || null;
    xwrap.innerHTML = pid
      ? phaseMultiHtml("data-xphases", ctx.samePlanePhases(pid), extras, pid, true)
      : `<span class="muted ph-checks-empty">${t("phase.extraNoOther")}</span>`;
  };
  paintExtras();
  xwrap.addEventListener("change", () => (extras = readPhaseMulti(xwrap, "data-xphases")));
  phaseSel.addEventListener("change", () => {
    const valid = new Set(ctx.samePlanePhases(phaseSel.value || null).map((x) => x.id));
    extras = extras.filter((x) => x !== phaseSel.value && valid.has(x));
    paintExtras();
  });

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
    const phase = phaseSel.value || null;
    const scale = q<HTMLInputElement>("[data-scale]").checked;
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
    if (phase !== p.phase_id || scale !== p.scale_fixed || !same(extras, p.extra_phase_ids ?? [])) {
      p.phase_id = phase;
      p.scale_fixed = scale;
      p.extra_phase_ids = extras;
      const data: Record<string, unknown> = { scale_fixed: scale, phase_id: phase, extra_phase_ids: extras };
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
