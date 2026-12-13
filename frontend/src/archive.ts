// Archiv (#/archive, Missionsplaner/Admin): archivierte Pläne öffnen oder zurückholen.
import { api, type Me } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog, toastError } from "./notify";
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

  const render = async (): Promise<void> => {
    let plans;
    try {
      plans = await api.archivedPlans();
    } catch (e) {
      toastError(e);
      return;
    }
    box.innerHTML = plans.length
      ? plans
          .map(
            (p) => `<div class="set-row">
        <span><a href="#/plans/${esc(p.id)}">${icon("map", 14)} <strong>${esc(p.name)}</strong></a>
          <span class="muted">${p.archived_at ? new Date(p.archived_at).toLocaleDateString() : ""}</span></span>
        <button type="button" data-restore="${esc(p.id)}">${t("archive.restore")}</button></div>`,
          )
          .join("")
      : `<p class="muted">${t("archive.empty")}</p>`;
    box.querySelectorAll<HTMLButtonElement>("[data-restore]").forEach((b) =>
      b.addEventListener("click", async () => {
        const id = b.dataset.restore!;
        try {
          const info = await api.archiveInfo(id);
          // Vererbung wiederherstellen oder den archivierten Stand behalten?
          const relink = info.can_relink && (await confirmDialog(t("archive.relink"), { okLabel: t("archive.relinkYes"), cancelLabel: t("archive.relinkNo") }));
          await api.unarchivePlan(id, relink);
          await render();
        } catch (e) {
          toastError(e);
        }
      }),
    );
  };
  await render();
}
