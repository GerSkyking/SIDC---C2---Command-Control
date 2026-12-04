// Regler-Füllung bis zum Griff (CSS-Variable --rb-fill, Darstellung wie die Regler im Band) für alle Regler in einem
// Container — auch wenn der Inhalt später per innerHTML neu aufgebaut wird (z. B. Panels „Karte“, „Layer“).
const fill = (input: HTMLInputElement): void => {
  const min = Number(input.min) || 0;
  const max = input.max === "" ? 100 : Number(input.max);
  const v = Number(input.value);
  input.style.setProperty("--rb-fill", `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`);
};

export function autoRangeFill(container: HTMLElement): void {
  const all = () => container.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(fill);
  all();
  container.addEventListener("input", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.matches?.('input[type="range"]')) fill(t);
  });
  new MutationObserver(all).observe(container, { childList: true, subtree: true });
}
