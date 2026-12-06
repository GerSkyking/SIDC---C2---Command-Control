// Administration → Benutzer & Gruppen: Explorer-Listen mit Aktionsmenü, Anlegen und Bearbeiten in Dialogen.
// Die Rechte-Regeln entsprechen der bisherigen Tabelle (Server-Konto, Rechte aus der Anmeldung, Systemgruppe).
import { api, type AdminGroup, type AdminUser, type PermissionCatalog } from "./api";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { icon } from "./icons";
import { t, tDe } from "./i18n";
import { confirmDialog, promptDialog, toast, toastError } from "./notify";
import { creationChoice } from "./ui";

// Rechte hängen an Gruppen. Vordefinierte Gruppen (system_key) sind die Rollen; eigene Gruppen können Rollen
// verschachteln und zusätzliche Rechte tragen. Altfeld je Rolle: nur für die vom Anmeldedienst verwalteten Felder.
const ROLE_FLAG: Record<string, string> = {
  player: "is_player", hq: "is_hq", builder_viewer: "is_builder_viewer", zeus: "is_zeus",
  planner: "is_mission_builder", technician: "is_technician",
};
// Einzelrechte direkt am Konto (kein Gruppen-, sondern ein Rechte-Häkchen)
const SOLO: { flag: "can_create_plans" | "can_manage_maps"; perm: string; label: string }[] = [
  { flag: "can_create_plans", perm: "plans.create", label: "admin.canCreatePlans" },
  { flag: "can_manage_maps", perm: "maps.manage", label: "admin.mapManager" },
];

/** Anzeigename einer Gruppe: vordefinierte Gruppen in der Sprache der Oberfläche (gespeichert ist deutsch). */
const gName = (g: AdminGroup): string => (g.system_key && tDe(`role.${g.system_key}.name`) ? t(`role.${g.system_key}.name`) : g.name);
/** Beschreibung: unveränderter Standardtext wird übersetzt, eigene Texte bleiben. */
const gDesc = (g: AdminGroup): string => {
  const k = g.system_key ? `role.${g.system_key}.desc` : "";
  return k && (!g.description || g.description === tDe(k)) ? t(k) : g.description ?? "";
};
const permLabel = (p: { key: string; label: string }): string => (tDe(`perm.${p.key}`) ? t(`perm.${p.key}`) : p.label);
const AREA: Record<string, string> = { player_phase: "player", builder_phase: "builder", zeus_phase: "zeus", sharing: "sharing",
  projects: "areas", orbat: "areas", opord: "areas", plans: "plans", maps: "plans", admin: "admin" };
const areaLabel = (p: { key: string; area: string }): string => {
  const k = `perm.area.${AREA[p.key.split(".")[0]] ?? ""}`;
  return tDe(k) ? t(k) : p.area;
};

/** Kurztext zu einem Rechte-Schlüssel („Spielerphasen: Bearbeiten“), z. B. für die Plan-Freigabe. */
export const permText = (key: string): string => {
  const area = AREA[key.split(".")[0]] ?? "";
  const a = tDe(`perm.area.${area}`) ? t(`perm.area.${area}`) : "";
  const l = tDe(`perm.${key}`) ? t(`perm.${key}`) : key;
  return a ? `${a}: ${l}` : l;
};

export interface UsersContext {
  staff: boolean;
  canGrant: boolean;
  selfId?: string;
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

/** Auswahl der Gruppen/Rollen eines Kontos; darunter die daraus folgenden Rechte. */
function groupsFieldset(groups: AdminGroup[], selected: Set<string>, lockedKeys: Set<string>, disabled: boolean,
  solo: { can_create_plans?: boolean; can_manage_maps?: boolean } = {}, soloLocked: Set<string> = new Set()): string {
  const roles = groups.filter((g) => g.system_key);
  const own = groups.filter((g) => !g.system_key && !g.is_system);
  const box = (g: AdminGroup) => {
    const lock = !!g.system_key && lockedKeys.has(g.system_key);
    const tip = lock ? t("tip.admin.managed") : gDesc(g);
    return `<label title="${esc(tip)}"><input type="checkbox" data-grp="${esc(g.id)}" ${selected.has(g.id) ? "checked" : ""}
      ${disabled || lock ? "disabled" : ""} />${esc(gName(g))}${lock ? ` <span class="badge">${t("admin.managed")}</span>` : ""}</label>`;
  };
  return `<fieldset class="plan-create-grant admin-rights">
      <legend>${t("admin.rolesTitle")}</legend>
      <div class="plan-create-flags">${roles.map(box).join("")}</div>
      ${lockedKeys.size ? `<p class="muted admin-hint">${t("admin.managedHint")}</p>` : ""}
    </fieldset>
    ${own.length ? `<fieldset class="plan-create-grant admin-rights">
      <legend>${t("admin.ownGroupsTitle")}</legend>
      <div class="plan-create-flags">${own.map(box).join("")}</div>
    </fieldset>` : ""}
    <fieldset class="plan-create-grant admin-rights">
      <legend>${t("admin.singleRights")}</legend>
      <div class="plan-create-flags">${SOLO.map((r) => {
        const lock = soloLocked.has(r.flag);
        return `<label title="${t(lock ? "tip.admin.managed" : "admin.singleRightsHint")}"><input type="checkbox" data-solo="${r.perm}" data-flag="${r.flag}"
          ${solo[r.flag] ? "checked" : ""} ${disabled || lock ? "disabled" : ""} />${t(r.label)}${lock ? ` <span class="badge">${t("admin.managed")}</span>` : ""}</label>`;
      }).join("")}</div>
    </fieldset>
    <div class="admin-effective" data-eff aria-live="polite"></div>`;
}

const effectiveHtml = (perms: Set<string>, cat: PermissionCatalog | null): string => {
  const labels = (cat?.permissions ?? []).filter((p) => perms.has(p.key))
    .map((p) => `<span class="badge" title="${esc(areaLabel(p))}">${esc(areaLabel(p))}: ${esc(permLabel(p))}</span>`).join("");
  return `<p class="muted admin-hint">${t("admin.effectiveRights")}</p>
    <span class="admin-row-badges">${labels || `<span class="muted">${t("admin.noRights")}</span>`}</span>`;
};

function wireEffective(root: HTMLElement, groups: AdminGroup[], cat: PermissionCatalog | null): void {
  const paintEff = () => {
    const perms = new Set<string>();
    root.querySelectorAll<HTMLInputElement>("[data-grp]:checked").forEach((c) => {
      groups.find((g) => g.id === c.dataset.grp)?.effective_permissions?.forEach((p) => perms.add(p));
    });
    root.querySelectorAll<HTMLInputElement>("[data-solo]:checked").forEach((c) => perms.add(c.dataset.solo!));
    // Warnung: „Spieler“ gibt Spielerphasen bearbeiten. Rollen, die sie bewusst nur lesen (Missionsbau, Zeus), verlieren das sonst.
    const checked = [...root.querySelectorAll<HTMLInputElement>("[data-grp]:checked")]
      .map((c) => groups.find((g) => g.id === c.dataset.grp)).filter((g): g is AdminGroup => !!g);
    const readOnlyRole = checked.some((g) => g.system_key !== "player" && !g.effective_permissions?.includes("player_phase.edit")
      && !!g.effective_permissions?.some((p) => p === "builder_phase.edit" || p === "zeus_phase.view"));
    const warn = readOnlyRole && checked.some((g) => g.system_key === "player")
      ? `<p class="error admin-hint" role="alert">${t("admin.playerOverrides")}</p>` : "";
    root.querySelector<HTMLElement>("[data-eff]")!.innerHTML = warn + effectiveHtml(perms, cat);
  };
  root.querySelectorAll("[data-grp], [data-solo]").forEach((c) => c.addEventListener("change", paintEff));
  paintEff();
}

const selectedGroups = (root: HTMLElement): string[] =>
  [...root.querySelectorAll<HTMLInputElement>("[data-grp]:checked")].map((c) => c.dataset.grp!);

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
          <div class="admin-filter"><input type="search" id="au-users-q" placeholder="${esc(t("admin.filterUsers"))}" aria-label="${esc(t("admin.filterUsers"))}" autocomplete="off" /></div>
          <div class="plan-tree workspace-explorer admin-list" id="au-users"></div>
        </section>
        <section role="tabpanel" id="au-panel-groups" aria-labelledby="au-tab-groups" hidden>
          <div class="admin-section-head">
            <h2 class="visually-hidden" id="au-groups-h">${t("admin.groups")}</h2>
            <p class="muted admin-section-note">${t("admin.groupsHint")}</p>
            <button type="button" class="primary" id="ng-open" aria-haspopup="dialog">${icon("plus", 16)} ${t("admin.newGroup")}</button>
          </div>
          <div class="admin-filter"><input type="search" id="au-groups-q" placeholder="${esc(t("admin.filterGroups"))}" aria-label="${esc(t("admin.filterGroups"))}" autocomplete="off" /></div>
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
  let cat: PermissionCatalog | null = null;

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
    for (const group of [...groups].sort((x, y) => Number(!!y.system_key) - Number(!!x.system_key))) {
      if (group.is_system) continue;
      for (const userId of group.member_ids) {
        const memberGroups = memberships.get(userId) ?? [];
        memberGroups.push(gName(group));
        memberships.set(userId, memberGroups);
      }
    }
    const norm = (x: string) => x.toLocaleLowerCase();
    const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
    const uq = norm($<HTMLInputElement>("#au-users-q").value.trim());
    const shownUsers = [...users].sort((a, b) => cmp(a.username, b.username)).filter((u) =>
      !uq || [u.username, u.display_name ?? ""].some((v) => norm(v).includes(uq)));
    if (!shownUsers.length) uHost.innerHTML = `<div class="tree-empty">${t("admin.noMatches")}</div>`;
    for (const u of shownUsers) uHost.append(userRow(u, memberships.get(u.id) ?? []));
    const gHost = $("#au-groups");
    gHost.replaceChildren();
    const order = Object.keys(cat?.defaults ?? {});
    const rank = (g: AdminGroup) => (g.system_key ? order.indexOf(g.system_key) : 999);
    const gq = norm($<HTMLInputElement>("#au-groups-q").value.trim());
    const match = (g: AdminGroup) => !gq || [g.name, gName(g), gDesc(g)].some((v) => norm(v).includes(gq));
    const sysGroups = groups.filter((g) => (g.system_key || g.is_system) && match(g)).sort((a, b) => rank(a) - rank(b));
    const ownGroups = groups.filter((g) => !g.system_key && !g.is_system && match(g)).sort((a, b) => cmp(gName(a), gName(b)));
    const head = (key: string) => { const h = document.createElement("h3"); h.className = "admin-subhead"; h.textContent = t(key); return h; };
    if (sysGroups.length) gHost.append(head("admin.systemGroups"));
    for (const g of sysGroups) gHost.append(groupRow(g));
    gHost.append(head("admin.ownGroupsTitle"));
    if (!ownGroups.length) gHost.insertAdjacentHTML("beforeend", `<div class="tree-empty">${t(gq ? "admin.noMatches" : "admin.noGroups")}</div>`);
    for (const g of ownGroups) gHost.append(groupRow(g));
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
      </span>`;
    const canView = ctx.canGrant && u.is_active && u.id !== ctx.selfId;
    const canReset = u.is_local && !u.protected;
    const canLink = oidcOn && !hasOidc && !u.is_bootstrap && !u.protected;
    const dcTip = discordIds[u.id] ? t("tip.admin.discordOn").replace("{id}", () => discordIds[u.id]) : t("tip.admin.discordOff");
    rowActions(row, u.username,
      action(t("admin.editUser"), "edit", "data-edit") +
      (canView ? action(t("imp.viewAs"), "eye", `data-impersonate title="${esc(t("imp.viewAsTip"))}"`) : "") +
      action(t("admin.discordShort"), "link", `data-dc title="${esc(dcTip)}"`) +
      (canReset ? action(t("admin.resetPassword"), "lock", `data-reset title="${t("tip.admin.pwReset")}"`) : "") +
      (canLink ? action(t("admin.oidcLinkLong"), "link", `data-oidclink title="${t("tip.admin.oidcLink")}"`) : "") +
      (u.protected ? "" : action(t("common.delete"), "trash", "data-del", true)));
    row.querySelector("[data-edit]")!.addEventListener("click", () => editUser(u));
    row.querySelector("[data-impersonate]")?.addEventListener("click", async () => {
      if (!(await confirmDialog(t("imp.confirm").replace("{name}", () => u.username), { okLabel: t("imp.viewAs") }))) return;
      try {
        await api.impersonate(u.id);
        location.hash = "#/";
        location.reload();
      } catch (e) {
        toastError(e);
      }
    });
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
    const lockedKeys = new Set(Object.entries(ROLE_FLAG).filter(([, f]) => managed.has(f)).map(([k]) => k));
    const soloLocked = new Set(SOLO.filter((r) => managed.has(r.flag)).map((r) => r.flag));
    const rlock = !!u.protected || !ctx.canGrant;
    const editable = ctx.canGrant && !u.protected;
    const mine = new Set(groups.filter((g) => !g.is_system && g.member_ids.includes(u.id)).map((g) => g.id));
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
      ${groupsFieldset(groups, mine, lockedKeys, rlock, u, soloLocked)}`, t("common.save"), !editable && rlock);
    d.dialog.querySelector<HTMLInputElement>("#eu-name")!.value = u.display_name ?? "";
    wireEffective(d.dialog, groups, cat);
    d.onSubmit(async () => {
      const body: Parameters<typeof api.patchUser>[1] = {};
      const name = d.dialog.querySelector<HTMLInputElement>("#eu-name")!.value.trim();
      if (name !== (u.display_name ?? "")) body.display_name = name;
      const active = d.dialog.querySelector<HTMLInputElement>("#eu-active")!.checked;
      if (active !== u.is_active) body.is_active = active;
      if (!rlock) for (const r of SOLO) {
        const on = d.dialog.querySelector<HTMLInputElement>(`[data-flag="${r.flag}"]`)!.checked;
        if (!soloLocked.has(r.flag) && on !== !!u[r.flag]) body[r.flag] = on;
      }
      if (Object.keys(body).length) await api.patchUser(u.id, body);
      const now = selectedGroups(d.dialog).sort();
      if (!rlock && now.join() !== [...mine].sort().join()) await api.setUserGroups(u.id, now);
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
      ${groupsFieldset(groups, new Set(groups.filter((g) => g.system_key === "player").map((g) => g.id)), new Set(), !ctx.canGrant)}`,
      `${icon("plus", 14)} ${t("common.create")}`);
    wireEffective(d.dialog, groups, cat);
    // Admin-Konten starten ohne fachliche Rolle (Admin ≠ Spieler); normale Konten als Spieler
    const playerBox = d.dialog.querySelector<HTMLInputElement>(`[data-grp="${groups.find((g) => g.system_key === "player")?.id}"]`);
    d.dialog.querySelectorAll<HTMLInputElement>('input[name="nu-role"]').forEach((r) =>
      r.addEventListener("change", () => {
        if (playerBox && r.checked) { playerBox.checked = r.value !== "admin"; playerBox.dispatchEvent(new Event("change")); }
      }));
    const name = d.dialog.querySelector<HTMLInputElement>("#nu-name")!;
    const pw = d.dialog.querySelector<HTMLInputElement>("#nu-pw")!;
    d.onSubmit(() => {
      if (!name.value.trim()) return d.invalid(name, t("admin.needUsername"));
      if (pw.value.length < 12) return d.invalid(pw, t("admin.pwHint"));
      return api.createUser({
        username: name.value.trim(),
        password: pw.value,
        role: new FormData(d.form).get("nu-role")?.toString() || "user",
        ...(ctx.canGrant ? {
          group_ids: selectedGroups(d.dialog),
          ...Object.fromEntries(SOLO.map((r) => [r.flag, d.dialog.querySelector<HTMLInputElement>(`[data-flag="${r.flag}"]`)!.checked])),
        } : {}),
      });
    }, () => { toast(t("admin.userCreated").replace("{name}", () => name.value.trim()), { kind: "success" }); void refresh(name.value.trim()); });
    d.show();
    name.focus();
  };

  // ── Gruppen ──
  const groupRow = (g: AdminGroup): HTMLElement => {
    const pub = !!g.is_system; // „public“: enthält jeden, ohne Rechte
    const predefined = !!g.system_key;
    const hasRights = predefined || !!g.permissions?.length || !!g.parent_ids?.length;
    const membersLocked = pub || !ctx.staff || (hasRights && !ctx.canGrant);
    const canDelete = !pub && !predefined && ctx.staff && !(hasRights && !ctx.canGrant);
    const row = document.createElement("div");
    row.className = "tree-row tree-leaf";
    const membership = pub ? t("admin.allUsers") : g.system_key === "admin" ? t("admin.adminAccounts") : (g.member_ids.length === 1
      ? t("admin.memberOne") : t("admin.memberCount").replace("{n}", String(g.member_ids.length)));
    const parents = (g.parent_ids ?? []).map((id) => groups.find((x) => x.id === id)).filter((x): x is AdminGroup => !!x);
    const nPerm = g.permissions?.length ?? 0;
    row.innerHTML = `<span class="tree-leaf-icon" aria-hidden="true">${icon("groups", 16)}</span>
      <span class="tree-leaf-label">
        <span class="admin-identity"><span class="tree-name">${esc(gName(g))}</span>
          ${pub ? protectedLock(t("admin.publicHint")) : ""}
          ${predefined ? protectedLock(t("admin.predefinedHint")) : ""}
        </span>
        <span class="tree-map">${membership}${gDesc(g) ? ` · ${esc(gDesc(g))}` : ""}</span>
        ${parents.length || nPerm ? `<span class="admin-row-badges" role="group" aria-label="${esc(t("admin.rights"))}">
          ${parents.map((p) => `<span class="badge" title="${esc(t("admin.nestedGroups"))}">${icon("groups", 12)}<span>${esc(gName(p))}</span></span>`).join("")}
          ${nPerm ? `<span class="badge">${t(nPerm === 1 ? "admin.permCountOne" : "admin.permCount").replace("{n}", String(nPerm))}</span>` : ""}
        </span>` : ""}
      </span>`;
    rowActions(row, gName(g),
      action(t("admin.editGroup"), "edit", "data-edit") +
      (pub ? "" : action(t("admin.editMembers"), "users", "data-members")) +
      (canDelete ? action(t("common.delete"), "trash", "data-delg", true) : ""));
    row.querySelector("[data-edit]")!.addEventListener("click", () => groupDialog(g));
    row.querySelector("[data-members]")?.addEventListener("click", () => editMembers(g, membersLocked));
    row.querySelector("[data-delg]")?.addEventListener("click", async () => {
      if (await confirmDialog(t("admin.confirmDeleteGroup"), { danger: true, trash: true, okLabel: t("common.delete") }))
        void guard(() => api.deleteGroup(g.id), t("admin.deleted").replace("{name}", () => gName(g)));
    });
    return row;
  };

  /** Alle Gruppen, die `id` (über Verschachtelung) enthalten — als Elterngruppe von `id` ausgeschlossen (Kreis). */
  const descendantsOf = (id: string): Set<string> => {
    const out = new Set<string>([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const x of groups) {
        if (!out.has(x.id) && x.parent_ids?.some((p) => out.has(p))) { out.add(x.id); grew = true; }
      }
    }
    return out;
  };

  /** Anlegen (g = null) und Bearbeiten: Name, enthaltene Gruppen, Rechte nach Bereichen. */
  const groupDialog = (g: AdminGroup | null) => {
    const pub = !!g?.is_system;
    const predefined = !!g?.system_key;
    const canRights = ctx.canGrant && !pub;
    const own = new Set<string>(g?.permissions ?? []);
    const parentIds = new Set<string>(g?.parent_ids ?? []);
    const banned = g ? descendantsOf(g.id) : new Set<string>();
    const candidates = groups.filter((x) => !x.is_system && !banned.has(x.id));
    const areas = [...new Set((cat?.permissions ?? []).map((p) => p.area))];
    const title = g ? `${t("admin.editGroup")}: ${gName(g)}` : t("admin.newGroup");
    const d = adminDialog("eg-title", title, `
      ${pub ? `<p class="muted admin-hint">${t("admin.publicHint")}</p>` : ""}
      ${predefined ? `<p class="muted admin-hint">${t("admin.predefinedHint")}</p>` : ""}
      <div class="field"><label for="eg-name">${t("admin.groupName")}</label>
        <input id="eg-name" autocomplete="off" aria-required="true" ${pub || predefined || !ctx.staff ? "disabled" : ""} /></div>
      <div class="field"><label for="eg-desc">${t("admin.groupDesc")}</label>
        <input id="eg-desc" maxlength="255" autocomplete="off" ${pub || !canRights ? "disabled" : ""} /></div>
      ${predefined || pub ? "" : `<fieldset class="plan-create-grant admin-rights">
        <legend>${t("admin.nestedGroups")}</legend>
        <p class="muted admin-hint">${t("admin.nestedHint")}</p>
        <div class="plan-create-flags">${candidates.map((x) => `<label title="${esc(gDesc(x))}"><input type="checkbox" data-parent="${esc(x.id)}"
          ${parentIds.has(x.id) ? "checked" : ""} ${canRights ? "" : "disabled"} />${esc(gName(x))}</label>`).join("") || `<span class="muted">${t("admin.noGroups")}</span>`}</div>
      </fieldset>`}
      ${pub ? "" : `<fieldset class="plan-create-grant admin-rights admin-perm-matrix">
        <legend>${t("admin.extraRights")}</legend>
        <div data-matrix>${areas.map((area) => `<div class="admin-perm-area"><strong>${esc(areaLabel((cat?.permissions ?? []).find((p) => p.area === area)!))}</strong>
          <div class="plan-create-flags">${(cat?.permissions ?? []).filter((p) => p.area === area).map((p) =>
            `<label data-perm-label="${esc(p.key)}"><input type="checkbox" data-perm="${esc(p.key)}" />${esc(permLabel(p))}</label>`).join("")}</div></div>`).join("")}</div>
        ${predefined && canRights ? `<button type="button" data-reset-group>${t("admin.resetGroup")}</button>` : ""}
      </fieldset>`}`, g ? t("common.save") : `${icon("plus", 14)} ${t("common.create")}`, pub);
    const name = d.dialog.querySelector<HTMLInputElement>("#eg-name")!;
    const desc = d.dialog.querySelector<HTMLInputElement>("#eg-desc")!;
    name.value = g ? gName(g) : "";
    const descInit = g ? gDesc(g) : "";
    desc.value = descInit;
    /** Von den gewählten Elterngruppen geerbte Rechte, mit Herkunft. */
    const paintMatrix = () => {
      const inherited = new Map<string, string>();
      d.dialog.querySelectorAll<HTMLInputElement>("[data-parent]:checked").forEach((c) => {
        const pg = groups.find((x) => x.id === c.dataset.parent);
        pg?.effective_permissions?.forEach((k) => { if (!inherited.has(k)) inherited.set(k, gName(pg)); });
      });
      d.dialog.querySelectorAll<HTMLInputElement>("[data-perm]").forEach((box) => {
        const k = box.dataset.perm!;
        const from = inherited.get(k);
        box.checked = own.has(k) || !!from;
        box.disabled = !canRights || !!from;
        const label = box.closest("label")!;
        label.title = from ? t("admin.inheritedFrom").replace("{name}", from) : "";
        label.classList.toggle("muted", !!from);
      });
    };
    d.dialog.querySelectorAll<HTMLInputElement>("[data-perm]").forEach((box) =>
      box.addEventListener("change", () => { if (box.checked) own.add(box.dataset.perm!); else own.delete(box.dataset.perm!); }));
    d.dialog.querySelectorAll("[data-parent]").forEach((c) => c.addEventListener("change", paintMatrix));
    d.dialog.querySelector("[data-reset-group]")?.addEventListener("click", async () => {
      if (!g || !(await confirmDialog(t("admin.resetConfirm"), { okLabel: t("admin.resetGroup") }))) return;
      try {
        const fresh = await api.resetGroup(g.id);
        own.clear();
        fresh.permissions?.forEach((k) => own.add(k));
        paintMatrix();
        toast(t("admin.saved"), { kind: "success" });
      } catch (e) {
        toastError(e);
      }
    });
    paintMatrix();
    d.onSubmit(() => {
      if (!name.value.trim()) return d.invalid(name, t("admin.needGroupName"));
      const body: Parameters<typeof api.patchGroup>[1] = { name: predefined && g ? g.name : name.value.trim() };
      if (canRights) {
        if (desc.value.trim() !== descInit.trim()) body.description = desc.value.trim();
        body.permissions = [...own];
        if (!predefined) body.parent_ids = [...d.dialog.querySelectorAll<HTMLInputElement>("[data-parent]:checked")].map((c) => c.dataset.parent!);
      }
      return g ? api.patchGroup(g.id, body) : api.createGroup(body);
    }, () => { toast(g ? t("admin.saved") : t("admin.groupCreated").replace("{name}", () => name.value.trim()), { kind: "success" }); void refresh(name.value.trim()); });
    d.show();
    name.focus();
  };

  const editMembers = (g: AdminGroup, locked: boolean) => {
    const d = adminDialog("em-title", `${t("admin.editMembers")}: ${gName(g)}`, `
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
    }, () => { toast(t("admin.saved"), { kind: "success" }); void refresh(gName(g)); });
    d.show();
    d.dialog.querySelector<HTMLElement>("[data-member], [data-close]")?.focus();
  };

  const newGroup = () => groupDialog(null);

  $("#au-users-q").addEventListener("input", paint);
  $("#au-groups-q").addEventListener("input", paint);
  app.querySelector("#nu-open")?.addEventListener("click", newUser);
  $("#ng-open").addEventListener("click", newGroup);

  const load = async () => {
    const returnFocus = document.activeElement === retry;
    retry.disabled = true;
    try {
      const [u, g, dc, oidc, pc] = await Promise.all([
        api.adminUsers(),
        api.adminGroups(),
        api.bridgeAdminIdentities().catch(() => ({}) as Record<string, string>),
        api.oidcEnabled().catch(() => ({ enabled: false })),
        api.permissionCatalog().catch(() => null),
      ]);
      cat = pc;
      if (!lists.isConnected) return;
      users = u;
      const order = Object.keys(pc?.defaults ?? {});
      const rank = (x: AdminGroup) => (x.system_key ? order.indexOf(x.system_key) : 999);
      groups = [...g].sort((a, b) => rank(a) - rank(b));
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
