// Mitglieder eines Projekts: Dialog im Stil der Plan-Berechtigungen (acl.ts), aufgerufen aus dem Projektmenü.
// Nutzer/Gruppen mit Rolle viewer < editor < owner; zusätzlich der Missionsbau-Schalter je Eintrag.
// Verwalten dürfen nur Owner, alle anderen sehen die Liste schreibgeschützt.
import { api, ApiError, type ProjectCandidate, type ProjectMember, type ProjectRole } from "./api";
import { choosePermission } from "./acl";
import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";
import { confirmDialog, toast } from "./notify";
import type { ProjCtx } from "./projectUtil";
import { hoverHint } from "./ui";

const ROLES: ProjectRole[] = ["viewer", "editor", "owner"];
const SUBJECTS = ["user", "group"] as const;

export async function openMembersDialog(ctx: ProjCtx, projectName: string): Promise<void> {
  const [loaded, cands]: [ProjectMember[], ProjectCandidate[]] = await Promise.all([
    api.projectMembers(ctx.id),
    ctx.isOwner ? api.projectCandidates(ctx.id).catch(() => [] as ProjectCandidate[]) : Promise.resolve([] as ProjectCandidate[]),
  ]);
  let members = loaded.map((m) => ({ ...m }));
  const canManage = ctx.isOwner;
  const canBuilder = canManage && !!ctx.me.is_mission_builder_effective;
  const nameOf = (m: { subject_type: string; subject_id: string; name?: string }): string =>
    m.name || cands.find((c) => c.subject_type === m.subject_type && c.subject_id === m.subject_id)?.name || m.subject_id.slice(0, 8);

  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-permissions proj-members ws-palette";
  dialog.setAttribute("aria-labelledby", "pm-title");
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <div class="acl-title"><div class="acl-title-line"><h2 id="pm-title">${t("proj.tab.members")}</h2></div><p class="muted">${esc(projectName)}</p></div>
      <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <div class="plan-create-body acl-permissions-body">
      ${canManage ? `<div class="acl-permissions-tools">${SUBJECTS.map((type) =>
        `<button type="button" data-add="${type}" aria-label="${t("acl.add." + type)}">${icon("plus", 16)}${t("acl.subject." + type)}</button>`).join("")}</div>` : ""}
      <div class="acl-permissions-table">
        <table class="acl-tbl">
          <thead><tr>
            <th scope="col">${t("acl.who")}</th><th scope="col">${t("acl.role")}</th>
            <th scope="col" title="${esc(t("proj.members.builderHint"))}">${t("admin.missionBuilder")}</th>
            ${canManage ? `<th scope="col"><span class="visually-hidden">${t("common.actions")}</span></th>` : ""}
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
      ${canManage ? "" : `<p class="muted">${t("proj.members.readonly")}</p>`}
      <p class="error" role="alert"></p>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-close>${t(canManage ? "common.cancel" : "common.close")}</button>
      ${canManage ? `<button class="primary" type="submit">${t("common.save")}</button>` : ""}
    </footer>
  </form>`;
  const body = dialog.querySelector("tbody")!;
  const error = dialog.querySelector<HTMLElement>(".error")!;
  const save = dialog.querySelector<HTMLButtonElement>("[type=submit]");
  dialog.querySelector(".acl-title-line")!.append(hoverHint(ROLES.map((r) => `${t("proj.role." + r)} – ${t("proj.roleHelp." + r)}`).join("\n")));
  const addButtons = SUBJECTS.map((type) => ({ type, button: dialog.querySelector<HTMLButtonElement>(`[data-add="${type}"]`) }));

  const available = (type: ProjectCandidate["subject_type"]) =>
    cands.filter((c) => c.subject_type === type && !members.some((m) => m.subject_type === type && m.subject_id === c.subject_id));
  const render = () => {
    addButtons.forEach(({ type, button }) => { if (button) button.disabled = available(type).length === 0; });
    body.innerHTML = members.length
      ? members.map((m, i) => {
          const name = esc(nameOf(m));
          return `<tr data-index="${i}">
            <th scope="row"><span class="acl-subject">${icon(m.subject_type === "group" ? "users" : "user", 16)}<span>${name}</span></span></th>
            <td>${canManage
              ? `<select data-role aria-label="${t("acl.role")} · ${name}">${ROLES.map((r) => `<option value="${r}" ${r === m.role ? "selected" : ""}>${t("proj.role." + r)}</option>`).join("")}</select>`
              : esc(t("proj.role." + m.role))}</td>
            <td><input type="checkbox" class="sw" role="switch" data-builder ${m.is_builder ? "checked" : ""} ${canBuilder ? "" : "disabled"}
              title="${esc(t("proj.members.builderHint"))}" aria-label="${t("admin.missionBuilder")} · ${name}"></td>
            ${canManage ? `<td><button type="button" class="icon-btn danger" data-remove title="${t("proj.members.remove")}" aria-label="${t("proj.members.remove")} · ${name}">${icon("trash", 16)}</button></td>` : ""}
          </tr>`;
        }).join("")
      : `<tr><td colspan="4" class="muted">${t("proj.members.empty")}</td></tr>`;
  };

  body.addEventListener("change", (event) => {
    const control = event.target as HTMLInputElement | HTMLSelectElement;
    const tr = control.closest<HTMLTableRowElement>("tr[data-index]");
    if (!tr) return;
    const m = members[Number(tr.dataset.index)];
    if (control instanceof HTMLSelectElement) m.role = control.value as ProjectRole;
    else m.is_builder = control.checked;
  });
  body.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-remove]");
    if (!button) return;
    const m = members[Number(button.closest<HTMLTableRowElement>("tr")!.dataset.index)];
    button.focus({ preventScroll: true });
    const ok = await confirmDialog(t("proj.members.confirmRemove").replace("{name}", () => nameOf(m)), {
      danger: true, trash: true, okLabel: t("common.delete"),
    });
    const index = members.indexOf(m);
    if (!ok || !dialog.open || index < 0) return;
    members.splice(index, 1);
    render();
    const next = body.querySelector<HTMLButtonElement>(`[data-index="${Math.min(index, members.length - 1)}"] [data-remove]`);
    (next ?? addButtons.find(({ button: b }) => b && !b.disabled)?.button)?.focus();
  });
  addButtons.forEach(({ type, button }) => button?.addEventListener("click", () => {
    choosePermission(dialog, type, available(type), (row) => {
      const c = cands.find((x) => x.subject_type === row.subject_type && x.subject_id === row.subject_id);
      members.push({ subject_type: row.subject_type, subject_id: row.subject_id, name: c?.name ?? "", role: row.level as ProjectRole });
      render();
      body.querySelector<HTMLSelectElement>("tr:last-child select")?.focus();
    }, { withRights: false, roleLabel: (r) => t("proj.role." + r), defaultRole: "editor" });
  }));

  dialog.querySelector("form")!.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!save || save.disabled) return;
    error.textContent = "";
    if (!members.some((m) => m.role === "owner")) {
      error.textContent = t("proj.members.needOwner");
      return;
    }
    save.disabled = true;
    try {
      await api.putProjectMembers(ctx.id, members);
      toast(t("proj.members.saved"), { kind: "success" });
      dialog.close();
    } catch (err) {
      error.textContent = err instanceof ApiError ? err.message : t("common.error");
    } finally {
      save.disabled = false;
    }
  });
  dialog.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  render();
  document.body.append(dialog);
  dialog.showModal();
}
