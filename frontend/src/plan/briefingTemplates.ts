// Fenster „Vorlagen“ im Briefing: eigene Vorlagen unter einem Namen speichern, laden und löschen.
// Jede Zeile zeigt, wer sie angelegt hat. Laden kopiert nur in den Dialog; erst „Speichern“ übernimmt.
import { api, ApiError, type BriefingBlock, type BriefingKind, type BriefingTemplate } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog, formDialog, toast, toastError } from "../notify";

export interface TemplateOpts {
  planId: string;
  kind: BriefingKind;
  /** aktueller Stand des Briefings */
  blocks: () => BriefingBlock[];
  /** Bausteine übernehmen; null = mitgelieferte Standardvorlage */
  load: (blocks: BriefingBlock[] | null) => Promise<boolean>;
}

export async function openTemplates(o: TemplateOpts): Promise<void> {
  let list: BriefingTemplate[] = await api.briefingTemplates(o.planId, o.kind);
  const { dialog, form, close } = formDialog({
    title: t("brief.tpl.title"),
    okLabel: t("brief.tpl.save"),
    cancelLabel: t("common.close"),
    cls: "tpl-dlg",
    body: `<ul class="tpl-list" data-list></ul>
      <div class="field"><label for="tpl-name">${t("brief.tpl.name")}</label><input id="tpl-name" maxlength="120" autocomplete="off" /></div>
      <label class="chk"><input type="checkbox" id="tpl-fields" checked /> <span>${t("brief.tpl.keepFields")}</span></label>
      <p class="muted">${t("brief.tpl.hint")}</p>`,
  });
  const box = dialog.querySelector<HTMLElement>("[data-list]")!;
  const name = dialog.querySelector<HTMLInputElement>("#tpl-name")!;

  const row = (id: string, title: string, sub: string, del: boolean) => `<li data-id="${esc(id)}">
      <span class="tpl-name"><strong>${esc(title)}</strong><span class="muted">${esc(sub)}</span></span>
      <button type="button" data-load>${t("brief.tpl.load")}</button>
      ${del ? `<button type="button" class="icon-btn" data-del title="${t("common.delete")}" aria-label="${t("common.delete")}">${icon("trash", 14)}</button>` : ""}
    </li>`;
  const paint = () => {
    box.innerHTML = row("", t("brief.tpl.standard"), t("brief.tpl.builtin"), false) + list.map((x) =>
      row(x.id, x.name, t("brief.tpl.by").replace("{name}", x.created_by || "–").replace("{date}", new Date(x.updated_at).toLocaleDateString()), x.can_change)).join("");
  };
  paint();

  box.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-load], [data-del]");
    if (!b) return;
    const tpl = list.find((x) => x.id === b.closest("li")!.dataset.id);
    try {
      if (b.matches("[data-load]")) {
        if (await o.load(tpl ? tpl.blocks : null)) close();
      } else if (tpl && (await confirmDialog(t("brief.tpl.deleteConfirm").replace("{name}", tpl.name), { danger: true }))) {
        await api.deleteBriefingTemplate(o.planId, o.kind, tpl.id);
        list = list.filter((x) => x.id !== tpl.id);
        paint();
      }
    } catch (err) {
      toastError(err);
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = name.value.trim();
    if (!title) return void name.focus();
    const keep = dialog.querySelector<HTMLInputElement>("#tpl-fields")!.checked;
    const blocks = o.blocks().map((b) => (b.type === "field" && !keep ? { ...b, text: "" } : b));
    try {
      try {
        await api.saveBriefingTemplate(o.planId, o.kind, title, blocks);
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        if (!(await confirmDialog(t("brief.tpl.overwrite").replace("{name}", title), { danger: true }))) return;
        await api.saveBriefingTemplate(o.planId, o.kind, title, blocks, true);
      }
      list = await api.briefingTemplates(o.planId, o.kind);
      paint();
      name.value = "";
      toast(t("admin.saved"), { kind: "success" });
    } catch (err) {
      toastError(err);
    }
  });
}
