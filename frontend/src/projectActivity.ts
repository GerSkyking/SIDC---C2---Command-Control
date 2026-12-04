// Aktivitätsfeed: Tab „Aktivität“ (Projekt-Feed + wer war wie aktiv) und Verlauf einer einzelnen Aufgabe.
import { type ActivityEntry, api } from "./api";
import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";
import { type ProjCtx, fmtDate, relTime, startPolling } from "./projectUtil";
import { hoverHint } from "./ui";

const ICON: Record<string, string> = { task: "check", doc: "notes", note: "textbox", project: "users" };

/** Satz zu einem Eintrag, z. B. „Anna → Aufgabe «Briefing»: Status Offen → In Arbeit“. */
function what(e: ActivityEntry): string {
  const d = e.detail as Record<string, string | number | boolean | null | undefined>;
  const title = `<strong>${esc(e.target_title)}</strong>`;
  const st = (s: unknown) => esc(t("proj.col." + String(s)));
  switch (e.kind) {
    case "task.create": return t("act.task.create").replace("{t}", title);
    case "task.delete": return t("act.task.delete").replace("{t}", title);
    case "task.status": return t("act.task.status").replace("{t}", title).replace("{a}", st(d.old)).replace("{b}", st(d.new));
    case "task.assignee":
      return t("act.task.assignee").replace("{t}", title)
        .replace("{a}", esc(String(d.old || t("proj.unassigned")))).replace("{b}", esc(String(d.new || t("proj.unassigned"))));
    case "task.priority":
      return t("act.task.priority").replace("{t}", title)
        .replace("{a}", esc(t("proj.prio." + String(d.old)))).replace("{b}", esc(t("proj.prio." + String(d.new))));
    case "task.due":
      return t("act.task.due").replace("{t}", title)
        .replace("{b}", esc(d.new ? fmtDate(String(d.new)) : t("act.none")));
    case "task.rename": return t("act.task.rename").replace("{t}", title).replace("{a}", esc(String(d.old ?? "")));
    case "task.description": return t("act.task.description").replace("{t}", title);
    case "task.comment": return t("act.task.comment").replace("{t}", title);
    case "task.link": return t("act.task.link").replace("{t}", title);
    case "doc.create": return t(d.folder ? "act.folder.create" : "act.doc.create").replace("{t}", title);
    case "doc.update": return t("act.doc.update").replace("{t}", title);
    case "doc.rename": return t("act.doc.rename").replace("{t}", title).replace("{a}", esc(String(d.old ?? "")));
    case "doc.delete": return t("act.doc.delete").replace("{t}", title);
    case "note.create": return t("act.note.create").replace("{t}", title);
    case "note.update": return t("act.note.update").replace("{t}", title);
    case "note.delete": return t("act.note.delete").replace("{t}", title);
    case "project.members": return t("act.project.members");
    default: return esc(e.kind) + " " + title;
  }
}

function itemHtml(e: ActivityEntry): string {
  const who = esc(e.user_label || t("act.unknown"));
  const ic = icon(ICON[e.target_type] ?? "audit", 14);
  const body = what(e);
  const date = new Date(e.created_at);
  return `<li class="act-i">
    <span class="act-ic">${ic}</span>
    <span class="act-tx"><strong class="act-who">${who}</strong> ${body}</span>
    <time class="act-t muted" datetime="${esc(e.created_at)}" title="${esc(date.toLocaleString(document.documentElement.lang || undefined))}">${esc(relTime(e.created_at))}</time></li>`;
}

/** Verlauf einer Aufgabe (für den Aufgaben-Dialog). */
export async function mountTaskHistory(host: HTMLElement, projectId: string, taskId: string): Promise<void> {
  host.innerHTML = `<p class="muted" data-delayed-loading>${t("common.loading")}</p>`;
  try {
    const rows = await api.projectActivity(projectId, { task_id: taskId, limit: 100 });
    host.innerHTML = rows.length
      ? `<ul class="act-list">${rows.map((e) => itemHtml(e)).join("")}</ul>`
      : `<p class="muted">${t("act.empty")}</p>`;
  } catch (e) {
    host.innerHTML = `<p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>`;
  }
}

/** Tab „Aktivität“: Personen-Übersicht + Gesamtfeed des Projekts. */
export function mountActivity(host: HTMLElement, ctx: ProjCtx): void {
  let days = 7;
  let feed: ActivityEntry[] = [];
  let more = false;
  let feedBusy = false;
  let summaryRequest = 0;
  const PAGE = 50;

  host.innerHTML = `<div class="act-grid">
      <section class="act-panel"><header class="act-panel-head"><h2>${t("act.feed")}</h2></header>
        <div id="act-feed"><p class="muted" data-delayed-loading>${t("common.loading")}</p></div>
        <footer class="act-feed-foot" hidden><button id="act-more">${t("act.more")}</button><span id="act-more-error" class="error" role="alert"></span></footer>
      </section>
      <section class="act-panel"><header class="act-panel-head"><h2>${t("act.who")}</h2>
        <select id="act-days" aria-label="${t("act.period")}">
          <option value="1">${t("act.d1")}</option><option value="7" selected>${t("act.d7")}</option>
          <option value="30">${t("act.d30")}</option><option value="365">${t("act.d365")}</option></select>
        </header><div id="act-sum"><p class="muted" data-delayed-loading>${t("common.loading")}</p></div></section></div>`;
  const sumEl = host.querySelector<HTMLElement>("#act-sum")!;
  const feedEl = host.querySelector<HTMLElement>("#act-feed")!;
  const moreBtn = host.querySelector<HTMLButtonElement>("#act-more")!;
  const moreFooter = moreBtn.closest<HTMLElement>("footer")!;
  const moreError = host.querySelector<HTMLElement>("#act-more-error")!;
  const daysSelect = host.querySelector<HTMLSelectElement>("#act-days")!;
  daysSelect.before(hoverHint(t("act.sumHint")));
  const dateLabel = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: "long" });

  const paintFeed = () => {
    const groups = new Map<string, ActivityEntry[]>();
    for (const entry of feed) {
      const day = dateLabel.format(new Date(entry.created_at));
      const group = groups.get(day);
      if (group) group.push(entry);
      else groups.set(day, [entry]);
    }
    feedEl.innerHTML = feed.length
      ? Array.from(groups, ([day, entries]) => `<h3 class="act-day">${esc(day)}</h3><ul class="act-list">${entries.map(itemHtml).join("")}</ul>`).join("")
      : `<p class="muted act-state">${t("act.empty")}</p>`;
    moreFooter.hidden = !more;
  };
  const showError = (el: HTMLElement, error: unknown) => {
    el.innerHTML = `<p class="error act-state" role="alert">${esc(error instanceof Error ? error.message : String(error))}</p>`;
  };
  const loadSummary = async () => {
    const request = ++summaryRequest;
    try {
      const rows = await api.projectActivitySummary(ctx.id, days);
      if (request !== summaryRequest) return;
      sumEl.innerHTML = rows.length
        ? `<ul class="act-people">${rows.map((r) =>
            `<li><strong>${esc(r.label || t("act.unknown"))}</strong><span class="act-count">${r.count}</span>
              <small class="muted" title="${t("act.last")}">${esc(relTime(r.last))}</small></li>`,
          ).join("")}</ul>`
        : `<p class="muted act-state">${t("act.empty")}</p>`;
    } catch (e) {
      if (request === summaryRequest) showError(sumEl, e);
    }
  };
  const loadFeed = async () => {
    if (feedBusy) return;
    feedBusy = true;
    try {
      const limit = Math.min(200, Math.max(PAGE, feed.length));
      const rows = await api.projectActivity(ctx.id, { limit });
      const previousLast = feed.at(-1);
      const currentLast = rows.at(-1);
      const tail = currentLast && feed.length > limit ? feed.filter((entry) => entry.created_at < currentLast.created_at) : [];
      if (!tail.length && currentLast?.id !== previousLast?.id) more = rows.length === limit;
      feed = rows.concat(tail);
      paintFeed();
    } catch (e) {
      if (!feed.length) showError(feedEl, e);
    } finally {
      feedBusy = false;
    }
  };
  const reload = async () => {
    await Promise.all([loadSummary(), loadFeed()]);
  };

  daysSelect.addEventListener("change", () => {
    days = Number(daysSelect.value);
    void loadSummary();
  });
  moreBtn.addEventListener("click", async () => {
    const last = feed[feed.length - 1];
    if (!last || feedBusy) return;
    feedBusy = true;
    moreBtn.disabled = true;
    moreError.textContent = "";
    try {
      const rows = await api.projectActivity(ctx.id, { limit: PAGE, before: last.created_at });
      feed = feed.concat(rows);
      more = rows.length === PAGE;
      paintFeed();
    } catch (e) {
      moreError.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      feedBusy = false;
      moreBtn.disabled = false;
    }
  });

  void reload();
  startPolling(host, reload);
}

/** Aktivität des Projekts als Dialog (aus dem Projektmenü): Gesamtfeed + Personen-Übersicht. */
export function openActivityDialog(ctx: ProjCtx): void {
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create act-dlg ws-palette";
  dialog.setAttribute("aria-labelledby", "act-dlg-title");
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <div class="acl-title"><div class="acl-title-line"><h2 id="act-dlg-title">${t("proj.tab.activity")}</h2></div><p class="muted">${esc(ctx.project.name)}</p></div>
      <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <div class="plan-create-body act-dlg-body"></div>
    <footer class="plan-create-foot"><button type="button" data-close>${t("common.close")}</button></footer>
  </form>`;
  mountActivity(dialog.querySelector<HTMLElement>(".act-dlg-body")!, ctx);
  dialog.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
