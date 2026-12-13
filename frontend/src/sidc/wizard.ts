// Marker-Wizard — QuickMenü-Baum + Katalog-Browser + Konfiguration (Affiliation,
// Echelon, Richtung, Texte, Channel, Lock/Timestamp). Ergebnis = MarkerTemplate,
// das die Plan-Ansicht per Linksklick platziert (wie ATAKmaps placeOnClick).

import { combobox, enhanceSelect } from "./combobox";
import { matchSidcInput } from "./builder";
import { editPaneOpen, editTabsHtml, wireEditTabs } from "../plan/editTabs";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { toast } from "../notify";
import {
  findEntry,
  loadAllMarkers,
  loadModifiers,
  loadQuickMenu,
  loadTranslations,
  translate,
  type CatalogCategory,
  type CatalogEntry,
  type ModifierCatalog,
  type QuickMenuButton,
  type QuickMenuCategory,
  type QuickMenuRow,
} from "./catalog";
import {
  AFFILIATIONS,
  AMPLIFIERS,
  DIRECTIONS,
  IDENTITY_TO_AFFILIATION,
  withAffiliation,
  withAffiliationAndEchelon,
  withModifiers,
  type SidcModifiers,
} from "./sidc";
import type { ModifierOption } from "./catalog";
import { layerSelectHtml, phaseMultiHtml, readPhaseMulti, type TplCtx } from "./layerui";
import { iconSrc } from "./symbol";
import { extrasHtml, loadAmplifiers, readExtras, type Extras } from "./amplifiers";

export interface MarkerTemplate {
  sidc: string;
  unit_text: string;
  ai_text: string;
  extras?: Extras;
  channel?: string;
  layer_id?: string | null;
  phase_id?: string | null;
  extra_phase_ids?: string[];
  locked: boolean;
  timestamp_visible: boolean;
  rotation_degrees: number;
  is_multipoint: boolean;
  max_line_points: number;
  orbat_node_id?: string | null;
  orbat_strength?: number;
  tint?: string;
  /** nach dem Platzieren gleich einen Bereich um den Marker zeichnen */
  draw_area?: boolean;
  /** Klon einer Marker-Linie (Phase Line): alle Punkte relativ zum Klickpunkt, mit Linienfarbe/-stärke */
  clone_chain?: { points: { dx: number; dy: number; icon_rotation: number }[]; line_color: number; line_width: number; scale: number };
}

type Done = (t: MarkerTemplate) => void;

// Zuletzt gesetzte Einstellungen (nur für mich, pro Browser): werden beim nächsten Marker vorausgewählt.
const LAST_KEY = "sidc_wiz_last";
interface LastWiz {
  tab?: "quick" | "builder";
  aff?: string;
  echelon?: string;
  dir?: number;
  tint?: string;
  locked?: boolean;
  timestamp?: boolean;
  advOpen?: boolean;
}
function loadLast(): LastWiz {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}");
    return v && typeof v === "object" ? (v as LastWiz) : {};
  } catch {
    return {};
  }
}
function saveLast(patch: LastWiz): void {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ ...loadLast(), ...patch }));
  } catch {
    /* Speicher nicht verfügbar → einfach nicht merken */
  }
}

/**
 * Marker setzen: oben die Live-Vorschau, darunter Reiter wie im Bearbeiten-Dialog.
 * Symbol (wählen über QuickMenü oder Katalog, dann anpassen) · Allgemein (Beschriftung,
 * Darstellung) · Zuordnung (Layer, weitere Phasen, Bereich). ``submitLabel`` z. B. „Übernehmen“,
 * wenn nur ein Symbol ausgesucht wird (Flächen-Dialog).
 */
export async function openWizard(
  host: HTMLElement,
  onPick: Done,
  ctx: TplCtx = {},
  submitLabel?: string,
): Promise<void> {
  const [cats, quick, mods] = await Promise.all([
    loadAllMarkers(),
    loadQuickMenu(),
    loadModifiers(),
    loadTranslations(),
    loadAmplifiers(),
  ]);
  if (!cats) {
    toast(t("wiz.noCatalog"), { kind: "error" });
    return;
  }

  // Katalog ohne „Fraktion“: die vier Einträge sind nur leere Einheitenrahmen je Zugehörigkeit.
  // Die Fraktion wird vorher gewählt; der leere Rahmen bleibt als ein Eintrag bei den Landeinheiten.
  const factionCat = cats.find((c) => c.key === "Faction");
  const frameBase = factionCat?.entries.find((e) => e.sidc[3] === "3") ?? factionCat?.entries[0];
  const pickCats: CatalogCategory[] = cats
    .filter((c) => c !== factionCat)
    .map((c) =>
      c.key === "LandUnits" && frameBase
        ? { ...c, entries: [{ ...frameBase, name: t("wz.emptyFrame") }, ...c.entries] }
        : c,
    );
  // Leerer Rahmen in der Symbolversion des Katalogs (APP-6E = 16)
  const frameSidc = (digit: string) => `${frameBase?.sidc.slice(0, 2) ?? "16"}0${digit}10000000000000000000000000`;

  const last = loadLast();
  // ── Zustand ───────────────────────────────────────────────────────────
  // Beim Hinzufügen immer das QuickMenü vorauswählen (sofern vorhanden); zuletzt gewählter Reiter gilt nur noch beim Bearbeiten
  let src: "quick" | "builder" = !quick || (ctx.edit && last.tab === "builder") ? "builder" : "quick";
  let entry: CatalogEntry | null = null;
  let quickBtn: QuickMenuButton | null = null;
  let picking = true; // Symbol-Auswahl sichtbar (sonst Marker-Ansicht mit Feldern)
  let aff = last.aff ?? "3";
  // Neuer Marker → Standardwerte; gemerkt werden nur Weg (QuickMenü/Katalog) und Fraktion
  let echelon = "00";
  let dir = -1;
  let tint = "";
  let modSel: SidcModifiers = {};
  let lockTouched = false;
  let tsTouched = false;
  const phaseSel = (ctx.allPhases?.length ?? 0) > 1;
  const hasAssign = !ctx.edit && !ctx.symbolOnly && (!!ctx.layers || phaseSel || (!!ctx.phases && ctx.phases.length > 1));
  const xphHtml = (pid: string | null, sel: string[] = []) =>
    phaseMultiHtml("data-xphases", ctx.planePhases ? ctx.planePhases(pid) : (ctx.phases ?? []), sel, pid, true);

  const buildSidc = (): string => {
    if (!entry) return "";
    const s = echelon !== "00" ? withAffiliationAndEchelon(entry.sidc, aff, echelon) : withAffiliation(entry.sidc, aff);
    return withModifiers(s, modSel);
  };
  const affParts = (label: string): [string, string] => {
    const m = /^(.*?)\s*\((.*)\)\s*$/.exec(label);
    return m ? [m[1], m[2]] : [label, ""];
  };

  const title = ctx.title ?? (ctx.edit ? t("wz.editTitle") : t("wz.title"));
  const wrap = document.createElement("div");
  wrap.className = "wiz-backdrop" + (ctx.edit || ctx.symbolOnly ? " over" : "");
  wrap.innerHTML = `
    <div class="wiz wz mk-edit ws-palette${ctx.symbolOnly ? " wz-symonly" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="mke-head">
        <span class="mke-ic">${icon("marker", 20)}</span>
        <strong>${esc(title)}</strong>
        <button type="button" class="icon-btn mke-x" data-close title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
      </div>
      ${ctx.edit || ctx.symbolOnly ? "" : editTabsHtml("wze", esc(title), [
        ["sym", t("wz.tab.symbol")],
        ["gen", t("mke.tab.general")],
        ...(hasAssign ? ([["asg", t("mke.sec.assign")]] as [string, string][]) : []),
      ])}
      <div class="mke-panes">
        ${editPaneOpen("wze", "sym", true)}
          <section class="mke-sec" data-pickview>
            <div class="wz-pick-h"><h3>${t("wz.sec.pick")}</h3>
              <button type="button" class="wz-back" data-tostage hidden>${icon("back", 14)}<span data-tostage-t></span></button></div>
            <div class="mke-f"><label id="wz-fac-l">${t("wz.faction")}</label>
              <div class="wz-aff wz-aff-pick" role="radiogroup" aria-labelledby="wz-fac-l">${AFFILIATIONS.map((a) => {
                const [main, sub] = affParts(a.label);
                return `<button type="button" role="radio" data-aff="${a.digit}" aria-checked="false" title="${esc(a.label)}"><img alt="" width="26" height="26" src="${iconSrc(frameSidc(a.digit), 26)}"/><span>${esc(main)}</span>${sub ? `<small>${esc(sub)}</small>` : ""}</button>`;
              }).join("")}</div></div>
            ${
              quick
                ? `<div class="segmented mke-seg" role="group" aria-label="${t("wz.sec.pick")}">
                    <button type="button" class="seg-btn" data-src="quick">${t("wiz.quickMenu")}</button>
                    <button type="button" class="seg-btn" data-src="builder">${t("wz.src.catalog")}</button>
                  </div>`
                : ""
            }
            <div class="wz-quick" data-srcpane="quick"></div>
            <div class="mke-stack" data-srcpane="builder">
              <div class="mke-grid wz-cat">
                <div class="mke-f"><label>${t("wiz.catalog")}</label><div data-slot="cat"></div></div>
                <div class="mke-f"><label for="wz-q">${t("wz.search")}</label><input id="wz-q" type="search" data-q autocomplete="off" placeholder="${t("wz.searchPh")}" /></div>
              </div>
              <details class="wz-sidc">
                <summary>${t("wz.sidcToggle")}</summary>
                <div class="mke-f"><label for="wz-sidcin">${t("wiz.sidcInput")}</label>
                  <div class="wz-sidc-row"><input id="wz-sidcin" data-sidcin inputmode="numeric" maxlength="30" placeholder="10032500001101000000" title="${t("tip.area.sidcRaw")}" />
                  <button type="button" data-sidcgo>${t("wiz.sidcGo")}</button></div></div>
              </details>
              <div class="wz-qgrid wz-results" data-results role="list"></div>
              <p class="mke-hint" data-results-info hidden></p>
            </div>
          </section>
          <section class="mke-sec wz-stagesec" data-stageview hidden aria-live="polite">
            <div class="wz-stage-bar">
              <button type="button" class="wz-back" data-change>${icon("back", 14)}<span>${t("wz.change")}</span></button>
              <div class="wz-stage-t"><strong data-name></strong><code data-sidc></code></div>
            </div>
            <div class="wz-aff" role="radiogroup" aria-label="${t("wiz.affiliation")}">${AFFILIATIONS.map((a) => {
              const [main, sub] = affParts(a.label);
              return `<button type="button" role="radio" data-aff="${a.digit}" aria-checked="false" title="${esc(a.label)}"><img alt="" width="26" height="26"/><span>${esc(main)}</span>${sub ? `<small>${esc(sub)}</small>` : ""}</button>`;
            }).join("")}</div>
            <div class="wz-stage">
              <div class="wz-cell" data-cell="tl" data-modslot="m1"></div>
              <div class="wz-cell" data-cell="tc"><div class="mke-f" title="${t("wiz.echelon")} – ${t("tip.wiz.echelon")}"><label>${t("wz.lbl.echelon")}</label>
                <select data-ech aria-label="${t("wiz.echelon")}">${AMPLIFIERS.map((m) => `<option value="${m.digits}">${m.label}</option>`).join("")}</select></div></div>
              <div class="wz-cell" data-cell="tr" data-modslot="m3"></div>
              <div class="wz-cell" data-cell="ml"><div class="mke-f"><label>${t("wiz.unitText")}</label><input data-unit maxlength="60" aria-label="${t("wiz.unitText")}" title="${t("tip.mk.unit")}" /></div></div>
              <div class="wz-big" data-cell="c"><img data-prev alt="" hidden/><span class="wz-noimg" title="${t("wz.noImage")}" hidden>${icon("marker", 32)}</span></div>
              <div class="wz-cell" data-cell="mr"><div class="mke-f"><label>${t("wiz.aiText")}</label><input data-ai maxlength="120" aria-label="${t("wiz.aiText")}" title="${t("tip.mk.ai")}" /></div></div>
              <div class="wz-cell" data-cell="bl" data-modslot="m2"></div>
              <div class="wz-cell" data-cell="bc" data-modslot="m4"></div>
              <div class="wz-cell" data-cell="br" data-dirf><div class="mke-f" title="${t("tip.wiz.dir")}"><label>${t("wiz.direction")}</label>
                <select data-dir aria-label="${t("wiz.direction")}">${DIRECTIONS.map((d) => `<option value="${d.degrees}">${d.label}</option>`).join("")}</select></div></div>
            </div>
          </section>
        </div>
        ${editPaneOpen("wze", "gen", false)}
          <section class="mke-sec" data-ampwrap></section>
          <section class="mke-sec">
            <h3>${t("mke.sec.look")}</h3>
            <div class="mke-f"><label>${t("marker.color")}</label>
              <div class="mke-color"><input type="color" data-tint value="${esc(tint || "#000000")}" aria-label="${t("marker.color")}" />
                <button type="button" data-tint-reset title="${t("tip.mk.colorReset")}">${t("marker.colorReset")}</button></div></div>
            <label class="chk mke-lock" title="${t("tip.wiz.lock")}"><input type="checkbox" class="sw" role="switch" data-lock/> <span>${icon("lock", 14)} ${t("wiz.locked")}</span></label>
            <label class="chk mke-lock" title="${t("tip.wiz.ts")}"><input type="checkbox" class="sw" role="switch" data-ts checked/> <span>${icon("clock", 14)} ${t("wiz.timestamp")}</span></label>
          </section>
        </div>
        ${
          hasAssign
            ? `${editPaneOpen("wze", "asg", false)}
          <section class="mke-sec">
            <div class="mke-grid">
              ${
                phaseSel
                  ? `<div class="mke-f"><label for="wz-phase">${t("phase.assign")}</label><select id="wz-phase" data-phase title="${t("tip.draw.phase")}">${ctx
                      .allPhases!.map((ph) => `<option value="${esc(ph.id)}"${ph.id === ctx.phaseId ? " selected" : ""}>${ph.builder ? "⚑ " : ""}${esc(ph.name)}</option>`)
                      .join("")}</select></div>`
                  : ""
              }
              ${ctx.layers ? `<div class="mke-f"><label>${t("wiz.layer")}</label>${layerSelectHtml("data-layer", ctx.layers, ctx.layerId)}</div>` : ""}
            </div>
            <div class="mke-f"><label>${t("phase.extra")}</label><div data-xphwrap>${xphHtml(ctx.phaseId ?? null)}</div></div>
            <label class="chk mke-lock" data-areaf title="${t("area.markerHint")}"><input type="checkbox" class="sw" role="switch" data-draw-area/> <span>${t("area.afterCreateMarker")}</span></label>
          </section>
        </div>`
            : ""
        }
      </div>
      <div class="mke-foot">
        <span class="grow"></span>
        <button type="button" class="primary" data-place disabled>${esc(submitLabel ?? t("wz.place"))}</button>
      </div>
    </div>`;
  host.appendChild(wrap);
  const dlg = wrap.querySelector<HTMLElement>(".wz")!;
  const q = <T extends HTMLElement>(sel: string) => dlg.querySelector<T>(sel)!;

  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    wrap.remove();
    ctx.onClose?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if ((e.target as HTMLElement | null)?.closest?.(".cbx-pop")) return; // Suche im Klappmenü schließt zuerst
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  q("[data-close]").addEventListener("click", close);
  wrap.addEventListener("mousedown", (e) => e.target === wrap && close());

  const prev = q<HTMLImageElement>("[data-prev]");
  // Kein PNG und milsymbol kann das Symbol auch nicht zeichnen (z. B. Wetter-Symbole): Platzhalter statt kaputtem Bild
  const watchMissing = (img: HTMLImageElement) =>
    img.addEventListener("error", () =>
      setTimeout(() => {
        if (img.dataset.msFallback && /\/assets\/app6d-icons\//.test(img.src)) img.classList.add("missing");
        if (img === prev) q<HTMLElement>(".wz-noimg").hidden = !img.classList.contains("missing");
      }, 0),
    );
  watchMissing(prev);
  dlg.querySelectorAll<HTMLImageElement>(".wz-aff img").forEach(watchMissing);
  const nameOut = q<HTMLElement>("[data-name]");
  const sidcOut = q<HTMLElement>("[data-sidc]");
  const echSel = q<HTMLSelectElement>("[data-ech]");
  const dirSel = q<HTMLSelectElement>("[data-dir]");
  const placeBtn = q<HTMLButtonElement>("[data-place]");
  echSel.value = echelon;
  dirSel.value = String(dir);

  // ── Vorschau + Anpassen ───────────────────────────────────────────────
  const paint = () => {
    const sidc = buildSidc();
    prev.hidden = !sidc;
    q<HTMLElement>(".wz-noimg").hidden = true;
    // Bild wird wiederverwendet: Rückfall-Markierung (installIconFallback) zurücksetzen, sonst bleibt es beim nächsten Symbol leer
    const setImg = (img: HTMLImageElement, src: string) => {
      if (img.getAttribute("src") === src) return;
      delete img.dataset.msFallback;
      img.classList.remove("missing");
      img.src = src;
    };
    if (sidc) setImg(prev, iconSrc(sidc, 96));
    nameOut.textContent = entry ? translate(entry.name) : "";
    sidcOut.textContent = sidc;
    // Ohne Symbol oder beim Wechseln: Auswahl; sonst steht der Marker in der Mitte, die Felder an ihrer Stelle am Symbol
    const stage = !!entry && !picking;
    q("[data-pickview]").hidden = stage;
    q("[data-stageview]").hidden = !stage;
    q("[data-tostage]").hidden = !entry;
    if (entry) q("[data-tostage-t]").textContent = translate(entry.name);
    placeBtn.disabled = !entry;
    dlg.querySelectorAll<HTMLButtonElement>("[data-aff]").forEach((b) => {
      const on = b.dataset.aff === aff;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
      const img = b.querySelector("img")!;
      if (entry && !b.closest(".wz-aff-pick")) setImg(img, iconSrc(withAffiliation(entry.sidc, b.dataset.aff!), 26));
    });
    q("[data-dirf]").hidden = quickBtn?.needsDirection === false;
    const areaF = dlg.querySelector<HTMLElement>("[data-areaf]");
    if (areaF) areaF.hidden = !!entry?.isMultiPointLine;
  };
  const MOD_KEY: Record<string, keyof SidcModifiers> = { modifier1: "m1", modifier2: "m2", modifier3: "m3", modifier4: "m4" };
  const paintMods = () => {
    const md: Record<string, ModifierOption[]> | null =
      (entry && mods && entry.subCategory && (mods as ModifierCatalog)[entry.subCategory]) || null;
    for (const g of ["modifier1", "modifier2", "modifier3", "modifier4"]) {
      const key = MOD_KEY[g];
      const slot = q<HTMLElement>(`[data-modslot="${key}"]`);
      const opts = md?.[g] ?? [];
      const cur = modSel[key] ?? 0;
      slot.innerHTML = opts.length
        ? `<div class="mke-f" title="${t("wiz." + g)} – ${t("tip.wz." + key)}"><label>${key === "m4" ? t("wz.lbl.m4") : t("wiz." + g)}</label><select data-mod="${key}" aria-label="${t("wiz." + g)}">
            <option value="0">—</option>
            ${opts.map((o) => `<option value="${o.code}" ${o.code === cur ? "selected" : ""}>${esc(o.description)}</option>`).join("")}
          </select></div>`
        : "";
      const sel = slot.querySelector<HTMLSelectElement>("select");
      if (!sel) continue;
      sel.addEventListener("change", () => {
        modSel[key] = Number(sel.value) || 0; // 0 setzt die Stelle aktiv zurück
        paint();
      });
      enhanceSelect(sel);
    }
  };
  /** Neues Symbol gewählt (QuickMenü, Katalog oder SIDC-Nummer). */
  // Zusatzfelder passend zum gewählten Symbol; Getipptes bleibt beim Wechsel erhalten
  let ampValues: Extras = {};
  const setEntry = (e: CatalogEntry | null, btn: QuickMenuButton | null = null) => {
    const changed = e !== entry;
    if (changed) {
      const wrap = dlg.querySelector<HTMLElement>("[data-ampwrap]")!;
      ampValues = readExtras(wrap, ampValues);
      wrap.innerHTML = e && !ctx.edit ? extrasHtml(e.sidc, ampValues) : "";
      wrap.hidden = !wrap.innerHTML;
    }
    entry = e;
    quickBtn = btn;
    if (e) picking = false;
    if (changed) modSel = {};
    if (e && !lockTouched) q<HTMLInputElement>("[data-lock]").checked = !!e.defaultLocked;
    if (e && !tsTouched) q<HTMLInputElement>("[data-ts]").checked = e.defaultTimestampVisible !== false;
    paintMods();
    paint();
  };

  dlg.querySelectorAll<HTMLButtonElement>("[data-aff]").forEach((b) => {
    const all = [...b.parentElement!.querySelectorAll<HTMLButtonElement>("[data-aff]")];
    const i = all.indexOf(b);
    b.addEventListener("click", () => {
      aff = b.dataset.aff!;
      setMarkerItems();
      paint();
      quickApi?.refresh(); // QuickMenü zeigt den Zweig der neuen Fraktion
    });
    b.addEventListener("keydown", (e) => {
      if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      const n = all[(i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length];
      n.click();
      n.focus();
    });
  });
  echSel.addEventListener("change", () => {
    echelon = echSel.value;
    paint();
  });
  dirSel.addEventListener("change", () => (dir = Number(dirSel.value)));
  q<HTMLInputElement>("[data-lock]").addEventListener("change", () => (lockTouched = true));
  q<HTMLInputElement>("[data-ts]").addEventListener("change", () => (tsTouched = true));
  q<HTMLInputElement>("[data-tint]").addEventListener("input", (e) => (tint = (e.target as HTMLInputElement).value));
  q("[data-tint-reset]").addEventListener("click", () => {
    tint = "";
    q<HTMLInputElement>("[data-tint]").value = "#000000";
  });

  // ── Katalog: Kategorie + Marker durchsuchbar ──────────────────────────
  let catKey = "";
  // Marker der Kategorie als Kacheln; das Suchfeld filtert (jedes Wort muss in Name oder Kategorie vorkommen)
  const RESULT_MAX = 120;
  const resHost = q<HTMLElement>("[data-results]");
  const resInfo = q<HTMLElement>("[data-results-info]");
  const qIn = q<HTMLInputElement>("[data-q]");
  const norm = (x: string) => x.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  let shown: CatalogEntry[] = [];
  function setMarkerItems(): void {
    const words = norm(qIn.value).split(/\s+/).filter(Boolean);
    const src = catKey ? pickCats.filter((c) => c.key === catKey) : pickCats;
    const hits: { e: CatalogEntry; cat: string }[] = [];
    for (const c of src)
      for (const e of c.entries) {
        const hay = norm(`${translate(e.name)} ${e.name} ${c.label}`);
        if (words.every((w) => hay.includes(w))) hits.push({ e, cat: c.label });
      }
    shown = hits.slice(0, RESULT_MAX).map((h) => h.e);
    resHost.innerHTML = hits
      .slice(0, RESULT_MAX)
      .map(
        ({ e, cat }, i) =>
          `<button type="button" role="listitem" class="wz-qbtn has-ic${e === entry ? " active" : ""}" data-ri="${i}" title="${esc(cat)}">` +
          `<img alt="" width="24" height="24" src="${iconSrc(withAffiliation(e.sidc, aff), 24)}"/><span>${esc(translate(e.name))}</span></button>`,
      )
      .join("");
    resInfo.hidden = hits.length > 0 && hits.length <= RESULT_MAX;
    resInfo.textContent = !hits.length
      ? t("wz.noHits")
      : t("wz.moreHits").replace("{n}", String(RESULT_MAX)).replace("{total}", String(hits.length));
  }
  resHost.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-ri]");
    const e = b ? shown[Number(b.dataset.ri)] : undefined;
    if (!e) return;
    resHost.querySelectorAll(".active").forEach((x) => x.classList.remove("active"));
    b!.classList.add("active");
    setEntry(e);
    markQuick(null);
  });
  qIn.addEventListener("input", () => setMarkerItems());
  qIn.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && shown.length) {
      ev.preventDefault();
      resHost.querySelector<HTMLElement>("[data-ri]")?.click(); // erster Treffer
    }
  });
  const catBox = combobox(
    [{ value: "", label: t("wiz.builder.allCats") }, ...pickCats.map((c) => ({ value: c.key, label: c.label, sub: `${c.entries.length}` }))],
    { placeholder: t("wiz.catalog") },
    (v) => {
      catKey = v;
      setMarkerItems();
    },
  );
  q('[data-slot="cat"]').replaceWith(catBox.el);
  catBox.set("");
  setMarkerItems();
  const syncCatalog = () => {
    if (!entry) return;
    const cat = pickCats.find((c) => c.entries.includes(entry!));
    catKey = cat?.key ?? "";
    catBox.set(catKey);
    setMarkerItems();
  };

  // SIDC-Nummer → nächstpassender Marker, übernehmen und gleich platzieren
  const sidcIn = q<HTMLInputElement>("[data-sidcin]");
  const sidcGo = () => {
    const hit = matchSidcInput(cats, sidcIn.value);
    if (!hit) {
      sidcIn.classList.add("invalid");
      return;
    }
    if (hit.aff) aff = hit.aff;
    if (hit.echelon) echelon = echSel.value = hit.echelon;
    setEntry(hit.entry);
    if (hit.mods) {
      modSel = { ...hit.mods };
      paintMods();
      paint();
    }
    syncCatalog();
    markQuick(null);
    place();
  };
  q("[data-sidcgo]").addEventListener("click", sidcGo);
  sidcIn.addEventListener("input", () => sidcIn.classList.remove("invalid"));
  sidcIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sidcGo();
    }
  });

  // ── QuickMenü ─────────────────────────────────────────────────────────
  const quickHost = q<HTMLElement>("[data-srcpane=quick]");
  function markQuick(btnEl: HTMLElement | null): void {
    quickHost.querySelectorAll(".wz-qbtn.active").forEach((b) => b.classList.remove("active"));
    btnEl?.classList.add("active");
  }
  const quickApi = quick
    ? renderQuick(quickHost, quick.categoryRows.flatMap((r) => r.categories), cats, (e, identity, btn, el) => {
      if (identity) aff = IDENTITY_TO_AFFILIATION[identity] ?? aff;
      setEntry(e, btn);
      syncCatalog();
      markQuick(el);
    }, (identity) => {
      aff = IDENTITY_TO_AFFILIATION[identity] ?? aff;
      setMarkerItems();
      paint();
    }, () => aff)
    : null;

  q("[data-change]").addEventListener("click", () => {
    picking = true;
    paint();
    (dlg.querySelector<HTMLElement>("[data-srcpane]:not([hidden]) button, [data-srcpane]:not([hidden]) .cbx-trigger") ?? null)?.focus();
  });
  q("[data-tostage]").addEventListener("click", () => {
    picking = false;
    paint();
    q<HTMLElement>("[data-change]").focus();
  });
  const showSrc = (v: "quick" | "builder") => {
    src = v;
    dlg.querySelectorAll<HTMLButtonElement>("[data-src]").forEach((b) => {
      b.classList.toggle("active", b.dataset.src === v);
      b.setAttribute("aria-pressed", String(b.dataset.src === v));
    });
    dlg.querySelectorAll<HTMLElement>("[data-srcpane]").forEach((p) => (p.hidden = p.dataset.srcpane !== v));
  };
  dlg.querySelectorAll<HTMLButtonElement>("[data-src]").forEach((b) => b.addEventListener("click", () => showSrc(b.dataset.src as "quick" | "builder")));
  showSrc(src);

  // ── Platzieren ────────────────────────────────────────────────────────
  function place(): void {
    if (!entry) return;
    const lock = q<HTMLInputElement>("[data-lock]").checked;
    const ts = q<HTMLInputElement>("[data-ts]").checked;
    const dirOn = quickBtn?.needsDirection !== false;
    if (!ctx.edit) saveLast({ tab: src, aff });
    onPick({
      sidc: buildSidc(),
      unit_text: q<HTMLInputElement>("[data-unit]").value,
      ai_text: q<HTMLInputElement>("[data-ai]").value,
      extras: readExtras(q<HTMLElement>("[data-ampwrap]")),
      layer_id: dlg.querySelector<HTMLSelectElement>("[data-layer]")?.value || null,
      phase_id: dlg.querySelector<HTMLSelectElement>("[data-phase]")?.value || ctx.phaseId || null,
      extra_phase_ids: readPhaseMulti(dlg, "data-xphases"),
      locked: lock,
      timestamp_visible: ts,
      rotation_degrees: dirOn ? dir : -1,
      tint,
      is_multipoint: !!entry.isMultiPointLine,
      max_line_points: entry.maxLinePoints ?? 0,
      draw_area: !!dlg.querySelector<HTMLInputElement>("[data-draw-area]")?.checked && !entry.isMultiPointLine,
    });
    close();
  }
  placeBtn.addEventListener("click", place);

  // Hauptphase gewechselt → Zusatzphasen passend zur Ebene (Spieler/Missionsbau) neu aufbauen
  dlg.querySelector<HTMLSelectElement>("[data-phase]")?.addEventListener("change", (ev) => {
    const pid = (ev.target as HTMLSelectElement).value || null;
    const keep = readPhaseMulti(dlg, "data-xphases").filter((x) => x !== pid);
    dlg.querySelector<HTMLElement>("[data-xphwrap]")!.innerHTML = xphHtml(pid, keep);
  });

  // Bestehender Marker: Symbol, Fraktion, Größenordnung, Modifikatoren, Texte und Richtung übernehmen
  if (ctx.edit) {
    const ed = ctx.edit;
    const s = ed.sidc.padEnd(20, "0");
    const all = cats.flatMap((c) => c.entries);
    const e =
      all.find((x) => x.sidc.slice(4, 6) === s.slice(4, 6) && x.sidc.slice(10, 16) === s.slice(10, 16)) ??
      matchSidcInput(cats, s)?.entry;
    if (e) {
      aff = s[3];
      if ([...echSel.options].some((o) => o.value === s.slice(8, 10))) echelon = echSel.value = s.slice(8, 10);
      setEntry(e);
      modSel = { m4: Number(s[6]) || 0, m3: Number(s[7]) || 0, m1: Number(s.slice(16, 18)) || 0, m2: Number(s.slice(18, 20)) || 0 };
      syncCatalog();
    }
    q<HTMLInputElement>("[data-unit]").value = ed.unit_text;
    q<HTMLInputElement>("[data-ai]").value = ed.ai_text;
    dir = ed.rotation_degrees;
    if ([...dirSel.options].some((o) => o.value === String(dir))) dirSel.value = String(dir);
  }

  paintMods();
  paint();
  wireEditTabs(dlg);
}

/** QuickMenü als Kachelraster mit Brotkrumen-Zurück; Gruppen tragen einen Pfeil, Marker nicht. */
function renderQuick(
  host: HTMLElement,
  categories: QuickMenuCategory[],
  cats: CatalogCategory[],
  pick: (e: CatalogEntry, identity: string | null, btn: QuickMenuButton, el: HTMLElement) => void,
  onIdentity: (identity: string) => void,
  getAff: () => string,
): { refresh: () => void } {
  const isMain = (label: string) => /^\s*main\s*$/i.test(label);
  const head = (crumb: string, back: (() => void) | null) => {
    host.innerHTML = "";
    if (!back) return;
    const bar = document.createElement("div");
    bar.className = "wz-crumb";
    bar.innerHTML = `<button type="button" class="wz-back">${icon("back", 14)}<span>${t("common.back")}</span></button><span class="wz-crumb-t">${esc(crumb)}</span>`;
    bar.querySelector("button")!.addEventListener("click", back);
    host.appendChild(bar);
  };
  const tile = (label: string, group: boolean, sidc?: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "wz-qbtn" + (group ? " group" : "") + (sidc ? " has-ic" : "");
    b.innerHTML = `${sidc ? `<img alt="" width="24" height="24" src="${iconSrc(withAffiliation(sidc, getAff()), 24)}"/>` : ""}<span>${esc(label)}</span>${group ? icon("chevron", 14) : ""}`;
    return b;
  };
  const grid = () => {
    const g = document.createElement("div");
    g.className = "wz-qgrid";
    host.appendChild(g);
    return g;
  };

  const renderButtons = (rows: QuickMenuRow[], identity: string | null, crumb: string, back: (() => void) | null) => {
    // Ebene mit nur einer Gruppe → direkt hineinspringen (Punkt „Main"/leere Zwischenstufen)
    const flat = rows.flatMap((r) => r.buttons);
    if (flat.length === 1 && flat[0].isGroup && flat[0].nestedRows.length) {
      renderButtons(flat[0].nestedRows, identity, crumb, back);
      return;
    }
    head(crumb, back);
    // Ein Raster: zuerst Gruppen mit Untermenü, dann Marker – jeweils alphabetisch
    const items = flat
      .map((btn) => ({ btn, label: translate(btn.buttonLanguageKey) || btn.markerDescription, group: btn.isGroup && btn.nestedRows.length > 0 }))
      .filter((x) => x.group || !isMain(x.label))
      .sort((a, b) => Number(b.group) - Number(a.group) || a.label.localeCompare(b.label, undefined, { sensitivity: "base", numeric: true }));
    const g = grid();
    for (const { btn, label, group } of items) {
      const hit = group ? undefined : findEntry(cats, btn.markerDescription);
      const b = tile(label, group, hit?.sidc);
      b.addEventListener("click", () => {
        if (group) {
          renderButtons(btn.nestedRows, identity, label, () => renderButtons(rows, identity, crumb, back));
        } else if (hit) {
          pick(hit, identity, btn, b);
        } else {
          toast(`${t("wiz.notInCatalog")}: ${btn.markerDescription}`, { kind: "warn" });
        }
      });
      g.appendChild(b);
    }
  };

  const openSubs = (cat: QuickMenuCategory, back: (() => void) | null) => {
    const ident = cat.setsIdentity ? cat.identity : null;
    if (ident) onIdentity(ident);
    const catLabel = translate(cat.buttonLanguageKey || cat.categoryName);
    const subs = cat.subCategories.filter((s) => !isMain(translate(s.buttonLanguageKey || s.subCategoryName)));
    const eff = subs.length ? subs : cat.subCategories;
    if (eff.length === 1) {
      renderButtons(eff[0].rows, ident, catLabel, back);
      return;
    }
    head(catLabel, back);
    const g = grid();
    const subLabel = (x: (typeof eff)[number]) => translate(x.buttonLanguageKey || x.subCategoryName);
    for (const sub of [...eff].sort((a, b) => subLabel(a).localeCompare(subLabel(b), undefined, { sensitivity: "base", numeric: true }))) {
      const label = translate(sub.buttonLanguageKey || sub.subCategoryName);
      const sb = tile(label, true);
      sb.addEventListener("click", () => renderButtons(sub.rows, ident, label, () => openSubs(cat, back)));
      g.appendChild(sb);
    }
  };

  // Fraktion steht oben im Dialog (wie beim Katalog): Wurzel = Zweig der gewählten Fraktion,
  // Kategorien ohne eigene Fraktion folgen als Kacheln.
  const facOf = (c: QuickMenuCategory) => (c.setsIdentity ? IDENTITY_TO_AFFILIATION[c.identity] : undefined);
  const top = () => {
    const cur = categories.find((c) => facOf(c) === getAff());
    if (cur) {
      openSubs(cur, null);
      const rest = categories.filter((c) => !facOf(c));
      if (rest.length) {
        const g = grid();
        for (const cat of rest) {
          const b = tile(translate(cat.buttonLanguageKey || cat.categoryName), true);
          b.classList.add("cat");
          b.addEventListener("click", () => openSubs(cat, top));
          g.appendChild(b);
        }
      }
      return;
    }
    if (categories.length === 1) {
      openSubs(categories[0], top);
      return;
    }
    head("", null);
    const g = grid();
    for (const cat of categories) {
      const b = tile(translate(cat.buttonLanguageKey || cat.categoryName), true);
      b.classList.add("cat");
      b.addEventListener("click", () => openSubs(cat, top));
      g.appendChild(b);
    }
  };
  top();
  return { refresh: top };
}
