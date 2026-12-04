// Datei-Vorlagen und Dokumenttypen des Missionsbaus (doc_type). Inhalte stehen in i18n (tpl.body.<typ>, "{title}" = Dateiname).
import type { ProjectSpace } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { formDialog } from "./notify";
import { hoverHint } from "./ui";

export const DOC_TYPES = ["mission", "opord", "briefing", "character", "faction", "place", "scene"] as const;
export type DocType = "" | (typeof DOC_TYPES)[number];

/** Icon je Dokumenttyp (Dateibaum, Verzeichnis) */
export const DOC_TYPE_ICON: Record<string, string> = {
  mission: "compass",
  opord: "tactical",
  briefing: "present",
  character: "users",
  faction: "groups",
  place: "marker",
  scene: "camera",
};

export const isDocType = (v: string | null | undefined): v is DocType => v === "" || DOC_TYPES.includes(v as (typeof DOC_TYPES)[number]);
export const docTypeLabel = (ty: string | undefined): string => (ty ? t("dt." + ty) : t("dt.none"));

/** Startinhalt einer Vorlage (leer = nur Überschrift). */
export function templateContent(type: DocType, title: string): string {
  if (!type) return `# ${title}\n\n`;
  return t("tpl.body." + type).replace(/\{title\}/g, title).replace(/\r\n?/g, "\n");
}

export interface NewDocChoice {
  name: string;
  type: DocType;
  space: ProjectSpace;
}

/**
 * Dialog „Neue Datei": Name + Vorlage (+ optional Bereich). Rückgabe null = abgebrochen.
 * `type` = vorgewählte Vorlage; `spaces` zeigt die Bereichsauswahl (nur Missionsbauer).
 */
export function askNewDoc(opts: { type?: DocType; spaces?: boolean; space?: ProjectSpace } = {}): Promise<NewDocChoice | null> {
  return new Promise((resolve) => {
    const sel = opts.type ?? "";
    const { dialog: back, form, close } = formDialog({
      title: t("tpl.title"),
      okLabel: t("tpl.create"),
      cls: "tpl-dlg",
      body: `<div class="field"><label for="nd-n">${t("tpl.name")}</label>
        <input id="nd-n" maxlength="120" autocomplete="off" aria-required="true" aria-describedby="nd-e" placeholder="${esc(t("proj.docs.namePhDoc"))}" /></div>
      <div class="field"><div class="brg-head"><label for="nd-t">${t("tpl.template")}</label><span data-hint></span></div>
        <select id="nd-t">${["", ...DOC_TYPES]
          .map((ty) => `<option value="${ty}" ${ty === sel ? "selected" : ""}>${ty ? t("dt." + ty) : t("tpl.empty")}</option>`)
          .join("")}</select>
</div>
      ${
        opts.spaces
          ? `<div class="field"><label for="nd-s">${t("tpl.space")}</label>
              <select id="nd-s"><option value="public" ${opts.space !== "builder" ? "selected" : ""}>${t("proj.tab.public")}</option>
              <option value="builder" ${opts.space === "builder" ? "selected" : ""}>${t("proj.tab.builder")}</option></select></div>`
          : ""
      }
      <p class="create-msg" id="nd-e" role="status"></p>`,
    });
    const nameEl = back.querySelector<HTMLInputElement>("#nd-n")!;
    const typeEl = back.querySelector<HTMLSelectElement>("#nd-t")!;
    let hint = back.querySelector<HTMLElement>("[data-hint]")!;
    const paintHint = () => {
      const h = hoverHint(typeEl.value ? t("tpl.hint." + typeEl.value) : t("tpl.hint.empty"));
      hint.replaceWith(h);
      hint = h;
    };
    typeEl.addEventListener("change", paintHint);
    paintHint();
    let result: NewDocChoice | null = null;
    back.addEventListener("close", () => resolve(result));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = nameEl.value.trim();
      if (!name) {
        nameEl.classList.add("invalid");
        nameEl.setAttribute("aria-invalid", "true");
        back.querySelector<HTMLElement>("#nd-e")!.textContent = t("tpl.needName");
        nameEl.focus();
        return;
      }
      const ty = typeEl.value;
      result = { name, type: isDocType(ty) ? ty : "", space: back.querySelector<HTMLSelectElement>("#nd-s")?.value === "builder" ? "builder" : "public" };
      close();
    });
    nameEl.addEventListener("input", () => {
      nameEl.classList.remove("invalid");
      nameEl.removeAttribute("aria-invalid");
      back.querySelector<HTMLElement>("#nd-e")!.textContent = "";
    });
    nameEl.focus();
  });
}
