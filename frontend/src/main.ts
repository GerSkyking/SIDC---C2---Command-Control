import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { api, ApiError, type Me, type ProjectPlanItem } from "./api";
import { openPlanView } from "./plan";
import { renderAdmin, type AdminSection } from "./admin";
import { renderPlanTree } from "./planTree";
import { renderDashboard } from "./dashboard";
import { openPlanCreate } from "./planCreate";
import { renderPublicView } from "./publicview";
import { langSelect, t, wireLangSelect } from "./i18n";
import { confirmDialog, toastError } from "./notify";
import { initSettings } from "./settings";
import { renderLegal } from "./legal";
import { esc } from "./esc";
import { icon } from "./icons";
import { LOGO_ANIMATION_MS, logoSvg, prefersReducedMotion } from "./logo";
import { initTheme } from "./theme";
import { installIconFallback } from "./sidc/symbol";
import { LOGGED_OUT_KEY, navAdmin, sidebar, themeSwitch, wireSidebar, userMenu, wireThemeSwitch } from "./ui";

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
// Lädt danach ein Ersatzbild (z. B. das milsymbol-Fallback für fehlende APP-6-Icons), wieder einblenden.
document.addEventListener(
  "load",
  (e) => {
    const el = e.target;
    if (el instanceof HTMLImageElement && el.dataset.hideOnError !== undefined) {
      el.style.removeProperty("visibility");
      el.style.removeProperty("display");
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

  // #/p/<token>/content/… — platzierter Projektinhalt eines öffentlichen Links (ohne Login)
  if (/^#\/p\/[^/]+\/content\//.test(location.hash) && (await placedPage())) return;

  // Impressum/Datenschutz müssen ohne Login erreichbar sein.
  if (location.hash === "#/impressum") return renderLegal(app, "imprint");
  if (location.hash === "#/datenschutz") return renderLegal(app, "privacy");

  // #/link/<code> — bestehendes Konto mit dem Anmeldedienst verbinden (AUTH-R-014)
  const linkMatch = location.hash.match(/^#\/link\/([A-Za-z0-9_-]{16,128})$/);
  if (linkMatch) return renderLink(linkMatch[1]);

  try {
    me = await api.me();
  } catch (e) {
    me = null;
    // Nur „nicht angemeldet“ führt zur Anmeldeseite; bei Netz- und Serverfehlern besteht die Sitzung weiter
    if (!(e instanceof ApiError) || e.status !== 401) return renderOffline();
  }

  // Rückkehr vom Anmeldedienst: erst das Logo mit Namen zeigen, dann die Startseite
  if (takeOidcPending() && me) await showWelcome();
  if (!me) return renderLogin();
  initSettings(me);

  // #/plans/<id>/content/… — platzierter Projektinhalt als eigene Seite
  if (/^#\/plans\/[^/]+\/content\//.test(location.hash) && (await placedPage())) return;
  const planMatch = location.hash.match(/^#\/plans\/([0-9a-f]{32})(?:\?[^#]*)?$/);
  if (planMatch) {
    try {
      return await openPlanView(app, planMatch[1], me);
    } catch (e) {
      app.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert">
        <h1>${t("plan.loadFailed")}</h1>
        <p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>
        <a href="#/">${t("nav.back")}</a></main></div>`;
      console.error(e);
      return;
    }
  }
  if (location.hash === "#/dashboard") return renderDashboardPage();
  if (location.hash === "#/archive" && me.is_manager) {
    const { renderArchive } = await import("./archive");
    return renderArchive(app, me);
  }
  if (location.hash === "#/trash") {
    const { renderTrash } = await import("./trash");
    return renderTrash(app, me);
  }
  const projMatch = location.hash.match(/^#\/projects(?:\/([0-9a-f]{32})(?:\/([a-z]+))?)?(?:\?[^#]*)?$/); // optionaler Deep-Link (?doc=, ?task=, ?note=, ?img=) – liest der jeweilige Tab selbst
  if (projMatch && !me.is_manager) return renderNotice(t("proj.noAccessTitle"), t("proj.noAccess"));
  if (projMatch) { // Projekte sehen nur Missionsplaner und Admin
    const { renderProjects } = await import("./projects");
    return renderProjects(app, me, projMatch[1], projMatch[2]);
  }
  const chatMatch = location.hash.match(/^#\/chat(?:\/([0-9a-f]{32}|system))?$/);
  if (chatMatch) {
    const { renderChat } = await import("./chat");
    return renderChat(app, me, chatMatch[1]);
  }
  const orbatMatch = location.hash.match(/^#\/orbat(?:\/([0-9a-f]{32}))?$/);
  if (orbatMatch && (me.is_manager || me.has_orbats)) {
    const { renderOrbatLibrary } = await import("./orbat");
    return renderOrbatLibrary(app, me, orbatMatch[1]);
  }

  const adminMatch = location.hash.match(/^#\/admin(?:\/(users|log|config|storage))?$/);
  const configMatch = location.hash.match(/^#\/admin\/config\/(catalogs|system)$/);
  if ((adminMatch || configMatch) && (me.grantable_roles.length || me.is_admin || me.can_manage_settings)) {
    if (configMatch) return renderAdmin(app, "config", configMatch[1] === "system" ? "system" : "catalogs");
    return renderAdmin(app, (adminMatch?.[1] as AdminSection) || "users");
  }
  return renderPlanList();
}

async function placedPage(): Promise<boolean> {
  const { renderPlacedPage } = await import("./placedView");
  return renderPlacedPage(app, location.hash);
}

function renderNotice(title: string, text: string, action = `<a href="#/">${t("nav.back")}</a>`): void {
  app.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert">
    <h1>${esc(title)}</h1><p class="muted">${esc(text)}</p>${action}</main></div>`;
}

/** Server gerade nicht erreichbar: von selbst wieder verbinden, sobald das Netz zurück ist. */
function renderOffline(): void {
  renderNotice(t("net.title"), t("net.text"), `<button type="button" class="primary" id="netRetry">${t("plans.wizardRetry")}</button>`);
  const again = () => {
    window.removeEventListener("online", again);
    void route();
  };
  window.addEventListener("online", again);
  app.querySelector("#netRetry")!.addEventListener("click", again);
}

// ─── Login ────────────────────────────────────────────────────────────────

/** sessionStorage-Merker: Anmeldung beim Anmeldedienst gestartet (der Server leitet danach ohne Kennzeichen auf / zurück). */
const OIDC_PENDING_KEY = "sidc_oidc_pending";

function markOidcPending(): void {
  try {
    sessionStorage.setItem(OIDC_PENDING_KEY, "1");
  } catch {
    /* sessionStorage gesperrt: dann ohne Begrüßung */
  }
}

/** Liest und löscht den Merker (auch bei abgebrochener Anmeldung, damit er nicht hängen bleibt). */
function takeOidcPending(): boolean {
  try {
    const pending = sessionStorage.getItem(OIDC_PENDING_KEY) === "1";
    sessionStorage.removeItem(OIDC_PENDING_KEY);
    return pending;
  } catch {
    return false;
  }
}

/** Begrüßung nach der Anmeldung über den Anmeldedienst: Logo animiert mittig mit Namen, danach kurze Pause. */
async function showWelcome(): Promise<void> {
  app.innerHTML = `
    <div class="workspace-shell login-page welcome-page" role="status" aria-label="SIDC – C2">
      <main class="login-main">
        <div class="login-brand welcome-brand">
          ${logoSvg(120, { animate: true })}
          <div><p class="login-name">SIDC – C2</p><p class="login-sub">Command &amp; Control</p></div>
        </div>
      </main>
    </div>`;
  await new Promise((resolve) => setTimeout(resolve, prefersReducedMotion() ? 600 : LOGO_ANIMATION_MS + 450));
}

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
    inactive: `<strong>${t("auth.inactiveTitle")}</strong><br>${t("auth.inactiveText")}`,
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
      <form class="login-form" id="loginForm" novalidate>
        <div class="field"><label for="u">${t("auth.username")}</label>
          <input id="u" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required /></div>
        <div class="field"><label for="p">${t("auth.password")}</label>
          <input id="p" name="password" type="password" autocomplete="current-password" required /></div>
        <p class="error login-error" id="err" role="alert"></p>
        <button class="primary" type="submit" id="go">${t("auth.login")}</button>
      </form>`;
  const oidcLink = emergencyOnly
    ? showLocal
      ? `<a class="login-back" href="/">${t("auth.backToOidc")}</a>`
      : providerText("auth.oidc", "button", 'type="button" class="primary login-oidc" id="oidcGo"')
    : oidc
      ? `${showLocal ? `<div class="login-or"><span>${t("auth.or")}</span></div>` : ""}${providerText("auth.oidc", "a", 'class="login-oidc" href="/auth/oidc/login"')}`
      : "";
  app.innerHTML = `
    <div class="workspace-shell login-page">
      <header class="login-tools">${themeSwitch()}${langSelect()}</header>
      <main class="login-main">
        <div class="login-brand">
          ${logoSvg(88, { animate: true })}
          <div><p class="login-name">SIDC – C2</p><p class="login-sub">Command &amp; Control</p></div>
        </div>
        <section class="login-card" aria-labelledby="loginTitle">
          <h1 id="loginTitle">${t("auth.login")}</h1>
          ${loginNotice(oidc)}
          ${showLocal ? localForm : ""}
          ${oidcLink}
        </section>
      </main>
      <footer class="login-legal sb-legal">
        <a href="#/impressum">${t("legal.imprint")}</a>
        <a href="#/datenschutz">${t("legal.privacy")}</a>
      </footer>
    </div>`;
  fillProviderTexts(app, providerName);
  wireLangSelect(app);
  wireThemeSwitch(app);

  const err = app.querySelector<HTMLElement>("#err");
  const go = app.querySelector<HTMLButtonElement>("#go");
  app.querySelector("#loginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!err || !go || go.disabled) return;
    const user = app.querySelector<HTMLInputElement>("#u")!;
    const pass = app.querySelector<HTMLInputElement>("#p")!;
    err.textContent = "";
    const empty = !user.value.trim() ? user : !pass.value ? pass : null;
    if (empty) {
      err.textContent = t(empty === user ? "auth.needUsername" : "auth.needPassword");
      empty.focus();
      return;
    }
    go.disabled = true;
    try {
      await api.login(user.value.trim(), pass.value);
      location.hash = "#/";
      route();
    } catch (e) {
      err.textContent = e instanceof ApiError ? e.message : t("auth.error");
      pass.select();
      pass.focus();
    } finally {
      go.disabled = false;
    }
  });
  app.querySelector("#oidcGo")?.addEventListener("click", () => {
    markOidcPending();
    location.href = "/auth/oidc/login";
  });
  app.querySelector("a.login-oidc")?.addEventListener("click", markOidcPending);
  if (showLocal) app.querySelector<HTMLInputElement>("#u")?.focus();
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
  if (!info) body = `<p class="error login-error" role="alert">${esc(failure)}</p><a class="login-back" href="/">${t("nav.back")}</a>`;
  else if (!info.valid) body = `<p class="error login-error" role="alert">${t("auth.linkFailedText")}</p><a class="login-back" href="/">${t("nav.back")}</a>`;
  else if (!info.owner_session)
    body = `<p>${t("auth.linkAccount").replace("{name}", account)}</p>
      <p class="error login-error" role="alert">${t("auth.linkLoginFirst")}</p>
      <div class="link-actions">
        <a class="login-oidc" href="/?local=1" target="_blank" rel="noopener">${t("auth.linkLocalLogin")}</a>
        <button type="button" class="primary" id="linkRetry">${t("auth.linkRetry")}</button>
      </div>`;
  else
    body = `<p>${t("auth.linkAccount").replace("{name}", account)}</p>
      ${providerText("auth.linkText", "p", 'class="muted"')}
      <div class="link-actions">${providerText("auth.linkGo", "button", 'type="button" class="primary" id="linkGo"')}</div>`;
  // Gleicher Rahmen wie die Anmeldeseite (Logo ohne Animation)
  app.innerHTML = `
    <div class="workspace-shell login-page link-page">
      <header class="login-tools">${themeSwitch()}${langSelect()}</header>
      <main class="login-main">
        <div class="login-brand">
          ${logoSvg(88)}
          <div><p class="login-name">SIDC – C2</p><p class="login-sub">Command &amp; Control</p></div>
        </div>
        <section class="login-card" aria-labelledby="linkTitle">
          <h1 id="linkTitle">${t("auth.linkTitle")}</h1>
          ${body}
        </section>
      </main>
      <footer class="login-legal sb-legal">
        <a href="#/impressum">${t("legal.imprint")}</a>
        <a href="#/datenschutz">${t("legal.privacy")}</a>
      </footer>
    </div>`;
  fillProviderTexts(app, providerName);
  wireLangSelect(app);
  wireThemeSwitch(app);
  app.querySelector("#linkRetry")?.addEventListener("click", () => void renderLink(code));
  app.querySelector("#linkGo")?.addEventListener("click", () => {
    // Code aus der Adresse nehmen, bevor es zum Anmeldedienst geht
    history.replaceState(null, "", "/");
    markOidcPending();
    location.href = "/auth/oidc/login";
  });
}

// ─── Dashboard ────────────────────────────────────────────────────────────

function renderDashboardPage(): void {
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("dashboard", { ...navAdmin(me!), username: me!.display_name || me!.username })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("nav.dashboard")}</strong>
      <span class="grow"></span>
      ${userMenu(me!)}
    </div>
    <main class="list plan-workspace" aria-labelledby="dashTitle">
      <header class="plan-workspace-heading"><h1 id="dashTitle">${t("nav.dashboard")}</h1></header>
      <div class="dash" id="dashboard"></div>
    </main>
    </div>
   </div>`;
  wireSidebar(app);
  void renderDashboard(app.querySelector<HTMLDivElement>("#dashboard")!, me!.is_manager);
}

// ─── Plan-Liste ───────────────────────────────────────────────────────────

async function renderPlanList(): Promise<void> {
  const [plans, maps, folders, projectPlans] = await Promise.all([
    api.plans(),
    api.maps().catch(() => []),
    api.folders().catch(() => []),
    api.plansInProjects().catch((): ProjectPlanItem[] => []),
  ]);
  const canCreate = me!.can_create_plans && maps.some((m) => m.status === "ready");
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("plans", { ...navAdmin(me!), username: me!.display_name || me!.username })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("plans.heading")}</strong>
      <span class="grow"></span>
      ${userMenu(me!)}
    </div>
    <main class="list plan-workspace" aria-labelledby="planWorkspaceTitle">
      <header class="plan-workspace-heading">
        <h1 id="planWorkspaceTitle">${t("common.overview")}</h1>
        ${canCreate ? `<button type="button" class="primary plan-create-open" id="planCreateOpen">${icon("plus", 16)} ${t("plans.new")}</button>` : ""}
      </header>
      ${
        canCreate ? "" : `<p class="plan-workspace-notice muted">${me!.can_create_plans ? t("plans.noMap") : t("plans.noPerm")}</p>`
      }
      <div class="plan-tree" id="planTree"></div>
    </main>
    </div>
   </div>`;
  wireSidebar(app);

  renderPlanTree(app.querySelector<HTMLDivElement>("#planTree")!, plans, folders, me!.can_create_plans, {
    user: { id: me!.id, isAdmin: me!.is_manager },
    projectPlans,
    emptyRootText: t(canCreate ? "folder.emptyRoot" : "plans.emptyList"),
    mapName: (id) => maps.find((m) => m.id === id)?.name ?? id,
    onChanged: () => renderPlanList(),
    onDeletePlan: async (p) => {
      if (await confirmDialog(t("plans.confirmDelete"), { danger: true, trash: true })) {
        try {
          await api.deletePlan(p.id);
        } catch (e) {
          toastError(e);
        }
        void renderPlanList();
      }
    },
    isManager: me!.is_manager,
  });

  const create = app.querySelector<HTMLButtonElement>("#planCreateOpen");
  create?.addEventListener("click", () => {
    openPlanCreate(create.closest<HTMLElement>(".workspace-shell")!, maps, folders);
  });
}

window.addEventListener("hashchange", route);
route();

// iOS ignoriert user-scalable=no: Seiten-Zoom per Pinch/Doppeltipp zusaetzlich unterbinden (Karte zoomt weiterhin selbst)
for (const ev of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(ev, (e) => e.preventDefault());
