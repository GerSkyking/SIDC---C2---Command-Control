// Versionsverlauf eines Plans: Stände sichern + auf einen alten Stand zurück.
import { api, ApiError } from "./api";
import { t } from "./i18n";
import { esc } from "./esc";
import { icon } from "./icons";
import { confirmDialog, toastError } from "./notify";

export function openVersionPanel(
  planId: string,
  canSave: boolean,
  canManageVersions: boolean,
  onSaved?: () => void,
): void {
  const opener = document.activeElement;
  const back = document.createElement("dialog");
  back.className = "plan-create ver-card ws-palette";
  back.setAttribute("aria-labelledby", "version-history-title");
  back.innerHTML = `<form class="plan-create-form">
      <header class="plan-create-head">
        <h2 id="version-history-title">${t("versions.title")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body ver-body">
        ${canSave ? `<label class="ver-field">${t("versions.saveName")}<input class="ver-name" autofocus /></label>` : ""}
        <div class="ver-list"><p class="muted" role="status" data-delayed-loading>${t("common.loading")}</p></div>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${t("common.close")}</button>
        ${canSave ? `<button class="primary ver-save" type="submit">${t("versions.save")}</button>` : ""}
      </footer>
    </form>`;
  document.body.append(back);
  back.addEventListener("click", (event) => {
    if (event.target === back) back.close();
  });
  back.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => back.close()));
  back.addEventListener("close", () => {
    back.remove();
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  });
  back.showModal();

  const listEl = back.querySelector<HTMLDivElement>(".ver-list")!;
  const load = async () => {
    try {
      const rows = await api.planVersions(planId);
      if (!rows.length) {
        listEl.innerHTML = `<p class="muted" role="status">${t("versions.empty")}</p>`;
        return;
      }
      listEl.innerHTML = rows
        .map(
          (v) => `<div class="ver-row">
            <div class="ver-meta">
              <strong>${esc(v.label || "—")}</strong>
              <span class="muted">${new Date(v.created_at).toLocaleString()} · ${esc(v.author)}
                · ${v.marker_count} ${t("versions.markers")}, ${v.stroke_count} ${t("versions.strokes")}</span>
            </div>
            ${canManageVersions ? `<div class="ver-actions">
              <button type="button" class="icon-btn" data-restore="${v.id}" title="${t("tip.ver.restore")}" aria-label="${t("versions.restore")}">${icon("undo", 16)}</button>
              <button type="button" class="icon-btn danger" data-delete="${v.id}" title="${t("versions.delete")}" aria-label="${t("versions.delete")}">${icon("trash", 16)}</button>
            </div>` : ""}
          </div>`,
        )
        .join("");
      listEl.querySelectorAll<HTMLButtonElement>("[data-restore]").forEach((b) =>
        b.addEventListener("click", async () => {
          if (!(await confirmDialog(t("versions.confirmRestore"), { danger: true }))) return;
          try {
            await api.restoreVersion(planId, b.dataset.restore!);
            location.reload();
          } catch (e) {
            toastError(e);
          }
        }),
      );
      listEl.querySelectorAll<HTMLButtonElement>("[data-delete]").forEach((button) =>
        button.addEventListener("click", async () => {
          if (!(await confirmDialog(t("versions.confirmDelete"), {
            title: t("versions.delete"), okLabel: t("common.delete"), danger: true, trash: true,
          }))) return;
          button.disabled = true;
          try {
            await api.deleteVersion(planId, button.dataset.delete!);
            await load();
            if (back.open) (listEl.querySelector<HTMLElement>("[data-delete]") ?? back.querySelector<HTMLElement>("[data-close]"))?.focus();
          } catch (e) {
            toastError(e);
          } finally {
            button.disabled = false;
          }
        }),
      );
    } catch (e) {
      listEl.innerHTML = `<p class="error" role="alert">${esc(e instanceof ApiError ? e.message : t("common.error"))}</p>`;
    }
  };

  const save = back.querySelector<HTMLButtonElement>(".ver-save");
  back.querySelector("form")!.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!save || save.disabled) return;
    const field = back.querySelector<HTMLInputElement>(".ver-name")!;
    save.disabled = true;
    try {
      await api.saveVersion(planId, field.value.trim());
      field.value = "";
      onSaved?.();
      void load();
    } catch (e) {
      toastError(e);
    } finally {
      save.disabled = false;
    }
  });

  void load();
}
