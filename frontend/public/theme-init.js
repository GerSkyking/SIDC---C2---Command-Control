// Design vor dem ersten Zeichnen setzen, damit helle Einstellungen beim Laden nicht kurz dunkel aufblitzen.
// Gleiche Logik wie initTheme() in src/theme.ts (localStorage["sidc_theme"]: dark | light | system).
(function () {
  var choice = "dark";
  try {
    var saved = localStorage.getItem("sidc_theme");
    if (saved === "dark" || saved === "light" || saved === "system") choice = saved;
  } catch (e) {
    /* localStorage gesperrt: Standard dunkel */
  }
  if (choice === "system") choice = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = choice;
})();
