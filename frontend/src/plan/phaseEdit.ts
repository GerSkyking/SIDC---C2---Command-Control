// Dialog „Phase bearbeiten“ (Stift an der aktiven Phase im Zeitstrahl): Name, Zeiten und beim
// Missionsbau die Freigaben für Spieler und Zeus. Übernimmt erst mit „Speichern“.
import { api } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { toastError } from "../notify";
import { ZEUS_DEFAULT_H, type PlanCtx } from "./ctx";
import { esc0, fmtInput, parseNaive, parseUtc } from "./geo";

export function openPhaseEdit(ctx: PlanCtx, phaseId: string): void {
  const { planId, phases } = ctx;
  const canEdit = ctx.canEdit && !ctx.pub;
  const ph = phases.find((p) => p.id === phaseId);
  if (!ph || !canEdit || ctx.model.isNotesPhase(ph)) return;
  const isBuilder = ph.plane === "builder";
  if (!ctx.model.canEditPlane(ph.plane ?? "player")) return; // Rolle des Phasentyps (Server prüft zusätzlich)

  const sp = ctx.ui.computeSpans().get(ph.id);
  const fixed = !!(ph.start_at || ph.end_at);
  const val = (raw: string | null | undefined, fb?: number) =>
    raw ? fmtInput(parseNaive(raw)) : fb != null ? fmtInput(new Date(fb)) : "";
  const zeusH = ph.zeus_released && ph.zeus_until
    ? String(Math.max(1, Math.round((parseUtc(ph.zeus_until) - Date.now()) / 3600e3)))
    : ph.zeus_released ? "" : String(ZEUS_DEFAULT_H);
  const plane = isBuilder ? t("mb.builder") : ph.plane === "zeus" ? t("mb.zeus") : t("mb.player");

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
      <p class="mke-hint">${esc0(plane)}</p>
    </section>
    <section class="mke-sec">
      <h3>${t("phase.secTime")}</h3>
      <label class="chk mke-lock" title="${t("tip.ph.auto")}"><input type="checkbox" class="sw" role="switch" data-auto ${fixed ? "" : "checked"}/> <span>${icon("clock", 14)} ${t("phase.autoTimes")}</span></label>
      <div class="mke-grid">
        <div class="mke-f"><label for="phe-start">${t("phase.start")}</label><input id="phe-start" type="datetime-local" data-start value="${val(ph.start_at, sp?.s)}" /></div>
        <div class="mke-f"><label for="phe-end">${t("phase.end")}</label><input id="phe-end" type="datetime-local" data-end value="${val(ph.end_at, sp?.e)}" /></div>
      </div>
      <p class="mke-hint" data-timehint></p>
    </section>
    ${
      isBuilder
        ? `<section class="mke-sec">
      <h3>${t("notes.release")}</h3>
      <label class="chk mke-lock" title="${t("tip.ph.playerRel")}"><input type="checkbox" class="sw" role="switch" data-prel ${ph.player_released ? "checked" : ""}/> <span>${t("phase.playerRelease")}</span></label>
      <label class="chk mke-lock" hidden title="${t("tip.ph.zeusRel")}"><input type="checkbox" class="sw" role="switch" data-zrel ${ph.zeus_released ? "checked" : ""}/> <span>${t("zeus.release")}</span></label>
      <div class="mke-f" data-zwrap hidden>
        <label for="phe-zh">${t("zeus.hours")}</label>
        <div class="phe-zrow">
          <input id="phe-zh" type="number" min="1" step="1" data-zhours value="${zeusH}" placeholder="${t("zeus.unlimited")}" title="${t("zeus.hoursHint")}" />
          <button type="button" data-zq="${ZEUS_DEFAULT_H}">${ZEUS_DEFAULT_H} h</button>
          <button type="button" data-zq="">${t("zeus.unlimited")}</button>
        </div>
        ${
          ph.zeus_released && ph.zeus_until
            ? `<p class="mke-hint">${t("zeus.until")} ${new Date(parseUtc(ph.zeus_until)).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>`
            : ""
        }
      </div>
    </section>`
        : ""
    }
    <div class="mke-foot"><span class="grow"></span><button type="button" data-cancel>${t("common.cancel")}</button><button type="button" class="primary" data-save>${t("common.save")}</button></div>
  </div>`;
  document.body.appendChild(back);

  const q = <T extends HTMLElement>(s: string) => back.querySelector<T>(s);
  const nameIn = q<HTMLInputElement>("[data-name]")!;
  const autoSw = q<HTMLInputElement>("[data-auto]")!;
  const startIn = q<HTMLInputElement>("[data-start]")!;
  const endIn = q<HTMLInputElement>("[data-end]")!;
  const timeHint = q<HTMLElement>("[data-timehint]")!;
  const zrel = q<HTMLInputElement>("[data-zrel]");
  const zh = q<HTMLInputElement>("[data-zhours]");
  const zwrap = q<HTMLElement>("[data-zwrap]");
  const saveBtn = q<HTMLButtonElement>("[data-save]")!;

  const ms = (v: string) => (v ? parseNaive(v).getTime() : null);
  const sync = () => {
    const auto = autoSw.checked;
    startIn.disabled = endIn.disabled = auto;
    const s = ms(startIn.value);
    const e = ms(endIn.value);
    const bad = !auto && s != null && e != null && e <= s;
    timeHint.textContent = auto ? t("notes.timesAuto") : bad ? t("phase.endBeforeStart") : t("phase.fixedTimes");
    timeHint.classList.toggle("is-error", bad);
    if (zwrap && zrel) zwrap.hidden = !zrel.checked;
    saveBtn.disabled = !nameIn.value.trim() || bad;
  };
  autoSw.addEventListener("change", sync);
  startIn.addEventListener("input", sync);
  endIn.addEventListener("input", sync);
  nameIn.addEventListener("input", sync);
  zrel?.addEventListener("change", sync);
  back.querySelectorAll<HTMLButtonElement>("[data-zq]").forEach((b) =>
    b.addEventListener("click", () => {
      if (zh) zh.value = b.dataset.zq ?? "";
      if (zrel) zrel.checked = true;
      sync();
    }),
  );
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
        await api.renamePhase(planId, ph.id, nm);
        ph.name = nm;
      }
      // Zeiten: automatisch = keine festen Zeiten; sonst nur bei Änderung senden
      if (autoSw.checked) {
        if (fixed) ctx.ui.patchPhaseTimes(ph.id, null, null);
      } else {
        const s = ms(startIn.value);
        const e = ms(endIn.value);
        if (!fixed || s !== sp?.s || e !== sp?.e) ctx.ui.patchPhaseTimes(ph.id, s, e);
      }
      if (isBuilder) {
        const prel = q<HTMLInputElement>("[data-prel]")!.checked;
        if (prel !== !!ph.player_released) {
          const upd = await api.patchPhase(planId, ph.id, { player_released: prel });
          ph.player_released = upd.player_released;
        }
        const rel = zrel!.checked;
        const hv = zh!.value.trim();
        if (rel !== !!ph.zeus_released || (rel && hv !== zeusH)) {
          const upd = await api.patchPhase(planId, ph.id, { zeus_released: rel, zeus_hours: hv === "" ? null : Number(hv) });
          ph.zeus_released = upd.zeus_released;
          ph.zeus_until = upd.zeus_until;
        }
      }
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
