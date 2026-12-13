import { api, ApiError, type MapItem, type PlanFolder, type Release } from "./api";
import { t } from "./i18n";
import { icon } from "./icons";
import { creationChoice as choice, hoverHint } from "./ui";

const RELEASES: Release[] = ["player", "mb", "zeus"];

export function openPlanCreate(
  host: HTMLElement,
  maps: MapItem[],
  folders: PlanFolder[],
  projectId?: string, // Plan direkt im Projekt anlegen (Reiter „Pläne" eines Projekts)
): void {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const pathOf = (folder: PlanFolder) => {
    const parts = [folder.name];
    for (let cur = folder, depth = 0; cur.parent_id && depth < 20; depth++) {
      const parent = byId.get(cur.parent_id);
      if (!parent) break;
      parts.unshift(parent.name);
      cur = parent;
    }
    return parts.join(" / ");
  };
  const folderOptions = folders.map((f) => ({ id: f.id, path: pathOf(f) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const steps = ["plans.wizardName", "plans.wizardMap", "plans.wizardFolder", "plans.wizardAccessStep"].map(t);
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create";
  dialog.setAttribute("aria-labelledby", "plan-create-title");
  dialog.innerHTML = `
    <form class="plan-create-form" novalidate>
      <header class="plan-create-head">
        <h2 id="plan-create-title">${t("plans.createTitle")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <ol class="plan-create-progress">
        ${steps.map((label, i) => `<li><span class="plan-create-number" aria-hidden="true">${i + 1}</span><span>${label}</span></li>`).join("")}
      </ol>
      <div class="plan-create-body">
        <section data-step>
          <div class="plan-create-field-label" data-name-label><label for="plan-create-name">${steps[0]}</label></div>
          <input id="plan-create-name" placeholder="${t("plans.planName")}" autocomplete="off" required />
        </section>
        <section data-step hidden>
          <fieldset class="plan-create-options" aria-describedby="plan-create-map-hint">
            <legend>${steps[1]}</legend>
            <div class="plan-create-list">
              ${maps.filter((m) => m.status === "ready").map((m) => choice("map", m.id, m.name)).join("")}
            </div>
          </fieldset>
          <small class="muted" id="plan-create-map-hint">${t("plans.mapHint")}</small>
        </section>
        <section data-step hidden>
          <fieldset class="plan-create-options">
            <legend>${steps[2]}</legend>
            <div class="plan-create-list">
              ${choice("folder", "", t("folder.root"), true)}
              ${folderOptions.map((f) => choice("folder", f.id, f.path)).join("")}
            </div>
          </fieldset>
        </section>
        <section data-step hidden>
          <fieldset class="plan-create-options">
            <legend>${steps[3]}</legend>
            <div class="plan-create-list">
              ${RELEASES.map((r) => `<label class="plan-create-choice"><input type="checkbox" name="release" value="${r}" /><span>${t("release." + r)}</span></label>`).join("")}
            </div>
          </fieldset>
          <small class="muted">${t("release.hint")}</small>
        </section>
        <p class="error" data-error role="alert" hidden></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-back>${t("plans.wizardBack")}</button>
        <button type="submit" class="primary" data-next>${t("common.next")}</button>
      </footer>
    </form>`;
  host.append(dialog);
  // Freigeben darf man nur für die Rollen, die man führt (Planer/Admin für alle)
  void api.me().then((me) => {
    const all = me.roles.includes("planner") || me.roles.includes("admin");
    const lead: Record<Release, string> = { player: "hq", mb: "mb_lead", zeus: "zeus_lead" };
    dialog.querySelectorAll<HTMLInputElement>('input[name="release"]').forEach((box) => {
      box.disabled = !all && !me.roles.includes(lead[box.value as Release] as never);
    });
  });

  const form = dialog.querySelector("form")!;
  form.querySelector("[data-name-label]")!.append(hoverHint(t("plans.nameHint")));
  const panels = [...form.querySelectorAll<HTMLElement>("[data-step]")];
  const progress = [...form.querySelectorAll("li")];
  const name = form.querySelector<HTMLInputElement>("#plan-create-name")!;
  const selectedValue = (group: "map" | "folder") =>
    form.querySelector<HTMLInputElement>(`input[name="${group}"]:checked`)?.value ?? "";
  const error = form.querySelector<HTMLElement>("[data-error]")!;
  const back = form.querySelector<HTMLButtonElement>("[data-back]")!;
  const next = form.querySelector<HTMLButtonElement>("[data-next]")!;
  const close = form.querySelector<HTMLButtonElement>("[data-close]")!;
  let step = 0;
  let saving = false;

  const showError = (message = "") => {
    error.hidden = !message;
    error.textContent = message;
  };

  const showStep = (index: number) => {
    step = index;
    showError();
    panels.forEach((panel, i) => { panel.hidden = i !== step; });
    progress.forEach((item, i) => {
      item.classList.toggle("complete", i < step);
      if (i === step) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
      item.firstElementChild!.innerHTML = i < step ? icon("check", 15) : String(i + 1);
    });
    back.disabled = step === 0;
    next.textContent = t(step === 3 ? "plans.create" : "common.next");
    (panels[step].querySelector<HTMLElement>("input:checked") ??
      panels[step].querySelector<HTMLElement>("input") ?? next).focus();
  };
  form.addEventListener("input", () => showError());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving) return;
    if (step === 0 && !name.value.trim()) {
      showError(t("plans.needName"));
      name.focus();
      return;
    }
    if (step === 1 && !selectedValue("map")) {
      showError(t("plans.needMap"));
      panels[step].querySelector("input")?.focus();
      return;
    }
    if (step < 3) {
      showStep(step + 1);
      return;
    }
    saving = true;
    showError();
    form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input:not([name="release"])')
      .forEach((control) => { control.disabled = true; });
    next.textContent = t("plans.wizardSaving");
    try {
      const released = [...form.querySelectorAll<HTMLInputElement>('input[name="release"]:checked')].map((i) => i.value as Release);
      const plan = await api.createPlan(name.value.trim(), selectedValue("map"), selectedValue("folder") || null, released, projectId);
      dialog.close();
      location.hash = `#/plans/${plan.id}`;
    } catch (err) {
      showError(err instanceof ApiError ? err.message : t("common.error"));
      saving = false;
      form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input:not([name="release"])')
        .forEach((control) => { control.disabled = false; });
      next.textContent = t("plans.create");
      next.focus();
    }
  });
  back.addEventListener("click", () => showStep(step - 1));
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
  showStep(0);
}
