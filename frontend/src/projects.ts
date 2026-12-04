// Missionsbau-Projekte: Projektliste (#/projects) und Projektrahmen mit Tabs (#/projects/<id>/<tab>).
import { api, type Me, type PlanFolder, type PlanItem, type ProjectDetail, type ProjectFolder, type ProjectItem } from "./api";
import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";
import { confirmDialog, toast, toastError } from "./notify";
import { renderPlanTree } from "./planTree";
import { projectFolderPath, renderProjectTree } from "./projectTree";
import { type ProjCtx, modalOpen } from "./projectUtil";
import { action, rowActions } from "./explorerActions";
import { openMembersDialog } from "./projectMembers";
import { openPlanCreate } from "./planCreate";
import { creationChoice, hoverHint, navAdmin, sidebar, wireSidebar, userMenu } from "./ui";

type Tab = "overview" | "public" | "builder" | "directory" | "timeline" | "plans" | "tasks" | "feedback" | "whiteboard";
// Reiter nach Arbeitsbereich gruppiert (g): Überblick · Inhalte · Zusammenarbeit · Projekt.
// Zwischen den Gruppen steht in der Leiste ein feiner Trenner.
const TABS: { id: Tab; ic: string; key: string; g: number }[] = [
  { id: "overview", ic: "compass", key: "proj.tab.overview", g: 0 },
  { id: "public", ic: "notes", key: "proj.tab.public", g: 1 },
  { id: "builder", ic: "lock", key: "proj.tab.builder", g: 1 },
  { id: "directory", ic: "tactical", key: "proj.tab.directory", g: 1 },
  { id: "plans", ic: "map", key: "proj.tab.plans", g: 1 },
  { id: "timeline", ic: "clock", key: "proj.tab.timeline", g: 1 },
  { id: "tasks", ic: "check", key: "proj.tab.tasks", g: 2 },
  { id: "whiteboard", ic: "textbox", key: "proj.tab.whiteboard", g: 2 },
  { id: "feedback", ic: "star", key: "proj.tab.feedback", g: 2 },
];

function shell(me: Me, title: string, body: string, crumbs = "", workspace = false): string {
  return `
   <div class="shell${workspace ? " workspace-shell" : ""}">
    ${sidebar("projects", { ...navAdmin(me), username: me.display_name || me.username, isMissionBuilder: me.is_mission_builder_effective })}
    <div class="shell-main">
    <div class="topbar">
      ${crumbs || (title ? `<strong>${esc(title)}</strong>` : "")}
      <span class="grow"></span>
      ${workspace ? `${userMenu(me)}` : ""}
    </div>
    ${body}
    </div>
   </div>`;
}

function wireShell(app: HTMLElement): void {
  wireSidebar(app);
}

export async function renderProjects(app: HTMLElement, me: Me, id?: string, tab?: string): Promise<void> {
  if (!id) return renderList(app, me);
  return renderProject(app, me, id, tab);
}

// ─── Projektliste ─────────────────────────────────────────────────────────

async function renderList(app: HTMLElement, me: Me): Promise<void> {
  const isAdmin = me.role === "admin";
  const canCreate = me.is_mission_builder_effective;
  let list: ProjectItem[] = [];
  let folders: ProjectFolder[] = [];
  let loadRequest = 0;
  let showArchived = false;
  try {
    showArchived = localStorage.getItem("sidc_proj_archived") === "1";
  } catch {
    /* ignore */
  }

  const paint = () => {
    const vis = list.filter((p) => showArchived || !p.archived);
    const nArch = list.filter((p) => p.archived).length;
    renderProjectTree(tree, vis, folders, {
      canCreateFolders: canCreate,
      user: { id: me.id, isAdmin },
      onChanged: () => void reloadTree(),
      onEditProject: (project) => editProjectDialog(project, () => void reloadTree()),
    });
    archiveFilter.hidden = nArch === 0;
    archiveFilter.querySelector("input")!.checked = showArchived;
    archiveFilter.querySelector("span")!.textContent = `${t("proj.showArchived")} (${nArch})`;
  };

  app.innerHTML = shell(
    me,
    t("nav.projects"),
    `<main class="plan-workspace proj-list" aria-labelledby="proj-list-title">
      <header class="plan-workspace-heading">
        <h1 id="proj-list-title">${t("common.overview")}</h1>
        <div class="proj-list-actions">
          <label class="proj-arch" id="projArch" hidden><input type="checkbox" class="sw" role="switch" /> <span></span></label>
          ${canCreate ? `<button type="button" class="primary" id="pj-new" disabled aria-haspopup="dialog" aria-controls="pj-dialog">${icon("plus", 16)} ${t("proj.newTitle")}</button>` : ""}
        </div>
      </header>
      <div class="list stack proj-list-content">
      <div class="proj-load-state" id="proj-load-state">
        <p class="plan-workspace-notice muted" id="proj-loading" role="status" data-delayed-loading>${t("common.loading")}</p>
        <p class="plan-workspace-notice error" id="proj-load-error" role="alert" hidden>${t("proj.listLoadFailed")}</p>
        <button type="button" id="proj-retry" hidden>${t("plans.wizardRetry")}</button>
      </div>
      ${
        canCreate
          ? `<dialog class="plan-create" id="pj-dialog" aria-labelledby="pj-title">
               <form class="plan-create-form" id="pj-form">
                 <header class="plan-create-head"><h2 id="pj-title">${t("proj.newTitle")}</h2>
                   <button type="button" class="icon-btn" data-pj-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
                 </header>
                 <div class="plan-create-body project-create-fields">
                   <div class="field"><label for="pj-name">${t("proj.name")}</label>
                     <input id="pj-name" maxlength="120" placeholder="${t("proj.namePh")}" autocomplete="off" autofocus aria-required="true" aria-describedby="pj-msg" /></div>
                   <div class="field"><label for="pj-desc">${t("proj.desc")}</label>
                     <textarea id="pj-desc" rows="3" placeholder="${t("proj.descPh")}"></textarea></div>
                   <fieldset class="plan-create-options" id="pj-folder">
                     <legend>${t("plans.wizardFolder")}</legend>
                     <div class="plan-create-list"></div>
                   </fieldset>
                   <p class="create-msg" id="pj-msg" role="status"></p>
                 </div>
                 <footer class="plan-create-foot">
                   <button type="button" data-pj-close>${t("common.cancel")}</button>
                   <button class="primary" type="submit" id="pj-go">${icon("plus", 14)} ${t("proj.create")}</button>
                 </footer>
               </form>
             </dialog>`
          : ""
      }
      <div class="plan-tree workspace-explorer proj-tree" id="projTree" aria-label="${t("pt.treeLabel")}" hidden></div>
      </div>
    </main>`, "", true,
  );
  wireShell(app);
  const tree = app.querySelector<HTMLElement>("#projTree")!;
  const archiveFilter = app.querySelector<HTMLLabelElement>("#projArch")!;
  const createButton = app.querySelector<HTMLButtonElement>("#pj-new");
  const loadState = app.querySelector<HTMLElement>("#proj-load-state")!;
  const loading = app.querySelector<HTMLElement>("#proj-loading")!;
  const loadError = app.querySelector<HTMLElement>("#proj-load-error")!;
  const retry = app.querySelector<HTMLButtonElement>("#proj-retry")!;
  const reloadTree = async () => {
    const request = ++loadRequest;
    const returnFocus = document.activeElement === retry;
    retry.disabled = true;
    try {
      const [nextList, nextFolders] = await Promise.all([api.projects(), api.projectFolderList()]);
      if (!tree.isConnected || request !== loadRequest) return;
      list = nextList;
      folders = nextFolders;
      paint();
      tree.hidden = false;
      loadState.hidden = true;
      if (createButton) createButton.disabled = false;
      if (returnFocus) tree.querySelector<HTMLButtonElement>(".tree-folder-toggle")?.focus();
    } catch {
      if (!tree.isConnected || request !== loadRequest) return;
      loadState.hidden = false;
      loadError.hidden = false;
      retry.hidden = false;
      if (returnFocus) {
        retry.disabled = false;
        retry.focus();
      }
    } finally {
      if (request === loadRequest) {
        loading.hidden = true;
        retry.disabled = false;
      }
    }
  };
  retry.addEventListener("click", () => void reloadTree());
  void reloadTree();
  archiveFilter.querySelector("input")!.addEventListener("change", (e) => {
    showArchived = (e.target as HTMLInputElement).checked;
    try {
      localStorage.setItem("sidc_proj_archived", showArchived ? "1" : "0");
    } catch {
      /* ignore */
    }
    paint();
  });
  if (!createButton) return;
  const dialog = app.querySelector<HTMLDialogElement>("#pj-dialog")!;
  const form = app.querySelector<HTMLFormElement>("#pj-form")!;
  const nameInput = form.querySelector<HTMLInputElement>("#pj-name")!;
  const descriptionInput = form.querySelector<HTMLTextAreaElement>("#pj-desc")!;
  const folderInput = form.querySelector<HTMLFieldSetElement>("#pj-folder")!;
  const msg = form.querySelector<HTMLElement>("#pj-msg")!;
  const toggle = createButton;
  const submit = form.querySelector<HTMLButtonElement>("#pj-go")!;
  const closeButtons = form.querySelectorAll<HTMLButtonElement>("[data-pj-close]");
  toggle.addEventListener("click", () => {
    const choices = folders.map((f) => ({ id: f.id, label: projectFolderPath(folders, f.id) }));
    choices.sort((a, b) => a.label.localeCompare(b.label));
    folderInput.querySelector(".plan-create-list")!.innerHTML =
      creationChoice("folder", "", t("pt.root"), true) + choices.map((f) => creationChoice("folder", f.id, f.label)).join("");
    dialog.showModal();
  });
  closeButtons.forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (event) => { if (submit.disabled) event.preventDefault(); });
  dialog.addEventListener("close", () => toggle.focus());
  nameInput.addEventListener("input", () => {
    if (!nameInput.hasAttribute("aria-invalid")) return;
    nameInput.classList.remove("invalid");
    nameInput.removeAttribute("aria-invalid");
    msg.textContent = "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const name = nameInput.value.trim();
    if (!name) {
      msg.textContent = t("proj.needName");
      nameInput.classList.add("invalid");
      nameInput.setAttribute("aria-invalid", "true");
      nameInput.focus();
      return;
    }
    msg.textContent = "";
    nameInput.classList.remove("invalid");
    nameInput.removeAttribute("aria-invalid");
    const folderId = new FormData(form).get("folder")?.toString() || null;
    submit.disabled = true;
    closeButtons.forEach((button) => { button.disabled = true; });
    nameInput.readOnly = true;
    descriptionInput.readOnly = true;
    folderInput.disabled = true;
    try {
      const p = await api.createProject(name, descriptionInput.value.trim(), folderId);
      dialog.close();
      if (dialog.isConnected) location.hash = `#/projects/${p.id}`;
    } catch (e) {
      msg.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      submit.disabled = false;
      closeButtons.forEach((button) => { button.disabled = false; });
      nameInput.readOnly = false;
      descriptionInput.readOnly = false;
      folderInput.disabled = false;
    }
  });
}

// ─── Projektrahmen ────────────────────────────────────────────────────────

let searchKey: ((e: KeyboardEvent) => void) | null = null;

async function renderProject(app: HTMLElement, me: Me, id: string, tabIn?: string): Promise<void> {
  let project: ProjectDetail;
  try {
    project = await api.project(id);
  } catch (e) {
    app.innerHTML = shell(
      me,
      t("proj.heading"),
      `<div class="list"><div class="err-card ws-palette" role="alert"><h1>${t("proj.loadFailed")}</h1>
        <p class="error">${esc(e instanceof Error ? e.message : String(e))}</p><a href="#/projects">${t("proj.backToList")}</a></div></div>`,
      "",
      true,
    );
    wireShell(app);
    return;
  }
  const ctx: ProjCtx = {
    id,
    project,
    me,
    role: project.role,
    canEdit: project.role === "editor" || project.role === "owner",
    isOwner: project.role === "owner",
    isBuilder: !!project.is_builder,
  };
  const tabs = TABS.filter((x) => x.id !== "builder" || ctx.isBuilder);
  let tab: Tab = (tabs.find((x) => x.id === tabIn)?.id ?? "overview") as Tab;
  if (tabIn && !tabs.some((x) => x.id === tabIn)) tab = "overview";

  const shownTabs = tabs;
  const crumbs = `<a class="proj-back" href="#/projects">${icon("back", 16)} <span>${t("proj.backToList")}</span></a>`;

  app.innerHTML = shell(
    me,
    project.name,
    `<div class="proj-frame">
       ${project.archived ? `<div class="proj-banner">${icon("lock", 14)} ${t("proj.archivedBanner")}</div>` : ""}
       <header class="proj-head">
         <div class="proj-identity">
           <div class="proj-title-row">
             <h1>${esc(project.name)}</h1>
             <span class="badge" title="${t("tip.proj.role")}">${esc(t("proj.role." + project.role))}</span>
           </div>
           ${project.description ? `<p class="proj-desc">${esc(project.description)}</p>` : ""}
         </div>
         <span class="proj-head-actions">
           <button type="button" id="pjFind" class="pj-find" title="${t("rp.searchHint")}" aria-label="${t("rp.searchHint")}" aria-keyshortcuts="/" aria-haspopup="dialog">${icon("search", 16)} <span class="pj-find-lbl">${t("rp.searchBtn")}</span> <kbd>/</kbd></button>
         </span>
       </header>
       <nav class="proj-tabs" aria-label="${esc(project.name)}">${shownTabs
         .map(
           (x, i) =>
             (i && shownTabs[i - 1].g !== x.g ? '<span class="proj-tab-sep" aria-hidden="true"></span>' : "") +
             `<a class="proj-tab ${x.id === tab ? "active" : ""}" ${x.id === tab ? 'aria-current="page"' : ""} href="#/projects/${id}/${x.id}" title="${t(x.key + "Hint")}">${icon(x.ic, 16)}<span>${t(x.key)}</span>${x.id === "feedback" ? '<span class="proj-tab-badge" hidden></span>' : ""}</a>`,
         )
         .join("")}</nav>
       <div class="proj-body" id="projBody"></div>
     </div>`,
    crumbs,
    true,
  );
  wireShell(app);
  const body = app.querySelector<HTMLElement>("#projBody")!;
  body.dataset.tab = tab;
  // aktiven Reiter in der Leiste sichtbar halten (schmale Bildschirme scrollen seitlich)
  app.querySelector(".proj-tab.active")?.scrollIntoView?.({ block: "nearest", inline: "center" });
  // Reiterleiste ohne sichtbare Scrollleiste: Mausrad scrollt seitlich, weiche Kante zeigt weitere Reiter an
  const tabBar = app.querySelector<HTMLElement>(".proj-tabs")!;
  const syncMore = () => {
    const more = [tabBar.scrollLeft > 2 ? "start" : "", tabBar.scrollLeft + tabBar.clientWidth < tabBar.scrollWidth - 2 ? "end" : ""];
    tabBar.dataset.more = more.filter(Boolean).join(" ");
  };
  tabBar.addEventListener("scroll", syncMore, { passive: true });
  tabBar.addEventListener("wheel", (e) => {
    if (tabBar.scrollWidth <= tabBar.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    tabBar.scrollLeft += e.deltaY;
  }, { passive: false });
  new ResizeObserver(syncMore).observe(tabBar);

  // Zähler „neu" am Tab Feedback (im Feedback-Tab pflegt ihn der Tab selbst)
  if (tab !== "feedback") {
    void import("./projectFeedbackApi").then((m) => m.feedbackApi.newCount(id).then(m.setFeedbackBadge)).catch(() => {});
  }

  // Projektsuche (Fenster der Einfügen-Auswahl), Tastenkürzel „/" wenn nichts fokussiert ist
  const openSearch = async () => {
    if (modalOpen()) return;
    const { openRefPicker } = await import("./refPicker");
    void openRefPicker({ projectId: id, mode: "search", isBuilder: ctx.isBuilder });
  };
  app.querySelector("#pjFind")?.addEventListener("click", () => void openSearch());
  if (searchKey) document.removeEventListener("keydown", searchKey);
  searchKey = (e: KeyboardEvent) => {
    if (!app.querySelector("#pjFind")) {
      document.removeEventListener("keydown", searchKey!);
      return;
    }
    const el = e.target as HTMLElement | null;
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || modalOpen()) return;
    if (el?.closest("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    void openSearch();
  };
  document.addEventListener("keydown", searchKey);

  // Mitglieder und seltene Projektaktionen (nur Owner) im Drei-Punkte-Menü neben der Suche, auch per Rechtsklick auf den Kopf
  {
    const head = app.querySelector<HTMLElement>(".proj-head")!;
    rowActions(
      head,
      project.name,
      (ctx.isOwner ? action(t("proj.edit"), "edit", 'id="pjEdit"') : "") +
        action(t("proj.tab.members"), "users", 'id="pjMembers"') +
        action(t("proj.tab.activity"), "audit", 'id="pjActivity"') +
        (ctx.isOwner
          ? action(project.archived ? t("proj.unarchive") : t("proj.archive"), project.archived ? "unlock" : "lock", `id="pjArch" title="${project.archived ? t("proj.unarchiveHint") : t("proj.archiveHint")}"`) +
            action(t("proj.delete"), "trash", 'id="pjDel"', true)
          : ""),
    );
    // Menüknopf gehört in die Aktionsgruppe neben die Suche
    app.querySelector(".proj-head-actions")!.append(head.querySelector(".tree-row-actions")!);
    app.querySelector("#pjMembers")?.addEventListener("click", () => {
      void openMembersDialog(ctx, project.name).catch(toastError);
    });
    app.querySelector("#pjActivity")?.addEventListener("click", () => {
      void import("./projectActivity").then((m) => m.openActivityDialog(ctx)).catch(toastError);
    });
    app.querySelector("#pjEdit")?.addEventListener("click", () => editProjectDialog(project, () => void renderProject(app, me, id, tab)));
    app.querySelector("#pjArch")?.addEventListener("click", async () => {
      try {
        await api.patchProject(id, { archived: !project.archived });
        void renderProject(app, me, id, tab);
      } catch (e) {
        toastError(e);
      }
    });
    app.querySelector("#pjDel")?.addEventListener("click", async () => {
      if (!(await confirmDialog(t("proj.deleteConfirm"), { danger: true, trash: true }))) return;
      try {
        await api.deleteProject(id);
        location.hash = "#/projects";
      } catch (e) {
        toastError(e);
      }
    });
  }

  try {
    if (tab === "overview") (await import("./projectOverview")).mountOverview(body, ctx);
    else if (tab === "public" || tab === "builder") (await import("./projectDocs")).mountDocs(body, ctx, tab);
    else if (tab === "directory") (await import("./projectDirectory")).mountDirectory(body, ctx);
    else if (tab === "timeline") (await import("./projectTimeline")).mountTimeline(body, ctx);
    else if (tab === "plans") await mountPlans(body, ctx);
    else if (tab === "tasks") (await import("./projectBoard")).mountBoard(body, ctx);
    else if (tab === "feedback") (await import("./projectFeedback")).mountFeedback(body, ctx);
    else if (tab === "whiteboard") (await import("./projectWhiteboard")).mountWhiteboard(body, ctx);
  } catch (e) {
    body.innerHTML = `<p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>`;
    console.error(e);
  }
}

function editProjectDialog(project: Pick<ProjectItem, "id" | "name" | "description">, done: () => void): void {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create";
  dialog.setAttribute("aria-labelledby", "pe-title");
  dialog.innerHTML = `<form class="plan-create-form" novalidate>
      <header class="plan-create-head"><h2 id="pe-title">${t("proj.edit")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body project-create-fields">
        <div class="field"><label for="pe-n">${t("proj.name")}</label>
          <input id="pe-n" maxlength="120" placeholder="${t("proj.namePh")}" autocomplete="off" aria-required="true" aria-describedby="pe-msg" /></div>
        <div class="field"><label for="pe-d">${t("proj.desc")}</label>
          <textarea id="pe-d" rows="4" placeholder="${t("proj.descPh")}"></textarea></div>
        <p class="create-msg" id="pe-msg" role="status"></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${t("common.cancel")}</button>
        <button class="primary" type="submit" data-save>${t("common.save")}</button>
      </footer>
    </form>`;
  // Im Arbeitsbereich einhängen, damit der Dialog dessen Palette übernimmt
  (document.querySelector(".workspace-shell") ?? document.body).append(dialog);
  const form = dialog.querySelector("form")!;
  const name = dialog.querySelector<HTMLInputElement>("#pe-n")!;
  const desc = dialog.querySelector<HTMLTextAreaElement>("#pe-d")!;
  const msg = dialog.querySelector<HTMLElement>("#pe-msg")!;
  const save = dialog.querySelector<HTMLButtonElement>("[data-save]")!;
  const closers = dialog.querySelectorAll<HTMLButtonElement>("[data-close]");
  name.value = project.name;
  desc.value = project.description ?? "";
  let saved = false;
  closers.forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (e) => { if (save.disabled) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (saved) done();
    else if (opener?.isConnected) opener.focus();
  });
  name.addEventListener("input", () => {
    if (!name.hasAttribute("aria-invalid")) return;
    name.removeAttribute("aria-invalid");
    name.classList.remove("invalid");
    msg.textContent = "";
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    const value = name.value.trim();
    if (!value) {
      msg.textContent = t("proj.needName");
      name.classList.add("invalid");
      name.setAttribute("aria-invalid", "true");
      name.focus();
      return;
    }
    save.disabled = true;
    closers.forEach((b) => (b.disabled = true));
    msg.textContent = "";
    try {
      await api.patchProject(project.id, { name: value, description: desc.value.trim() });
      saved = true;
      toast(t("proj.saved"), { kind: "success" });
      dialog.close();
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      save.disabled = false;
      closers.forEach((b) => (b.disabled = false));
    }
  });
  dialog.showModal();
  name.focus();
}

// ─── Tab „Pläne" ──────────────────────────────────────────────────────────

async function mountPlans(host: HTMLElement, ctx: ProjCtx): Promise<void> {
  const [plans, folders, maps] = await Promise.all([
    api.projectPlans(ctx.id),
    api.projectFolders(ctx.id).catch((): PlanFolder[] => []),
    api.maps().catch(() => []),
  ]);
  const ready = maps.filter((m) => m.status === "ready");
  const canCreate = ctx.canEdit && ready.length > 0;
  host.innerHTML = `
    <div class="proj-plans">
      <header class="proj-sec-head">
        <span class="proj-sec-hint"></span>
        <span class="grow"></span>
        ${ctx.canEdit ? `<button type="button" id="pp-move" title="${t("proj.plans.moveHint")}" aria-haspopup="dialog">${icon("move", 16)} ${t("proj.plans.move")}</button>` : ""}
        ${canCreate ? `<button type="button" class="primary" id="pp-new" aria-haspopup="dialog">${icon("plus", 16)} ${t("plans.new")}</button>` : ""}
      </header>
      ${ctx.canEdit && !canCreate ? `<p class="plan-workspace-notice muted">${t("plans.noMap")}</p>` : ""}
      <div class="plan-tree" id="ppTree"></div>
    </div>`;
  host.querySelector(".proj-sec-hint")!.replaceWith(hoverHint(t("proj.plans.intro")));
  const reload = () => {
    if (host.isConnected) void mountPlans(host, ctx).catch(toastError);
  };
  renderPlanTree(host.querySelector<HTMLElement>("#ppTree")!, plans, folders, ctx.canEdit, {
    projectId: ctx.id,
    emptyRootText: t("proj.plans.empty"),
    user: { id: ctx.me.id, isAdmin: ctx.me.role === "admin" },
    mapName: (mid) => maps.find((m) => m.id === mid)?.name ?? mid,
    onChanged: reload,
    onDeletePlan: async (p) => {
      if (await confirmDialog(t("plans.confirmDelete"), { danger: true, trash: true })) {
        try {
          await api.deletePlan(p.id);
          reload();
        } catch (e) {
          toastError(e);
        }
      }
    },
    isMissionBuilder: ctx.me.is_mission_builder_effective,
    onDetachPlan: ctx.canEdit
      ? async (p) => {
          if (!(await confirmDialog(t("proj.plans.detachConfirm"), { okLabel: t("proj.plans.detach") }))) return;
          try {
            await api.setPlanProject(p.id, null);
            reload();
          } catch (e) {
            toastError(e);
          }
        }
      : undefined,
  });
  host.querySelector("#pp-new")?.addEventListener("click", () =>
    openPlanCreate(host.closest<HTMLElement>(".workspace-shell") ?? document.body, maps, folders, ctx.me.id, ctx.id),
  );
  host.querySelector("#pp-move")?.addEventListener("click", () => movePlanDialog(ctx, reload));
}

/** „Bestehenden Plan hierher verschieben": eigene Pläne ohne Projekt zur Auswahl. */
async function movePlanDialog(ctx: ProjCtx, done: () => void): Promise<void> {
  let own: PlanItem[] = [];
  try {
    own = (await api.plans()).filter((p) => p.level === "owner" && !p.project_id);
  } catch (e) {
    toastError(e);
    return;
  }
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create";
  dialog.setAttribute("aria-labelledby", "mv-title");
  dialog.innerHTML = `<form class="plan-create-form" novalidate>
      <header class="plan-create-head"><h2 id="mv-title">${t("proj.plans.move")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body">
        ${
          own.length
            ? `<fieldset class="plan-create-options">
                 <legend>${t("proj.plans.moveText")}</legend>
                 <div class="plan-create-list">${own.map((p, i) => creationChoice("plan", p.id, p.name, i === 0)).join("")}</div>
               </fieldset>`
            : `<p class="muted">${t("proj.plans.moveNone")}</p>`
        }
        <p class="create-msg" data-msg role="status"></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${t("common.cancel")}</button>
        <button class="primary" type="submit" data-save ${own.length ? "" : "disabled"}>${t("proj.plans.moveGo")}</button>
      </footer>
    </form>`;
  (document.querySelector(".workspace-shell") ?? document.body).append(dialog);
  const save = dialog.querySelector<HTMLButtonElement>("[data-save]")!;
  let moved = false;
  dialog.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (moved) done();
    else if (opener?.isConnected) opener.focus();
  });
  dialog.querySelector("form")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pid = dialog.querySelector<HTMLInputElement>('input[name="plan"]:checked')?.value;
    if (!pid || save.disabled) return;
    save.disabled = true;
    try {
      await api.setPlanProject(pid, ctx.id);
      moved = true;
      toast(t("proj.plans.moved"), { kind: "success" });
      dialog.close();
    } catch (err) {
      dialog.querySelector<HTMLElement>("[data-msg]")!.textContent = err instanceof Error ? err.message : String(err);
      save.disabled = false;
    }
  });
  dialog.showModal();
  dialog.querySelector<HTMLElement>('input[name="plan"]:checked, [data-close]')?.focus();
}
