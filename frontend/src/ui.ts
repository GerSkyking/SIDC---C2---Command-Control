// Kleine UI-Helfer, damit die innerHTML-Templates nicht dupliziert werden.
import { icon } from "./icons";
import { logoSvg } from "./logo";
import { getTheme, setTheme, type ThemeChoice } from "./theme";
import { t } from "./i18n";
import { esc } from "./esc";
import { api } from "./api";

let hintId = 0;

export function creationChoice(name: string, value: string, label: string, checked = false, attributes = ""): string {
  return `<label class="plan-create-choice"><input type="radio" name="${esc(name)}" value="${esc(value)}" ${checked ? "checked" : ""} ${attributes} />
    <span>${esc(label)}</span></label>`;
}

export function hoverHint(text: string): HTMLElement {
  const hint = document.createElement("span");
  hint.className = "ui-hint";
  const id = `ui-hint-${++hintId}`;
  hint.innerHTML = `<button type="button" class="ui-hint-trigger" aria-label="${t("common.hint")}" aria-describedby="${id}">${icon("help", 16)}</button>
    <span class="ui-hint-text" id="${id}" role="tooltip">${esc(text)}</span>`;
  const button = hint.querySelector("button")!;
  const tip = hint.querySelector<HTMLElement>(".ui-hint-text")!;
  const show = () => {
    hint.removeAttribute("data-dismissed");
    if (hint.hasAttribute("data-open")) return;
    hint.setAttribute("data-open", "");
    const anchor = button.getBoundingClientRect();
    const width = tip.offsetWidth;
    tip.style.setProperty("--hint-left", `${Math.max(8, Math.min(anchor.left, innerWidth - width - 8))}px`);
    const top = anchor.bottom + tip.offsetHeight + 8 <= innerHeight
      ? anchor.bottom
      : anchor.top - tip.offsetHeight;
    tip.style.setProperty("--hint-top", `${Math.max(8, top)}px`);
  };
  const hide = () => { hint.removeAttribute("data-open"); };
  hint.addEventListener("pointerenter", (event) => { if (event.pointerType === "mouse") show(); });
  hint.addEventListener("pointerleave", () => { if (document.activeElement !== button) hide(); });
  button.addEventListener("focus", show);
  button.addEventListener("click", () => { button.focus(); show(); });
  button.addEventListener("blur", hide);
  button.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !hint.hasAttribute("data-dismissed")) {
      event.preventDefault();
      event.stopPropagation();
      hide();
      hint.setAttribute("data-dismissed", "");
    }
  });
  return hint;
}

// Schmale Bildschirme: die Topbar zeigt nur das Wichtigste, der Menü-Knopf klappt den Rest über der Karte auf.
// Die Karte behält dabei ihre Höhe (die sync-Funktionen überspringen die Messung, solange das Menü offen ist).
export function wireTopbarMenu(topbar: HTMLElement): void {
  const btn = topbar.querySelector<HTMLElement>("#tbMore");
  if (!btn) return;
  btn.addEventListener("click", () => topbar.classList.toggle("tb-open"));
  // Tipp auf die Karte schließt das Menü wieder
  document.getElementById("map")?.addEventListener("pointerdown", () => topbar.classList.remove("tb-open"));
}

export function iconBtn(
  name: string,
  opts: { title?: string; id?: string; active?: boolean; data?: Record<string, string>; cls?: string } = {},
): string {
  const attrs = [
    opts.id ? `id="${opts.id}"` : "",
    `class="icon-btn ${opts.active ? "active" : ""} ${opts.cls ?? ""}"`,
    opts.title ? `title="${opts.title}" aria-label="${opts.title}"` : "",
    ...Object.entries(opts.data ?? {}).map(([k, v]) => `data-${k}="${v}"`),
  ]
    .filter(Boolean)
    .join(" ");
  return `<button type="button" ${attrs}>${icon(name)}</button>`;
}

/** 3-Wege-Theme-Schalter. Wird via wireThemeSwitch(root) verdrahtet. */
export function themeSwitch(): string {
  const cur = getTheme();
  const opt = (v: ThemeChoice, ic: string, label: string) =>
    `<button type="button" class="seg-btn ${cur === v ? "active" : ""}" data-theme-set="${v}" title="${label}" aria-label="${label}">${icon(ic, 16)}</button>`;
  return `<div class="segmented theme-switch" role="group" aria-label="${t("theme.label")}">
    ${opt("dark", "moon", t("theme.dark"))}
    ${opt("light", "sun", t("theme.light"))}
    ${opt("system", "monitor", t("theme.system"))}
  </div>`;
}

export function wireThemeSwitch(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("[data-theme-set]").forEach((b) =>
    b.addEventListener("click", () => {
      setTheme(b.dataset.themeSet as ThemeChoice);
      root.querySelectorAll<HTMLButtonElement>("[data-theme-set]").forEach((x) =>
        x.classList.toggle("active", x.dataset.themeSet === b.dataset.themeSet),
      );
    }),
  );
}

/** sessionStorage-Merker: gerade abgemeldet (die Anmeldeseite zeigt dann den Hinweis zu AUTH-R-012). */
export const LOGGED_OUT_KEY = "sidc_logged_out";

/** Sitzung im Tool beenden und zur Anmeldeseite. */
export async function logoutAndReload(): Promise<void> {
  await api.logout().catch(() => {});
  try {
    sessionStorage.setItem(LOGGED_OUT_KEY, "1");
  } catch {
    /* sessionStorage gesperrt */
  }
  location.hash = "#/";
  location.reload();
}

export type NavSection = "plans" | "trash" | "users" | "log" | "config" | "storage" | "orbat" | "projects" | "chat";

/** Sichtbarkeit des Admin-Bereichs je Rolle: Staff (Admin/Techniker) sieht Benutzer + Speicher, nur Admin das Log,
 *  Kartenverwalter nur die Konfiguration (Karten). */
export function navAdmin(me: { role: string; is_staff?: boolean; can_manage_maps_effective?: boolean }): {
  isAdmin: boolean;
  isStaff: boolean;
  isFullAdmin: boolean;
} {
  const isStaff = !!me.is_staff || me.role === "admin";
  return { isAdmin: isStaff || !!me.can_manage_maps_effective, isStaff, isFullAdmin: me.role === "admin" };
}

/** Linke Navigationsleiste für die Nicht-Karten-Ansichten. */
export function sidebar(
  active: NavSection,
  opts: { isAdmin: boolean; isStaff?: boolean; isFullAdmin?: boolean; username: string; isMissionBuilder?: boolean },
): string {
  const collapsed = localStorage.getItem("sidc_sidebar") === "1";
  const item = (id: NavSection, ic: string, label: string, href: string, sub = false) =>
    `<a class="sb-item ${sub ? "sb-sub" : ""} ${active === id ? "active" : ""}" href="${href}" title="${label}" aria-label="${label}" ${active === id ? 'aria-current="page"' : ""}>${icon(ic)}<span>${label}</span>${id === "chat" ? '<i class="sb-badge" id="sbBadge" hidden></i>' : ""}</a>`;
  return `<nav class="sidebar ${collapsed ? "collapsed" : ""}" id="sidebar" aria-label="${t("nav.menu")}">
    <div class="sb-top">
      <a class="sb-home" href="#/" title="SIDC – C2" aria-label="SIDC – C2">${logoSvg(36)}<span class="sb-brand">SIDC – C2</span></a>
      <button class="sb-toggle icon-btn" id="sbToggle" title="${t("common.menu")}" aria-label="${t("common.menu")}">${icon("chevron")}</button>
    </div>
    <div class="sb-nav">
      ${item("plans", "plan", t("nav.plans"), "#/")}
      ${item("projects", "folder", t("nav.projects"), "#/projects")}
      ${item("chat", "channel", t("nav.chat"), "#/chat")}
      ${item("trash", "trash", t("nav.trash"), "#/trash")}
      ${
        opts.isMissionBuilder
          ? `<div class="sb-group">${t("mb.section")}</div>` +
            item("orbat", "groups", t("nav.orbat"), "#/orbat", true)
          : ""
      }
      ${
        opts.isAdmin
          ? `<div class="sb-group">${t("nav.admin")}</div>` +
            (opts.isStaff ? item("users", "users", t("admin.usersGroups"), "#/admin/users", true) : "") +
            (opts.isFullAdmin ? item("log", "audit", t("admin.log"), "#/admin/log", true) : "") +
            (opts.isStaff ? item("storage", "download", t("admin.storage"), "#/admin/storage", true) : "") +
            item("config", "settings", t("admin.config"), "#/admin/config", true)
          : ""
      }
    </div>
    <div class="sb-foot">
      <button type="button" class="sb-user" data-open-account title="${t("settings.openAccount")}" aria-label="${t("settings.openAccount")}: ${esc(opts.username)}">${icon("users", 16)}<span>${esc(opts.username)}</span></button>
      <div class="sb-legal">
        <a href="#/impressum">${t("legal.imprint")}</a>
        <a href="#/datenschutz">${t("legal.privacy")}</a>
      </div>
      <button class="sb-item sb-logout" id="sbLogout" title="${t("auth.logout")}">${icon("logout")}<span>${t("auth.logout")}</span></button>
    </div>
  </nav>`;
}

export function wireSidebar(root: ParentNode): void {
  const sb = root.querySelector<HTMLElement>("#sidebar");
  const shell = sb?.closest<HTMLElement>(".shell");
  const isOpen = () => shell?.classList.contains("sb-open");
  root.querySelector("#sbToggle")?.addEventListener("click", () => {
    const now = sb?.classList.toggle("collapsed");
    try {
      localStorage.setItem("sidc_sidebar", now ? "1" : "0");
    } catch {
      /* ignore */
    }
  });
  // Schmale Bildschirme: Seitenleiste ist ein Schub-Menü mit Text; Knopf in der Topbar öffnet es
  const burger = document.createElement("button");
  burger.type = "button";
  burger.className = "icon-btn sb-burger";
  burger.title = t("nav.menu");
  burger.innerHTML = icon("menu");
  burger.setAttribute("aria-controls", "sidebar");
  burger.setAttribute("aria-expanded", "false");
  const shut = () => {
    shell?.classList.remove("sb-open");
    burger.setAttribute("aria-expanded", "false");
    burger.focus();
  };
  burger.addEventListener("click", () => {
    if (isOpen()) {
      shut();
      return;
    }
    shell?.classList.add("sb-open");
    burger.setAttribute("aria-expanded", "true");
    (sb?.querySelector<HTMLElement>(".sb-item.active") ??
      sb?.querySelector<HTMLElement>(".sb-item"))?.focus();
  });
  shell?.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      shut();
    }
  });
  const bar = root.querySelector(".shell-main > .topbar");
  if (bar) bar.prepend(burger);
  else root.querySelector(".shell-main")?.prepend(burger);
  const scrim = document.createElement("div");
  scrim.className = "sb-scrim";
  scrim.addEventListener("click", shut);
  sb?.after(scrim);
  sb?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("a") && isOpen()) shut();
  });
  // Ungelesen-Zähler (Chat + System-Feed)
  const badge = root.querySelector<HTMLElement>("#sbBadge");
  if (badge) {
    const tick = async () => {
      if (!badge.isConnected) {
        window.clearInterval(timer);
        window.removeEventListener("chat-unread-changed", tick);
        return;
      }
      if (document.hidden) return;
      try {
        const u = await api.chatUnread();
        badge.textContent = u.total > 99 ? "99+" : String(u.total);
        badge.hidden = u.total === 0;
      } catch {
        /* ignore */
      }
    };
    const timer = window.setInterval(tick, 10000);
    window.addEventListener("chat-unread-changed", tick);
    void tick();
  }
  root.querySelector("#sbLogout")?.addEventListener("click", logoutAndReload);
}
