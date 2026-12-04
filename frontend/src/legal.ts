// Impressum/Datenschutz — müssen jederzeit ohne Login erreichbar sein. Der Text
// kommt vom Admin (Konfiguration → Rechtliches, .md/.txt-Upload) und wird als
// Markdown angezeigt; ohne Upload steht dort ein Platzhalter.
// Angemeldet: im Arbeitsbereich mit Seitenleiste und Benutzermenü. Ohne Anmeldung: Rahmen der Anmeldeseite.
import { api, type Me } from "./api";
import { langSelect, t, wireLangSelect } from "./i18n";
import { logoSvg } from "./logo";
import { renderMarkdown } from "./md";
import { navAdmin, sidebar, themeSwitch, userMenu, wireSidebar, wireThemeSwitch } from "./ui";

export async function renderLegal(app: HTMLElement, page: "imprint" | "privacy"): Promise<void> {
  const title = page === "imprint" ? t("legal.imprint") : t("legal.privacy");
  const pending = page === "imprint" ? t("legal.imprintPending") : t("legal.privacyPending");
  const [{ content }, me] = await Promise.all([
    api.legal(page).catch(() => ({ content: null as string | null })),
    api.me().catch((): Me | null => null),
  ]);
  const body = content ? `<div class="legal-text">${renderMarkdown(content)}</div>` : `<p class="muted">${pending}</p>`;

  if (me) {
    app.innerHTML = `
     <div class="shell workspace-shell">
      ${sidebar(null, { ...navAdmin(me), username: me.display_name || me.username, isMissionBuilder: me.is_mission_builder_effective })}
      <div class="shell-main">
        <div class="topbar"><strong>${title}</strong><span class="grow"></span>${userMenu(me)}</div>
        <main class="plan-workspace legal-workspace" aria-labelledby="legalTitle">
          <header class="plan-workspace-heading"><h1 id="legalTitle" tabindex="-1">${title}</h1></header>
          ${body}
        </main>
      </div>
     </div>`;
    wireSidebar(app);
    return;
  }

  const other = page === "imprint" ? `<a href="#/datenschutz">${t("legal.privacy")}</a>` : `<a href="#/impressum">${t("legal.imprint")}</a>`;
  app.innerHTML = `
    <div class="workspace-shell login-page legal-page">
      <header class="login-tools">${themeSwitch()}${langSelect()}</header>
      <main class="login-main">
        <a class="login-brand legal-brand" href="#/" aria-label="SIDC – C2">
          ${logoSvg(56)}
          <div><p class="login-name">SIDC – C2</p><p class="login-sub">Command &amp; Control</p></div>
        </a>
        <section class="login-card legal-card" aria-labelledby="legalTitle">
          <h1 id="legalTitle">${title}</h1>
          ${body}
          <a class="login-back" href="#/">${t("nav.back")}</a>
        </section>
      </main>
      <footer class="login-legal sb-legal">${other}</footer>
    </div>`;
  wireLangSelect(app);
  wireThemeSwitch(app);
}
