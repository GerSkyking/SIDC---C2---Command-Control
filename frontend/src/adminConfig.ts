// Admin → Config: Karten (Import/Update/Löschen), Gitea-Quellen, SIDC-Kataloge,
// Backend-Neustart. Ein in sich geschlossener Baustein — `reload` rendert die Seite neu.
import { api, ApiError, type MapItem, type MapSource } from "./api";
import { getLang, t } from "./i18n";
import { icon } from "./icons";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { confirmDialog, toast, toastError } from "./notify";

export const CATALOGS: { key: string; label: string; file: string }[] = [
  { key: "all-markers", label: "Alle Marker", file: "SIDC_AllMarkersCatalog.json" },
  { key: "quick-menu", label: "QuickMenü", file: "SIDC_QuickMarkerMenuCatalog.json" },
  { key: "phaseline-style", label: "Phase-Line-Stil", file: "SIDC_PhaseLineStyleCatalog.json" },
  { key: "modifiers", label: "Modifikatoren", file: "SIDC_ModifierCatalog.json" },
  { key: "translations", label: "Übersetzungen (#Namen)", file: "SIDC_Translations.json" },
];

export const LEGAL_PAGES: { key: "imprint" | "privacy"; label: string }[] = [
  { key: "imprint", label: "legal.imprint" },
  { key: "privacy", label: "legal.privacy" },
];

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
            ${m.error ? `<span class="tree-map error">${esc(m.error)}</span>` : ""}
          </span>
          <span class="config-map-origin tree-map" title="${t("admin.mapOrigin")}">
            ${t("admin.mapOrigin." + (methods[m.id] ?? "unknown"))}
          </span>
          <span class="badge" title="${t("tip.cfg.mapStatus")}">${esc(["ready", "importing", "error"].includes(m.status) ? t("admin.mapStatus." + m.status) : m.status)}</span>
          ${canMaps ? `<input type="file" accept=".zip,application/zip" data-upd="${esc(m.id)}" hidden />` : ""}
        </div>`).join("") || `<div class="tree-empty">${t("admin.storage.mapsEmpty")}</div>`}
      </div>
      ${canMaps ? `<p id="mprogress" class="muted config-map-progress" role="status"></p>` : ""}
    </section>
    ${canMaps ? `<dialog class="plan-create" id="map-import" aria-labelledby="map-import-title">
      <div class="plan-create-form">
        <header class="plan-create-head"><h2 id="map-import-title">${t("admin.mapImport")}</h2>
          <button type="button" class="icon-btn" data-map-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
        </header>
        <div class="plan-create-body project-create-fields">
          <div class="admin-user-fields">
            <div class="field"><label for="mid">${t("admin.mapId")}</label><input id="mid" autocomplete="off" /></div>
            <div class="field"><label for="mname">${t("admin.displayName")}</label><input id="mname" /></div>
          </div>
          <div class="config-map-method">
            <div class="field"><label for="murl">${t("admin.downloadUrl")}</label><input type="url" id="murl" /></div>
            <button type="button" id="mi">${t("admin.viaLink")}</button>
          </div>
          <div class="config-map-method">
            <div class="field"><label for="mfile">${t("admin.mapZip")}</label><input type="file" id="mfile" accept=".zip,application/zip" /></div>
            <button type="button" id="mu">${t("admin.upload")}</button>
          </div>
          <p id="map-import-message" class="create-msg" role="status"></p>
        </div>
        <footer class="plan-create-foot"><button type="button" data-map-close>${t("common.cancel")}</button></footer>
      </div>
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

    <h2>${t("src.heading")}</h2>
    <div class="stack">
      ${sources
        .map(
          (s) => `<div class="row src-row" data-src="${esc(s.id)}">
            <span class="grow"><strong>${esc(s.name)}</strong> <span class="muted">${esc(s.base_url)}/${esc(s.repo)}${s.has_token ? ` <span title="${t("tip.cfg.srcToken")}">🔑</span>` : ""}</span></span>
            <button data-src-files="${esc(s.id)}" title="${t("tip.cfg.srcBrowse")}">${t("src.browse")}</button>
            <button class="icon-btn" data-src-del="${esc(s.id)}" title="${t("common.delete")}">${icon("trash", 16)}</button>
          </div>
          <div class="src-files" data-src-files-for="${esc(s.id)}"></div>`,
        )
        .join("")}
      <div class="row">
        <input id="src-url" placeholder="${t("src.urlPlaceholder")}" style="flex:1" />
        <input id="src-token" type="password" placeholder="${t("src.token")}" title="${t("tip.cfg.srcTokenIn")}" style="width:11rem" />
        <button id="src-add">${t("src.add")}</button>
      </div>
    </div>` : ""}`;
}

export function configCatalogsHtml(catStatus: Record<string, boolean>): string {
  return `<h2>${t("admin.catalog")}</h2>
    <p class="muted">${t("admin.catalogHint")}</p>
    <table><tbody>${CATALOGS.map(
      (c) => `<tr>
        <td>${c.label} <span class="muted">${c.file}</span></td>
        <td><span class="badge">${catStatus[c.key] ? t("admin.loaded") : t("admin.missing")}</span></td>
        <td>
          <input type="file" accept="${c.key === "translations" ? ".xlsx,application/json,.json" : "application/json,.json"}" data-cat="${c.key}" style="display:none" />
          <button data-catbtn="${c.key}">${catStatus[c.key] ? t("admin.update") : t("admin.upload")}</button>
          ${catStatus[c.key] ? `<button class="icon-btn" data-delcat="${c.key}" title="${t("common.delete")}">${icon("trash", 16)}</button>` : ""}
        </td>
      </tr>`,
    ).join("")}</tbody></table>`;
}

export function configSystemHtml(legalStatus: Record<string, boolean>): string {
  return `<section aria-labelledby="cfg-system-heading">
      <div class="admin-section-head">
        <h2 id="cfg-system-heading" class="admin-section-h">${t("admin.configSystem")}</h2>
        <button id="restart" title="${t("tip.cfg.restart")}">${t("admin.restart")}</button>
      </div>
    </section>
    <h2>${t("admin.legal")}</h2>
    <p class="muted">${t("admin.legalHint")}</p>
    <table><tbody>${LEGAL_PAGES.map(
      (p) => `<tr>
        <td>${t(p.label)}</td>
        <td><span class="badge">${legalStatus[p.key] ? t("admin.loaded") : t("admin.missing")}</span></td>
        <td>
          <input type="file" accept=".md,.txt,text/markdown,text/plain" data-legal="${p.key}" style="display:none" />
          <button data-legalbtn="${p.key}">${legalStatus[p.key] ? t("admin.update") : t("admin.upload")}</button>
          ${legalStatus[p.key] ? `<button class="icon-btn" data-dellegal="${p.key}" title="${t("common.delete")}">${icon("trash", 16)}</button>` : ""}
        </td>
      </tr>`,
    ).join("")}</tbody></table>
    <section id="cfg-bridge" class="stack"></section>`;
}

export function wireConfig(root: HTMLElement, reload: () => void): void {
  const q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
  const mapId = () => q<HTMLInputElement>("#mid")!.value.trim();
  const mapName = () => q<HTMLInputElement>("#mname")!.value.trim();
  const prog = () => q<HTMLDivElement>("#mprogress")!;
  const fail = (e: unknown) => toastError(e);
  const importDialog = q<HTMLDialogElement>("#map-import");
  const importOpen = q<HTMLButtonElement>("#map-import-open");
  const importMessage = q<HTMLElement>("#map-import-message");
  const importButtons = root.querySelectorAll<HTMLButtonElement>("#mi, #mu, [data-map-close]");
  const editSource = q<HTMLDialogElement>("#map-source-edit");
  let importing = false;

  importOpen?.addEventListener("click", () => {
    importDialog!.showModal();
    q("#mid")?.focus();
  });
  importDialog?.addEventListener("close", () => importOpen?.focus());
  importDialog?.addEventListener("cancel", (event) => { if (importing) event.preventDefault(); });
  root.querySelectorAll("[data-map-close]").forEach((button) => button.addEventListener("click", () => importDialog?.close()));

  root.querySelectorAll<HTMLElement>("[data-config-map]").forEach((row) => {
    if (!row.querySelector("[data-upd]")) return;
    const id = esc(row.dataset.configMap!);
    rowActions(row, row.dataset.mapName!,
      action(t("admin.mapSourceEdit"), "edit", "data-edit-map-source") +
      action(t("admin.mapUpdateFile"), "upload", `data-updbtn="${id}"`) +
      action(t("admin.mapUpdateLink"), "link", `data-reimport="${id}"`) +
      action(t("common.delete"), "trash", `data-delmap="${id}"`, true));
  });
  if (editSource) wireMapSource(root, editSource);

  const importMap = async (method: "url" | "file") => {
    if (importing || !importMessage) return;
    const source = q<HTMLInputElement>(method === "url" ? "#murl" : "#mfile")!;
    const missing = !mapId() ? q("#mid") : !mapName() ? q("#mname")
      : method === "url" ? (source.value.trim() ? null : source) : (source.files?.length ? null : source);
    if (missing) {
      importMessage.textContent = t("admin.mapImportRequired");
      missing.focus();
      return;
    }
    importMessage.textContent = "";
    importing = true;
    importButtons.forEach((button) => { button.disabled = true; });
    try {
      if (method === "url") {
        await api.importMap(mapId(), mapName(), source.value.trim());
      } else {
        await api.uploadMapFile(mapId(), mapName(), source.files![0], (p) => {
          importMessage.textContent = `Upload ${p.toFixed(0)} %`;
        });
      }
      importMessage.textContent = t("admin.mapStatus.importing");
      setTimeout(reload, method === "url" ? 600 : 1500);
    } catch (e) {
      importMessage.textContent = e instanceof Error ? e.message : String(e);
      importing = false;
      importButtons.forEach((button) => { button.disabled = false; });
    }
  };
  q("#mi")?.addEventListener("click", () => void importMap("url"));
  q("#mu")?.addEventListener("click", () => void importMap("file"));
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
  q("#src-add")?.addEventListener("click", async () => {
    const url = q<HTMLInputElement>("#src-url")!.value.trim();
    const token = q<HTMLInputElement>("#src-token")!.value.trim();
    if (!url) return;
    try {
      await api.createMapSource(url, "", token);
      reload();
    } catch (e) {
      fail(e);
    }
  });
  root.querySelectorAll<HTMLButtonElement>("[data-src-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await confirmDialog(t("common.delete") + "?", { danger: true, trash: true }))) return;
      await api.deleteMapSource(b.dataset.srcDel!);
      reload();
    }),
  );
  root.querySelectorAll<HTMLButtonElement>("[data-src-files]").forEach((b) =>
    b.addEventListener("click", async () => {
      const sid = b.dataset.srcFiles!;
      const box = q<HTMLDivElement>(`[data-src-files-for="${sid}"]`)!;
      box.innerHTML = `<span class="muted">${t("src.loading")}</span>`;
      try {
        const files = await api.mapSourceFiles(sid, true);
        const catOpts = CATALOGS.map((c) => `<option value="${c.key}">${c.label}</option>`).join("");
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
                  /allmarker|all.marker/i.test(f.name) ? "all-markers" : "";
                return `<div class="row src-file">
                  <span class="grow">${esc(f.name)} <span class="muted">${sz}</span></span>
                  ${
                    isZip
                      ? `<input data-sf-id="${i}" value="${guessId}" placeholder="map-id" style="width:8rem" />
                         <input data-sf-name="${i}" value="${guessId}" placeholder="Name" style="width:9rem" />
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
      }
    }),
  );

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
    message.textContent = t("common.loading");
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
