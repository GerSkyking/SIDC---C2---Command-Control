// Durchsuchbares Dropdown: Trigger-Button + Popup mit Suchfeld ganz oben.
// Für die Marker-Auswahl (Kategorie/Marker/Modifier) im Marker-Baukasten.
import { t } from "../i18n";
import { esc } from "../esc";

export interface ComboItem {
  value: string;
  label: string;
  icon?: string;
  sub?: string;
}

export interface Combobox {
  el: HTMLElement;
  get(): string;
  set(value: string): void;
  setItems(items: ComboItem[]): void;
}

export function combobox(
  items: ComboItem[],
  opts: { value?: string; placeholder?: string },
  onChange: (value: string) => void,
): Combobox {
  let list = items;
  let value = opts.value ?? "";

  const el = document.createElement("div");
  el.className = "cbx";
  el.innerHTML = `
    <button type="button" class="cbx-trigger"></button>
    <div class="cbx-pop" hidden>
      <input class="cbx-search" placeholder="${t("wiz.search")}" />
      <ul class="cbx-list"></ul>
    </div>`;
  const trigger = el.querySelector<HTMLButtonElement>(".cbx-trigger")!;
  const pop = el.querySelector<HTMLDivElement>(".cbx-pop")!;
  const search = el.querySelector<HTMLInputElement>(".cbx-search")!;
  const ul = el.querySelector<HTMLUListElement>(".cbx-list")!;

  const paintTrigger = () => {
    const it = list.find((i) => i.value === value);
    trigger.innerHTML = it
      ? `${it.icon ? `<img src="${esc(it.icon)}" alt="" data-hide-on-error/>` : ""}<span>${esc(it.label)}</span>`
      : `<span class="muted">${esc(opts.placeholder ?? "…")}</span>`;
  };
  const paintList = () => {
    // Volltext: jedes Wort muss irgendwo in Label/Zusatz vorkommen (ohne Groß-/Kleinschreibung und Akzente)
    const norm = (x: string) => x.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const words = norm(search.value).split(/\s+/).filter(Boolean);
    ul.innerHTML = list
      .filter((i) => {
        const hay = norm(`${i.label} ${i.sub ?? ""}`);
        return words.every((w) => hay.includes(w));
      })
      .slice(0, 300)
      .map(
        (i) => `<li data-v="${encodeURIComponent(i.value)}" class="${i.value === value ? "sel" : ""}">
          ${i.icon ? `<img src="${esc(i.icon)}" alt="" data-hide-on-error/>` : ""}
          <span class="cbx-lbl">${esc(i.label)}</span>${i.sub ? `<span class="cbx-sub">${esc(i.sub)}</span>` : ""}
        </li>`,
      )
      .join("");
  };
  // Schwebt fest über allem (sonst schneidet ein scrollender Dialogbereich die Liste ab);
  // klappt nach oben auf, wenn unter dem Feld zu wenig Platz ist.
  const placePop = () => {
    const r = trigger.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const below = vh - r.bottom - 10;
    const above = r.top - 10;
    const up = below < 240 && above > below;
    const room = Math.min(320, up ? above : below);
    const w = Math.min(Math.max(r.width, 224), vw - 16);
    pop.style.position = "fixed";
    pop.style.left = `${Math.max(8, Math.min(r.left, vw - w - 8))}px`;
    pop.style.right = "auto";
    pop.style.width = `${w}px`;
    pop.style.top = up ? "auto" : `${r.bottom + 2}px`;
    pop.style.bottom = up ? `${vh - r.top + 2}px` : "auto";
    pop.classList.toggle("up", up);
    ul.style.maxHeight = `${Math.max(96, room - search.offsetHeight - 20)}px`;
  };
  const onScroll = (e: Event) => {
    if (!pop.contains(e.target as Node)) placePop();
  };
  const open = () => {
    pop.hidden = false;
    search.value = "";
    paintList();
    placePop();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", placePop);
    search.focus();
  };
  const closePop = () => {
    pop.hidden = true;
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", placePop);
  };

  trigger.addEventListener("click", () => (pop.hidden ? open() : closePop()));
  search.addEventListener("input", paintList);
  ul.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest("li");
    if (!li) return;
    value = decodeURIComponent(li.dataset.v!);
    paintTrigger();
    closePop();
    onChange(value);
  });
  document.addEventListener("click", (e) => {
    if (!el.contains(e.target as Node)) closePop();
  });

  paintTrigger();
  return {
    el,
    get: () => value,
    set: (v) => {
      value = v;
      paintTrigger();
    },
    setItems: (next) => {
      list = next;
      if (!list.some((i) => i.value === value)) value = "";
      paintTrigger();
      if (!pop.hidden) paintList();
    },
  };
}

/** Ersetzt ein <select> durch eine durchsuchbare Combobox (Volltext). Das <select>
 *  bleibt versteckt im DOM und liefert weiter value/change-Events. */
export function enhanceSelect(sel: HTMLSelectElement): Combobox {
  const items: ComboItem[] = Array.from(sel.options).map((o) => ({ value: o.value, label: o.textContent ?? "" }));
  const cb = combobox(items, { value: sel.value, placeholder: "—" }, (v) => {
    sel.value = v;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  sel.hidden = true;
  sel.after(cb.el);
  return cb;
}
