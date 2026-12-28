// Zwei Personen haben denselben Text geändert (HTTP 409): nicht stillschweigend überschreiben, sondern fragen.
import { ApiError } from "../api";
import { t } from "../i18n";
import { formDialog } from "../notify";

export interface Conflict {
  changed_by: string;
  /** aktueller Text auf dem Server, falls er mitkommt */
  notes?: string;
}

export function conflictOf(e: unknown): Conflict | null {
  return e instanceof ApiError && e.status === 409 && typeof e.detail === "object" && e.detail && "changed_by" in e.detail
    ? (e.detail as Conflict) : null;
}

/** "mine" = eigene Fassung speichern, "theirs" = die andere übernehmen, null = noch nichts entscheiden. */
export function askConflict(c: Conflict): Promise<"mine" | "theirs" | null> {
  return new Promise((resolve) => {
    const { dialog, form, ok, close } = formDialog({
      title: t("conflict.title"),
      okLabel: t("conflict.mine"),
      cancelLabel: t("conflict.later"),
      body: `<p class="app-dialog-msg" data-who></p>${
        c.notes === undefined ? "" : `<div class="field"><label for="cf-theirs">${t("conflict.current")}</label><textarea id="cf-theirs" rows="8" readonly></textarea></div>`}`,
    });
    dialog.querySelector("[data-who]")!.textContent = t("conflict.text").replace("{name}", () => c.changed_by || t("act.unknown"));
    const theirs = dialog.querySelector<HTMLTextAreaElement>("#cf-theirs");
    if (theirs) theirs.value = c.notes ?? "";
    let result: "mine" | "theirs" | null = null;
    const take = document.createElement("button");
    take.type = "button";
    take.textContent = t("conflict.theirs");
    take.addEventListener("click", () => {
      result = "theirs";
      close();
    });
    ok!.before(take);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      result = "mine";
      close();
    });
    dialog.addEventListener("close", () => resolve(result));
  });
}
