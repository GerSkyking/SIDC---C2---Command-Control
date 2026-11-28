import { api, type MapStorageRow, type ProjectStorageRow } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { icon } from "./icons";
import { fmtBytes } from "./projectUtil";
import { hoverHint } from "./ui";

export function adminStorageHtml(): string {
  return `<main class="plan-workspace admin-workspace storage-workspace" aria-labelledby="adminTitle">
    <header class="plan-workspace-heading"><h1 id="adminTitle" tabindex="-1">${t("common.overview")}</h1></header>
    <p class="plan-workspace-notice muted" role="status" data-storage-loading>${t("common.loading")}</p>
    <div data-storage-error hidden>
      <p class="plan-workspace-notice error" role="alert">${t("admin.storage.loadError")}</p>
      <button type="button" data-storage-retry>${t("plans.wizardRetry")}</button>
    </div>
    <section class="storage-list" data-storage-content aria-labelledby="storage-total" hidden></section>
  </main>`;
}

function metric(label: string, value: string | number): string {
  return `<div><dt>${t("admin.storage." + label)}</dt><dd>${value}</dd></div>`;
}

function storageRow(symbol: string, name: string, bytes: number, expandable = false): string {
  return `<span class="storage-name">${icon(symbol, 16)}<span>${esc(name)}</span></span>
    <strong class="storage-size">${fmtBytes(bytes)}</strong>
    ${expandable ? icon("chevron", 14) : ""}`;
}

function storageContent(projects: ProjectStorageRow[], maps: MapStorageRow[]): string {
  const projectTotal = projects.reduce((sum, row) => sum + row.total_bytes, 0);
  const mapTotal = maps.reduce((sum, row) => sum + row.bytes, 0);
  return `<header class="storage-row storage-overview">
        <div class="admin-section-title" data-storage-heading><h2 id="storage-total" class="admin-section-h">${t("admin.storage.grand")}</h2></div>
        <strong class="storage-size">${fmtBytes(projectTotal + mapTotal)}</strong>
    </header>
    <section aria-labelledby="storage-projects">
      <div class="storage-row storage-section-head">
        <h3 id="storage-projects">${t("admin.storage.projects")}</h3><span class="storage-size">${fmtBytes(projectTotal)}</span>
      </div>
      ${projects.length ? `<ul class="storage-items">${projects.map((row) => `<li><details class="storage-entry">
        <summary class="storage-row">${storageRow("compass", row.name, row.total_bytes, true)}</summary>
        <dl class="storage-metrics">
          ${metric("images", fmtBytes(row.images_bytes))}
          ${metric("docs", fmtBytes(row.docs_bytes))}
          ${metric("plans", row.plans_count)}
        </dl>
      </details></li>`).join("")}</ul>` : `<p class="tree-empty">${t("admin.storage.empty")}</p>`}
    </section>
    <section aria-labelledby="storage-maps">
      <div class="storage-row storage-section-head">
        <h3 id="storage-maps">${t("admin.storage.maps")}</h3><span class="storage-size">${fmtBytes(mapTotal)}</span>
      </div>
      ${maps.length ? `<ul class="storage-items">${maps.map((row) => `<li class="storage-row">${storageRow("map", row.name, row.bytes)}</li>`).join("")}</ul>` : `<p class="tree-empty">${t("admin.storage.mapsEmpty")}</p>`}
    </section>`;
}

export function mountAdminStorage(app: HTMLElement): void {
  const page = app.querySelector<HTMLElement>(".storage-workspace")!;
  const loading = page.querySelector<HTMLElement>("[data-storage-loading]")!;
  const error = page.querySelector<HTMLElement>("[data-storage-error]")!;
  const content = page.querySelector<HTMLElement>("[data-storage-content]")!;
  const retry = page.querySelector<HTMLButtonElement>("[data-storage-retry]")!;

  async function load(): Promise<void> {
    const restoreFocus = document.activeElement === retry;
    loading.hidden = false;
    retry.disabled = true;
    error.hidden = true;
    try {
      const [projects, maps] = await Promise.all([api.adminProjectStorage(), api.adminMapStorage()]);
      if (!page.isConnected) return;
      content.innerHTML = storageContent(projects, maps);
      content.querySelector("[data-storage-heading]")!.append(hoverHint(t("admin.storage.hint")));
      content.hidden = false;
      if (restoreFocus) page.querySelector<HTMLElement>("#adminTitle")?.focus();
    } catch {
      if (!page.isConnected) return;
      error.hidden = false;
      retry.disabled = false;
      if (restoreFocus) retry.focus();
    } finally {
      loading.hidden = true;
    }
  }
  retry.addEventListener("click", () => void load());
  void load();
}
