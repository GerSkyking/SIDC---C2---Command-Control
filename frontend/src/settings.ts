import { isPublic } from "./pubmode";
// Einstellungs-Menü: Theme + Tastenkürzel. Keybinds werden PRO NUTZER auf dem
// Server gespeichert (me.ui_settings.keybinds); localStorage dient nur als Cache.
import { initUiStore } from "./uiStore";
import { api, type Me } from "./api";
import { mountNotifySettings } from "./notifySettings";
import { getLang, setLang, t, type Lang } from "./i18n";
import { mountAccountLinks } from "./bridgeUi";
import { icon } from "./icons";
import { hoverHint, paletteSwitch, themeSwitch, wirePaletteSwitch, wireThemeSwitch } from "./ui";
import { a11yModal, confirmDialog, promptDialog, toast, toastError } from "./notify";
import { esc } from "./esc";

export type HotAction =
  | "undo"
  | "redo"
  | "mapMove"
  | "point"
  | "line"
  | "dot"
  | "markermove"
  | "measure"
  | "erase"
  | "text"
  | "fav"
  | "place"
  | "phasePrev"
  | "phaseNext"
  | "notes"
  | "cut"
  | "copy"
  | "paste"
  | "north"
  | "info";

export const HOT_ORDER: HotAction[] = [
  "mapMove",
  "point",
  "line",
  "dot",
  "markermove",
  "measure",
  "erase",
  "text",
  "fav",
  "place",
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "phasePrev",
  "phaseNext",
  "notes",
  "north",
  "info",
];

const DEFAULTS: Record<HotAction, string> = {
  mapMove: "w",
  point: "a",
  line: "d",
  dot: "p",
  markermove: "m",
  measure: "f",
  erase: "s",
  text: "t",
  fav: "r",
  place: " ",
  undo: "q",
  redo: "e",
  cut: "x",
  copy: "c",
  paste: "v",
  phasePrev: "arrowleft",
  phaseNext: "arrowright",
  notes: "y",
  north: "n",
  info: "i",
};

const ALLOWED_SPECIAL = [" ", "arrowup", "arrowdown", "arrowleft", "arrowright"];
const CACHE_KEY = "sidc_keybinds";

let binds: Record<HotAction, string> = { ...DEFAULTS };
let currentMe: Me | null = null;

function normalizeStored(raw: unknown): Record<HotAction, string> {
  const out = { ...DEFAULTS };
  if (raw && typeof raw === "object") {
    for (const a of HOT_ORDER) {
      const v = (raw as Record<string, unknown>)[a];
      if (typeof v === "string") out[a] = v;
    }
    // Umzug auf die neuen Standardtasten (s = Radierer, f = Lineal), solange der Nutzer sie nicht selbst vergeben hat
    if (typeof (raw as Record<string, unknown>).erase !== "string") {
      if (out.markermove === "s") out.markermove = "m";
      if (out.fav === "f") out.fav = "r";
      if (out.measure === "r") out.measure = "f";
    }
  }
  return out;
}

export function initSettings(me: Me): void {
  currentMe = me;
  initUiStore(me);
  mapPrefs = null; // neu aus den Nutzer-Einstellungen laden
  applyTopbarScale(getTopbarScale());
  const fromServer = (me.ui_settings as Record<string, unknown> | undefined)?.keybinds;
  if (fromServer) {
    binds = normalizeStored(fromServer);
  } else {
    try {
      binds = normalizeStored(JSON.parse(localStorage.getItem(CACHE_KEY) || "null"));
    } catch {
      binds = { ...DEFAULTS };
    }
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(binds));
  } catch {
    /* ignore */
  }
}

// ── Karten-Einstellungen pro Nutzer (Sat-Anpassung, Strassenfarben, Orte-Gruppen) ──
export interface MapPrefs {
  sat: { brightness: number; contrast: number; saturation: number };
  road: Record<string, string>;
  hiddenGroups: string[];
}
const MAP_KEY = "sidc_mapprefs";
let mapPrefs: MapPrefs | null = null;
let mapSaveTimer = 0;

function readJson(key: string): Record<string, unknown> | null {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    return null;
  }
}

export function getMapPrefs(): MapPrefs {
  if (mapPrefs) return mapPrefs;
  type Raw = { sat?: object; road?: Record<string, string>; hiddenGroups?: unknown };
  const server = (currentMe?.ui_settings as Record<string, unknown> | undefined)?.map as Raw | undefined;
  // Fallback: Cache bzw. frühere Browser-Einstellungen
  const raw: Raw = server ?? (readJson(MAP_KEY) as Raw | null) ?? {
    sat: readJson("sidc_satadjust") ?? {},
    road: (readJson("sidc_roadcolors") as Record<string, string> | null) ?? {},
  };
  mapPrefs = {
    sat: { brightness: 0, contrast: 0, saturation: 0, ...(raw.sat ?? {}) },
    road: { ...(raw.road ?? {}) },
    hiddenGroups: Array.isArray(raw.hiddenGroups) ? (raw.hiddenGroups as string[]) : [],
  };
  return mapPrefs;
}

export function saveMapPrefs(p: MapPrefs): void {
  mapPrefs = p;
  try {
    localStorage.setItem(MAP_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
  window.clearTimeout(mapSaveTimer);
  mapSaveTimer = window.setTimeout(() => void api.saveSettings({ map: p }).catch(() => {}), 500);
}

// Plan-spezifische Abschnitte im Zahnrad-Menü (nur solange ein Plan offen ist)
const sections = new Map<string, (host: HTMLElement) => void>();
export function registerSettingsSection(key: string, fn: (host: HTMLElement) => void): () => void {
  sections.set(key, fn);
  return () => void sections.delete(key);
}

// ── Topbar-Größe (pro Nutzer) ──
const TB_KEY = "sidc_tbscale";
export function getTopbarScale(): number {
  const v = Number((currentMe?.ui_settings as Record<string, unknown> | undefined)?.topbar_scale ?? localStorage.getItem(TB_KEY));
  return v >= 0.7 && v <= 1.6 ? v : 1;
}
export function applyTopbarScale(v: number): void {
  document.documentElement.style.setProperty("--tb-scale", String(v));
}

export function getKeybinds(): Record<HotAction, string> {
  return binds;
}

function persist(): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(binds));
  } catch {
    /* ignore */
  }
  void api.saveSettings({ keybinds: binds }).catch(() => {});
}

export function keyLabel(k: string): string {
  if (!k) return "—";
  return (
    {
      " ": "Space",
      arrowup: "↑",
      arrowdown: "↓",
      arrowleft: "←",
      arrowright: "→",
    }[k] ?? k.toUpperCase()
  );
}

export function actionForKey(ev: KeyboardEvent): HotAction | null {
  const el = ev.target as HTMLElement | null;
  if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return null;
  if (el && el.isContentEditable) return null;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;
  const k = ev.key === " " ? " " : ev.key.toLowerCase();
  for (const a of HOT_ORDER) if (binds[a] === k) return a;
  return null;
}

function hotLabels(): Record<HotAction, string> {
  return {
    mapMove: t("tool.move"),
    point: t("tool.point"),
    line: t("tool.line"),
    dot: t("tool.dot"),
    markermove: t("tool.markermove"),
    measure: t("tool.measure"),
    erase: t("hot.erase"),
    text: t("tool.text"),
    fav: t("tool.fav"),
    place: t("tool.marker"),
    undo: t("edit.undo"),
    redo: t("edit.redo"),
    cut: t("hot.cut"),
    copy: t("hot.copy"),
    paste: t("hot.paste"),
    phasePrev: t("hot.phasePrev"),
    phaseNext: t("hot.phaseNext"),
    notes: t("hot.notes"),
    north: t("hot.north"),
    info: t("hot.info"),
  };
}

/** Aktuelle (ggf. angepasste) Tastenbelegung als Liste für das Hilfe-Overlay. */
export function hotkeyRows(): { label: string; key: string }[] {
  const L = hotLabels();
  return HOT_ORDER.map((a) => ({ label: L[a], key: keyLabel(binds[a]) }));
}

// Gruppen für die Anzeige der Tastenkürzel (Reihenfolge wie HOT_ORDER)
const HOT_GROUPS: { key: string; actions: HotAction[] }[] = [
  { key: "settings.kbTools", actions: ["mapMove", "point", "line", "dot", "markermove", "erase", "measure", "text", "fav", "place"] },
  { key: "settings.kbEdit", actions: ["undo", "redo", "cut", "copy", "paste"] },
  { key: "settings.kbPhases", actions: ["phasePrev", "phaseNext", "notes"] },
  { key: "settings.kbMap", actions: ["north", "info"] },
];
const KEY_DETAILS: Partial<Record<HotAction, string>> = {
  point: "tool.point", line: "tool.line", dot: "tool.dot", markermove: "tool.markermove",
  measure: "tool.measure", text: "tool.text", erase: "tool.erase",
};

export type SettingsTab = "account" | "display" | "keys" | "notify" | "map";
const TABS: { id: SettingsTab; icon: string; label: string }[] = [
  { id: "account", icon: "users", label: "settings.tabAccount" },
  { id: "display", icon: "monitor", label: "settings.tabDisplay" },
  { id: "keys", icon: "keyboard", label: "settings.keybinds" },
  { id: "notify", icon: "bell", label: "ntf.title" },
  { id: "map", icon: "map", label: "settings.map" },
];

document.addEventListener("click", (e) => {
  const el = (e.target as HTMLElement | null)?.closest?.("[data-open-account], [data-open-settings]");
  if (!el) return;
  // data-open-settings="map" usw. öffnet direkt diesen Reiter, ohne Wert „Darstellung“
  const want = el.getAttribute("data-open-settings") as SettingsTab | null;
  const ok: SettingsTab[] = ["account", "display", "keys", "notify", "map"];
  openSettings(el.hasAttribute("data-open-account") ? "account" : want && ok.includes(want) ? want : "display");
});

export function openSettings(tab: SettingsTab): void {
  const back = document.createElement("div");
  back.className = "edit-modal";
  // Öffentlicher Link (ohne Konto): alles, was im Browser bleibt – kein Konto, keine Benachrichtigungen
  const guest = isPublic();
  const tabs = TABS.filter((x) =>
    (x.id !== "map" || sections.size > 0) && !(guest && (x.id === "account" || x.id === "notify")));
  const active = tabs.find((x) => x.id === tab)?.id ?? tabs[0]?.id ?? "display";

  const LABEL = hotLabels();
  // Tastenkürzel: eine Gruppe zur Zeit (Untertabs), Zeilen zweispaltig – so passt jede Gruppe ohne Scrollen.
  let kbGroup = 0;
  const rows = () =>
    HOT_GROUPS[kbGroup].actions
      .map(
        (a) => `<div class="set-row">
        <span class="kb-action">${esc(KEY_DETAILS[a] && a !== "erase" ? t("hot.short." + a) : LABEL[a])}</span>
        ${KEY_DETAILS[a] ? `<div class="kb-hint" data-kb-hint="${a}"></div>` : ""}
        <button class="kb-key" data-kb="${a}" title="${t("tip.set.kbKey")}">${keyLabel(binds[a])}</button>
      </div>`,
      )
      .join("");

  const lang = getLang();
  back.innerHTML = `<div class="card set-card ws-palette">
    <div class="row set-head"><h1 style="flex:1">${icon("settings")} ${t("settings.title")}</h1>
      <button class="icon-btn" data-x title="${t("common.close")}">${icon("x")}</button></div>
    <div class="set-layout${tabs.length < 2 ? " set-single" : ""}">
      <div class="set-tabs" role="tablist" aria-label="${t("settings.title")}">
        ${tabs.map((x) => `<button type="button" class="set-tab" role="tab" id="set-tab-${x.id}" data-tab="${x.id}" aria-controls="set-panel-${x.id}">${icon(x.icon, 16)}<span data-label="${t(x.label)}">${t(x.label)}</span></button>`).join("")}
      </div>
      <div class="set-panels">
        <section class="set-panel" role="tabpanel" id="set-panel-account" aria-labelledby="set-tab-account">
          <h4><label for="set-dname">${t("settings.displayName")}</label></h4>
          <input id="set-dname" maxlength="64" value="${esc(currentMe?.display_name ?? "")}"
            placeholder="${esc(currentMe?.username ?? "")}" style="width:100%" ${currentMe?.name_locked ? 'disabled title="' + t("settings.displayNameLocked") + '"' : ""} />
          <p class="muted set-hint">${t("settings.displayNameHint")}</p>
          <div id="set-links"></div>
          <div ${currentMe?.roles?.some((r) => r !== "player") ? "" : "hidden"}>
          <h4>${t("tok.title")}</h4>
          <p class="muted set-hint">${t("tok.hint")}</p>
          <div id="tokBox"></div>
          <div class="row set-tok-new">
            <input id="tok-name" maxlength="64" placeholder="${esc(t("tok.name"))}" aria-label="${esc(t("tok.name"))}" />
            <select id="tok-days" title="${t("tip.set.tokDays")}" aria-label="${t("tip.set.tokDays")}">
              <option value="">${t("tok.never")}</option>
              <option value="30">30 ${t("tok.days")}</option>
              <option value="90">90 ${t("tok.days")}</option>
              <option value="365">365 ${t("tok.days")}</option>
            </select>
            <button id="tok-create">${t("tok.create")}</button>
          </div>
          </div>
          <div class="set-danger">
            <h4>${t("settings.myData")}</h4>
            <div class="row" style="gap:.5rem;flex-wrap:wrap">
              <button data-export title="${t("tip.set.export")}">${icon("download", 16)} ${t("settings.exportData")}</button>
              <button class="danger" data-delacc>${t("settings.deleteAccount")}</button>
            </div>
          </div>
        </section>
        <section class="set-panel" role="tabpanel" id="set-panel-display" aria-labelledby="set-tab-display">
          <h4><label for="set-tb">${t("settings.topbarScale")}</label></h4>
          <div class="row"><input type="range" id="set-tb" min="70" max="160" step="5" value="${Math.round(getTopbarScale() * 100)}" style="flex:1" title="${t("tip.set.topbar")}" />
            <span id="set-tbv" class="muted">${Math.round(getTopbarScale() * 100)}%</span></div>
          <h4>${t("theme.label")}</h4>
          ${themeSwitch()}
          <h4 class="palette-row" data-pal-head>${t("palette.label")}</h4>
          ${paletteSwitch()}
          <h4><label for="set-lang">${t("settings.language")}</label></h4>
          <select id="set-lang">
            <option value="de" ${lang === "de" ? "selected" : ""}>Deutsch</option>
            <option value="en" ${lang === "en" ? "selected" : ""}>English</option>
          </select>
          <p class="muted set-hint">${t("settings.languageHint")}</p>
        </section>
        <section class="set-panel" role="tabpanel" id="set-panel-keys" aria-labelledby="set-tab-keys">
          <p class="muted set-hint set-kb-hint">${t("settings.keybindsHint")}</p>
          <div class="set-kb-head">
            <div class="proj-tabs kb-subtabs" role="tablist" aria-label="${t("settings.keybinds")}">
              ${HOT_GROUPS.map((g, i) => `<button type="button" class="proj-tab${i === 0 ? " active" : ""}" role="tab" data-kbg="${i}" aria-selected="${i === 0}" aria-controls="kbRows" tabindex="${i === 0 ? 0 : -1}">${t(g.key)}</button>`).join("")}
            </div>
            <button data-reset title="${t("tip.set.kbReset")}">${t("settings.reset")}</button></div>
          <div id="kbRows" class="set-kb-list" role="tabpanel">${rows()}</div>
        </section>
        <section class="set-panel" role="tabpanel" id="set-panel-notify" aria-labelledby="set-tab-notify">
          <div id="notifyBox"></div>
        </section>
        ${sections.size ? `<section class="set-panel" role="tabpanel" id="set-panel-map" aria-labelledby="set-tab-map"><div id="setExtra"></div></section>` : ""}
      </div>
    </div>
  </div>`;

  const tabBtns = [...back.querySelectorAll<HTMLButtonElement>(".set-tab")];
  const panels = back.querySelector<HTMLElement>(".set-panels")!;
  const select = (id: SettingsTab, focus = false) => {
    for (const b of tabBtns) {
      const on = b.dataset.tab === id;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
      if (on) b.scrollIntoView({ block: "nearest", inline: "nearest" }); // mobil: Reiterleiste mitscrollen
    }
    back.querySelectorAll<HTMLElement>(".set-panel").forEach((p) => (p.hidden = p.id !== `set-panel-${id}`));
    panels.scrollTop = 0;
  };
  tabBtns.forEach((b, i) => {
    b.addEventListener("click", () => select(b.dataset.tab as SettingsTab));
    b.addEventListener("keydown", (e) => {
      const n = tabBtns.length;
      const j = ["ArrowDown", "ArrowRight"].includes(e.key) ? (i + 1) % n
        : ["ArrowUp", "ArrowLeft"].includes(e.key) ? (i - 1 + n) % n
        : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (j < 0) return;
      e.preventDefault();
      select(tabBtns[j].dataset.tab as SettingsTab, true);
    });
  });
  select(active);
  back.querySelector<HTMLSelectElement>("#set-lang")!.addEventListener("change", (e) =>
    setLang((e.target as HTMLSelectElement).value as Lang));
  if (!guest) mountAccountLinks(back.querySelector<HTMLElement>("#set-links")!);

  const close = () => {
    cancelGrab?.();
    back.remove();
    document.removeEventListener("keydown", onEsc, true);
  };
  let capturing: string | null = null;
  let cancelGrab: (() => void) | null = null;
  const onEsc = (e: KeyboardEvent) => {
    if (capturing) return;
    if (e.key === "Escape") close();
  };

  back.addEventListener("mousedown", (e) => {
    if (e.target === back && !capturing) close();
  });
  back.querySelector("[data-x]")!.addEventListener("click", close);
  wireThemeSwitch(back);
  wirePaletteSwitch(back);
  back.querySelector("[data-pal-head]")?.append(hoverHint(t("palette.hint")));

  const tb = back.querySelector<HTMLInputElement>("#set-tb")!;
  tb.addEventListener("input", () => {
    const v = Number(tb.value) / 100;
    back.querySelector("#set-tbv")!.textContent = `${tb.value}%`;
    applyTopbarScale(v);
  });
  tb.addEventListener("change", () => {
    const v = Number(tb.value) / 100;
    try {
      localStorage.setItem(TB_KEY, String(v));
    } catch {
      /* ignore */
    }
    if (currentMe) (currentMe.ui_settings ??= {}).topbar_scale = v;
    void api.saveSettings({ topbar_scale: v }).catch(() => {});
  });
  const extra = back.querySelector<HTMLElement>("#setExtra");
  if (extra) for (const fn of sections.values()) fn(extra);

  const dn = back.querySelector<HTMLInputElement>("#set-dname")!;
  dn.addEventListener("change", async () => {
    const v = dn.value.trim();
    if (v === (currentMe?.display_name ?? "")) return;
    try {
      const me = await api.saveDisplayName(v);
      if (currentMe) currentMe.display_name = me.display_name;
      toast(t("settings.displayName") + " ✓", { kind: "success" });
    } catch (e) {
      toastError(e);
    }
  });

  const wireKb = () => {
    back.querySelectorAll<HTMLElement>("[data-kb-hint]").forEach((host) => {
      host.append(hoverHint(t(KEY_DETAILS[host.dataset.kbHint as HotAction]!)));
    });
    back.querySelectorAll<HTMLButtonElement>("[data-kb]").forEach((b) =>
      b.addEventListener("click", () => {
        cancelGrab?.();
        capturing = b.dataset.kb!;
        b.textContent = "…";
        const grab = (e: KeyboardEvent) => {
          e.preventDefault();
          e.stopPropagation();
          cancelGrab?.();
          const a = b.dataset.kb as HotAction;
          if (e.key === "Escape") {
            b.textContent = keyLabel(binds[a]);
            return;
          }
          const k = e.key === " " ? " " : e.key.toLowerCase();
          const ok = k.length === 1 || ALLOWED_SPECIAL.includes(k);
          if (!ok) {
            b.textContent = keyLabel(binds[a]);
            return;
          }
          for (const x of HOT_ORDER) if (binds[x] === k) binds[x] = ""; // Kollision lösen
          binds[a] = k;
          persist();
          back.querySelector("#kbRows")!.innerHTML = rows();
          wireKb();
        };
        document.addEventListener("keydown", grab, true);
        cancelGrab = () => {
          document.removeEventListener("keydown", grab, true);
          capturing = null;
          cancelGrab = null;
          b.textContent = keyLabel(binds[b.dataset.kb as HotAction]);
        };
      }),
    );
  };
  wireKb();

  const kbTabs = [...back.querySelectorAll<HTMLButtonElement>("[data-kbg]")];
  const selectKb = (i: number, focus = false) => {
    cancelGrab?.();
    kbGroup = i;
    kbTabs.forEach((b, k) => {
      b.classList.toggle("active", k === i);
      b.setAttribute("aria-selected", String(k === i));
      b.tabIndex = k === i ? 0 : -1;
      if (k === i && focus) b.focus();
    });
    back.querySelector("#kbRows")!.innerHTML = rows();
    wireKb();
  };
  kbTabs.forEach((b, i) => {
    b.addEventListener("click", () => selectKb(i));
    b.addEventListener("keydown", (e) => {
      const n = kbTabs.length;
      const j = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (j < 0) return;
      e.preventDefault();
      selectKb(j, true);
    });
  });

  back.querySelector("[data-reset]")!.addEventListener("click", () => {
    binds = { ...DEFAULTS };
    persist();
    back.querySelector("#kbRows")!.innerHTML = rows();
    wireKb();
  });

  back.querySelector("[data-export]")!.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    try {
      const { blob, filename } = await api.exportMyData();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toastError(err);
    } finally {
      btn.disabled = false;
    }
  });

  back.querySelector("[data-delacc]")!.addEventListener("click", async () => {
    if (!(await confirmDialog(t("settings.deleteAccountConfirm"), { danger: true, trash: true, okLabel: t("settings.deleteAccount") })))
      return;
    const typed = await promptDialog(
      t("settings.deleteAccountTypeName").replace("{name}", currentMe?.username ?? ""),
      { okLabel: t("settings.deleteAccount") },
    );
    if (typed !== currentMe?.username) {
      if (typed !== null) toastError(new Error(t("settings.deleteAccountMismatch")));
      return;
    }
    try {
      await api.deleteMyAccount();
      location.hash = "#/";
      location.reload();
    } catch (err) {
      toastError(err);
    }
  });

  if (!guest) {
    if (currentMe?.roles?.some((r) => r !== "player")) wireTokens(back);
    mountNotifySettings(back.querySelector<HTMLElement>("#notifyBox")!);
  }

  document.addEventListener("keydown", onEsc, true);
  document.body.appendChild(back);
  a11yModal(back);
}

function wireTokens(root: HTMLElement): void {
  const box = root.querySelector<HTMLElement>("#tokBox")!;
  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);

  const render = async (fresh?: string) => {
    let items;
    try {
      items = await api.apiTokens();
    } catch (e) {
      toastError(e);
      return;
    }
    const rows = items
      .map(
        (tk) => `<div class="set-row" data-tok="${tk.id}">
          <span><strong>${esc(tk.name)}</strong> <code>${esc(tk.prefix)}…</code>
            <span class="muted" style="font-size:.78rem">
              ${tk.revoked ? t("tok.revoked") : `${t("tok.lastUsed")}: ${fmt(tk.last_used_at) ?? t("tok.neverUsed")}`}
              ${tk.expires_at ? ` · ${t("tok.expires")}: ${fmt(tk.expires_at)}` : ""}
            </span></span>
          ${tk.revoked ? "" : `<button class="danger" data-revoke="${tk.id}">${t("tok.revoke")}</button>`}
        </div>`,
      )
      .join("");
    box.innerHTML =
      (fresh
        ? `<div class="card" style="padding:.5rem;margin:.3rem 0">
            <div style="font-size:.82rem">${t("tok.created")}</div>
            <div class="row" style="gap:.4rem"><code style="flex:1;word-break:break-all;user-select:all">${esc(fresh)}</code>
              <button data-tokcopy>${t("tok.copy")}</button></div>
          </div>`
        : "") + (rows || `<p class="muted">${t("tok.none")}</p>`);

    box.querySelector<HTMLButtonElement>("[data-tokcopy]")?.addEventListener("click", async (e) => {
      try {
        await navigator.clipboard.writeText(fresh!);
        (e.currentTarget as HTMLButtonElement).textContent = t("tok.copied");
      } catch {
        /* Clipboard nicht verfügbar — Token ist markierbar */
      }
    });
    box.querySelectorAll<HTMLButtonElement>("[data-revoke]").forEach((b) =>
      b.addEventListener("click", async () => {
        if (!(await confirmDialog(t("tok.revokeConfirm"), { danger: true, okLabel: t("tok.revoke") }))) return;
        try {
          await api.revokeApiToken(b.dataset.revoke!);
          void render();
        } catch (e) {
          toastError(e);
        }
      }),
    );
  };

  root.querySelector<HTMLButtonElement>("#tok-create")!.addEventListener("click", async () => {
    const name = root.querySelector<HTMLInputElement>("#tok-name")!;
    const days = root.querySelector<HTMLSelectElement>("#tok-days")!;
    if (!name.value.trim()) return;
    try {
      const created = await api.createApiToken(name.value.trim(), days.value ? Number(days.value) : null);
      name.value = "";
      await render(created.token);
    } catch (e) {
      toastError(e);
    }
  });

  void render();
}
