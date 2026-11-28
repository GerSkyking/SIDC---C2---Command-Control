// Admin-Bereich, kategorisiert: Benutzer & Gruppen / Log / Config (Karten + Kataloge).
import { api } from "./api";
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
    app.innerHTML = shell(
      `<h2>${t("admin.log")}</h2>
       <div class="row">
         <input id="lg-action" placeholder="action (login, plan, map, …)" />
         <input id="lg-user" placeholder="${t("auth.username")}" />
         <button id="lg-load">${t("admin.logFilter")}</button>
         <button id="lg-more">${t("admin.logMore")}</button>
       </div>
       <div id="lg-out"><table class="acl-tbl"><tbody></tbody></table></div>`,
      t("admin.log"),
    );
    postShell(app);
    let logOffset = 0;
    const loadLog = async (reset: boolean, count = 30) => {
      if (reset) logOffset = 0;
      const r = await api.adminAudit({
        limit: count,
        offset: logOffset,
        action: (app.querySelector("#lg-action") as HTMLInputElement).value.trim(),
        user: (app.querySelector("#lg-user") as HTMLInputElement).value.trim(),
      });
      const tb = app.querySelector("#lg-out tbody")!;
      if (reset) tb.innerHTML = "";
      tb.insertAdjacentHTML(
        "beforeend",
        r.items
          .map(
            (x) => `<tr>
              <td style="text-align:left">${new Date(x.ts).toLocaleString()}</td>
              <td>${esc(x.user)}</td><td><code>${esc(x.action)}</code></td><td>${esc(x.target)}</td>
              <td style="text-align:left;color:var(--muted)">${Object.entries(x.detail)
                .map(([k, v]) => `${esc(k)}=${esc(String(v))}`)
                .join(" ")}</td>
            </tr>`,
          )
          .join(""),
      );
      logOffset += r.items.length;
    };
    app.querySelector("#lg-load")!.addEventListener("click", () => void loadLog(true).catch(() => {}));
    app.querySelector("#lg-more")!.addEventListener("click", () => void loadLog(false).catch(() => {}));
    void loadLog(true, 20);
    return;
  }

  if (section === "storage") {
    const [rows, mapRows] = await Promise.all([
      api.adminProjectStorage().catch(() => []),
      api.adminMapStorage().catch(() => []),
    ]);
    const mapsTotal = mapRows.reduce((a, m) => a + m.bytes, 0);
    const projTotal = rows.reduce((a, r) => a + r.total_bytes, 0);
    const fb = (n: number) =>
      n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
    const max = Math.max(1, ...rows.map((r) => r.total_bytes));
    app.innerHTML = shell(
      `<h2>${t("admin.storage")}</h2>
       <p class="muted">${t("admin.storage.hint")}</p>
       <p><strong>${t("admin.storage.grand")}: ${fb(projTotal + mapsTotal)}</strong>
          <span class="muted"> (${t("admin.storage.projects")}: ${fb(projTotal)} · ${t("admin.storage.maps")}: ${fb(mapsTotal)})</span></p>
       ${
         rows.length
           ? `<table class="acl-tbl"><thead><tr>
                <th>${t("proj.name")}</th><th>${t("admin.storage.images")}</th><th>${t("admin.storage.docs")}</th>
                <th>${t("admin.storage.plans")}</th><th>${t("admin.storage.total")}</th><th></th>
              </tr></thead><tbody>${rows
                .map(
                  (r) => `<tr>
                    <td style="text-align:left"><a href="#/projects/${esc(r.project_id)}">${esc(r.name)}</a></td>
                    <td>${fb(r.images_bytes)}</td><td>${fb(r.docs_bytes)}</td><td>${r.plans_count}</td>
                    <td><strong>${fb(r.total_bytes)}</strong></td>
                    <td style="width:30%"><div class="stor-bar"><i style="width:${Math.max(2, Math.round((r.total_bytes / max) * 100))}%"></i></div></td>
                  </tr>`,
                )
                .join("")}</tbody></table>`
           : `<p class="muted">${t("admin.storage.empty")}</p>`
       }
       <h3>${t("admin.storage.maps")}</h3>
       ${
         mapRows.length
           ? `<table class="acl-tbl"><thead><tr><th>${t("proj.name")}</th><th>${t("admin.storage.total")}</th><th></th></tr></thead><tbody>${mapRows
               .map(
                 (m) => `<tr><td style="text-align:left">${esc(m.name)}</td><td><strong>${fb(m.bytes)}</strong></td>
                   <td style="width:30%"><div class="stor-bar"><i style="width:${Math.max(2, Math.round((m.bytes / Math.max(1, mapRows[0].bytes)) * 100))}%"></i></div></td></tr>`,
               )
               .join("")}</tbody></table>`
           : `<p class="muted">${t("admin.storage.mapsEmpty")}</p>`
       }`,
      t("admin.storage"),
    );
    postShell(app);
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
