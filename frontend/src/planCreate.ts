import { api, ApiError, type AclCandidate, type AclEntry, type MapItem, type PlanFolder } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { icon } from "./icons";
import { hoverHint } from "./ui";

type Grant = Omit<AclEntry, "id">;
const roles = ["viewer", "editor", "owner"] as const;
const flags = ["can_place", "can_move", "can_delete", "can_draw"] as const;
const flagLabels = ["acl.place", "acl.move", "acl.deletePerm", "acl.draw"];
const subjectKey = (entry: Pick<Grant, "subject_type" | "subject_id">) => `${entry.subject_type}:${entry.subject_id}`;
const subjectLabel = (subject: AclCandidate) =>
  subject.subject_type === "group" ? `${subject.name} ${t("proj.members.group")}` : subject.name;
const choice = (name: string, value: string, label: string, checked = false, attrs = "") =>
  `<label class="plan-create-choice"><input type="radio" name="${name}" value="${esc(value)}" ${checked ? "checked" : ""} ${attrs} />
    <span>${esc(label)}</span></label>`;

export function openPlanCreate(
  host: HTMLElement,
  maps: MapItem[],
  folders: PlanFolder[],
  ownerId: string,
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
          <h3 tabindex="-1">${t("plans.wizardAccess")}</h3>
          <p class="muted">${t("plans.wizardAccessHint")}</p>
          <div data-candidates></div>
          <div data-grants></div>
        </section>
        <p class="error" data-error role="alert" hidden></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-back>${t("plans.wizardBack")}</button>
        <button type="submit" class="primary" data-next>${t("common.next")}</button>
      </footer>
    </form>`;
  host.append(dialog);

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
  const grantsBox = form.querySelector<HTMLElement>("[data-grants]")!;
  const candidatesBox = form.querySelector<HTMLElement>("[data-candidates]")!;
  const grants: Grant[] = [];
  let candidates: AclCandidate[] = [];
  let step = 0;
  let saving = false;
  let accessLoaded = false;

  const showError = (message = "") => {
    error.hidden = !message;
    error.textContent = message;
  };

  const drawCandidates = () => {
    candidatesBox.innerHTML = candidates.length ? `
      <fieldset class="plan-create-options">
        <legend>${t("plans.wizardSelectAccess")}</legend>
        <div class="plan-create-list">
          ${candidates.map((c) => `<label class="plan-create-choice">
            <input type="checkbox" data-subject value="${esc(subjectKey(c))}" ${grants.some((g) => subjectKey(g) === subjectKey(c)) ? "checked" : ""} />
            <span>${esc(subjectLabel(c))}</span></label>`).join("")}
        </div>
      </fieldset>` : "";
  };
  candidatesBox.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    const subject = candidates.find((c) => subjectKey(c) === input.value);
    if (!subject) return;
    if (input.checked) {
      grants.push({
        subject_id: subject.subject_id, subject_type: subject.subject_type, level: "viewer",
        can_place: true, can_move: true, can_delete: true, can_draw: true,
      });
    } else {
      const index = grants.findIndex((g) => subjectKey(g) === input.value);
      if (index >= 0) grants.splice(index, 1);
    }
    drawGrants();
  });

  const drawGrants = () => {
    const scroll = grantsBox.scrollTop;
    grantsBox.innerHTML = grants.length ? grants.map((g, i) => {
      const subject = candidates.find((c) => subjectKey(c) === subjectKey(g));
      return `
      <fieldset class="plan-create-grant">
        <legend>${esc(subject ? subjectLabel(subject) : g.subject_id)}</legend>
        <div class="plan-create-grant-role">
          <div class="plan-create-roles" role="group" aria-label="${t("acl.role")}">
            ${roles.map((r) => choice(`role-${i}`, r, t("acl.role." + r), r === g.level, `data-role="${i}"`)).join("")}
          </div>
          <button type="button" class="icon-btn" data-remove="${i}" aria-label="${t("common.delete")}">${icon("x", 16)}</button>
        </div>
        ${g.level === "editor" ? `<div class="plan-create-flags">
          ${flags.map((f, j) => `<label title="${t("tip.acl." + f)}"><input type="checkbox" data-grant="${i}" data-flag="${f}" ${g[f] ? "checked" : ""} />${t(flagLabels[j])}</label>`).join("")}
        </div>` : ""}
      </fieldset>`;
    }).join("") : `<p class="plan-create-private">${t("plans.wizardPrivate")}</p>`;
    grantsBox.scrollTop = scroll;
  };

  const loadCandidates = async () => {
    candidatesBox.innerHTML = `<p class="muted" role="status">${t("plans.wizardLoadAccess")}</p>`;
    try {
      candidates = (await api.createPlanAclCandidates())
        .filter((c) => c.subject_type !== "user" || c.subject_id !== ownerId);
      accessLoaded = true;
      if (!saving) drawCandidates();
    } catch {
      candidatesBox.innerHTML = `<p role="status">${t("plans.wizardAccessError")}</p>
        <button type="button" ${saving ? "disabled" : ""}>${t("plans.wizardRetry")}</button>`;
      candidatesBox.querySelector("button")!.addEventListener("click", loadCandidates);
    }
  };
  grantsBox.addEventListener("change", (event) => {
    const field = event.target as HTMLInputElement;
    if (field.dataset.role !== undefined) {
      grants[Number(field.dataset.role)].level = field.value as Grant["level"];
      const { name, value } = field;
      drawGrants();
      grantsBox.querySelector<HTMLElement>(`input[name="${name}"][value="${value}"]`)?.focus();
    } else if (field.dataset.flag) {
      grants[Number(field.dataset.grant)][field.dataset.flag as typeof flags[number]] = field.checked;
    }
  });
  grantsBox.addEventListener("click", (event) => {
    const remove = (event.target as Element).closest<HTMLButtonElement>("[data-remove]");
    if (!remove) return;
    const [grant] = grants.splice(Number(remove.dataset.remove), 1);
    drawGrants();
    const candidate = [...candidatesBox.querySelectorAll<HTMLInputElement>("[data-subject]")]
      .find((input) => input.value === subjectKey(grant));
    if (candidate) candidate.checked = false;
    (candidate ?? next).focus();
  });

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
      panels[step].querySelector<HTMLElement>("input, h3"))?.focus();
    if (step === 3 && !accessLoaded && !candidatesBox.childElementCount) void loadCandidates();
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
    form.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")
      .forEach((control) => { control.disabled = true; });
    next.textContent = t("plans.wizardSaving");
    try {
      const plan = await api.createPlan(name.value.trim(), selectedValue("map"), selectedValue("folder") || null, grants);
      dialog.close();
      location.hash = `#/plans/${plan.id}`;
    } catch (err) {
      showError(err instanceof ApiError ? err.message : t("common.error"));
      saving = false;
      form.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")
        .forEach((control) => { control.disabled = false; });
      if (accessLoaded) drawCandidates();
      next.textContent = t("plans.create");
      next.focus();
    }
  });
  back.addEventListener("click", () => showStep(step - 1));
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", () => dialog.remove());
  drawGrants();
  dialog.showModal();
  showStep(0);
}
