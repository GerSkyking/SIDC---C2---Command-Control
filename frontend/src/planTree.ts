// Baumansicht der Pläne: Ordner + Unterordner, Drag & Drop zum Verschieben,
// Klonen (mit Zielordner). Reines Vanilla-DOM.
import { api, type PlanFolder, type PlanItem, type ProjectPlanItem } from "./api";
import { t } from "./i18n";
import { icon } from "./icons";
import { confirmDialog, promptDialog, toastError } from "./notify";
import { esc } from "./esc";
import { codeOf, copyCode } from "./projectRefs";
import { hoverHint } from "./ui";

interface TreeOpts {
  onChanged: () => void; // Daten neu laden (nach Änderungen am Server)
  onDeletePlan: (p: PlanItem) => void;
  onOpenShares: (p: PlanItem) => void;
  onSelectFolder?: (id: string | null) => void; // gewählter Ordner = Ziel für „Neuer Plan"
  /** Projekt-Pläne, auf die der Nutzer per Plan-Freigabe Zugriff hat (schreibgeschützt unter „Projekte") */
  projectPlans?: ProjectPlanItem[];
  emptyRootText?: string;
  mapName?: (id: string) => string;
  /** Projekt-Ansicht: neue Ordner entstehen im Projekt, die Auswahl wird getrennt gemerkt */
  projectId?: string;
  /** Projekt-Ansicht: Plan aus dem Projekt lösen */
  onDetachPlan?: (p: PlanItem) => void;
  /** Aktueller Nutzer: Ordner-Aktionen (umbenennen/löschen/Unterordner) nur für Admin oder Ersteller (Server entscheidet endgültig) */
  user?: { id: string; isAdmin: boolean };
}

const OPEN_KEY = "sidc_folders_open";
const ROOT_KEY = "sidc_root_open";
const SEL_KEY = "sidc_folder_selected";

function action(label: string, symbol: string, attr: string, danger = false): string {
  return `<button type="button" ${attr} ${danger ? 'class="danger"' : ""}>${icon(symbol, 16)}<span>${label}</span></button>`;
}

function rowActions(row: HTMLElement, label: string, actions: string): void {
  if (!actions) return;
  const wrap = document.createElement("div");
  wrap.className = "tree-actions tree-row-actions";
  wrap.innerHTML = `<button type="button" class="tree-more icon-btn" title="${t("common.actions")}"
    aria-label="${t("common.actions")} · ${esc(label)}">${icon("more", 18)}</button>
    <div class="tree-menu" popover aria-label="${t("common.actions")}">${actions}</div>`;
  row.append(wrap);
  const trigger = wrap.querySelector<HTMLButtonElement>("button")!;
  const menu = wrap.querySelector<HTMLElement>(".tree-menu")!;
  trigger.popoverTargetElement = menu;
  let contextPoint: { x: number; y: number } | undefined;
  let anchorRight = 0;
  let anchorTop = 0;
  menu.addEventListener("beforetoggle", (event) => {
    if ((event as ToggleEvent).newState !== "open") return;
    const anchor = trigger.getBoundingClientRect();
    anchorRight = contextPoint?.x ?? anchor.right;
    anchorTop = contextPoint?.y ?? anchor.top - 4;
    menu.style.top = `${contextPoint?.y ?? anchor.bottom + 4}px`;
  });
  menu.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState !== "open") return;
    const bounds = menu.getBoundingClientRect();
    const bottomLimit = window.innerHeight - 8;
    const above = anchorTop - bounds.height;
    const top = bounds.bottom <= bottomLimit ? bounds.top : above >= 8 ? above : bottomLimit - bounds.height;
    menu.style.left = `${Math.max(8, Math.min(anchorRight, window.innerWidth - 8) - bounds.width)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    menu.querySelector("button")?.focus({ preventScroll: true });
  });
  menu.addEventListener("click", (event) => {
    if (!(event.target as Element).closest("button")) return;
    menu.hidePopover();
    trigger.focus({ preventScroll: true });
  }, true);
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (menu.matches(":popover-open")) menu.hidePopover();
    contextPoint = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
    trigger.focus({ preventScroll: true });
    trigger.click();
    contextPoint = undefined;
  });
}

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
    /* egal */
  }
}
function rootOpen(): boolean {
  try {
    return localStorage.getItem(ROOT_KEY) !== "0";
  } catch {
    return true;
  }
}
function setRootOpen(v: boolean): void {
  try {
    localStorage.setItem(ROOT_KEY, v ? "1" : "0");
  } catch {
    /* egal */
  }
}
const PGRP_KEY = "sidc_pgroups_open"; // aufgeklappte Knoten unter „Projekte" („" = Projekte-Knoten, sonst Projekt-ID)
function pgroupOpen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(PGRP_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
function savePgroupOpen(s: Set<string>): void {
  try {
    localStorage.setItem(PGRP_KEY, JSON.stringify([...s]));
  } catch {
    /* egal */
  }
}
const selKey = (projectId?: string): string => (projectId ? `${SEL_KEY}:${projectId}` : SEL_KEY);
/** Zuletzt gewählter Ordner (null = „Alle Pläne"). */
export function selectedFolder(projectId?: string): string | null {
  try {
    return localStorage.getItem(selKey(projectId)) || null;
  } catch {
    return null;
  }
}
function setSelectedFolder(id: string | null, projectId?: string): void {
  try {
    if (id) localStorage.setItem(selKey(projectId), id);
    else localStorage.removeItem(selKey(projectId));
  } catch {
    /* egal */
  }
}

export function renderPlanTree(
  host: HTMLElement,
  plans: PlanItem[],
  folders: PlanFolder[],
  canCreateFolders: boolean,
  opts: TreeOpts,
): void {
  host.replaceChildren();
  host.classList.add("plan-explorer");
  const open = openSet();
  const subFolders = new Map<string, PlanFolder[]>();
  for (const f of folders) {
    const k = f.parent_id ?? "";
    (subFolders.get(k) ?? subFolders.set(k, []).get(k)!).push(f);
  }
  const folderPlans = new Map<string, PlanItem[]>();
  for (const p of plans) {
    const k = p.folder_id ?? "";
    (folderPlans.get(k) ?? folderPlans.set(k, []).get(k)!).push(p);
  }
  for (const list of subFolders.values()) list.sort((a, b) => a.ordering - b.ordering || a.name.localeCompare(b.name));
  for (const list of folderPlans.values()) list.sort((a, b) => a.name.localeCompare(b.name));

  const byId = new Map(folders.map((f) => [f.id, f]));
  const pid = opts.projectId;
  const mkFolder = (name: string, parent: string | null) =>
    pid ? api.createFolderIn(name, parent, pid) : api.createFolder(name, parent);
  const sel0 = selectedFolder(pid);
  if (sel0 && !byId.has(sel0)) setSelectedFolder(null, pid); // gewählter Ordner existiert nicht mehr

  /** Ist `maybeAncestor` gleich `id` oder ein Vorfahre davon? (Ordner nicht in sich selbst schieben) */
  const isSelfOrAncestor = (maybeAncestor: string, id: string | null): boolean => {
    let cur = id ? byId.get(id) : undefined;
    while (cur) {
      if (cur.id === maybeAncestor) return true;
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return false;
  };
  const chooseDestination = (current: string | null, move: (target: string | null) => Promise<unknown>, folderId?: string) => {
    const options = (parent: string, prefix = ""): string =>
      (subFolders.get(parent) ?? []).filter((f) => f.id !== folderId).map((f) => {
        const path = prefix + f.name;
        return `<option value="${f.id}">${esc(path)}</option>` + options(f.id, path + " / ");
      }).join("");
    const dialog = document.createElement("dialog");
    dialog.className = "tree-destination";
    dialog.setAttribute("aria-label", t("plans.moveTo"));
    dialog.innerHTML = `<form method="dialog" class="stack">
      <label for="tree-destination-folder">${t("plans.moveTo")}</label>
      <select id="tree-destination-folder" autofocus><option value="">${t("folder.root")}</option>${options("")}</select>
      <div class="row">
        <button class="primary" value="move">${t("common.move")}</button>
        <button value="cancel">${t("common.cancel")}</button>
      </div></form>`;
    const select = dialog.querySelector("select")!;
    select.value = current ?? "";
    dialog.addEventListener("close", () => {
      dialog.remove();
      const target = select.value || null;
      if (dialog.returnValue === "move" && target !== current) void guard(() => move(target));
    });
    host.append(dialog);
    dialog.showModal();
  };

  // Anzahl Pläne inkl. aller Unterordner
  const deepCount = (id: string): number =>
    (folderPlans.get(id) ?? []).length + (subFolders.get(id) ?? []).reduce((n, f) => n + deepCount(f.id), 0);

  const guard = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      opts.onChanged();
    } catch (e) {
      toastError(e);
    }
  };

  /** Admin oder Ersteller; Alt-Ordner ohne Ersteller: jeder, der Ordner anlegen darf */
  const canManageFolder = (f: PlanFolder): boolean =>
    canCreateFolders && (!opts.user || opts.user.isAdmin || !f.created_by || f.created_by === opts.user.id);

  const clearHi = () => host.querySelectorAll(".drop-hi").forEach((x) => x.classList.remove("drop-hi"));

  const applyDrop = (payload: string, targetFolderId: string | null) => {
    const [kind, id] = payload.split(":");
    if (kind === "plan") {
      const cur = plans.find((p) => p.id === id);
      if (cur && (cur.folder_id ?? null) === targetFolderId) return; // schon dort
      void guard(() => api.movePlan(id, targetFolderId));
    } else if (kind === "folder") {
      if (isSelfOrAncestor(id, targetFolderId)) return; // nicht in sich selbst / einen Unterordner
      if ((byId.get(id)?.parent_id ?? null) === targetFolderId) return;
      void guard(() => api.moveFolder(id, targetFolderId));
    }
  };

  let dragPayload = "";
  let hoverTimer: number | undefined;

  const wireDropzone = (el: HTMLElement, targetFolderId: string | null, autoOpen?: () => void) => {
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      if (!el.classList.contains("drop-hi")) {
        clearHi();
        el.classList.add("drop-hi");
        window.clearTimeout(hoverTimer);
        if (autoOpen) hoverTimer = window.setTimeout(autoOpen, 700); // Ordner klappt beim Drüberhalten auf
      }
    });
    el.addEventListener("dragleave", (e) => {
      if (!el.contains(e.relatedTarget as Node | null)) el.classList.remove("drop-hi");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.clearTimeout(hoverTimer);
      clearHi();
      const payload = e.dataTransfer?.getData("text/plain") || dragPayload;
      if (payload) applyDrop(payload, targetFolderId);
    });
  };

  const startDrag = (el: HTMLElement, payload: string) => {
    el.addEventListener("dragstart", (e) => {
      e.stopPropagation();
      dragPayload = payload;
      e.dataTransfer?.setData("text/plain", payload);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      el.classList.add("dragging");
      host.classList.add("is-dragging");
    });
    el.addEventListener("dragend", () => {
      dragPayload = "";
      window.clearTimeout(hoverTimer);
      el.classList.remove("dragging");
      host.classList.remove("is-dragging");
      clearHi();
    });
  };

  const planRow = (p: PlanItem): HTMLElement => {
    const row = document.createElement("div");
    row.className = "tree-row tree-plan";
    row.draggable = true;
    const canManage = p.level === "owner" || p.level === "editor";
    row.innerHTML =
      planLabel(p) + `<span class="badge" title="${t("tip.plan.level")}">${t("acl.role." + p.level)}</span>`;
    rowActions(row, p.name,
      (canManage
        ? action(t("common.rename"), "edit", "data-ren") + action(t("plans.moveTo"), "move", "data-move")
        : "") +
      action(t("plans.clone"), "clone", "data-clone") +
      (pid ? action(t("ref.copyCode"), "link", "data-copy-plan") : "") +
      (opts.onDetachPlan && canManage
        ? action(t("proj.plans.detach"), "x", "data-detach")
        : "") +
      (p.level === "owner"
        ? action(t("plans.shares"), "users", "data-shares") + action(t("common.delete"), "trash", "data-del", true)
        : ""));
    startDrag(row, `plan:${p.id}`);
    // Auf einen Plan fallen lassen = in dessen Ordner einsortieren
    wireDropzone(row, p.folder_id ?? null);
    row.querySelector("[data-move]")?.addEventListener("click", () =>
      chooseDestination(p.folder_id ?? null, (target) => api.movePlan(p.id, target)));
    row.querySelector("[data-copy-plan]")?.addEventListener("click", () => void copyCode(codeOf("plan", p.id)));
    row.querySelector("[data-ren]")?.addEventListener("click", async () => {
      const name = await promptDialog(t("plans.renamePrompt"), { value: p.name });
      if (name && name.trim() && name.trim() !== p.name) void guard(() => api.renamePlan(p.id, name.trim()));
    });
    row.querySelector("[data-clone]")!.addEventListener("click", () => cloneDialog(p, folders, guard));
    row.querySelector("[data-detach]")?.addEventListener("click", () => opts.onDetachPlan?.(p));
    row.querySelector("[data-shares]")?.addEventListener("click", () => opts.onOpenShares(p));
    row.querySelector("[data-del]")?.addEventListener("click", () => opts.onDeletePlan(p));
    return row;
  };

  const planLabel = (p: PlanItem): string =>
    `<span class="tree-leaf-icon" aria-hidden="true">${icon("map", 16)}</span>
    <span class="tree-plan-label"><a href="#/plans/${p.id}" class="tree-name">${esc(p.name)}</a>` +
    (opts.mapName ? `<span class="tree-map" title="${t("plans.map")}">${esc(opts.mapName(p.map_id))}</span>` : "") +
    `</span>`;

  /** Virtueller Ordner „Projekte → Projektname → Pläne": nur Lesen/Öffnen, Rechte regelt die Plan-Freigabe. */
  const renderProjectPlans = (box: HTMLElement) => {
    const pp = opts.projectPlans ?? [];
    if (!pp.length || pid) return;
    const po = pgroupOpen();
    const groups = new Map<string, { name: string; plans: ProjectPlanItem[] }>();
    for (const p of pp) {
      const g = groups.get(p.project_id ?? "") ?? { name: p.project_name, plans: [] };
      g.plans.push(p);
      groups.set(p.project_id ?? "", g);
    }
    const sorted = [...groups.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
    const folderGroup = (key: string, label: string, count: number, depth: number, contents: () => HTMLElement): HTMLElement => {
      const group = document.createElement("div");
      const r = document.createElement("div");
      r.className = "tree-row tree-folder";
      setDepth(r, depth);
      r.innerHTML =
        folderLabel(label) +
        `<span class="tree-count" title="${t("folder.count")}">${count}</span>`;
      group.append(r);
      const toggle = r.querySelector<HTMLButtonElement>(".tree-folder-toggle")!;
      let kids: HTMLElement | undefined;
      const show = (expanded: boolean) => {
        syncToggle(toggle, expanded);
        if (expanded && !kids) {
          kids = contents();
          group.append(kids);
        }
        if (kids) kids.hidden = !expanded;
      };
      r.addEventListener("click", () => {
        const expanded = !po.has(key);
        if (expanded) po.add(key);
        else po.delete(key);
        savePgroupOpen(po);
        show(expanded);
      });
      show(po.has(key));
      return group;
    };
    const readRow = (p: ProjectPlanItem, depth: number): HTMLElement => {
      const row = document.createElement("div");
      row.className = "tree-row tree-plan";
      setDepth(row, depth);
      row.innerHTML = planLabel(p) + `<span class="badge" title="${t("tip.plan.level")}">${t("acl.role." + p.level)}</span>`;
      if (p.level === "owner") rowActions(row, p.name, action(t("plans.shares"), "users", "data-shares"));
      row.querySelector("[data-shares]")?.addEventListener("click", () => opts.onOpenShares(p));
      return row;
    };
    box.append(folderGroup("", t("folder.projects"), pp.length, 1, () => {
      const kids = document.createElement("div");
      kids.className = "tree-kids";
      for (const [projId, g] of sorted) {
        kids.append(folderGroup(projId, g.name, g.plans.length, 2, () => {
          const inner = document.createElement("div");
          inner.className = "tree-kids";
          for (const p of g.plans.sort((a, b) => a.name.localeCompare(b.name))) inner.append(readRow(p, 3));
          return inner;
        }));
      }
      return kids;
    }));
  };

  const select = (id: string | null) => {
    setSelectedFolder(id, pid);
    opts.onSelectFolder?.(id);
  };

  const syncToggle = (button: HTMLButtonElement, expanded: boolean) => {
    button.title = t(expanded ? "common.collapse" : "common.expand");
    button.setAttribute("aria-expanded", String(expanded));
    button.querySelector(".tree-folder-icons")!.innerHTML =
      icon(expanded ? "chevronDown" : "chevron", 16) + icon(expanded ? "folderOpen" : "folder", 16);
  };

  const folderLabel = (label: string) =>
    `<button type="button" class="tree-folder-toggle tree-name">
      <span class="tree-folder-icons" aria-hidden="true"></span><span>${esc(label)}</span></button>`;

  const setDepth = (row: HTMLElement, depth: number) =>
    row.style.setProperty("--tree-depth", String(depth));

  const markSelected = (row: HTMLElement, id: string | null) => {
    host.querySelector(".tree-folder.selected, .tree-root.selected")?.classList.remove("selected");
    row.classList.add("selected");
    select(id);
  };

  const renderChildren = (parentId: string, box: HTMLElement, depth: number) => {
    for (const f of subFolders.get(parentId) ?? []) {
      const isOpen = open.has(f.id);
      const fRow = document.createElement("div");
      fRow.className = "tree-row tree-folder" + (selectedFolder(pid) === f.id ? " selected" : "");
      setDepth(fRow, depth);
      fRow.draggable = true;
      fRow.innerHTML =
        folderLabel(f.name) +
        `<span class="tree-count" title="${t("folder.count")}">${deepCount(f.id)}</span>`;
      if (canManageFolder(f)) rowActions(fRow, f.name,
        action(t("folder.new"), "plus", "data-newsub") +
        action(t("common.rename"), "edit", "data-ren") +
        action(t("plans.moveTo"), "move", "data-move-folder") +
        action(t("common.delete"), "trash", "data-delf", true));
      const toggle = fRow.querySelector<HTMLButtonElement>(".tree-folder-toggle")!;
      syncToggle(toggle, isOpen);
      let kids: HTMLDivElement | undefined;
      const setOpen = (v: boolean) => {
        if (v) open.add(f.id);
        else open.delete(f.id);
        saveOpen(open);
        syncToggle(toggle, v);
        if (v) kids ??= renderFolderContents();
        if (kids) kids.hidden = !v;
      };
      startDrag(fRow, `folder:${f.id}`);
      wireDropzone(fRow, f.id, () => {
        if (!open.has(f.id)) setOpen(true);
      });
      // Klick auf die Zeile: Ordner wählen (Ziel für „Neuer Plan") und auf-/zuklappen
      fRow.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest(".tree-actions")) return;
        markSelected(fRow, f.id);
        setOpen(!open.has(f.id));
      });
      fRow.querySelector("[data-newsub]")?.addEventListener("click", async () => {
        const name = await promptDialog(t("folder.namePrompt"));
        if (name && name.trim()) {
          open.add(f.id);
          saveOpen(open);
          void guard(() => mkFolder(name.trim(), f.id));
        }
      });
      fRow.querySelector("[data-ren]")?.addEventListener("click", async () => {
        const name = await promptDialog(t("folder.renamePrompt"), { value: f.name });
        if (name && name.trim() && name !== f.name) void guard(() => api.renameFolder(f.id, name.trim()));
      });
      fRow.querySelector("[data-move-folder]")?.addEventListener("click", () =>
        chooseDestination(f.parent_id ?? null, (target) => api.moveFolder(f.id, target), f.id));
      fRow.querySelector("[data-delf]")?.addEventListener("click", async () => {
        if (await confirmDialog(t("folder.confirmDelete"), { danger: true, trash: true })) {
          if (selectedFolder(pid) === f.id) select(null);
          void guard(() => api.deleteFolder(f.id));
        }
      });
      box.appendChild(fRow);

      const renderFolderContents = () => {
        const kids = document.createElement("div");
        kids.className = "tree-kids";
        renderChildren(f.id, kids, depth + 1);
        for (const p of folderPlans.get(f.id) ?? []) {
          const pr = planRow(p);
          setDepth(pr, depth + 1);
          kids.appendChild(pr);
        }
        if (!kids.childElementCount) {
          kids.innerHTML = `<div class="tree-empty" style="--tree-depth:${depth + 1}">${t("folder.empty")}</div>`;
        }
        fRow.after(kids);
        return kids;
      };
      if (isOpen) kids = renderFolderContents();
    }
  };

  const rootHead = document.createElement("div");
  rootHead.className = "tree-row tree-root" + (selectedFolder(pid) === null ? " selected" : "");
  rootHead.innerHTML =
    folderLabel(t("folder.root")) +
    `<span class="tree-count" title="${t("folder.count")}">${plans.length}</span>` +
    (canCreateFolders
      ? `<span class="tree-actions"><button id="tree-newfolder" title="${t("folder.newHint")}">${icon("plus", 14)} ${t("folder.new")}</button></span>`
      : "");
  const toggle = rootHead.querySelector<HTMLButtonElement>(".tree-folder-toggle")!;
  if (canCreateFolders && (folders.length || plans.length)) {
    const hint = hoverHint(t("folder.dropHint"));
    hint.classList.add("tree-actions");
    rootHead.querySelector(".tree-count")!.before(hint);
  }
  syncToggle(toggle, rootOpen());
  let body: HTMLDivElement | undefined;
  const showRoot = (expanded: boolean) => {
    setRootOpen(expanded);
    syncToggle(toggle, expanded);
    if (expanded) body ??= renderRootContents();
    if (body) body.hidden = !expanded;
  };
  wireDropzone(rootHead, null, () => {
    if (!rootOpen()) showRoot(true);
  });
  rootHead.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".tree-actions")) return;
    markSelected(rootHead, null);
    showRoot(!rootOpen());
  });
  host.appendChild(rootHead);
  rootHead.querySelector("#tree-newfolder")?.addEventListener("click", async () => {
    const name = await promptDialog(t("folder.namePrompt"));
    if (name && name.trim()) void guard(() => mkFolder(name.trim(), null));
  });

  const renderRootContents = () => {
    const body = document.createElement("div");
    body.className = "tree-body";
    // Freie Fläche im Baum = oberste Ebene
    wireDropzone(body, null);
    renderChildren("", body, 1);
    for (const p of folderPlans.get("") ?? []) {
      const pr = planRow(p);
      setDepth(pr, 1);
      body.appendChild(pr);
    }
    renderProjectPlans(body);
    if (!body.childElementCount) {
      const empty = document.createElement("div");
      empty.className = "tree-empty";
      empty.textContent = opts.emptyRootText ?? t("folder.emptyRoot");
      body.append(empty);
    }
    rootHead.after(body);
    return body;
  };
  if (rootOpen()) body = renderRootContents();
}

function cloneDialog(
  p: PlanItem,
  folders: PlanFolder[],
  guard: (fn: () => Promise<unknown>) => Promise<void>,
): void {
  const path = (f: PlanFolder): string => {
    const parts: string[] = [f.name];
    let cur = f.parent_id;
    const byId = new Map(folders.map((x) => [x.id, x]));
    while (cur) {
      const pf = byId.get(cur);
      if (!pf) break;
      parts.unshift(pf.name);
      cur = pf.parent_id;
    }
    return parts.join(" / ");
  };
  const back = document.createElement("div");
  back.className = "wiz-backdrop";
  back.innerHTML = `
    <div class="card stack" style="width:min(24rem,92vw)">
      <h1 style="margin:0">${t("plans.cloneTitle")}</h1>
      <label class="muted">${t("plans.cloneName")}</label>
      <input id="cl-name" value="${esc(p.name)} (Kopie)" />
      <label class="muted">${t("plans.cloneFolder")}</label>
      <select id="cl-folder">
        <option value="">${t("folder.root")}</option>
        ${folders.map((f) => `<option value="${f.id}" ${f.id === p.folder_id ? "selected" : ""}>${esc(path(f))}</option>`).join("")}
      </select>
      <label title="${t("tip.plan.cloneAcl")}"><input type="checkbox" id="cl-acl" /> ${t("plans.cloneAcl")}</label>
      <div class="row">
        <button class="primary" id="cl-go">${t("plans.clone")}</button>
        <button id="cl-x">${t("common.cancel")}</button>
      </div>
    </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.addEventListener("click", (e) => e.target === back && close());
  back.querySelector("#cl-x")!.addEventListener("click", close);
  back.querySelector("#cl-go")!.addEventListener("click", () => {
    const name = (back.querySelector("#cl-name") as HTMLInputElement).value.trim();
    if (!name) return;
    const folder = (back.querySelector("#cl-folder") as HTMLSelectElement).value || null;
    const acl = (back.querySelector("#cl-acl") as HTMLInputElement).checked;
    void guard(() => api.clonePlan(p.id, name, acl, folder));
    close();
  });
}
