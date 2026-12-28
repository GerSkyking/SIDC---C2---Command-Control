// Gemeinsame Typen für Plan-Bilder (Bild-Dialog auf der Karte und Bildleiste).
import type { Layer } from "./api";

export interface ImgPanelPhase {
  id: string;
  name: string;
  plane?: Layer;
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
  extra_phase_ids?: string[];
}
