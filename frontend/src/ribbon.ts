import { t } from "./i18n";
import { icon } from "./icons";

export function rbBig(ic: string, label: string, o: { id?: string; title?: string; cls?: string; pressed?: boolean; attrs?: string } = {}): string {
  return `<button type="button" class="rb-big ${o.cls ?? ""}" ${o.id ? `id="${o.id}"` : ""} ${o.attrs ?? ""} ${o.title ? `title="${o.title}"` : ""}${o.pressed === undefined ? "" : ` aria-pressed="${o.pressed}"`}>${icon(ic, 22)}<span>${label}</span></button>`;
}
export function rbGroup(labelKey: string, body: string, cls = ""): string {
  return `<div class="rb-grp ${cls}" role="group" aria-label="${t(labelKey)}"><div class="rb-body">${body}</div><div class="rb-label">${t(labelKey)}</div></div>`;
}

export function rbCollapseButton(): string {
  return `<button type="button" class="icon-btn pt-collapse" id="rbCollapse" aria-expanded="true" title="${t("rb.collapse")}" aria-label="${t("rb.collapse")}">${icon("chevronDown", 16)}</button>`;
}

export function rbTabs(tabs: readonly string[], includeCollapse = true): string {
  return `<div class="pt-tabs" role="tablist" aria-label="${t("rb.label")}">
    ${tabs.map((tab) => `<button type="button" class="pt-tab" role="tab" data-rb-tab="${tab}" aria-controls="rb-${tab}">${t("rb.tab." + tab)}</button>`).join("")}
    ${includeCollapse ? `<span class="grow"></span>${rbCollapseButton()}` : ""}
  </div>`;
}

export function rbScrollButtons(left = "rb.scrollLeft", right = "rb.scrollRight"): string {
  return `<button type="button" class="rb-scroll rb-scroll-prev" aria-label="${t(left)}" title="${t(left)}" hidden>${icon("chevron", 26)}</button>
    <button type="button" class="rb-scroll rb-scroll-next" aria-label="${t(right)}" title="${t(right)}" hidden>${icon("chevron", 26)}</button>`;
}

export function wireStripScroll(strip: HTMLElement, panels: HTMLElement[]) {
  const prev = strip.querySelector<HTMLButtonElement>(".rb-scroll-prev")!;
  const next = strip.querySelector<HTMLButtonElement>(".rb-scroll-next")!;
  const visiblePanel = () => panels.find((panel) => !panel.hidden);
  const syncArrows = () => {
    const panel = visiblePanel();
    prev.hidden = !panel || panel.scrollLeft <= 1;
    next.hidden = !panel || panel.scrollWidth - panel.clientWidth - panel.scrollLeft <= 1;
  };
  const observer = new ResizeObserver(syncArrows);
  panels.forEach((panel) => {
    panel.addEventListener("scroll", syncArrows, { passive: true });
    observer.observe(panel);
    [...panel.children].forEach((group) => observer.observe(group));
  });
  const scroll = (direction: number) => {
    const panel = visiblePanel();
    if (!panel) return;
    panel.scrollBy({
      left: direction * panel.clientWidth * .65,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };
  prev.addEventListener("click", () => scroll(-1));
  next.addEventListener("click", () => scroll(1));
  syncArrows();
  return { syncArrows, stop: () => observer.disconnect() };
}

/** Reiter, Einklappen (Pfeil oder Doppelklick auf einen Reiter); Reiter und Zustand bleiben pro Browser gemerkt. */
export function wireRibbon(bar: HTMLElement, storage = "sidc_rb"): () => void {
  const tabs = [...bar.querySelectorAll<HTMLButtonElement>("[data-rb-tab]")];
  const panels = [...bar.querySelectorAll<HTMLElement>("[data-rb]")];
  const coll = bar.querySelector<HTMLButtonElement>("#rbCollapse")!;
  const { syncArrows, stop } = wireStripScroll(bar.querySelector<HTMLElement>(".rb-strip")!, panels);
  const read = (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const write = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  };
  let current = tabs.find((b) => b.dataset.rbTab === read(storage + "_tab"))?.dataset.rbTab ?? tabs[0].dataset.rbTab!;
  let collapsed = read(storage + "_collapsed") === null ? matchMedia("(max-width: 760px)").matches : read(storage + "_collapsed") === "1";
  const paint = () => {
    tabs.forEach((b) => {
      const on = b.dataset.rbTab === current;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    panels.forEach((p) => (p.hidden = collapsed || p.dataset.rb !== current));
    bar.classList.toggle("rb-collapsed", collapsed);
    coll.setAttribute("aria-expanded", String(!collapsed));
    coll.title = t(collapsed ? "rb.expand" : "rb.collapse");
    coll.setAttribute("aria-label", coll.title);
    syncArrows();
  };
  tabs.forEach((b, i) => {
    b.addEventListener("click", () => {
      // Eingeklappt: Klick auf einen Reiter klappt das Band wieder auf
      if (collapsed) {
        collapsed = false;
        write(storage + "_collapsed", "0");
      }
      current = b.dataset.rbTab!;
      write(storage + "_tab", current);
      paint();
    });
    b.addEventListener("dblclick", () => {
      collapsed = !collapsed;
      write(storage + "_collapsed", collapsed ? "1" : "0");
      paint();
    });
    b.addEventListener("keydown", (e) => {
      const n = tabs.length;
      const j = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : -1;
      if (j < 0) return;
      e.preventDefault();
      current = tabs[j].dataset.rbTab!;
      write(storage + "_tab", current);
      paint();
      tabs[j].focus();
    });
  });
  coll.addEventListener("click", () => {
    collapsed = !collapsed;
    write(storage + "_collapsed", collapsed ? "1" : "0");
    paint();
  });
  paint();
  return stop;
}
