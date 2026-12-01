// Reiter in Bearbeiten-Dialogen (Allgemein | Zuordnung): Klick und Pfeiltasten, gleiche Höhe beim Wechsel.

/** Reiterleiste; ``prefix`` macht die IDs je Dialog eindeutig. */
export function editTabsHtml(prefix: string, label: string, tabs: [key: string, title: string][]): string {
  return (
    `<div class="mke-tabs" role="tablist" aria-label="${label}">` +
    tabs
      .map(
        ([k, title], i) =>
          `<button type="button" role="tab" id="${prefix}-tab-${k}" aria-controls="${prefix}-pane-${k}" aria-selected="${i === 0}" ${i ? 'tabindex="-1"' : ""} data-mtab="${k}">${title}</button>`,
      )
      .join("") +
    `</div>`
  );
}

/** Öffnender Container eines Reiterinhalts (mit ``</div>`` schließen). */
export function editPaneOpen(prefix: string, key: string, first: boolean): string {
  return `<div class="mke-pane" role="tabpanel" id="${prefix}-pane-${key}" aria-labelledby="${prefix}-tab-${key}" data-mpane="${key}" ${first ? "" : "hidden"}>`;
}

/** Reiter verdrahten; der Dialog muss schon im DOM hängen (Höhenmessung). */
export function wireEditTabs(p: HTMLElement): void {
  const tabs = [...p.querySelectorAll<HTMLButtonElement>("[data-mtab]")];
  const panes = [...p.querySelectorAll<HTMLElement>("[data-mpane]")];
  const host = p.querySelector<HTMLElement>(".mke-panes");
  if (!tabs.length || !host) return;
  let maxH = 0;
  for (const pn of panes) {
    const was = pn.hidden;
    pn.hidden = false;
    maxH = Math.max(maxH, pn.offsetHeight);
    pn.hidden = was;
  }
  if (maxH) host.style.minHeight = `${maxH}px`;
  const show = (key: string, focus = false) => {
    for (const tb of tabs) {
      const on = tb.dataset.mtab === key;
      tb.setAttribute("aria-selected", String(on));
      tb.tabIndex = on ? 0 : -1;
      if (on && focus) tb.focus();
    }
    for (const pn of panes) pn.hidden = pn.dataset.mpane !== key;
  };
  tabs.forEach((tb, i) => {
    tb.addEventListener("click", () => show(tb.dataset.mtab!));
    tb.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const n = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      show(n.dataset.mtab!, true);
    });
  });
}
