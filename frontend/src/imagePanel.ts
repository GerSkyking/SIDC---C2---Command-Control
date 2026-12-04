// Gemeinsame Typen und Phasenliste für Plan-Bilder (Bild-Dialog auf der Karte und Bildleiste).
import { t } from "./i18n";
import { esc } from "./esc";

export interface ImgPanelPhase {
  id: string;
  name: string;
  plane?: "player" | "builder";
}

export interface PlacementLike {
  id: string;
  image_id: string;
  phase_id: string | null;
  world_x: number;
  world_y: number;
  map_width: number;
  scale_fixed: boolean;
  ref_zoom: number;
}

/** <option>-Liste der Phasen (Missionsbau-Phasen nur für Missionsbauer), plus „Alle Phasen“. */
export function phaseOptions(phases: ImgPanelPhase[], isMB: boolean, selected: string | null): string {
  const list = isMB ? phases : phases.filter((p) => p.plane !== "builder");
  return (
    `<option value="">${t("phase.global")}</option>` +
    list
      .map(
        (p) =>
          `<option value="${esc(p.id)}" ${p.id === selected ? "selected" : ""}>${p.plane === "builder" ? "⚑ " : ""}${esc(p.name)}</option>`,
      )
      .join("")
  );
}
