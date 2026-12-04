// Kleine UI-Bausteine für Taktik-Layer und Mehrfach-Phasen (Wizard, Baukasten, Bearbeiten-Panel).
import { t } from "../i18n";

export interface LayerOpt {
  id: string;
  name: string;
}
export interface PhaseOpt {
  id: string;
  name: string;
  builder?: boolean;
}
/** Kontext für Marker-Vorlagen: welche eigenen Layer/Phasen stehen zur Auswahl. */
export interface TplCtx {
  layers?: LayerOpt[];
  layerId?: string | null;
  phases?: PhaseOpt[];
  phaseId?: string | null;
  /** alle zuordenbaren Phasen (Hauptphase) und die passenden Zusatzphasen zur gewählten Hauptphase */
  allPhases?: PhaseOpt[];
  planePhases?: (pid: string | null) => PhaseOpt[];
  /** Bestehenden Marker im Baukasten anpassen: Werte vorbelegen, nur Symbol-Reiter, nichts merken */
  edit?: { sidc: string; unit_text: string; ai_text: string; rotation_degrees: number };
  /** Nur das Symbol wählen (z. B. ORBAT): keine Texte, Richtung, Darstellung und Zuordnung */
  symbolOnly?: boolean;
  title?: string;
  onClose?: () => void; // Dialog wurde geschlossen (egal ob mit oder ohne Auswahl)
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function layerSelectHtml(attr: string, layers: LayerOpt[], selected: string | null | undefined): string {
  return (
    `<select ${attr} title="${t("tip.draw.layer")}" aria-label="${t("wiz.layer")}"><option value="">${t("tac.autoOpt")}</option>` +
    layers.map((l) => `<option value="${esc(l.id)}" ${l.id === selected ? "selected" : ""}>${esc(l.name)}</option>`).join("") +
    `</select>`
  );
}

/** Mehrfachauswahl (Checkboxen) für weitere Phasen: aufklappbar, oder mit ``inline``
 * direkt als Kästchen-Liste (Bearbeiten-Dialoge mit genug Platz). */
export function phaseMultiHtml(attr: string, phases: PhaseOpt[], selected: string[], exclude?: string | null, inline = false): string {
  const list = phases.filter((p) => p.id !== exclude);
  if (inline) {
    if (!list.length) return `<span class="muted ph-checks-empty" ${attr}>${t("phase.extraNoOther")}</span>`;
    return (
      `<div class="ph-checks" role="group" aria-label="${t("phase.extra")}" ${attr}>` +
      list
        .map(
          (p) =>
            `<label class="chk"><input type="checkbox" value="${esc(p.id)}" ${selected.includes(p.id) ? "checked" : ""}/> <span>${p.builder ? "⚑ " : ""}${esc(p.name)}</span></label>`,
        )
        .join("") +
      `</div>`
    );
  }
  if (!list.length) return `<span class="muted">—</span>`;
  const n = selected.filter((id) => list.some((p) => p.id === id)).length;
  return (
    `<details class="ph-multi" ${attr}><summary title="${t("tip.draw.extra")}">${n ? t("phase.extraCount").replace("{n}", String(n)) : t("phase.extraNone")}</summary>` +
    `<div class="ph-multi-body">` +
    list
      .map(
        (p) =>
          `<label class="chk"><input type="checkbox" value="${esc(p.id)}" ${selected.includes(p.id) ? "checked" : ""}/> ${p.builder ? "⚑ " : ""}${esc(p.name)}</label>`,
      )
      .join("") +
    `</div></details>`
  );
}

export function readPhaseMulti(root: ParentNode, attr: string): string[] {
  return [...root.querySelectorAll<HTMLInputElement>(`[${attr}] input:checked`)].map((i) => i.value);
}
