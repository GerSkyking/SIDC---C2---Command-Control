// Info-Fenster zu einem Marker (Hotkey „I“ über dem Marker): Symbol mit Bedeutung und Modifikatoren,
// Beschriftung und Zuordnung. Nur lesen. Unabhängig vom Haken „Marker-Info“ im Ebenen-Panel.
import { extrasRows } from "../sidc/amplifiers";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { AFFILIATIONS, AMPLIFIERS, DIRECTIONS, isTextMarker } from "../sidc/sidc";
import { iconSrc } from "../sidc/symbol";
import type { Marker, PlanCtx } from "./ctx";

export function openMarkerInfo(ctx: PlanCtx, m: Marker): void {
  const { markerInfoText, markerModifierLabels, phaseNameOf } = ctx.model;
  const key = m.sidc.slice(4, 6) + m.sidc.slice(10, 16);
  const symName = ctx.nameBySidc.get(key) || "";
  const title = m.unit_text || symName || t("marker.heading");
  const meaning = markerInfoText(m.sidc);
  const mods = isTextMarker(m.sidc) ? [] : markerModifierLabels(m.sidc);
  const layer = ctx.tacLayers.find((l) => l.id === m.layer_id)?.name;

  // Kurzangaben unter dem Symbolnamen: Fraktion · Größenordnung · Richtung
  const aff = AFFILIATIONS.find((a) => a.digit === m.sidc[3])?.label.replace(/\s*\(.*\)\s*$/, "");
  const ech = m.sidc.slice(8, 10);
  const echLbl = ech !== "00" ? AMPLIFIERS.find((a) => a.digits === ech)?.label : undefined;
  const dir = m.rotation_degrees >= 0 ? DIRECTIONS.find((d) => d.degrees === m.rotation_degrees)?.label : undefined;
  const meta = [aff, echLbl, dir ? `${t("wiz.direction")} ${dir}` : ""].filter(Boolean) as string[];

  const row = (k: string, v: string, muted = false) =>
    `<dt>${esc(k)}</dt><dd${muted ? ' class="muted"' : ""}>${esc(v)}</dd>`;
  const extra = (m.extra_phase_ids ?? []).map((id) => phaseNameOf(id)).filter(Boolean);
  const labelRows = [
    m.unit_text ? row(t("marker.unitText"), m.unit_text) : "",
    m.ai_text ? row(t("marker.aiText"), m.ai_text) : "",
    ...extrasRows(m.extras).map(([k, v]) => row(k, v)),
  ].join("");

  const back = document.createElement("div");
  back.className = "edit-modal";
  back.innerHTML = `<div class="edit-panel mk-edit ws-palette mk-info" role="dialog" aria-modal="true" aria-labelledby="mki-title">
    <div class="mke-head">
      <img class="edit-ico" src="${esc(iconSrc(m.sidc, 28))}" width="28" height="28" alt="" data-hide-on-error/>
      <strong id="mki-title">${esc(title)}</strong>
      <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
    </div>
    <section class="mke-sec">
      <div class="mki-sym">
        <div class="mki-prev"><img src="${esc(iconSrc(m.sidc, 56))}" width="56" height="56" alt="" data-hide-on-error/></div>
        <div class="mki-id">
          <b>${esc(symName || "—")}</b>
          ${meta.length ? `<span>${esc(meta.join(" · "))}</span>` : ""}
          <code>${esc(m.sidc)}</code>
        </div>
      </div>
      ${mods.length ? `<ul class="mki-chips" aria-label="${t("wiz.advanced")}">${mods.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      <p class="mki-text${meaning ? "" : " muted"}">${meaning ? esc(meaning).replace(/\n/g, "<br>") : t("marker.infoNone")}</p>
    </section>
    ${labelRows ? `<section class="mke-sec"><h3>${t("mke.sec.label")}</h3><dl class="mki-rows">${labelRows}</dl></section>` : ""}
    <section class="mke-sec">
      <h3>${t("mke.sec.assign")}</h3>
      <dl class="mki-rows">
        ${row(t("phase.assign"), phaseNameOf(m.phase_id))}
        ${extra.length ? row(t("phase.extra"), extra.join(", ")) : ""}
        ${row(t("wiz.layer"), layer || t("mki.noLayer"), !layer)}
        ${row(t("marker.author"), m.author || "—", !m.author)}
      </dl>
    </section>
  </div>`;
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    back.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  back.addEventListener("mousedown", (e) => {
    if (e.target === back) close();
  });
  back.querySelector("[data-x]")!.addEventListener("click", close);
  document.body.append(back);
  back.querySelector<HTMLElement>("[data-x]")!.focus();
}
