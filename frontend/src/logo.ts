// App-Logo: Faltkarte mit zwei Angriffsachsen aus derselben Basis. Füllt mit currentColor (.app-logo).
// Unter 32 px eine kräftigere Fassung (breitere Fugen, dickere Pfeile), damit nichts zuläuft.
// Animiert: Karte faltet auf (CSS), danach ziehen sich beide Pfeile von links nach rechts (SMIL,
// weil Chrome CSS-Animationen innerhalb von <mask> nicht abspielt). Das Favicon (public/favicon.svg)
// bleibt bewusst beim einzelnen Pfeil, der bei 16 px eindeutiger ist.

let seq = 0;

const GEOMETRY = {
  normal: {
    panels: ["M6 15 21 10v39L6 54Z", "M24 10l16 5v39l-16-5Z", "M43 15l15-5v39l-15 5Z"],
    stroke: 4.8,
    lines: ["M8 50C16 46 29.4 33.8 31.8 28.3", "M8 50C16 46 25 40.5 36 40.5H45"],
    heads: [
      { d: "M36.5 17.5 27.4 24.5l10.2 4.4Z", cx: 32.5, cy: 24 },
      { d: "M55.5 40.5 45 35v11Z", cx: 48.5, cy: 40.5 },
    ],
  },
  small: {
    panels: ["M5 15 19 10v39L5 54Z", "M23.5 10l17 5v39l-17-5Z", "M45 15l14-5v39l-14 5Z"],
    stroke: 6.5,
    lines: ["M7 51C15 47 29.1 34.8 31.5 29.3", "M7 51C15 47 25 41 35 41H44"],
    heads: [
      { d: "M37.3 16 26.1 24.2l12.8 5.6Z", cx: 32.5, cy: 24 },
      { d: "M58 41 44 33.5v15Z", cx: 49, cy: 41 },
    ],
  },
};

/** Dauer der Logo-Animation bis zum letzten Bild (ms). */
export const LOGO_ANIMATION_MS = 1750;

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function logoSvg(size: number, opts: { animate?: boolean; label?: string } = {}): string {
  const g = GEOMETRY[size < 32 ? "small" : "normal"];
  const anim = !!opts.animate && !prefersReducedMotion();
  const id = `app-logo-m${++seq}`;
  const a11y = opts.label ? `role="img" aria-label="${opts.label}"` : `aria-hidden="true"`;
  const lines = g.lines.map((d) =>
    `<path pathLength="1" d="${d}" fill="none" stroke="#000" stroke-width="${g.stroke}" stroke-linecap="round" stroke-linejoin="round" ${anim
      ? `stroke-dasharray="1" stroke-dashoffset="1" stroke-opacity="0"><set attributeName="stroke-opacity" to="1" begin=".85s" fill="freeze"/><animate attributeName="stroke-dashoffset" from="1" to="0" begin=".85s" dur=".65s" calcMode="spline" keySplines=".45 0 .55 1" keyTimes="0;1" fill="freeze"/></path>`
      : "/>"}`).join("");
  const heads = g.heads.map(({ d, cx, cy }) =>
    `<g transform="translate(${cx} ${cy})"><g ${anim
      ? `transform="scale(0)"><animateTransform attributeName="transform" type="scale" values="0;1.2;1" keyTimes="0;.65;1" begin="1.45s" dur=".3s" fill="freeze"/>`
      : ">"}<path transform="translate(${-cx} ${-cy})" d="${d}" fill="#000" stroke="#000" stroke-width="2" stroke-linejoin="round"/></g></g>`).join("");
  return `<svg class="app-logo${anim ? " app-logo-anim" : ""}" width="${size}" height="${size}" viewBox="0 0 64 64" ${a11y} focusable="false">
    <mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
      <rect width="64" height="64" fill="#fff"/>${lines}${heads}
    </mask>
    <g mask="url(#${id})" fill="currentColor">
      <path class="app-logo-l" d="${g.panels[0]}" opacity=".7"/>
      <path class="app-logo-m" d="${g.panels[1]}"/>
      <path class="app-logo-r" d="${g.panels[2]}"/>
    </g>
  </svg>`;
}
