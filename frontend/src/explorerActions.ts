import { esc } from "./esc";
import { icon } from "./icons";
import { t } from "./i18n";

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
