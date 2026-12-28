// ORBAT-Bibliothek (Missionsbau): globale Kräfteübersichten mit Baumstruktur.
import { api, type Me, type Orbat, type OrbatNode } from "./api";
import { t } from "./i18n";
import { confirmDialog, toast, toastError } from "./notify";
import { icon } from "./icons";
import { esc } from "./esc";
import { iconSrc, symbolFigure } from "./sidc/symbol";

/** Einheitenname, der nur an Leerzeichen umbricht – Bezeichner wie „A/2-506IR“ bleiben ganz. */
function nameWords(name: string): string {
  return name.split(/\s+/).filter(Boolean).map((w) => `<span class="orb-word">${esc(w)}</span>`).join(" ");
}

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
import { creationChoice, navAdmin, sidebar, wireSidebar, userMenu } from "./ui";
import { action, explorerFolderLabel, explorerLeafLabel, rowActions, syncExplorerFolderToggle } from "./explorerActions";

const AFFIL = ["friend", "hostile", "neutral", "unknown", "assumed", "suspect", "pending"] as const;
const ROOT_OPEN_KEY = "sidc_orbat_root_open";
/** Suchbegriff je ORBAT, bleibt über Neuaufbauten nach Änderungen erhalten. */
const searchState = { id: "", query: "" };
/**
 * Aufgeklappte Einheiten nur für den gerade bearbeiteten ORBAT: Beim Auswählen oder Öffnen
 * startet der Baum zugeklappt, Neuaufbauten nach Änderungen behalten den Zustand.
 */
const openState = { id: "", ids: new Set<string>() };
try {
  localStorage.removeItem("sidc_orbat_open"); // früher dauerhaft gespeichert
} catch {
  /* ignore */
}

export async function renderOrbatLibrary(app: HTMLElement, me: Me, selectedId?: string): Promise<void> {
  openState.id = ""; // neue Auswahl bzw. neuer Seitenaufruf: Baum zugeklappt
  // Kam die Navigation aus der ORBAT-Liste, landet der Fokus nach dem Neuaufbau wieder dort.
  const fromExplorer = !!document.activeElement?.closest(".orbat-explorer");
  app.innerHTML = `
   <div class="shell workspace-shell">
    ${sidebar("orbat", { ...navAdmin(me), username: me.display_name || me.username })}
    <div class="shell-main">
    <div class="topbar">
      <strong>${t("nav.orbat")}</strong>
      <span class="grow"></span>
      ${userMenu(me)}
    </div>
    <main class="plan-workspace orbat-workspace" aria-labelledby="orbatTitle">
      <header class="plan-workspace-heading">
        <h1 id="orbatTitle">${t("common.overview")}</h1>
        <div class="proj-list-actions">
          ${me.is_manager ? `<button type="button" id="o-import" title="${t("tip.orb.import")}">${icon("upload", 16)} ${t("orbat.import")}</button>` : ""}
          <input id="o-import-file" type="file" accept=".json,application/json" hidden />
          ${me.is_manager ? `<button type="button" class="primary" id="o-new" aria-haspopup="dialog" aria-controls="o-dialog">${icon("plus", 16)} ${t("orbat.newTitle")}</button>` : ""}
        </div>
      </header>
      <div class="proj-load-state" id="o-load-state">
        <p class="plan-workspace-notice muted" role="status" data-delayed-loading>${t("common.loading")}</p>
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
  wireSidebar(app);

  const $ = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  const layout = $("#o-layout");
  const listHost = $("#o-list");
  const detailHost = $("#o-detail");
  const loadState = $("#o-load-state");
  const [loading, loadError] = loadState.querySelectorAll<HTMLElement>("p");
  const retry = loadState.querySelector("button")!;

  const showDetail = async (id: string) => {
    detailHost.innerHTML = `<p class="plan-workspace-notice muted" role="status" data-delayed-loading>${t("common.loading")}</p>`;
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
    // Wie Pläne/Missionsbau: Wurzelzeile „Alle ORBATs“ (aufklappbar) mit den ORBATs darunter
    listHost.replaceChildren();
    const rootHead = document.createElement("div");
    rootHead.className = "tree-row tree-root";
    rootHead.innerHTML = explorerFolderLabel(t("orbat.root")) +
      `<span class="tree-count" title="${t("orbat.count")}">${list.length}</span>`;
    const kids = document.createElement("div");
    kids.className = "tree-kids";
    if (!list.length) kids.innerHTML = `<div class="tree-empty" style="--tree-depth:1">${t("orbat.none")}</div>`;
    for (const o of list) {
      const row = document.createElement("div");
      row.className = "tree-row tree-leaf" + (o.id === sel ? " selected" : "");
      row.style.setProperty("--tree-depth", "1");
      row.innerHTML = explorerLeafLabel(`#/orbat/${o.id}`, o.name, "groups",
        `<span class="tree-map">${t("orbat.aff." + o.affiliation)}</span>`);
      if (o.id === sel) row.querySelector("a")!.setAttribute("aria-current", "page");
      kids.append(row);
    }
    const toggle = rootHead.querySelector<HTMLButtonElement>(".tree-folder-toggle")!;
    const setRootOpen = (expanded: boolean) => {
      kids.hidden = !expanded;
      syncExplorerFolderToggle(toggle, expanded);
      try {
        localStorage.setItem(ROOT_OPEN_KEY, expanded ? "1" : "0");
      } catch {
        /* ignore */
      }
    };
    let rootOpen = true;
    try {
      rootOpen = localStorage.getItem(ROOT_OPEN_KEY) !== "0";
    } catch {
      /* ignore */
    }
    kids.hidden = !rootOpen;
    syncExplorerFolderToggle(toggle, rootOpen);
    rootHead.addEventListener("click", () => setRootOpen(kids.hidden));
    listHost.append(rootHead, kids);
    layout.classList.toggle("is-empty", !sel);
    if (fromExplorer || returnFocus) (listHost.querySelector<HTMLElement>('[aria-current="page"]') ?? listHost.querySelector<HTMLElement>("a"))?.focus();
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
  if (openState.id !== o.id) {
    openState.id = o.id;
    openState.ids = new Set();
  }
  const open = openState.ids;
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

  // Suche: Treffer mit ihren Vorfahren zeigen (dieser Pfad ist aufgeklappt);
  // unterhalb eines Treffers gilt der normale Auf-/Zuklapp-Zustand.
  const query = searchState.id === o.id ? searchState.query : "";
  const byId = new Map(nodes.map((n) => [n.id, n]));
  interface SearchView { path: Set<string>; matches: Set<string> }
  const searchView = (q: string): SearchView | null => {
    const needle = q.trim().toLocaleLowerCase();
    if (!needle) return null;
    const path = new Set<string>();
    const matches = new Set<string>();
    for (const n of nodes) {
      if (!n.name.toLocaleLowerCase().includes(needle)) continue;
      matches.add(n.id);
      for (let x = n.parent_id ? byId.get(n.parent_id) : undefined; x && !path.has(x.id); x = x.parent_id ? byId.get(x.parent_id) : undefined) path.add(x.id);
    }
    return { path, matches };
  };

  const nodeHtml = (n: OrbatNode, depth: number, view: SearchView | null, insideMatch = false): string => {
    const onPath = !!view && !insideMatch && view.path.has(n.id);
    const isMatch = !!view && !insideMatch && view.matches.has(n.id);
    if (view && !insideMatch && !onPath && !isMatch) return "";
    const kids = byParent.get(n.id) ?? [];
    const forced = onPath; // Pfad zu einem Treffer bleibt während der Suche offen
    const isOpen = forced || open.has(n.id);
    const label = t(isOpen ? "common.collapse" : "common.expand");
    return `
      <div class="orb-node${isMatch ? " is-match" : ""}" data-n="${esc(n.id)}" draggable="${canEdit}" style="--orb-depth:${depth}">
        <div class="orb-row">
          <span class="orb-lead">
            ${kids.length
              ? `<button type="button" class="orb-tw" data-tw="${n.id}" aria-expanded="${isOpen}"
                   aria-label="${label}: ${esc(n.name)}" title="${label}" ${forced ? "disabled" : ""}>${icon(isOpen ? "chevronDown" : "chevron", 14)}</button>`
              : `<span class="orb-tw"></span>`}
            ${symbolSlot(n.sidc)}
            <span class="orb-name" title="${esc(n.name)}">${nameWords(n.name)}</span>
          </span>
          <span class="orb-facts">
            <span class="orb-qty" title="${t("orbat.qtyCurrent")} / ${t("orbat.maxStrength")}${kids.length ? ` (+ ${t("orbat.subUnits")})` : ""}">${n.qty_current ?? "?"}/${n.qty_planned ?? "?"}${kids.length ? ` <span class="orb-sub-sum">+${descSum(n.id)}</span>` : ""}</span>
            <span class="orb-status">${statusPill(n.status)}</span>
            <span class="orb-rel" title="${t("tip.orb.rel")}">${relSummary(n)}</span>
          </span>
        </div>
      </div>
      ${isOpen ? kids.map((k) => nodeHtml(k, depth + 1, view, insideMatch || isMatch)).join("") : ""}`;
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
      </div>
    </header>
    ${o.notes?.trim() ? `<p class="orb-notes-text">${esc(o.notes)}</p>` : ""}
    <div class="orb-toolbar">
      <input type="search" class="orb-search" placeholder="${t("orbat.searchPh")}" aria-label="${t("orbat.search")}" value="${esc(query)}" />
      <span class="orb-search-count muted" role="status"></span>
      <span class="orb-toolbar-group">
        <button type="button" class="icon-btn orb-toggle-all" data-toggle-all aria-expanded="false">${icon("chevronDown", 16)}</button>
      </span>
      ${canEdit ? `<button type="button" id="orb-add-root">${icon("plus", 14)} ${t("orbat.addRoot")}</button>` : ""}
    </div>
    <div class="orb-tree" data-drop-root aria-label="${t("orbat.unitsLabel")}"></div>`;

  // Kopf: Bearbeiten im Dialog, übrige Aktionen im Drei-Punkte-Menü
  const headActions = host.querySelector<HTMLElement>(".orb-head-actions")!;
  rowActions(headActions, o.name,
    (canEdit ? action(t("orbat.editHead"), "edit", "data-edit-head") : "") +
    action(t("orbat.export"), "download", "data-export") +
    (o.is_owner ? action(t("plans.shares"), "users", "data-acl") + action(t("orbat.deleteOrbat"), "trash", "data-delo", true) : ""));
  host.querySelector<HTMLButtonElement>("[data-edit-head]")?.addEventListener("click", () =>
    editHead(o, headActions.querySelector<HTMLButtonElement>(".tree-more")!, onChanged));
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

  // Ein Schalter für alle: Pfeil nach unten = alles aufklappen, nach oben = alles zuklappen;
  // dreht sich beim Umschalten.
  const toggleAll = host.querySelector<HTMLButtonElement>("[data-toggle-all]")!;
  const parents = nodes.filter((n) => byParent.has(n.id));
  const allOpen = () => parents.length > 0 && parents.every((n) => open.has(n.id));
  const syncToggleAll = () => {
    const expanded = allOpen();
    const label = t(expanded ? "orbat.collapseAll" : "orbat.expandAll");
    toggleAll.setAttribute("aria-expanded", String(expanded));
    toggleAll.title = label;
    toggleAll.setAttribute("aria-label", label);
    toggleAll.disabled = parents.length === 0;
  };

  const paintTree = (focusToggle?: string) => {
    const view = searchView(search.value);
    tree.innerHTML = roots.map((r) => nodeHtml(r, 0, view)).join("") ||
      `<p class="muted orb-tree-empty">${view ? t("orbat.noMatch") : canEdit ? t("orbat.noNodes") : t("orbat.noNodesRead")}</p>`;
    searchCount.textContent = view ? t("orbat.matches").replace("{n}", String(view.matches.size)) : "";
    wireTree();
    syncToggleAll();
    if (focusToggle) tree.querySelector<HTMLElement>(`[data-tw="${focusToggle}"]`)?.focus();
  };

  const wireTree = () => {
    tree.querySelectorAll<HTMLButtonElement>("[data-tw]").forEach((b) =>
      b.addEventListener("click", () => {
        const id = b.dataset.tw!;
        open.has(id) ? open.delete(id) : open.add(id);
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
  toggleAll.addEventListener("click", () => {
    if (allOpen()) for (const n of nodes) open.delete(n.id);
    else for (const n of parents) open.add(n.id);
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
    if (saved) void onChanged().then(() => document.querySelector<HTMLElement>(".orb-head .tree-more")?.focus());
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

/** Modaler Dialog im Arbeitsbereich (übernimmt dessen Palette); gibt beim Schließen den Fokus zurück. */
function workspaceDialog(labelId: string, inner: string): { dialog: HTMLDialogElement; opener: HTMLElement | null } {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create";
  dialog.setAttribute("aria-labelledby", labelId);
  dialog.innerHTML = inner;
  (document.querySelector(".workspace-shell") ?? document.body).append(dialog);
  return { dialog, opener };
}

const STATUS = ["active", "damaged", "destroyed"] as const;

export function editNode(
  orbatId: string,
  existing: OrbatNode | null,
  parentId: string | null | undefined,
  onDone: () => void,
  extra?: { label: string; run: () => void },
): void {
  const isNew = !existing;
  const n: Partial<OrbatNode> = existing
    ? { ...existing }
    : { name: "", sidc: "", qty_planned: 1, qty_current: 1, status: "active", rel_strength: 50 };
  const relText = (v: number) => (v < 0 ? t("orbat.rel.hidden") : `${v} %`);
  const { dialog, opener } = workspaceDialog("on-title", `<form class="plan-create-form" novalidate>
      <header class="plan-create-head"><h2 id="on-title">${isNew ? t("orbat.newNode") : t("orbat.editNode")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body project-create-fields orb-node-form">
        <div class="field"><label for="on-name">${t("common.name")}</label>
          <input id="on-name" maxlength="120" autocomplete="off" aria-required="true" aria-describedby="on-msg" placeholder="${t("orbat.nodeNamePh")}" /></div>
        <div class="field"><span class="field-label" id="on-sym-label">${t("orbat.symbol")}</span>
          <div class="orb-sym-pick" role="group" aria-labelledby="on-sym-label">
            <span data-sym-prev></span>
            <button type="button" data-sym-btn>${t("orbat.pickSymbol")}</button>
            <input data-sym-input placeholder="${t("orbat.sidcManual")}" title="${t("tip.area.sidcRaw")}" aria-label="${t("orbat.sidcLabel")}" size="22" />
          </div></div>
        <div class="orb-node-grid">
          <div class="field"><label for="on-max">${t("orbat.maxStrength")}</label><input id="on-max" type="number" min="0" inputmode="numeric" /></div>
          <div class="field"><label for="on-cur">${t("orbat.qtyCurrent")}</label><input id="on-cur" type="number" min="0" inputmode="numeric" /></div>
          <div class="field"><label for="on-status">${t("orbat.statusLabel")}</label>
            <select id="on-status">${STATUS.map((s) => `<option value="${s}">${t("orbat.status." + s)}</option>`).join("")}</select></div>
        </div>
        <fieldset class="plan-create-grant orb-rel-edit">
          <legend>${t("orbat.relTitle")}</legend>
          <div class="plan-create-flags">
            <label title="${t("tip.orb.relVisible")}"><input type="checkbox" class="sw" role="switch" id="on-rel-visible" />${t("orbat.relVisible")}</label>
            <label title="${t("tip.orb.relType")}"><input type="checkbox" class="sw" role="switch" id="on-rel-type" />${t("orbat.relShowType")}</label>
          </div>
          <div class="field orb-rel-strength"><label for="on-rel-strength">${t("orbat.relStrength")}</label>
            <span class="orb-range"><input id="on-rel-strength" type="range" min="-5" max="100" step="5" aria-describedby="on-rel-value" />
              <output id="on-rel-value" for="on-rel-strength"></output></span>
            <small class="muted">${t("tip.orb.relStrength")}</small></div>
        </fieldset>
        <div class="field"><label for="on-notes">${t("orbat.notes")}</label><textarea id="on-notes" rows="2"></textarea></div>
        <p class="create-msg" id="on-msg" role="status"></p>
      </div>
      <footer class="plan-create-foot">
        ${extra ? `<button type="button" data-extra>${esc(extra.label)}</button>` : ""}
        <button type="button" data-close>${t("common.cancel")}</button>
        <button class="primary" type="submit" data-save>${isNew ? `${icon("plus", 14)} ${t("common.create")}` : t("common.save")}</button>
      </footer>
    </form>`);
  const $ = <T extends HTMLElement>(s: string) => dialog.querySelector<T>(s)!;
  const form = $<HTMLFormElement>("form");
  const name = $<HTMLInputElement>("#on-name");
  const max = $<HTMLInputElement>("#on-max");
  const cur = $<HTMLInputElement>("#on-cur");
  const status = $<HTMLSelectElement>("#on-status");
  const relVisible = $<HTMLInputElement>("#on-rel-visible");
  const relType = $<HTMLInputElement>("#on-rel-type");
  const rel = $<HTMLInputElement>("#on-rel-strength");
  const relOut = $<HTMLOutputElement>("#on-rel-value");
  const notes = $<HTMLTextAreaElement>("#on-notes");
  const msg = $("#on-msg");
  const save = $<HTMLButtonElement>("[data-save]");
  const closers = dialog.querySelectorAll<HTMLButtonElement>("[data-close]");
  const symInput = $<HTMLInputElement>("[data-sym-input]");
  const symPrev = $("[data-sym-prev]");

  name.value = n.name ?? "";
  max.value = String(n.qty_planned ?? 1);
  cur.value = String(n.qty_current ?? 1);
  status.value = n.status ?? "active";
  relVisible.checked = !!existing?.rel_visible;
  relType.checked = !!existing?.rel_show_type;
  rel.value = String(n.rel_strength ?? 50);
  const syncStrength = () => {
    const value = rel.valueAsNumber;
    const min = Number(rel.min);
    relOut.textContent = relText(value);
    rel.style.setProperty("--rb-fill", `${(value - min) / (Number(rel.max) - min) * 100}%`);
  };
  syncStrength();
  notes.value = n.notes ?? "";

  let symSidc = n.sidc ?? "";
  const setSym = (s: string) => {
    symSidc = s;
    symInput.value = s;
    symPrev.innerHTML = s ? symbolSlot(s) : `<span class="orb-sym orb-sym-empty" aria-hidden="true"></span>`;
  };
  setSym(symSidc);
  $("[data-sym-btn]").addEventListener("click", () => {
    void import("./sidc/wizard").then(({ openWizard }) =>
      openWizard(
        dialog,
        (tpl) => setSym(tpl.sidc),
        {
          symbolOnly: true,
          title: t("wz.tab.symbol"),
          edit: symSidc ? { sidc: symSidc, unit_text: "", ai_text: "", rotation_degrees: -1 } : undefined,
          onClose: () => $<HTMLButtonElement>("[data-sym-btn]").focus(),
        },
        t("common.apply"),
      ),
    );
  });
  symInput.addEventListener("change", () => setSym(symInput.value.trim()));
  rel.addEventListener("input", syncStrength);

  let saved = false;
  closers.forEach((b) => b.addEventListener("click", () => dialog.close()));
  // Escape schließt zuerst einen offenen Symbol-Baukasten, erst der nächste den Dialog.
  dialog.addEventListener("keydown", (e) => {
    // Der Baukasten fängt Escape selbst ab (capture am document); hier nur Rückfall
    const builder = dialog.querySelector(".wiz-backdrop");
    if (e.key !== "Escape" || !builder) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  dialog.addEventListener("cancel", (e) => {
    if (dialog.querySelector(".wiz-backdrop") || save.disabled) e.preventDefault();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (saved) onDone();
    else if (opener?.isConnected) opener.focus();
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
    if (!name.value.trim()) {
      msg.textContent = t("orbat.needNodeName");
      name.classList.add("invalid");
      name.setAttribute("aria-invalid", "true");
      name.focus();
      return;
    }
    const body: Record<string, unknown> = {
      name: name.value.trim(),
      sidc: symSidc,
      qty_planned: Math.max(0, Number(max.value) || 0),
      qty_current: Math.max(0, Number(cur.value) || 0),
      status: status.value,
      notes: notes.value,
      rel_visible: relVisible.checked,
      rel_show_type: relType.checked,
      rel_strength: Number(rel.value),
    };
    save.disabled = true;
    closers.forEach((b) => (b.disabled = true));
    msg.textContent = "";
    try {
      if (isNew) await api.createNode(orbatId, { ...body, parent_id: parentId ?? null });
      else await api.patchNode(orbatId, existing!.id, body);
      saved = true;
      dialog.close();
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      save.disabled = false;
      closers.forEach((b) => (b.disabled = false));
    }
  });
  dialog.querySelector("[data-extra]")?.addEventListener("click", () => {
    dialog.close();
    extra!.run();
  });
  dialog.showModal();
  name.focus();
}

interface OrbatGrant {
  subject_type: string;
  subject_id: string;
  level: "viewer" | "editor";
  can_place: boolean;
  can_move: boolean;
}

function openOrbatAcl(orbatId: string): void {
  const { dialog, opener } = workspaceDialog("oa-title", `<form class="plan-create-form">
      <header class="plan-create-head"><h2 id="oa-title">${t("orbat.aclTitle")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body">
        <p class="muted orb-acl-hint">${t("orbat.aclHintShort")}</p>
        <div data-acl-body><p class="muted" role="status" data-delayed-loading>${t("common.loading")}</p></div>
        <p class="create-msg" data-msg role="status"></p>
      </div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${t("common.cancel")}</button>
        <button class="primary" type="submit" data-save disabled>${t("common.save")}</button>
      </footer>
    </form>`);
  const form = dialog.querySelector("form")!;
  const body = dialog.querySelector<HTMLElement>("[data-acl-body]")!;
  const msg = dialog.querySelector<HTMLElement>("[data-msg]")!;
  const save = dialog.querySelector<HTMLButtonElement>("[data-save]")!;
  const closers = dialog.querySelectorAll<HTMLButtonElement>("[data-close]");
  const key = (e: { subject_type: string; subject_id: string }) => `${e.subject_type}:${e.subject_id}`;
  let grants: OrbatGrant[] = [];
  let candidates: { subject_type: string; subject_id: string; name: string }[] = [];
  const label = (g: { subject_type: string; subject_id: string }) => {
    const c = candidates.find((x) => key(x) === key(g));
    const name = c?.name ?? g.subject_id.slice(0, 8);
    if (g.subject_type === "role") return `${t("orbat.aclRole")}: ${t("role." + g.subject_id)}`;
    return g.subject_type === "group" ? `${t("orbat.aclGroup")}: ${name}` : name;
  };
  let query = "";
  const filter = () => {
    const q = query.trim().toLowerCase();
    body.querySelectorAll<HTMLElement>("[data-cand]").forEach((el) => (el.hidden = !!q && !el.textContent!.toLowerCase().includes(q)));
  };

  const draw = (focus?: string) => {
    body.innerHTML = `
      <fieldset class="plan-create-options">
        <legend>${t("plans.wizardSelectAccess")}</legend>
        <input type="search" data-q value="${esc(query)}" placeholder="${t("orbat.aclSearch")}" aria-label="${t("orbat.aclSearch")}" />
        <div class="plan-create-list">${candidates.map((c) => `<label class="plan-create-choice" data-cand>
              <input type="checkbox" data-subject value="${esc(key(c))}" ${grants.some((g) => key(g) === key(c)) ? "checked" : ""} />
              <span>${esc(label(c))}</span></label>`).join("")}</div>
      </fieldset>
      <div class="orb-acl-grants">${grants.length ? grants.map((g, i) => `
        <fieldset class="plan-create-grant">
          <legend>${esc(label(g))}</legend>
          <div class="plan-create-grant-role">
            <div class="plan-create-flags">
              <label><input type="checkbox" checked disabled />${t("orbat.canReadLong")}</label>
              <label title="${t("tip.orb.canMove")}"><input type="checkbox" data-move data-i="${i}" ${g.can_move ? "checked" : ""} />${t("orbat.canMoveLong")}</label>
            </div>
            <button type="button" class="icon-btn" data-remove="${i}" aria-label="${t("common.delete")}: ${esc(label(g))}">${icon("x", 16)}</button>
          </div>
        </fieldset>`).join("") : `<p class="plan-create-private">${t("orbat.aclPrivate")}</p>`}</div>`;
    filter();
    if (focus) body.querySelector<HTMLElement>(focus)?.focus();
  };

  body.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.q === undefined) return;
    query = el.value;
    filter();
  });
  body.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.subject !== undefined) {
      const c = candidates.find((x) => key(x) === el.value)!;
      if (el.checked) grants.push({ subject_type: c.subject_type, subject_id: c.subject_id, level: "viewer", can_place: false, can_move: false });
      else grants = grants.filter((g) => key(g) !== el.value);
      draw(`input[data-subject][value="${CSS.escape(el.value)}"]`);
    } else if (el.dataset.move !== undefined) {
      grants[Number(el.dataset.i)].can_move = el.checked;
    }
  });
  body.addEventListener("click", (e) => {
    const rm = (e.target as Element).closest<HTMLButtonElement>("[data-remove]");
    if (!rm) return;
    const [g] = grants.splice(Number(rm.dataset.remove), 1);
    draw(`input[data-subject][value="${CSS.escape(key(g))}"]`);
  });

  const load = async () => {
    body.innerHTML = `<p class="muted" role="status" data-delayed-loading>${t("common.loading")}</p>`;
    save.disabled = true;
    try {
      const res = await api.orbatAcl(orbatId);
      candidates = res.candidates as typeof candidates;
      grants = (res.entries as OrbatGrant[]).map((e) => ({
        subject_type: e.subject_type, subject_id: e.subject_id, level: e.level === "editor" ? "editor" : "viewer",
        can_place: !!e.can_place, can_move: !!e.can_move,
      }));
      draw();
      save.disabled = false;
    } catch {
      body.innerHTML = `<p class="error" role="alert">${t("orbat.aclLoadFailed")}</p><button type="button" data-retry>${t("plans.wizardRetry")}</button>`;
      body.querySelector("[data-retry]")!.addEventListener("click", () => void load());
    }
  };

  closers.forEach((b) => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("cancel", (e) => { if (save.dataset.busy) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (opener?.isConnected) opener.focus();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    save.dataset.busy = "1";
    closers.forEach((b) => (b.disabled = true));
    msg.textContent = "";
    try {
      await api.putOrbatAcl(orbatId, grants);
      toast(t("orbat.aclSaved"), { kind: "success" });
      dialog.close();
    } catch (err) {
      msg.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      save.disabled = false;
      delete save.dataset.busy;
      closers.forEach((b) => (b.disabled = false));
    }
  });
  dialog.showModal();
  dialog.querySelector<HTMLElement>("[data-close]")!.focus();
  void load();
}
