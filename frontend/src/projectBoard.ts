// Aufgaben-Board (Kanban): Spalten Offen / In Arbeit / Review / Erledigt. Karten per Maus oder Touch ziehbar.
import { api, type PlanItem, type ProjectMember, type ProjectTask, type TaskPriority, type TaskStatus } from "./api";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { icon } from "./icons";
import { t } from "./i18n";
import { renderMarkdown } from "./md";
import { attachMdToolbar } from "./mdtoolbar";
import { a11yModal, confirmDialog, toast, toastError } from "./notify";
import { codeOf, copyBtn, copyCode, mountBacklinks, onDeepLink, takeDeepLink, wireCopyButtons, wireRefChips } from "./projectRefs";
import { type ProjCtx, dragWith, fmtDate, modalOpen, startPolling, todayStr } from "./projectUtil";
import { hoverHint } from "./ui";

const COLS: TaskStatus[] = ["open", "doing", "review", "done"];
const PRIOS: TaskPriority[] = ["low", "normal", "high"];

export function mountBoard(host: HTMLElement, ctx: ProjCtx): void {
  let tasks: ProjectTask[] = [];
  let members: ProjectMember[] = [];
  let plans: PlanItem[] = [];
  let dragging = false;
  let mineOnly = false;
  try {
    mineOnly = localStorage.getItem(`sidc_proj_mine:${ctx.id}`) === "1";
  } catch {
    /* ignore */
  }

  host.innerHTML = `
    <div class="kb-wrap">
      <div class="kb-bar">
        <div class="segmented" role="group" aria-label="${t("proj.task.filter")}">
          <button type="button" class="seg-btn" data-flt="all" title="${t("proj.task.filterAll")}">${t("proj.task.filterAll")}</button>
          <button type="button" class="seg-btn" data-flt="me" title="${t("proj.task.filterMine")}">${t("proj.task.filterMine")}</button>
        </div>
        ${ctx.canEdit ? "" : `<span class="muted">${t("proj.task.hintRo")}</span>`}
      </div>
      <div class="kb-cols" id="kbCols"></div>
    </div>`;
  const cols = host.querySelector<HTMLElement>("#kbCols")!;
  if (ctx.canEdit) host.querySelector(".kb-bar")!.append(hoverHint(t("proj.task.hint")));

  // Deep-Link ?task=<id> (aus Verweis-Chips/Suche): Aufgabe im Detaildialog öffnen
  let wantTask = takeDeepLink().get("task") ?? "";
  const openById = async (id: string) => {
    let task = tasks.find((x) => x.id === id);
    if (!task) task = (await api.projectTasks(ctx.id).catch((): ProjectTask[] => [])).find((x) => x.id === id); // Filter „Meine" ausgeblendet?
    if (task) void openTaskDialog(ctx, task, members, plans, reload);
    else toast(t("ref.unavailable"), { kind: "warn" });
  };
  onDeepLink(host, ctx.id, ["tasks"], (p) => {
    const id = p.get("task");
    if (!id) return false;
    void openById(id);
    return true;
  });

  const assigneeName = (x: ProjectTask): string =>
    x.assignee_label || members.find((m) => m.subject_type === "user" && m.subject_id === x.assignee_id)?.name || "";
  const sorted = (st: TaskStatus) => tasks.filter((x) => x.status === st).sort((a, b) => a.ordering - b.ordering);

  const paintBar = () =>
    host.querySelectorAll<HTMLElement>("[data-flt]").forEach((b) => {
      const active = (b.dataset.flt === "me") === mineOnly;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });

  const cardHtml = (x: ProjectTask): string => {
    const late = !!x.due_date && x.status !== "done" && x.due_date < todayStr();
    const who = assigneeName(x);
    return `<article class="kb-card ${ctx.canEdit ? "can-drag" : ""}" data-id="${esc(x.id)}">
      ${ctx.canEdit ? `<span class="kb-grip" title="${t("proj.task.drag")}">${icon("drag", 14)}</span>` : ""}
      <div class="kb-card-head"><button type="button" class="kb-title">${esc(x.title)}</button></div>
      <div class="kb-meta">
        ${x.priority !== "normal" ? `<span class="kb-prio p-${x.priority}">${t("proj.prio." + x.priority)}</span>` : ""}
        ${x.due_date ? `<span class="kb-due ${late ? "due-late" : ""}" title="${t("proj.task.due")}">${icon("calendar", 12)} ${esc(fmtDate(x.due_date))}</span>` : ""}
        ${who ? `<span class="kb-who" title="${t("proj.task.assignee")}">${icon("users", 12)} ${esc(who)}</span>` : ""}
      </div>
      ${
        x.plan_id || x.doc_id
          ? `<div class="kb-links">${x.plan_id ? `<a href="#/plans/${esc(x.plan_id)}" title="${t("proj.task.openPlan")}">${icon("map", 12)} ${esc(x.plan_name || t("proj.task.plan"))}</a>` : ""}${
              x.doc_id ? `<span class="kb-doclink">${icon("notes", 12)} ${esc(x.doc_name || t("proj.task.doc"))}</span>` : ""
            }</div>`
          : ""
      }
    </article>`;
  };

  const paint = () => {
    paintBar();
    const keepScroll = cols.scrollLeft;
    cols.innerHTML = COLS.map((st) => {
      const list = sorted(st);
      return `<section class="kb-col col-${st}" data-st="${st}" aria-label="${t("proj.col." + st)}">
        <header><h2>${t("proj.col." + st)}</h2><span class="kb-count">${list.length}</span></header>
        <div class="kb-list">${list.map(cardHtml).join("")}${
          list.length ? "" : `<div class="kb-empty muted">${t("proj.task.emptyColRo")}</div>`
        }</div>
        ${
          ctx.canEdit
            ? `<form class="kb-add"><input required maxlength="200" placeholder="${t("proj.task.titlePh")}" aria-label="${t("proj.task.titlePh")}" />
                <button type="submit" class="icon-btn" title="${t("proj.task.add")}" aria-label="${t("proj.task.add")}">${icon("plus", 16)}</button></form>`
            : ""
        }
      </section>`;
    }).join("");
    cols.scrollLeft = keepScroll;
    wire();
  };

  const reload = async () => {
    tasks = await api.projectTasks(ctx.id, mineOnly ? { assignee: "me" } : {});
    if (!dragging) paint();
  };

  const wire = () => {
    cols.querySelectorAll<HTMLFormElement>(".kb-add").forEach((add) => {
      const st = (add.closest(".kb-col") as HTMLElement).dataset.st as TaskStatus;
      const inp = add.querySelector("input")!;
      const submit = add.querySelector("button")!;
      add.addEventListener("submit", async (event) => {
        event.preventDefault();
        const title = inp.value.trim();
        if (!title || submit.disabled) return;
        submit.disabled = true;
        inp.readOnly = true;
        try {
          await api.createProjectTask(ctx.id, { title, status: st, ordering: sorted(st).length });
          inp.value = "";
          await reload();
          cols.querySelector<HTMLElement>(`.kb-col[data-st="${st}"] .kb-add input`)?.focus({ preventScroll: true });
        } catch (e) {
          toastError(e);
        } finally {
          submit.disabled = false;
          inp.readOnly = false;
        }
      });
    });
    cols.querySelectorAll<HTMLElement>(".kb-card").forEach((card) => {
      const task = tasks.find((x) => x.id === card.dataset.id)!;
      const head = card.querySelector<HTMLElement>(".kb-card-head")!;
      rowActions(head, task.title, action(t("ref.copyCode"), "link", "data-task-copy"));
      const open = () => void openTaskDialog(ctx, task, members, plans, reload);
      card.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("[data-task-copy]")) return void copyCode(codeOf("task", task.id));
        if ((e.target as HTMLElement).closest("a, .tree-row-actions")) return;
        if (suppressClick) return;
        open();
      });
      if (ctx.canEdit) card.addEventListener("pointerdown", (e) => startDrag(card, task, e));
    });
  };

  let suppressClick = false;

  const startDrag = (card: HTMLElement, task: ProjectTask, e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("a, .tree-row-actions")) return;
    // Touch: nur am Griff ziehen (sonst scrollt die Seite/das Board); Maus: überall nach 5 px
    if (e.pointerType !== "mouse" && !(e.target as HTMLElement).closest(".kb-grip")) return;
    let ghost: HTMLElement | null = null;
    const mark = document.createElement("div");
    mark.className = "kb-drop";
    let target: { st: TaskStatus; idx: number } | null = null;
    const ox = e.clientX - card.getBoundingClientRect().left;
    const oy = e.clientY - card.getBoundingClientRect().top;

    dragWith(
      card,
      e,
      (ev) => {
        if (!ghost) {
          dragging = true;
          ghost = card.cloneNode(true) as HTMLElement;
          ghost.classList.add("kb-ghost");
          ghost.style.width = `${card.offsetWidth}px`;
          document.body.appendChild(ghost);
          card.classList.add("dragging");
        }
        ghost.style.left = `${ev.clientX - ox}px`;
        ghost.style.top = `${ev.clientY - oy}px`;
        // Rand-Autoscroll des Boards (schmale Bildschirme)
        const r = cols.getBoundingClientRect();
        if (ev.clientX < r.left + 36) cols.scrollLeft -= 14;
        else if (ev.clientX > r.right - 36) cols.scrollLeft += 14;
        const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const col = el?.closest<HTMLElement>(".kb-col");
        if (!col) {
          mark.remove();
          target = null;
          return;
        }
        const list = col.querySelector<HTMLElement>(".kb-list")!;
        const others = [...list.querySelectorAll<HTMLElement>(".kb-card")].filter((c) => c !== card);
        let idx = others.length;
        for (let i = 0; i < others.length; i++) {
          const b = others[i].getBoundingClientRect();
          if (ev.clientY < b.top + b.height / 2) {
            idx = i;
            break;
          }
        }
        target = { st: col.dataset.st as TaskStatus, idx };
        list.querySelector(".kb-empty")?.remove();
        if (idx < others.length) list.insertBefore(mark, others[idx]);
        else list.appendChild(mark);
      },
      async (_ev, moved) => {
        ghost?.remove();
        mark.remove();
        card.classList.remove("dragging");
        if (!moved) {
          dragging = false;
          return;
        }
        suppressClick = true;
        setTimeout(() => (suppressClick = false), 0);
        const tg = target;
        if (!tg) {
          dragging = false;
          paint();
          return;
        }
        // lokal sofort umsortieren, dann Server
        const list = sorted(tg.st).filter((x) => x.id !== task.id);
        list.splice(tg.idx, 0, task);
        task.status = tg.st;
        list.forEach((x, i) => (x.ordering = i));
        dragging = false;
        paint();
        try {
          await api.moveProjectTask(ctx.id, task.id, tg.st, tg.idx);
          await reload();
        } catch (err) {
          toastError(err);
          await reload().catch(() => {});
        }
      },
      5,
    );
  };

  host.querySelectorAll<HTMLElement>("[data-flt]").forEach((b) =>
    b.addEventListener("click", () => {
      mineOnly = b.dataset.flt === "me";
      try {
        localStorage.setItem(`sidc_proj_mine:${ctx.id}`, mineOnly ? "1" : "0");
      } catch {
        /* ignore */
      }
      void reload().catch(toastError);
    }),
  );

  cols.innerHTML = `<p class="muted" data-delayed-loading>${t("common.loading")}</p>`;
  void Promise.all([
    // Zuständige = alle Nutzer mit Zugriff, auch über Gruppen (nicht nur direkt eingetragene Mitglieder)
    api
      .projectAssignees(ctx.id)
      .then((a): ProjectMember[] => a.map((u) => ({ subject_type: "user", subject_id: u.user_id, role: "viewer", name: u.label })))
      .catch((): ProjectMember[] => []),
    api.projectPlans(ctx.id).catch((): PlanItem[] => []),
  ]).then(([m, p]) => {
    members = m;
    plans = p;
    return reload();
  }).then(() => {
    if (!wantTask) return;
    const w = wantTask;
    wantTask = "";
    return openById(w);
  }).catch((e) => {
    cols.innerHTML = `<p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>`;
  });
  startPolling(
    host,
    reload,
    () => dragging || modalOpen() || !!cols.querySelector(".tree-menu:popover-open, .kb-add input:focus, .kb-add input:not(:placeholder-shown)"),
  );
}

async function openTaskDialog(
  ctx: ProjCtx,
  task: ProjectTask,
  members: ProjectMember[],
  plans: PlanItem[],
  done: () => Promise<void>,
): Promise<void> {
  const users = members.filter((m) => m.subject_type === "user");
  // Dokumente für den Bezug (Missionsbau-Dokumente nur für Builder)
  const docs = [
    ...(await api.projectDocs(ctx.id, "public").catch(() => [])),
    ...(ctx.isBuilder ? await api.projectDocs(ctx.id, "builder").catch(() => []) : []),
  ].filter((d) => d.kind === "doc");
  const ro = !ctx.canEdit;
  const dis = ro ? "disabled" : "";
  const back = document.createElement("div");
  back.className = "edit-modal";
  back.innerHTML = `<div class="card stack kb-dlg" style="width:min(34rem,94vw);max-height:92vh;overflow:auto">
    <div class="row" style="justify-content:space-between;align-items:center">
      <h1 style="margin:0;font-size:1.05rem">${t("proj.task.edit")}</h1>${copyBtn("task", task.id, "icon-btn", 15)}
    </div>
    <label class="muted" for="tk-t">${t("proj.task.title")}</label>
    <input id="tk-t" maxlength="200" value="${esc(task.title)}" placeholder="${t("proj.task.titlePh")}" ${dis} />
    <label class="muted" for="tk-d">${t("proj.task.desc")}</label>
    <textarea id="tk-d" rows="5" maxlength="20000" placeholder="${t("proj.task.descPh")}" ${dis}>${esc(task.description)}</textarea>
    <div class="md-preview kb-prev" id="tk-prev" hidden></div>
    <div class="kb-dlg-grid">
      <div class="field"><label class="muted" for="tk-s">${t("proj.task.status")}</label>
        <select id="tk-s" ${dis}>${COLS.map((s) => `<option value="${s}" ${s === task.status ? "selected" : ""}>${t("proj.col." + s)}</option>`).join("")}</select></div>
      <div class="field"><label class="muted" for="tk-p">${t("proj.task.priority")}</label>
        <select id="tk-p" ${dis}>${PRIOS.map((s) => `<option value="${s}" ${s === task.priority ? "selected" : ""}>${t("proj.prio." + s)}</option>`).join("")}</select></div>
      <div class="field"><label class="muted" for="tk-a">${t("proj.task.assignee")}</label>
        <select id="tk-a" ${dis}><option value="">${t("proj.unassigned")}</option>${users
          .map((m) => `<option value="${esc(m.subject_id)}" ${m.subject_id === task.assignee_id ? "selected" : ""}>${esc(m.name || m.subject_id.slice(0, 8))}</option>`)
          .join("")}${
          task.assignee_id && !users.some((m) => m.subject_id === task.assignee_id)
            ? `<option value="${esc(task.assignee_id)}" selected>${esc(task.assignee_label || task.assignee_id.slice(0, 8))}</option>`
            : ""
        }</select></div>
      <div class="field"><label class="muted" for="tk-due">${t("proj.task.due")}</label>
        <input id="tk-due" type="date" value="${esc(task.due_date ?? "")}" ${dis} /></div>
      <div class="field"><label class="muted" for="tk-pl">${t("proj.task.plan")}</label>
        <select id="tk-pl" ${dis}><option value="">${t("proj.task.none")}</option>${plans
          .map((p) => `<option value="${esc(p.id)}" ${p.id === task.plan_id ? "selected" : ""}>${esc(p.name)}</option>`)
          .join("")}</select></div>
      <div class="field"><label class="muted" for="tk-dc">${t("proj.task.doc")}</label>
        <select id="tk-dc" ${dis}><option value="">${t("proj.task.none")}</option>${docs
          .map((d) => `<option value="${esc(d.id)}" ${d.id === task.doc_id ? "selected" : ""}>${esc(d.name)}</option>`)
          .join("")}</select></div>
    </div>
    <h4 class="th-title">${t("thread.title")}</h4>
    <div id="tk-thread" class="th"></div>
    <div id="tk-bl"></div>
    <details class="kb-hist"><summary>${t("act.history")}</summary><div id="tk-hist"></div></details>
    <div class="row" style="justify-content:space-between">
      ${ctx.canEdit ? `<button class="danger" data-del title="${t("common.delete")}">${icon("trash", 14)} ${t("common.delete")}</button>` : "<span></span>"}
      <span class="row"><button data-c>${ro ? t("common.close") : t("common.cancel")}</button>
      ${ro ? "" : `<button class="primary" data-ok>${t("common.save")}</button>`}</span>
    </div></div>`;
  document.body.appendChild(back);
  a11yModal(back, t("proj.task.edit"));
  const close = () => back.remove();
  wireCopyButtons(back);
  void mountBacklinks(back.querySelector<HTMLElement>("#tk-bl")!, ctx.id, "task", task.id);
  // Beschreibung: Markdown-Leiste mit „Einfügen" + Vorschau mit Verweis-Chips (nur wenn Codes vorkommen)
  const desc = back.querySelector<HTMLTextAreaElement>("#tk-d")!;
  const prev = back.querySelector<HTMLElement>("#tk-prev")!;
  const paintPrev = () => {
    prev.hidden = !desc.value.includes("{{");
    if (prev.hidden) return;
    prev.innerHTML = renderMarkdown(desc.value);
    void wireRefChips(prev, ctx.id);
  };
  if (!ro) attachMdToolbar(desc, { projectId: ctx.id, isBuilder: ctx.isBuilder });
  let prevTimer = 0;
  desc.addEventListener("input", () => {
    window.clearTimeout(prevTimer);
    prevTimer = window.setTimeout(paintPrev, 200);
  });
  paintPrev();
  back.addEventListener("mousedown", (e) => e.target === back && close());
  back.addEventListener("keydown", (e) => e.key === "Escape" && close());
  back.querySelector("[data-c]")!.addEventListener("click", close);
  void import("./projectThread").then((m) => m.mountThread(back.querySelector<HTMLElement>("#tk-thread")!, ctx, task.id));
  back.querySelector(".kb-hist")!.addEventListener(
    "toggle",
    async (ev) => {
      if (!(ev.target as HTMLDetailsElement).open) return;
      (await import("./projectActivity")).mountTaskHistory(back.querySelector<HTMLElement>("#tk-hist")!, ctx.id, task.id);
    },
    { once: true },
  );
  const v = (id: string) => back.querySelector<HTMLInputElement>(id)!.value;
  back.querySelector("[data-ok]")?.addEventListener("click", async () => {
    const title = v("#tk-t").trim();
    if (!title) {
      back.querySelector("#tk-t")!.classList.add("invalid");
      return;
    }
    try {
      await api.patchProjectTask(ctx.id, task.id, {
        title,
        description: v("#tk-d"),
        status: v("#tk-s") as TaskStatus,
        priority: v("#tk-p") as TaskPriority,
        assignee_id: v("#tk-a") || null,
        due_date: v("#tk-due") || null,
        plan_id: v("#tk-pl") || null,
        doc_id: v("#tk-dc") || null,
      });
      close();
      await done();
    } catch (e) {
      toastError(e);
    }
  });
  back.querySelector("[data-del]")?.addEventListener("click", async () => {
    if (!(await confirmDialog(t("proj.task.deleteConfirm"), { danger: true, trash: true }))) return;
    try {
      await api.deleteProjectTask(ctx.id, task.id);
      close();
      await done();
    } catch (e) {
      toastError(e);
    }
  });
}
