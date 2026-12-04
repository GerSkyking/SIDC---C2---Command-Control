// SIDC-Nummer (ganz oder teilweise) → nächstpassender Katalog-Eintrag; genutzt vom Marker-Baukasten (wizard.ts).
import type { CatalogEntry } from "./catalog";
import { AMPLIFIERS, type SidcModifiers } from "./sidc";

/** SIDC-Nummer (ganz oder teilweise) → nächstpassender Katalog-Eintrag. Identität (Stelle 4) und
 * Status/HQ/Echelon (7–10) zählen beim Vergleichen nicht; vorhandene Stellen für Identität, Echelon
 * und Modifikatoren werden mitgeliefert. */
export function matchSidcInput(
  cats: { entries: CatalogEntry[] }[],
  raw: string,
): { entry: CatalogEntry; aff?: string; echelon?: string; mods?: SidcModifiers } | null {
  const q = raw.replace(/\D/g, "");
  if (q.length < 4) return null;
  const WILD = new Set([3, 6, 7, 8, 9]);
  let best: CatalogEntry | null = null;
  let bestN = -1;
  for (const c of cats)
    for (const e of c.entries) {
      const cand = e.sidc.padEnd(20, "0");
      let n = 0;
      while (n < q.length && n < 20 && (WILD.has(n) || q[n] === cand[n])) n++;
      if (n > bestN) {
        best = e;
        bestN = n;
      }
    }
  if (!best) return null;
  return {
    entry: best,
    aff: q.length > 3 ? q[3] : undefined,
    echelon: q.length >= 10 && AMPLIFIERS.some((m) => m.digits === q.slice(8, 10)) ? q.slice(8, 10) : undefined,
    mods:
      q.length >= 20
        ? { m4: Number(q[6]) || undefined, m3: Number(q[7]) || undefined, m1: Number(q.slice(16, 18)) || undefined, m2: Number(q.slice(18, 20)) || undefined }
        : undefined,
  };
}
