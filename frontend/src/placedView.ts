// Platzierte Projektinhalte lesen (Rechte v2, Abschnitt 9): Dateien, Aufgaben, Notizen und Bilder, die ein Planer in
// einen Plan gesetzt hat. Der Zugriff läuft über den Plan bzw. den öffentlichen Link, nie über das Projekt.
// Dieselbe Darstellung gibt es als Fenster (plan/placed.ts) und als eigene Seite zum Drucken.
import { api, type PlacedItem } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { icon } from "./icons";
import { renderMarkdown } from "./md";
import { printHtml } from "./projectDocExtras";
import { type RefInfo, type WireOpts, wireRefChips } from "./projectRefs";

/** Woher gelesen wird: Plan-ID, bei öffentlichen Links zusätzlich das Token. */
export interface PlacedSource {
  planId: string;
  token?: string;
}

const ROUTE = /^#\/(plans\/[0-9a-f]{32}|p\/[A-Za-z0-9_-]{10,})\/content\/(doc|task|note|img)\/([0-9a-f]{32})$/;

export const placedHref = (src: PlacedSource, type: string, id: string): string =>
  `#/${src.token ? `p/${src.token}` : `plans/${src.planId}`}/content/${type}/${id}`;

/** Verweise nur öffnen, wenn das Ziel selbst in diesem Plan platziert und hier sichtbar ist. */
export async function resolvePlaced(src: PlacedSource, refs: { type: string; id: string }[]): Promise<RefInfo[]> {
  const list = await api.placedList(src.planId, src.token);
  const found = new Map(list.map((x) => [`${x.type}|${x.id}`, x.label]));
  return refs.map((r) =>
    r.type === "place"
      ? { ...r, label: r.id.slice(r.id.indexOf(":") + 1), ok: true }
      : { ...r, label: found.get(`${r.type}|${r.id}`) ?? "", ok: found.has(`${r.type}|${r.id}`) });
}

export async function mountPlaced(host: HTMLElement, src: PlacedSource, item: PlacedItem, opts: WireOpts): Promise<void> {
  const picture = (url: string, label: string) => (/^data:image\//.test(url) ? `<img src="${esc(url)}" alt="${esc(label)}">` : "");
  // Bilder stehen in Dateien als Code oder als Adresse des Projektbilds; beides läuft hier über den Plan
  const text = item.text.replace(/!\[[^\]\n]*\]\(\/plans\/[0-9a-f]{32}\/images\/([0-9a-f]{32})\/raw\)/g, "{{img:$1}}");
  host.innerHTML = picture(item.image, item.label) + (text ? renderMarkdown(text) : "");
  void wireRefChips(host, src.planId, { ...opts, skipImg: true });
  await Promise.all(
    [...host.querySelectorAll<HTMLElement>(".note-img-ref")].map(async (el) => {
      const img = await api.placedItem(src.planId, "img", el.dataset.img ?? "", src.token).catch(() => null);
      const html = img ? picture(img.image, img.label) : "";
      const box = document.createElement("span");
      box.innerHTML = html || `<span class="muted">${esc(t("ref.unavailable"))}</span>`;
      el.replaceWith(...box.childNodes);
    }),
  );
}

/** Eigene Seite für einen platzierten Inhalt. false = Adresse gehört nicht hierher. */
export async function renderPlacedPage(root: HTMLElement, hash: string): Promise<boolean> {
  const m = hash.match(ROUTE);
  if (!m) return false;
  const [kind, key] = m[1].split("/");
  const src: PlacedSource = kind === "p" ? { planId: key, token: key } : { planId: key };
  let item: PlacedItem;
  try {
    item = await api.placedItem(src.planId, m[2], m[3], src.token);
  } catch {
    root.innerHTML = `<div class="err-page ws-palette"><main class="err-card" role="alert"><h1>${t("placed.gone")}</h1>
      <p class="muted">${t("ref.unavailableHint")}</p><a href="#/${m[1]}">${t("placed.toPlan")}</a></main></div>`;
    return true;
  }
  const title = item.label.replace(/\.md$/i, "") || t("ref.type." + item.type);
  document.title = title;
  window.addEventListener("hashchange", () => (document.title = t("app.title")), { once: true });
  root.innerHTML = `<div class="placed-page ws-palette">
      <header class="placed-bar"><a href="#/${m[1]}">${icon("back", 16)} ${t("placed.toPlan")}</a><span class="grow"></span>
        <button type="button" class="primary" data-print>${t("placed.print")}</button></header>
      <main class="placed-sheet"><h1>${esc(title)}</h1><div class="notes-view" data-body></div></main>
    </div>`;
  const body = root.querySelector<HTMLElement>("[data-body]")!;
  await mountPlaced(body, src, item, {
    resolve: (refs) => resolvePlaced(src, refs),
    onOpen: (type, id) => (location.hash = placedHref(src, type, id)),
  });
  root.querySelector("[data-print]")!.addEventListener("click", () => printHtml(title, body.innerHTML));
  return true;
}
