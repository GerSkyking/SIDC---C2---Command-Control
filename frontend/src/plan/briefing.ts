// Briefing (OPORD) zum Plan: Bausteine bearbeiten und als PDF drucken. Der Server speichert nur die Bausteine;
// die Automatik-Bausteine werden hier aus dem Plan gefüllt – immer aus der Zielebene des Briefings,
// nicht aus der gerade gewählten Ansicht. Neue Bausteinarten: eine Zeile in `FIELDS` und in `render`.
import { api, type BriefingBlock, type BriefingDoc, type BriefingKind, type Layer, type Orbat, type PlanImage } from "../api";
import { esc } from "../esc";
import { getLang, t } from "../i18n";
import { icon } from "../icons";
import { renderMarkdown } from "../md";
import { openTemplates } from "./briefingTemplates";
import { confirmDialog, toast, toastError } from "../notify";
import { askConflict, conflictOf } from "./conflict";
import type { PlanCtx } from "./ctx";
import { parseNaive } from "./geo";

/** Zielebene je Briefing: daraus kommen Phasen und Bilder. */
const LAYER_OF: Record<BriefingKind, Layer> = { opord: "player", mb: "mb", zeus: "zeus" };
const TYPES: BriefingBlock["type"][] = ["heading", "field", "text", "auto", "image", "page"];
const SOURCES = ["period", "phases", "units"];

const block = (type: BriefingBlock["type"]): BriefingBlock => ({ type, title: "", text: "", source: type === "auto" ? "period" : "", image_id: "" });
const full = (b: Partial<BriefingBlock> & { type: BriefingBlock["type"] }): BriefingBlock => ({ ...block(b.type), ...b });

const when = (iso: string): string =>
  parseNaive(iso).toLocaleString(getLang() === "de" ? "de-DE" : "en-GB", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

interface PlanData {
  images: PlanImage[];
  orbats: Orbat[];
}

/** Gliederung als Liste. In der Spieler-OPORD gilt die Freigabe auch dann, wenn jemand mit voller Sicht druckt. */
function unitsHtml(kind: BriefingKind, orbats: Orbat[]): string {
  return orbats.map((o) => {
    const reduce = kind === "opord" && !o.released && o.affiliation !== "friend" && o.affiliation !== "assumed";
    const nodes = (o.nodes ?? []).filter((n) => !reduce || n.rel_visible);
    const ids = new Set(nodes.map((n) => n.id));
    const tree = (parent: string | null): string => {
      const kids = nodes.filter((n) => (parent ? n.parent_id === parent : !n.parent_id || !ids.has(n.parent_id)));
      if (!kids.length) return "";
      return `<ul>${kids.map((n) => {
        const share = n.rel_strength ?? -1;
        const qty = reduce
          ? share < 0 || n.qty_planned == null ? null : Math.round((n.qty_planned * share) / 100)
          : n.qty_current ?? n.qty_planned;
        const name = reduce && !n.rel_show_type ? "?" : n.name;
        return `<li>${esc(name)}${qty == null ? "" : ` (${qty})`}${tree(n.id)}</li>`;
      }).join("")}</ul>`;
    };
    return nodes.length ? `<h4>${esc(o.name)}</h4>${tree(null)}` : "";
  }).join("");
}

function autoHtml(ctx: PlanCtx, kind: BriefingKind, source: string, data: PlanData): string {
  const phases = ctx.model.layerPhases(LAYER_OF[kind]);
  if (source === "period") {
    const starts = phases.flatMap((p) => (p.start_at ? [p.start_at] : [])).sort();
    const ends = phases.flatMap((p) => (p.end_at ? [p.end_at] : [])).sort();
    return starts.length && ends.length ? `<p>${esc(when(starts[0]))} – ${esc(when(ends[ends.length - 1]))}</p>` : "";
  }
  if (source === "phases")
    return phases.map((p) =>
      `<h4>${esc(p.name)}${p.start_at && p.end_at ? ` <small>${esc(when(p.start_at))} – ${esc(when(p.end_at))}</small>` : ""}</h4>` +
      (p.notes ? renderMarkdown(p.notes) : "")).join("");
  return unitsHtml(kind, data.orbats);
}

function render(ctx: PlanCtx, doc: BriefingDoc, data: PlanData): string {
  const head = (b: BriefingBlock) => (b.title ? `<h3>${esc(b.title)}</h3>` : "");
  return doc.blocks.map((b) => {
    if (b.type === "page") return `<div class="brief-break"></div>`;
    if (b.type === "heading") return `<h2>${esc(b.title)}</h2>`;
    if (b.type === "auto") return head(b) + autoHtml(ctx, doc.kind, b.source, data);
    if (b.type === "image")
      return head(b) + (data.images.some((i) => i.id === b.image_id) ? `<img src="${esc(api.planImageUrl(ctx.planId, b.image_id))}" alt="${esc(b.title)}"/>` : "");
    return head(b) + renderMarkdown(b.text);
  }).join("");
}

/** Kopf und Inhalt, wie sie gedruckt werden. */
function pageHtml(ctx: PlanCtx, doc: BriefingDoc, data: PlanData, title: string): string {
  const unit = doc.unit;
  return `<header class="brief-head">
      ${unit.logo_url ? `<img src="${esc(unit.logo_url)}" alt=""/>` : ""}
      <div><h1>${esc(title)}</h1><p>${esc([unit.name, unit.url].filter(Boolean).join(" · "))}</p></div>
    </header>${render(ctx, doc, data)}`;
}

/** Ansicht auf weißen Seiten, auch mit noch nicht gespeicherten Änderungen. Getrennt wird an den
 * Seitenumbruch-Bausteinen; zu lange Seiten bricht erst der Drucker um. */
function preview(ctx: PlanCtx, doc: BriefingDoc, data: PlanData, title: string, onPrint: () => void): void {
  const dlg = document.createElement("dialog");
  dlg.className = "plan-create brief-preview";
  const paper = doc.kind === "zeus" ? "brief-paper land" : "brief-paper";
  dlg.innerHTML = `<div class="plan-create-form">
      <header class="plan-create-head"><div><h2>${t("brief.preview")}</h2><p class="muted">${t("brief.previewHint")}</p></div>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button></header>
      <div class="plan-create-body brief-sheets">${pageHtml(ctx, doc, data, title)
        .split('<div class="brief-break"></div>')
        .map((sheet) => `<article class="${paper}">${sheet}</article>`).join("")}</div>
      <footer class="plan-create-foot">
        <button type="button" data-close>${t("common.close")}</button>
        <button type="button" class="primary" data-print>${t("brief.print")}</button>
      </footer>
    </div>`;
  dlg.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dlg.close()));
  dlg.querySelector("[data-print]")!.addEventListener("click", () => { dlg.close(); onPrint(); });
  dlg.addEventListener("close", () => dlg.remove());
  (document.querySelector(".workspace-shell") ?? document.body).append(dlg);
  dlg.showModal();
}

async function print(ctx: PlanCtx, doc: BriefingDoc, data: PlanData, title: string): Promise<void> {
  document.querySelector("#briefPrint")?.remove();
  const root = document.createElement("div");
  root.id = "briefPrint";
  root.className = doc.kind === "zeus" ? "brief-doc land" : "brief-doc";
  root.innerHTML = pageHtml(ctx, doc, data, title);
  document.body.append(root);
  await Promise.all([...root.querySelectorAll("img")].map((i) => i.decode().catch(() => undefined)));
  document.body.classList.add("brief-printing");
  addEventListener("afterprint", () => {
    document.body.classList.remove("brief-printing");
    root.remove();
  }, { once: true });
  window.print();
}

export async function openBriefing(ctx: PlanCtx): Promise<void> {
  const planName = document.querySelector(".pt-name")?.textContent?.trim() || "Briefing";
  const allowed = await api.briefings(ctx.planId);
  // Ansicht „Spieler“ zeigt, was ein Spieler sieht: nur die Spieler-OPORD
  const kinds = ctx.view === "player" && !ctx.pub ? allowed.filter((k) => k.kind === "opord") : allowed;
  if (!kinds.length) return void toast(t("brief.none"), { kind: "info" });
  const data: PlanData = {
    images: await api.planImages(ctx.planId).catch(() => []),
    orbats: await api.planOrbats(ctx.planId, ctx.view === "player").catch(() => []),
  };

  const dialog = document.createElement("dialog");
  dialog.className = "plan-create brief-card";
  dialog.innerHTML = `<div class="plan-create-form">
      <header class="plan-create-head"><h2>${t("brief.title")}</h2>
        <button type="button" class="icon-btn" data-close aria-label="${t("common.close")}">${icon("x", 18)}</button></header>
      <nav class="proj-tabs" data-tabs></nav>
      <div class="plan-create-body brief-body" data-body></div>
      <footer class="plan-create-foot" data-foot></footer>
    </div>`;
  (document.querySelector(".workspace-shell") ?? document.body).append(dialog);
  const tabs = dialog.querySelector<HTMLElement>("[data-tabs]")!;
  const body = dialog.querySelector<HTMLElement>("[data-body]")!;
  const foot = dialog.querySelector<HTMLElement>("[data-foot]")!;
  let doc: BriefingDoc;
  let dirty = false;

  const leave = async (): Promise<boolean> => !dirty || (await confirmDialog(t("brief.discard"), { danger: true }));
  const close = async () => { if (await leave()) dialog.close(); };
  dialog.querySelector("[data-close]")!.addEventListener("click", () => void close());
  dialog.addEventListener("cancel", (e) => { e.preventDefault(); void close(); });
  dialog.addEventListener("close", () => dialog.remove());

  const editor = (b: BriefingBlock, i: number): string => {
    const title = b.type === "page" ? "" :
      `<input data-f="title" maxlength="200" value="${esc(b.title)}" aria-label="${t("brief.blockTitle")}" placeholder="${t("brief.blockTitle")}"/>`;
    const content =
      b.type === "field" || b.type === "text" ? `<textarea data-f="text" rows="3" maxlength="20000" aria-label="${t("brief.blockText")}">${esc(b.text)}</textarea>`
      : b.type === "auto" ? `<select data-f="source">${SOURCES.map((s) => `<option value="${s}" ${s === b.source ? "selected" : ""}>${t("brief.source." + s)}</option>`).join("")}</select>`
      : b.type === "image" ? `<select data-f="image_id"><option value="">–</option>${data.images
          .filter((x) => !x.phase_id || ctx.model.layerOfPhase(x.phase_id) === LAYER_OF[doc.kind])
          .map((x) => `<option value="${esc(x.id)}" ${x.id === b.image_id ? "selected" : ""}>${esc(x.caption || x.filename)}</option>`).join("")}</select>`
      : "";
    const move = (dir: string, label: string, glyph: string) => `<button type="button" class="icon-btn" data-move="${dir}" title="${label}" aria-label="${label}">${glyph}</button>`;
    return `<fieldset class="brief-block" data-i="${i}"><legend>${t("brief.type." + b.type)}</legend>
        <div class="brief-row">${title}<span class="grow"></span>${move("-1", t("brief.up"), "↑")}${move("1", t("brief.down"), "↓")}${move("0", t("common.delete"), icon("trash", 14))}</div>
        ${content}</fieldset>`;
  };

  const paint = () => {
    body.innerHTML = doc.can_write ? doc.blocks.map(editor).join("") : `<div class="brief-doc">${render(ctx, doc, data)}</div>`;
    const info = doc.updated_at ? `<span class="muted brief-info">${esc(doc.updated_by)} · ${esc(new Date(doc.updated_at).toLocaleString())}</span>` : "";
    foot.innerHTML = `${info}
      ${doc.can_write ? `<select data-add aria-label="${t("brief.add")}"><option value="">${t("brief.add")}</option>${TYPES.map((x) => `<option value="${x}">${t("brief.type." + x)}</option>`).join("")}</select>
        <button type="button" data-templates>${t("brief.tpl.title")}</button>` : ""}
      <button type="button" data-cancel>${t("common.cancel")}</button>
      <button type="button" data-preview>${t("brief.preview")}</button>
      <button type="button" data-print>${t("brief.print")}</button>
      ${doc.can_write ? `<button type="button" class="primary" data-save>${t("common.save")}</button>` : ""}`;
  };

  /** Speichern; false = jemand anderes war schneller und die eigene Fassung wurde (noch) nicht gespeichert. */
  const save = async (): Promise<boolean> => {
    let base: { at?: string | null } = { at: doc.updated_at ?? null };
    for (;;) {
      try {
        const saved = await api.saveBriefing(ctx.planId, doc.kind, doc.blocks, base.at);
        doc = { ...saved, blocks: saved.blocks.map(full) };
        dirty = false;
        paint();
        return true;
      } catch (err) {
        const c = conflictOf(err);
        if (!c) throw err;
        const pick = await askConflict(c);
        if (pick === "theirs") await load(doc.kind);
        if (pick !== "mine") return false;
        base = {}; // bewusst überschreiben
      }
    }
  };

  const load = async (kind: BriefingKind) => {
    doc = await api.briefing(ctx.planId, kind, getLang());
    // Außerhalb der Planer-Ansicht nur, wenn man die Ebene des Befehls hier auch beschreiben darf
    if (ctx.view !== "planning" && !ctx.access.write.includes(LAYER_OF[doc.kind])) doc.can_write = false;
    doc.blocks = doc.blocks.map(full);
    dirty = false;
    tabs.innerHTML = kinds.map((k) => `<button type="button" class="proj-tab${k.kind === kind ? " active" : ""}" data-kind="${k.kind}">${t("brief.kind." + k.kind)}</button>`).join("");
    paint();
  };

  tabs.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-kind]");
    if (b && b.dataset.kind !== doc.kind && (await leave())) await load(b.dataset.kind as BriefingKind).catch(toastError);
  });
  body.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    const host = el.closest<HTMLElement>("[data-i]");
    const f = el.dataset.f as "title" | "text" | "source" | "image_id" | undefined;
    if (!host || !f) return;
    doc.blocks[Number(host.dataset.i)][f] = el.value;
    dirty = true;
  });
  body.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-move]");
    if (!b) return;
    const i = Number(b.closest<HTMLElement>("[data-i]")!.dataset.i);
    const dir = Number(b.dataset.move);
    if (dir === 0) doc.blocks.splice(i, 1);
    else {
      const j = i + dir;
      if (j < 0 || j >= doc.blocks.length) return;
      [doc.blocks[i], doc.blocks[j]] = [doc.blocks[j], doc.blocks[i]];
    }
    dirty = true;
    const top = body.scrollTop;
    paint();
    body.scrollTop = top;
  });
  foot.addEventListener("change", (e) => {
    const sel = e.target as HTMLSelectElement;
    if (!sel.matches("[data-add]") || !sel.value) return;
    doc.blocks.push(block(sel.value as BriefingBlock["type"]));
    dirty = true;
    paint();
    body.scrollTop = body.scrollHeight;
  });
  foot.addEventListener("click", async (e) => {
    const el = (e.target as HTMLElement).closest("button");
    if (!el) return;
    try {
      if (el.matches("[data-save]")) {
        if (await save()) toast(t("admin.saved"), { kind: "success" });
      } else if (el.matches("[data-cancel]")) {
        await close();
      } else if (el.matches("[data-templates]")) {
        await openTemplates({
          planId: ctx.planId,
          kind: doc.kind,
          blocks: () => doc.blocks,
          load: async (blocks) => {
            if (!(await confirmDialog(t("brief.resetConfirm"), { danger: true }))) return false;
            // Die Standardvorlage ist das, was der Server ohne gespeicherten Stand liefert
            if (!blocks) {
              await api.resetBriefing(ctx.planId, doc.kind, getLang());
              await load(doc.kind);
              return true;
            }
            doc.blocks = blocks.map(full);
            dirty = true;
            paint();
            return true;
          },
        });
      } else if (el.matches("[data-preview]")) {
        preview(ctx, doc, data, `${t("brief.kind." + doc.kind)} – ${planName}`,
          () => foot.querySelector<HTMLButtonElement>("[data-print]")!.click());
      } else if (el.matches("[data-print]")) {
        if (dirty && !(await save())) return; // Gedrucktes soll auch gespeichert sein
        dialog.close(); // ein offener Modal-Dialog läge im Druck über der Seite
        await print(ctx, doc, data, `${t("brief.kind." + doc.kind)} – ${planName}`);
      }
    } catch (err) {
      toastError(err);
    }
  });

  await load(kinds[0].kind);
  dialog.showModal();
}
