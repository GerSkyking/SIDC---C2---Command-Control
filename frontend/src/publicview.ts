// Öffentliche Ansicht (Freigabe-Link): lädt den Snapshot und öffnet dieselbe Plan-Ansicht wie für angemeldete Nutzer
// (plan.ts). Welche Werkzeuge es gibt, bestimmen die Rechte des Links (Zeigen / Verschieben / Bearbeiten).
import { api } from "./api";
import { t } from "./i18n";
import { promptDialog } from "./notify";
import { openPlanView } from "./plan";

// Jeder Gast gibt einmal einen Namen an; er bleibt für die Sitzung des Tabs (F5 fragt nicht erneut) und gilt je Link.
async function guestName(token: string): Promise<string> {
  const key = "pubname:" + token;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return saved;
  } catch { /* Speicher gesperrt: dann jedes Mal fragen */ }
  let name = "";
  while (!name) {
    name = ((await promptDialog(t("pub.nameAsk"), { title: t("pub.nameTitle"), okLabel: t("pub.nameOk"), placeholder: t("pub.namePh"), required: true })) ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  }
  try { sessionStorage.setItem(key, name); } catch { /* ignore */ }
  return name;
}

export async function renderPublicView(root: HTMLElement, token: string): Promise<void> {
  let snap: any;
  try {
    snap = await api.publicSnapshot(token);
  } catch {
    root.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert"><h1>${t("plan.linkInvalid")}</h1><p class="muted">${t("plan.linkInvalidHint")}</p><a href="#/">${t("plan.linkInvalidBack")}</a></main></div>`;
    return;
  }
  const name = await guestName(token);
  await openPlanView(root, token, null, { token, snap, name });
}
