// Mitglieder-Tab: Nutzer/Gruppen mit Rolle viewer < editor < owner (Verwaltung nur für Owner).
import { api, type ProjectCandidate, type ProjectMember, type ProjectRole } from "./api";
import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";
import { toast, toastError } from "./notify";
import type { ProjCtx } from "./projectUtil";
import { hoverHint } from "./ui";

const ROLES: ProjectRole[] = ["viewer", "editor", "owner"];

export function mountMembers(host: HTMLElement, ctx: ProjCtx): void {
  let members: ProjectMember[] = [];
  let cands: ProjectCandidate[] = [];
  let dirty = false;
  let adding = false;
  let candidatesError = "";

  const nameOf = (m: { subject_type: string; subject_id: string; name?: string }): string =>
    m.name || cands.find((c) => c.subject_type === m.subject_type && c.subject_id === m.subject_id)?.name || m.subject_id.slice(0, 8);

  const markDirty = () => {
    dirty = true;
    host.querySelector<HTMLButtonElement>("#mem-save")!.disabled = false;
    host.querySelector<HTMLElement>("#mem-status")!.textContent = t("proj.members.unsaved");
  };

  const paint = () => {
    const taken = new Set(members.map((m) => `${m.subject_type}:${m.subject_id}`));
    const free = cands.filter((c) => !taken.has(`${c.subject_type}:${c.subject_id}`));
    host.innerHTML = `
      <fieldset class="mem" aria-labelledby="mem-title">
        <header class="mem-head">
          <h2 id="mem-title">${t("proj.tab.members")}</h2>
          ${ctx.isOwner && free.length ? `<button type="button" id="mem-toggle" aria-expanded="${adding}" aria-controls="mem-add-form">${icon("plus", 16)} ${t("proj.members.add")}</button>` : ""}
        </header>
        ${candidatesError ? `<p role="alert" class="error mem-state">${esc(candidatesError)}</p>` : ""}
        ${ctx.isOwner && free.length ? `<form class="mem-add" id="mem-add-form" ${adding ? "" : "hidden"}>
          <select id="mem-new" required aria-label="${t("proj.members.pick")}">
            <option value="">${t("proj.members.pick")}</option>
            ${free.map((c) => `<option value="${esc(c.subject_type)}:${esc(c.subject_id)}">${esc(c.name)}${c.subject_type === "group" ? " " + t("proj.members.group") : ""}</option>`).join("")}
          </select>
          <select id="mem-newrole" aria-label="${t("proj.members.role")}">${ROLES.map((r) => `<option value="${r}" ${r === "editor" ? "selected" : ""}>${t("proj.role." + r)}</option>`).join("")}</select>
          <button type="submit">${t("proj.members.add")}</button>
          <button type="button" id="mem-cancel">${t("common.cancel")}</button>
        </form>` : ""}
        ${
          members.length
            ? `<ul class="mem-list">${members
                .map(
                  (m, i) => `<li class="mem-row" data-i="${i}">
                    <span class="mem-name">${icon(m.subject_type === "group" ? "groups" : "users", 16)} <span><strong>${esc(nameOf(m))}</strong> ${m.subject_type === "group" ? `<small class="muted">${t("proj.members.group")}</small>` : ""}</span></span>
                    <div class="mem-role"><span class="muted">${t("proj.members.role")}</span> ${
                      ctx.isOwner
                        ? `<select data-role aria-label="${t("proj.members.role")} · ${esc(nameOf(m))}">${ROLES.map((r) => `<option value="${r}" ${r === m.role ? "selected" : ""}>${t("proj.role." + r)}</option>`).join("")}</select>`
                        : `<span class="badge">${esc(t("proj.role." + m.role))}</span>`
                    }</div>
                    <label class="mem-builder" title="${t("proj.members.builderHint")}"><input type="checkbox" class="sw" role="switch" data-builder ${m.is_builder ? "checked" : ""} ${ctx.isOwner && ctx.me.is_mission_builder_effective ? "" : "disabled"} aria-label="${t("admin.missionBuilder")} · ${esc(nameOf(m))}" /> ${t("admin.missionBuilder")}</label>
                    ${ctx.isOwner ? `<button type="button" class="icon-btn mem-remove" data-rm title="${t("proj.members.remove")}" aria-label="${t("proj.members.remove")} · ${esc(nameOf(m))}">${icon("x", 16)}</button>` : ""}
                  </li>`,
                )
                .join("")}</ul>`
            : `<p class="muted mem-state">${t("proj.members.empty")}</p>`
        }
        ${
          ctx.isOwner
            ? `<footer class="mem-foot">
                <span id="mem-status" class="muted" role="status">${dirty ? t("proj.members.unsaved") : ""}</span>
                <button class="primary" id="mem-save" ${dirty ? "" : "disabled"} title="${t("proj.members.saveHint")}">${t("common.save")}</button>
              </footer>`
            : `<p class="muted mem-state">${t("proj.members.readonly")}</p>`
        }
      </fieldset>`;
    host.querySelector(".mem-head h2")!.after(hoverHint(ROLES.map((r) => `${t("proj.role." + r)} – ${t("proj.roleHelp." + r)}`).join("\n")));
    if (!ctx.isOwner) return;
    host.querySelectorAll<HTMLElement>(".mem-row").forEach((tr) => {
      const m = members[Number(tr.dataset.i)];
      tr.querySelector<HTMLSelectElement>("[data-role]")?.addEventListener("change", (e) => {
        m.role = (e.target as HTMLSelectElement).value as ProjectRole;
        markDirty();
      });
      tr.querySelector<HTMLInputElement>("[data-builder]")?.addEventListener("change", (e) => {
        m.is_builder = (e.target as HTMLInputElement).checked;
        markDirty();
      });
      tr.querySelector("[data-rm]")?.addEventListener("click", () => {
        members = members.filter((x) => x !== m);
        dirty = true;
        paint();
        host.querySelector<HTMLElement>("#mem-save")?.focus();
      });
    });
    const toggle = host.querySelector<HTMLButtonElement>("#mem-toggle");
    const form = host.querySelector<HTMLFormElement>("#mem-add-form");
    const showForm = (open: boolean) => {
      adding = open;
      form!.hidden = !open;
      toggle!.setAttribute("aria-expanded", String(open));
      (open ? form!.querySelector("select") : toggle)?.focus();
    };
    toggle?.addEventListener("click", () => showForm(!adding));
    form?.querySelector("#mem-cancel")?.addEventListener("click", () => showForm(false));
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      const v = host.querySelector<HTMLSelectElement>("#mem-new")!.value;
      if (!v) return;
      const [st, ...rest] = v.split(":");
      const c = cands.find((x) => x.subject_type === st && x.subject_id === rest.join(":"));
      if (!c) return;
      members.push({
        subject_type: c.subject_type,
        subject_id: c.subject_id,
        name: c.name,
        role: host.querySelector<HTMLSelectElement>("#mem-newrole")!.value as ProjectRole,
      });
      dirty = true;
      adding = false;
      paint();
      host.querySelector<HTMLElement>("#mem-save")?.focus();
    });
    host.querySelector("#mem-save")?.addEventListener("click", async () => {
      if (!members.some((m) => m.role === "owner")) {
        toast(t("proj.members.needOwner"), { kind: "warn" });
        return;
      }
      const panel = host.querySelector<HTMLFieldSetElement>(".mem")!;
      if (panel.disabled) return;
      panel.disabled = true;
      try {
        members = await api.putProjectMembers(ctx.id, members);
        dirty = false;
        toast(t("proj.members.saved"), { kind: "success" });
        paint();
      } catch (e) {
        toastError(e);
      } finally {
        panel.disabled = false;
      }
    });
  };

  host.innerHTML = `<p class="muted" data-delayed-loading>${t("common.loading")}</p>`;
  Promise.all([api.projectMembers(ctx.id), ctx.isOwner ? api.projectCandidates(ctx.id).catch((error) => {
    candidatesError = error instanceof Error ? error.message : String(error);
    return [];
  }) : Promise.resolve([])])
    .then(([m, c]) => {
      members = m;
      cands = c;
      paint();
    })
    .catch((e) => {
      host.innerHTML = `<p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>`;
    });
}
