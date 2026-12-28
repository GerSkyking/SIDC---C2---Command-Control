// Papierkorb (#/trash): gelöschte Pläne und Projekte wiederherstellen oder endgültig löschen – einzeln, als Auswahl oder alle.
import { api, type Me, type ProjectUsage } from "./api";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { icon } from "./icons";
import { t } from "./i18n";
import { confirmDialog, toast, toastError } from "./notify";
import { usageLines } from "./projectUtil";
import { navAdmin, sidebar, wireSidebar, userMenu } from "./ui";

const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in values ? String(values[key]) : all));

interface Entry {
  id: string;
  kind: "plan" | "project";
  name: string;
  /** Zweite Zeile: Karte bzw. „Projekt“ */
  sub: string;
  usage?: ProjectUsage;
}

export async function renderTrash(app: HTMLElement, me: Me): Promise<void> {
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("trash", { ...navAdmin(me), username: me.display_name || me.username })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("nav.trash")}</strong>
      <span class="grow"></span>
      ${userMenu(me)}
    </div>
    <main class="plan-workspace trash-workspace" aria-labelledby="trashTitle">
      <header class="plan-workspace-heading">
        <h1 id="trashTitle" tabindex="-1">${t("common.overview")}</h1>
        <button type="button" class="danger" id="trashEmptyAll" hidden>${icon("trash", 16)} ${t("trash.emptyAll")}</button>
      </header>
      <div class="proj-load-state" id="trashLoadState">
        <p class="plan-workspace-notice muted" role="status" data-delayed-loading>${t("common.loading")}</p>
        <p class="plan-workspace-notice error" role="alert" hidden>${t("trash.loadFailed")}</p>
        <button type="button" hidden>${t("plans.wizardRetry")}</button>
      </div>
      <div class="plan-tree workspace-explorer trash-list" id="trashList" aria-label="${t("nav.trash")}" hidden>
        <div class="tree-row tree-root trash-bar" id="trashBar">
          <label class="trash-check"><input type="checkbox" id="trashAll" /><span id="trashCount" aria-live="polite"></span></label>
          <span class="tree-actions trash-bulk" id="trashBulk" hidden>
            <button type="button" id="trashRestoreSel">${icon("undo", 14)} ${t("trash.restore")}</button>
            <button type="button" class="danger" id="trashPurgeSel">${icon("trash", 14)} ${t("trash.purge")}</button>
          </span>
        </div>
        <div id="trashRows"></div>
      </div>
    </main>
    </div>
   </div>`;
  wireSidebar(app);

  const $ = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  const list = $("#trashList");
  const rows = $("#trashRows");
  const bar = $("#trashBar");
  const all = $<HTMLInputElement>("#trashAll");
  const count = $("#trashCount");
  const bulk = $("#trashBulk");
  const emptyAll = $<HTMLButtonElement>("#trashEmptyAll");
  const title = $("#trashTitle");
  const loadState = $("#trashLoadState");
  const [loading, loadError] = loadState.querySelectorAll<HTMLElement>("p");
  const retry = loadState.querySelector("button")!;

  let items: Entry[] = [];
  const selected = new Set<string>();
  let request = 0;
  let busy = false;

  const syncSelection = () => {
    const n = selected.size;
    all.checked = n > 0 && n === items.length;
    all.indeterminate = n > 0 && n < items.length;
    count.textContent = n ? fill(t("trash.selected"), { n, total: items.length }) : t("trash.selectAll");
    bulk.hidden = n === 0;
    rows.querySelectorAll<HTMLElement>(".tree-row").forEach((row) => {
      const on = selected.has(row.dataset.id!);
      row.classList.toggle("selected", on);
      row.querySelector<HTMLInputElement>("input")!.checked = on;
    });
  };

  const setBusy = (on: boolean) => {
    busy = on;
    list.setAttribute("aria-busy", String(on));
    app.querySelectorAll<HTMLButtonElement>("#trashEmptyAll, #trashBulk button, #trashRows button").forEach((b) => (b.disabled = on));
  };

  /** Fokus nach einer Aktion: Zeile an gleicher Stelle, sonst die davor, sonst Auswahl bzw. Seitentitel. */
  const focusAfter = (index: number) => {
    const triggers = rows.querySelectorAll<HTMLButtonElement>(".tree-more");
    (triggers[index] ?? triggers[index - 1] ?? (items.length ? all : title)).focus();
  };

  /** Führt eine Aktion für mehrere Einträge aus; Fehlschläge bleiben ausgewählt und werden gemeldet. */
  const runMany = async (
    targets: Entry[],
    work: (entry: Entry) => Promise<unknown>,
    texts: { one: string; many: string; failedOne: string; failedMany: string },
    focusIndex: number,
  ) => {
    setBusy(true);
    const done: Entry[] = [];
    const failed: Entry[] = [];
    let lastError: unknown;
    for (const p of targets) {
      try {
        await work(p);
        selected.delete(p.id);
        done.push(p);
      } catch (e) {
        failed.push(p);
        lastError = e;
      }
    }
    if (done.length === 1) toast(fill(t(texts.one), { name: done[0].name }), { kind: "success" });
    else if (done.length) toast(fill(t(texts.many), { n: done.length }), { kind: "success" });
    if (targets.length === 1 && failed.length) toastError(lastError);
    else if (failed.length === 1) toast(fill(t(texts.failedOne), { name: failed[0].name }), { kind: "error" });
    else if (failed.length) toast(fill(t(texts.failedMany), { n: failed.length, total: targets.length }), { kind: "error" });
    setBusy(false);
    await load();
    focusAfter(focusIndex);
  };

  const restore = (targets: Entry[], focusIndex: number) =>
    void runMany(targets, (e) => (e.kind === "plan" ? api.undeletePlan(e.id) : api.undeleteProject(e.id)),
      { one: "trash.restored", many: "trash.restoredMany", failedOne: "trash.restoreFailedOne", failedMany: "trash.restoreFailedMany" }, focusIndex);

  const purge = async (targets: Entry[], focusIndex: number, message: string) => {
    if (!(await confirmDialog(message, { danger: true, trash: true, okLabel: t("trash.purge") }))) return;
    await runMany(targets, (e) => (e.kind === "plan" ? api.purgePlan(e.id) : api.purgeProject(e.id)),
      { one: "trash.purged", many: "trash.purgedMany", failedOne: "trash.purgeFailedOne", failedMany: "trash.purgeFailedMany" }, focusIndex);
  };

  /** Bei Projekten steht dabei, welche Pläne es betrifft. */
  const purgeMessage = (targets: Entry[], all = false): string => {
    const one = targets.length === 1 ? targets[0] : null;
    const head = one ? t(one.kind === "plan" ? "trash.purgeConfirm" : "trash.purgeProjectConfirm")
      : fill(t(all ? "trash.emptyConfirm" : "trash.purgeManyConfirm"), { n: targets.length });
    const lines = targets.flatMap((e) => (e.usage ? usageLines(e.usage).map((l) => (one ? l : `${e.name}: ${l}`)) : []));
    return [head, ...lines].join("\n\n");
  };

  const paint = () => {
    for (const id of [...selected]) if (!items.some((p) => p.id === id)) selected.delete(id);
    rows.replaceChildren();
    bar.hidden = !items.length;
    emptyAll.hidden = !items.length;
    if (!items.length) {
      rows.innerHTML = `<div class="tree-empty">${t("trash.empty")}</div>`;
      syncSelection();
      return;
    }
    items.forEach((p, index) => {
      const row = document.createElement("div");
      row.className = "tree-row tree-leaf";
      row.dataset.id = p.id;
      row.innerHTML = `<label class="trash-check trash-item">
          <input type="checkbox" aria-label="${esc(fill(t("trash.select"), { name: p.name }))}" />
          <span class="tree-leaf-icon" aria-hidden="true">${icon(p.kind === "plan" ? "map" : "compass", 16)}</span>
          <span class="tree-leaf-label"><span class="tree-name">${esc(p.name)}</span>
            <span class="tree-map"${p.kind === "plan" ? ` title="${t("plans.map")}"` : ""}>${esc(p.sub)}</span></span>
        </label>`;
      rowActions(row, p.name,
        action(t("trash.restore"), "undo", "data-restore") + action(t("trash.purge"), "trash", "data-purge", true));
      row.querySelector("input")!.addEventListener("change", (e) => {
        if ((e.target as HTMLInputElement).checked) selected.add(p.id);
        else selected.delete(p.id);
        syncSelection();
      });
      row.querySelector("[data-restore]")!.addEventListener("click", () => restore([p], index));
      row.querySelector("[data-purge]")!.addEventListener("click", () => void purge([p], index, purgeMessage([p])));
      rows.append(row);
    });
    syncSelection();
  };

  all.addEventListener("change", () => {
    if (all.checked) items.forEach((p) => selected.add(p.id));
    else selected.clear();
    syncSelection();
  });
  $("#trashRestoreSel").addEventListener("click", () => {
    if (!busy) restore(items.filter((p) => selected.has(p.id)), 0);
  });
  $("#trashPurgeSel").addEventListener("click", () => {
    const targets = items.filter((p) => selected.has(p.id));
    if (!busy) void purge(targets, 0, purgeMessage(targets));
  });
  emptyAll.addEventListener("click", () => {
    if (!busy) void purge([...items], 0, purgeMessage(items, true));
  });

  const load = async () => {
    const current = ++request;
    const returnFocus = document.activeElement === retry;
    retry.disabled = true;
    try {
      const [plans, projects, maps] = await Promise.all([api.trash(), api.projectTrash(), api.maps().catch(() => [])]);
      if (!list.isConnected || current !== request) return;
      items = [
        ...projects.map((p): Entry => ({ id: p.id, kind: "project", name: p.name, sub: t("trash.project"), usage: p })),
        ...plans.map((p): Entry => ({ id: p.id, kind: "plan", name: p.name, sub: maps.find((m) => m.id === p.map_id)?.name ?? "" })),
      ];
      paint();
      list.hidden = false;
      loadState.hidden = true;
      if (returnFocus) focusAfter(0);
    } catch {
      if (!list.isConnected || current !== request) return;
      list.hidden = true;
      emptyAll.hidden = true;
      loadState.hidden = false;
      loadError.hidden = false;
      retry.hidden = false;
      if (returnFocus) {
        retry.disabled = false;
        retry.focus();
      }
    } finally {
      if (current === request) {
        loading.hidden = true;
        retry.disabled = false;
      }
    }
  };
  retry.addEventListener("click", () => void load());
  await load();
}
