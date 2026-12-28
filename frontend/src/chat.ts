// Chat: Direktnachrichten, Gruppen (frei, aus Admin-Gruppen oder Projekten) und der System-Feed
// (Erwähnungen, Zuweisungen). Zustellung per Polling.
import {
  type ChatConversation,
  type ChatMessage,
  type ChatNotification,
  type Mentionable,
  type Me,
  api,
} from "./api";
import { openBridgeDialog } from "./bridgeUi";
import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";
import { attachMentions, renderMentionText } from "./mentionInput";
import { confirmDialog, promptDialog, toastError } from "./notify";
import { relTime, startPolling } from "./projectUtil";
import { navAdmin, sidebar, wireSidebar, userMenu } from "./ui";

const SYSTEM = "system";

export async function renderChat(app: HTMLElement, me: Me, selIn?: string): Promise<void> {
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("chat", { ...navAdmin(me), username: me.display_name || me.username })}
    <div class="shell-main">
     <div class="topbar"><strong>${t("nav.chat")}</strong><span class="grow"></span>
       ${userMenu(me)}</div>
     <div class="chat" id="chat">
      <aside class="chat-side">
        <div class="chat-side-h"><strong>${t("chat.conversations")}</strong>
          <button type="button" class="primary chat-new" id="chNew" aria-haspopup="dialog">${icon("plus", 14)} ${t("chat.newShort")}</button></div>
        <div id="chList" class="chat-list"></div>
      </aside>
      <section class="chat-main" id="chMain"></section>
     </div>
    </div>
   </div>`;
  wireSidebar(app);

  const root = app.querySelector<HTMLElement>("#chat")!;
  const listEl = app.querySelector<HTMLElement>("#chList")!;
  const mainEl = app.querySelector<HTMLElement>("#chMain")!;
  let convs: ChatConversation[] = [];
  let sysUnread = 0;
  let sel: string | null = selIn ?? null;
  let stopMain: (() => void) | null = null;
  let listVersion = 0;

  const bump = () => window.dispatchEvent(new Event("chat-unread-changed"));
  const conversationAction = (c: ChatConversation) => {
    if (c.kind === "dm") return { label: "chat.hide", symbol: "eye", run: api.chatHide };
    if (c.is_owner) return { label: "chat.deleteGroup", symbol: "trash", run: api.chatDelete, confirm: "chat.deleteGroupConfirm" };
    if (!c.source_type) return { label: "chat.leave", symbol: "unlink", run: api.chatLeave, confirm: "chat.leaveConfirm" };
    return null;
  };

  // ── Seitenliste ──
  const paintList = () => {
    const row = (id: string, ic: string, name: string, sub: string, unread: number, time = "") =>
      `<button class="chat-row${sel === id ? " sel" : ""}" data-id="${esc(id)}">
        <span class="chat-ic">${ic}</span>
        <span class="chat-meta"><strong>${esc(name)}</strong><span class="muted">${esc(sub)}</span></span>
        <span class="chat-side-r"><span class="muted chat-time">${esc(time)}</span>${unread ? `<span class="ubadge" title="${t("tip.chat.unread")}">${unread > 99 ? "99+" : unread}</span>` : ""}</span></button>`;
    listEl.innerHTML =
      row(SYSTEM, icon("audit", 18), t("chat.system"), t("chat.systemSub"), sysUnread) +
      convs
        .map((c) => {
          const action = conversationAction(c);
          return `<div class="chat-list-entry${sel === c.id ? " sel" : ""}">${row(
            c.id,
            c.kind === "dm" ? icon("users", 18) : icon("groups", 18),
            c.name || "?",
            c.last ? `${c.last.user_label ? c.last.user_label + ": " : ""}${c.last.text}` : t("chat.noMessages"),
            c.unread,
            c.last ? relTime(c.last.created_at) : "",
          )}${action ? `<button type="button" class="icon-btn chat-row-action${action.confirm ? " danger" : ""}"
              data-chat-action="${esc(c.id)}" title="${t(action.label)}" aria-label="${t(action.label)} · ${esc(c.name)}">${icon(action.symbol, 16)}</button>` : ""}</div>`;
        })
        .join("");
  };
  listEl.addEventListener("click", (e) => {
    const action = (e.target as Element).closest<HTMLButtonElement>("[data-chat-action]");
    if (action) {
      const c = convs.find((item) => item.id === action.dataset.chatAction);
      if (c) void removeFromList(c, action);
      return;
    }
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    if (b) void select(b.dataset.id!);
  });

  const loadList = async () => {
    const version = ++listVersion;
    const [c, u] = await Promise.all([api.chatConversations(), api.chatUnread()]);
    if (version !== listVersion) return;
    convs = c;
    sysUnread = u.notifications;
    paintList();
  };

  async function removeFromList(c: ChatConversation, button: HTMLButtonElement): Promise<void> {
    const action = conversationAction(c);
    if (!action) return;
    button.disabled = true;
    try {
      if (action.confirm && !(await confirmDialog(t(action.confirm), { danger: true, trash: action.symbol === "trash" }))) return;
      await action.run(c.id);
      listVersion++;
      convs = convs.filter((item) => item.id !== c.id);
      if (sel === c.id) await select(null);
      else paintList();
      bump();
    } catch (error) {
      toastError(error);
    } finally {
      button.disabled = false;
    }
  }

  async function select(id: string | null): Promise<void> {
    stopMain?.();
    stopMain = null;
    sel = id;
    try {
      history.replaceState(null, "", id ? `#/chat/${id}` : "#/chat");
    } catch {
      /* ignore */
    }
    root.classList.toggle("chat-open", !!id); // schmale Bildschirme: Liste oder Verlauf
    paintList();
    if (!id) {
      mainEl.innerHTML = `<div class="chat-empty muted">${t("chat.pick")}</div>`;
    } else if (id === SYSTEM) {
      stopMain = mountSystem(mainEl, () => void loadList().then(bump), () => void select(null));
    } else {
      const c = convs.find((x) => x.id === id);
      if (!c) {
        mainEl.innerHTML = `<div class="chat-empty muted">${t("chat.pick")}</div>`;
        return;
      }
      stopMain = mountConversation(mainEl, c, () => void loadList().then(bump), () => void select(null), async () => {
        await loadList();
        await select(null);
      }, me.is_admin);
    }
  }

  // ── Neue Unterhaltung ──
  app.querySelector("#chNew")!.addEventListener("click", () => {
    void openNewDialog(async (cid) => {
      await loadList();
      await select(cid);
    });
  });

  mainEl.innerHTML = `<div class="chat-empty muted" role="status" data-delayed-loading>${t("common.loading")}</div>`;
  for (;;) {
    try {
      await loadList();
      break;
    } catch {
      // In der Liste anzeigen: auf schmalen Bildschirmen ist ohne Auswahl nur sie sichtbar.
      if (!listEl.isConnected) return;
      mainEl.innerHTML = "";
      listEl.innerHTML = `<div class="chat-load-error proj-load-state">
        <p class="plan-workspace-notice error" role="alert">${t("chat.loadFailed")}</p>
        <button type="button">${t("plans.wizardRetry")}</button></div>`;
      const retry = listEl.querySelector("button")!;
      retry.focus();
      await new Promise<void>((resolve) => retry.addEventListener("click", () => resolve(), { once: true }));
      listEl.innerHTML = `<p class="chat-load-error muted" role="status" data-delayed-loading>${t("common.loading")}</p>`;
    }
  }
  await select(sel && (sel === SYSTEM || convs.some((c) => c.id === sel)) ? sel : null);
  startPolling(root, loadList, () => !!document.querySelector(".edit-modal, dialog[open]"), 6000);
}

// ─── Unterhaltung ──────────────────────────────────────────────────────────

function mountConversation(
  host: HTMLElement,
  conv: ChatConversation,
  changed: () => void,
  back: () => void,
  left: () => Promise<void>,
  canBridge: boolean,
): () => void {
  const PAGE = 60; // Seitengröße des Servers
  let msgs: ChatMessage[] = [];
  let more = false; // gibt es ältere Nachrichten?
  let paged = false; // schon zurückgeblättert
  let cands: Mentionable[] = [];
  let editing: string | null = null;
  let sig = "";
  let alive = true;

  host.innerHTML = `
    <header class="chat-head"><button class="icon-btn chat-back" title="${t("nav.back")}" aria-label="${t("nav.back")}">${icon("back", 18)}</button>
      <strong class="grow">${esc(conv.name)}</strong>
      ${conv.kind === "group" && canBridge ? `<button class="icon-btn" data-bridge title="${t("brg.title")}" aria-label="${t("brg.title")}">${icon("channel", 16)}</button>` : ""}
      ${conv.kind === "group" ? `<button class="icon-btn" data-members title="${t("chat.members")}" aria-label="${t("chat.members")}">${icon("users", 16)}<span class="chat-count">${conv.member_count}</span></button>` : ""}
    </header>
    <div class="chat-msgs" aria-live="polite"></div>
    <div class="chat-compose">
      <div class="chat-compose-row"><textarea rows="1" maxlength="5000" placeholder="${esc(t("chat.phShort"))}" aria-label="${esc(t("chat.phShort"))}" aria-describedby="chat-compose-hint"></textarea>
        <button class="primary" data-send>${t("thread.send")}</button></div>
      <p class="chat-compose-hint muted" id="chat-compose-hint">${t("chat.hint")}</p></div>`;
  const list = host.querySelector<HTMLElement>(".chat-msgs")!;
  const ta = host.querySelector<HTMLTextAreaElement>(".chat-compose textarea")!;
  attachMentions(ta, () => cands);
  // Feld wächst mit dem Text (bis zur CSS-Höchsthöhe) und schrumpft nach dem Senden wieder
  const fit = () => {
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight + (ta.offsetHeight - ta.clientHeight)}px`;
  };
  ta.addEventListener("input", fit);
  host.querySelector(".chat-back")!.addEventListener("click", back);

  const paint = (force = false) => {
    const s = JSON.stringify(msgs.map((m) => [m.id, m.text, m.edited_at])) + (editing ?? "");
    if (!force && s === sig) return;
    sig = s;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    let lastUser: string | null = null;
    let lastDay = "";
    list.innerHTML = msgs.length
      ? (more ? `<button type="button" class="chat-older" data-older>${t("chat.older")}</button>` : "") + msgs
          .map((m) => {
            const day = new Date(m.created_at).toLocaleDateString();
            const sep = day !== lastDay ? `<div class="chat-day">${esc(day)}</div>` : "";
            const head = m.user_id !== lastUser || sep;
            lastDay = day;
            lastUser = m.user_id;
            const body =
              editing === m.id
                ? `<textarea class="chat-edit" rows="2" maxlength="5000">${esc(m.text)}</textarea>
                   <div class="row"><button data-save>${t("common.save")}</button><button data-cancel>${t("common.cancel")}</button></div>`
                : `<div class="th-tx">${renderMentionText(m.text, m.mentions)}</div>`;
            return `${sep}<div class="chat-msg${m.mine ? " mine" : ""}" data-id="${esc(m.id)}">
              ${head ? `<div class="th-h"><strong>${esc(m.user_label || t("act.unknown"))}</strong>
                 <span class="muted" title="${esc(new Date(m.created_at).toLocaleString())}">${esc(new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))}${m.edited_at ? " · " + esc(t("thread.edited")) : ""}</span></div>` : ""}
              ${body}
              ${m.mine && editing !== m.id ? `<span class="chat-acts"><button class="icon-btn" data-edit title="${esc(t("thread.edit"))}" aria-label="${esc(t("thread.edit"))}">${icon("edit", 13)}</button><button class="icon-btn" data-del title="${esc(t("common.delete"))}" aria-label="${esc(t("common.delete"))}">${icon("trash", 13)}</button></span>` : ""}
            </div>`;
          })
          .join("")
      : `<p class="muted chat-empty">${t("chat.noMessages")}</p>`;
    if (nearBottom || force) list.scrollTop = list.scrollHeight;
    if (editing) {
      const inp = list.querySelector<HTMLTextAreaElement>(".chat-edit");
      if (inp) {
        attachMentions(inp, () => cands);
        inp.focus();
      }
    }
  };

  /** Neueste Seite einsetzen; schon nachgeladene ältere Nachrichten bleiben davor stehen. */
  const merge = (fresh: ChatMessage[]): void => {
    if (!paged) more = fresh.length >= PAGE;
    const first = fresh[0];
    const older = paged && first && fresh.length >= PAGE ? msgs.filter((m) => m.created_at < first.created_at) : [];
    msgs = [...older, ...fresh];
  };
  const loadOlder = async (btn: HTMLButtonElement): Promise<void> => {
    btn.disabled = true;
    try {
      const got = await api.chatMessages(conv.id, msgs[0].created_at);
      if (!alive) return;
      paged = true;
      more = got.length >= PAGE;
      msgs = [...got, ...msgs];
      const { scrollHeight, scrollTop } = list;
      paint(true);
      list.scrollTop = scrollTop + list.scrollHeight - scrollHeight; // Lesestelle halten
    } catch (e) {
      btn.disabled = false;
      toastError(e);
    }
  };

  const load = async () => {
    if (!alive) return;
    const fresh = await api.chatMessages(conv.id);
    if (!alive) return;
    const hadNew = fresh.length && (!msgs.length || fresh[fresh.length - 1].id !== msgs[msgs.length - 1]?.id);
    if (editing) {
      msgs = msgs.length ? msgs : fresh; // beim Bearbeiten nichts umschreiben
      return;
    }
    merge(fresh);
    paint(!sig);
    if (hadNew || conv.unread) {
      conv.unread = 0;
      void api.chatRead(conv.id).then(changed).catch(() => {});
    }
  };

  const send = async () => {
    const text = ta.value.trim();
    if (!text) return;
    ta.disabled = true;
    try {
      await api.postChatMessage(conv.id, text);
      ta.value = "";
      fit();
      editing = null;
      merge(await api.chatMessages(conv.id));
      paint(true);
      changed();
    } catch (e) {
      toastError(e);
    } finally {
      ta.disabled = false;
      ta.focus();
    }
  };
  host.querySelector("[data-send]")!.addEventListener("click", () => void send());
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    }
  });

  list.addEventListener("click", async (e) => {
    const el = e.target as HTMLElement;
    const older = el.closest<HTMLButtonElement>("[data-older]");
    if (older) return void loadOlder(older);
    const row = el.closest<HTMLElement>(".chat-msg");
    if (!row) return;
    const id = row.dataset.id!;
    try {
      if (el.closest("[data-edit]")) {
        editing = id;
        paint(true);
      } else if (el.closest("[data-cancel]")) {
        editing = null;
        paint(true);
      } else if (el.closest("[data-save]")) {
        const text = row.querySelector<HTMLTextAreaElement>(".chat-edit")!.value.trim();
        if (!text) return;
        const changedMsg = await api.patchChatMessage(conv.id, id, text);
        editing = null;
        msgs = msgs.map((m) => (m.id === id ? changedMsg : m));
        merge(await api.chatMessages(conv.id));
        paint(true);
      } else if (el.closest("[data-del]")) {
        if (!(await confirmDialog(t("chat.deleteConfirm"), { danger: true, trash: true }))) return;
        await api.deleteChatMessage(conv.id, id);
        msgs = msgs.filter((m) => m.id !== id);
        merge(await api.chatMessages(conv.id));
        paint(true);
        changed();
      }
    } catch (err) {
      toastError(err);
    }
  });

  host.querySelector("[data-bridge]")?.addEventListener("click", () => void openBridgeDialog(conv.id, conv.name));
  host.querySelector("[data-members]")?.addEventListener("click", () => void openMembersDialog(conv, left, changed));

  void api.chatMentionables(conv.id).then((c) => (cands = c)).catch(() => {});
  load().catch((e) => {
    list.innerHTML = `<p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>`;
  });
  const stopPoll = startPolling(host, load, () => !!editing, 3000);
  return () => {
    alive = false;
    stopPoll();
  };
}

// ─── System-Feed ───────────────────────────────────────────────────────────

function mountSystem(host: HTMLElement, changed: () => void, back: () => void): () => void {
  let rows: ChatNotification[] = [];
  let alive = true;
  host.innerHTML = `
    <header class="chat-head"><button class="icon-btn chat-back" title="${t("nav.back")}" aria-label="${t("nav.back")}">${icon("back", 18)}</button>
      <strong class="grow">${t("chat.system")}</strong>
      <button data-all title="${t("tip.chat.markAll")}">${t("chat.markAll")}</button><button data-clear title="${t("tip.chat.clearRead")}">${t("chat.clearRead")}</button></header>
    <div class="chat-msgs sys"></div>`;
  const list = host.querySelector<HTMLElement>(".chat-msgs")!;
  host.querySelector(".chat-back")!.addEventListener("click", back);

  const href = (n: ChatNotification): string =>
    n.kind === "doc_mention" && n.project_id ? `#/projects/${n.project_id}/files${n.plan_id ? "?doc=" + n.plan_id : ""}` // plan_id = Datei-ID
    : n.plan_id ? `#/plans/${n.plan_id}` : n.conversation_id ? `#/chat/${n.conversation_id}` : n.project_id ? `#/projects/${n.project_id}/tasks` : "#/chat";
  const text = (n: ChatNotification): string => {
    const who = `<strong>${esc(n.actor_label || t("act.unknown"))}</strong>`;
    const where = `<em>${esc(n.title)}</em>${n.project_name ? ` <span class="muted">· ${esc(n.project_name)}</span>` : ""}`;
    if (n.kind === "assigned") return t("sys.assigned").replace("{u}", who).replace("{t}", where);
    if (n.kind === "plan_shared") return t("sys.planShared").replace("{u}", who).replace("{t}", where);
    if (n.kind === "doc_mention") return t("sys.docMention").replace("{u}", who).replace("{t}", where);
    if (n.kind === "chat_mention") return t("sys.chatMention").replace("{u}", who).replace("{t}", where || "");
    return t("sys.taskMention").replace("{u}", who).replace("{t}", where);
  };
  const open = new Set<string>(); // Einträge mit geöffnetem Antwortfeld
  const drafts = new Map<string, string>();
  const paint = () => {
    list.innerHTML = rows.length
      ? rows
          .map(
            (n) => `<div class="sys-w">
              <a class="sys-i${n.read ? "" : " unread"}" href="${esc(href(n))}" data-id="${esc(n.id)}">
              <span class="chat-ic">${icon(n.kind === "assigned" ? "check" : "audit", 16)}</span>
              <span class="sys-b"><span>${text(n)}</span>${n.text ? `<span class="sys-q muted">${esc(n.text)}</span>` : ""}</span>
              <span class="muted chat-time">${esc(relTime(n.created_at))}</span></a>
              ${
                n.conversation_id || n.task_id
                  ? `<div class="sys-r" data-rid="${esc(n.id)}">${
                      open.has(n.id)
                        ? `<input maxlength="5000" placeholder="${esc(t("sys.replyPh"))}" value="${esc(drafts.get(n.id) ?? "")}" /><button class="primary" data-rs>${t("thread.send")}</button>`
                        : `<button class="link" data-rt>${t("sys.reply")}</button>`
                    }</div>`
                  : ""
              }</div>`,
          )
          .join("")
      : `<p class="muted chat-empty">${t("chat.sysEmpty")}</p>`;
  };
  const load = async () => {
    if (!alive) return;
    rows = await api.chatNotifications();
    if (list.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return; // nicht beim Tippen überschreiben
    paint();
  };
  const sendReply = async (rid: string, input: HTMLInputElement) => {
    const txt = input.value.trim();
    if (!txt) return;
    input.disabled = true;
    try {
      await api.replyNotification(rid, txt);
      open.delete(rid);
      drafts.delete(rid);
      await load();
      changed();
    } catch (err) {
      input.disabled = false;
      toastError(err);
    }
  };
  list.addEventListener("input", (e) => {
    const inp = e.target as HTMLInputElement;
    const rid = inp.closest<HTMLElement>("[data-rid]")?.dataset.rid;
    if (rid) drafts.set(rid, inp.value);
  });
  list.addEventListener("keydown", (e) => {
    const inp = e.target as HTMLInputElement;
    const rid = inp.closest<HTMLElement>("[data-rid]")?.dataset.rid;
    if (rid && e.key === "Enter" && inp.tagName === "INPUT") {
      e.preventDefault();
      void sendReply(rid, inp);
    }
  });
  list.addEventListener("click", (e) => {
    const tgt = e.target as HTMLElement;
    const rid = tgt.closest<HTMLElement>("[data-rid]")?.dataset.rid;
    if (rid && tgt.closest("[data-rt]")) {
      open.add(rid);
      paint();
      list.querySelector<HTMLInputElement>(`[data-rid="${CSS.escape(rid)}"] input`)?.focus();
      return;
    }
    if (rid && tgt.closest("[data-rs]")) {
      void sendReply(rid, list.querySelector<HTMLInputElement>(`[data-rid="${CSS.escape(rid)}"] input`)!);
      return;
    }
    const a = tgt.closest<HTMLElement>("[data-id]");
    if (a) void api.chatReadNotifications({ ids: [a.dataset.id!] }).then(changed).catch(() => {}); // Navigation läuft über den Link
  });
  host.querySelector("[data-all]")!.addEventListener("click", async () => {
    await api.chatReadNotifications({ all: true }).catch(toastError);
    await load();
    changed();
  });
  host.querySelector("[data-clear]")!.addEventListener("click", async () => {
    await api.chatClearNotifications().catch(toastError);
    await load();
    changed();
  });
  load().catch((e) => {
    list.innerHTML = `<p class="error">${esc(e instanceof Error ? e.message : String(e))}</p>`;
  });
  const stopPoll = startPolling(host, load, () => false, 6000);
  return () => {
    alive = false;
    stopPoll();
  };
}

// ─── Dialoge ───────────────────────────────────────────────────────────────

/** Natives Dialogfenster im Stil des Plan-Assistenten, im Arbeitsbereich eingehängt (übernimmt dessen Palette). */
function chatDialog(id: string, title: string, body: string, foot: string): { dlg: HTMLDialogElement; close: () => void } {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dlg = document.createElement("dialog");
  dlg.className = "plan-create chat-dialog";
  dlg.setAttribute("aria-labelledby", id);
  dlg.innerHTML = `<div class="plan-create-form">
      <header class="plan-create-head"><h2 id="${id}">${esc(title)}</h2>
        <button type="button" class="icon-btn" data-c aria-label="${t("common.close")}" title="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body chat-dialog-body">${body}</div>
      <footer class="plan-create-foot">${foot}</footer>
    </div>`;
  (document.querySelector(".workspace-shell") ?? document.body).append(dlg);
  dlg.addEventListener("close", () => {
    dlg.remove();
    if (opener?.isConnected) opener.focus();
  });
  dlg.addEventListener("mousedown", (e) => e.target === dlg && dlg.close());
  dlg.querySelectorAll("[data-c]").forEach((b) => b.addEventListener("click", () => dlg.close()));
  dlg.showModal();
  return { dlg, close: () => dlg.open && dlg.close() };
}

async function openNewDialog(done: (cid: string) => Promise<void>): Promise<void> {
  const data = await api.chatUsers().catch(() => ({ users: [], roles: [], groups: [], projects: [] }));
  const { dlg: back, close } = chatDialog("chat-new-title", t("chat.new"), `
    <div class="proj-tabs chat-dialog-tabs" role="tablist" aria-label="${t("chat.new")}">
      <button type="button" data-tab="dm" class="proj-tab active" role="tab" aria-selected="true" title="${t("tip.chat.tabDm")}">${t("chat.tab.dm")}</button>
      <button type="button" data-tab="group" class="proj-tab" role="tab" aria-selected="false" tabindex="-1" title="${t("tip.chat.tabGroup")}">${t("chat.tab.group")}</button>
      <button type="button" data-tab="src" class="proj-tab" role="tab" aria-selected="false" tabindex="-1" title="${t("chat.srcHint")}">${t("chat.tab.src")}</button>
    </div>
    <div data-pane="dm" role="tabpanel"><input id="nq" type="search" placeholder="${esc(t("chat.search"))}" aria-label="${esc(t("chat.search"))}" /><div class="chat-pick" id="nList"></div></div>
    <div data-pane="group" role="tabpanel" hidden><input id="gn" maxlength="80" placeholder="${esc(t("chat.groupName"))}" aria-label="${esc(t("chat.groupName"))}" />
      <div class="chat-pick" id="gList">${data.users.map((u) => `<label><input type="checkbox" value="${esc(u.id)}" /> ${esc(u.label)} <span class="muted">@${esc(u.username)}</span></label>`).join("")}</div></div>
    <div data-pane="src" role="tabpanel" hidden>
      <p class="muted chat-dialog-hint">${t("chat.srcHint")}</p>
      <div class="chat-pick">${data.roles.map((r) => `<button type="button" data-src="role:${esc(r)}">${icon("groups", 14)} ${t("role." + r)} <span class="muted">${t("chat.srcRole")}</span></button>`).join("")}
        ${data.groups.map((g) => `<button type="button" data-src="group:${esc(g.id)}">${icon("groups", 14)} ${esc(g.name)} <span class="muted">${t("chat.srcGroup")}</span></button>`).join("")}
        ${data.projects.map((p) => `<button type="button" data-src="project:${esc(p.id)}">${icon("folder", 14)} ${esc(p.name)} <span class="muted">${t("chat.srcProject")}</span></button>`).join("")}
        ${data.roles.length + data.groups.length + data.projects.length ? "" : `<p class="muted">${t("chat.srcNone")}</p>`}</div></div>`,
    `<button type="button" data-c>${t("common.cancel")}</button><button type="button" class="primary" data-ok hidden>${t("chat.create")}</button>`);
  back.querySelector<HTMLInputElement>("#nq")!.focus();
  const ok = back.querySelector<HTMLButtonElement>("[data-ok]")!;
  const go = async (fn: () => Promise<{ id: string }>) => {
    try {
      const c = await fn();
      close();
      await done(c.id);
    } catch (e) {
      toastError(e);
    }
  };

  const tabBtns = [...back.querySelectorAll<HTMLButtonElement>("[data-tab]")];
  const selectTab = (b: HTMLButtonElement, focus = false) => {
    tabBtns.forEach((x) => {
      x.classList.toggle("active", x === b);
      x.setAttribute("aria-selected", String(x === b));
      x.tabIndex = x === b ? 0 : -1;
    });
    back.querySelectorAll<HTMLElement>("[data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== b.dataset.tab));
    ok.hidden = b.dataset.tab !== "group";
    if (focus) b.focus();
  };
  tabBtns.forEach((b, i) => {
    b.addEventListener("click", () => selectTab(b));
    b.addEventListener("keydown", (e) => {
      const n = tabBtns.length;
      const j = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : -1;
      if (j < 0) return;
      e.preventDefault();
      selectTab(tabBtns[j], true);
    });
  });
  const nList = back.querySelector<HTMLElement>("#nList")!;
  const paintDm = (q: string) => {
    const ql = q.toLowerCase();
    nList.innerHTML = data.users
      .filter((u) => !ql || u.label.toLowerCase().includes(ql) || u.username.toLowerCase().includes(ql))
      .map((u) => `<button type="button" data-u="${esc(u.id)}">${icon("users", 14)} ${esc(u.label)} <span class="muted">@${esc(u.username)}</span></button>`)
      .join("");
  };
  paintDm("");
  back.querySelector<HTMLInputElement>("#nq")!.addEventListener("input", (e) => paintDm((e.target as HTMLInputElement).value));
  nList.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-u]");
    if (b) void go(() => api.createChat({ kind: "dm", user_id: b.dataset.u! }));
  });
  ok.addEventListener("click", () => {
    const name = back.querySelector<HTMLInputElement>("#gn")!.value.trim();
    if (!name) {
      back.querySelector("#gn")!.classList.add("invalid");
      return;
    }
    const ids = [...back.querySelectorAll<HTMLInputElement>("#gList input:checked")].map((i) => i.value);
    void go(() => api.createChat({ kind: "group", name, member_ids: ids }));
  });
  back.querySelectorAll<HTMLElement>("[data-src]").forEach((b) =>
    b.addEventListener("click", () => {
      const [type, id] = b.dataset.src!.split(":");
      const name = type === "role" ? t("role." + id) : undefined;
      void go(() => api.createChat({ kind: "group", name, source_type: type as "group" | "project" | "role", source_id: id }));
    }),
  );
}

async function openMembersDialog(conv: ChatConversation, left: () => Promise<void>, changed: () => void): Promise<void> {
  const [members, data] = await Promise.all([
    api.chatMembers(conv.id).catch(() => []),
    conv.is_owner && !conv.source_type ? api.chatUsers().catch(() => null) : Promise.resolve(null),
  ]);
  const own = conv.is_owner && !conv.source_type;
  const have = new Set(members.map((m) => m.user_id));
  const { dlg: back, close } = chatDialog("chat-members-title", conv.name, `
    ${conv.source_type ? `<p class="muted chat-dialog-hint">${t(conv.source_type === "group" ? "chat.boundGroup" : conv.source_type === "role" ? "chat.boundRole" : "chat.boundProject")}</p>` : ""}
    <ul class="chat-members">${members
      .map((m) => `<li><span class="chat-member-name">${icon("users", 14)} ${esc(m.label)}${m.is_owner ? ` <span class="muted">(${t("chat.owner")})</span>` : ""}</span>${own && !m.is_owner ? `<button type="button" class="icon-btn" data-rm="${esc(m.user_id)}" title="${t("common.delete")}" aria-label="${t("common.delete")}: ${esc(m.label)}">${icon("x", 14)}</button>` : ""}</li>`)
      .join("")}</ul>
    ${own && data ? `<div class="field"><label for="mAdd">${t("chat.addMember")}</label><select id="mAdd" title="${t("tip.chat.addMember")}"><option value="">–</option>${data.users.filter((u) => !have.has(u.id)).map((u) => `<option value="${esc(u.id)}">${esc(u.label)}</option>`).join("")}</select></div>` : ""}`,
    `${conv.kind === "group" && !conv.source_type ? `<button type="button" class="danger chat-leave" data-leave>${t("chat.leave")}</button>` : ""}
     ${own ? `<button type="button" data-rename>${t("chat.rename")}</button>` : ""}<button type="button" class="primary" data-c>${t("common.close")}</button>`);
  const reopen = () => {
    close();
    changed();
  };
  back.querySelectorAll<HTMLElement>("[data-rm]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api.chatPutMembers(conv.id, { remove: [b.dataset.rm!] });
        reopen();
      } catch (e) {
        toastError(e);
      }
    }),
  );
  back.querySelector<HTMLSelectElement>("#mAdd")?.addEventListener("change", async (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (!v) return;
    try {
      await api.chatPutMembers(conv.id, { add: [v] });
      reopen();
    } catch (err) {
      toastError(err);
    }
  });
  back.querySelector("[data-rename]")?.addEventListener("click", async () => {
    const n = await promptDialog(t("chat.groupName"), { value: conv.name });
    if (!n?.trim()) return;
    try {
      await api.chatRename(conv.id, n.trim());
      reopen();
    } catch (e) {
      toastError(e);
    }
  });
  back.querySelector("[data-leave]")?.addEventListener("click", async () => {
    if (!(await confirmDialog(t("chat.leaveConfirm"), { danger: true }))) return;
    try {
      await api.chatLeave(conv.id);
      close();
      await left();
    } catch (e) {
      toastError(e);
    }
  });
}
