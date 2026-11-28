// Admin-Bereich, kategorisiert: Benutzer & Gruppen / Log / Config (Karten + Kataloge).
import { api } from "./api";
import { adminLogHtml, mountAdminLog } from "./adminLog";
import { adminStorageHtml, mountAdminStorage } from "./adminStorage";
import { mountUsersPage, usersPageHtml } from "./adminUsers";
import { configHtml, wireConfig } from "./adminConfig";
import { mountBridgeAdmin } from "./bridgeUi";
import { langSelect, t, wireLangSelect } from "./i18n";
import { icon } from "./icons";
import { openSettings } from "./settings";
import { navAdmin, sidebar, themeSwitch, wireSidebar, wireThemeSwitch, type NavSection } from "./ui";
import { esc } from "./esc";

export type AdminSection = "users" | "log" | "config" | "storage";

export async function renderAdmin(app: HTMLElement, section: AdminSection = "users"): Promise<void> {
  const me = await api.me().catch(() => null);
  const staff = !!me && navAdmin(me).isStaff;
  const fullAdmin = me?.role === "admin";
  const canGrant = !!me?.can_grant_rights;
  const canMaps = !!me?.can_manage_maps_effective; // Admin oder Recht „Karten verwalten“ — Techniker allein nicht
  // Ansichten je Rolle: Benutzer/Speicher = Staff, Log = Admin, Konfiguration (Karten) = Kartenverwalter
  if ((section === "users" || section === "storage") && !staff) section = "config";
  if (section === "log" && !fullAdmin) section = staff ? "users" : "config";
  // workspace: Inhalt bringt sein eigenes <main class="plan-workspace"> mit (neu gestaltete Seiten)
  const shell = (body: string, title: string, workspace = false) => `
   <div class="shell workspace-shell">
    ${sidebar(section as NavSection, { ...navAdmin(me ?? { role: "user" }), username: me?.display_name || me?.username || "", isMissionBuilder: !!me?.is_mission_builder_effective })}
    <div class="shell-main">
    <div class="topbar"><strong>${title}</strong><span class="grow"></span>${themeSwitch()}${langSelect()}
      <button class="icon-btn" id="settingsBtn" title="${t("settings.open")}" aria-label="${t("settings.open")}">${icon("settings")}</button>
      ${me ? `<span class="muted">${esc(me.display_name || me.username)} (${esc(me.role)})</span>` : ""}</div>
    ${workspace ? body : `<div class="list stack">${body}</div>`}
    </div>
   </div>`;

  const reload = () => renderAdmin(app, section);

  if (section === "config") {
    const [maps, sources, catStatus, imprint, privacy] = await Promise.all([
      api.maps().catch(() => []),
      canMaps ? api.mapSources().catch(() => []) : Promise.resolve([]),
      api.catalogStatus().catch(() => ({}) as Record<string, boolean>),
      api.legal("imprint").catch(() => ({ content: null })),
      api.legal("privacy").catch(() => ({ content: null })),
    ]);
    const legalStatus = { imprint: !!imprint.content, privacy: !!privacy.content };
    app.innerHTML = shell(configHtml(maps, sources, catStatus, legalStatus, staff, canMaps), t("admin.config"));
    postShell(app);
    wireConfig(app.querySelector<HTMLElement>(".list")!, reload);
    const brg = document.createElement("div");
    brg.className = "stack";
    app.querySelector<HTMLElement>(".list")!.appendChild(brg);
    mountBridgeAdmin(brg);
    return;
  }

  if (section === "log") {
    app.innerHTML = shell(adminLogHtml(), t("admin.log"), true);
    postShell(app);
    mountAdminLog(app);
    return;
  }

  if (section === "storage") {
    app.innerHTML = shell(adminStorageHtml(), t("admin.storage"), true);
    postShell(app);
    mountAdminStorage(app);
    return;
  }

  // section === "users"
  const ctx = { staff, canGrant };
  app.innerHTML = shell(usersPageHtml(ctx), t("admin.usersGroups"), true);
  postShell(app);
  await mountUsersPage(app, ctx);
}

function postShell(app: HTMLElement): void {
  wireLangSelect(app);
  wireThemeSwitch(app);
  wireSidebar(app);
  app.querySelector("#settingsBtn")?.addEventListener("click", openSettings);
}
