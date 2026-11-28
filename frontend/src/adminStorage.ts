import { api, type MapStorageRow, type ProjectStorageRow, type StorageFilesystem } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { icon } from "./icons";
import { fmtBytes } from "./projectUtil";
import { hoverHint } from "./ui";

export function adminStorageHtml(): string {
  return `<main class="plan-workspace admin-workspace storage-workspace" aria-labelledby="adminTitle">
    <header class="plan-workspace-heading"><h1 id="adminTitle" tabindex="-1">${t("common.overview")}</h1></header>
    <div class="storage-loading" data-storage-loading>
      <p class="muted" role="status">${t("common.loading")}</p>
      <div class="storage-loading-track" aria-hidden="true"></div>
    </div>
    <div data-storage-error hidden>
      <p class="plan-workspace-notice error" role="alert">${t("admin.storage.loadError")}</p>
      <button type="button" data-storage-retry>${t("plans.wizardRetry")}</button>
    </div>
    <div class="admin-lists" data-storage-content hidden></div>
  </main>`;
}

function metric(label: string, value: string | number): string {
  return `<div><dt>${t("admin.storage." + label)}</dt><dd>${value}</dd></div>`;
}

function systemStorage(filesystems: StorageFilesystem[]): string {
  return `<section aria-labelledby="storage-system">
    <div class="admin-section-head storage-section-head">
      <div class="admin-section-title" data-system-heading><h2 id="storage-system" class="admin-section-h">${t("admin.storage.system")}</h2></div>
    </div>
    <div class="storage-list storage-system">
      ${filesystems.length ? filesystems.map((fs) => {
        const areas = fs.areas.map((area) => t("admin.storage." + area)).join(" / ");
        const usedShare = Math.max(0, Math.min(1, fs.used_bytes / fs.total_bytes));
        const appShare = fs.used_bytes > 0 ? Math.max(0, Math.min(1, fs.app_bytes / fs.used_bytes)) : 0;
        return `<div class="storage-filesystem">
          <div class="storage-system-line">
            <strong>${esc(areas)}</strong>
            <span><strong>${fmtBytes(fs.used_bytes)}</strong> ${t("admin.storage.used")}</span>
          </div>
          <div class="storage-capacity" aria-hidden="true">
            <span class="storage-used" style="--storage-used:${usedShare * 100}%">
              ${appShare > 0 ? `<span class="storage-app" style="--storage-app:${appShare * 100}%"></span>` : ""}
            </span>
          </div>
          <div class="storage-system-line storage-system-meta muted">
            <span>${fmtBytes(fs.available_bytes)} ${t("admin.storage.available")}</span><span>${fmtBytes(fs.total_bytes)} ${t("admin.storage.total").toLocaleLowerCase()}</span>
          </div>
          <p class="storage-app-legend"><span aria-hidden="true"></span>${t("admin.storage.appShare")} <strong>${fmtBytes(fs.app_bytes)}</strong></p>
        </div>`;
      }).join("") : `<p class="tree-empty">${t("admin.storage.capacityUnavailable")}</p>`}
    </div>
  </section>`;
}

function storageContent(projects: ProjectStorageRow[], maps: MapStorageRow[], filesystems: StorageFilesystem[]): string {
  const projectTotal = projects.reduce((sum, row) => sum + row.total_bytes, 0);
  const mapTotal = maps.reduce((sum, row) => sum + row.bytes, 0);
  return `${systemStorage(filesystems)}
    <section class="storage-total" aria-labelledby="storage-total">
      <div class="admin-section-head storage-section-head">
        <div class="admin-section-title" data-storage-heading><h2 id="storage-total" class="admin-section-h">${t("admin.storage.grand")}</h2></div>
        <strong>${fmtBytes(projectTotal + mapTotal)}</strong>
      </div>
    </section>
    <section aria-labelledby="storage-maps">
      <div class="admin-section-head storage-section-head">
        <h2 id="storage-maps" class="admin-section-h">${t("admin.storage.maps")}</h2><strong>${fmtBytes(mapTotal)}</strong>
      </div>
      ${maps.length ? `<ul class="storage-list">${maps.map((row) => `<li class="storage-row">
        <span class="storage-name">${icon("map", 16)}<span>${esc(row.name)}</span></span>
        <strong class="storage-size">${fmtBytes(row.bytes)}</strong>
      </li>`).join("")}</ul>` : `<p class="tree-empty">${t("admin.storage.mapsEmpty")}</p>`}
    </section>
    <section aria-labelledby="storage-projects">
      <div class="admin-section-head storage-section-head">
        <h2 id="storage-projects" class="admin-section-h">${t("admin.storage.projects")}</h2><strong>${fmtBytes(projectTotal)}</strong>
      </div>
      ${projects.length ? `<ul class="storage-list">${projects.map((row) => `<li class="storage-row">
        <span class="storage-name">${icon("compass", 16)}<span>${esc(row.name)}</span></span>
        <dl class="storage-metrics">
          ${metric("images", fmtBytes(row.images_bytes))}
          ${metric("docs", fmtBytes(row.docs_bytes))}
          ${metric("plans", row.plans_count)}
        </dl>
        <strong class="storage-size">${fmtBytes(row.total_bytes)}</strong>
      </li>`).join("")}</ul>` : `<p class="tree-empty">${t("admin.storage.empty")}</p>`}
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
      const [projects, maps, filesystems] = await Promise.all([
        api.adminProjectStorage(), api.adminMapStorage(), api.adminSystemStorage().catch(() => []),
      ]);
      if (!page.isConnected) return;
      content.innerHTML = storageContent(projects, maps, filesystems);
      content.querySelector("[data-system-heading]")!.append(hoverHint(t("admin.storage.capacityHint")));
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
