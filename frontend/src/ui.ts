// Kleine UI-Helfer, damit die innerHTML-Templates nicht dupliziert werden.
import { icon } from "./icons";
import { logoSvg } from "./logo";
import { getPalette, getTheme, PALETTES, setPalette, setTheme, type Palette, type ThemeChoice } from "./theme";
import { t } from "./i18n";
import { esc } from "./esc";
import { api } from "./api";

let hintId = 0;

export function setLoadingHint(host: HTMLElement): void {
  const hint = document.createElement("span");
  hint.setAttribute("data-delayed-loading", "");
  hint.textContent = t("common.loading");
  host.replaceChildren(hint);
}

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

/** Palettenwahl des hellen Designs (Farbname nach Akzent). Wird via wirePaletteSwitch(root) verdrahtet; bei dunklem Design per CSS ausgeblendet. */
export function paletteSwitch(): string {
  const cur = getPalette();
  return `<div class="palette-row"><div class="palette-switch" role="group" aria-label="${t("palette.label")}">${PALETTES.map(
    (p) => `<button type="button" class="pal-btn" data-palette="${p}" aria-pressed="${cur === p}"><span class="pal-sw" aria-hidden="true"></span>${esc(t(`palette.${p}`))}</button>`,
  ).join("")}</div></div>`;
}

export function wirePaletteSwitch(root: ParentNode): void {
  const btns = root.querySelectorAll<HTMLButtonElement>(".pal-btn");
  btns.forEach((b) =>
    b.addEventListener("click", () => {
      setPalette(b.dataset.palette as Palette);
      btns.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    }),
  );
}

/** sessionStorage-Merker: gerade abgemeldet (die Anmeldeseite zeigt dann den Hinweis zu AUTH-R-012). */
export const LOGGED_OUT_KEY = "sidc_logged_out";

/** Sitzung im Tool beenden und zur Anmeldeseite. */
const REPO_URL = "https://github.com/GerSkyking/SIDC---C2---Command-Control";

/** Benutzermenü oben rechts: Name, Konto, Einstellungen, Abmelden. */
export function userMenu(me: { username: string; display_name?: string | null; role: string }): string {
  const name = me.display_name || me.username;
  return `<div class="user-menu">
    <button type="button" class="user-menu-btn" aria-haspopup="menu" aria-expanded="false" title="${t("settings.openAccount")}"
      aria-label="${t("settings.openAccount")}: ${esc(name)}">${icon("users", 16)}<span class="user-menu-name">${esc(name)}</span>${icon("chevronDown", 14)}</button>
    <div class="tree-menu user-menu-pop" popover role="menu" aria-label="${t("settings.openAccount")}">
      <div class="user-menu-head"><strong>${esc(name)}</strong><span class="muted">${esc(me.username)} · ${esc(me.role)}</span></div>
      <button type="button" role="menuitem" data-open-account>${icon("users", 16)}<span>${t("settings.tabAccount")}</span></button>
      <button type="button" role="menuitem" data-open-settings>${icon("settings", 16)}<span>${t("settings.title")}</span></button>
      <button type="button" role="menuitem" class="danger" data-logout>${icon("logout", 16)}<span>${t("auth.logout")}</span></button>
    </div>
  </div>`;
}

export function wireUserMenu(root: ParentNode): void {
  const btn = root.querySelector<HTMLButtonElement>(".user-menu-btn");
  const menu = root.querySelector<HTMLElement>(".user-menu-pop");
  if (!btn || !menu) return;
  btn.popoverTargetElement = menu;
  menu.addEventListener("toggle", (e) => {
    const open = (e as ToggleEvent).newState === "open";
    btn.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const a = btn.getBoundingClientRect();
    const w = menu.getBoundingClientRect().width;
    const zoom = menu.offsetWidth ? w / menu.offsetWidth : 1;
    menu.style.top = `${(a.bottom + 4) / zoom}px`;
    menu.style.left = `${Math.max(8, Math.min(a.right, window.innerWidth - 8) - w) / zoom}px`;
    menu.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  });
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const j = e.key === "ArrowDown" ? (i + 1) % items.length : e.key === "ArrowUp" ? (i - 1 + items.length) % items.length
      : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault();
    items[j].focus();
  });
  menu.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("button")) return;
    menu.hidePopover();
    btn.focus({ preventScroll: true });
  });
  menu.querySelector("[data-logout]")!.addEventListener("click", logoutAndReload);
}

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
export function navAdmin(me: { role: string; is_staff?: boolean; can_manage_maps_effective?: boolean; permissions?: string[] }): {
  isAdmin: boolean;
  isStaff: boolean;
  isFullAdmin: boolean;
  canLog: boolean;
  canStorage: boolean;
  canProjects: boolean;
  canOrbat: boolean;
} {
  const isStaff = !!me.is_staff || me.role === "admin";
  const has = (p: string) => !!me.permissions?.includes(p);
  // Log/Speicher nach funktionaler Berechtigung (admin.logs / admin.storage), nicht nach Rollenname
  const canLog = me.permissions ? has("admin.logs") : me.role === "admin";
  const canStorage = me.permissions ? has("admin.storage") : isStaff;
  return {
    isAdmin: isStaff || !!me.can_manage_maps_effective, isStaff, isFullAdmin: me.role === "admin", canLog, canStorage,
    // Projekte/ORBAT: Server erzwingt projects.access / orbat.access; ohne Rechteliste (Altstand) bleibt alles sichtbar
    canProjects: me.permissions ? has("projects.access") : true, canOrbat: me.permissions ? has("orbat.access") : false,
  };
}

/** Linke Navigationsleiste für die Nicht-Karten-Ansichten. */
export function sidebar(
  active: NavSection | null,
  opts: { isAdmin: boolean; isStaff?: boolean; isFullAdmin?: boolean; canLog?: boolean; canStorage?: boolean; canProjects?: boolean; canOrbat?: boolean; username: string; isMissionBuilder?: boolean },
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
      ${item("plans", "map", t("nav.plans"), "#/")}
      ${opts.canProjects ?? true ? item("projects", "folder", t("nav.projects"), "#/projects") : ""}
      ${item("chat", "channel", t("nav.chat"), "#/chat")}
      ${item("trash", "trash", t("nav.trash"), "#/trash")}
      ${
        opts.canOrbat ?? opts.isMissionBuilder
          ? `<div class="sb-group">${t("mb.section")}</div>` +
            item("orbat", "groups", t("nav.orbat"), "#/orbat", true)
          : ""
      }
      ${
        opts.isAdmin
          ? `<div class="sb-group">${t("nav.admin")}</div>` +
            (opts.isStaff ? item("users", "users", t("admin.usersGroups"), "#/admin/users", true) : "") +
            (opts.canLog ?? opts.isFullAdmin ? item("log", "audit", t("admin.log"), "#/admin/log", true) : "") +
            (opts.canStorage ?? opts.isStaff ? item("storage", "download", t("admin.storage"), "#/admin/storage", true) : "") +
            item("config", "settings", t("admin.config"), "#/admin/config", true)
          : ""
      }
    </div>
    <div class="sb-foot">
      <div class="sb-legal">
        <a href="#/impressum">${t("legal.imprint")}</a>
        <a href="#/datenschutz">${t("legal.privacy")}</a>
        <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>
      </div>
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
  wireUserMenu(root); // jede Arbeitsseite hat Seitenleiste und Kopfleiste mit Benutzermenü
}
