import { setLoadingHint } from "./ui";
import { api, type AuditRow } from "./api";
import { esc } from "./esc";
import { getLang, t } from "./i18n";
import { icon } from "./icons";

const PAGE_SIZE = 30;
const FILTERS = [
  ["", "all"], ["login.", "login"], ["oidc.", "oidc"], ["login.fail", "failures"],
  ["user.", "users"], ["group.", "groups"], ["plan.", "plans"], ["project.", "projects"],
  ["map.", "maps"], ["orbat.", "orbat"],
];
const ACTIONS = new Set([
  "login.ok", "login.fail", "logout", "user.create", "user.delete", "group.create", "group.update",
  "group.delete", "plan.create", "plan.delete", "plan.restore", "project.create", "project.update",
  "project.delete", "map.import", "map.update", "map.delete", "orbat.import",
]);
const DETAIL_KEYS = new Set(["ip", "name", "username", "method", "reason", "count", "archived"]);

export function adminLogHtml(): string {
  return `<main class="plan-workspace admin-workspace audit-workspace" aria-labelledby="adminTitle">
    <header class="plan-workspace-heading">
      <h1 id="adminTitle">${t("common.overview")}</h1>
      <button type="button" data-audit-refresh>${t("audit.refresh")}</button>
    </header>
    <div class="audit-presets" role="group" aria-label="${t("audit.quickFilters")}">
      ${FILTERS.map(([prefix, label]) => `<button type="button" data-audit-prefix="${prefix}" aria-pressed="${!prefix}">${t("audit.filter." + label)}</button>`).join("")}
    </div>
    <form class="audit-filter">
      <label>${t("audit.prefix")} <input name="action" placeholder="plan.create" /></label>
      <label>${t("auth.username")} <input name="user" autocomplete="off" /></label>
      <button type="submit">${t("admin.logFilter")}</button>
    </form>
    <p class="plan-workspace-notice muted" role="status" data-audit-status hidden></p>
    <div class="audit-error" data-audit-error hidden>
      <p class="plan-workspace-notice error" role="alert">${t("audit.loadError")}</p>
      <button type="button" data-audit-retry>${t("plans.wizardRetry")}</button>
    </div>
    <div class="audit-list" data-audit-list hidden></div>
    <button type="button" data-audit-more hidden>${t("admin.logMore")}</button>
  </main>`;
}

function auditRow(entry: AuditRow, date: Intl.DateTimeFormat): string {
  const { action, user, target, detail, ts } = entry;
  const label = ACTIONS.has(action) ? t("audit.action." + action) : action;
  const name = typeof detail.name === "string" && detail.name !== target ? detail.name : "";
  const instant = new Date(ts);
  const time = Number.isNaN(instant.getTime()) ? ts : date.format(instant);
  const fields = [
    [t("audit.eventCode"), action], [t("audit.target"), target || "—"],
    ...Object.entries(detail).map(([key, value]) => [
      DETAIL_KEYS.has(key) ? t("audit.detail." + key) : key,
      value === null ? "—" : typeof value === "object" ? JSON.stringify(value, null, 2) : String(value),
    ]),
  ];
  return `<details class="audit-entry">
    <summary>
      <strong>${esc(label)}</strong>
      <span class="muted">${esc(user)}${name || target ? ` · ${esc(name || target)}` : ""}</span>
      <time class="muted" datetime="${esc(ts)}">${esc(time)}</time>
      ${icon("chevron", 14)}
    </summary>
    <dl>${fields.map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>
  </details>`;
}

export function mountAdminLog(app: HTMLElement): void {
  const page = app.querySelector<HTMLElement>(".audit-workspace")!;
  const form = page.querySelector<HTMLFormElement>("form")!;
  const action = form.querySelector<HTMLInputElement>('[name="action"]')!;
  const user = form.querySelector<HTMLInputElement>('[name="user"]')!;
  const list = page.querySelector<HTMLElement>("[data-audit-list]")!;
  const status = page.querySelector<HTMLElement>("[data-audit-status]")!;
  const error = page.querySelector<HTMLElement>("[data-audit-error]")!;
  const retry = page.querySelector<HTMLButtonElement>("[data-audit-retry]")!;
  const more = page.querySelector<HTMLButtonElement>("[data-audit-more]")!;
  const presets = page.querySelectorAll<HTMLButtonElement>("[data-audit-prefix]");
  const date = new Intl.DateTimeFormat(getLang(), { dateStyle: "medium", timeStyle: "short" });
  let active = { action: "", user: "" };
  let offset = 0;
  let generation = 0;
  let retryAppend = false;

  async function load(append: boolean): Promise<void> {
    const request = ++generation;
    const start = append ? offset : 0;
    retryAppend = append;
    error.hidden = true;
    status.hidden = false;
    setLoadingHint(status);
    list.setAttribute("aria-busy", "true");
    more.disabled = true;
    if (!append) {
      list.replaceChildren();
      list.hidden = true;
      more.hidden = true;
    }
    try {
      const { items } = await api.adminAudit({ ...active, limit: PAGE_SIZE + 1, offset: start });
      if (request !== generation || !page.isConnected) return;
      const rows = items.slice(0, PAGE_SIZE);
      list.insertAdjacentHTML("beforeend", rows.map((row) => auditRow(row, date)).join(""));
      list.hidden = !list.children.length;
      offset = start + rows.length;
      more.hidden = items.length <= PAGE_SIZE;
      status.textContent = t(rows.length || append ? "audit.loaded" : "audit.empty").replace("{n}", String(offset));
      if (append && !rows.length) status.textContent = t("audit.end");
    } catch {
      if (request !== generation || !page.isConnected) return;
      status.hidden = true;
      more.hidden = true;
      error.hidden = false;
    } finally {
      if (request === generation && page.isConnected) {
        list.removeAttribute("aria-busy");
        more.disabled = false;
      }
    }
  }

  function applyFilters(): void {
    active = { action: action.value.trim(), user: user.value.trim() };
    for (const button of presets) {
      button.setAttribute("aria-pressed", String(button.dataset.auditPrefix === active.action));
    }
    void load(false);
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); applyFilters(); });
  for (const button of presets) button.addEventListener("click", () => {
    action.value = button.dataset.auditPrefix!;
    applyFilters();
  });
  page.querySelector("[data-audit-refresh]")!.addEventListener("click", applyFilters);
  retry.addEventListener("click", () => void load(retryAppend));
  more.addEventListener("click", () => void load(true));
  void load(false);
}
