// Dialog „Phase bearbeiten“ (Stift an der aktiven Phase im Zeitstrahl): Name und Zeiten.
// Übernimmt erst mit „Speichern“.
import { api } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { toastError } from "../notify";
import type { PlanCtx } from "./ctx";
import { esc0, fmtInput, parseNaive } from "./geo";
import { layerLabel } from "./model";

export function openPhaseEdit(ctx: PlanCtx, phaseId: string): void {
  const { planId, phases, access } = ctx;
  const ph = phases.find((p) => p.id === phaseId);
  if (!ph || ctx.pub || !access.phase_create.includes(ph.plane)) return;

  const sp = ctx.ui.computeSpans().get(ph.id);
  const val = (raw: string | null | undefined, fb?: number) =>
    raw ? fmtInput(parseNaive(raw)) : fb != null ? fmtInput(new Date(fb)) : "";

  document.querySelector(".phase-edit-dlg")?.remove();
  const back = document.createElement("div");
  back.className = "edit-modal phase-edit-dlg";
  back.innerHTML = `<div class="edit-panel mk-edit ws-palette ph-edit" role="dialog" aria-modal="true" aria-labelledby="phe-title">
    <div class="mke-head">
      <span class="mke-ic">${icon("edit", 18)}</span>
      <strong id="phe-title">${t("phase.editTitle")}</strong>
      <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
    </div>
    <section class="mke-sec">
      <div class="mke-f"><label for="phe-name">${t("common.name")}</label><input id="phe-name" data-name value="${esc0(ph.name)}" autocomplete="off" /></div>
      <p class="mke-hint">${esc0(layerLabel(ph.plane))}</p>
    </section>
    <section class="mke-sec">
      <h3>${t("phase.secTime")}</h3>
      <div class="mke-grid">
        <div class="mke-f"><label for="phe-start">${t("phase.start")}</label><input id="phe-start" type="datetime-local" data-start value="${val(ph.start_at, sp?.s)}" /></div>
        <div class="mke-f"><label for="phe-end">${t("phase.end")}</label><input id="phe-end" type="datetime-local" data-end value="${val(ph.end_at, sp?.e)}" /></div>
      </div>
      <p class="mke-hint" data-timehint></p>
    </section>
    <div class="mke-foot"><span class="grow"></span><button type="button" data-cancel>${t("common.cancel")}</button><button type="button" class="primary" data-save>${t("common.save")}</button></div>
  </div>`;
  document.body.appendChild(back);

  const q = <T extends HTMLElement>(s: string) => back.querySelector<T>(s);
  const nameIn = q<HTMLInputElement>("[data-name]")!;
  const startIn = q<HTMLInputElement>("[data-start]")!;
  const endIn = q<HTMLInputElement>("[data-end]")!;
  const timeHint = q<HTMLElement>("[data-timehint]")!;
  const saveBtn = q<HTMLButtonElement>("[data-save]")!;

  const ms = (v: string) => (v ? parseNaive(v).getTime() : null);
  const MIN_MS = 5 * 60000; // kürzeste Phase (wie im Server)
  const sync = () => {
    const s = ms(startIn.value);
    const e = ms(endIn.value);
    const bad = s == null || e == null || e - s < MIN_MS;
    timeHint.textContent = bad ? t("phase.endBeforeStart") : "";
    timeHint.classList.toggle("is-error", bad);
    saveBtn.disabled = !nameIn.value.trim() || bad;
  };
  startIn.addEventListener("input", sync);
  endIn.addEventListener("input", sync);
  nameIn.addEventListener("input", sync);
  sync();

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
  q("[data-x]")!.addEventListener("click", close);
  q("[data-cancel]")!.addEventListener("click", close);
  nameIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !saveBtn.disabled) saveBtn.click();
  });

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      const nm = nameIn.value.trim();
      if (nm && nm !== ph.name) {
        await api.patchPhase(planId, ph.id, { name: nm });
        ph.name = nm;
      }
      const s = ms(startIn.value)!;
      const e = ms(endIn.value)!;
      if (s !== sp?.s || e !== sp?.e) ctx.ui.patchPhaseTimes(ph.id, s, e);
      close();
    } catch (err) {
      saveBtn.disabled = false;
      toastError(err);
    }
    ctx.ui.renderTimeline();
    ctx.ui.applyPhase();
    ctx.ui.repaintNotesTimes();
  });
  nameIn.focus();
  nameIn.select();
}
