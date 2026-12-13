// Werkzeug-Panels (Linie, Punkt, Radierer) fest am Werkzeugknopf verankern statt frei verschiebbar:
// Das Panel steht neben dem Knopf (bei oben eingerasteter, waagerechter Leiste darunter) und „zoomt“ beim
// Öffnen kurz aus dem Knopf heraus (Skalierung + Einblenden, Ursprung = Knopfmitte). Mobil gilt die CSS-Anordnung
// als Blatt über der Leiste. Bei reduzierter Bewegung ohne Animation.
const GAP = 8;

export function anchorToolPanel(panel: HTMLElement, button: HTMLElement, toolbar: HTMLElement, signal?: AbortSignal): void {
  const mobile = () => window.matchMedia("(max-width: 760px)").matches;
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const position = (): void => {
    if (panel.hidden) return;
    if (mobile()) {
      panel.style.left = panel.style.top = "";
      return;
    }
    const b = button.getBoundingClientRect();
    const tb = toolbar.getBoundingClientRect();
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    const topGuard = (parseInt(getComputedStyle(panel).getPropertyValue("--topbar-h")) || 48) + 6;
    let left: number;
    let top: number;
    if (toolbar.classList.contains("mv-horizontal")) {
      // Leiste oben waagerecht: Panel unter dem Knopf, mittig dazu
      top = tb.bottom + GAP;
      left = b.left + b.width / 2 - w / 2;
    } else {
      // Leiste senkrecht: Panel neben der Leiste, Oberkante auf Höhe des Knopfes;
      // steht die Leiste in der rechten Fensterhälfte, öffnet es nach links
      left = tb.left + tb.width / 2 > window.innerWidth / 2 ? tb.left - GAP - w : tb.right + GAP;
      top = b.top - 6;
    }
    left = Math.max(4, Math.min(window.innerWidth - w - 4, left));
    top = Math.max(topGuard, Math.min(window.innerHeight - h - 8, top));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.style.right = panel.style.bottom = "auto";
    panel.style.transformOrigin = `${Math.round(b.left + b.width / 2 - left)}px ${Math.round(b.top + b.height / 2 - top)}px`;
  };

  let wasHidden = panel.hidden;
  new MutationObserver(() => {
    const nowHidden = panel.hidden;
    if (wasHidden && !nowHidden) {
      position();
      if (!reduced()) {
        // Während des Aufzoomens keinen Scrollbalken zeigen (Höhenbegrenzung greift kurz, bevor die Lage stimmt)
        panel.classList.add("tp-opening");
        const anim = panel.animate(
          [
            { opacity: 0, transform: "scale(0.85)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 180, easing: "cubic-bezier(.2,.9,.3,1)" },
        );
        const done = () => panel.classList.remove("tp-opening");
        anim.onfinish = done;
        anim.oncancel = done;
      }
    }
    wasHidden = nowHidden;
  }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });

  // Leiste verschoben/eingerastet, Fenstergröße geändert, Panel-Inhalt geändert: Lage nachführen (ohne Animation)
  new MutationObserver(position).observe(toolbar, { attributes: true, attributeFilter: ["style", "class"] });
  window.addEventListener("resize", position, { signal });
  new ResizeObserver(() => position()).observe(panel);
  position();
}
