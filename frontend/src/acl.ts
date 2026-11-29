// Freigabe-Editor für einen Plan (nur Owner): Subjekte (User/Gruppe) → Rolle +
// feingranulare Rechte (setzen / bewegen / löschen / malen).
import { esc } from "./esc";
import { api, ApiError, type AclCandidate, type AclEntry, type Phase, type PublicShareRow, type ShareOpts } from "./api";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog } from "./notify";
import { creationChoice, hoverHint } from "./ui";

type Row = Omit<AclEntry, "id">;
const permissions = [
  { field: "can_place", label: "acl.place" },
  { field: "can_move", label: "acl.move" },
  { field: "can_delete", label: "acl.deletePerm" },
  { field: "can_draw", label: "acl.draw" },
] as const;
const roles = ["viewer", "editor", "owner"] as const;
const subjectTypes = ["user", "group"] as const;

function choosePermission(host: HTMLDialogElement, type: AclCandidate["subject_type"], candidates: AclCandidate[], onAdd: (row: Row) => void): void {
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-add-wizard ws-palette";
  const title = t("acl.add." + type);
  dialog.setAttribute("aria-label", title);
  const steps = [t("acl.subject." + type), t("acl.role"), t("acl.individual")];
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
            ${roles.map((role) => creationChoice("role", role, t("acl.role." + role), role === "viewer")).join("")}
          </div>
        </fieldset>
      </section>
      <fieldset class="plan-create-options" data-rights hidden>
        <legend class="visually-hidden">${steps[2]}</legend>
        <div class="plan-create-list">
          ${permissions.map(({ field, label }) => `<label class="plan-create-choice"><input type="checkbox" name="${field}" checked><span>${t(label)}</span></label>`).join("")}
        </div>
      </fieldset>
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
  const rightsPanel = form.querySelector<HTMLElement>("[data-rights]")!;
  const subjectName = form.querySelector<HTMLElement>("[data-subject-name]")!;
  const panels = [subjectPanel, rolePanel, rightsPanel];
  const progress = [...form.querySelectorAll("li")];
  const next = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const back = form.querySelector<HTMLButtonElement>("[data-back]")!;
  const selectedSubject = () => form.querySelector<HTMLInputElement>('input[name="subject"]:checked');
  const selectedRole = () => form.querySelector<HTMLInputElement>('input[name="role"]:checked')!;
  let stepIndex = 0;
  let accepted: Row | undefined;
  const isEditor = () => selectedRole().value === "editor";
  const hasNext = () => stepIndex === 0 || (stepIndex === 1 && isEditor());
  const paint = () => {
    panels.forEach((panel, i) => { panel.hidden = i !== stepIndex; });
    subjectName.hidden = stepIndex === 0;
    progress[2].hidden = !isEditor();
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
      const focus = stepIndex === 1 ? selectedRole() : rightsPanel.querySelector<HTMLInputElement>("input");
      focus?.focus({ preventScroll: true });
      return;
    }
    const checked = (field: string) => form.querySelector<HTMLInputElement>(`[name="${field}"]`)!.checked;
    accepted = { subject_id, subject_type, level: selectedRole().value as Row["level"],
      can_place: checked("can_place"), can_move: checked("can_move"),
      can_delete: checked("can_delete"), can_draw: checked("can_draw") };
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

async function openPermissions(planId: string, planName: string, onClose?: () => void): Promise<void> {
  const [entries, candidates] = await Promise.all([api.planAcl(planId), api.planAclCandidates(planId)]);
  const rows: Row[] = entries.map((entry) => ({ ...entry }));
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-permissions ws-palette";
  dialog.setAttribute("aria-labelledby", "acl-permissions-title");
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <div class="acl-title"><div class="acl-title-line"><h2 id="acl-permissions-title">${t("rb.permissions")}</h2></div><p class="muted">${esc(planName)}</p></div>
      <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <div class="plan-create-body acl-permissions-body">
      <div class="acl-permissions-tools">
        ${subjectTypes.map((type) =>
          `<button type="button" data-add="${type}" aria-label="${t("acl.add." + type)}">${icon("plus", 16)}${t("acl.subject." + type)}</button>`).join("")}
      </div>
      <div class="acl-permissions-table">
        <table class="acl-tbl">
          <thead><tr>
            <th scope="col">${t("acl.who")}</th><th scope="col">${t("acl.role")}</th>
            ${permissions.map(({ label }) => `<th scope="col">${t(label)}</th>`).join("")}
            <th scope="col"><span class="visually-hidden">${t("common.actions")}</span></th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
      <p class="error" role="alert"></p>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-close>${t("common.cancel")}</button>
      <button class="primary" type="submit">${t("common.save")}</button>
    </footer>
  </form>`;
  const form = dialog.querySelector("form")!;
  const addButtons = subjectTypes.map((type) => ({
    type, button: dialog.querySelector<HTMLButtonElement>(`[data-add="${type}"]`)!,
  }));
  const tableBody = dialog.querySelector("tbody")!;
  const error = dialog.querySelector<HTMLElement>(".error")!;
  const save = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
  const nameOf = (row: Row) =>
    candidates.find((candidate) => candidate.subject_type === row.subject_type && candidate.subject_id === row.subject_id)?.name ??
    row.subject_id.slice(0, 8);
  dialog.querySelector(".acl-title-line")!.append(hoverHint(t("acl.legend")));

  const available = (type: AclCandidate["subject_type"]) => candidates.filter((c) =>
    c.subject_type === type && !rows.some((r) => r.subject_type === type && r.subject_id === c.subject_id));
  const render = () => {
    addButtons.forEach(({ type, button }) => { button.disabled = available(type).length === 0; });
    tableBody.innerHTML = rows.length ? rows.map((row, index) => {
      const name = esc(nameOf(row));
      return `<tr data-index="${index}">
        <th scope="row"><span class="acl-subject">${icon(row.subject_type === "group" ? "users" : "user", 16)}<span>${name}</span></span></th>
        <td><select data-role aria-label="${t("acl.role")} · ${name}">
          ${roles.map((role) =>
            `<option value="${role}" ${row.level === role ? "selected" : ""}>${t("acl.role." + role)}</option>`).join("")}
        </select></td>
        ${permissions.map(({ field }) => `<td><input type="checkbox" data-permission="${field}"
          title="${t("tip.acl." + field)}" aria-label="${t("tip.acl." + field)} · ${name}"
          ${row[field] ? "checked" : ""} ${row.level !== "editor" ? "disabled" : ""}></td>`).join("")}
        <td><button type="button" class="icon-btn danger" data-remove title="${t("common.delete")}" aria-label="${t("common.delete")} · ${name}">${icon("trash", 16)}</button></td>
      </tr>`;
    }).join("") : `<tr><td colspan="7" class="muted">${t("acl.empty")}</td></tr>`;
  };
  tableBody.addEventListener("change", (event) => {
    const control = event.target as HTMLInputElement | HTMLSelectElement;
    const tr = control.closest<HTMLTableRowElement>("tr[data-index]")!;
    const row = rows[Number(tr.dataset.index)];
    if (control instanceof HTMLSelectElement) {
      row.level = control.value as Row["level"];
      tr.querySelectorAll<HTMLInputElement>("[data-permission]").forEach((input) => {
        input.disabled = row.level !== "editor";
      });
    } else {
      row[control.dataset.permission as typeof permissions[number]["field"]] = control.checked;
    }
  });
  tableBody.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-remove]");
    if (!button) return;
    const row = rows[Number(button.closest<HTMLTableRowElement>("tr")!.dataset.index)];
    button.focus({ preventScroll: true });
    const confirmed = await confirmDialog(t("acl.confirmRemove").replace("{name}", () => nameOf(row)), {
      danger: true, trash: true, okLabel: t("common.delete"),
    });
    const index = rows.indexOf(row);
    if (!confirmed || !dialog.open || index < 0) return;
    rows.splice(index, 1);
    render();
    const next = tableBody.querySelector<HTMLButtonElement>(`[data-index="${Math.min(index, rows.length - 1)}"] [data-remove]`);
    (next ?? addButtons.find(({ button }) => !button.disabled)?.button)?.focus();
  });
  addButtons.forEach(({ type, button }) => button.addEventListener("click", () => {
    choosePermission(dialog, type, available(type), (row) => {
      rows.push(row);
      render();
      tableBody.querySelector<HTMLSelectElement>("tr:last-child select")?.focus();
    });
  }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    error.textContent = "";
    try {
      await api.putPlanAcl(planId, rows);
      dialog.close();
    } catch (err) {
      error.textContent = err instanceof ApiError ? err.message : t("common.error");
    } finally {
      save.disabled = false;
    }
  });
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.();
  });
  render();
  document.body.append(dialog);
  dialog.showModal();
}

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

export async function openAclEditor(
  planId: string,
  planName: string,
  mode: "permissions" | "sharing",
  onClose?: () => void,
  isMB = false,
): Promise<void> {
  if (mode === "permissions") return openPermissions(planId, planName, onClose);
  const title = t("rb.share");
  const phases = await api.planPhases(planId).catch(() => [] as Phase[]);

  const backdrop = document.createElement("div");
  backdrop.className = "wiz-backdrop";
  document.body.appendChild(backdrop);
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", title);
  const close = () => {
    backdrop.remove();
    onClose?.();
  };
  backdrop.addEventListener("click", (e) => e.target === backdrop && close());
  backdrop.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  const showError = (err: unknown) => {
    backdrop.querySelector<HTMLElement>("[data-err]")!.textContent =
      err instanceof ApiError ? err.message : t("common.error");
  };

  const draw = () => {
    backdrop.innerHTML = `
      <div class="wiz" style="width:min(44rem,95vw)">
        <div class="wiz-head"><strong>${title} — ${esc(planName)}</strong><span class="grow"></span><button class="icon-btn" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x")}</button></div>
        <div class="wiz-body">
          <h3 style="margin:.4rem 0">${t("acl.publicLink")}</h3>
          <div id="shares"></div>
          <button id="sh-new">+ ${t("acl.createLink")}</button>
          <div id="sh-form"></div>
        </div>
        <div class="wiz-config" style="max-height:none">
          <span class="error" data-err role="alert"></span>
          <button data-close>${t("common.close")}</button>
        </div>
      </div>`;

    backdrop.querySelector("[data-x]")!.addEventListener("click", close);
    backdrop.querySelector("[data-close]")?.addEventListener("click", close);
    backdrop.querySelector("#sh-new")?.addEventListener("click", () => openShareForm(null));
    void renderShares().catch(showError);
  };


  async function renderShares(): Promise<void> {
    const box = backdrop.querySelector<HTMLDivElement>("#shares");
    if (!box) return;
    const shares = (await api.planShares(planId)).filter((s) => !s.revoked);
    const badge = (on: boolean | undefined, txt: string, tip: string) =>
      on ? `<span class="badge" style="background:var(--accent-weak)" title="${tip}">${txt}</span>` : "";
    box.innerHTML = shares.length
      ? shares
          .map((s) => {
            const url = shareUrl(s.token, s.label);
            const scope = s.phase_ids?.length
              ? `${s.phase_ids.length} ${t("phase.heading")}`
              : s.date_from || s.date_to
                ? `${(s.date_from || "").slice(0, 10)}…${(s.date_to || "").slice(0, 10)}`
                : t("acl.allPhases");
            return `<div class="sh-item">
              <div class="row">
                <strong class="grow">${esc(s.label || t("acl.linkUnnamed"))}</strong>
                ${badge(s.can_point, t("tool.point"), t("tip.share.point"))}${badge(s.can_move, t("tool.markermove"), t("tip.share.move"))}${badge(s.can_edit, t("acl.role.editor"), t("tip.share.edit"))}${badge(s.include_builder, "⚑", t("tip.share.builder"))}
                <span class="muted" title="${t("tip.share.scope")}">${scope}</span>
                <button class="icon-btn" data-edit="${s.token}" title="${t("tip.share.editLink")}">${icon("edit", 14)}</button>
                <button class="icon-btn" data-revoke="${s.token}" title="${t("acl.revoke")}">${icon("x", 14)}</button>
              </div>
              <div class="row"><input readonly value="${esc(url)}" style="flex:1" data-select-on-click title="${t("tip.share.url")}" />
                <button data-copy="${url}">${t("acl.copy")}</button></div>
            </div>`;
          })
          .join("")
      : `<p class="muted">${t("acl.noLink")}</p>`;
    box.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) =>
      b.addEventListener("click", () => navigator.clipboard?.writeText(b.dataset.copy!)),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-revoke]").forEach((b) =>
      b.addEventListener("click", async () => {
        try {
          await api.revokeShare(planId, b.dataset.revoke!);
          await renderShares();
        } catch (err) {
          showError(err);
        }
      }),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach((b) =>
      b.addEventListener("click", () =>
        openShareForm(shares.find((x) => x.token === b.dataset.edit) ?? null),
      ),
    );
  }

  function openShareForm(s: PublicShareRow | null): void {
    const host = backdrop.querySelector<HTMLDivElement>("#sh-form")!;
    const g = (v: unknown, d = "") => (v == null ? d : String(v));
    const phaseChecks = (withBuilder: boolean): string => {
      const checked = new Set(
        [...host.querySelectorAll<HTMLInputElement>("[data-ph]:checked")].map((c) => c.dataset.ph!),
      );
      const src = checked.size ? checked : new Set(s?.phase_ids ?? []);
      return phases
        .filter((p) => withBuilder || (p.plane ?? "player") !== "builder")
        .map(
          (p) =>
            `<label class="chk"><input type="checkbox" data-ph="${p.id}" ${src.has(p.id) ? "checked" : ""}/> ${
              p.plane === "builder" ? "⚑ " : ""
            }${esc(p.name)}</label>`,
        )
        .join("");
    };
    host.innerHTML = `<div class="sh-form">
      <label class="chk-lbl">${t("acl.linkLabel")}<input data-f="label" value="${esc(g(s?.label))}"/></label>
      <div class="row">
        <label class="chk" title="${t("tip.share.point")}"><input type="checkbox" data-f="can_point" ${s ? (s.can_point ? "checked" : "") : "checked"}/> ${t("tool.point")}</label>
        <label class="chk" title="${t("tip.share.move")}"><input type="checkbox" data-f="can_move" ${s?.can_move ? "checked" : ""}/> ${t("tool.markermove")}</label>
        <label class="chk" title="${t("tip.share.edit")}"><input type="checkbox" data-f="can_edit" ${s?.can_edit ? "checked" : ""}/> ${t("acl.role.editor")}</label>
        ${isMB ? `<label class="chk" title="${t("tip.share.builder")}"><input type="checkbox" data-f="include_builder" ${s?.include_builder ? "checked" : ""}/> ${t("mb.builder")}</label>` : ""}
      </div>
      <label class="chk-lbl">${t("acl.linkDays")}<input type="number" min="0" data-f="expires_days" placeholder="∞"/></label>
      <fieldset class="sh-scope">
        <legend>${t("acl.scope")}</legend>
        <label class="chk" title="${t("tip.share.scopeAll")}"><input type="radio" name="shsc" value="all" ${!s?.phase_ids?.length && !s?.date_from && !s?.date_to ? "checked" : ""}/> ${t("acl.allPhases")}</label>
        <label class="chk" title="${t("tip.share.scopePhases")}"><input type="radio" name="shsc" value="phases" ${s?.phase_ids?.length ? "checked" : ""}/> ${t("acl.pickPhases")}</label>
        <div data-scope="phases" class="sh-phases">${phaseChecks(!!s?.include_builder)}</div>
        <label class="chk" title="${t("tip.share.scopeDate")}"><input type="radio" name="shsc" value="date" ${s?.date_from || s?.date_to ? "checked" : ""}/> ${t("acl.dateRange")}</label>
        <div data-scope="date" class="row">
          <input type="datetime-local" data-f="date_from" title="${t("tip.share.from")}" aria-label="${t("tip.share.from")}" value="${g(s?.date_from).slice(0, 16)}"/>
          <input type="datetime-local" data-f="date_to" title="${t("tip.share.to")}" aria-label="${t("tip.share.to")}" value="${g(s?.date_to).slice(0, 16)}"/>
        </div>
      </fieldset>
      <div class="row"><button class="primary" data-shsave>${t("common.save")}</button>
        <button data-shcancel>${t("common.cancel")}</button></div>
    </div>`;
    const syncScope = () => {
      const v = host.querySelector<HTMLInputElement>('input[name="shsc"]:checked')?.value;
      host.querySelector<HTMLElement>('[data-scope="phases"]')!.hidden = v !== "phases";
      host.querySelector<HTMLElement>('[data-scope="date"]')!.hidden = v !== "date";
    };
    host.querySelectorAll('input[name="shsc"]').forEach((r) => r.addEventListener("change", syncScope));
    syncScope();
    // Missionsbau an/aus → Phasenliste neu aufbauen (mit/ohne ⚑-Phasen)
    host.querySelector<HTMLInputElement>('[data-f="include_builder"]')?.addEventListener("change", (e) => {
      host.querySelector<HTMLElement>('[data-scope="phases"]')!.innerHTML = phaseChecks(
        (e.target as HTMLInputElement).checked,
      );
    });
    host.querySelector("[data-shcancel]")!.addEventListener("click", () => (host.innerHTML = ""));
    host.querySelector("[data-shsave]")!.addEventListener("click", async () => {
      const f = <T extends HTMLInputElement>(n: string) => host.querySelector<T>(`[data-f="${n}"]`);
      const scope = host.querySelector<HTMLInputElement>('input[name="shsc"]:checked')?.value;
      const opts: ShareOpts = {
        label: f("label")!.value.trim(),
        can_point: f("can_point")!.checked,
        can_move: f("can_move")!.checked,
        can_edit: f("can_edit")!.checked,
        include_builder: !!f("include_builder")?.checked,
        expires_days: Number(f("expires_days")!.value) || 0,
        phase_ids:
          scope === "phases"
            ? [...host.querySelectorAll<HTMLInputElement>("[data-ph]:checked")].map((c) => c.dataset.ph!)
            : [],
        date_from: scope === "date" && f("date_from")!.value ? f("date_from")!.value : null,
        date_to: scope === "date" && f("date_to")!.value ? f("date_to")!.value : null,
      };
      try {
        if (s) await api.patchShare(planId, s.token, opts);
        else await api.createShare(planId, opts);
        host.innerHTML = "";
        await renderShares();
      } catch (err) {
        showError(err);
      }
    });
  }

  draw();
  backdrop.querySelector<HTMLButtonElement>("[data-x]")?.focus();
}
