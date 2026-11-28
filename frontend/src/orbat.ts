// ORBAT-Bibliothek (Missionsbau): globale Kräfteübersichten mit Baumstruktur.
import { api, type Me, type Orbat, type OrbatNode } from "./api";
import { langSelect, t, wireLangSelect } from "./i18n";
import { a11yModal, confirmDialog, toast, toastError } from "./notify";
import { icon } from "./icons";
import { esc } from "./esc";
import { iconSrc, symbolFigure } from "./sidc/symbol";

/** Anzeigegröße: Bildpixel von milsymbol (size 28) auf die Zeilenhöhe. */
const SYMBOL_SCALE = 0.72;

/**
 * Symbol in einem festen Feld, am Rahmen zentriert und für alle Einheiten im selben Maßstab,
 * damit Führungsstab oder Größenpunkte den Rahmen nicht verkleinern oder verschieben.
 */
function symbolSlot(sidc: string): string {
  const fig = sidc ? symbolFigure(sidc) : null;
  if (!fig) return `<span class="orb-sym"><img src="${sidc ? iconSrc(sidc) : ""}" alt="" data-hide-on-error /></span>`;
  const k = SYMBOL_SCALE;
  return `<span class="orb-sym"><img src="${fig.src}" alt="" class="is-placed"
    style="width:${(fig.width * k).toFixed(1)}px;height:${(fig.height * k).toFixed(1)}px;left:calc(50% - ${(fig.cx * k).toFixed(1)}px);top:calc(50% - ${(fig.cy * k).toFixed(1)}px)" /></span>`;
}
import { creationChoice, navAdmin, sidebar, themeSwitch, wireSidebar, wireThemeSwitch } from "./ui";
import { action, explorerLeafLabel, rowActions } from "./explorerActions";
import { openSettings } from "./settings";

const AFFIL = ["friend", "hostile", "neutral", "unknown"] as const;
const OPEN_KEY = "sidc_orbat_open";
/** Suchbegriff je ORBAT, bleibt über Neuaufbauten nach Änderungen erhalten. */
const searchState = { id: "", query: "" };

function openSet(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
function saveOpen(s: Set<string>): void {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify([...s]));
  } catch {
    /* ignore */
  }
}

export async function renderOrbatLibrary(app: HTMLElement, me: Me, selectedId?: string): Promise<void> {
  // Kam die Navigation aus der ORBAT-Liste, landet der Fokus nach dem Neuaufbau wieder dort.
  const fromExplorer = !!document.activeElement?.closest(".orbat-explorer");
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("orbat", { ...navAdmin(me), username: me.display_name || me.username, isMissionBuilder: true })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("nav.orbat")}</strong>
      <span class="grow"></span>
      ${themeSwitch()}
      ${langSelect()}
      <button class="icon-btn" id="settingsBtn" title="${t("settings.open")}" aria-label="${t("settings.open")}">${icon("settings")}</button>
      <span class="muted">${esc(me.display_name || me.username)} (${esc(me.role)})</span>
    </div>
    <main class="plan-workspace orbat-workspace" aria-labelledby="orbatTitle">
      <header class="plan-workspace-heading">
        <h1 id="orbatTitle">${t("nav.orbat")}</h1>
        <div class="proj-list-actions">
          <button type="button" id="o-import" title="${t("tip.orb.import")}">${icon("upload", 16)} ${t("orbat.import")}</button>
          <input id="o-import-file" type="file" accept=".json,application/json" hidden />
          <button type="button" class="primary" id="o-new" aria-haspopup="dialog" aria-controls="o-dialog">${icon("plus", 16)} ${t("orbat.newTitle")}</button>
        </div>
      </header>
      <div class="proj-load-state" id="o-load-state">
        <p class="plan-workspace-notice muted" role="status">${t("common.loading")}</p>
        <p class="plan-workspace-notice error" role="alert" hidden>${t("orbat.listLoadFailed")}</p>
        <button type="button" hidden>${t("plans.wizardRetry")}</button>
      </div>
      <div class="orbat-layout" id="o-layout" hidden>
        <nav class="plan-tree workspace-explorer orbat-explorer" id="o-list" aria-label="${t("orbat.listLabel")}"></nav>
        <section class="orbat-main" id="o-detail" aria-label="${t("orbat.detailLabel")}"></section>
      </div>
      <dialog class="plan-create" id="o-dialog" aria-labelledby="o-dialog-title">
        <form class="plan-create-form" id="o-form">
          <header class="plan-create-head"><h2 id="o-dialog-title">${t("orbat.newTitle")}</h2>
            <button type="button" class="icon-btn" data-o-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
          </header>
          <div class="plan-create-body project-create-fields">
            <div class="field"><label for="o-name">${t("common.name")}</label>
              <input id="o-name" maxlength="120" placeholder="${t("orbat.namePlaceholder")}" autocomplete="off" autofocus aria-required="true" aria-describedby="o-msg" /></div>
            <fieldset class="plan-create-options">
              <legend>${t("orbat.side")}</legend>
              <div class="plan-create-list">${AFFIL.map((a, i) => creationChoice("affiliation", a, t("orbat.aff." + a), i === 0)).join("")}</div>
            </fieldset>
            <p class="create-msg" id="o-msg" role="status"></p>
          </div>
          <footer class="plan-create-foot">
            <button type="button" data-o-close>${t("common.cancel")}</button>
            <button class="primary" type="submit" id="o-go">${icon("plus", 14)} ${t("common.create")}</button>
          </footer>
        </form>
      </dialog>
    </main>
    </div>
   </div>`;
  wireLangSelect(app);
  wireThemeSwitch(app);
  wireSidebar(app);
  app.querySelector("#settingsBtn")!.addEventListener("click", openSettings);

  const $ = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  const layout = $("#o-layout");
  const listHost = $("#o-list");
  const detailHost = $("#o-detail");
  const loadState = $("#o-load-state");
  const [loading, loadError] = loadState.querySelectorAll<HTMLElement>("p");
  const retry = loadState.querySelector("button")!;

  const showDetail = async (id: string) => {
    detailHost.innerHTML = `<p class="plan-workspace-notice muted" role="status">${t("common.loading")}</p>`;
    try {
      const detail = await api.orbat(id);
      if (detailHost.isConnected) renderDetail(detailHost, detail, load);
    } catch {
      if (!detailHost.isConnected) return;
      detailHost.innerHTML = `<div class="proj-load-state">
        <p class="plan-workspace-notice error" role="alert">${t("orbat.detailLoadFailed")}</p>
        <button type="button">${t("plans.wizardRetry")}</button></div>`;
      detailHost.querySelector("button")!.addEventListener("click", () => void showDetail(id));
    }
  };

  const load = async () => {
    const returnFocus = document.activeElement === retry;
    retry.disabled = true;
    let list: Orbat[];
    try {
      list = await api.orbats();
    } catch {
      if (!layout.isConnected) return;
      loading.hidden = true;
      loadError.hidden = false;
      retry.hidden = false;
      retry.disabled = false;
      if (returnFocus) retry.focus();
      return;
    }
    if (!layout.isConnected) return;
    loadState.hidden = true;
    layout.hidden = false;
    const sel = selectedId && list.some((o) => o.id === selectedId) ? selectedId : list[0]?.id;
    listHost.replaceChildren();
    if (!list.length) listHost.innerHTML = `<div class="tree-empty">${t("orbat.none")}</div>`;
    for (const o of list) {
      const row = document.createElement("div");
      row.className = "tree-row tree-leaf" + (o.id === sel ? " selected" : "");
      row.innerHTML = explorerLeafLabel(`#/orbat/${o.id}`, o.name, "groups",
        `<span class="tree-map">${t("orbat.aff." + o.affiliation)}</span>`);
      if (o.id === sel) row.querySelector("a")!.setAttribute("aria-current", "page");
      listHost.append(row);
    }
    layout.classList.toggle("is-empty", !sel);
    if (fromExplorer || returnFocus) listHost.querySelector<HTMLElement>('[aria-current="page"], a')?.focus();
    if (sel) await showDetail(sel);
    else detailHost.replaceChildren();
  };
  retry.addEventListener("click", () => {
    loading.hidden = false;
    loadError.hidden = true;
    retry.hidden = true;
    void load();
  });

  // Neuer ORBAT
  const dialog = $<HTMLDialogElement>("#o-dialog");
  const form = $<HTMLFormElement>("#o-form");
  const nameInput = $<HTMLInputElement>("#o-name");
  const msg = $("#o-msg");
  const submit = $<HTMLButtonElement>("#o-go");
  const newButton = $<HTMLButtonElement>("#o-new");
  const closeButtons = form.querySelectorAll<HTMLButtonElement>("[data-o-close]");
  const setInvalid = (text: string) => {
    msg.textContent = text;
    nameInput.classList.toggle("invalid", !!text);
    if (text) nameInput.setAttribute("aria-invalid", "true");
    else nameInput.removeAttribute("aria-invalid");
  };
  newButton.addEventListener("click", () => {
    form.reset();
    setInvalid("");
    dialog.showModal();
  });
  closeButtons.forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (e) => { if (submit.disabled) e.preventDefault(); });
  dialog.addEventListener("close", () => { if (newButton.isConnected) newButton.focus(); });
  nameInput.addEventListener("input", () => { if (nameInput.hasAttribute("aria-invalid")) setInvalid(""); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    const name = nameInput.value.trim();
    if (!name) {
      setInvalid(t("orbat.needName"));
      nameInput.focus();
      return;
    }
    setInvalid("");
    submit.disabled = true;
    closeButtons.forEach((b) => (b.disabled = true));
    try {
      const o = await api.createOrbat({ name, affiliation: new FormData(form).get("affiliation")?.toString() || "friend" });
      dialog.close();
      location.hash = `#/orbat/${o.id}`;
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      submit.disabled = false;
      closeButtons.forEach((b) => (b.disabled = false));
    }
  });

  // Import
  const pick = $<HTMLInputElement>("#o-import-file");
  const importButton = $<HTMLButtonElement>("#o-import");
  importButton.addEventListener("click", () => pick.click());
  pick.addEventListener("change", async () => {
    const f = pick.files?.[0];
    pick.value = "";
    if (!f) return;
    importButton.disabled = true;
    try {
      let data: unknown;
      try {
        data = JSON.parse(await f.text());
      } catch {
        throw new Error(t("orbat.importInvalid"));
      }
      const o = await api.importOrbat(data);
      toast(`${t("orbat.imported")}: ${o.name}`, { kind: "success" });
      location.hash = `#/orbat/${o.id}`;
    } catch (e) {
      toastError(e);
    } finally {
      importButton.disabled = false;
    }
  });

  await load();
}

function downloadJson(name: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80) || "orbat"}.orbat.json`;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** onChanged: Kopfdaten (Name, Seite) oder Bestand geändert – Liste und Detail neu laden. */
function renderDetail(host: HTMLElement, o: Orbat, onChanged: () => Promise<void>): void {
  const canEdit = o.level === "editor";
  const open = openSet();
  const nodes = o.nodes ?? [];
  const byParent = new Map<string, OrbatNode[]>();
  for (const n of nodes) {
    const k = n.parent_id ?? "";
    (byParent.get(k) ?? byParent.set(k, []).get(k)!).push(n);
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.ordering - b.ordering);

  // Summe der Ist-Stärke aller Nachfahren eines Knotens (für die "+N"-Anzeige)
  const descSum = (id: string): number =>
    (byParent.get(id) ?? []).reduce((a, n) => a + (n.qty_current ?? 0) + descSum(n.id), 0);

  /** Detail neu laden; danach den Fokus auf die Aktionen von focusId (bzw. den Baum) setzen. */
  const reload = async (focusId?: string | null) => {
    const fresh = await api.orbat(o.id).catch(() => null);
    if (!fresh || !host.isConnected) return;
    renderDetail(host, fresh, onChanged);
    focusNode(host, focusId);
  };
  const fail = (e: unknown) => toastError(e);

  const statusPill = (s: string) =>
    `<span class="st-pill st-${s}">${t("orbat.status." + s)}</span>`;
  const relSummary = (n: OrbatNode) => {
    if (!n.rel_visible) return `<span class="muted">${t("orbat.rel.notVisible")}</span>`;
    const parts = [n.rel_show_type ? t("orbat.rel.type") : t("orbat.rel.exists")];
    if ((n.rel_strength ?? -1) >= 0) parts.push(`~${n.rel_strength}%`);
    return `<span class="rel-sum">${parts.join(" · ")}</span>`;
  };

  // Suche: Treffer samt ihren Vorfahren zeigen, dabei alles aufgeklappt.
  const query = searchState.id === o.id ? searchState.query : "";
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const visibleIds = (q: string): Set<string> | null => {
    const needle = q.trim().toLocaleLowerCase();
    if (!needle) return null;
    const ids = new Set<string>();
    for (const n of nodes) {
      if (!n.name.toLocaleLowerCase().includes(needle)) continue;
      for (let x: OrbatNode | undefined = n; x && !ids.has(x.id); x = x.parent_id ? byId.get(x.parent_id) : undefined) ids.add(x.id);
    }
    return ids;
  };

  const nodeHtml = (n: OrbatNode, depth: number, visible: Set<string> | null): string => {
    if (visible && !visible.has(n.id)) return "";
    const kids = byParent.get(n.id) ?? [];
    const isOpen = visible ? kids.some((k) => visible.has(k.id)) : open.has(n.id);
    return `
      <div class="orb-node" data-n="${esc(n.id)}" draggable="${canEdit}" style="--orb-depth:${depth}">
        <div class="orb-row">
          ${kids.length
            ? `<button type="button" class="orb-tw" data-tw="${n.id}" aria-expanded="${isOpen}"
                 aria-label="${t(isOpen ? "common.collapse" : "common.expand")}: ${esc(n.name)}" title="${t(isOpen ? "common.collapse" : "common.expand")}"
                 ${visible ? "disabled" : ""}>${icon(isOpen ? "chevronDown" : "chevron", 14)}</button>`
            : `<span class="orb-tw"></span>`}
          ${symbolSlot(n.sidc)}
          <span class="orb-main">
            <span class="orb-name" title="${esc(n.name)}">${esc(n.name)}</span>
            <span class="orb-facts">
              <span class="orb-qty" title="${t("orbat.qtyCurrent")} / ${t("orbat.maxStrength")}${kids.length ? ` (+ ${t("orbat.subUnits")})` : ""}">${n.qty_current ?? "?"}/${n.qty_planned ?? "?"}${kids.length ? ` <span class="orb-sub-sum">+${descSum(n.id)}</span>` : ""}</span>
              ${statusPill(n.status)}
              <span class="orb-rel" title="${t("tip.orb.rel")}">${relSummary(n)}</span>
            </span>
          </span>
        </div>
      </div>
      ${isOpen ? kids.map((k) => nodeHtml(k, depth + 1, visible)).join("") : ""}`;
  };

  const roots = byParent.get("") ?? [];
  // Gesamtstärke = Ist/Soll ALLER Einheiten (jeder Knoten zählt).
  const sumCur = nodes.reduce((a, n) => a + (n.qty_current ?? 0), 0);
  const sumMax = nodes.reduce((a, n) => a + (n.qty_planned ?? 0), 0);
  host.innerHTML = `
    <header class="orb-head">
      <div class="orb-head-text">
        <h2 class="orb-title">${esc(o.name)}</h2>
        <p class="orb-meta">
          <span>${t("orbat.side")}: <strong>${t("orbat.aff." + o.affiliation)}</strong></span>
          <span title="${t("orbat.qtyCurrent")} / ${t("orbat.maxStrength")}">${t("orbat.totalStrength")}: <strong>${sumCur} / ${sumMax}</strong></span>
        </p>
      </div>
      <div class="orb-head-actions">
        ${canEdit ? `<button type="button" data-edit-head aria-haspopup="dialog">${icon("edit", 16)} ${t("orbat.editHead")}</button>` : ""}
      </div>
    </header>
    ${o.notes?.trim() ? `<p class="orb-notes-text">${esc(o.notes)}</p>` : ""}
    <div class="orb-toolbar">
      <input type="search" class="orb-search" placeholder="${t("orbat.searchPh")}" aria-label="${t("orbat.search")}" value="${esc(query)}" />
      <span class="orb-search-count muted" role="status"></span>
      <span class="orb-toolbar-group">
        <button type="button" class="icon-btn" data-expand-all title="${t("orbat.expandAll")}" aria-label="${t("orbat.expandAll")}">${icon("chevronDown", 16)}</button>
        <button type="button" class="icon-btn" data-collapse-all title="${t("orbat.collapseAll")}" aria-label="${t("orbat.collapseAll")}">${icon("chevron", 16)}</button>
      </span>
      ${canEdit ? `<button type="button" id="orb-add-root">${icon("plus", 14)} ${t("orbat.addRoot")}</button>` : ""}
    </div>
    <div class="orb-tree" data-drop-root aria-label="${t("orbat.unitsLabel")}"></div>`;

  // Kopf: Bearbeiten im Dialog, übrige Aktionen im Drei-Punkte-Menü
  const headActions = host.querySelector<HTMLElement>(".orb-head-actions")!;
  rowActions(headActions, o.name,
    action(t("orbat.export"), "download", "data-export") +
    (o.is_owner ? action(t("plans.shares"), "users", "data-acl") + action(t("orbat.deleteOrbat"), "trash", "data-delo", true) : ""));
  host.querySelector<HTMLButtonElement>("[data-edit-head]")?.addEventListener("click", (e) =>
    editHead(o, e.currentTarget as HTMLButtonElement, onChanged));
  host.querySelector("[data-delo]")?.addEventListener("click", async () => {
    if (!(await confirmDialog(t("orbat.confirmDelete"), { danger: true, trash: true, okLabel: t("common.delete") }))) return;
    try {
      await api.deleteOrbat(o.id);
    } catch (e) {
      fail(e);
      return;
    }
    toast(t("orbat.deleted").replace("{name}", () => o.name), { kind: "success" });
    if (location.hash === "#/orbat") void onChanged();
    else location.hash = "#/orbat";
  });
  host.querySelector("[data-export]")?.addEventListener("click", async () => {
    try {
      downloadJson(o.name, await api.exportOrbat(o.id));
    } catch (e) {
      fail(e);
    }
  });
  host.querySelector("[data-acl]")?.addEventListener("click", () => openOrbatAcl(o.id));

  // Baum: wird bei Auf-/Zuklappen und Suche allein neu aufgebaut, der übrige Detailbereich bleibt.
  const tree = host.querySelector<HTMLElement>(".orb-tree")!;
  const search = host.querySelector<HTMLInputElement>(".orb-search")!;
  const searchCount = host.querySelector<HTMLElement>(".orb-search-count")!;

  const paintTree = (focusToggle?: string) => {
    const visible = visibleIds(search.value);
    tree.innerHTML = roots.map((r) => nodeHtml(r, 0, visible)).join("") ||
      `<p class="muted orb-tree-empty">${visible ? t("orbat.noMatch") : canEdit ? t("orbat.noNodes") : t("orbat.noNodesRead")}</p>`;
    searchCount.textContent = visible
      ? t("orbat.matches").replace("{n}", String(nodes.filter((n) => visible.has(n.id) && n.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())).length))
      : "";
    wireTree();
    if (focusToggle) tree.querySelector<HTMLElement>(`[data-tw="${focusToggle}"]`)?.focus();
  };

  const wireTree = () => {
    tree.querySelectorAll<HTMLButtonElement>("[data-tw]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.tw!;
        open.has(id) ? open.delete(id) : open.add(id);
        saveOpen(open);
        paintTree(id);
      }),
    );
    if (!canEdit) return;
    tree.querySelectorAll<HTMLElement>(".orb-node").forEach((el) => {
      const id = el.dataset.n!;
      const n = byId.get(id)!;
      rowActions(el.querySelector<HTMLElement>(".orb-row")!, n.name,
        action(t("orbat.addChild"), "plus", "data-add") +
        action(t("orbat.editNode"), "edit", "data-edit") +
        action(t("orbat.cloneShort"), "clone", "data-clone") +
        action(t("common.delete"), "trash", "data-del", true));
      el.querySelector("[data-add]")!.addEventListener("click", () => {
        open.add(id);
        saveOpen(open);
        editNode(o.id, null, id, () => void reload(id));
      });
      el.querySelector("[data-edit]")!.addEventListener("click", () => editNode(o.id, n, undefined, () => void reload(id)));
      el.querySelector("[data-clone]")!.addEventListener("click", async () => {
        try {
          await api.cloneNode(o.id, id);
        } catch (e) {
          fail(e);
          return;
        }
        void reload(id);
      });
      el.querySelector("[data-del]")!.addEventListener("click", async () => {
        if (!(await confirmDialog(t("orbat.confirmDeleteNode"), { danger: true, trash: true, okLabel: t("common.delete") }))) return;
        try {
          await api.deleteNode(o.id, id);
        } catch (e) {
          fail(e);
          return;
        }
        void reload(n.parent_id);
      });
      wireDrag(el);
    });
  };

  search.addEventListener("input", () => {
    searchState.id = o.id;
    searchState.query = search.value;
    paintTree();
  });
  host.querySelector("[data-expand-all]")!.addEventListener("click", () => {
    for (const n of nodes) if (byParent.has(n.id)) open.add(n.id);
    saveOpen(open);
    paintTree();
  });
  host.querySelector("[data-collapse-all]")!.addEventListener("click", () => {
    for (const n of nodes) open.delete(n.id);
    saveOpen(open);
    paintTree();
  });
  host.querySelector("#orb-add-root")?.addEventListener("click", () => editNode(o.id, null, null, () => void reload()));

  // Drag & Drop zum Umhängen bzw. Umsortieren innerhalb einer Gruppe.
  // Ziehen auf die obere/untere Kante eines Knotens sortiert ihn als Geschwister
  // davor/danach ein; Ziehen auf die Mitte hängt ihn als Kind darunter.
  const reorderTo = async (srcId: string, newParentId: string | null, targetId: string, before: boolean) => {
    const key = newParentId ?? "";
    const siblingIds = (byParent.get(key) ?? []).map((n) => n.id).filter((id) => id !== srcId);
    const idx = siblingIds.indexOf(targetId);
    siblingIds.splice(before ? idx : idx + 1, 0, srcId);
    await Promise.all(
      siblingIds.map((id, i) => {
        const orig = nodes.find((x) => x.id === id)!;
        const body: Record<string, unknown> = {};
        if (orig.ordering !== i) body.ordering = i;
        if (id === srcId && orig.parent_id !== newParentId) body.parent_id = newParentId;
        return Object.keys(body).length ? api.patchNode(o.id, id, body).catch(fail) : Promise.resolve();
      }),
    );
    void reload(srcId);
  };
  const wireDrag = (el: HTMLElement) => {
    el.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      e.dataTransfer?.setData("text/plain", el.dataset.n!);
    });
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      const row = el.querySelector(".orb-row") as HTMLElement;
      const r = (row ?? el).getBoundingClientRect();
      const frac = ((e as DragEvent).clientY - r.top) / r.height;
      el.classList.remove("drop-hi", "drop-before", "drop-after");
      el.classList.add(frac < 0.3 ? "drop-before" : frac > 0.7 ? "drop-after" : "drop-hi");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop-hi", "drop-before", "drop-after"));
    el.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const before = el.classList.contains("drop-before");
      const after = el.classList.contains("drop-after");
      el.classList.remove("drop-hi", "drop-before", "drop-after");
      const src = e.dataTransfer?.getData("text/plain");
      const tgtId = el.dataset.n!;
      if (!src || src === tgtId) return;
      if (before || after) {
        const tgt = nodes.find((n) => n.id === tgtId);
        await reorderTo(src, tgt?.parent_id ?? null, tgtId, before);
      } else {
        await api.patchNode(o.id, src, { parent_id: tgtId }).catch(fail);
        open.add(tgtId);
        saveOpen(open);
        void reload(src);
      }
    });
  };
  if (canEdit) {
    tree.addEventListener("dragover", (e) => e.preventDefault());
    tree.addEventListener("drop", async (e) => {
      if ((e.target as HTMLElement).closest(".orb-node")) return;
      e.preventDefault();
      const src = e.dataTransfer?.getData("text/plain");
      if (src) {
        await api.patchNode(o.id, src, { parent_id: null }).catch(fail);
        void reload(src);
      }
    });
  }
  paintTree();
}

/** Nach dem Neuaufbau: Aktionen der Einheit fokussieren (sichtbar gemacht), sonst den Baum. */
function focusNode(host: HTMLElement, id?: string | null): void {
  if (!id) return;
  const row = host.querySelector<HTMLElement>(`.orb-node[data-n="${CSS.escape(id)}"]`);
  const target = row?.querySelector<HTMLElement>(".tree-more") ?? row?.querySelector<HTMLElement>("[data-tw]");
  if (target) {
    target.focus({ preventScroll: true });
    row!.scrollIntoView({ block: "nearest" });
  }
}

/** Name, Seite und Notizen eines ORBAT im Dialog bearbeiten. */
function editHead(o: Orbat, opener: HTMLButtonElement, onChanged: () => Promise<void>): void {
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create";
  dialog.setAttribute("aria-labelledby", "oh-title");
  dialog.innerHTML = `<form class="plan-create-form">
      <header class="plan-create-head"><h2 id="oh-title">${t("orbat.editHead")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body project-create-fields">
        <div class="field"><label for="oh-name">${t("common.name")}</label>
          <input id="oh-name" maxlength="120" autocomplete="off" aria-required="true" aria-describedby="oh-msg" /></div>
        <fieldset class="plan-create-options" aria-describedby="oh-side-hint">
          <legend>${t("orbat.side")}</legend>
          <div class="plan-create-list">${AFFIL.map((a) => creationChoice("affiliation", a, t("orbat.aff." + a), a === o.affiliation)).join("")}</div>
        </fieldset>
        <p class="muted orb-side-hint" id="oh-side-hint">${t("orbat.sideHint")}</p>
        <div class="field"><label for="oh-notes">${t("orbat.notes")}</label>
          <textarea id="oh-notes" rows="4"></textarea></div>
        <p class="create-msg" id="oh-msg" role="status"></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${t("common.cancel")}</button>
        <button class="primary" type="submit" data-save>${t("common.save")}</button>
      </footer>
    </form>`;
  // Im Arbeitsbereich einhängen, damit der Dialog dessen Palette erbt.
  (opener.closest(".workspace-shell") ?? document.body).append(dialog);
  const form = dialog.querySelector("form")!;
  const name = dialog.querySelector<HTMLInputElement>("#oh-name")!;
  const notes = dialog.querySelector<HTMLTextAreaElement>("#oh-notes")!;
  const msg = dialog.querySelector<HTMLElement>("#oh-msg")!;
  const save = dialog.querySelector<HTMLButtonElement>("[data-save]")!;
  const closers = dialog.querySelectorAll<HTMLButtonElement>("[data-close]");
  name.value = o.name;
  notes.value = o.notes ?? "";
  let saved = false;
  closers.forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (e) => { if (save.disabled) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (saved) void onChanged().then(() => document.querySelector<HTMLElement>("[data-edit-head]")?.focus());
    else if (opener.isConnected) opener.focus();
  });
  name.addEventListener("input", () => {
    if (!name.hasAttribute("aria-invalid")) return;
    name.removeAttribute("aria-invalid");
    name.classList.remove("invalid");
    msg.textContent = "";
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    const value = name.value.trim();
    if (!value) {
      msg.textContent = t("orbat.needName");
      name.classList.add("invalid");
      name.setAttribute("aria-invalid", "true");
      name.focus();
      return;
    }
    save.disabled = true;
    closers.forEach((b) => (b.disabled = true));
    try {
      await api.patchOrbat(o.id, {
        name: value,
        affiliation: new FormData(form).get("affiliation")?.toString() || o.affiliation,
        notes: notes.value,
      });
      saved = true;
      toast(t("orbat.saved"), { kind: "success" });
      dialog.close();
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      save.disabled = false;
      closers.forEach((b) => (b.disabled = false));
    }
  });
  dialog.showModal();
  name.focus();
}

function editNode(
  orbatId: string,
  existing: OrbatNode | null,
  parentId: string | null | undefined,
  onDone: () => void,
): void {
  const isNew = !existing;
  const n: Partial<OrbatNode> = existing
    ? { ...existing }
    : { name: "Einheit", sidc: "", qty_planned: 1, qty_current: 1, status: "active", rel_strength: 50 };
  const back = document.createElement("div");
  back.className = "edit-modal";
  back.innerHTML = `<div class="card" style="width:min(30rem,96vw)">
    <div class="row"><h1 style="flex:1;margin:0">${isNew ? t("orbat.newNode") : t("orbat.editNode")}</h1>
      <button class="icon-btn" data-x title="${t("common.close")}">${icon("x")}</button></div>
    <label class="chk-lbl">${t("common.name")}<input data-f="name" value="${esc(n.name ?? "")}" /></label>
    <label class="chk-lbl">${t("marker.heading")}
      <span class="orb-sym-pick">
        <img data-sym-prev width="30" height="30" src="${n.sidc ? iconSrc(n.sidc) : ""}" data-hide-on-error/>
        <button type="button" data-sym-btn>${t("orbat.pickSymbol")}</button>
        <input data-sym-input placeholder="${t("orbat.sidcManual")}" title="${t("tip.area.sidcRaw")}" value="${n.sidc ?? ""}" size="22" />
      </span>
    </label>
    <div class="row">
      <label class="chk-lbl" style="flex:1">${t("orbat.maxStrength")}<input type="number" min="0" data-f="qty_planned" value="${n.qty_planned ?? 1}" /></label>
      <label class="chk-lbl" style="flex:1">${t("orbat.qtyCurrent")}<input type="number" min="0" data-f="qty_current" value="${n.qty_current ?? 1}" /></label>
    </div>
    <label class="chk-lbl">${t("orbat.statusLabel")}
      <select data-f="status">${["active", "damaged", "destroyed"].map((s) => `<option value="${s}" ${s === n.status ? "selected" : ""}>${t("orbat.status." + s)}</option>`).join("")}</select>
    </label>
    <hr style="border-color:var(--border)"/>
    <div class="orb-rel-edit">
      <label class="chk" title="${t("tip.orb.relVisible")}"><input type="checkbox" data-f="rel_visible" ${existing?.rel_visible ? "checked" : ""}/> ${t("orbat.relVisible")}</label>
      <label class="chk" title="${t("tip.orb.relType")}"><input type="checkbox" data-f="rel_show_type" ${existing?.rel_show_type ? "checked" : ""}/> ${t("orbat.relShowType")}</label>
      <label class="chk-lbl" title="${t("tip.orb.relStrength")}">${t("orbat.relStrength")}
        <input type="range" min="-5" max="100" step="5" data-f="rel_strength" value="${n.rel_strength ?? 50}" />
        <span data-relv>${(n.rel_strength ?? 50) < 0 ? t("orbat.rel.hidden") : (n.rel_strength ?? 50) + "%"}</span>
      </label>
    </div>
    <label class="chk-lbl">${t("orbat.notes")}<textarea data-f="notes" rows="2">${n.notes ?? ""}</textarea></label>
    <div class="row" style="margin-top:.6rem"><button class="primary" data-save style="flex:1">${t("common.save")}</button></div>
  </div>`;
  document.body.appendChild(back);
  a11yModal(back);
  const close = () => back.remove();
  back.addEventListener("mousedown", (e) => e.target === back && close());
  back.querySelector("[data-x]")!.addEventListener("click", close);
  let symSidc = n.sidc ?? "";
  const symInput = back.querySelector<HTMLInputElement>("[data-sym-input]")!;
  const symPrev = back.querySelector<HTMLImageElement>("[data-sym-prev]")!;
  const setSym = (s: string) => {
    symSidc = s;
    symInput.value = s;
    symPrev.src = s ? iconSrc(s) : "";
  };
  back.querySelector<HTMLButtonElement>("[data-sym-btn]")!.addEventListener("click", () => {
    void import("./sidc/builder").then(({ openMarkerBuilderModal }) =>
      openMarkerBuilderModal(symSidc, (s) => setSym(s)),
    );
  });
  symInput.addEventListener("change", () => setSym(symInput.value.trim()));
  const rel = back.querySelector<HTMLInputElement>('[data-f="rel_strength"]')!;
  const relv = back.querySelector<HTMLSpanElement>("[data-relv]")!;
  rel.addEventListener("input", () => {
    relv.textContent = Number(rel.value) < 0 ? t("orbat.rel.hidden") : rel.value + "%";
  });
  back.querySelector("[data-save]")!.addEventListener("click", async () => {
    const g = <T extends HTMLElement>(s: string) => back.querySelector<T>(`[data-f="${s}"]`)!;
    const body: Record<string, unknown> = {
      name: (g("name") as HTMLInputElement).value.trim() || "Einheit",
      sidc: symSidc,
      qty_planned: Number((g("qty_planned") as HTMLInputElement).value) || 0,
      qty_current: Number((g("qty_current") as HTMLInputElement).value) || 0,
      status: (g("status") as HTMLSelectElement).value,
      notes: (g("notes") as HTMLTextAreaElement).value,
      rel_visible: (g("rel_visible") as HTMLInputElement).checked,
      rel_show_type: (g("rel_show_type") as HTMLInputElement).checked,
      rel_strength: Number(rel.value),
    };
    try {
      if (isNew) await api.createNode(orbatId, { ...body, parent_id: parentId ?? null });
      else await api.patchNode(orbatId, existing!.id, body);
      close();
      onDone();
    } catch (e) {
      toastError(e);
    }
  });
}

function openOrbatAcl(orbatId: string): void {
  void api.orbatAcl(orbatId).then(({ entries, candidates }) => {
    const back = document.createElement("div");
    back.className = "edit-modal";
    let rows: any[] = entries.map((e) => ({ ...e }));
    const draw = () => {
      back.innerHTML = `<div class="card" style="width:min(38rem,96vw)">
        <div class="row"><h1 style="flex:1;margin:0">${t("orbat.aclTitle")}</h1><button class="icon-btn" data-x title="${t("common.close")}">${icon("x")}</button></div>
        <table class="acl-tbl"><thead><tr><th>${t("acl.who")}</th><th>${t("acl.role")}</th><th>${t("orbat.canPlace")}</th><th>${t("orbat.canMove")}</th><th></th></tr></thead><tbody>
        ${rows
          .map((r, i) => {
            const name = candidates.find((c: any) => c.subject_type === r.subject_type && c.subject_id === r.subject_id)?.name ?? r.subject_id.slice(0, 8);
            return `<tr>
              <td>${esc(name)}</td>
              <td><select data-i="${i}" data-f="level" title="${t("tip.orb.aclLevel")}" aria-label="${t("acl.role")}"><option value="viewer" ${r.level === "viewer" ? "selected" : ""}>${t("acl.role.viewer")}</option><option value="editor" ${r.level === "editor" ? "selected" : ""}>${t("acl.role.editor")}</option></select></td>
              <td><input type="checkbox" data-i="${i}" data-f="can_place" title="${t("tip.orb.canPlace")}" aria-label="${t("tip.orb.canPlace")}" ${r.can_place ? "checked" : ""}/></td>
              <td><input type="checkbox" data-i="${i}" data-f="can_move" title="${t("tip.orb.canMove")}" aria-label="${t("tip.orb.canMove")}" ${r.can_move ? "checked" : ""}/></td>
              <td><button class="icon-btn" data-del="${i}" title="${t("common.delete")}">${icon("x", 14)}</button></td>
            </tr>`;
          })
          .join("")}
        </tbody></table>
        <div class="row" style="margin-top:.5rem"><select data-add title="${t("tip.acl.add")}" aria-label="${t("acl.addSubject")}"><option value="">${t("acl.addSubject")}</option>
          ${candidates.filter((c: any) => !rows.some((r) => r.subject_type === c.subject_type && r.subject_id === c.subject_id)).map((c: any) => `<option value="${esc(c.subject_type)}:${esc(c.subject_id)}">${esc(c.name)}</option>`).join("")}
        </select></div>
        <p class="muted">${t("orbat.aclHint")}</p>
        <div class="row" style="margin-top:.6rem"><button class="primary" data-save style="flex:1">${t("common.save")}</button></div>
      </div>`;
      back.querySelector("[data-x]")!.addEventListener("click", () => back.remove());
      back.querySelectorAll<HTMLElement>("[data-f]").forEach((el) =>
        el.addEventListener("change", () => {
          const i = Number(el.dataset.i);
          const f = el.dataset.f!;
          if (f === "level") rows[i].level = (el as HTMLSelectElement).value;
          else rows[i][f] = (el as HTMLInputElement).checked;
          draw();
        }),
      );
      back.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) =>
        b.addEventListener("click", () => {
          rows.splice(Number(b.dataset.del), 1);
          draw();
        }),
      );
      back.querySelector<HTMLSelectElement>("[data-add]")!.addEventListener("change", (e) => {
        const v = (e.target as HTMLSelectElement).value;
        if (!v) return;
        const [ty, id] = v.split(":");
        rows.push({ subject_type: ty, subject_id: id, level: "viewer", can_place: true, can_move: true });
        draw();
      });
      back.querySelector("[data-save]")!.addEventListener("click", async () => {
        try {
          await api.putOrbatAcl(orbatId, rows);
          back.remove();
        } catch (e) {
          toastError(e);
        }
      });
    };
    document.body.appendChild(back);
    a11yModal(back, t("orbat.aclTitle"));
    back.addEventListener("mousedown", (e) => e.target === back && back.remove());
    draw();
  });
}
