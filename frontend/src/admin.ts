// Admin-Bereich, kategorisiert: Benutzer & Gruppen / Log / Config (Karten + Kataloge).
import { api } from "./api";
import { adminLogHtml, mountAdminLog } from "./adminLog";
import { adminStorageHtml, mountAdminStorage } from "./adminStorage";
import { mountUsersPage, usersPageHtml } from "./adminUsers";
import { configCatalogsHtml, configMapsHtml, configSystemHtml, wireConfig } from "./adminConfig";
import { mountBridgeAdmin } from "./bridgeUi";
import { t } from "./i18n";
import { icon } from "./icons";
import { navAdmin, sidebar, wireSidebar, userMenu, type NavSection } from "./ui";

export type AdminSection = "users" | "log" | "config" | "storage";
export type ConfigTab = "maps" | "catalogs" | "system";

export async function renderAdmin(app: HTMLElement, section: AdminSection = "users", configTab: ConfigTab = "maps"): Promise<void> {
  const route = location.hash;
  const me = await api.me().catch(() => null);
  if (location.hash !== route) return;
  if (!me) return;
  const nav = navAdmin(me);
  const staff = nav.settings; // Admin und Techniker: Einstellungen und Karten
  // Ansichten je Rolle: Benutzer = wer Rollen vergeben darf, Log/Speicher = Admin, Konfiguration = Admin/Techniker
  if (section === "users" && !nav.users) section = "config";
  if ((section === "log" || section === "storage") && !nav.admin) section = staff ? "config" : "users";
  if (section === "config" && !staff) section = "users";
  const shell = (body: string, title: string) => `
   <div class="shell workspace-shell">
    ${sidebar(section as NavSection, { ...nav, username: me.display_name || me.username })}
    <div class="shell-main">
    <div class="topbar"><strong>${title}</strong><span class="grow"></span>
      ${userMenu(me)}</div>
    ${body}
    </div>
   </div>`;

  if (section === "config") {
    const current = configTab;
    const tabs = [
      { id: "maps", label: "admin.maps", symbol: "map", href: "#/admin/config" },
      { id: "catalogs", label: "admin.catalog", symbol: "layers", href: "#/admin/config/catalogs" },
      { id: "system", label: "admin.configSystem", symbol: "settings", href: "#/admin/config/system" },
    ];
    app.innerHTML = shell(`<main class="plan-workspace admin-workspace" aria-labelledby="adminTitle">
      <header class="plan-workspace-heading"><h1 id="adminTitle">${t("common.overview")}</h1></header>
      <nav class="proj-tabs" aria-label="${t("admin.config")}">
        ${tabs.map((tab) => `<a href="${tab.href}" class="proj-tab${tab.id === current ? " active" : ""}"
          ${tab.id === current ? 'aria-current="page"' : ""}>${icon(tab.symbol, 16)} ${t(tab.label)}</a>`).join("")}
      </nav>
      <div class="list stack admin-config-panel"><p class="muted" role="status" data-delayed-loading>${t("common.loading")}</p></div>
    </main>`, t("admin.config"));
    postShell(app);
    const panel = app.querySelector<HTMLElement>(".admin-config-panel")!;
    let content: string;
    if (current === "maps") {
      const [maps, sources, methods] = await Promise.all([
        api.maps().catch(() => []),
        staff ? api.mapSources().catch(() => []) : Promise.resolve([]),
        api.mapImportMethods().catch(() => ({})),
      ]);
      content = configMapsHtml(maps, sources, methods, staff);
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
  const ctx = { me };
  app.innerHTML = shell(usersPageHtml(ctx), t("admin.usersGroups"));
  postShell(app);
  await mountUsersPage(app, ctx);
}

function postShell(app: HTMLElement): void {
  wireSidebar(app);
}
