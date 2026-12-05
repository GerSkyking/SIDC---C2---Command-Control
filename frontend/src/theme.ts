// Theme-Umschaltung: System (Standard) / Dunkel / Hell.
// Gespeichert pro Browser in localStorage["sidc_theme"]. Die Palette des hellen Designs
// (Farbname nach Akzent) liegt in localStorage["sidc_palette"] und wirkt nur bei hellem Design.

export type ThemeChoice = "dark" | "light" | "system";

export const PALETTES = ["ochre", "terracotta", "coyote", "olive", "teal", "turquoise", "blue", "steel"] as const;
export type Palette = (typeof PALETTES)[number];

const KEY = "sidc_theme";
const PALETTE_KEY = "sidc_palette";
let choice: ThemeChoice = "system";
let palette: Palette = "ochre";
const mql = window.matchMedia("(prefers-color-scheme: light)");
const listeners = new Set<(c: ThemeChoice) => void>();

function effective(c: ThemeChoice): "dark" | "light" {
  if (c === "system") return mql.matches ? "light" : "dark";
  return c;
}

function apply(): void {
  document.documentElement.dataset.theme = effective(choice);
  document.documentElement.dataset.palette = palette;
}

export function initTheme(): void {
  try {
    const saved = localStorage.getItem(KEY) as ThemeChoice | null;
    if (saved === "dark" || saved === "light" || saved === "system") choice = saved;
    const pal = localStorage.getItem(PALETTE_KEY) as Palette | null;
    if (pal && (PALETTES as readonly string[]).includes(pal)) palette = pal;
  } catch {
    /* ignore */
  }
  apply();
  // Systemwechsel live nachziehen, wenn "system" gewählt ist.
  const onChange = () => {
    if (choice === "system") apply();
  };
  if (mql.addEventListener) mql.addEventListener("change", onChange);
  else mql.addListener(onChange);
}

export function getTheme(): ThemeChoice {
  return choice;
}

export function setTheme(c: ThemeChoice): void {
  choice = c;
  try {
    localStorage.setItem(KEY, c);
  } catch {
    /* ignore */
  }
  apply();
  listeners.forEach((f) => f(c));
}

export function getPalette(): Palette {
  return palette;
}

export function setPalette(p: Palette): void {
  palette = p;
  try {
    localStorage.setItem(PALETTE_KEY, p);
  } catch {
    /* ignore */
  }
  apply();
}

export function onThemeChange(fn: (c: ThemeChoice) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
