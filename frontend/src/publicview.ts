// Öffentliche Ansicht (Freigabe-Link): lädt den Snapshot und öffnet dieselbe Plan-Ansicht wie für angemeldete Nutzer
// (plan.ts). Welche Werkzeuge es gibt, bestimmen die Rechte des Links (Zeigen / Verschieben / Bearbeiten).
import { api } from "./api";
import { t } from "./i18n";
import { openPlanView } from "./plan";

export async function renderPublicView(root: HTMLElement, token: string): Promise<void> {
  let snap: any;
  try {
    snap = await api.publicSnapshot(token);
  } catch {
    root.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert"><h1>${t("plan.linkInvalid")}</h1><p class="muted">${t("plan.linkInvalidHint")}</p><a href="#/">${t("plan.linkInvalidBack")}</a></main></div>`;
    return;
  }
  await openPlanView(root, token, null, { token, snap });
}
