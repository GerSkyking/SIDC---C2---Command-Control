// Freigabe-Editor für einen Plan (nur Verwalter): wer sieht den Plan (Person/Gruppe) und ob nur ansehen, mitarbeiten oder verwalten.
// Was jemand in den Phasen darf, bestimmt die Rolle bzw. Gruppe (permissions.py), nicht diese Liste.
import { esc } from "./esc";
import { api, can, ApiError, type AclCandidate, type AclEntry, type Phase, type PublicShareRow, type ShareAudience, type ShareOpts } from "./api";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog } from "./notify";
import { permText } from "./adminUsers";
import { creationChoice, hoverHint } from "./ui";

type Row = Omit<AclEntry, "id">;
const roles = ["viewer", "editor", "owner"] as const;
const subjectTypes = ["user", "group"] as const;

export interface ChooseOpts {
  /** Plan-Freigabe (true): Stufen Nur ansehen/Mitarbeiten/Verwalter mit Gruppenrechten und Erklärung; Projekte nur die Rolle. */
  withRights?: boolean;
  roleLabel?: (role: string) => string;
  defaultRole?: string;
}

export function choosePermission(host: HTMLDialogElement, type: AclCandidate["subject_type"], candidates: AclCandidate[], onAdd: (row: Row) => void, opts: ChooseOpts = {}): void {
  const withRights = opts.withRights ?? true;
  const roleLabel = opts.roleLabel ?? ((r: string) => t((withRights ? "acl.plan." : "acl.role.") + r));
  const defaultRole = opts.defaultRole ?? "viewer";
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-add-wizard ws-palette";
  const title = t("acl.add." + type);
  dialog.setAttribute("aria-label", title);
  const steps = [t("acl.subject." + type), t("acl.role")];
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <h2>${title}</h2>
      <button type="button" class="icon-btn" data-cancel aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <ol class="plan-create-progress">
      ${steps.map((label, i) => `<li><span class="plan-create-number" aria-hidden="true">${i + 1}</span><span>${label}</span></li>`).join("")}
    </ol>
    <div class="plan-create-body">
      <p class="muted acl-wizard-subject" data-subject-name hidden></p>
      <fieldset class="plan-create-options" data-subject-panel>
        <legend class="visually-hidden">${steps[0]}</legend>
        <input type="search" data-subject-search placeholder="${t("acl.searchName")}" aria-label="${t("acl.searchName")}" autofocus>
        <div class="plan-create-list">
          ${candidates.map((candidate, i) => creationChoice("subject", String(i), candidate.name)).join("")}
          <p class="muted acl-search-empty" data-search-empty role="status" hidden>${t("acl.noNameMatch")}</p>
        </div>
      </fieldset>
      <section data-role-panel hidden>
        <fieldset class="plan-create-options">
          <legend class="visually-hidden">${steps[1]}</legend>
          <div class="plan-create-list">
            ${roles.map((role) => creationChoice("role", role, roleLabel(role), role === defaultRole)).join("")}
          </div>
        </fieldset>
        <p class="muted" data-role-desc></p>
        <div data-group-rights hidden></div>
      </section>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-back></button>
      <button class="primary" type="submit"></button>
    </footer>
  </form>`;
  const form = dialog.querySelector("form")!;
  const subjectPanel = form.querySelector<HTMLElement>("[data-subject-panel]")!;
  const search = subjectPanel.querySelector<HTMLInputElement>("[data-subject-search]")!;
  const empty = subjectPanel.querySelector<HTMLElement>("[data-search-empty]")!;
  const choices = [...subjectPanel.querySelectorAll<HTMLLabelElement>(".plan-create-choice")];
  const normalizeName = (name: string) => name.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const names = candidates.map(({ name }) => normalizeName(name));
  const rolePanel = form.querySelector<HTMLElement>("[data-role-panel]")!;
  const roleDesc = form.querySelector<HTMLElement>("[data-role-desc]")!;
  const groupRights = form.querySelector<HTMLElement>("[data-group-rights]")!;
  const subjectName = form.querySelector<HTMLElement>("[data-subject-name]")!;
  const panels = [subjectPanel, rolePanel];
  const progress = [...form.querySelectorAll("li")];
  const next = form.querySelector<HTMLButtonElement>("[type=submit]")!;
  const back = form.querySelector<HTMLButtonElement>("[data-back]")!;
  const selectedSubject = () => form.querySelector<HTMLInputElement>('input[name="subject"]:checked');
  const selectedRole = () => form.querySelector<HTMLInputElement>('input[name="role"]:checked')!;
  let stepIndex = 0;
  let accepted: Row | undefined;
  const hasNext = () => stepIndex === 0;
  const paint = () => {
    panels.forEach((panel, i) => { panel.hidden = i !== stepIndex; });
    subjectName.hidden = stepIndex === 0;
    if (withRights) {
      const cand = selectedSubject() ? candidates[Number(selectedSubject()!.value)] : undefined;
      // Verwalter nur für Personen bzw. Gruppen mit „Pläne erstellen“
      const ownerLocked = cand?.subject_type === "group" && cand.can_own === false;
      const ownerInput = form.querySelector<HTMLInputElement>('input[name="role"][value="owner"]');
      if (ownerInput) {
        ownerInput.disabled = ownerLocked;
        ownerInput.closest("label")?.setAttribute("title", ownerLocked ? t("acl.plan.ownerLocked") : "");
        if (ownerLocked && ownerInput.checked) form.querySelector<HTMLInputElement>('input[name="role"][value="editor"]')!.checked = true;
      }
      roleDesc.textContent = t("acl.plan.desc." + selectedRole().value);
      const perms = cand?.subject_type === "group" ? cand.permissions ?? [] : null;
      groupRights.hidden = perms === null || stepIndex !== 1;
      if (perms !== null) {
        const phase = perms.some((p) => /^(player|builder|zeus)_phase\./.test(p));
        groupRights.innerHTML = `<p class="muted">${t("acl.plan.groupRights")}</p>
          <span class="admin-row-badges">${perms.map((p) => `<span class="badge">${esc(permText(p))}</span>`).join("") || `<span class="muted">${t("admin.noRights")}</span>`}</span>
          ${phase ? "" : `<p class="error" role="alert">${t("acl.plan.noPhaseRights")}</p>`}`;
      }
    }
    progress.forEach((step, i) => {
      step.classList.toggle("complete", i < stepIndex);
      if (i === stepIndex) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
    back.textContent = t(stepIndex > 0 ? "common.prev" : "common.cancel");
    next.textContent = t(hasNext() ? "common.next" : "acl.confirmAdd");
    next.disabled = !selectedSubject();
  };
  form.addEventListener("change", paint);
  search.addEventListener("input", () => {
    const query = normalizeName(search.value.trim());
    let hasMatch = false;
    choices.forEach((choice, i) => {
      const matches = names[i].includes(query);
      choice.hidden = !matches;
      if (matches) hasMatch = true;
      else choice.querySelector<HTMLInputElement>("input")!.checked = false;
    });
    empty.hidden = hasMatch;
    paint();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const selected = selectedSubject();
    if (!selected) return;
    const { subject_id, subject_type, name } = candidates[Number(selected.value)];
    if (hasNext()) {
      stepIndex++;
      subjectName.textContent = name;
      paint();
      selectedRole().focus({ preventScroll: true });
      return;
    }
    accepted = { subject_id, subject_type, level: selectedRole().value as Row["level"],
      can_place: true, can_move: true, can_delete: true, can_draw: true };
    dialog.close();
  });
  back.addEventListener("click", () => {
    if (stepIndex === 0) return dialog.close();
    stepIndex--;
    paint();
    (stepIndex === 0 ? selectedSubject() ?? search : selectedRole()).focus({ preventScroll: true });
  });
  dialog.querySelector("[data-cancel]")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (accepted && host.open) onAdd(accepted);
  });
  paint();
  host.append(dialog);
  dialog.showModal();
}

async function openPermissions(planId: string, planName: string, onClose?: () => void): Promise<void> {
  const [entries, candidates] = await Promise.all([api.planAcl(planId), api.planAclCandidates(planId)]);
  const rows: Row[] = entries.map((entry) => ({ ...entry }));
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-permissions ws-palette";
  dialog.setAttribute("aria-labelledby", "acl-permissions-title");
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <div class="acl-title"><div class="acl-title-line"><h2 id="acl-permissions-title">${t("rb.permissions")}</h2></div><p class="muted">${esc(planName)}</p></div>
      <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <div class="plan-create-body acl-permissions-body">
      <div class="acl-permissions-tools">
        ${subjectTypes.map((type) =>
          `<button type="button" data-add="${type}" aria-label="${t("acl.add." + type)}">${icon("plus", 16)}${t("acl.subject." + type)}</button>`).join("")}
      </div>
      <div class="acl-permissions-table">
        <table class="acl-tbl">
          <thead><tr>
            <th scope="col">${t("acl.who")}</th><th scope="col">${t("acl.role")}</th>
            <th scope="col"><span class="visually-hidden">${t("common.actions")}</span></th>
          </tr></thead>
          <tbody></tbody>
        </table>
      </div>
      <p class="error" role="alert"></p>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-close>${t("common.cancel")}</button>
      <button class="primary" type="submit">${t("common.save")}</button>
    </footer>
  </form>`;
  const form = dialog.querySelector("form")!;
  const addButtons = subjectTypes.map((type) => ({
    type, button: dialog.querySelector<HTMLButtonElement>(`[data-add="${type}"]`)!,
  }));
  const tableBody = dialog.querySelector("tbody")!;
  const error = dialog.querySelector<HTMLElement>(".error")!;
  const save = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
  const nameOf = (row: Row) =>
    candidates.find((candidate) => candidate.subject_type === row.subject_type && candidate.subject_id === row.subject_id)?.name ??
    row.subject_id.slice(0, 8);
  dialog.querySelector(".acl-title-line")!.append(hoverHint(t("acl.legend")));

  const available = (type: AclCandidate["subject_type"]) => candidates.filter((c) =>
    c.subject_type === type && !rows.some((r) => r.subject_type === type && r.subject_id === c.subject_id));
  const render = () => {
    addButtons.forEach(({ type, button }) => { button.disabled = available(type).length === 0; });
    tableBody.innerHTML = rows.length ? rows.map((row, index) => {
      const name = esc(nameOf(row));
      const cand = candidates.find((c) => c.subject_type === row.subject_type && c.subject_id === row.subject_id);
      const perms = row.subject_type === "group" ? cand?.permissions ?? [] : null;
      const ownerLocked = row.subject_type === "group" && cand?.can_own === false && row.level !== "owner";
      const rights = perms === null ? "" : `<span class="muted acl-group-rights" title="${esc(perms.map(permText).join("\n"))}">${t("acl.plan.rightsCount").replace("{n}", String(perms.length))}</span>`;
      return `<tr data-index="${index}">
        <th scope="row"><span class="acl-subject">${icon(row.subject_type === "group" ? "users" : "user", 16)}<span>${name}</span>${rights}</span></th>
        <td><select data-role aria-label="${t("acl.role")} · ${name}" title="${esc(t("acl.plan.desc." + row.level))}">
          ${roles.map((role) =>
            `<option value="${role}" ${row.level === role ? "selected" : ""} ${role === "owner" && ownerLocked ? "disabled" : ""}>${t("acl.plan." + role)}</option>`).join("")}
        </select></td>
        <td><button type="button" class="icon-btn danger" data-remove title="${t("common.delete")}" aria-label="${t("common.delete")} · ${name}">${icon("trash", 16)}</button></td>
      </tr>`;
    }).join("") : `<tr><td colspan="3" class="muted">${t("acl.empty")}</td></tr>`;
  };
  tableBody.addEventListener("change", (event) => {
    const control = event.target as HTMLSelectElement;
    const tr = control.closest<HTMLTableRowElement>("tr[data-index]")!;
    const row = rows[Number(tr.dataset.index)];
    row.level = control.value as Row["level"];
    control.title = t("acl.plan.desc." + row.level);
  });
  tableBody.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-remove]");
    if (!button) return;
    const row = rows[Number(button.closest<HTMLTableRowElement>("tr")!.dataset.index)];
    button.focus({ preventScroll: true });
    const confirmed = await confirmDialog(t("acl.confirmRemove").replace("{name}", () => nameOf(row)), {
      danger: true, trash: true, okLabel: t("common.delete"),
    });
    const index = rows.indexOf(row);
    if (!confirmed || !dialog.open || index < 0) return;
    rows.splice(index, 1);
    render();
    const next = tableBody.querySelector<HTMLButtonElement>(`[data-index="${Math.min(index, rows.length - 1)}"] [data-remove]`);
    (next ?? addButtons.find(({ button }) => !button.disabled)?.button)?.focus();
  });
  addButtons.forEach(({ type, button }) => button.addEventListener("click", () => {
    choosePermission(dialog, type, available(type), (row) => {
      rows.push(row);
      render();
      tableBody.querySelector<HTMLSelectElement>("tr:last-child select")?.focus();
    });
  }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    error.textContent = "";
    try {
      await api.putPlanAcl(planId, rows);
      dialog.close();
    } catch (err) {
      error.textContent = err instanceof ApiError ? err.message : t("common.error");
    } finally {
      save.disabled = false;
    }
  });
  dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.();
  });
  render();
  document.body.append(dialog);
  dialog.showModal();
}

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
export const shareUrl = (token: string, label?: string): string => {
  const sl = label ? slugify(label) : "";
  return `${location.origin}/#/p/${token}${sl ? "~" + sl : ""}`;
};

export async function openAclEditor(
  planId: string,
  planName: string,
  mode: "permissions" | "sharing",
  onClose?: () => void,
): Promise<void> {
  if (mode === "permissions") return openPermissions(planId, planName, onClose);
  const title = t("rb.share");
  const phases = await api.planPhases(planId).catch(() => [] as Phase[]);
  // Links einer Zielgruppe anlegen/ändern darf nur, wer sharing.<ziel>.create hat (Server prüft dasselbe)
  const me = await api.me().catch(() => null);
  const audiences = (["player", "builder", "zeus"] as ShareAudience[]).filter((a) => can(me, `sharing.${a}.create`));
  const audLabel = (a: ShareAudience | undefined): string => t(`acl.aud.${a ?? "player"}`);

  const dialog = document.createElement("dialog");
  dialog.className = "plan-create acl-sharing ws-palette";
  dialog.setAttribute("aria-labelledby", "acl-sharing-title");
  dialog.innerHTML = `<form class="plan-create-form">
    <header class="plan-create-head">
      <div class="acl-title"><h2 id="acl-sharing-title">${title}</h2><p class="muted">${esc(planName)}</p></div>
      <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
    </header>
    <div class="plan-create-body acl-sharing-body">
      <section data-share-list>
        <div class="acl-sharing-tools">
          <h3>${t("acl.publicLinks")}</h3>
          <button type="button" id="sh-new">${icon("plus", 16)}${t("acl.createLink")}</button>
        </div>
        <div id="shares"><p class="muted" role="status" data-delayed-loading>${t("common.loading")}</p></div>
      </section>
      <section id="sh-form" hidden></section>
      <p class="error" data-err role="alert" hidden></p>
    </div>
    <footer class="plan-create-foot">
      <button type="button" data-return>${t("common.close")}</button>
      <button class="primary" type="submit" data-shsave hidden>${t("common.save")}</button>
    </footer>
  </form>`;
  const form = dialog.querySelector("form")!;
  const list = dialog.querySelector<HTMLElement>("[data-share-list]")!;
  const box = dialog.querySelector<HTMLDivElement>("#shares")!;
  const editor = dialog.querySelector<HTMLElement>("#sh-form")!;
  const create = dialog.querySelector<HTMLButtonElement>("#sh-new")!;
  create.hidden = !audiences.length;
  const back = dialog.querySelector<HTMLButtonElement>("[data-return]")!;
  const save = dialog.querySelector<HTMLButtonElement>("[data-shsave]")!;
  const error = dialog.querySelector<HTMLElement>("[data-err]")!;
  const setError = (message: string) => {
    error.textContent = message;
    error.hidden = !message;
  };
  const showError = (err: unknown) => setError(err instanceof ApiError ? err.message : t("common.error"));
  const setEditing = (editing: boolean) => {
    list.hidden = editing;
    editor.hidden = !editing;
    back.textContent = t(editing ? "common.cancel" : "common.close");
    save.hidden = !editing;
    setError("");
  };
  const showList = () => {
    setEditing(false);
    editor.replaceChildren();
    form.onsubmit = null;
    create.focus();
  };
  dialog.querySelector("[data-close]")!.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("cancel", (event) => {
    if (editor.hidden) return;
    event.preventDefault();
    showList();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.();
  });
  back.addEventListener("click", () => editor.hidden ? dialog.close() : showList());
  create.addEventListener("click", () => openShareForm(null));

  async function renderShares(): Promise<void> {
    const shares = (await api.planShares(planId)).filter((s) => !s.revoked);
    box.classList.toggle("acl-share-list", shares.length > 0);
    const badge = (on: boolean | undefined, txt: string, tip: string) =>
      on ? `<span class="badge" style="background:var(--accent-weak)" title="${tip}">${txt}</span>` : "";
    box.innerHTML = shares.length
      ? shares
          .map((s) => {
            const url = shareUrl(s.token, s.label);
            const scope = s.phase_ids?.length
              ? `${s.phase_ids.length} ${t("phase.heading")}`
              : s.date_from || s.date_to
                ? `${(s.date_from || "").slice(0, 10)}…${(s.date_to || "").slice(0, 10)}`
                : t("acl.allPhases");
            return `<div class="acl-share-row">
              <div class="acl-share-summary">
                <strong>${esc(s.label || t("acl.linkUnnamed"))}</strong>
                <div class="acl-share-badges">
                  ${badge(true, audLabel(s.audience), t(`tip.share.aud.${s.audience ?? "player"}`))}
                  ${s.can_edit ? badge(true, t("acl.role.editor"), t("tip.share.edit")) : badge(true, t("acl.shareRead"), t("tip.share.read"))}
                  <span class="badge" title="${t("tip.share.scope")}">${esc(scope)}</span>
                </div>
                <div class="acl-share-actions">
                  ${audiences.includes(s.audience ?? "player") ? `<button type="button" class="icon-btn" data-edit="${esc(s.token)}" title="${t("tip.share.editLink")}" aria-label="${t("tip.share.editLink")}">${icon("edit", 16)}</button>` : ""}
                  <button type="button" class="icon-btn danger" data-revoke="${esc(s.token)}" title="${t("acl.revoke")}" aria-label="${t("acl.revoke")}">${icon("trash", 16)}</button>
                </div>
              </div>
              <div class="acl-share-url"><input readonly value="${esc(url)}" data-select-on-click aria-label="${t("tip.share.url")}" />
                <button type="button" data-copy="${esc(url)}">${icon("clone", 16)}${t("acl.copy")}</button></div>
            </div>`;
          })
          .join("")
      : `<p class="muted">${t("acl.noLink")}</p>`;
    box.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((b) =>
      b.addEventListener("click", () => { void navigator.clipboard.writeText(b.dataset.copy!).catch(showError); }),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-revoke]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!(await confirmDialog(t("acl.confirmRevoke"), { danger: true, trash: true, okLabel: t("acl.revoke") }))) return;
        try {
          await api.revokeShare(planId, b.dataset.revoke!);
          await renderShares();
        } catch (err) {
          showError(err);
        }
      }),
    );
    box.querySelectorAll<HTMLButtonElement>("[data-edit]").forEach((b) =>
      b.addEventListener("click", () =>
        openShareForm(shares.find((x) => x.token === b.dataset.edit) ?? null),
      ),
    );
  }

  function openShareForm(s: PublicShareRow | null): void {
    const selectedPhases = new Set(s?.phase_ids ?? []);
    // Welche Phasentypen ein Link zeigt, bestimmt seine Zielgruppe: Spieler = Spielerphasen, Missionsbau = + Missionsbauphasen,
    // Zeus = + Zeusphasen
    const phaseChecks = (aud: ShareAudience): string =>
      phases
        .filter((p) => aud === "zeus" || (p.plane ?? "player") !== "zeus")
        .filter((p) => aud !== "player" || (p.plane ?? "player") === "player")
        .map(
          (p) =>
            `<label class="plan-create-choice"><input type="checkbox" data-ph="${esc(p.id)}" ${selectedPhases.has(p.id) ? "checked" : ""}>
              <span>${esc(p.name)}${p.plane === "builder" ? ` · ${t("mb.builder")}` : p.plane === "zeus" ? ` · ${t("mb.zeus")}` : ""}</span></label>`,
        )
        .join("");
    const audience: ShareAudience = s?.audience ?? audiences[0] ?? "player";
    // Rechte: Lesen < Bearbeiten (bearbeitbar ist nur der Phasentyp der Zielgruppe)
    const level = s?.can_edit ? "edit" : "read";
    const scope = s?.phase_ids?.length ? "phases" : s?.date_from || s?.date_to ? "date" : "all";
    editor.innerHTML = `<h3>${t(s ? "tip.share.editLink" : "acl.createLink")}</h3>
      <div class="acl-share-fields">
        <label>${t("acl.linkLabel")}<input data-f="label" value="${esc(s?.label ?? "")}"></label>
        <label>${t("acl.linkDays")}<input type="number" min="0" step="1" data-f="expires_days" placeholder="${esc(s ? t("acl.keepExpiry") : "0")}"></label>
      </div>
      <fieldset class="plan-create-options">
        <legend>${t("acl.audience")}</legend>
        <div class="plan-create-list acl-share-audience">
          ${audiences.map((a) => creationChoice("shaud", a, audLabel(a), a === audience, `title="${esc(t(`tip.share.aud.${a}`))}"`)).join("")}
        </div>
      </fieldset>
      <fieldset class="plan-create-options">
        <legend>${t("rb.permissions")}</legend>
        <div class="plan-create-list acl-share-permissions">
          ${creationChoice("shrt", "read", t("acl.shareRead"), level === "read", `title="${esc(t("tip.share.read"))}"`)}
          ${creationChoice("shrt", "edit", t("acl.role.editor"), level === "edit", `title="${esc(t("tip.share.edit"))}"`)}
        </div>
      </fieldset>
      <fieldset class="plan-create-options">
        <legend>${t("acl.scope")}</legend>
        <div class="plan-create-list">
          ${creationChoice("shsc", "all", t("acl.allPhases"), scope === "all")}
          ${creationChoice("shsc", "phases", t("acl.pickPhases"), scope === "phases", phases.length ? "" : "disabled")}
          ${creationChoice("shsc", "date", t("acl.dateRange"), scope === "date")}
        </div>
        <div data-scope="phases" class="plan-create-list acl-share-scope-details" aria-label="${t("acl.pickPhases")}">${phaseChecks(audience)}</div>
        <div data-scope="date" class="acl-share-fields acl-share-scope-details">
          <label>${t("acl.shareFrom")}<input type="datetime-local" data-f="date_from" title="${t("tip.share.from")}" value="${esc(s?.date_from?.slice(0, 16) ?? "")}"></label>
          <label>${t("acl.shareTo")}<input type="datetime-local" data-f="date_to" title="${t("tip.share.to")}" value="${esc(s?.date_to?.slice(0, 16) ?? "")}"></label>
        </div>
      </fieldset>`;
    const phaseList = editor.querySelector<HTMLElement>('[data-scope="phases"]')!;
    const dateFields = editor.querySelector<HTMLElement>('[data-scope="date"]')!;
    const field = (name: string) => editor.querySelector<HTMLInputElement>(`[data-f="${name}"]`);
    const selectedScope = () => editor.querySelector<HTMLInputElement>('input[name="shsc"]:checked')?.value;
    const syncScope = () => {
      phaseList.hidden = selectedScope() !== "phases";
      dateFields.hidden = selectedScope() !== "date";
    };
    editor.querySelectorAll('input[name="shsc"]').forEach((r) => r.addEventListener("change", syncScope));
    syncScope();
    phaseList.addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      const id = input.dataset.ph!;
      if (input.checked) selectedPhases.add(id);
      else selectedPhases.delete(id);
    });
    const selectedAudience = (): ShareAudience =>
      (editor.querySelector<HTMLInputElement>('input[name="shaud"]:checked')?.value as ShareAudience | undefined) ?? audience;
    editor.querySelectorAll('input[name="shaud"]').forEach((r) =>
      r.addEventListener("change", () => { phaseList.innerHTML = phaseChecks(selectedAudience()); }));
    setEditing(true);
    field("label")!.focus();
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const scope = selectedScope();
      const phaseIds = scope === "phases"
        ? [...phaseList.querySelectorAll<HTMLInputElement>("[data-ph]:checked")].map((input) => input.dataset.ph!)
        : [];
      const dateFrom = scope === "date" ? field("date_from")!.value || null : null;
      const dateTo = scope === "date" ? field("date_to")!.value || null : null;
      if (scope === "phases" && !phaseIds.length) return setError(t("acl.phaseRequired"));
      if (scope === "date" && (!dateFrom && !dateTo || dateFrom && dateTo && dateFrom > dateTo)) {
        return setError(t("acl.dateRequired"));
      }
      const rights = editor.querySelector<HTMLInputElement>('input[name="shrt"]:checked')?.value ?? "read";
      const expires = field("expires_days")!.value;
      const opts: ShareOpts = {
        label: field("label")!.value.trim(),
        can_point: rights === "edit",
        can_move: rights === "edit",
        can_edit: rights === "edit",
        audience: selectedAudience(),
        include_builder: selectedAudience() !== "player",
        expires_days: expires || !s ? Number(expires) : undefined,
        phase_ids: phaseIds,
        date_from: dateFrom,
        date_to: dateTo,
      };
      save.disabled = true;
      setError("");
      try {
        if (s) await api.patchShare(planId, s.token, opts);
        else await api.createShare(planId, opts);
        showList();
        await renderShares();
      } catch (err) {
        showError(err);
      } finally {
        save.disabled = false;
      }
    };
  }

  document.body.append(dialog);
  dialog.showModal();
  void renderShares().catch(showError);
}

export type AclRow = Row;
