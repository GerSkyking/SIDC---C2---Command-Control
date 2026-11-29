// Box „Anzeigegröße“ (Marker-/Textgröße, ohne Kopfzeile): Füllung der Regler bis zum Griff
// wie bei den Reglern im Band (CSS-Variable --rb-fill).
export function wireScaleBox(root: HTMLElement): void {
  const box = root.querySelector<HTMLElement>("#mkScale");
  if (!box) return;
  const fill = (input: HTMLInputElement): void => {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    input.style.setProperty("--rb-fill", `${((Number(input.value) - min) / (max - min)) * 100}%`);
  };
  box.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach((input) => {
    fill(input);
    input.addEventListener("input", () => fill(input));
  });
}
