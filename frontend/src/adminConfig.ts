// Admin → Config: Karten (Import/Update/Löschen), Gitea-Quellen, SIDC-Kataloge,
// Backend-Neustart. Ein in sich geschlossener Baustein — `reload` rendert die Seite neu.
import { api, ApiError, type MapItem, type MapSource } from "./api";
import { getLang, t } from "./i18n";
import { icon } from "./icons";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { confirmDialog, toast, toastError } from "./notify";
import { hoverHint, setLoadingHint } from "./ui";
import { wireMapInventory } from "./adminMapInventory";

export const CATALOGS: { key: string; label: string; file: string }[] = [
  { key: "all-markers", label: "admin.catalogName.allMarkers", file: "SIDC_AllMarkersCatalog.json" },
  { key: "quick-menu", label: "admin.catalogName.quickMenu", file: "SIDC_QuickMarkerMenuCatalog.json" },
  { key: "phaseline-style", label: "admin.catalogName.phaseLine", file: "SIDC_PhaseLineStyleCatalog.json" },
  { key: "appendix", label: "admin.catalogName.appendix", file: "SIDC_AppendixConfig.json" },
  { key: "modifiers", label: "admin.catalogName.modifiers", file: "SIDC_ModifierCatalog.json" },
  { key: "translations", label: "admin.catalogName.translations", file: "SIDC_Translations.xlsx / SIDC_Translations.json" },
];

export const LEGAL_PAGES: { key: "imprint" | "privacy"; label: string }[] = [
  { key: "imprint", label: "legal.imprint" },
  { key: "privacy", label: "legal.privacy" },
];

function mapStatusBadge(status: string): string {
  const classes: Record<string, string> = { ready: "badge-success", importing: "config-map-importing", error: "badge-error" };
  const badgeClass = Object.hasOwn(classes, status) ? classes[status] : "";
  return `<span class="badge ${badgeClass}" title="${t("tip.cfg.mapStatus")}">
    ${status === "importing" ? '<span class="config-map-spinner" aria-hidden="true"></span>' : ""}
    ${esc(badgeClass ? t("admin.mapStatus." + status) : status)}
  </span>`;
}

function mapOriginLabel(method: string | undefined): string {
  return `${t("admin.mapOriginLabel")} ${t("admin.mapOrigin." + (method ?? "unknown"))}`;
}

export function configMapsHtml(
  maps: MapItem[],
  sources: MapSource[],
  methods: Record<string, string>,
  canMaps: boolean,
): string {
  // Techniker ohne „Karten verwalten“ sieht die Kartenliste nur zum Lesen (kein Import, keine Quellen).
  return `
    <section aria-labelledby="cfg-map-heading">
      <div class="admin-section-head">
        <h2 id="cfg-map-heading" class="admin-section-h">${t("admin.maps")}</h2>
        ${canMaps ? `<button type="button" class="primary" id="map-import-open" aria-haspopup="dialog">${icon("plus", 16)} ${t("admin.mapImport")}</button>` : ""}
      </div>
      <div class="plan-tree workspace-explorer config-map-list">
        ${maps.map((m) => `<div class="tree-row tree-leaf" data-config-map="${esc(m.id)}" data-map-name="${esc(m.name)}">
          <span class="tree-leaf-icon" aria-hidden="true">${icon("map", 16)}</span>
          <span class="tree-leaf-label">
            <span class="tree-name">${esc(m.name)}</span>
            <span class="tree-map">${esc(m.id)}</span>
            <span class="tree-map error" data-map-error ${m.error ? "" : "hidden"}>${esc(m.error ?? "")}</span>
          </span>
          <span class="config-map-origin tree-map" title="${t("admin.mapOrigin")}">
            ${mapOriginLabel(methods[m.id])}
          </span>
          <span class="config-map-status" role="status" data-map-status="${esc(m.status)}">${mapStatusBadge(m.status)}</span>
          ${canMaps ? `<input type="file" accept=".zip,application/zip" data-upd="${esc(m.id)}" hidden />` : ""}
        </div>`).join("") || `<div class="tree-empty">${t("admin.storage.mapsEmpty")}</div>`}
      </div>
      ${canMaps ? `<p id="mprogress" class="muted config-map-progress" role="status"></p>` : ""}
    </section>
    ${canMaps ? `<dialog class="plan-create" id="map-import" aria-labelledby="map-import-title">
      <form class="plan-create-form" novalidate>
        <header class="plan-create-head"><h2 id="map-import-title">${t("admin.mapImport")}</h2>
          <button type="button" class="icon-btn" data-map-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
        </header>
        <div class="plan-create-body project-create-fields">
          <div class="admin-user-fields">
            <div class="field"><label for="mid">${t("admin.mapId")}</label><input id="mid" autocomplete="off" /></div>
            <div class="field"><label for="mname">${t("admin.displayName")}</label><input id="mname" /></div>
          </div>
          <div class="proj-tabs config-map-tabs" role="tablist" aria-label="${t("admin.mapImportSource")}">
            <button type="button" class="proj-tab active" role="tab" id="map-link-tab" aria-controls="map-link-panel" aria-selected="true">
              ${icon("link", 16)} ${t("admin.mapImportLink")}
            </button>
            <button type="button" class="proj-tab" role="tab" id="map-file-tab" aria-controls="map-file-panel" aria-selected="false" tabindex="-1">
              ${icon("upload", 16)} ${t("admin.mapZip")}
            </button>
          </div>
          <div id="map-link-panel" role="tabpanel" aria-labelledby="map-link-tab">
            <div class="field"><label for="murl">${t("admin.downloadUrl")}</label><input type="url" id="murl" /></div>
          </div>
          <div id="map-file-panel" role="tabpanel" aria-labelledby="map-file-tab" hidden>
            <div class="field"><label for="mfile">${t("admin.mapZip")}</label><input type="file" id="mfile" accept=".zip,application/zip" /></div>
          </div>
          <p id="map-import-message" class="create-msg" role="status"></p>
        </div>
        <footer class="plan-create-foot">
          <button type="button" data-map-close>${t("common.cancel")}</button>
          <button type="submit" class="primary">${t("admin.mapImportSubmit")}</button>
        </footer>
      </form>
    </dialog>
    <dialog class="plan-create" id="map-source-edit" aria-labelledby="map-source-title">
      <form class="plan-create-form">
        <header class="plan-create-head">
          <h2 id="map-source-title">${t("admin.mapSourceEditLink")}</h2>
          <button type="button" class="icon-btn" data-source-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
        </header>
        <div class="plan-create-body project-create-fields">
          <strong data-source-map></strong>
          <div class="field">
            <label for="map-source-url">${t("admin.mapSourceUrl")}</label>
            <input id="map-source-url" type="url" aria-describedby="map-source-hint" disabled />
            <span class="muted" id="map-source-hint">${t("admin.mapSourceHint")}</span>
          </div>
          <div class="field">
            <strong>${t("admin.mapSourceZip")}</strong>
            <span class="tree-map" data-source-zip></span>
          </div>
          <p class="create-msg" data-source-message role="status"></p>
        </div>
        <footer class="plan-create-foot">
          <button type="button" data-source-close>${t("common.cancel")}</button>
          <button type="submit" class="primary" disabled>${t("common.save")}</button>
        </footer>
      </form>
    </dialog>

    <section class="config-repos" aria-labelledby="cfg-repos-heading">
      <div class="admin-section-head">
        <h2 id="cfg-repos-heading" class="admin-section-h">${t("src.heading")}</h2>
        <button type="button" class="primary" id="src-open" aria-haspopup="dialog">${icon("plus", 16)} ${t("src.addSource")}</button>
      </div>
      <div class="plan-tree workspace-explorer config-map-list">
        ${sources.map((s) => `<div>
          <div class="tree-row tree-leaf" data-config-repo="${esc(s.id)}" data-repo-name="${esc(s.name)}">
            <span class="tree-leaf-icon" aria-hidden="true">${icon("link", 16)}</span>
            <span class="tree-leaf-label">
              <span class="tree-name">${esc(s.name)}</span>
              <span class="tree-map">${esc(s.base_url)}/${esc(s.repo)}</span>
            </span>
            ${s.has_token ? `<span class="badge" title="${t("tip.cfg.srcToken")}">${icon("lock", 12)} ${t("src.tokenStored")}</span>` : ""}
          </div>
          <div class="src-files" data-src-files-for="${esc(s.id)}" hidden></div>
        </div>`).join("") || `<div class="tree-empty">${t("src.empty")}</div>`}
      </div>
    </section>
    <dialog class="plan-create" id="src-dialog" aria-labelledby="src-dialog-title">
      <form class="plan-create-form">
        <header class="plan-create-head">
          <h2 id="src-dialog-title">${t("src.addSource")}</h2>
          <button type="button" class="icon-btn" data-src-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
        </header>
        <div class="plan-create-body project-create-fields">
          <div class="field"><label for="src-url">${t("src.url")}</label>
            <input type="url" id="src-url" required placeholder="${t("src.urlPlaceholder")}" />
          </div>
          <div class="field"><label for="src-token">${t("src.token")}</label>
            <input id="src-token" type="password" autocomplete="off" title="${t("tip.cfg.srcTokenIn")}" />
          </div>
          <p class="create-msg" data-src-message role="status"></p>
        </div>
        <footer class="plan-create-foot">
          <button type="button" data-src-close>${t("common.cancel")}</button>
          <button type="submit" class="primary" id="src-add">${t("src.add")}</button>
        </footer>
      </form>
    </dialog>` : ""}`;
}

export function configCatalogsHtml(catStatus: Record<string, boolean>): string {
  return configFilesHtml("cat", "admin.catalog", "admin.catalogHint", "layers", CATALOGS.map((c) => ({
    key: c.key,
    name: t(c.label),
    filename: c.file,
    accept: c.key === "translations" ? ".xlsx,application/json,.json" : "application/json,.json",
    loaded: !!catStatus[c.key],
  })));
}

function configFilesHtml(
  kind: "cat" | "legal", title: string, hint: string, symbol: string,
  files: { key: string; name: string; filename?: string; accept: string; loaded: boolean }[],
): string {
  return `<section aria-labelledby="cfg-${kind}-heading">
    <div class="admin-section-head">
      <div class="admin-section-title" data-config-hint="${hint}">
        <h2 class="admin-section-h" id="cfg-${kind}-heading">${t(title)}</h2>
      </div>
    </div>
    <div class="plan-tree workspace-explorer config-file-list">
      ${files.map((file) => `<div class="tree-row tree-leaf" data-config-file="${kind}" data-file-key="${file.key}" ${file.loaded ? "data-file-loaded" : ""}>
        <span class="tree-leaf-icon" aria-hidden="true">${icon(symbol, 16)}</span>
        <span class="tree-leaf-label">
          <span class="tree-name">${esc(file.name)}</span>
          ${file.filename ? `<span class="tree-map">${esc(file.filename)}</span>` : ""}
        </span>
        <span class="badge ${file.loaded ? "badge-success" : "badge-error"}">${t(file.loaded ? "admin.loaded" : "admin.missing")}</span>
        <input type="file" accept="${file.accept}" data-${kind}="${file.key}" hidden />
        ${file.loaded ? "" : `<div class="tree-row-actions">
          <button type="button" class="icon-btn config-row-action" data-${kind}btn="${file.key}"
            title="${t("admin.upload")}" aria-label="${t("admin.upload")} · ${esc(file.name)}">${icon("upload", 16)}</button>
        </div>`}
      </div>`).join("")}
    </div>
  </section>`;
}

export function configSystemHtml(legalStatus: Record<string, boolean>): string {
  return `<section aria-labelledby="cfg-system-heading">
      <div class="admin-section-head">
        <h2 id="cfg-system-heading" class="admin-section-h">${t("admin.configSystem")}</h2>
        <button id="restart" class="warning" title="${t("tip.cfg.restart")}">${t("admin.restart")}</button>
      </div>
    </section>
    ${configFilesHtml("legal", "admin.legal", "admin.legalHint", "notes", LEGAL_PAGES.map((p) => ({
      key: p.key, name: t(p.label), accept: ".md,.txt,text/markdown,text/plain", loaded: !!legalStatus[p.key],
    })))}
    <section id="cfg-bridge" aria-labelledby="cfg-bridge-heading"></section>`;
}

export function wireConfig(root: HTMLElement, reload: () => void): void {
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
  const prog = () => q<HTMLDivElement>("#mprogress")!;
  const fail = (e: unknown) => toastError(e);
  const importDialog = q<HTMLDialogElement>("#map-import");
  const editSource = q<HTMLDialogElement>("#map-source-edit");
  if (importDialog) wireMapImport(root, importDialog, reload);

  root.querySelectorAll<HTMLElement>("[data-config-map]").forEach((row) => {
    if (row.querySelector('[data-map-status="ready"]')) wireMapInventory(row); // Datenübersicht auch ohne Verwaltungsrecht
    if (!row.querySelector("[data-upd]")) return;
    const id = esc(row.dataset.configMap!);
    rowActions(row, row.dataset.mapName!,
      action(t("admin.mapSourceEdit"), "edit", "data-edit-map-source") +
      action(t("admin.mapUpdateFile"), "upload", `data-updbtn="${id}"`) +
      action(t("admin.mapUpdateLink"), "link", `data-reimport="${id}"`) +
      action(t("common.delete"), "trash", `data-delmap="${id}"`, true));
  });
  if (editSource) wireMapSource(root, editSource);
  watchMapImports(root);

  root.querySelectorAll<HTMLButtonElement>("[data-reimport]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api.reimportMap(b.dataset.reimport!);
        setTimeout(reload, 800);
      } catch (e) {
        fail(e);
      }
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-updbtn]").forEach((b) =>
    b.addEventListener("click", () => q<HTMLInputElement>(`[data-upd="${b.dataset.updbtn}"]`)!.click()),
  );
  root.querySelectorAll<HTMLInputElement>("[data-upd]").forEach((inp) =>
    inp.addEventListener("change", async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        await api.uploadMapFile(inp.dataset.upd!, "", f, (p) => (prog().textContent = `Update ${p.toFixed(0)} %`));
        prog().textContent = t("admin.processing");
        setTimeout(reload, 1500);
      } catch (e) {
        prog().textContent = "";
        fail(e);
      }
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-delmap]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog(`${t("common.delete")}: ${b.dataset.delmap}?`, { danger: true, trash: true }))) return;
      try {
        await api.deleteMap(b.dataset.delmap!);
        reload();
      } catch (e) {
        fail(e);
      }
    }),
  );

  // Gitea-Quellen
  const repoDialog = q<HTMLDialogElement>("#src-dialog");
  if (repoDialog) wireRepoSource(root, repoDialog, reload);
  root.querySelectorAll<HTMLElement>("[data-config-repo]").forEach((row) => {
    const id = esc(row.dataset.configRepo!);
    rowActions(row, row.dataset.repoName!,
      action(t("src.browse"), "audit", `data-src-files="${id}"`) +
      action(t("common.delete"), "trash", `data-src-del="${id}"`, true));
  });
  root.querySelectorAll<HTMLButtonElement>("[data-src-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog(t("common.delete") + "?", { danger: true, trash: true }))) return;
      try {
        await api.deleteMapSource(b.dataset.srcDel!);
        reload();
      } catch (e) {
        fail(e);
      }
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-src-files]").forEach((b) =>
    b.addEventListener("click", async () => {
      const sid = b.dataset.srcFiles!;
      const box = q<HTMLDivElement>(`[data-src-files-for="${sid}"]`)!;
      if (!box.hidden) { box.hidden = true; return; }
      box.hidden = false;
      if (box.hasAttribute("aria-busy")) return;
      box.setAttribute("aria-busy", "true");
      box.innerHTML = `<span class="muted">${t("src.loading")}</span>`;
      try {
        const files = await api.mapSourceFiles(sid, true);
        const catOpts = CATALOGS.map((c) => `<option value="${c.key}">${t(c.label)}</option>`).join("");
        box.innerHTML = files.length
          ? files
              .map((f, i) => {
                const isZip = /\.zip$/i.test(f.name);
                const sz = f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${(f.size / 1024).toFixed(0)} KB`;
                const guessId = f.name.replace(/_mappack.*$/i, "").replace(/[^a-z0-9_-]/gi, "").toLowerCase();
                const guessCat =
                  /translation/i.test(f.name) ? "translations" :
                  /modifier/i.test(f.name) ? "modifiers" :
                  /quick/i.test(f.name) ? "quick-menu" :
                  /phaseline|phase.line/i.test(f.name) ? "phaseline-style" :
                  /appendix/i.test(f.name) ? "appendix" :
                  /allmarker|all.marker/i.test(f.name) ? "all-markers" : "";
                return `<div class="row src-file">
                  <span class="grow">${esc(f.name)} <span class="muted">${sz}</span></span>
                  ${
                    isZip
                      ? `<input data-sf-id="${i}" value="${guessId}" placeholder="${t("admin.mapId")}" aria-label="${t("admin.mapId")}" />
                         <input data-sf-name="${i}" value="${guessId}" placeholder="${t("admin.displayName")}" aria-label="${t("admin.displayName")}" />
                         <button class="primary" data-sf-map="${i}" data-path="${esc(f.path)}">${t("src.importAsMap")}</button>`
                      : `<select data-sf-cat="${i}" title="${t("tip.cfg.sfCat")}" aria-label="${t("tip.cfg.sfCat")}">${catOpts.replace(
                          `value="${guessCat}"`,
                          `value="${guessCat}" selected`,
                        )}</select>
                         <button class="primary" data-sf-catimp="${i}" data-path="${esc(f.path)}">${t("src.import")}</button>`
                  }
                </div>`;
              })
              .join("")
          : `<span class="muted">${t("src.noFiles")}</span>`;

        box.querySelectorAll<HTMLButtonElement>("[data-sf-map]").forEach((ib) =>
          ib.addEventListener("click", async () => {
            const i = ib.dataset.sfMap!;
            const idEl = box.querySelector<HTMLInputElement>(`[data-sf-id="${i}"]`)!;
            const nameEl = box.querySelector<HTMLInputElement>(`[data-sf-name="${i}"]`)!;
            if (!idEl.value.trim() || !nameEl.value.trim()) return;
            try {
              await api.importFromSource(idEl.value.trim(), nameEl.value.trim(), sid, ib.dataset.path!);
              setTimeout(reload, 800);
            } catch (e) {
              fail(e);
            }
          }),
        );
        box.querySelectorAll<HTMLButtonElement>("[data-sf-catimp]").forEach((ib) =>
          ib.addEventListener("click", async () => {
            const sel = box.querySelector<HTMLSelectElement>(`[data-sf-cat="${ib.dataset.sfCatimp}"]`)!;
            ib.disabled = true;
            try {
              await api.importCatalogFromSource(sid, ib.dataset.path!, sel.value);
              setTimeout(reload, 500);
            } catch (e) {
              ib.disabled = false;
              fail(e);
            }
          }),
        );
      } catch (e) {
        box.innerHTML = `<span class="error">${esc(e instanceof ApiError ? e.message : t("common.error"))}</span>`;
      } finally {
        box.removeAttribute("aria-busy");
      }
    }),
  );

  root.querySelectorAll<HTMLElement>("[data-config-hint]").forEach((heading) =>
    heading.append(hoverHint(t(heading.dataset.configHint!))),
  );
  root.querySelectorAll<HTMLElement>("[data-config-file][data-file-loaded]").forEach((row) => {
    const { configFile: kind, fileKey: key } = row.dataset;
    rowActions(row, row.querySelector(".tree-name")!.textContent!,
      action(t("admin.update"), "upload", `data-${kind}btn="${key}"`) +
      action(t("common.delete"), "trash", `data-del${kind}="${key}"`, true));
  });

  // SIDC-Kataloge
  root.querySelectorAll<HTMLButtonElement>("[data-catbtn]").forEach((b) =>
    b.addEventListener("click", () => q<HTMLInputElement>(`[data-cat="${b.dataset.catbtn}"]`)!.click()),
  );
  root.querySelectorAll<HTMLInputElement>("[data-cat]").forEach((inp) =>
    inp.addEventListener("change", async () => {
      if (!inp.files?.[0]) return;
      try {
        await api.uploadCatalog(inp.dataset.cat!, inp.files[0]);
        reload();
      } catch (e) {
        fail(e);
      }
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-delcat]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog(`${t("common.delete")}?`, { danger: true, trash: true }))) return;
      try {
        await api.deleteCatalog(b.dataset.delcat!);
        reload();
      } catch (e) {
        fail(e);
      }
    }),
  );

  // Impressum/Datenschutz
  root.querySelectorAll<HTMLButtonElement>("[data-legalbtn]").forEach((b) =>
    b.addEventListener("click", () => q<HTMLInputElement>(`[data-legal="${b.dataset.legalbtn}"]`)!.click()),
  );
  root.querySelectorAll<HTMLInputElement>("[data-legal]").forEach((inp) =>
    inp.addEventListener("change", async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        await api.uploadLegal(inp.dataset.legal as "imprint" | "privacy", f);
        reload();
      } catch (e) {
        fail(e);
      }
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-dellegal]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog(`${t("common.delete")}?`, { danger: true, trash: true }))) return;
      try {
        await api.deleteLegal(b.dataset.dellegal as "imprint" | "privacy");
        reload();
      } catch (e) {
        fail(e);
      }
    }),
  );

  q("#restart")?.addEventListener("click", async () => {
    if (!(await confirmDialog(t("admin.restartConfirm"), { danger: true }))) return;
    try {
      await api.restartBackend();
    } catch {
      /* Verbindung bricht beim Neustart erwartungsgemäß ab */
    }
    setTimeout(() => location.reload(), 6000);
  });
}

function watchMapImports(root: HTMLElement): void {
  const rows = [...root.querySelectorAll<HTMLElement>("[data-config-map]")]
    .filter((row) => row.querySelector('[data-map-status="importing"]'));
  if (!rows.length) return;
  const pending = new Map(rows.map((row) => [row.dataset.configMap!, row]));

  async function poll(): Promise<void> {
    if (!root.isConnected) return;
    try {
      const maps = new Map((await api.maps()).map((map) => [map.id, map]));
      if (!root.isConnected) return;
      const ready: HTMLElement[] = [];
      for (const [id, row] of pending) {
        const map = maps.get(id);
        if (!map) {
          pending.delete(id);
          const list = row.parentElement;
          row.remove();
          if (list && !list.children.length) list.innerHTML = `<div class="tree-empty">${t("admin.storage.mapsEmpty")}</div>`;
          continue;
        }
        if (map.status === "importing") continue;
        pending.delete(id);
        const status = row.querySelector<HTMLElement>("[data-map-status]")!;
        status.dataset.mapStatus = map.status;
        status.innerHTML = mapStatusBadge(map.status);
        const error = row.querySelector<HTMLElement>("[data-map-error]")!;
        error.textContent = map.error ?? "";
        error.hidden = !map.error;
        if (map.status === "ready") ready.push(row);
      }
      if (ready.length) {
        const methods = await api.mapImportMethods();
        for (const row of ready) {
          row.querySelector(".config-map-origin")!.textContent = mapOriginLabel(methods[row.dataset.configMap!]);
        }
      }
    } catch {
      // Der nächste Abruf übernimmt nach vorübergehenden Netzwerkfehlern.
    }
    if (pending.size && root.isConnected) setTimeout(poll, 1500);
  }

  setTimeout(poll, 1500);
}

function wireMapImport(root: HTMLElement, dialog: HTMLDialogElement, reload: () => void): void {
  const open = root.querySelector<HTMLButtonElement>("#map-import-open")!;
  const form = dialog.querySelector("form")!;
  const id = form.querySelector<HTMLInputElement>("#mid")!;
  const name = form.querySelector<HTMLInputElement>("#mname")!;
  const url = form.querySelector<HTMLInputElement>("#murl")!;
  const file = form.querySelector<HTMLInputElement>("#mfile")!;
  const message = form.querySelector<HTMLElement>("#map-import-message")!;
  const tabs = [...form.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const buttons = form.querySelectorAll<HTMLButtonElement>("button");
  let active = tabs[0];
  let importing = false;

  function selectTab(selected: HTMLButtonElement): void {
    active = selected;
    for (const tab of tabs) {
      const current = tab === selected;
      tab.classList.toggle("active", current);
      tab.setAttribute("aria-selected", String(current));
      tab.tabIndex = current ? 0 : -1;
      form.querySelector<HTMLElement>(`#${tab.getAttribute("aria-controls")}`)!.hidden = !current;
    }
    message.textContent = "";
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", (event) => {
      const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[tabs.length - 1]
        : ["ArrowLeft", "ArrowRight"].includes(event.key) ? tabs[1 - index] : null;
      if (!next) return;
      event.preventDefault();
      selectTab(next);
      next.focus();
    });
  });
  open.addEventListener("click", () => { dialog.showModal(); id.focus(); });
  dialog.addEventListener("close", () => open.focus());
  dialog.addEventListener("cancel", (event) => { if (importing) event.preventDefault(); });
  form.querySelectorAll("[data-map-close]").forEach((button) => button.addEventListener("click", () => dialog.close()));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (importing) return;
    const fromUrl = active === tabs[0];
    const archive = file.files?.[0];
    const missing = !id.value.trim() ? id : !name.value.trim() ? name
      : fromUrl ? (!url.value.trim() ? url : null) : (!archive ? file : null);
    if (missing) {
      message.textContent = t("admin.mapImportRequired");
      missing.focus();
      return;
    }
    message.textContent = "";
    if (fromUrl && !url.reportValidity()) return;
    importing = true;
    buttons.forEach((button) => { button.disabled = true; });
    try {
      if (fromUrl) {
        await api.importMap(id.value.trim(), name.value.trim(), url.value.trim());
      } else {
        await api.uploadMapFile(id.value.trim(), name.value.trim(), archive!, (p) => {
          message.textContent = `Upload ${p.toFixed(0)} %`;
        });
      }
      message.textContent = t("admin.mapStatus.importing");
      setTimeout(reload, fromUrl ? 600 : 1500);
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : String(error);
      importing = false;
      buttons.forEach((button) => { button.disabled = false; });
    }
  });
}

function wireRepoSource(root: HTMLElement, dialog: HTMLDialogElement, reload: () => void): void {
  const open = root.querySelector<HTMLButtonElement>("#src-open")!;
  const form = dialog.querySelector("form")!;
  const url = form.querySelector<HTMLInputElement>("#src-url")!;
  const token = form.querySelector<HTMLInputElement>("#src-token")!;
  const message = form.querySelector<HTMLElement>("[data-src-message]")!;
  const submit = form.querySelector<HTMLButtonElement>("#src-add")!;
  const closers = form.querySelectorAll<HTMLButtonElement>("[data-src-close]");
  open.addEventListener("click", () => {
    form.reset();
    message.textContent = "";
    dialog.showModal();
    url.focus();
  });
  closers.forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (event) => { if (submit.disabled) event.preventDefault(); });
  dialog.addEventListener("close", () => { token.value = ""; open.focus(); });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    closers.forEach((button) => { button.disabled = true; });
    message.textContent = "";
    try {
      await api.createMapSource(url.value.trim(), "", token.value.trim());
      dialog.close();
      reload();
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      submit.disabled = false;
      closers.forEach((button) => { button.disabled = false; });
    }
  });
}

function wireMapSource(root: HTMLElement, dialog: HTMLDialogElement): void {
  const form = dialog.querySelector("form")!;
  const url = form.querySelector<HTMLInputElement>("#map-source-url")!;
  const save = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const name = form.querySelector<HTMLElement>("[data-source-map]")!;
  const zip = form.querySelector<HTMLElement>("[data-source-zip]")!;
  const message = form.querySelector<HTMLElement>("[data-source-message]")!;
  const closers = form.querySelectorAll<HTMLButtonElement>("[data-source-close]");
  const dateFormat = new Intl.DateTimeFormat(getLang(), { dateStyle: "medium", timeStyle: "short" });
  let sourceId = "";
  let request = 0;
  let saving = false;
  let opener: HTMLButtonElement | null = null;

  for (const close of closers) close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => { if (!dialog.open) opener?.focus(); });

  root.querySelectorAll("[data-edit-map-source]").forEach((button) => button.addEventListener("click", async () => {
    const row = button.closest<HTMLElement>("[data-config-map]")!;
    const generation = ++request;
    sourceId = row.dataset.configMap!;
    opener = row.querySelector(".tree-more");
    name.textContent = row.dataset.mapName!;
    url.value = "";
    url.disabled = save.disabled = true;
    zip.textContent = "";
    setLoadingHint(message);
    dialog.showModal();
    try {
      const source = await api.mapImportSource(sourceId);
      if (generation !== request || !dialog.open) return;
      url.value = source.url ?? "";
      const uploadDate = source.zip_uploaded_at ? new Date(source.zip_uploaded_at) : null;
      zip.textContent = source.zip_filename
        ? [source.zip_filename, uploadDate && !Number.isNaN(uploadDate.getTime()) ? dateFormat.format(uploadDate) : null].filter(Boolean).join(" · ")
        : t("admin.mapSourceZipUnknown");
      url.disabled = save.disabled = false;
      message.textContent = "";
    } catch (error) {
      if (generation === request && dialog.open) message.textContent = String(error);
    }
  }));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    saving = url.disabled = save.disabled = true;
    closers.forEach((button) => { button.disabled = true; });
    message.textContent = "";
    try {
      await api.updateMapImportSource(sourceId, url.value.trim() || null);
      dialog.close();
      toast(t("admin.saved"), { kind: "success" });
    } catch (error) {
      if (dialog.isConnected) message.textContent = String(error);
    } finally {
      saving = url.disabled = save.disabled = false;
      closers.forEach((button) => { button.disabled = false; });
    }
  });
}
