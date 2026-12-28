// Archiv (#/archive, Missionsplaner/Admin): archivierte Pläne öffnen, ordnen, klonen oder zurückholen.
import { api, type ArchiveInfo, type Me, type PlanFolder, type PlanItem } from "./api";
import { esc } from "./esc";
import { action, chooseExplorerDestination, rowActions } from "./explorerActions";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog, formDialog, promptDialog, toastError } from "./notify";
import { cloneDialog } from "./planTree";
import { navAdmin, sidebar, wireSidebar, userMenu } from "./ui";

export async function renderArchive(app: HTMLElement, me: Me): Promise<void> {
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("archive", { ...navAdmin(me), username: me.display_name || me.username })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("archive.title")}</strong>
      <span class="grow"></span>
      ${userMenu(me)}
    </div>
    <main class="plan-workspace" aria-labelledby="archiveTitle">
      <header class="plan-workspace-heading"><h1 id="archiveTitle">${t("archive.title")}</h1></header>
      <div class="archive-list" id="archiveList"></div>
    </main>
    </div>
   </div>`;
  wireSidebar(app);
  const box = app.querySelector<HTMLElement>("#archiveList")!;

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
      await render();
    } catch (e) {
      toastError(e);
    }
  };

  const render = async (): Promise<void> => {
    let plans: PlanItem[];
    let folders: PlanFolder[];
    try {
      [plans, folders] = await Promise.all([api.archivedPlans(), api.folders().catch((): PlanFolder[] => [])]);
    } catch (e) {
      toastError(e);
      return;
    }
    const subFolders = new Map<string, PlanFolder[]>();
    for (const f of folders) subFolders.set(f.parent_id ?? "", [...(subFolders.get(f.parent_id ?? "") ?? []), f]);
    box.replaceChildren();
    if (!plans.length) box.innerHTML = `<p class="muted">${t("archive.empty")}</p>`;
    for (const p of plans) {
      const row = document.createElement("div");
      row.className = "set-row";
      row.innerHTML = `<span><a class="archive-name" href="#/plans/${esc(p.id)}">${icon("map", 14)} <strong>${esc(p.name)}</strong></a>
          <span class="muted">${p.archived_at ? new Date(p.archived_at).toLocaleDateString() : ""}</span></span>
        <button type="button" data-restore>${t("archive.restore")}</button>`;
      // Im Archiv geht nur, was den Inhalt nicht ändert
      rowActions(row, p.name,
        action(t("common.rename"), "edit", "data-ren") +
        (p.project_id ? "" : action(t("plans.moveTo"), "move", "data-move")) +
        action(t("plans.clone"), "clone", "data-clone") +
        action(t("common.delete"), "trash", "data-del", true));
      row.querySelector("[data-restore]")!.addEventListener("click", () => void restore(p));
      row.querySelector("[data-ren]")!.addEventListener("click", async () => {
        const name = (await promptDialog(t("plans.renamePrompt"), { value: p.name }))?.trim();
        if (name && name !== p.name) void act(() => api.renamePlan(p.id, name));
      });
      row.querySelector("[data-move]")?.addEventListener("click", () =>
        chooseExplorerDestination(box, subFolders, t("folder.root"), p.folder_id ?? null, (target) => void act(() => api.movePlan(p.id, target))));
      row.querySelector("[data-clone]")!.addEventListener("click", () => cloneDialog(p, folders, act));
      row.querySelector("[data-del]")!.addEventListener("click", async () => {
        if (await confirmDialog(t("plans.confirmDelete"), { danger: true, trash: true })) void act(() => api.deletePlan(p.id));
      });
      box.append(row);
    }
  };

  const restore = async (p: PlanItem): Promise<void> => {
    let info: ArchiveInfo;
    try {
      info = await api.archiveInfo(p.id);
    } catch (e) {
      return toastError(e);
    }
    const relink = info.can_relink ? await askRelink(p.name, info) : false;
    if (relink !== null) await act(() => api.unarchivePlan(p.id, relink));
  };
  await render();
}

/** Alter Stand oder Verknüpfungen wiederherstellen? null = abgebrochen. */
function askRelink(name: string, info: ArchiveInfo): Promise<boolean | null> {
  const what = [
    info.links ? fill("archive.n.links", info.links) : "",
    info.orbats ? fill("archive.n.orbats", info.orbats) : "",
    info.contents ? fill("archive.n.contents", info.contents) : "",
  ].filter(Boolean).join(", ");
  const choice = (value: string, label: string, hint: string, checked: boolean) =>
    `<label class="plan-create-choice"><input type="radio" name="how" value="${value}" ${checked ? "checked" : ""} />
      <span>${label}<br><small class="muted">${hint}</small></span></label>`;
  return new Promise((resolve) => {
    const { dialog, form, close } = formDialog({
      title: t("archive.restoreTitle").replace("{name}", () => name),
      okLabel: t("archive.restore"),
      okIcon: "undo",
      body: `<fieldset class="plan-create-options"><legend>${t("archive.relink")}</legend><div class="plan-create-list">
          ${choice("keep", t("archive.relinkNo"), t("archive.relinkNoHint"), true)}
          ${choice("relink", t("archive.relinkYes"), t("archive.relinkYesHint").replace("{what}", () => what), false)}
        </div></fieldset>
        ${info.lost.length ? `<p class="muted">${esc(t("archive.lost").replace("{list}", () => info.lost.join(", ")))}</p>` : ""}`,
    });
    let result: boolean | null = null;
    dialog.addEventListener("close", () => resolve(result));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      result = form.querySelector<HTMLInputElement>("input[name=how]:checked")?.value === "relink";
      close();
    });
  });
}

const fill = (key: string, n: number): string => t(key).replace("{n}", String(n));
