// Öffentliche Ansicht (Freigabe-Link): lädt den Snapshot und öffnet dieselbe Plan-Ansicht wie für angemeldete Nutzer
// (plan.ts). Welche Ebenen und Werkzeuge es gibt, bestimmen die Rechte des Links (snap.access).
import { api, ApiError, type LinkState } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { promptDialog } from "./notify";
import { openPlanView } from "./plan";

const NAME_KEY = "sidc_guest_name";
const ID_KEY = "sidc_guest_id";

/** Kennung je Browser, damit derselbe Gast wiedererkannt wird (bleibt nur im Browser). */
export function guestId(): string {
  try {
    let id = localStorage.getItem(ID_KEY);
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
      localStorage.setItem(ID_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

export async function askGuestName(value = ""): Promise<string | null> {
  const v = await promptDialog(t("pub.nameAsk"), {
    title: t("pub.nameTitle"), value, okLabel: t("pub.nameOk"), placeholder: t("pub.namePh"), required: true,
  });
  const name = (v ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  if (name) {
    try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
  }
  return name || null;
}

// Jeder Gast gibt einmal einen Namen an; er bleibt im Browser gespeichert.
async function guestName(): Promise<string> {
  try {
    const saved = localStorage.getItem(NAME_KEY);
    if (saved) return saved;
  } catch { /* Speicher gesperrt: dann jedes Mal fragen */ }
  let name: string | null = null;
  while (!name) name = await askGuestName();
  return name;
}

export async function renderPublicView(root: HTMLElement, token: string): Promise<void> {
  let snap: any;
  try {
    snap = await api.publicSnapshot(token);
  } catch (e) {
    // Der Server nennt, warum ein Link ruht (abgelaufen, archiviert, …) und wer das ausgelöst hat
    const gone = e instanceof ApiError ? (e.detail as { state?: LinkState; by?: string } | undefined) : undefined;
    const title = gone?.state ? t("link.state." + gone.state) : t("plan.linkInvalid");
    const hint = gone?.by ? t("link.by").replace("{name}", () => gone.by!) : t("plan.linkInvalidHint");
    root.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert"><h1>${esc(title)}</h1><p class="muted">${esc(hint)}</p><a href="#/">${t("plan.linkInvalidBack")}</a></main></div>`;
    return;
  }
  // Angemeldete Besucher behalten ihren Kontonamen
  const name: string = snap.user?.label ?? (await guestName());
  await openPlanView(root, token, null, { token, snap, name });
}
