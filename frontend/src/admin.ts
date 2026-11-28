// Admin-Bereich, kategorisiert: Benutzer & Gruppen / Log / Config (Karten + Kataloge).
import { api } from "./api";
import { adminLogHtml, mountAdminLog } from "./adminLog";
import { adminStorageHtml, mountAdminStorage } from "./adminStorage";
import { mountUsersPage, usersPageHtml } from "./adminUsers";
import { configCatalogsHtml, configMapsHtml, configSystemHtml, wireConfig } from "./adminConfig";
import { mountBridgeAdmin } from "./bridgeUi";
import { langSelect, t, wireLangSelect } from "./i18n";
import { icon } from "./icons";
import { openSettings } from "./settings";
import { navAdmin, sidebar, themeSwitch, wireSidebar, wireThemeSwitch, type NavSection } from "./ui";
import { esc } from "./esc";

export type AdminSection = "users" | "log" | "config" | "storage";
export type ConfigTab = "maps" | "catalogs" | "system";

export async function renderAdmin(app: HTMLElement, section: AdminSection = "users", configTab: ConfigTab = "maps"): Promise<void> {
  const route = location.hash;
  const me = await api.me().catch(() => null);
  if (location.hash !== route) return;
  const staff = !!me && navAdmin(me).isStaff;
  const fullAdmin = me?.role === "admin";
  const canGrant = !!me?.can_grant_rights;
  const canMaps = !!me?.can_manage_maps_effective; // Admin oder Recht „Karten verwalten“ — Techniker allein nicht
  // Ansichten je Rolle: Benutzer/Speicher = Staff, Log = Admin, Konfiguration (Karten) = Kartenverwalter
  if ((section === "users" || section === "storage") && !staff) section = "config";
  if (section === "log" && !fullAdmin) section = staff ? "users" : "config";
  const shell = (body: string, title: string) => `
   <div class="shell workspace-shell">
    ${sidebar(section as NavSection, { ...navAdmin(me ?? { role: "user" }), username: me?.display_name || me?.username || "", isMissionBuilder: !!me?.is_mission_builder_effective })}
    <div class="shell-main">
    <div class="topbar"><strong>${title}</strong><span class="grow"></span>${themeSwitch()}${langSelect()}
      <button class="icon-btn" id="settingsBtn" title="${t("settings.open")}" aria-label="${t("settings.open")}">${icon("settings")}</button>
      ${me ? `<button type="button" class="topbar-user" data-open-account title="${t("settings.openAccount")}">${esc(me.display_name || me.username)} (${esc(me.role)})</button>` : ""}</div>
    ${body}
    </div>
   </div>`;

  if (section === "config") {
    const current = staff ? configTab : "maps";
    const tabs = [
      { id: "maps", label: "admin.maps", symbol: "map", href: "#/admin/config" },
      { id: "catalogs", label: "admin.catalog", symbol: "layers", href: "#/admin/config/catalogs" },
      { id: "system", label: "admin.configSystem", symbol: "settings", href: "#/admin/config/system" },
    ];
    app.innerHTML = shell(`<main class="plan-workspace admin-workspace" aria-labelledby="adminTitle">
      <header class="plan-workspace-heading"><h1 id="adminTitle">${t("common.overview")}</h1></header>
      ${staff ? `<nav class="proj-tabs" aria-label="${t("admin.config")}">
        ${tabs.map((tab) => `<a href="${tab.href}" class="proj-tab${tab.id === current ? " active" : ""}"
          ${tab.id === current ? 'aria-current="page"' : ""}>${icon(tab.symbol, 16)} ${t(tab.label)}</a>`).join("")}
      </nav>` : ""}
      <div class="list stack admin-config-panel"><p class="muted" role="status">${t("common.loading")}</p></div>
    </main>`, t("admin.config"));
    postShell(app);
    const panel = app.querySelector<HTMLElement>(".admin-config-panel")!;
    let content: string;
    if (current === "maps") {
      const [maps, sources, methods] = await Promise.all([
        api.maps().catch(() => []),
        canMaps ? api.mapSources().catch(() => []) : Promise.resolve([]),
        api.mapImportMethods().catch(() => ({})),
      ]);
      content = configMapsHtml(maps, sources, methods, canMaps);
    } else if (current === "catalogs") {
      const status = await api.catalogStatus().catch(() => ({}));
      content = configCatalogsHtml(status);
    } else {
      const [imprint, privacy] = await Promise.all([
        api.legal("imprint").catch(() => ({ content: null })),
        api.legal("privacy").catch(() => ({ content: null })),
      ]);
      content = configSystemHtml({ imprint: !!imprint.content, privacy: !!privacy.content });
    }
    if (!panel.isConnected || location.hash !== route) return;
    panel.innerHTML = content;
    wireConfig(panel, () => { if (panel.isConnected && location.hash === route) void renderAdmin(app, section, current); });
    const bridge = panel.querySelector<HTMLElement>("#cfg-bridge");
    if (bridge) mountBridgeAdmin(bridge);
    return;
  }

  if (section === "log") {
    app.innerHTML = shell(adminLogHtml(), t("admin.log"));
    postShell(app);
    mountAdminLog(app);
    return;
  }

  if (section === "storage") {
    app.innerHTML = shell(adminStorageHtml(), t("admin.storage"));
    postShell(app);
    mountAdminStorage(app);
    return;
  }

  // section === "users"
  const ctx = { staff, canGrant };
  app.innerHTML = shell(usersPageHtml(ctx), t("admin.usersGroups"));
  postShell(app);
  await mountUsersPage(app, ctx);
}

function postShell(app: HTMLElement): void {
  wireLangSelect(app);
  wireThemeSwitch(app);
  wireSidebar(app);
  app.querySelector("#settingsBtn")?.addEventListener("click", openSettings);
}
