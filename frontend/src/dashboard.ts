// Seite „Dashboard“: Meine Links, zuletzt geöffnet, für mich freigegeben und (Planer/Admin)
// lange nicht angesehene Pläne. Jeder Abschnitt ist ein Eintrag in `sections` – neue einfach anhängen.
import { api, type HomeData, type HomePlan, type LinkState, type ShareLink } from "./api";
import { linkStateText, shareUrl } from "./acl";
import { esc } from "./esc";
import { action, rowActions } from "./explorerActions";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog, toast, toastError } from "./notify";

const OPEN_KEY = "sidc_dash_closed";

const date = (iso: string): string => new Date(iso).toLocaleDateString();

function leaf(symbol: string, label: string, href: string | null, meta: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "tree-row tree-leaf";
  row.innerHTML = `<span class="tree-leaf-icon" aria-hidden="true">${icon(symbol, 16)}</span>
    <span class="tree-leaf-label">${href ? `<a class="tree-name" href="${esc(href)}">${esc(label)}</a>` : `<span class="tree-name">${esc(label)}</span>`}
      <span class="tree-map">${esc(meta)}</span></span>`;
  return row;
}

const planRow = (p: HomePlan, meta: string): HTMLElement =>
  leaf("map", p.name, `#/plans/${p.plan_id}`, [p.project, p.folder, meta].filter(Boolean).join(" · "));

/** Ein gültiger Link führt auf die öffentliche Ansicht, ein ruhender zeigt nur den Grund. */
const linkLabel = (l: { label: string; name: string }): string => (l.label ? `${l.label} – ${l.name}` : l.name);
const linkHref = (l: { token: string; label: string; state: LinkState }): string | null =>
  l.state === "active" ? shareUrl(l.token, l.label) : null;

function myLinkRow(l: ShareLink & { plan_name?: string }, reload: () => void): HTMLElement {
  const name = linkLabel({ label: l.label, name: l.plan_name ?? "" }) || l.token.slice(0, 8);
  const row = leaf("link", name, linkHref(l), [linkStateText(l), l.expires_at ? t("link.expires").replace("{date}", date(l.expires_at)) : ""].filter(Boolean).join(" · "));
  rowActions(row, name, action(t("acl.copy"), "clone", "data-copy") + action(t("acl.revoke"), "trash", "data-revoke", true));
  row.querySelector("[data-copy]")!.addEventListener("click", () => {
    void navigator.clipboard.writeText(shareUrl(l.token, l.label)).then(() => toast(t("dash.copied"), { kind: "success" })).catch(toastError);
  });
  row.querySelector("[data-revoke]")!.addEventListener("click", async () => {
    if (!(await confirmDialog(t("dash.revokeConfirm"), { danger: true }))) return;
    try {
      await api.revokeMyLink(l.token);
      reload();
    } catch (e) {
      toastError(e);
    }
  });
  return row;
}

export async function renderDashboard(host: HTMLElement, manager: boolean): Promise<void> {
  const [home, links]: [HomeData | null, ShareLink[]] = await Promise.all([
    api.home().catch(() => null),
    api.myLinks().catch(() => [] as ShareLink[]),
  ]);
  if (!host.isConnected) return;
  if (!home) {
    host.innerHTML = `<p class="error">${t("dash.loadFailed")}</p>`;
    return;
  }
  const reload = () => void renderDashboard(host, manager);
  const mine = links.filter((l) => l.state !== "revoked");

  const sections: { id: string; rows: HTMLElement[] }[] = [
    { id: "links", rows: mine.map((l) => myLinkRow(l, reload)) },
    { id: "recent", rows: home.recent.map((p) => planRow(p, p.at ? date(p.at) : "")) },
    { id: "received", rows: home.links.map((l) => leaf("link", linkLabel(l), linkHref(l), linkStateText(l))) },
    { id: "shared", rows: home.shared.map((p) => planRow(p, (p.roles ?? []).map((r) => t("role." + r)).join(", "))) },
    // Zum Aufräumen: nur Missionsplaner und Admin
    ...(manager ? [{ id: "stale", rows: home.stale.map((p) => planRow(p, p.at ? date(p.at) : t("dash.never"))) }] : []),
  ];
  let closed = new Set<string>();
  try {
    const saved = localStorage.getItem(OPEN_KEY);
    if (saved) closed = new Set(JSON.parse(saved) as string[]);
  } catch {
    /* ignore */
  }
  host.replaceChildren(
    ...sections.map((s) => {
      const box = document.createElement("details");
      box.className = "dash-section";
      box.open = !closed.has(s.id);
      box.innerHTML = `<summary>${t("dash." + s.id)} <span class="muted">(${s.rows.length})</span></summary><div class="plan-tree workspace-explorer"></div>`;
      if (s.rows.length) box.querySelector("div")!.append(...s.rows);
      else box.querySelector("div")!.innerHTML = `<p class="muted">${t("dash.empty")}</p>`;
      box.addEventListener("toggle", () => {
        if (box.open) closed.delete(s.id);
        else closed.add(s.id);
        try {
          localStorage.setItem(OPEN_KEY, JSON.stringify([...closed]));
        } catch {
          /* ignore */
        }
      });
      return box;
    }),
  );
}
