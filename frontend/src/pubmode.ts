// Öffentliche Links nutzen dieselbe Plan-Ansicht wie angemeldete Nutzer (plan.ts); dieser Zustand sagt, ob die
// laufende Ansicht über einen Link kommt, und liefert die Adressen für Karten-Dateien, Bilder und Kataloge.
/** Rechte eines Links: Lesen (beides false) < Bearbeiten (zeigen, verschieben, anlegen, ändern, löschen) < Missionsbau */
export interface PubRights {
  edit: boolean;
  builder: boolean;
}
export const pubMode: { token: string; name: string; rights: PubRights } = { token: "", name: "", rights: { edit: false, builder: false } };

export const isPublic = (): boolean => !!pubMode.token;
/** Karten-Datei (style.json, locations.json, contours.geojson, <layer>.geojson …) */
export const mapAssetUrl = (mapId: string, path: string): string =>
  pubMode.token ? `/public/plans/${pubMode.token}/${path}` : `/api/maps/${mapId}/${path}`;
