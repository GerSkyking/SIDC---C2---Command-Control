// Aufgaben-Board (Kanban): Spalten Offen / In Arbeit / Review / Erledigt. Karten per Maus oder Touch ziehbar.
import { api, type PlanItem, type ProjectMember, type ProjectTask, type TaskPriority, type TaskStatus } from "./api";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { icon } from "./icons";
import { t } from "./i18n";
import { renderMarkdown } from "./md";
import { attachMdToolbar } from "./mdtoolbar";
import { confirmDialog, toast, toastError } from "./notify";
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
            ? `<form class="kb-add"><input required maxlength="200" placeholder="${t("proj.task.addPh")}" aria-label="${t("proj.task.titlePh")}" />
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
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Fenster im Stil der Phasen-Notizen: Kopf, links die Bereiche, rechts Titel + Inhalt des Bereichs, Fußleiste
  const SECS = [
    { id: "details", ic: "settings", key: "proj.task.tabDetails" },
    { id: "desc", ic: "notes", key: "proj.task.tabDesc" },
    { id: "thread", ic: "textbox", key: "thread.title" },
    { id: "hist", ic: "versions", key: "act.history" },
  ] as const;
  type Sec = (typeof SECS)[number]["id"];
  let sec: Sec = "details";
  const back = document.createElement("dialog");
  back.className = "task-win ws-palette";
  back.setAttribute("aria-labelledby", "tk-h");
  back.innerHTML = `<div class="tw-form">
    <header class="tw-head"><span class="tw-ic">${icon("check", 16)}</span><strong id="tk-h">${t("proj.task.edit")}</strong>
      <span class="grow"></span>${copyBtn("task", task.id, "icon-btn", 16)}
      <button type="button" class="icon-btn" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button></header>
    <div class="tw-body">
      <nav class="tw-rail" role="tablist" aria-orientation="vertical" aria-label="${t("proj.task.sections")}">${SECS.map(
        (x) => `<button type="button" role="tab" class="tw-tab" id="tk-tab-${x.id}" data-sec="${x.id}" aria-controls="tk-p-${x.id}">${icon(x.ic, 16)}<span>${t(x.key)}</span><span class="tw-n" data-n="${x.id}"></span></button>`,
      ).join("")}</nav>
      <section class="tw-main">
        <div class="tw-title">
          <label class="visually-hidden" for="tk-t">${t("proj.task.title")}</label>
          <input id="tk-t" maxlength="200" value="${esc(task.title)}" placeholder="${t("proj.task.titlePh")}" autocomplete="off" ${dis} />
          <p class="tw-meta" id="tk-meta"></p>
        </div>
        <div class="tw-pane" role="tabpanel" id="tk-p-details" aria-labelledby="tk-tab-details">
          <div class="kb-dlg-grid">
            <div class="field"><label for="tk-s">${t("proj.task.status")}</label>
              <select id="tk-s" ${dis}>${COLS.map((s) => `<option value="${s}" ${s === task.status ? "selected" : ""}>${t("proj.col." + s)}</option>`).join("")}</select></div>
            <div class="field"><label for="tk-p">${t("proj.task.priority")}</label>
              <select id="tk-p" ${dis}>${PRIOS.map((s) => `<option value="${s}" ${s === task.priority ? "selected" : ""}>${t("proj.prio." + s)}</option>`).join("")}</select></div>
            <div class="field"><label for="tk-a">${t("proj.task.assignee")}</label>
              <select id="tk-a" ${dis}><option value="">${t("proj.unassigned")}</option>${users
                .map((m) => `<option value="${esc(m.subject_id)}" ${m.subject_id === task.assignee_id ? "selected" : ""}>${esc(m.name || m.subject_id.slice(0, 8))}</option>`)
                .join("")}${
                task.assignee_id && !users.some((m) => m.subject_id === task.assignee_id)
                  ? `<option value="${esc(task.assignee_id)}" selected>${esc(task.assignee_label || task.assignee_id.slice(0, 8))}</option>`
                  : ""
              }</select></div>
            <div class="field"><label for="tk-due">${t("proj.task.due")}</label>
              <input id="tk-due" type="date" value="${esc(task.due_date ?? "")}" ${dis} /></div>
            <div class="field"><label for="tk-pl">${t("proj.task.plan")}</label>
              <select id="tk-pl" ${dis}><option value="">${t("proj.task.none")}</option>${plans
                .map((p) => `<option value="${esc(p.id)}" ${p.id === task.plan_id ? "selected" : ""}>${esc(p.name)}</option>`)
                .join("")}</select></div>
            <div class="field"><label for="tk-dc">${t("proj.task.doc")}</label>
              <select id="tk-dc" ${dis}><option value="">${t("proj.task.none")}</option>${docs
                .map((d) => `<option value="${esc(d.id)}" ${d.id === task.doc_id ? "selected" : ""}>${esc(d.name)}</option>`)
                .join("")}</select></div>
          </div>
        </div>
        <div class="tw-pane tw-desc" role="tabpanel" id="tk-p-desc" aria-labelledby="tk-tab-desc" hidden>
          ${ro ? "" : `<div class="tw-tools"><span class="grow"></span>
            <button type="button" class="tw-tool" id="tk-pv" aria-pressed="false">${icon("eye", 16)} <span>${t("notes.preview")}</span></button></div>`}
          <textarea id="tk-d" maxlength="20000" placeholder="${t("proj.task.descPh")}" aria-label="${t("proj.task.desc")}" ${dis}>${esc(task.description)}</textarea>
          <div class="md-preview tw-view" id="tk-prev" hidden></div>
        </div>
        <div class="tw-pane" role="tabpanel" id="tk-p-thread" aria-labelledby="tk-tab-thread" hidden><div id="tk-thread" class="th"></div></div>
        <div class="tw-pane" role="tabpanel" id="tk-p-hist" aria-labelledby="tk-tab-hist" hidden>
          <div id="tk-bl"></div>
          <h4 class="ref-bl-title">${icon("versions", 14)} ${t("act.history")}</h4>
          <div id="tk-hist"></div>
        </div>
      </section>
    </div>
    <footer class="tw-foot">
      ${ctx.canEdit ? `<button type="button" class="danger" data-del>${icon("trash", 14)} ${t("common.delete")}</button>` : ""}
      <span class="grow"></span>
      <button type="button" data-c>${ro ? t("common.close") : t("common.cancel")}</button>
      ${ro ? "" : `<button type="button" class="primary" data-ok>${t("common.save")}</button>`}
    </footer></div>`;
  (document.querySelector(".workspace-shell") ?? document.body).append(back);
  const close = () => back.close();
  back.addEventListener("close", () => {
    back.remove();
    if (opener?.isConnected) opener.focus();
  });
  wireCopyButtons(back);
  const $ = <T extends HTMLElement>(s: string) => back.querySelector<T>(s)!;

  // Kurzangaben unter dem Titel (folgen den Feldern)
  const meta = () => {
    const st = $<HTMLSelectElement>("#tk-s").value;
    const pr = $<HTMLSelectElement>("#tk-p").value;
    const as = $<HTMLSelectElement>("#tk-a");
    const due = $<HTMLInputElement>("#tk-due").value;
    const late = !!due && due < todayStr() && st !== "done";
    $("#tk-meta").innerHTML = [
      `<span class="tw-st col-${st}">${esc(t("proj.col." + st))}</span>`,
      pr !== "normal" ? `<span class="kb-prio p-${pr}">${esc(t("proj.prio." + pr))}</span>` : "",
      as.value ? `<span>${icon("users", 13)} ${esc(as.selectedOptions[0]?.text ?? "")}</span>` : "",
      due ? `<span class="${late ? "due-late" : ""}">${icon("calendar", 13)} ${esc(fmtDate(due))}</span>` : "",
    ].join("");
  };
  back.querySelectorAll("#tk-s, #tk-p, #tk-a, #tk-due").forEach((el) => el.addEventListener("change", meta));
  meta();

  // Bereiche umschalten (Pfeiltasten in der Leiste wie bei Reitern)
  const tabs = [...back.querySelectorAll<HTMLButtonElement>(".tw-tab")];
  let threadMounted = false;
  let histMounted = false;
  const show = (next: Sec, focus = false) => {
    sec = next;
    for (const b of tabs) {
      const on = b.dataset.sec === sec;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    back.querySelectorAll<HTMLElement>(".tw-pane").forEach((p) => (p.hidden = p.id !== `tk-p-${sec}`));
    if (sec === "thread" && !threadMounted) {
      threadMounted = true;
      void import("./projectThread").then((m) => m.mountThread($("#tk-thread"), ctx, task.id));
    }
    if (sec === "hist" && !histMounted) {
      histMounted = true;
      void mountBacklinks($("#tk-bl"), ctx.id, "task", task.id);
      void import("./projectActivity").then((m) => m.mountTaskHistory($("#tk-hist"), ctx.id, task.id));
    }
    if (sec === "desc" && !ro && mode === "edit") desc.focus();
  };
  tabs.forEach((b, i) => {
    b.addEventListener("click", () => show(b.dataset.sec as Sec));
    b.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      show(tabs[(i + d + tabs.length) % tabs.length].dataset.sec as Sec, true);
    });
  });

  // Beschreibung: Formatierleiste (Umschalter in der Werkzeugzeile wie bei den Notizen) und Vorschau
  const desc = $<HTMLTextAreaElement>("#tk-d");
  const prev = $<HTMLElement>("#tk-prev");
  let mode: "edit" | "view" = ro ? "view" : "edit";
  const paintPrev = () => {
    prev.innerHTML = desc.value.trim() ? renderMarkdown(desc.value) : `<p class="muted">${t("notes.emptyView")}</p>`;
    void wireRefChips(prev, ctx.id);
  };
  if (!ro) {
    attachMdToolbar(desc, { projectId: ctx.id, isBuilder: ctx.isBuilder });
    const tg = back.querySelector<HTMLElement>(".mdtb-toggle");
    if (tg) {
      tg.classList.remove("icon-btn");
      tg.classList.add("tw-tool");
      tg.innerHTML = `${icon("keyboard", 16)} <span>${t("notes.format")}</span>`;
      tg.setAttribute("aria-label", t("notes.format"));
      tg.title = t("notes.format");
      $(".tw-tools").prepend(tg);
    }
  }
  const editBox = (desc.closest(".mdtb") as HTMLElement | null) ?? desc;
  const applyMode = () => {
    editBox.hidden = mode !== "edit";
    prev.hidden = mode !== "view";
    back.querySelector("#tk-pv")?.setAttribute("aria-pressed", String(mode === "view"));
    const tg = back.querySelector<HTMLElement>(".tw-tools .mdtb-toggle");
    if (tg) tg.hidden = mode !== "edit";
    if (mode === "view") paintPrev();
  };
  back.querySelector("#tk-pv")?.addEventListener("click", () => {
    mode = mode === "view" ? "edit" : "view";
    applyMode();
    if (mode === "edit") desc.focus();
  });
  applyMode();
  const nDesc = back.querySelector<HTMLElement>('[data-n="desc"]')!;
  const markDesc = () => (nDesc.textContent = desc.value.trim() ? "•" : "");
  desc.addEventListener("input", markDesc);
  markDesc();

  $("[data-x]").addEventListener("click", close);
  $("[data-c]").addEventListener("click", close);
  back.addEventListener("cancel", (e) => {
    // Esc in einem Klappmenü/Popup der Formatierleiste schließt nur dieses
    if (document.activeElement?.closest(".mdtb-pop, .th-suggest")) e.preventDefault();
  });
  show("details");
  back.showModal();
  if (!ro) $<HTMLInputElement>("#tk-t").focus();
  else tabs[0].focus();
  const v = (id: string) => back.querySelector<HTMLInputElement>(id)!.value;
  $<HTMLInputElement>("#tk-t").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      back.querySelector<HTMLButtonElement>("[data-ok]")?.click();
    }
  });
  back.querySelector("[data-ok]")?.addEventListener("click", async () => {
    const title = v("#tk-t").trim();
    if (!title) {
      back.querySelector("#tk-t")!.classList.add("invalid");
      back.querySelector<HTMLElement>("#tk-t")!.focus();
      return;
    }
    try {
      await api.patchProjectTask(ctx.id, task.id, {
        title,
        description: desc.value,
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
