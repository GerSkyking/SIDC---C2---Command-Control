// Dialoge rund um Phasen: Papierkorb (wiederherstellen/endgültig löschen) und Vererbung
// („Geerbte Phasen“ aus anderen Plänen derselben Karte, nur Missionsplaner/Admin).
import { api, type InheritSource } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog, formDialog, toastError } from "../notify";
import type { PlanCtx } from "./ctx";
import { layerLabel } from "./model";

export async function openPhaseTrash(ctx: PlanCtx): Promise<void> {
  const { planId, access } = ctx;
  const { dialog } = formDialog({ title: t("phase.trash"), body: `<div data-list></div>` });
  const box = dialog.querySelector<HTMLElement>("[data-list]")!;
  const render = async (): Promise<void> => {
    let list;
    try {
      list = await api.phaseTrash(planId);
    } catch (e) {
      toastError(e);
      return;
    }
    box.innerHTML = list.length
      ? list
          .map(
            (p) => `<div class="set-row">
          <span><strong>${esc(p.name)}</strong> <span class="muted">${esc(layerLabel(p.plane))} · ${new Date(p.deleted_at).toLocaleString()}</span></span>
          <span class="row" style="gap:.4rem">
            <button type="button" data-restore="${p.id}">${t("trash.restore")}</button>
            ${access.manage ? `<button type="button" class="danger" data-purge="${p.id}">${t("trash.purge")}</button>` : ""}
          </span></div>`,
          )
          .join("")
      : `<p class="muted">${t("phase.trashEmpty")}</p>`;
    box.querySelectorAll<HTMLButtonElement>("[data-restore]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await api.restorePhase(planId, b.dataset.restore!);
          location.reload(); // Inhalte der Phase kommen mit zurück
        } catch (e) {
          b.disabled = false;
          toastError(e);
        }
      }),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-purge]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!(await confirmDialog(t("phase.purgeConfirm"), { danger: true, trash: true }))) return;
        try {
          await api.purgePhase(planId, b.dataset.purge!);
          await render();
        } catch (e) {
          toastError(e);
        }
      }),
    );
  };
  await render();
}

const countText = (s: InheritSource): string =>
  Object.entries(s.counts)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${t("inherit.count." + k)}`)
    .join(", ") || t("inherit.empty");

export async function openInherit(ctx: PlanCtx): Promise<void> {
  const { planId } = ctx;
  let changed = false;
  const { dialog, form, close } = formDialog({
    title: t("inherit.title"),
    okLabel: t("inherit.add"),
    okIcon: "plus",
    body: `<p class="muted">${t("inherit.hint")}</p><div data-have></div><h3>${t("inherit.available")}</h3><div data-new></div>`,
  });
  dialog.addEventListener("close", () => {
    if (changed) location.reload(); // geerbte Inhalte neu laden
  });
  const row = (s: InheritSource): string =>
    `<strong>${esc(s.plan_name)} · ${esc(s.phase_name)}</strong>
     <span class="muted">${esc(layerLabel(s.layer))}${s.shown_as !== s.layer ? ` → ${esc(layerLabel(s.shown_as))}` : ""} · ${esc(countText(s))}</span>`;
  const render = async (): Promise<void> => {
    let have, open;
    try {
      [have, open] = await Promise.all([api.inherited(planId), api.inheritCandidates(planId)]);
    } catch (e) {
      toastError(e);
      return;
    }
    const haveBox = dialog.querySelector<HTMLElement>("[data-have]")!;
    haveBox.innerHTML = have
      .map(
        (s) => `<div class="set-row"><span>${row(s)}</span>
        <button type="button" class="icon-btn danger" data-rm="${s.id}" title="${t("inherit.remove")}" aria-label="${t("inherit.remove")}">${icon("x", 14)}</button></div>`,
      )
      .join("");
    dialog.querySelector<HTMLElement>("[data-new]")!.innerHTML = open.length
      ? open.map((s) => `<label class="set-row"><span class="row" style="gap:.5rem"><input type="checkbox" value="${s.phase_id}" /> ${row(s)}</span></label>`).join("")
      : `<p class="muted">${t("inherit.none")}</p>`;
    haveBox.querySelectorAll<HTMLButtonElement>("[data-rm]").forEach((b) =>
      b.addEventListener("click", async () => {
        try {
          await api.removeInherit(planId, b.dataset.rm!);
          changed = true;
          await render();
        } catch (e) {
          toastError(e);
        }
      }),
    );
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ids = [...form.querySelectorAll<HTMLInputElement>("[data-new] input:checked")].map((i) => i.value);
    if (!ids.length) return;
    try {
      await api.addInherit(planId, ids);
      changed = true;
      close();
    } catch (err) {
      toastError(err);
    }
  });
  await render();
}
