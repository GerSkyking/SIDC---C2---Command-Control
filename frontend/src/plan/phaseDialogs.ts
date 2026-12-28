// Dialoge rund um Phasen: Papierkorb (wiederherstellen/endgültig löschen) und Vererbung
// (eigene Phasen in andere Pläne derselben Karte, nur Missionsplaner/Admin).
import { api, type InheritOutgoing, type InheritSource } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog, formDialog, toast, toastError } from "../notify";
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

/** „Vererben“: eigene Phasen wählen, Zielpläne wählen, vorher sehen, wer was sieht. Darunter,
 * was schon vererbt ist und was dieser Plan selbst von anderen erbt. */
export async function openInherit(ctx: PlanCtx): Promise<void> {
  const { planId } = ctx;
  let incomingChanged = false;
  const { dialog, form, ok, close } = formDialog({
    title: t("inherit.title"),
    okLabel: t("inherit.add"),
    okIcon: "plus",
    cls: "inherit-dlg",
    body: `<p class="muted">${t("inherit.hint")}</p>
      <h3>${t("inherit.pick")}</h3><div data-phases></div>
      <h3>${t("inherit.targets")}</h3><div data-targets></div>
      <p class="muted" data-preview></p>
      <div data-out></div><div data-in></div>`,
  });
  dialog.addEventListener("close", () => {
    if (incomingChanged) location.reload(); // geerbte Inhalte neu laden
  });
  const box = (sel: string) => dialog.querySelector<HTMLElement>(sel)!;
  const checked = (name: string): string[] =>
    [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
  const check = (name: string, value: string, html: string, on: boolean): string =>
    `<label class="chk"><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? "checked" : ""}/> <span>${html}</span></label>`;
  const phaseText = (s: InheritSource): string =>
    `<strong>${esc(s.phase_name)}</strong> <span class="muted">${esc(layerLabel(s.layer))} · ${esc(countText(s))} · ${t("inherit.seen." + s.shown_as)}</span>`;

  let out: InheritOutgoing;
  const preview = (): void => {
    const phases = out.phases.filter((p) => checked("phase").includes(p.phase_id));
    const targets = out.targets.filter((p) => checked("target").includes(p.id));
    if (ok) ok.disabled = !phases.length || !targets.length;
    box("[data-preview]").textContent =
      phases.length && targets.length
        ? t("inherit.preview")
            .replace("{phases}", () => phases.map((p) => `${layerLabel(p.layer)} · ${p.phase_name}`).join(", "))
            .replace("{plans}", () => targets.map((p) => p.name).join(", "))
        : t("inherit.choose");
  };
  const render = async (): Promise<void> => {
    const keepPhases = checked("phase");
    const keepTargets = checked("target");
    let have;
    try {
      [out, have] = await Promise.all([api.inheritOutgoing(planId), api.inherited(planId)]);
    } catch (e) {
      toastError(e);
      return;
    }
    box("[data-phases]").innerHTML =
      out.phases.map((p) => check("phase", p.phase_id, phaseText(p), keepPhases.includes(p.phase_id))).join("") ||
      `<p class="muted">${t("inherit.noPhases")}</p>`;
    box("[data-targets]").innerHTML =
      out.targets.map((p) => check("target", p.id, esc(p.name), keepTargets.includes(p.id))).join("") ||
      `<p class="muted">${t("inherit.noTargets")}</p>`;
    const row = (text: string, plan: string, link: string): string =>
      `<div class="set-row"><span>${text}</span>
       <button type="button" class="icon-btn danger" data-plan="${esc(plan)}" data-rm="${esc(link)}" title="${t("inherit.remove")}" aria-label="${t("inherit.remove")}">${icon("x", 14)}</button></div>`;
    const sent = out.phases.flatMap((p) =>
      p.heirs.map((h) => row(`<strong>${esc(p.phase_name)}</strong> <span class="muted">${esc(layerLabel(p.layer))} → ${esc(h.plan_name)}</span>`, h.plan_id, h.link_id)),
    );
    box("[data-out]").innerHTML = sent.length ? `<h3>${t("inherit.outgoing")}</h3>${sent.join("")}` : "";
    box("[data-in]").innerHTML = have.length
      ? `<h3>${t("inherit.incoming")}</h3>` +
        have.map((s) => row(`<strong>${esc(s.plan_name)} · ${esc(s.phase_name)}</strong> <span class="muted">${esc(layerLabel(s.layer))} · ${esc(countText(s))}</span>`, planId, s.id)).join("")
      : "";
    dialog.querySelectorAll<HTMLButtonElement>("[data-rm]").forEach((b) =>
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await api.removeInherit(b.dataset.plan!, b.dataset.rm!);
          if (b.dataset.plan === planId) incomingChanged = true;
          await render();
        } catch (e) {
          b.disabled = false;
          toastError(e);
        }
      }),
    );
    preview();
  };
  form.addEventListener("change", preview);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ids = checked("phase");
    const targets = checked("target");
    if (!ids.length || !targets.length) return;
    if (ok) ok.disabled = true;
    try {
      for (const target of targets) await api.addInherit(target, ids);
      toast(t("inherit.done").replace("{n}", String(targets.length)), { kind: "success" });
      close();
    } catch (err) {
      toastError(err);
      await render(); // was schon geklappt hat, steht jetzt unter „Vererbt an“
    }
  });
  await render();
}
