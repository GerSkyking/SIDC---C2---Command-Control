import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";
import { creationChoice } from "./ui";

export function explorerFolderLabel(label: string): string {
  return `<button type="button" class="tree-folder-toggle tree-name">
    <span class="tree-folder-icons" aria-hidden="true"></span><span>${esc(label)}</span></button>`;
}

export function syncExplorerFolderToggle(button: HTMLButtonElement, expanded: boolean): void {
  button.title = t(expanded ? "common.collapse" : "common.expand");
  button.setAttribute("aria-expanded", String(expanded));
  button.querySelector(".tree-folder-icons")!.innerHTML =
    icon(expanded ? "chevronDown" : "chevron", 16) + icon(expanded ? "folderOpen" : "folder", 16);
}

export function markExplorerBranch(children: HTMLElement, parentDepth: number): void {
  children.classList.add("tree-branch");
  children.style.setProperty("--tree-depth", String(parentDepth));
}

export function explorerLeafLabel(href: string, label: string, symbol: string, details = ""): string {
  return `<span class="tree-leaf-icon" aria-hidden="true">${icon(symbol, 16)}</span>
    <span class="tree-leaf-label"><a href="${esc(href)}" class="tree-name">${esc(label)}</a>${details}</span>`;
}

export function chooseExplorerDestination(
  host: HTMLElement,
  foldersByParent: ReadonlyMap<string, readonly { id: string; name: string }[]>,
  rootLabel: string,
  current: string | null,
  onMove: (target: string | null) => void,
  excludedFolder?: string,
): void {
  const options = (parent: string, prefix = ""): { id: string; path: string }[] =>
    (foldersByParent.get(parent) ?? []).filter((folder) => folder.id !== excludedFolder).flatMap((folder) => {
      const path = prefix + folder.name;
      return [{ id: folder.id, path }, ...options(folder.id, path + " / ")];
    });
  const destinations = [{ id: "", path: rootLabel }, ...options("")];
  const selectedId = destinations.some(({ id }) => id === current) ? current : "";
  const dialog = document.createElement("dialog");
  dialog.className = "tree-destination";
  dialog.setAttribute("aria-labelledby", "tree-destination-title");
  dialog.innerHTML = `<form method="dialog" class="stack">
    <fieldset class="plan-create-options">
      <legend id="tree-destination-title">${t("plans.moveTo")}</legend>
      <div class="plan-create-list">${destinations.map(({ id, path }) =>
        creationChoice("destination", id, path, id === selectedId, id === selectedId ? "autofocus" : "")).join("")}</div>
    </fieldset>
    <div class="row">
      <button class="primary" value="move">${t("common.move")}</button>
      <button value="cancel">${t("common.cancel")}</button>
    </div></form>`;
  dialog.addEventListener("close", () => {
    const target = dialog.querySelector<HTMLInputElement>("input:checked")?.value || null;
    dialog.remove();
    if (dialog.returnValue === "move" && target !== current) onMove(target);
  });
  host.append(dialog);
  dialog.showModal();
}

export function action(label: string, symbol: string, attr: string, danger = false): string {
  return `<button type="button" ${attr} ${danger ? 'class="danger"' : ""}>${icon(symbol, 16)}<span>${label}</span></button>`;
}

export function rowActions(row: HTMLElement, label: string, actions: string): void {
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
