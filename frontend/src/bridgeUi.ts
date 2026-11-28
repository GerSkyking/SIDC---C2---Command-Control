// Brücke zu Discord & Co.: Konto verknüpfen (Einstellungen) und Gruppen-Chat mit einem Kanal verbinden (Chat).
import { api } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { a11yModal, toast, toastError } from "./notify";
import { icon } from "./icons";
import { hoverHint } from "./ui";

function codeBox(code: string, mins: number): string {
  return `<div class="brg-code"><div class="row" style="gap:.5rem"><code>${esc(code)}</code><button data-copy="${esc(code)}">${t("brg.copy")}</button></div>
    <span class="muted" style="font-size:.78rem">${t("brg.codeHint").replace("{m}", String(mins))}</span></div>`;
}

/** Kopieren-Knöpfe in `root` verdrahten (nach dem Einfügen von codeBox aufrufen). */
function wireCopy(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.copy!);
        toast(t("brg.copied"), { kind: "success", timeout: 1500 });
      } catch (e) {
        toastError(e);
      }
    }),
  );
}

/** Einstellungen → Konto: „Discord-Konto verknüpfen“ inkl. Code-Anzeige (mit Überschrift, nur wenn die Brücke aktiv ist). */
export function mountAccountLinks(host: HTMLElement): void {
  const paint = async () => {
    const me = await api.bridgeMe().catch(() => null);
    if (!me || !me.enabled) {
      host.innerHTML = "";
      return;
    }
    const linked = me.identities.some((i) => i.provider === "discord");
    host.innerHTML = `<h4>${t("settings.linkedAccounts")}</h4><div class="ntf-i"><strong>Discord</strong>
      <span class="muted" style="font-size:.8rem">${linked ? t("brg.linked") : t("brg.notLinked")}</span>
      <div class="row" style="gap:.4rem"><button data-code>${t("brg.linkAccount")}</button>
        ${linked ? `<button class="danger" data-unlink>${t("brg.unlink")}</button>` : ""}</div>
      <div data-out></div></div>`;
    host.querySelector("[data-code]")!.addEventListener("click", async () => {
      try {
        const r = await api.bridgeCode({ kind: "user" });
        host.querySelector<HTMLElement>("[data-out]")!.innerHTML = codeBox(r.code, Math.round(r.expires_in / 60));
        wireCopy(host);
      } catch (e) {
        toastError(e);
      }
    });
    host.querySelector("[data-unlink]")?.addEventListener("click", async () => {
      await api.bridgeUnlinkIdentity("discord").catch(toastError);
      await paint();
    });
  };
  void paint();
}

/** Chat-Kopf: Gruppen-Chat mit Discord-Kanälen verbinden / Verbindungen lösen. */
export async function openBridgeDialog(conversationId: string, name: string): Promise<void> {
  const me = await api.bridgeMe().catch(() => null);
  const back = document.createElement("div");
  back.className = "edit-modal";
  back.innerHTML = `<div class="card stack" style="width:min(30rem,94vw)">
    <h1 style="margin:0;font-size:1.05rem">${t("brg.title")} – ${esc(name)}</h1>
    ${me?.enabled ? "" : `<p class="error">${t("brg.off")}</p>`}
    <div data-links></div>
    <p class="muted" style="font-size:.8rem;margin:0">${t("brg.chanHint")}</p>
    <div data-out></div>
    <div class="row" style="justify-content:flex-end;gap:.4rem"><button data-code ${me?.enabled ? "" : "disabled"}>${t("brg.newCode")}</button><button data-c>${t("common.close")}</button></div></div>`;
  document.body.appendChild(back);
  a11yModal(back, t("brg.title"));
  const close = () => back.remove();
  back.addEventListener("mousedown", (e) => e.target === back && close());
  back.addEventListener("keydown", (e) => e.key === "Escape" && close());
  back.querySelector("[data-c]")!.addEventListener("click", close);
  const links = back.querySelector<HTMLElement>("[data-links]")!;
  const load = async () => {
    const rows = await api.bridgeLinks(conversationId).catch(() => []);
    links.innerHTML = rows.length
      ? rows
          .map((r) => `<div class="row" style="gap:.4rem"><span class="grow">${esc(r.provider)} · ${r.channel_name ? `${esc(r.group_name)} #${esc(r.channel_name)}` : `<span class="muted">${esc(r.external_id)}</span>`}</span><button class="icon-btn" data-rm="${esc(r.id)}" title="${t("brg.remove")}">×</button></div>`)
          .join("")
      : `<p class="muted" style="font-size:.82rem">${t("brg.none")}</p>`;
    links.querySelectorAll<HTMLElement>("[data-rm]").forEach((b) =>
      b.addEventListener("click", async () => {
        await api.bridgeDeleteLink(b.dataset.rm!).catch(toastError);
        await load();
      }),
    );
  };
  void load();
  back.querySelector("[data-code]")!.addEventListener("click", async () => {
    try {
      const r = await api.bridgeCode({ kind: "conv", conversation_id: conversationId });
      back.querySelector<HTMLElement>("[data-out]")!.innerHTML = codeBox(r.code, Math.round(r.expires_in / 60));
      wireCopy(back);
    } catch (e) {
      toastError(e);
    }
  });
  // nach dem Einlösen des Codes zeigt sich die neue Verbindung hier
  const poll = setInterval(() => (back.isConnected ? void load() : clearInterval(poll)), 4000);
}

/** Admin-Bereich: Gruppen-Chats mit Kanälen verbinden, die der Bot sieht (alle Server). */
export function mountBridgeAdmin(host: HTMLElement): void {
  const paint = async () => {
    const ov = await api.bridgeAdminOverview().catch(() => null);
    if (!ov) {
      host.innerHTML = "";
      return;
    }
    if (!host.isConnected) return;
    const groups = [...new Set(ov.channels.map((c) => c.group_name))];
    host.innerHTML = `<div class="admin-section-head">
        <div class="admin-section-title"><h2 class="admin-section-h" id="cfg-bridge-heading">${t("brg.adminTitle")}</h2></div>
      </div>
      <div class="plan-tree workspace-explorer config-file-list">
        ${ov.enabled ? "" : `<div class="tree-empty">${t("brg.off")}</div>`}
        ${ov.links.map((l) => `<div class="tree-row tree-leaf">
          <span class="tree-leaf-icon">${icon("link", 16)}</span>
          <span class="tree-leaf-label">
            <span class="tree-name">${esc(l.conversation_name)}</span>
            <span class="tree-map">${l.channel_name ? `${esc(l.group_name)} #${esc(l.channel_name)}` : esc(l.external_id)}</span>
          </span>
          <div class="tree-row-actions">
            <button type="button" class="icon-btn config-row-action danger" data-rm="${esc(l.id)}"
              title="${t("brg.remove")}" aria-label="${t("brg.remove")} · ${esc(l.conversation_name)}">${icon("unlink", 16)}</button>
          </div>
        </div>`).join("") || (ov.enabled ? `<div class="tree-empty">${t("brg.none")}</div>` : "")}
      </div>
      ${ov.enabled ? `<div class="config-bridge-fields">
        <div class="field">
          <label for="bga-conv">${t("brg.chatLabel")}</label>
          <select id="bga-conv" ${ov.conversations.length ? "" : "disabled"}>${ov.conversations.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select>
        </div>
        <div class="field">
          <label for="bga-chan">${t("brg.channelLabel")}</label>
          <select id="bga-chan" ${ov.channels.length ? "" : "disabled"}>${
          ov.channels.length
            ? groups
                .map(
                  (g) => `<optgroup label="${esc(g)}">${ov.channels
                    .filter((c) => c.group_name === g)
                    .map((c) => `<option value="${esc(c.provider + "|" + c.external_id)}">#${esc(c.name)}</option>`)
                    .join("")}</optgroup>`,
                )
                .join("")
            : `<option value="">${t("brg.noChannels")}</option>`
          }</select>
        </div>
        <button type="button" class="primary" data-link ${ov.channels.length && ov.conversations.length ? "" : "disabled"}>${icon("link", 16)} ${t("brg.link")}</button>
      </div>` : ""}`;
    host.querySelector(".admin-section-title")!.append(hoverHint(t("brg.adminHint")));
    host.querySelectorAll<HTMLElement>("[data-rm]").forEach((b) =>
      b.addEventListener("click", async () => {
        await api.bridgeAdminUnlink(b.dataset.rm!).catch(toastError);
        await paint();
      }),
    );
    host.querySelector("[data-link]")?.addEventListener("click", async () => {
      const [provider, external_id] = host.querySelector<HTMLSelectElement>("#bga-chan")!.value.split("|");
      try {
        await api.bridgeAdminLink({
          conversation_id: host.querySelector<HTMLSelectElement>("#bga-conv")!.value,
          provider,
          external_id,
        });
        await paint();
      } catch (e) {
        toastError(e);
      }
    });
  };
  void paint();
}

