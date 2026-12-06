// Administration → Benutzer & Gruppen: Explorer-Listen mit Aktionsmenü, Anlegen und Bearbeiten in Dialogen.
// Die Rechte-Regeln entsprechen der bisherigen Tabelle (Server-Konto, Rechte aus der Anmeldung, Systemgruppe).
import { api, type AdminGroup, type AdminUser } from "./api";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { icon } from "./icons";
import { t } from "./i18n";
import { confirmDialog, promptDialog, toast, toastError } from "./notify";
import { creationChoice } from "./ui";

type RightKey =
  | "is_player" | "is_hq" | "is_builder_viewer" | "is_zeus" | "is_mission_builder"
  | "can_create_plans" | "is_technician" | "can_manage_maps";
// Fachliche Rollen zuerst (Spieler, HQ, Missionsbau, Zeus, Missionsplanung), danach die Alt-Rechte.
// is_mission_builder bleibt die Datenbank-Spalte der Rolle „Missionsplanung“.
const RIGHTS: { key: RightKey; label: string; tip: string }[] = [
  { key: "is_player", label: "admin.player", tip: "tip.admin.player" },
  { key: "is_hq", label: "admin.hq", tip: "tip.admin.hq" },
  { key: "is_builder_viewer", label: "admin.builderViewer", tip: "tip.admin.builderViewer" },
  { key: "is_zeus", label: "admin.zeus", tip: "tip.admin.zeus" },
  { key: "is_mission_builder", label: "admin.missionBuilder", tip: "tip.admin.mb" },
  { key: "can_create_plans", label: "admin.canCreatePlans", tip: "tip.admin.ccp" },
  { key: "is_technician", label: "admin.technician", tip: "tip.admin.technician" },
  { key: "can_manage_maps", label: "admin.mapManager", tip: "tip.admin.mapManager" },
];

export interface UsersContext {
  staff: boolean;
  canGrant: boolean;
}

/** Kurzfassung der Rechte für die Zeile. */
function rightsSummary(o: Partial<Record<RightKey, boolean | undefined>>): string {
  const badges = RIGHTS.filter((r) => o[r.key])
    .map((r) => `<span class="badge">${esc(t(r.label))}</span>`).join("");
  return `<span class="admin-row-badges">${badges}</span>`;
}

function protectedLock(hint: string): string {
  return `<span class="admin-row-lock" role="img" aria-label="${esc(hint)}" title="${esc(hint)}">${icon("lock", 14)}</span>`;
}

/** Dialog im Arbeitsbereich (Palette), Fokus zurück an den Auslöser. */
function adminDialog(labelId: string, title: string, body: string, saveLabel: string, readOnly = false) {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create";
  dialog.setAttribute("aria-labelledby", labelId);
  dialog.innerHTML = `<form class="plan-create-form" novalidate>
      <header class="plan-create-head"><h2 id="${labelId}">${esc(title)}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body project-create-fields">${body}
        <p class="create-msg" data-msg role="status"></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${readOnly ? t("common.close") : t("common.cancel")}</button>
        ${readOnly ? "" : `<button class="primary" type="submit" data-save>${saveLabel}</button>`}
      </footer>
    </form>`;
  (document.querySelector(".workspace-shell") ?? document.body).append(dialog);
  const form = dialog.querySelector("form")!;
  const msg = dialog.querySelector<HTMLElement>("[data-msg]")!;
  const save = dialog.querySelector<HTMLButtonElement>("[data-save]");
  const closers = dialog.querySelectorAll<HTMLButtonElement>("[data-close]");
  let done: (() => void) | null = null;
  closers.forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (e) => { if (save?.disabled) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (done) done();
    else if (opener?.isConnected) opener.focus();
  });
  /** Speichern: work() ausführen, bei Erfolg schließen und danach onDone. */
  const onSubmit = (work: () => Promise<unknown> | false, onDone: () => void) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!save || save.disabled) return;
      msg.textContent = "";
      save.disabled = true;
      closers.forEach((b) => (b.disabled = true));
      try {
        const p = work();
        if (p === false) return;
        await p;
        done = onDone;
        dialog.close();
      } catch (err) {
        msg.textContent = err instanceof Error ? err.message : String(err);
      } finally {
        save.disabled = false;
        closers.forEach((b) => (b.disabled = false));
      }
    });
  };
  const invalid = (input: HTMLInputElement, text: string) => {
    msg.textContent = text;
    input.classList.add("invalid");
    input.setAttribute("aria-invalid", "true");
    input.focus();
    input.addEventListener("input", () => {
      input.classList.remove("invalid");
      input.removeAttribute("aria-invalid");
      msg.textContent = "";
    }, { once: true });
    return false as const;
  };
  return { dialog, form, onSubmit, invalid, show: () => dialog.showModal() };
}

function rightsFieldset(prefix: string, values: Partial<Record<RightKey, boolean | undefined>>, disabled: (k: RightKey) => boolean, managed?: Set<string>): string {
  return `<fieldset class="plan-create-grant admin-rights">
      <legend>${t("admin.rights")}</legend>
      <div class="plan-create-flags">${RIGHTS.map((r) => {
        const lock = managed?.has(r.key);
        return `<label title="${t(lock ? "tip.admin.managed" : r.tip)}"><input type="checkbox" name="${prefix}-${r.key}" data-right="${r.key}"
          ${values[r.key] ? "checked" : ""} ${lock || disabled(r.key) ? "disabled" : ""} />${t(r.label)}${lock ? ` <span class="badge">${t("admin.managed")}</span>` : ""}</label>`;
      }).join("")}</div>
      ${managed?.size ? `<p class="muted admin-hint">${t("admin.managedHint")}</p>` : ""}
    </fieldset>`;
}

const readRights = (root: HTMLElement): Record<RightKey, boolean> =>
  Object.fromEntries(RIGHTS.map((r) => [r.key, !!root.querySelector<HTMLInputElement>(`[data-right="${r.key}"]`)?.checked])) as Record<RightKey, boolean>;

// ─── Seite ───────────────────────────────────────────────────────────────

const USERS_TAB_KEY = "sidc_admin_users_tab";

export function usersPageHtml(ctx: UsersContext): string {
  return `<main class="plan-workspace admin-workspace" aria-labelledby="adminTitle">
      <header class="plan-workspace-heading">
        <h1 id="adminTitle" tabindex="-1">${t("common.overview")}</h1>
      </header>
      <div class="proj-load-state" id="au-load">
        <p class="plan-workspace-notice muted" role="status" data-delayed-loading>${t("common.loading")}</p>
        <p class="plan-workspace-notice error" role="alert" hidden>${t("admin.usersLoadFailed")}</p>
        <button type="button" hidden>${t("plans.wizardRetry")}</button>
      </div>
      <div class="admin-lists" id="au-lists" hidden>
        <div class="proj-tabs admin-tabs" role="tablist" aria-label="${t("admin.usersGroups")}">
          <button type="button" class="proj-tab active" role="tab" id="au-tab-users" aria-controls="au-panel-users" aria-selected="true">${icon("users", 16)} ${t("admin.tabUsers")}</button>
          <button type="button" class="proj-tab" role="tab" id="au-tab-groups" aria-controls="au-panel-groups" aria-selected="false" tabindex="-1">${icon("groups", 16)} ${t("admin.groups")}</button>
        </div>
        <section role="tabpanel" id="au-panel-users" aria-labelledby="au-tab-users">
          <div class="admin-section-head">
            <h2 class="visually-hidden" id="au-users-h">${t("admin.users")}</h2>
            <p class="muted admin-section-note">${t("admin.users")}</p>
            ${ctx.canGrant ? `<button type="button" class="primary" id="nu-open" aria-haspopup="dialog">${icon("plus", 16)} ${t("admin.newUser")}</button>` : ""}
          </div>
          <div class="plan-tree workspace-explorer admin-list" id="au-users"></div>
        </section>
        <section role="tabpanel" id="au-panel-groups" aria-labelledby="au-tab-groups" hidden>
          <div class="admin-section-head">
            <h2 class="visually-hidden" id="au-groups-h">${t("admin.groups")}</h2>
            <p class="muted admin-section-note">${t("admin.groupsHint")}</p>
            <button type="button" class="primary" id="ng-open" aria-haspopup="dialog">${icon("plus", 16)} ${t("admin.newGroup")}</button>
          </div>
          <div class="plan-tree workspace-explorer admin-list" id="au-groups"></div>
        </section>
      </div>
    </main>`;
}

export async function mountUsersPage(app: HTMLElement, ctx: UsersContext): Promise<void> {
  const $ = <T extends HTMLElement>(s: string) => app.querySelector<T>(s)!;
  const lists = $("#au-lists");
  const loadState = $("#au-load");
  const [loading, loadError] = loadState.querySelectorAll<HTMLElement>("p");
  const retry = loadState.querySelector("button")!;
  // Reiter Benutzer / Gruppen (letzter Reiter bleibt pro Browser gemerkt)
  const tabs = [...app.querySelectorAll<HTMLButtonElement>(".admin-tabs [role=tab]")];
  const selectTab = (tab: HTMLButtonElement, focus = false) => {
    for (const b of tabs) {
      const on = b === tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      app.querySelector<HTMLElement>(`#${b.getAttribute("aria-controls")}`)!.hidden = !on;
    }
    if (focus) tab.focus();
    try {
      localStorage.setItem(USERS_TAB_KEY, tab.id);
    } catch {
      /* ignore */
    }
  };
  tabs.forEach((b, i) => {
    b.addEventListener("click", () => selectTab(b));
    b.addEventListener("keydown", (e) => {
      const j = ["ArrowRight", "ArrowLeft"].includes(e.key) ? (i + 1) % 2 : e.key === "Home" ? 0 : e.key === "End" ? 1 : -1;
      if (j < 0) return;
      e.preventDefault();
      selectTab(tabs[j], true);
    });
  });
  try {
    const saved = tabs.find((b) => b.id === localStorage.getItem(USERS_TAB_KEY));
    if (saved) selectTab(saved);
  } catch {
    /* ignore */
  }
  let users: AdminUser[] = [];
  let groups: AdminGroup[] = [];
  let discordIds: Record<string, string> = {};
  let oidcOn = false;

  /** Listen neu laden und danach den Fokus auf die Aktionen der Zeile `name` setzen (falls noch vorhanden). */
  const refresh = async (name?: string) => {
    await load();
    const label = name ? `${t("common.actions")} · ${name}` : "";
    const trigger = [...lists.querySelectorAll<HTMLButtonElement>(".tree-more")].find((b) => b.getAttribute("aria-label") === label);
    (trigger ?? $<HTMLElement>("#adminTitle")).focus();
  };
  const guard = async (fn: () => Promise<unknown>, done: string, focusName?: string) => {
    try {
      await fn();
      toast(done, { kind: "success" });
      await refresh(focusName);
    } catch (e) {
      toastError(e);
    }
  };

  const paint = () => {
    const uHost = $("#au-users");
    uHost.replaceChildren();
    const memberships = new Map<string, string[]>();
    for (const group of groups) {
      if (group.is_system) continue;
      for (const userId of group.member_ids) {
        const memberGroups = memberships.get(userId) ?? [];
        memberGroups.push(group.name);
        memberships.set(userId, memberGroups);
      }
    }
    for (const u of users) uHost.append(userRow(u, memberships.get(u.id) ?? []));
    const gHost = $("#au-groups");
    gHost.replaceChildren();
    if (!groups.length) gHost.innerHTML = `<div class="tree-empty">${t("admin.noGroups")}</div>`;
    for (const g of groups) gHost.append(groupRow(g));
  };

  // ── Benutzer ──
  const userRow = (u: AdminUser, memberships: string[]): HTMLElement => {
    const hasOidc = u.has_oidc ?? !u.is_local;
    const row = document.createElement("div");
    row.className = "tree-row tree-leaf";
    const statuses = [
      hasOidc ? `<span class="badge" title="${t("tip.admin.oidc")}">OIDC</span>` : "",
      u.is_active ? "" : `<span class="badge badge-error">${t("admin.inactive")}</span>`,
      discordIds[u.id] ? `<span class="badge" title="${esc(t("tip.admin.discordOn").replace("{id}", discordIds[u.id]))}">Discord</span>` : "",
    ].join("");
    row.innerHTML = `<span class="tree-leaf-icon" aria-hidden="true">${icon("users", 16)}</span>
      <span class="tree-leaf-label">
        <span class="admin-identity"><span class="tree-name">${esc(u.username)}</span>
          ${u.protected ? protectedLock(t("admin.protectedHint")) : ""}
          ${u.display_name && u.display_name !== u.username ? `<span class="tree-map">${esc(u.display_name)}</span>` : ""}
          ${statuses}
        </span>
        ${u.managed_fields?.includes("role")
          ? `<span class="badge" title="${t("tip.admin.managed")}">${esc(u.role)} · ${t("admin.managed")}</span>`
          : `<span class="badge" title="${t("tip.admin.role")}">${esc(u.role)}</span>`}
        ${memberships.length ? `<span class="admin-row-badges admin-memberships" role="group" aria-label="${esc(t("admin.groups"))}">
          ${memberships.map((name) => `<span class="badge">${icon("groups", 12)}<span>${esc(name)}</span></span>`).join("")}
        </span>` : ""}
        ${rightsSummary(u)}
      </span>`;
    const canReset = u.is_local && !u.protected;
    const canLink = oidcOn && !hasOidc && !u.is_bootstrap && !u.protected;
    const dcTip = discordIds[u.id] ? t("tip.admin.discordOn").replace("{id}", () => discordIds[u.id]) : t("tip.admin.discordOff");
    rowActions(row, u.username,
      action(t("admin.editUser"), "edit", "data-edit") +
      action(t("admin.discordShort"), "link", `data-dc title="${esc(dcTip)}"`) +
      (canReset ? action(t("admin.resetPassword"), "lock", `data-reset title="${t("tip.admin.pwReset")}"`) : "") +
      (canLink ? action(t("admin.oidcLinkLong"), "link", `data-oidclink title="${t("tip.admin.oidcLink")}"`) : "") +
      (u.protected ? "" : action(t("common.delete"), "trash", "data-del", true)));
    row.querySelector("[data-edit]")!.addEventListener("click", () => editUser(u));
    row.querySelector("[data-dc]")!.addEventListener("click", async () => {
      const cur = discordIds[u.id] ?? "";
      const v = await promptDialog(t("admin.discordId"), { value: cur });
      if (v === null) return;
      const clean = v.trim();
      if (!clean && cur) void guard(() => api.bridgeAdminClearIdentity(u.id), t("admin.saved"), u.username);
      else if (clean && clean !== cur) void guard(() => api.bridgeAdminSetIdentity(u.id, clean), t("admin.saved"), u.username);
    });
    row.querySelector("[data-reset]")?.addEventListener("click", async () => {
      const pw = await promptDialog(t("admin.newPassword"));
      if (pw) void guard(() => api.patchUser(u.id, { password: pw }), t("admin.passwordSet"), u.username);
    });
    row.querySelector("[data-oidclink]")?.addEventListener("click", async () => {
      // AUTH-R-014: Einmal-Link erzeugen; die Person öffnet ihn und meldet sich über den Anmeldedienst an.
      try {
        const link = await api.adminOidcLink(u.id);
        await promptDialog(t("admin.oidcLinkDialog"), { value: location.origin + link.path });
      } catch (e) {
        toastError(e);
      }
    });
    row.querySelector("[data-del]")?.addEventListener("click", async () => {
      if (await confirmDialog(t("admin.confirmDeleteUser"), { danger: true, trash: true, okLabel: t("common.delete") }))
        void guard(() => api.deleteUser(u.id), t("admin.deleted").replace("{name}", () => u.username));
    });
    return row;
  };

  const editUser = (u: AdminUser) => {
    const managed = new Set(u.managed_fields ?? []);
    const rlock = !!u.protected || !ctx.canGrant;
    const editable = ctx.canGrant && !u.protected;
    const d = adminDialog("eu-title", t("admin.editUser"), `
      <div class="admin-user-fields">
        <div class="field admin-login-name" title="${esc(t("admin.loginNameFixed"))}">
          <label for="eu-login">${t("admin.loginName")}</label>
          <input id="eu-login" value="${esc(u.username)}" disabled />
        </div>
        <div class="field"><label for="eu-name">${t("settings.displayName")}</label>
          <input id="eu-name" maxlength="64" autocomplete="off" ${editable ? "" : "readonly"} /></div>
      </div>
      ${u.protected ? `<div class="admin-account-note">
        <span class="admin-row-lock">${icon("lock", 15)}</span>
        <div><strong>${t("admin.protected")}</strong><p class="muted">${t("admin.protectedHint")}</p></div>
      </div>` : ""}
      <label class="admin-check" title="${t("tip.admin.active")}"><input type="checkbox" class="sw" role="switch" id="eu-active" ${u.is_active ? "checked" : ""} ${editable ? "" : "disabled"} /> ${t("admin.activeLong")}</label>
      ${rightsFieldset("eu", u, () => rlock, managed)}`, t("common.save"), !editable && rlock);
    d.dialog.querySelector<HTMLInputElement>("#eu-name")!.value = u.display_name ?? "";
    d.onSubmit(() => {
      const r = readRights(d.dialog);
      const body: Parameters<typeof api.patchUser>[1] = {};
      const name = d.dialog.querySelector<HTMLInputElement>("#eu-name")!.value.trim();
      if (name !== (u.display_name ?? "")) body.display_name = name;
      const active = d.dialog.querySelector<HTMLInputElement>("#eu-active")!.checked;
      if (active !== u.is_active) body.is_active = active;
      for (const k of RIGHTS.map((x) => x.key)) if (!managed.has(k) && !rlock && r[k] !== !!u[k]) body[k] = r[k];
      return Object.keys(body).length ? api.patchUser(u.id, body) : Promise.resolve();
    }, () => { toast(t("admin.saved"), { kind: "success" }); void refresh(u.username); });
    d.show();
    d.dialog.querySelector<HTMLElement>(editable ? "#eu-name" : "[data-close]")?.focus();
  };

  const newUser = () => {
    const d = adminDialog("nu-title", t("admin.newUser"), `
      <div class="field"><label for="nu-name">${t("auth.username")}</label>
        <input id="nu-name" autocomplete="off" aria-required="true" /></div>
      <div class="field"><label for="nu-pw">${t("auth.password")}</label>
        <input id="nu-pw" type="password" autocomplete="new-password" aria-required="true" aria-describedby="nu-pw-hint" />
        <small class="muted" id="nu-pw-hint">${t("admin.pwHint")}</small></div>
      <fieldset class="plan-create-options">
        <legend title="${t("tip.admin.role")}">${t("admin.role")}</legend>
        <div class="plan-create-roles">${["user", "admin"].map((r, i) => creationChoice("nu-role", r, r, i === 0)).join("")}</div>
      </fieldset>
      ${rightsFieldset("nu", { is_player: true }, () => false)}`, `${icon("plus", 14)} ${t("common.create")}`);
    // Admin-Konten starten ohne fachliche Rolle (Admin ≠ Spieler); normale Konten als Spieler
    const playerBox = d.dialog.querySelector<HTMLInputElement>('[data-right="is_player"]');
    d.dialog.querySelectorAll<HTMLInputElement>('input[name="nu-role"]').forEach((r) =>
      r.addEventListener("change", () => { if (playerBox && r.checked) playerBox.checked = r.value !== "admin"; }));
    const name = d.dialog.querySelector<HTMLInputElement>("#nu-name")!;
    const pw = d.dialog.querySelector<HTMLInputElement>("#nu-pw")!;
    d.onSubmit(() => {
      if (!name.value.trim()) return d.invalid(name, t("admin.needUsername"));
      if (pw.value.length < 12) return d.invalid(pw, t("admin.pwHint"));
      return api.createUser({
        username: name.value.trim(),
        password: pw.value,
        role: new FormData(d.form).get("nu-role")?.toString() || "user",
        ...readRights(d.dialog),
      });
    }, () => { toast(t("admin.userCreated").replace("{name}", () => name.value.trim()), { kind: "success" }); void refresh(name.value.trim()); });
    d.show();
    name.focus();
  };

  // ── Gruppen ──
  const groupRow = (g: AdminGroup): HTMLElement => {
    const sys = !!g.is_system;
    const hasRights = RIGHTS.some((r) => !!g[r.key]);
    const membersLocked = sys || !ctx.staff || (hasRights && !ctx.canGrant);
    const canDelete = !sys && ctx.staff && !(hasRights && !ctx.canGrant);
    const row = document.createElement("div");
    row.className = "tree-row tree-leaf";
    const membership = sys ? t("admin.allUsers") : (g.member_ids.length === 1
      ? t("admin.memberOne") : t("admin.memberCount").replace("{n}", String(g.member_ids.length)));
    row.innerHTML = `<span class="tree-leaf-icon" aria-hidden="true">${icon("groups", 16)}</span>
      <span class="tree-leaf-label">
        <span class="admin-identity"><span class="tree-name">${esc(g.name)}</span>
          ${sys ? protectedLock(t("admin.publicHint")) : ""}
        </span>
        <span class="tree-map">${membership}</span>
        ${rightsSummary(g)}
      </span>`;
    rowActions(row, g.name,
      action(t("admin.editGroup"), "edit", "data-edit") +
      (sys ? "" : action(t("admin.editMembers"), "users", "data-members")) +
      (canDelete ? action(t("common.delete"), "trash", "data-delg", true) : ""));
    row.querySelector("[data-edit]")!.addEventListener("click", () => editGroup(g));
    row.querySelector("[data-members]")?.addEventListener("click", () => editMembers(g, membersLocked));
    row.querySelector("[data-delg]")?.addEventListener("click", async () => {
      if (await confirmDialog(t("admin.confirmDeleteGroup"), { danger: true, trash: true, okLabel: t("common.delete") }))
        void guard(() => api.deleteGroup(g.id), t("admin.deleted").replace("{name}", () => g.name));
    });
    return row;
  };

  const editGroup = (g: AdminGroup) => {
    const locked = !!g.is_system || !ctx.canGrant;
    const d = adminDialog("eg-title", `${t("admin.editGroup")}: ${g.name}`, `
      ${g.is_system ? `<p class="muted admin-hint">${icon("lock", 12)} ${t("admin.publicHint")}</p>` : ""}
      <div class="field"><label for="eg-name">${t("admin.groupName")}</label>
        <input id="eg-name" autocomplete="off" aria-required="true" ${g.is_system || !ctx.staff ? "disabled" : ""} /></div>
      ${rightsFieldset("eg", g, () => locked)}`, t("common.save"), !!g.is_system);
    const name = d.dialog.querySelector<HTMLInputElement>("#eg-name")!;
    name.value = g.name;
    d.onSubmit(() => {
      if (!name.value.trim()) return d.invalid(name, t("admin.needGroupName"));
      const r = locked ? Object.fromEntries(RIGHTS.map((x) => [x.key, !!g[x.key]])) as Record<RightKey, boolean> : readRights(d.dialog);
      return api.patchGroup(g.id, { name: name.value.trim(), ...r });
    }, () => { toast(t("admin.saved"), { kind: "success" }); void refresh(name.value.trim()); });
    d.show();
    name.focus();
  };

  const editMembers = (g: AdminGroup, locked: boolean) => {
    const d = adminDialog("em-title", `${t("admin.editMembers")}: ${g.name}`, `
      ${locked ? `<p class="muted admin-hint">${t("admin.membersLocked")}</p>` : ""}
      <fieldset class="plan-create-options">
        <legend>${t("admin.members")}</legend>
        <div class="plan-create-list">${users.map((u) => `<label class="plan-create-choice">
          <input type="checkbox" data-member="${esc(u.id)}" ${g.member_ids.includes(u.id) ? "checked" : ""} ${locked ? "disabled" : ""} />
          <span>${esc(u.username)}${u.display_name ? ` <span class="muted">· ${esc(u.display_name)}</span>` : ""}</span></label>`).join("")}</div>
      </fieldset>`, t("common.save"), locked);
    d.onSubmit(() => {
      const ids = [...d.dialog.querySelectorAll<HTMLInputElement>("[data-member]:checked")].map((x) => x.dataset.member!);
      return api.setGroupMembers(g.id, ids);
    }, () => { toast(t("admin.saved"), { kind: "success" }); void refresh(g.name); });
    d.show();
    d.dialog.querySelector<HTMLElement>("[data-member], [data-close]")?.focus();
  };

  const newGroup = () => {
    const d = adminDialog("ng-title", t("admin.newGroup"), `
      <div class="field"><label for="ng-name">${t("admin.groupName")}</label>
        <input id="ng-name" autocomplete="off" aria-required="true" /></div>
      ${rightsFieldset("ng", {}, () => !ctx.canGrant)}`, `${icon("plus", 14)} ${t("common.create")}`);
    const name = d.dialog.querySelector<HTMLInputElement>("#ng-name")!;
    d.onSubmit(() => {
      if (!name.value.trim()) return d.invalid(name, t("admin.needGroupName"));
      return api.createGroup({ name: name.value.trim(), ...readRights(d.dialog) });
    }, () => { toast(t("admin.groupCreated").replace("{name}", () => name.value.trim()), { kind: "success" }); void refresh(name.value.trim()); });
    d.show();
    name.focus();
  };

  app.querySelector("#nu-open")?.addEventListener("click", newUser);
  $("#ng-open").addEventListener("click", newGroup);

  const load = async () => {
    const returnFocus = document.activeElement === retry;
    retry.disabled = true;
    try {
      const [u, g, dc, oidc] = await Promise.all([
        api.adminUsers(),
        api.adminGroups(),
        api.bridgeAdminIdentities().catch(() => ({}) as Record<string, string>),
        api.oidcEnabled().catch(() => ({ enabled: false })),
      ]);
      if (!lists.isConnected) return;
      users = u;
      groups = g;
      discordIds = dc;
      oidcOn = oidc.enabled;
      paint();
      loadState.hidden = true;
      lists.hidden = false;
    } catch {
      if (!lists.isConnected) return;
      loading.hidden = true;
      loadError.hidden = false;
      retry.hidden = false;
      if (returnFocus) retry.focus();
    } finally {
      retry.disabled = false;
    }
  };
  retry.addEventListener("click", () => void load());
  await load();
}
