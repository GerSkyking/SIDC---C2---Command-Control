// Hilfe-Overlay: erklärt Werkzeuge, Topbar und Tastenkürzel.
import { getLang, t } from "./i18n";
import { icon } from "./icons";
import { hotkeyRows, openSettings } from "./settings";

const DE = `
### Linke Werkzeugleiste
- **Karte bewegen** – Standard: Karte schieben/zoomen, Marker per **mittlerer Maustaste** ziehen.
- **Marker verschieben** – nur auf Touch-Geräten sichtbar (am Desktop: mittlere Maustaste).
- **Zeigen** – Karte fixiert, der Cursor wird anderen Nutzern in deren eigener Farbe angezeigt. **Linksklick** = großer gelber Ring um deinen Punkt, **rechte Maustaste halten und ziehen** = Pfeil, solange gehalten. Mit der **mittleren Maustaste** lässt sich die Karte weiter schieben.
- **Linie** – gerade Segmente klicken (Vorschau-Linie zum Cursor). Grüner Haken oder Doppelklick beendet, roter Papierkorb/**Rechtsklick**/Esc verwirft. Klick auf eine bestehende Linie wählt sie: Punkte ziehen, Zahnrad (Phase/Farbe), Papierkorb löscht.
- **Punkt** – einfachen Punkt setzen: Farbe (Palette oder beliebig über das gestrichelte Farbfeld), Größe, optionaler Text, Phase/Layer im Panel. Jeder Klick setzt einen Punkt, das Werkzeug bleibt aktiv. Klick auf einen Punkt (Karte bewegen) wählt ihn: ziehen verschiebt, Zahnrad ändert Farbe/Größe/Text/Phase, Papierkorb löscht. Der Text ist über die Suche auffindbar.
- **Lineal** – bedient wie Linie: Punkte klicken, je Teilstrecke die Entfernung, am Ende die Summe Σ. Messlinien bleiben (nur lokal) und lassen sich auswählen, ändern und löschen.
- **Radierer** – Kreis um den Cursor (Größe einstellbar, Panel verschiebbar/fixierbar, Durchmesser in Metern): Klicken/Ziehen löscht Marker, Linien, Punkte und Messlinien im Kreis.
- **Textfeld** – auf die Karte klicken → platzierbares Markdown-Notizfeld. Bearbeiten per Doppelklick, verschieben im Bewegen-Modus. Über den Bild-Button in der Notiz lässt sich ein hochgeladenes Bild als Verweis-Chip einfügen, Klick öffnet es groß.
- **Marker** – erst Position auf der Karte klicken, dann öffnet der Auswahl-Wizard (mit „Erweitert" für Modifikatoren). Verbindungs-Marker: weiter klicken, **Rechtsklick** beendet.
- **Ebenen** – Sat/Grid/Orte/Höhenlinien/Peaks einzeln ein- und ausblenden, jeweils mit Deckkraft.
- **Gruppen (ORBAT)** – Verbandsgliederung verwalten, Einheiten klonen (inkl. Untereinheiten), im Plan verwenden.
- **Favoriten** – gespeicherte Marker per Klick platzieren.
- **Rückgängig / Wiederholen** (Topbar) – eigene Verschiebe-/Bearbeiten-Aktionen zurücknehmen (**Strg+Z / Strg+Y**).

### Ribbon und Karte
- **3D** – Kippen an/aus (in 2D nur Drehen).
- **Navigations-Würfel** – Flächen = frontale Ansicht, obere Ecken = isometrisch, Ziehen dreht/kippt (Achse wird beim Ziehen automatisch gesperrt), Home-Button setzt die Ausgangsansicht zurück, Ring zeigt die Nordrichtung.
- **Text** – blendet Einheits-/Zusatztext an normalen Markern aus; die Beschriftung an Control-Measure-Symbolen (Phase Line, Boundary, CFL, Known Point, …) bleibt dabei immer stehen.
- **Datum/Zeit** – für den Screenshot-Zeitstempel (leer = jetzt).
- **Screenshot** – unter **Ausgabe → Optionen** stellst du Auflösung und Format ein (PNG, JPEG, WebP). Der Export enthält den Karteninhalt. Dateiname: *Plan_Phase_Zeit*.
- **Briefing-PDF** – je Phase eine Seite (Karte auf die Phasen-Marker gerahmt) + Notizen inkl. eingefügter Bilder.
- **Taktische Layer** (Listen-Symbol neben Ebenen) – BLUFOR / REDFOR / Zivil-GREENFOR / Unbekannt automatisch nach Identität, dazu eigene Layer (anlegen, löschen); jeweils Haken + Deckkraft nur für dich. Eigene Layer wählst du beim Platzieren, im Bearbeiten-Panel und bei Linien.
- **Zeus** – eigene Rolle (Admin → Nutzer/Gruppen). Missionsbauer geben Missionsbau-Phasen für Zeus frei (Standard 48 h, oder unbegrenzt); Zeus sieht dann die Spieler-Phase plus die freigegebenen Missionsbau-Phasen und kann dort arbeiten, setzt aber keine Elemente in Spieler-Phasen. Umschalter *Spieler / Zeus* im Zeitstrahl.
- **Mehrere Phasen** – im Bearbeiten-Panel/Marker-Baukasten unter „Weitere Phasen“ lässt sich ein Marker zusätzlich in weiteren Phasen derselben Ebene zeigen.
- **Zeitstrahl** – Phasen wählen/anlegen/löschen; Regler = Sichtbarkeit von Markern fremder Phasen.
- **Sprache der Kartenbeschriftung** – Sprache der Orts-/Kartenlabels.
- **Notizen** – verschiebbares Fenster, ein Reiter je Phase, Markdown.
- **Bild-Sidebar** (Bild-Symbol rechts) – Bilder hochladen, benennen, einer Phase zuordnen, Notiz hinterlegen. Ein Bild lässt sich mehrfach und über mehrere Phasen hinweg auf der Karte platzieren (Ziehen aus der Liste), jede Platzierung ist einzeln verschiebbar/skalierbar/löschbar, ohne das Bild selbst zu entfernen.
- **Versionsverlauf** – Stände sichern und wiederherstellen.
- **Präsentationsmodus** – Vollbild, nur Karte + Phasen (‹ ›, Pfeiltasten, Esc beendet).

### Tastenkürzel
- **Esc** – Werkzeug zurück auf „Karte bewegen" / offenes Fenster schließen.
- **Rechtsklick** (Karte bewegen) – Menü mit allen anderen Werkzeugen. Marker, Text, Linie, Punkt und Lineal starten direkt an der geklickten Stelle. Rechtsklick-Ziehen dreht die Karte (Drehen geht nur in diesem Werkzeug).
- **Rechtsklick** (Linie/Lineal) – laufende Linie verwerfen; (Marker-Kette) beenden.
- **Mittlere Maustaste ziehen** – Marker verschieben (im Karten-Modus).
- **Doppelklick** – bei aktiver Linie/Lineal: beenden.

### Einstellungen (Kontomenü)
Anzeigename, Theme, **Größe der oberen Leiste**, **Karte** (Sat-Bild: Helligkeit/Kontrast/Sättigung, Straßenfarben, Orte-Gruppen ein/aus), Tastenkürzel, API-Tokens, eigene Daten.

### Notizen
Markdown wird unterstützt; Leerzeilen erzeugen sichtbare Absätze.

### Marker bearbeiten
Klick auf einen Marker (im Modus „Karte bewegen" oder „Marker verschieben") öffnet das Bearbeiten-Fenster: Texte, Icon-Drehung, Phase, Sperren, **Erweitert** (Modifikatoren), Klonen, als Favorit speichern, Löschen. Klick außerhalb oder **Esc** schließt.

### Bilder auf der Karte
Ein platziertes Bild zeigt beim Überfahren Name/Notiz/Ersteller/Phase als Tooltip. Über das Zahnrad am Bild lässt sich diese Platzierung bearbeiten (eigene Phase, Mitskalieren mit der Karte) oder nur diese Platzierung entfernen – das Bild selbst und seine übrigen Platzierungen bleiben erhalten.
`;

const EN = `
### Left toolbar
- **Pan** – default: move/zoom the map, drag markers with the **middle mouse button**.
- **Move marker** – only shown on touch devices (desktop: middle mouse button).
- **Point** – map locked, your cursor is shown to others in your own colour. **Left-click** = big yellow ring around your dot, **hold right button and drag** = arrow while held. The **middle mouse button** still pans the map.
- **Line** – click straight segments (preview line to the cursor). Green check or double-click finishes, red trash/**right-click**/Esc discards. Clicking an existing line selects it: drag points, gear (phase/colour), trash deletes.
- **Dot** – place a simple dot: colour (palette or any colour via the dashed swatch), size, optional text, phase/layer in the panel. Every click places a dot, the tool stays active. Clicking a dot (Pan) selects it: drag to move, gear changes colour/size/text/phase, trash deletes. The text can be found via search.
- **Ruler** – works like Line: click points, distance per segment, total Σ at the end. Measure lines stay (local only) and can be selected, edited and deleted.
- **Eraser** – circle around the cursor (adjustable size, movable/pinnable panel, diameter in metres): click/drag deletes markers, lines, dots and measure lines inside the circle.
- **Text box** – click the map → a placeable Markdown note. Double-click to edit, drag in pan mode. The image button in a note inserts an uploaded image as a reference chip; clicking it opens the image full-size.
- **Marker** – click the position on the map first, then the picker wizard opens ("Advanced" for modifiers). Multi-point markers: keep clicking, **right-click** ends.
- **Layers** – toggle sat/grid/places/contours/peaks individually, each with opacity.
- **Groups (ORBAT)** – manage the order of battle, clone units (including sub-units), use them in the plan.
- **Favorites** – place a saved marker with one click.
- **Undo / Redo** (top bar) – revert your own move/edit actions (**Ctrl+Z / Ctrl+Y**).

### Ribbon and map
- **3D** – tilt on/off (2D only rotates).
- **Navigation cube** – faces = a straight-on view, top corners = isometric, dragging rotates/tilts (the axis locks automatically once you drag), the home button resets to the starting view, the ring shows north.
- **Text** – hides unit/extra text on normal markers; labels on control-measure symbols (phase line, boundary, CFL, known point, …) always stay visible.
- **Date/time** – for the screenshot timestamp (empty = now).
- **Screenshot** – choose the resolution and format (PNG, JPEG, WebP) under **Output → Options**. The export contains the map. Filename: *Plan_Phase_Time*.
- **Briefing PDF** – one page per phase (map framed to that phase's markers) + notes, including any inserted images.
- **Tactical layers** (list icon next to Layers) – BLUFOR / REDFOR / civilian-GREENFOR / unknown automatically by identity, plus custom layers (create, delete); each with checkbox + opacity just for you. Pick custom layers when placing, in the edit panel and for lines.
- **Zeus** – its own role (Admin → users/groups). Mission builders release builder phases to Zeus (default 48 h, or unlimited); Zeus then sees the player phase plus the released builder phases and can work there, but places nothing in player phases. *Player / Zeus* switch in the timeline.
- **Multiple phases** – under “More phases” in the edit panel/marker builder a marker can additionally be shown in further phases of the same plane.
- **Timeline** – pick/add/delete phases; slider = visibility of markers from other phases.
- **Map label language** – language of place/map labels.
- **Notes** – movable window, one tab per phase, Markdown.
- **Image sidebar** (image icon, right side) – upload images, name them, assign a phase, add a note. The same image can be placed on the map multiple times and across multiple phases (drag from the list); each placement can be moved/scaled/removed on its own without deleting the image itself.
- **Version history** – save and restore states.
- **Presentation mode** – fullscreen, map + phases only (‹ ›, arrow keys, Esc exits).

### Keyboard
- **Esc** – tool back to "Pan" / close the open window.
- **Right-click** (Pan) – menu with all other tools. Marker, text, line, dot and ruler start right at the clicked spot. Right-drag rotates the map (rotation only works in this tool).
- **Right-click** (Line/Ruler) – discard the running line; (marker chain) end it.
- **Middle-mouse drag** – move a marker (in pan mode).
- **Double-click** – with an active line/ruler: finish it.

### Settings (account menu)
Display name, theme, **top bar size**, **Map** (sat image brightness/contrast/saturation, road colours, place groups on/off), keybinds, API tokens, your data.

### Notes
Markdown is supported; blank lines create visible paragraph gaps.

### Editing a marker
Clicking a marker (in "Pan" or "Move marker" mode) opens the edit window: texts, icon rotation, phase, lock, **Advanced** (modifiers), clone, save as favorite, delete. Click outside or **Esc** closes it.

### Images on the map
Hovering a placed image shows its name/note/author/phase as a tooltip. The gear icon on the image edits that placement (its own phase, scale with map) or removes only that placement – the image itself and its other placements are kept.
`;

// winziger Markdown-Teil-Renderer (nur ###, **, -, Absätze) – Eingabe ist statisch/vertrauenswürdig
function mini(md: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const out: string[] = [];
  let inList = false;
  for (const raw of md.trim().split("\n")) {
    const line = raw.trim();
    if (!line) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const li = line.match(/^-\s+(.*)$/);
    const fmt = (s: string) =>
      esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/„([^"]+)"/g, "„<em>$1</em>“");
    if (h) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      out.push(`<h3>${fmt(h[2])}</h3>`);
    } else if (li) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${fmt(li[1])}</li>`);
    } else {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      out.push(`<p>${fmt(line)}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("");
}

// Aktuelle Tastenbelegung (inkl. persönlicher Anpassungen aus den Einstellungen)
function keybindSection(): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const en = getLang() === "en";
  const rows = hotkeyRows()
    .map((r) => `<li><kbd>${esc(r.key)}</kbd> – ${esc(r.label)}</li>`)
    .join("");
  return `<h3>${en ? "Your tool shortcuts" : "Deine Werkzeugkürzel"}</h3>
    <ul class="help-keys">${rows}<li>${esc(t("search.helpKey"))}</li></ul>
    <p class="muted">${en ? "Ctrl+Z / Ctrl+Y also undo/redo." : "Strg+Z / Strg+Y machen rückgängig bzw. wiederholen."}</p>
    <button type="button" data-change-keys>${icon("keyboard", 16)}${esc(t("help.changeKeys"))}</button>`;
}

export function openHelp(): void {
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create help-card ws-palette";
  dialog.setAttribute("aria-labelledby", "plan-help-title");
  const [toolbar, ribbon, shortcuts, settings, notes, markers, images] = (getLang() === "en" ? EN : DE).trim().split(/\n(?=### )/);
  const tabs = [
    { id: "tools", label: "help.tabTools", main: mini(toolbar), details: [mini(markers)] },
    { id: "plan", label: "help.tabPlan", main: mini(ribbon), details: [mini(notes), mini(images)] },
    { id: "keys", label: "help.tabKeys", main: keybindSection(), details: [mini(shortcuts), mini(settings)] },
  ];
  dialog.innerHTML = `<div class="plan-create-form">
      <div class="help-nav">
        <header class="plan-create-head">
          <h2 id="plan-help-title">${t("help.title")}</h2>
          <button type="button" class="icon-btn" data-close autofocus aria-label="${t("common.close")}">${icon("x", 18)}</button>
        </header>
        <div class="pt-tabs help-tabs" role="tablist" aria-labelledby="plan-help-title">
          ${tabs.map(({ id, label }) => `<button type="button" class="pt-tab" role="tab" id="help-tab-${id}" aria-controls="help-panel-${id}">${t(label)}</button>`).join("")}
        </div>
      </div>
      <div class="plan-create-body help-body">
        ${tabs.map(({ id, main, details }) => `<div class="help-panel" id="help-panel-${id}" role="tabpanel" aria-labelledby="help-tab-${id}" tabindex="0" inert>
          <section class="help-section help-main">${main}</section>
          <div class="help-details">${details.map((content) => `<section class="help-section">${content}</section>`).join("")}</div>
        </div>`).join("")}
      </div>
    </div>`;
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const panels = [...dialog.querySelectorAll<HTMLElement>("[role=tabpanel]")];
  const select = (index: number, focus = false) => {
    buttons.forEach((button, i) => {
      const active = i === index;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      panels[i].inert = !active;
    });
    panels[index].scrollTop = 0;
    if (focus) buttons[index].focus();
  };
  buttons.forEach((button, i) => {
    button.addEventListener("click", () => select(i));
    button.addEventListener("keydown", (event) => {
      const next = event.key === "ArrowRight" ? (i + 1) % tabs.length
        : event.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length
        : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
      if (next < 0) return;
      event.preventDefault();
      select(next, true);
    });
  });
  select(0);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.querySelector("[data-close]")!.addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-change-keys]")!.addEventListener("click", () => {
    dialog.close();
    openSettings("keys");
  });
  document.body.append(dialog);
  dialog.showModal();
}
