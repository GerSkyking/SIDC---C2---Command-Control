// Zusatzfelder des SIDC-Frameworks (Buchstaben nach APP-6): welche ein Marker hat, Formular und Anzeige.
import { pubMode } from "../pubmode";
import { esc } from "../esc";
import { t } from "../i18n";
import { loadAllMarkers } from "./catalog";

export interface Extras {
  quantity?: string;
  equipmentType?: string;
  speed?: string;
  altitude?: string;
  country?: string;
  combatEffectiveness?: string;
  staffComments?: string;
  reinforced?: boolean;
  reduced?: boolean;
}
type Key = keyof Extras;
type TextKey = Exclude<Key, "reinforced" | "reduced">;

// Bit = Feld in ESIDC_MarkerField (Framework)
const FIELDS: { key: Key; bit: number }[] = [
  { key: "quantity", bit: 1 },
  { key: "equipmentType", bit: 15 },
  { key: "speed", bit: 19 },
  { key: "altitude", bit: 17 },
  { key: "combatEffectiveness", bit: 7 },
  { key: "country", bit: 28 },
  { key: "staffComments", bit: 4 },
  { key: "reinforced", bit: 3 },
  { key: "reduced", bit: 3 },
];

// Stand SIDC-Framework Configs/SIDC_AppendixConfig.conf; ein hochgeladener Katalog geht vor
const MASKS: Record<string, number> = {
  B_SPACE: 9097264, C_AIR: 9097264, D_LAND: 279704255, E_SURFACE: 8966192, F_SUBSURFACE: 8572976,
  G_ACTIVITIES: 268505136, H_POINT: 65568, H_LINE: 114720, H_AREA: 114721, H_CBRN: 114738,
  H_TARGET: 114720, H_TACTICS: 114720, H_BASE: 114720, SPECIAL: 65584,
};

interface AppendixCatalog {
  appendices?: Record<string, { markerKeys?: string[] }>;
}
const appendixBySidc = new Map<string, string>();
let uploaded: AppendixCatalog = {};
let ready: Promise<void> | null = null;
const sidcKey = (sidc: string): string => sidc.slice(4, 6) + sidc.slice(10, 16);

export function loadAmplifiers(): Promise<void> {
  ready ??= (async () => {
    const url = pubMode.token ? `/api/public/${pubMode.token}/catalog/appendix` : "/api/catalog/appendix";
    uploaded = await fetch(url).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    for (const c of (await loadAllMarkers()) ?? [])
      for (const e of c.entries) if (e.appendix && !appendixBySidc.has(sidcKey(e.sidc))) appendixBySidc.set(sidcKey(e.sidc), e.appendix);
  })();
  return ready;
}

/** Felder dieses Markers. Unbekannte Gruppe = alle erlaubt (so verhält sich auch das Framework). */
export function allowedExtras(sidc: string): Key[] {
  const name = appendixBySidc.get(sidcKey(sidc)) ?? "";
  const keys = uploaded.appendices?.[name]?.markerKeys;
  const mask = MASKS[name];
  return FIELDS.filter((f) => (keys ? keys.includes(f.key) : mask === undefined || mask & (1 << f.bit))).map((f) => f.key);
}

const label = (k: Key): string => t("amp." + k);

/** Formularfelder; ``values`` füllt vorhandene Angaben vor. */
export function extrasHtml(sidc: string, values: Extras = {}): string {
  const keys = allowedExtras(sidc);
  if (!keys.length) return "";
  const text = keys.filter((k): k is TextKey => k !== "reinforced" && k !== "reduced").map((k) =>
    `<div class="mke-f"><label>${label(k)}</label><input data-amp="${k}" maxlength="${k === "staffComments" ? 255 : 64}" value="${esc(values[k] ?? "")}" aria-label="${label(k)}" /></div>`);
  const flags = keys.filter((k) => k === "reinforced" || k === "reduced").map((k) =>
    `<label class="amp-flag"><input type="checkbox" data-amp="${k}" ${values[k] ? "checked" : ""}/> ${label(k)}</label>`);
  return `<details class="amp-fields" ${Object.keys(values).length ? "open" : ""}><summary>${t("amp.title")}</summary>
    <div class="mke-grid">${text.join("")}</div>${flags.length ? `<div class="amp-flags">${flags.join("")}</div>` : ""}</details>`;
}

/** Eingaben lesen; Felder ohne Eingabe im Formular behalten ihren bisherigen Wert. */
export function readExtras(root: ParentNode, before: Extras = {}): Extras {
  const out: Record<string, string | boolean> = { ...(before as Record<string, string | boolean>) };
  root.querySelectorAll<HTMLInputElement>("[data-amp]").forEach((el) => {
    const value = el.type === "checkbox" ? el.checked : el.value.trim();
    if (value) out[el.dataset.amp!] = value;
    else delete out[el.dataset.amp!];
  });
  return out as Extras;
}

/** Kurzzeile für die Karte: nur die dauerhaft sichtbaren Felder (Land und Stabskommentar stehen in der Info). */
export function extrasLine(x: Extras | null | undefined): string {
  if (!x) return "";
  const strength = x.reinforced && x.reduced ? "(±)" : x.reinforced ? "(+)" : x.reduced ? "(−)" : "";
  return [x.quantity ? `${x.quantity}×` : "", x.equipmentType, x.speed, x.altitude, x.combatEffectiveness, strength]
    .filter(Boolean).join(" · ");
}

/** [Beschriftung, Wert] für Infokarten. */
export function extrasRows(x: Extras | null | undefined): [string, string][] {
  return FIELDS.filter((f) => x?.[f.key]).map((f) => [label(f.key), x![f.key] === true ? "✓" : String(x![f.key])]);
}
