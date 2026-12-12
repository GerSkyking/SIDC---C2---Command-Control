// Freigaben eines Plans: für Rollen freigeben, öffentliche Links – und der Auswahl-Assistent
// „Person/Gruppe + Rolle“ für Projektmitglieder.
import { esc } from "./esc";
import { api, ApiError, type Access, type AclCandidate, type Phase, type Release, type ShareLink, type ShareOpts } from "./api";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog, formDialog, toast, toastError } from "./notify";
import { creationChoice } from "./ui";

export type AclRow = { subject_type: AclCandidate["subject_type"]; subject_id: string; level: "viewer" | "editor" | "owner" };
const roles = ["viewer", "editor", "owner"] as const;
const RELEASES: Release[] = ["player", "mb", "zeus"];

export interface ChooseOpts {
  roleLabel?: (role: string) => string;
  defaultRole?: string;
}

export function choosePermission(host: HTMLDialogElement, type: AclCandidate["subject_type"], candidates: AclCandidate[], onAdd: (row: AclRow) => void, opts: ChooseOpts = {}): void {
  const roleLabel = opts.roleLabel ?? ((r: string) => t("acl.role." + r));
  const defaultRole = opts.defaultRole ?? "viewer";
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-add-wizard ws-palette";
  const title = t("acl.add." + type);
  dialog.setAttribute("aria-label", title);
  const steps = [t("acl.subject." + type), t("acl.role")];
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <h2>${title}</h2>
      <button type="button" class="icon-btn" data-cancel aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <ol class="plan-create-progress">
      ${steps.map((label, i) => `<li><span class="plan-create-number" aria-hidden="true">${i + 1}</span><span>${label}</span></li>`).join("")}
    </ol>
    <div class="plan-create-body">
      <p class="muted acl-wizard-subject" data-subject-name hidden></p>
      <fieldset class="plan-create-options" data-subject-panel>
        <legend class="visually-hidden">${steps[0]}</legend>
        <input type="search" data-subject-search placeholder="${t("acl.searchName")}" aria-label="${t("acl.searchName")}" autofocus>
        <div class="plan-create-list">
          ${candidates.map((candidate, i) => creationChoice("subject", String(i), candidate.name)).join("")}
          <p class="muted acl-search-empty" data-search-empty role="status" hidden>${t("acl.noNameMatch")}</p>
        </div>
      </fieldset>
      <section data-role-panel hidden>
        <fieldset class="plan-create-options">
          <legend class="visually-hidden">${steps[1]}</legend>
          <div class="plan-create-list">
            ${roles.map((role) => creationChoice("role", role, roleLabel(role), role === defaultRole)).join("")}
          </div>
        </fieldset>
      </section>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-back></button>
      <button class="primary" type="submit"></button>
    </footer>
  </form>`;
  const form = dialog.querySelector("form")!;
  const subjectPanel = form.querySelector<HTMLElement>("[data-subject-panel]")!;
  const search = subjectPanel.querySelector<HTMLInputElement>("[data-subject-search]")!;
  const empty = subjectPanel.querySelector<HTMLElement>("[data-search-empty]")!;
  const choices = [...subjectPanel.querySelectorAll<HTMLLabelElement>(".plan-create-choice")];
  const normalizeName = (name: string) => name.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const names = candidates.map(({ name }) => normalizeName(name));
  const rolePanel = form.querySelector<HTMLElement>("[data-role-panel]")!;
  const subjectName = form.querySelector<HTMLElement>("[data-subject-name]")!;
  const panels = [subjectPanel, rolePanel];
  const progress = [...form.querySelectorAll("li")];
  const next = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const back = form.querySelector<HTMLButtonElement>("[data-back]")!;
  const selectedSubject = () => form.querySelector<HTMLInputElement>('input[name="subject"]:checked');
  const selectedRole = () => form.querySelector<HTMLInputElement>('input[name="role"]:checked')!;
  let stepIndex = 0;
  let accepted: AclRow | undefined;
  const hasNext = () => stepIndex === 0;
  const paint = () => {
    panels.forEach((panel, i) => { panel.hidden = i !== stepIndex; });
    subjectName.hidden = stepIndex === 0;
    progress.forEach((step, i) => {
      step.classList.toggle("complete", i < stepIndex);
      if (i === stepIndex) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
    back.textContent = t(stepIndex > 0 ? "common.prev" : "common.cancel");
    next.textContent = t(hasNext() ? "common.next" : "acl.confirmAdd");
    next.disabled = !selectedSubject();
  };
  form.addEventListener("change", paint);
  search.addEventListener("input", () => {
    const query = normalizeName(search.value.trim());
    let hasMatch = false;
    choices.forEach((choice, i) => {
      const matches = names[i].includes(query);
      choice.hidden = !matches;
      if (matches) hasMatch = true;
      else choice.querySelector<HTMLInputElement>("input")!.checked = false;
    });
    empty.hidden = hasMatch;
    paint();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const selected = selectedSubject();
    if (!selected) return;
    const { subject_id, subject_type, name } = candidates[Number(selected.value)];
    if (hasNext()) {
      stepIndex++;
      subjectName.textContent = name;
      paint();
      selectedRole().focus({ preventScroll: true });
      return;
    }
    accepted = { subject_id, subject_type, level: selectedRole().value as AclRow["level"] };
    dialog.close();
  });
  back.addEventListener("click", () => {
    if (stepIndex === 0) return dialog.close();
    stepIndex--;
    paint();
    (stepIndex === 0 ? selectedSubject() ?? search : selectedRole()).focus({ preventScroll: true });
  });
  dialog.querySelector("[data-cancel]")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (accepted && host.open) onAdd(accepted);
  });
  paint();
  host.append(dialog);
  dialog.showModal();
}

/** Für welche Rollen der Plan geöffnet ist – und Archivieren. Nur Owner (Missionsplaner, Admin, Ersteller). */
export function openRelease(planId: string, planName: string, released: Release[], access: { manage: boolean }, onClose?: () => void): void {
  const { dialog, form, close } = formDialog({
    title: t("release.title"),
    okLabel: t("common.save"),
    okIcon: "check",
    body: `<p class="muted">${esc(planName)} · ${t("release.hint")}</p>
      <fieldset class="plan-create-options"><div class="plan-create-list">${RELEASES.map(
        (r) => `<label class="plan-create-choice"><input type="checkbox" name="rel" value="${r}" ${released.includes(r) ? "checked" : ""} /><span>${t("release." + r)}</span></label>`,
      ).join("")}</div></fieldset>
      ${access.manage ? `<div class="set-danger"><button type="button" data-archive>${t("archive.do")}</button><p class="muted">${t("archive.hint")}</p></div>` : ""}`,
  });
  dialog.addEventListener("close", () => onClose?.());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const list = [...form.querySelectorAll<HTMLInputElement>("input[name=rel]:checked")].map((i) => i.value as Release);
    try {
      await api.setRelease(planId, list);
      released.splice(0, released.length, ...list);
      toast(t("release.saved"), { kind: "success" });
      close();
    } catch (err) {
      toastError(err);
    }
  });
  dialog.querySelector("[data-archive]")?.addEventListener("click", async () => {
    if (!(await confirmDialog(t("archive.confirm").replace("{name}", () => planName), { okLabel: t("archive.do") }))) return;
    try {
      await api.archivePlan(planId);
      close();
      location.reload();
    } catch (err) {
      toastError(err);
    }
  });
}

export const linkStateText = (l: { state: string; state_by: string }): string =>
  t("link.state." + l.state) + (l.state_by ? ` · ${t("link.by").replace("{name}", () => l.state_by)}` : "");

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
export const shareUrl = (token: string, label?: string): string => {
  const sl = label ? slugify(label) : "";
  return `${location.origin}/#/p/${token}${sl ? "~" + sl : ""}`;
};

/** Öffentliche Links eines Plans (wer keine Planer-Rechte hat, sieht nur die eigenen). */
export async function openLinks(
  planId: string,
  planName: string,
  access: Pick<Access, "read" | "write">,
  currentPhaseId = "",
  onClose?: () => void,
): Promise<void> {
  const phases = await api.planPhases(planId).catch(() => [] as Phase[]);
  const layers = RELEASES.filter((r) => access.read.includes(r));

  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-sharing ws-palette";
  dialog.setAttribute("aria-labelledby", "acl-sharing-title");
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <div class="acl-title"><h2 id="acl-sharing-title">${t("rb.share")}</h2><p class="muted">${esc(planName)}</p></div>
      <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <div class="plan-create-body acl-sharing-body">
      <section data-share-list>
        <div class="acl-sharing-tools">
          <h3>${t("acl.publicLinks")}</h3>
          <button type="button" id="sh-new">${icon("plus", 16)}${t("acl.createLink")}</button>
        </div>
        <div id="shares"><p class="muted" role="status" data-delayed-loading>${t("common.loading")}</p></div>
      </section>
      <section id="sh-form" hidden></section>
      <p class="error" data-err role="alert" hidden></p>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-return>${t("common.close")}</button>
      <button class="primary" type="submit" data-shsave hidden>${t("common.save")}</button>
    </footer>
  </form>`;
  const form = dialog.querySelector("form")!;
  const list = dialog.querySelector<HTMLElement>("[data-share-list]")!;
  const box = dialog.querySelector<HTMLDivElement>("#shares")!;
  const editor = dialog.querySelector<HTMLElement>("#sh-form")!;
  const create = dialog.querySelector<HTMLButtonElement>("#sh-new")!;
  const back = dialog.querySelector<HTMLButtonElement>("[data-return]")!;
  const save = dialog.querySelector<HTMLButtonElement>("[data-shsave]")!;
  const error = dialog.querySelector<HTMLElement>("[data-err]")!;
  const setError = (message: string) => {
    error.textContent = message;
    error.hidden = !message;
  };
  const showError = (err: unknown) => setError(err instanceof ApiError ? err.message : t("common.error"));
  const setEditing = (editing: boolean) => {
    list.hidden = editing;
    editor.hidden = !editing;
    back.textContent = t(editing ? "common.cancel" : "common.close");
    save.hidden = !editing;
    setError("");
  };
  const showList = () => {
    setEditing(false);
    editor.replaceChildren();
    form.onsubmit = null;
    create.focus();
  };
  dialog.querySelector("[data-close]")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("cancel", (event) => {
    if (editor.hidden) return;
    event.preventDefault();
    showList();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.();
  });
  back.addEventListener("click", () => editor.hidden ? dialog.close() : showList());
  create.addEventListener("click", () => openShareForm(null));

  async function renderShares(): Promise<void> {
    const shares = await api.planShares(planId);
    box.classList.toggle("acl-share-list", shares.length > 0);
    box.innerHTML = shares.length
      ? shares
          .map((s) => {
            const url = shareUrl(s.token, s.label);
            const scope = s.all_phases ? t("acl.allPhases") : `${s.phase_ids.length} ${t("phase.heading")}`;
            const expiry = s.expires_at ? t("link.expires").replace("{date}", new Date(s.expires_at).toLocaleDateString()) : t(s.until_archive ? "link.untilArchive" : "link.noExpiry");
            return `<div class="acl-share-row">
              <div class="acl-share-summary">
                <strong>${esc(s.label || t("acl.linkUnnamed"))}</strong>
                <div class="acl-share-badges">
                  <span class="badge">${esc(s.layers.map((l) => t("layer." + l)).join(", "))}</span>
                  <span class="badge">${t(s.can_write ? "link.write" : "link.read")}</span>
                  <span class="badge">${esc(scope)}</span>
                  <span class="badge">${esc(expiry)}</span>
                  ${s.state === "active" ? "" : `<span class="badge">${esc(linkStateText(s))}</span>`}
                  ${s.creator ? `<span class="muted">${esc(s.creator)}</span>` : ""}
                </div>
                <div class="acl-share-actions">
                  <button type="button" class="icon-btn" data-edit="${esc(s.token)}" title="${t("tip.share.editLink")}" aria-label="${t("tip.share.editLink")}">${icon("edit", 16)}</button>
                  <button type="button" class="icon-btn danger" data-revoke="${esc(s.token)}" title="${t("acl.revoke")}" aria-label="${t("acl.revoke")}">${icon("trash", 16)}</button>
                </div>
              </div>
              <div class="acl-share-url"><input readonly value="${esc(url)}" data-select-on-click aria-label="${t("tip.share.url")}" />
                <button type="button" data-copy="${esc(url)}">${icon("clone", 16)}${t("acl.copy")}</button></div>
            </div>`;
          })
          .join("")
      : `<p class="muted">${t("acl.noLink")}</p>`;
    box.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) =>
      b.addEventListener("click", () => { void navigator.clipboard.writeText(b.dataset.copy!).catch(showError); }),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-revoke]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!(await confirmDialog(t("acl.confirmRevoke"), { danger: true, trash: true, okLabel: t("acl.revoke") }))) return;
        try {
          await api.revokeShare(planId, b.dataset.revoke!);
          await renderShares();
        } catch (err) {
          showError(err);
        }
      }),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach((b) =>
      b.addEventListener("click", () => openShareForm(shares.find((x) => x.token === b.dataset.edit) ?? null)),
    );
  }

  function openShareForm(s: ShareLink | null): void {
    const picked = new Set(s ? s.phase_ids : currentPhaseId ? [currentPhaseId] : []);
    const chosenLayers = s?.layers ?? [layers.find((l) => l === phases.find((p) => p.id === currentPhaseId)?.plane) ?? layers[0]];
    const check = (name: string, value: string, label: string, on: boolean, hint = "") =>
      `<label class="plan-create-choice" title="${esc(hint)}"><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? "checked" : ""}><span>${esc(label)}</span></label>`;
    editor.innerHTML = `<h3>${t(s ? "tip.share.editLink" : "acl.createLink")}</h3>
      <div class="acl-share-fields">
        <label>${t("acl.linkLabel")}<input data-f="label" value="${esc(s?.label ?? "")}"></label>
        <label>${t("acl.linkDays")}<input type="number" min="0" step="1" data-f="days" value="${s ? "" : "7"}" placeholder="${esc(s ? t("acl.keepExpiry") : "0")}"></label>
      </div>
      <fieldset class="plan-create-options"><legend>${t("link.layers")}</legend>
        <div class="plan-create-list">${layers.map((l) => check("layer", l, t("layer." + l), chosenLayers.includes(l))).join("")}</div>
      </fieldset>
      <fieldset class="plan-create-options"><legend>${t("acl.scope")}</legend>
        <div class="plan-create-list">${check("all", "1", t("link.allPhases"), !!s?.all_phases, t("link.allPhasesHint"))}</div>
        <div class="plan-create-list acl-share-scope-details" data-phases></div>
      </fieldset>
      <fieldset class="plan-create-options"><legend>${t("rb.permissions")}</legend>
        <div class="plan-create-list acl-share-permissions">
          ${creationChoice("mode", "read", t("link.read"), !s?.can_write)}
          ${creationChoice("mode", "write", t("link.write"), !!s?.can_write, layers.some((l) => access.write.includes(l)) ? "" : "disabled")}
        </div>
        <div class="plan-create-list">${check("until", "1", t("link.untilArchive"), !!s?.until_archive)}</div>
      </fieldset>`;
    const checked = (name: string) => [...editor.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((i) => i.value);
    const field = (name: string) => editor.querySelector<HTMLInputElement>(`[data-f="${name}"]`)!;
    const phaseBox = editor.querySelector<HTMLElement>("[data-phases]")!;
    const drawPhases = () => {
      const on = checked("layer");
      phaseBox.hidden = checked("all").length > 0;
      phaseBox.innerHTML = phases
        .filter((p) => on.includes(p.plane))
        .map((p) => check("phase", p.id, `${p.name} · ${t("layer." + p.plane)}`, picked.has(p.id)))
        .join("");
    };
    drawPhases();
    editor.onchange = (event) => {
      const input = event.target as HTMLInputElement;
      if (input.name === "phase") {
        if (input.checked) picked.add(input.value);
        else picked.delete(input.value);
      } else if (input.name === "layer" || input.name === "all") drawPhases();
      // „bis zum Archivieren“ heißt: kein Ablaufdatum
      else if (input.name === "until") field("days").value = input.checked ? "0" : s ? "" : "7";
    };
    setEditing(true);
    field("label").focus();
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const all = checked("all").length > 0;
      const chosen = checked("layer") as Release[];
      const phaseIds = checked("phase");
      if (!chosen.length) return setError(t("link.layerRequired"));
      if (!all && !phaseIds.length) return setError(t("acl.phaseRequired"));
      const days = field("days").value;
      const opts: ShareOpts = {
        label: field("label").value.trim(),
        layers: chosen,
        all_phases: all,
        phase_ids: all ? [] : phaseIds,
        can_write: checked("mode")[0] === "write",
        until_archive: checked("until").length > 0,
        expires_days: days || !s ? Number(days) : undefined,
      };
      save.disabled = true;
      setError("");
      try {
        if (s) await api.patchShare(planId, s.token, opts);
        else await api.createShare(planId, opts);
        showList();
        await renderShares();
      } catch (err) {
        showError(err);
      } finally {
        save.disabled = false;
      }
    };
  }

  document.body.append(dialog);
  dialog.showModal();
  void renderShares().catch(showError);
}

/** Archivierte Pläne (Missionsplaner/Admin): öffnen oder zurückholen. */
export async function openArchive(onChanged: () => void): Promise<void> {
  const { dialog } = formDialog({ title: t("archive.title"), body: `<div data-list></div>` });
  const box = dialog.querySelector<HTMLElement>("[data-list]")!;
  const render = async (): Promise<void> => {
    let plans;
    try {
      plans = await api.archivedPlans();
    } catch (e) {
      toastError(e);
      return;
    }
    box.innerHTML = plans.length
      ? plans
          .map(
            (p) => `<div class="set-row">
        <span><a href="#/plans/${p.id}" data-open><strong>${esc(p.name)}</strong></a>
          <span class="muted">${p.archived_at ? new Date(p.archived_at).toLocaleDateString() : ""}</span></span>
        <button type="button" data-restore="${p.id}">${t("archive.restore")}</button></div>`,
          )
          .join("")
      : `<p class="muted">${t("archive.empty")}</p>`;
    box.querySelectorAll("[data-open]").forEach((a) => a.addEventListener("click", () => dialog.close()));
    box.querySelectorAll<HTMLButtonElement>("[data-restore]").forEach((b) =>
      b.addEventListener("click", async () => {
        const id = b.dataset.restore!;
        try {
          const info = await api.archiveInfo(id);
          // Vererbung wiederherstellen oder den archivierten Stand behalten?
          const relink = info.can_relink && (await confirmDialog(t("archive.relink"), { okLabel: t("archive.relinkYes"), cancelLabel: t("archive.relinkNo") }));
          await api.unarchivePlan(id, relink);
          onChanged();
          await render();
        } catch (e) {
          toastError(e);
        }
      }),
    );
  };
  await render();
}
