import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { api, ApiError, type Me, type PlanFolder, type ProjectPlanItem } from "./api";
import { openPlanView } from "./plan";
import { renderAdmin } from "./admin";
import { openAclEditor } from "./acl";
import { renderPlanTree, selectedFolder } from "./planTree";
import { renderPublicView } from "./publicview";
import { langSelect, t, wireLangSelect } from "./i18n";
import { confirmDialog, toastError } from "./notify";
import { initSettings, openSettings } from "./settings";
import { renderLegal } from "./legal";
import { esc } from "./esc";
import { icon } from "./icons";
import { initTheme } from "./theme";
import { installIconFallback } from "./sidc/symbol";
import { LOGGED_OUT_KEY, navAdmin, setLastProject, sidebar, themeSwitch, wireSidebar, wireThemeSwitch } from "./ui";

initTheme();
installIconFallback();

// Ersatz für inline-Handler (von der Content-Security-Policy verboten):
//   <img data-hide-on-error>     -> bei Ladefehler ausblenden
//   <img data-hide-on-error="none"> -> display:none statt visibility:hidden
//   <input data-select-on-click> -> Inhalt bei Klick markieren
document.addEventListener(
  "error",
  (e) => {
    const el = e.target as HTMLElement | null;
    if (el instanceof HTMLImageElement && el.dataset.hideOnError !== undefined) {
      if (el.dataset.hideOnError === "none") el.style.display = "none";
      else el.style.visibility = "hidden";
    }
  },
  true,
);
document.addEventListener("click", (e) => {
  const el = e.target as HTMLElement | null;
  if (el instanceof HTMLInputElement && el.dataset.selectOnClick !== undefined) el.select();
});

const app = document.querySelector<HTMLDivElement>("#app")!;

let me: Me | null = null;

async function route(): Promise<void> {
  // #/p/<token> — optionaler ~slug (Linkbezeichnung) dahinter dient nur der Unterscheidung
  const pub = location.hash.match(/^#\/p\/([A-Za-z0-9_-]{10,})(?:~[a-z0-9-]*)?$/i);
  if (pub) return renderPublicView(app, pub[1]);

  // #/feedback/<token> — öffentliches Feedback-Formular (ohne Login, einbettbar)
  const fbPub = location.hash.match(/^#\/feedback\/([A-Za-z0-9_-]{10,})$/);
  if (fbPub) {
    const { renderFeedbackPublic } = await import("./feedbackPublic");
    return renderFeedbackPublic(app, fbPub[1]);
  }

  // Impressum/Datenschutz müssen ohne Login erreichbar sein.
  if (location.hash === "#/impressum") return renderLegal(app, "imprint");
  if (location.hash === "#/datenschutz") return renderLegal(app, "privacy");

  // #/link/<code> — bestehendes Konto mit dem Anmeldedienst verbinden (AUTH-R-014)
  const linkMatch = location.hash.match(/^#\/link\/([A-Za-z0-9_-]{16,128})$/);
  if (linkMatch) return renderLink(linkMatch[1]);

  try {
    me = await api.me();
  } catch {
    me = null;
  }

  if (!me) return renderLogin();
  initSettings(me);
  setLastProject(me.ui_settings?.last_project);

  const planMatch = location.hash.match(/^#\/plans\/([0-9a-f]{32})(?:\?[^#]*)?$/);
  if (planMatch) {
    try {
      return await openPlanView(app, planMatch[1], me);
    } catch (e) {
      app.innerHTML = `<div class="center"><div class="card stack">
        <h1>${t("plan.loadFailed")}</h1>
        <p class="error">${e instanceof Error ? e.message : String(e)}</p>
        <a href="#/">${t("nav.back")}</a></div></div>`;
      console.error(e);
      return;
    }
  }
  if (location.hash === "#/trash") return renderTrash();
  const projMatch = location.hash.match(/^#\/projects(?:\/([0-9a-f]{32})(?:\/([a-z]+))?)?(?:\?[^#]*)?$/); // optionaler Deep-Link (?doc=, ?task=, ?note=, ?img=) – liest der jeweilige Tab selbst
  if (projMatch) {
    const { renderProjects } = await import("./projects");
    return renderProjects(app, me, projMatch[1], projMatch[2]);
  }
  const chatMatch = location.hash.match(/^#\/chat(?:\/([0-9a-f]{32}|system))?$/);
  if (chatMatch) {
    const { renderChat } = await import("./chat");
    return renderChat(app, me, chatMatch[1]);
  }
  const orbatMatch = location.hash.match(/^#\/orbat(?:\/([0-9a-f]{32}))?$/);
  if (orbatMatch && me.is_mission_builder_effective) {
    const { renderOrbatLibrary } = await import("./orbat");
    return renderOrbatLibrary(app, me, orbatMatch[1]);
  }

  const adminMatch = location.hash.match(/^#\/admin(?:\/(users|log|config|storage))?$/);
  if (adminMatch && (me.is_staff || me.role === "admin" || me.can_manage_maps_effective)) {
    return renderAdmin(app, (adminMatch[1] as "users" | "log" | "config" | "storage") || "users");
  }
  return renderPlanList();
}

// ─── Login ────────────────────────────────────────────────────────────────

/**
 * Platzhalter für einen Text, der den Anmeldedienst nennen kann (AUTH-R-001). Der Text selbst
 * kommt erst mit `fillProviderTexts` hinein, und zwar als `textContent`: Der eingestellte Name
 * wird nie als HTML gelesen.
 */
function providerText(key: string, tag = "span", attrs = ""): string {
  return `<${tag} ${attrs} data-provider-text="${key}"></${tag}>`;
}

/** Ohne eingestellten Namen der bisherige Text, sonst die Fassung `<key>Named` mit dem Namen. */
function fillProviderTexts(root: ParentNode, providerName: string): void {
  root.querySelectorAll<HTMLElement>("[data-provider-text]").forEach((el) => {
    const key = el.dataset.providerText!;
    el.textContent = providerName ? t(`${key}Named`).replace("{provider}", () => providerName) : t(key);
  });
}

/** Hinweis nach einem abgebrochenen OIDC-Login (?auth=…) bzw. nach dem Abmelden. */
function loginNotice(oidc: boolean): string {
  const params = new URLSearchParams(location.search);
  const reason = params.get("auth");
  let loggedOut = false;
  try {
    loggedOut = sessionStorage.getItem(LOGGED_OUT_KEY) === "1";
    sessionStorage.removeItem(LOGGED_OUT_KEY);
  } catch {
    /* sessionStorage gesperrt */
  }
  const texts: Record<string, string> = {
    denied: `<strong>${t("auth.deniedTitle")}</strong><br>${providerText("auth.deniedText")}`,
    failed: t("auth.failedText"),
    "link-failed": t("auth.linkFailedText"),
    "link-login-first": t("auth.linkLoginFirst"),
  };
  if (reason) {
    // Grund nur einmal zeigen: aus der Adresse nehmen, damit er nach dem nächsten Login nicht stehen bleibt
    params.delete("auth");
    const rest = params.toString();
    history.replaceState(null, "", location.pathname + (rest ? `?${rest}` : "") + location.hash);
  }
  if (reason && texts[reason]) return `<div class="error" role="alert">${texts[reason]}</div>`;
  // AUTH-R-012: Abmelden beendet nur die Sitzung im Tool.
  if (loggedOut && oidc) return providerText("auth.loggedOutOidc", "p", 'class="muted"');
  return "";
}

async function renderLogin(): Promise<void> {
  const {
    enabled: oidc,
    local_login: localLogin,
    provider_name: providerName = "",
  } = await api
    .oidcEnabled()
    .catch(() => ({ enabled: false, local_login: "all" as const, provider_name: "" }));
  // AUTH-R-001/-002: Ist die lokale Anmeldung auf den Notfallzugang begrenzt, zeigt die normale
  // Anmeldeseite nur den Weg über den Anmeldedienst; das lokale Formular liegt unter /?local=1.
  const params = new URLSearchParams(location.search);
  const emergencyOnly = oidc && localLogin === "bootstrap-admin";
  const showLocal = !emergencyOnly || params.has("local");
  const localForm = `
      ${emergencyOnly ? providerText("auth.emergencyHint", "p", 'class="muted"') : ""}
      <input id="u" placeholder="${t("auth.username")}" autocomplete="username" />
      <input id="p" type="password" placeholder="${t("auth.password")}" autocomplete="current-password" />
      <button class="primary" id="go">${t("auth.login")}</button>`;
  const oidcLink = emergencyOnly
    ? showLocal
      ? `<a href="/">${t("auth.backToOidc")}</a>`
      : providerText("auth.oidc", "button", 'class="primary" id="oidcGo"')
    : oidc
      ? providerText("auth.oidc", "a", 'href="/auth/oidc/login"')
      : "";
  app.innerHTML = `
    <div class="center"><div class="card stack">
      <div class="row"><h1 style="flex:1">${t("app.title")}</h1>${themeSwitch()}${langSelect()}</div>
      ${loginNotice(oidc)}
      ${showLocal ? localForm : ""}
      ${oidcLink}
      <div class="error" id="err"></div>
      <div class="sb-legal" style="justify-content:center">
        <a href="#/impressum">${t("legal.imprint")}</a>
        <a href="#/datenschutz">${t("legal.privacy")}</a>
      </div>
    </div></div>`;
  fillProviderTexts(app, providerName);
  wireLangSelect(app);
  wireThemeSwitch(app);

  const err = app.querySelector<HTMLDivElement>("#err")!;
  const submit = async () => {
    err.textContent = "";
    try {
      await api.login(
        app.querySelector<HTMLInputElement>("#u")!.value,
        app.querySelector<HTMLInputElement>("#p")!.value,
      );
      location.hash = "#/";
      route();
    } catch (e) {
      err.textContent = e instanceof ApiError ? e.message : t("auth.error");
    }
  };
  app.querySelector("#oidcGo")?.addEventListener("click", () => {
    location.href = "/auth/oidc/login";
  });
  app.querySelector("#go")?.addEventListener("click", submit);
  app.querySelector("#p")?.addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") submit();
  });
}

// ─── Konto mit dem Anmeldedienst verbinden (AUTH-R-014) ───────────────────

async function renderLink(code: string): Promise<void> {
  // Der Server merkt den Code für den folgenden Login vor und sagt, zu welchem Konto er gehört
  // und ob der Besitznachweis vorliegt (in diesem Browser als dieses Konto angemeldet).
  let info: { valid: boolean; account: string | null; owner_session: boolean } | null = null;
  let failure = "";
  const providerName = await api
    .oidcEnabled()
    .then((o) => o.provider_name ?? "")
    .catch(() => "");
  try {
    info = await api.oidcLinkStart(code);
  } catch (e) {
    failure = e instanceof ApiError ? e.message : t("auth.error");
  }
  const account = `<strong>${esc(info?.account ?? "")}</strong>`;
  let body: string;
  if (!info) body = `<div class="error" role="alert">${esc(failure)}</div>`;
  else if (!info.valid) body = `<div class="error" role="alert">${t("auth.linkFailedText")}</div><a href="/">${t("nav.back")}</a>`;
  else if (!info.owner_session)
    body = `<p>${t("auth.linkAccount").replace("{name}", account)}</p>
      <div class="error" role="alert">${t("auth.linkLoginFirst")}</div>
      <a href="/?local=1" target="_blank" rel="noopener">${t("auth.linkLocalLogin")}</a>
      <button id="linkRetry">${t("auth.linkRetry")}</button>`;
  else
    body = `<p>${t("auth.linkAccount").replace("{name}", account)}</p>
      ${providerText("auth.linkText", "p")}
      ${providerText("auth.linkGo", "button", 'class="primary" id="linkGo"')}`;
  app.innerHTML = `
    <div class="center"><div class="card stack">
      <div class="row"><h1 style="flex:1">${t("auth.linkTitle")}</h1>${themeSwitch()}${langSelect()}</div>
      ${body}
    </div></div>`;
  fillProviderTexts(app, providerName);
  wireLangSelect(app);
  wireThemeSwitch(app);
  app.querySelector("#linkRetry")?.addEventListener("click", () => void renderLink(code));
  app.querySelector("#linkGo")?.addEventListener("click", () => {
    // Code aus der Adresse nehmen, bevor es zum Anmeldedienst geht
    history.replaceState(null, "", "/");
    location.href = "/auth/oidc/login";
  });
}

// ─── Plan-Liste ───────────────────────────────────────────────────────────

async function renderPlanList(): Promise<void> {
  const [plans, maps, folders, projectPlans] = await Promise.all([
    api.plans(),
    api.maps().catch(() => []),
    api.folders().catch(() => []),
    api.plansInProjects().catch((): ProjectPlanItem[] => []),
  ]);
  const canCreate = me!.can_create_plans_effective && maps.some((m) => m.status === "ready");
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const folderPath = (f: PlanFolder): string => {
    const parts = [f.name];
    for (let cur = f.parent_id ? folderById.get(f.parent_id) : undefined, n = 0; cur && n < 20; n++) {
      parts.unshift(cur.name);
      cur = cur.parent_id ? folderById.get(cur.parent_id) : undefined;
    }
    return parts.join(" / ");
  };
  const sel = selectedFolder();
  const folderOpts =
    `<option value="">${t("folder.root")}</option>` +
    folders
      .map((f) => ({ f, path: folderPath(f) }))
      .sort((a, b) => a.path.localeCompare(b.path))
      .map(({ f, path }) => `<option value="${f.id}"${f.id === sel ? " selected" : ""}>${esc(path)}</option>`)
      .join("");

  app.innerHTML = `
   <div class="shell plans-shell">
    ${sidebar("plans", { ...navAdmin(me!), username: me!.display_name || me!.username, isMissionBuilder: me!.is_mission_builder_effective })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("plans.heading")}</strong>
      <span class="grow"></span>
      ${themeSwitch()}
      ${langSelect()}
      <button class="icon-btn" id="settingsBtn" title="${t("settings.open")}" aria-label="${t("settings.open")}">${icon("settings")}</button>
      <span class="muted">${esc(me!.display_name || me!.username)} (${esc(me!.role)})</span>
    </div>
    <main class="list plan-workspace" aria-labelledby="planWorkspaceTitle">
      <header class="plan-workspace-heading">
        <h1 id="planWorkspaceTitle">${t("plans.listTitle")}</h1>
      </header>
      ${
        canCreate
          ? `<section class="create-card">
               <h2>${t("plans.createTitle")}</h2>
               <p class="muted">${t("plans.createHint")}</p>
               <div class="create-grid">
                 <div class="field">
                   <label for="pn">${t("plans.nameLabel")}</label>
                   <input id="pn" placeholder="${t("plans.planName")}" autocomplete="off" />
                   <small class="muted">${t("plans.nameHint")}</small>
                 </div>
                 <div class="field">
                   <label for="pm">${t("plans.mapLabel")}</label>
                   <select id="pm"><option value="" selected>${t("plans.mapPh")}</option>${maps
                     .filter((m) => m.status === "ready")
                     .map((m) => `<option value="${m.id}">${esc(m.name)}</option>`)
                     .join("")}</select>
                   <small class="muted">${t("plans.mapHint")}</small>
                 </div>
                 <div class="field">
                   <label for="pf">${t("plans.folderLabel")}</label>
                   <select id="pf">${folderOpts}</select>
                   <small class="muted">${t("plans.folderHint")}</small>
                 </div>
               </div>
               <div class="create-actions">
                 <button class="primary" id="pc" title="${t("plans.createHint2")}">${icon("plus", 14)} ${t("plans.create")}</button>
                 <button id="pcs" title="${t("plans.createAccessHint")}">${t("plans.newWithAccess")}</button>
                 <span class="create-msg" id="cmsg" role="status"></span>
               </div>
             </section>`
          : `<p class="plan-workspace-notice muted">${
              me!.can_create_plans_effective ? t("plans.noMap") : t("plans.noPerm")
            }</p>`
      }
      <div class="plan-tree" id="planTree"></div>
    </main>
    </div>
   </div>`;
  wireLangSelect(app);
  wireThemeSwitch(app);
  wireSidebar(app);
  app.querySelector("#settingsBtn")!.addEventListener("click", openSettings);

  renderPlanTree(app.querySelector<HTMLDivElement>("#planTree")!, plans, folders, me!.can_create_plans_effective, {
    user: { id: me!.id, isAdmin: me!.role === "admin" },
    projectPlans,
    emptyRootText: t(canCreate ? "folder.emptyRoot" : "plans.emptyList"),
    mapName: (id) => maps.find((m) => m.id === id)?.name ?? id,
    onChanged: () => renderPlanList(),
    onSelectFolder: (id) => {
      const pf = app.querySelector<HTMLSelectElement>("#pf");
      if (pf) pf.value = id ?? "";
    },
    onDeletePlan: async (p) => {
      if (await confirmDialog(t("plans.confirmDelete"), { danger: true, trash: true })) {
        await api.deletePlan(p.id);
        renderPlanList();
      }
    },
    onOpenShares: (p) => openAclEditor(p.id, p.name),
  });

  const doCreate = async (withAccess: boolean) => {
    const name = app.querySelector<HTMLInputElement>("#pn")!.value.trim();
    const mapId = app.querySelector<HTMLSelectElement>("#pm")!.value;
    const folderId = app.querySelector<HTMLSelectElement>("#pf")?.value || null;
    if (!name || !mapId) {
      showMissing(true);
      return;
    }
    try {
      const p = await api.createPlan(name, mapId, folderId);
      if (withAccess) {
        openAclEditor(p.id, name, () => {
          location.hash = `#/plans/${p.id}`; // hashchange ruft route() — nicht doppelt aufrufen (zwei parallele Karten = schwarzer Bildschirm)
        });
      } else {
        location.hash = `#/plans/${p.id}`;
      }
    } catch (e) {
      toastError(e);
    }
  };
  // Erstellen erst möglich, wenn Name + Karte gesetzt sind; Hinweis sagt, was noch fehlt.
  const nameEl = app.querySelector<HTMLInputElement>("#pn");
  const mapEl = app.querySelector<HTMLSelectElement>("#pm");
  const msgEl = app.querySelector<HTMLElement>("#cmsg");
  function showMissing(force = false): void {
    if (!nameEl || !mapEl || !msgEl) return;
    const missing = !nameEl.value.trim() ? t("plans.needName") : !mapEl.value ? t("plans.needMap") : "";
    app.querySelectorAll<HTMLButtonElement>("#pc, #pcs").forEach((b) => b.classList.toggle("is-off", !!missing));
    msgEl.textContent = force || msgEl.dataset.touched ? missing : "";
    nameEl.classList.toggle("invalid", force && !nameEl.value.trim());
    mapEl.classList.toggle("invalid", force && !!nameEl.value.trim() && !mapEl.value);
  }
  nameEl?.addEventListener("input", () => { msgEl!.dataset.touched = "1"; showMissing(); });
  mapEl?.addEventListener("change", () => { msgEl!.dataset.touched = "1"; showMissing(); });
  nameEl?.addEventListener("keydown", (e) => { if (e.key === "Enter") void doCreate(false); });
  showMissing();
  app.querySelector("#pc")?.addEventListener("click", () => doCreate(false));
  app.querySelector("#pcs")?.addEventListener("click", () => doCreate(true));
}

async function renderTrash(): Promise<void> {
  const items = await api.trash().catch(() => []);
  app.innerHTML = `
   <div class="shell">
    ${sidebar("trash", { ...navAdmin(me!), username: me!.display_name || me!.username, isMissionBuilder: me!.is_mission_builder_effective })}
    <div class="shell-main">
    <div class="topbar"><strong>${t("nav.trash")}</strong><span class="grow"></span>${themeSwitch()}${langSelect()}</div>
    <div class="list stack">
      <p class="muted">${t("trash.hint")}</p>
      ${
        items.length
          ? `<table><tbody>${items
              .map(
                (p) => `<tr data-p="${p.id}">
                  <td>${esc(p.name)}</td>
                  <td><button data-restore title="${t("tip.trash.restore")}">${t("trash.restore")}</button>
                      <button class="danger" data-purge title="${t("tip.trash.purge")}">${t("trash.purge")}</button></td>
                </tr>`,
              )
              .join("")}</tbody></table>`
          : `<div class="muted">${t("trash.empty")}</div>`
      }
    </div>
    </div>
   </div>`;
  wireLangSelect(app);
  wireThemeSwitch(app);
  wireSidebar(app);
  app.querySelectorAll<HTMLElement>("[data-p]").forEach((row) => {
    const id = row.dataset.p!;
    row.querySelector("[data-restore]")!.addEventListener("click", async () => {
      try {
        await api.undeletePlan(id);
        renderTrash();
      } catch (e) {
        toastError(e);
      }
    });
    row.querySelector("[data-purge]")!.addEventListener("click", async () => {
      if (!(await confirmDialog(t("trash.purgeConfirm"), { danger: true, trash: true }))) return;
      try {
        await api.purgePlan(id);
        renderTrash();
      } catch (e) {
        toastError(e);
      }
    });
  });
}
window.addEventListener("hashchange", route);
route();

// iOS ignoriert user-scalable=no: Seiten-Zoom per Pinch/Doppeltipp zusaetzlich unterbinden (Karte zoomt weiterhin selbst)
for (const ev of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(ev, (e) => e.preventDefault());
