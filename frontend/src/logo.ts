// App-Logo: Faltkarte mit Angriffspfeil. Füllt mit currentColor, die Farbe kommt aus dem umgebenden CSS.
// Unter 32 px eine kräftigere Fassung (breitere Fugen, dickerer Pfeil), damit nichts zuläuft.
// Animiert: Karte faltet sich auf (CSS), danach zieht sich der Pfeil von links nach rechts (SMIL,
// weil Chrome CSS-Animationen innerhalb von <mask> nicht abspielt).

let seq = 0;

export function logoSvg(size: number, opts: { animate?: boolean; label?: string } = {}): string {
  const small = size < 32;
  const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const anim = !!opts.animate && !reduce;
  const id = `app-logo-m${++seq}`;
  const p = small
    ? { l: "M5 15 19 10v39L5 54Z", m: "M23.5 10l17 5v39l-17-5Z", r: "M45 15l14-5v39l-14 5Z" }
    : { l: "M6 15 21 10v39L6 54Z", m: "M24 10l16 5v39l-16-5Z", r: "M43 15l15-5v39l-15 5Z" };
  const head = small ? "M52.5 20.5 37 23.8l10.8 11.8Z" : "M51 22.5 38.5 25l8.8 9.6Z";
  const a11y = opts.label ? `role="img" aria-label="${opts.label}"` : `aria-hidden="true"`;
  const line = anim
    ? `stroke-dasharray="1" stroke-dashoffset="1" stroke-opacity="0"><set attributeName="stroke-opacity" to="1" begin=".85s" fill="freeze"/><animate attributeName="stroke-dashoffset" from="1" to="0" begin=".85s" dur=".6s" calcMode="spline" keySplines=".45 0 .55 1" keyTimes="0;1" fill="freeze"/></path>`
    : "/>";
  const headAnim = anim
    ? `transform="scale(0)"><animateTransform attributeName="transform" type="scale" values="0;1.2;1" keyTimes="0;.65;1" begin="1.4s" dur=".3s" fill="freeze"/>`
    : ">";
  return `<svg class="app-logo${anim ? " app-logo-anim" : ""}" width="${size}" height="${size}" viewBox="0 0 64 64" ${a11y} focusable="false">
    <mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
      <rect width="64" height="64" fill="#fff"/>
      <path pathLength="1" d="M9 49C21 47 31 39 41 31" fill="none" stroke="#000" stroke-width="${small ? 7.5 : 5.5}" stroke-linecap="round" ${line}
      <g transform="translate(46 27)"><g ${headAnim}<path transform="translate(-46 -27)" d="${head}" fill="#000" stroke="#000" stroke-width="2" stroke-linejoin="round"/></g></g>
    </mask>
    <g mask="url(#${id})" fill="currentColor">
      <path class="app-logo-l" d="${p.l}" opacity=".7"/>
      <path class="app-logo-m" d="${p.m}"/>
      <path class="app-logo-r" d="${p.r}"/>
    </g>
  </svg>`;
}
