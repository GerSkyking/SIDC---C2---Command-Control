# SIDC – C2 – Handbuch

Stand **2026-11-11**. Das Handbuch ist nach Aufgaben aufgebaut: Teil A erklärt das Grundprinzip, Teil B die typischen
Abläufe Schritt für Schritt, Teil C ist das Nachschlagewerk. Änderungen stehen im [`CHANGELOG`](../CHANGELOG.md),
Betrieb/Installation im [`README`](../README.md).

---

# Teil A – Grundprinzip

## A1. Rollen

| Rolle | Was sie tut |
|---|---|
| **Spieler** | jede angemeldete Person: freigegebene Pläne ansehen |
| **HQ** | plant in der Spieler-Ebene: Objekte, Phasen, Links, Spieler-OPORD |
| **Missionsbau** | baut die Mission: liest die Spieler-Ebene, schreibt Missionsbau |
| **Missionsbau-Führung** | wie Missionsbau, zusätzlich Phasen, Links und Missionsbau-Briefing |
| **Zeus** | leitet im Spiel: liest Spieler und Missionsbau, schreibt Zeus |
| **Zeus-Führung** | wie Zeus, zusätzlich Phasen, Links und Zeus-Briefing |
| **Missionsplaner** | alle Ebenen, Freigaben, Vererbung, Archiv, Projekte, ORBAT; vergibt HQ |
| **Admin** | alles, inklusive Benutzer und Log |
| **Techniker** | Server-Einstellungen, Kataloge und Karten |

Rollen vergibt der Admin unter *Benutzer & Gruppen*; wahlweise kommen HQ, Missionsbau, Zeus und Techniker aus
OIDC-Gruppen. Eine Person kann mehrere Rollen haben.

## A2. Ebenen: wer sieht was?

| Ebene | Spieler | HQ | Missionsbau | Zeus | Planer/Admin |
|---|---|---|---|---|---|
| **Spieler** | lesen | schreiben | lesen | lesen | schreiben |
| **Missionsbau** | – | – | schreiben | lesen | schreiben |
| **Zeus** | – | – | – | schreiben | schreiben |
| **Planung** (Missionsplanung Global) | lesen | lesen | lesen | lesen | schreiben |

Ein Plan ist für Spieler/HQ, Missionsbau und Zeus erst sichtbar, wenn er **für diese Rolle freigegeben** ist. Missionsplaner,
Admin und wer den Plan angelegt hat, sehen ihn immer.

Inhalte der **Missionsplanung** sieht jeder, der den Plan öffnen darf, auch über öffentliche Links. Er erscheint als
*Missionsplanung Global* und lässt sich mit einem eigenen Regler abdunkeln. Interne Entwürfe gehören deshalb in einen
eigenen Plan, den du niemandem freigibst.

Die **Ansicht** oben im Plan gibt dir die Rechte der gewählten Rolle. Die Ansicht *Spieler* ist für HQ die Arbeitsansicht
(Spieler plus HQ). Missionsplaner und Admin sind in jeder Ansicht die Führung dieser Rolle und können dort schreiben,
Phasen anlegen und Links erstellen. Alle anderen haben in einer fremden Ansicht nur, was sie dort dürfen: Missionsbau
und Zeus lesen in der Ansicht *Spieler* nur. Der Wechsel baut die Ansicht neu auf, der Kartenausschnitt bleibt. Notizen schreibt, wer in der
Ebene der Phase schreiben darf. ORBAT-Marker setzen und ändern nur Missionsplaner und Admin, und zwar in der
Planer-Ansicht. Ein **Local-Admin** hat alle Rollen.

## A3. Begriffe

| Begriff | Bedeutung |
|---|---|
| **Plan** | eine Karte mit Markern, Linien, Textfeldern, Bildern – gemeinsam in Echtzeit bearbeitet |
| **Phase** | ein Zeitabschnitt im Zeitstrahl. Jedes Element gehört zu einer Phase (Standard: die gerade aktive). Jede Ebene hat ihre eigene Spur |
| **Layer** | eine Sichtbarkeits-Gruppe, die du ein-/ausblenden und abdunkeln kannst: automatisch nach Identität (BLUFOR/REDFOR/…), eigene Layer pro Plan |
| **Karte** | die Grundkarte selbst (Satellit, Gitter, Höhenlinien, Orte …) – im Menü *Karte* |
| **Projekt** | die Klammer um eine Mission im Bereich *Missionsbau*: Dateien, Pläne, Aufgaben, Whiteboard, Feedback |
| **Stern** | ein markierter Ort im Plan, der auf etwas im Projekt zeigt (Aufgabe, Haftnotiz, Datei …). **Gelb** = Spieler-Ebene, **pink** = Missionsbau |

---

# Teil B – Abläufe

## B1. Einen Plan anlegen und teilen

1. Sidebar → **Pläne** → Name und Karte wählen → *Erstellen*. Pläne lassen sich in **Ordnern** ablegen (Drag & Drop).
2. Beim ersten Öffnen fragt C2 den **Missionsbeginn** ab und legt daraus die ersten Phasen an.
3. Unter **Export & Freigabe → Berechtigungen** den Plan pro Rolle freigeben (Spieler, Missionsbau, Zeus).
4. Unter **Teilen** **öffentliche Links** erzeugen: Ebenen, Phasen, Lesen oder Schreiben, Ablauf (Standard 1 Woche) oder
   „bis zur Archivierung“. Anmelden muss sich niemand; Gäste wählen einmal einen Namen.
5. **Archivieren** (im Freigabe-Dialog) friert den Plan ein; zurückholen über *Archiv* auf der Startseite.

*Klonen* kopiert einen Plan samt Phasen, Layern, Markern und Linien in einen Zielordner (Textfelder/Sterne werden nicht
mitkopiert).

## B2. Auf der Karte planen

Werkzeugleiste links (nur mit Bearbeitungsrecht). Tasten sind die Standardbelegung, änderbar im Zahnrad.

| Werkzeug | Taste | So geht's |
|---|---|---|
| Karte bewegen | `W` | Schieben/Zoomen; Marker anklicken = bearbeiten; mittlere Maustaste zieht Marker |
| Zeigen | `A` | dein Cursor erscheint bei allen; rechte Maustaste zieht einen Pfeil |
| Linie | `D` | Punkte klicken, grüner Haken / Doppelklick beendet (Rechtsklick/Esc verwirft); Klick auf den grünen Startpunkt schließt zur **Fläche** (siehe unten); Farbe, Breite, Phase, Layer im Menü |
| Punkt | `P` | einfachen Punkt setzen: Farbe (Palette oder beliebig), Größe, optionaler Text, Phase, Layer im Menü; jeder Klick setzt einen Punkt, das Werkzeug bleibt aktiv (siehe unten) |
| Marker verschieben | `M` | (v. a. Touch) Marker ziehen |
| Lineal | `F` | beliebig viele Punkte, Teil- und Gesamtstrecke; grüner Haken / Doppelklick beendet (Rechtsklick verwirft); Messlinien bleiben stehen |
| Radierer | `S` | löscht alles im Kreis (Größe einstellbar) |
| Textfeld | `T` | Markdown-Notiz auf die Karte setzen |
| Marker setzen | `Leertaste` | Position klicken → Marker-Auswahl (QuickMenü, Katalog oder **Marker-Baukasten**) |
| Favoriten | `R` | gespeicherte Marker per Klick setzen |
| **Ort markieren** | – | nur in Projekt-Plänen, siehe **B5** |

Außerdem: `Q`/`E` Rückgängig/Wiederholen, `X`/`C`/`V` Ausschneiden/Kopieren/Einfügen, `←`/`→` Phase wechseln,
`Y` Phasen-Notizen, `N` nach Norden, `Esc` bricht ab bzw. schließt Fenster.

**Im Plan suchen:** Lupe in der Topbar oder `Strg+F` bzw. `/`. Gesucht wird beim Tippen in Markern (Beschriftung,
Zusatztext, Symbolname), Notizen und Sternen (auch verknüpfte Orte/Titel), benannten Linien/Flächen, Punkten (Text), Kartenbildern
(Name, Notiz), Ortsnamen der Karte und Phasen – Groß/klein egal, Umlaute tolerant (`mueller` = `müller` = `muller`).
Pfeiltasten + `Enter` oder Klick: die Karte fliegt hin und der Treffer leuchtet ~3 s auf. Liegt er in einer anderen
Phase, wechselt die Ansicht dorthin; liegt er in einem ausgeblendeten Layer, wird der Layer wieder eingeblendet (beides
steht vorher in der Trefferliste). Gefunden wird nur, was deine aktuelle Ansicht (Spieler/Missionsbau/Zeus) zeigen darf.
`Esc` leert bzw. schließt. Funktioniert auch mit Nur-Lese-Zugriff und am Handy.

**Benannte Flächen:** Zeichnest du mit dem Linien-Werkzeug mindestens drei Punkte und fährst zurück an den Startpunkt,
wird er grün – ein Klick schließt die Linie zur Fläche. Im folgenden Fenster gibst du optional einen **Namen** und ein
**Symbol** an (*Symbol wählen …* öffnet die Marker-Auswahl; alternativ *SIDC direkt eingeben*) und legst fest, ob die
Fläche **schraffiert** wird. *Übernehmen* speichert, *Ohne Namen* oder Esc lässt sie unbenannt. Auf der Karte steht am
Schwerpunkt das Symbol über dem Namen, darunter klein die Flächengröße. Einheiten-/Punktsymbole werden gezeichnet; Symbole,
die sich nicht als Punkt darstellen lassen, entfallen (dann nur der Name). Nachträglich: Fläche anklicken → Zahnrad
(Name, Symbol, Füllung, *Geschlossene Fläche* an/aus) oder Stützpunkte ziehen. Rückgängig/Wiederholen gilt auch hier.

**Punkte:** Das Werkzeug *Punkt* (`P`, direkt unter *Linie*) setzt mit jedem Klick einen farbigen Punkt. Im Menü daneben
(beweglich und anheftbar wie das Linien-Menü) wählst du die **Farbe** – aus der Linien-Palette oder über das gestrichelte
Feld eine **beliebige Farbe** –, die **Größe** (klein/mittel/groß), einen optionalen **Text** sowie Phase, weitere Phasen
und Layer. Der Text steht rechts neben dem Punkt in Punktfarbe mit Kontrast-Rand. Nachträglich: Punkt anklicken (Karte
bewegen) → ziehen verschiebt ihn, Zahnrad ändert Farbe/Größe/Text/Phase/Layer, Papierkorb löscht. Rückgängig/Wiederholen,
Radierer, Suche (über den Text), öffentliche Ansicht, Screenshot und Briefing-PDF berücksichtigen Punkte wie Linien.

**Marker bearbeiten:** Maus über den Marker zeigt Ersteller, Phase und Layer plus Schnellknöpfe (Löschen · Verschieben ·
Bearbeiten). Im Bearbeiten-Fenster: Texte, Drehung, Größe, Phase (auch mehrere), Layer, Sperren, Modifikatoren,
Klonen, Als Favorit speichern.

## B3. Mit Phasen arbeiten

- Der **Zeitstrahl** oben zeigt je Ebene eine Spur. Klick wählt eine Phase, Ziehen verschiebt sie, an den Kanten änderst du
  die Dauer (mindestens 5 Minuten). **+** an der Spur legt eine Phase an, die an die letzte Phase **derselben Spur**
  anschließt; andere Phasen verschieben sich nie. Phasen derselben Spur, die sich zeitlich überschneiden, bleiben fast voll
  sichtbar (90 %).
- Neue Elemente landen in der **aktiven Phase**; über *Weitere Phasen* erscheint ein Element auch in anderen Phasen derselben Ebene.
- **Ansicht** (Spieler · Missionsbau · Zeus · Planer) und die **Regler** bestimmen, wie stark andere Ebenen und Phasen durchscheinen.
- **Phasen-Notizen** (`Y` oder Doppelklick auf einen Balken): Markdown-Text je Phase, auch mit Bildern.
- Gelöschte Phasen liegen samt Inhalt im **Phasen-Papierkorb**; endgültig löschen nur Missionsplaner und Admin.
- **Vererben** (Missionsplaner/Admin, Planer-Ansicht): Du wählst im **eigenen** Plan eine oder mehrere Phasen und die
  Zielpläne (gleiche Karte); eine Vorschau sagt, wer den Inhalt dort sieht. Änderungen am Ursprung wirken überall.
  Im Zielplan legst du unter **Neue Objekte in** fest, ob Neues in die aktuelle Phase oder in eine Ursprungsphase kommt
  (das gilt nur, solange du eine Phase derselben Ebene gewählt hast).
- **Projektinhalte platzieren:** Setzt ein Missionsplaner oder Admin einen Stern oder ein Textfeld mit einem Verweis auf
  Datei, Aufgabe, Haftnotiz oder Bild in eine Phase, öffnet sich der Inhalt für alle, die die Notiz sehen (auch Zeus,
  Missionsbau und öffentliche Links), in einem Fenster. Zugriff auf das Projekt braucht man dafür nicht.

## B4. Eine Mission bauen (Missionsbau)

1. **Projekt anlegen:** Sidebar → **Projekte** → *Neues Projekt* (nur Missionsplaner und Admin). Du bist Owner. Unter **Mitglieder** holst du
   Leute oder Gruppen dazu (*Betrachter* lesen, *Bearbeiter* schreiben) – so lagerst du Teile an Einzelne aus.
2. **Konzept schreiben:** Reiter **Missionsbau** = Dateibaum mit Markdown-Dateien (nur Missionsbau). *Neue Datei* bietet
   Vorlagen (Missionskonzept, Befehl 5-Absatz, Briefing, Charakter, Fraktion, Ort, Szene). Überschriften mit Uhrzeit
   (`## 06:30 Anmarsch`, `## T+01:30 Feindkontakt`) erscheinen automatisch in der **Zeitleiste**; der Reiter
   **Verzeichnis** sortiert die Dateien nach Typ.
3. **Plan im Projekt anlegen:** Reiter **Pläne** → Plan erstellen. Pläne behalten ihre eigene Freigabe (B1) – die
   Projektrolle gibt keine Planrechte.
4. **Orte markieren:** im Plan Werkzeug **Ort markieren** (Kartennadel mit Stern) – siehe **B5**.
5. **Arbeit verteilen:** Reiter **Aufgaben** (Kanban: Offen · In Arbeit · Review · Erledigt) mit Zuständigen, Fälligkeit,
   Priorität; Fragen klärst du in der *Diskussion* der Aufgabe (`@name`, `@projekt`).
6. **Vorgaben im Plan:** Die Spur *Missionsbau* enthält, was Spieler nicht sehen sollen. Die Ansicht schaltest du im
   Zeitstrahl um.

## B5. Orte markieren (Sterne)

So kommen Orte, Personen, Aufgaben, Notizen und Dateien an einen Ort auf der Karte. Das Werkzeug gibt es nur für den
Missionsbau und nur in Plänen, die zu einem Projekt gehören.

1. Werkzeug **Ort markieren** wählen und **auf die Karte klicken** – der Stern steht sofort.
2. Im Fenster **„Was ist hier?“** festlegen:
   - **Neu im Verzeichnis** – *Ort* (vorausgewählt), *Charakter*, *Fraktion*, *Szene*, *Missionskonzept*,
     *Befehl (5-Absatz)*, *Briefing* oder *Sonstiges*: Name und Beschreibung eingeben, daraus wird eine Datei aus der
     passenden Vorlage im Bereich Missionsbau, die sofort im **Verzeichnis** einsortiert ist und auf den Plan verweist.
   - **Aufgabe** – Titel, *Was soll hier passieren?*, Zuständig, Fällig, Priorität. Die Aufgabe entsteht im Projekt
     (mit Bezug zu diesem Plan).
   - **Haftnotiz** – landet auf dem Whiteboard des Projekts.
   - **Bestehendes verknüpfen** – vorhandene Datei, Aufgabe, Plan, Notiz, Bild oder Ort auswählen; optional mit eigener
     Bezeichnung und Beschreibung.
   - **Nur Kartennotiz** – ein normales Textfeld, ohne Eintrag im Projekt.
3. **Phase wählen:** Die Ebene der Phase bestimmt, wer den Stern sieht: in einer Spieler-Phase **gelb**, in einer
   Missionsbau-Phase **pink** (Spieler sehen ihn nie).
4. *Anlegen*. Neues (Verzeichnis-Eintrag, Aufgabe, Haftnotiz) braucht Bearbeiter-Recht im Projekt; fehlt es, sind die
   Knöpfe gesperrt und der Dialog sagt, warum (z. B. „nicht im Projekt eingetragen“).

**Bereich um den Stern:** Wie groß der Platz ist, legst du mit einem Bereich fest – beim Anlegen per Häkchen *Danach
Bereich um den Stern zeichnen* oder später über den Knopf *Bereich* am Stern. Linksklicks setzen die Ecken; ein Klick auf
den (grün markierten) Startpunkt schließt die Fläche, sie wird schraffiert (Füllung 25 %, Rand 50 %). Eine offene Linie
übernimmst du mit ✓, Enter oder Rechtsklick; Esc bricht ab. Später: Bereich anklicken → Ecken ziehen, in der Leiste
*Fertig*, *Neu zeichnen* oder *Entfernen*. Verschiebst du den Stern, wandert der Bereich mit. Farbe und Sichtbarkeit
folgen dem Stern (pink = Missionsbau, sonst gelb). Unter dem Stern steht klein die **Größe** des Bereichs (Fläche,
z. B. 2,4 ha; bei offener Linie die Länge) – sie aktualisiert sich beim Zeichnen und Ecken-Ziehen.

Auf der Karte: Neben dem Stern stehen die verknüpften Ziele – Klick öffnet sie (in einem neuen Tab). Die Beschreibung
erscheint beim Überfahren. Darüber erscheinen die Knöpfe Einklappen · Bearbeiten · Löschen; sie bleiben
nach dem Verlassen kurz stehen, damit du sie auch beim eingeklappten Stern erreichst. Im Projekt zeigt jedes
Ziel unter **„Erwähnt in …“**, auf welchem Plan es markiert ist, und **Verzeichnis → Auf der Karte** listet alle Sterne
und Notizen aller Pläne (pink/gelb) mit Sprung an die Stelle.

**Textfelder** (`T`) funktionieren genauso: Sie gehören zu einer Phase und damit zu deren Ebene.

## B6. Als Zeus arbeiten

1. Admin vergibt die Rolle **Zeus** (oder sie kommt aus der Anmeldung); der Plan muss für Zeus freigegeben sein.
2. In der Zeus-Ansicht siehst du die Zeus-Spur und darüber, was aus Spieler und Missionsbau zur selben Zeit passiert.
3. Ändern kannst du nur die Zeus-Ebene. Phasen und Zeus-Briefing verwaltet die **Zeus-Führung**.

## B7. Briefing und Export

- **OPORD** (Start → *OPORD*): Briefing aus Bausteinen (Spieler-OPORD, Missionsbau-, Zeus-Briefing) bearbeiten und über
  *PDF / Drucken* ausgeben. Automatik-Bausteine (Zeitraum, Phasen, ORBAT) kommen immer aus der Ebene des Briefings.
  *Abbrechen* schließt ohne zu speichern (mit Rückfrage, wenn etwas geändert wurde).
- **Eigene Vorlagen** (*Vorlagen* im Briefing): den Aufbau unter einem Namen speichern, wahlweise mit den Texten. Die Liste
  zeigt Ersteller und Datum. Wer das Briefing schreiben darf, kann speichern und laden; überschreiben und löschen kann man
  eigene Vorlagen, Missionsplaner und Admin alle. Bilder gehören zum Plan und werden nicht mitgespeichert.
- **Vorschau:** Der Knopf im OPORD-Fenster zeigt das Dokument auf weißen Seiten, auch mit noch nicht gespeicherten
  Änderungen. Von dort geht es direkt zu *PDF / Drucken*.
- **PDF-Briefing** (Export & Freigabe): je Phase eine Seite mit Kartenausschnitt, Phasen-Notizen und Bildern.
- **Screenshot** (Kamera): nur Karteninhalt, Auflösung/Format wählbar, militärischer DTG unten links.
- **Präsentationsmodus**: Vollbild ohne Bedienelemente für die Besprechung.
- Dateien im Projekt: *Als Markdown herunterladen* und *Drucken / PDF*.

## B8. Zusammenarbeit

- **Chat** (Sidebar): Direktnachrichten, Gruppen, Chats zu einer Rolle, Gruppe oder einem Projekt. `@zeus`, `@missionsbau`, `@hq` usw. sprechen alle mit der Rolle an. Enter sendet,
  Umschalt+Enter = neue Zeile. Oben die feste Unterhaltung **System** mit allen Benachrichtigungen.
- **Benachrichtigungen außerhalb der Seite** (Zahnrad → *Benachrichtigungen*): Erwähnungen, Zuweisungen und neue Zugriffe
  an *Discord-DM*, *Web-Push*, *ntfy*, *Gotify*, *Matrix*, *Webhook* oder *E-Mail*. Pro Kanal wählbar, welche Arten
  ankommen; *Testnachricht* prüft den Kanal. Auf Discord-DMs lässt sich direkt antworten. Web-Push auf dem iPhone nur,
  wenn die Seite zum Home-Bildschirm hinzugefügt wurde.
- **Discord-Brücke:** Ein Gruppen-Chat läuft synchron mit einem Discord-Kanal (nur Admins, Admin → Einstellungen → *Discord-Brücke*, oder
  Code aus dem Chat-Kopf mit `/c2 link` in Discord).

---

# Teil C – Nachschlagen

## C1. Rechte im Detail

| Thema | Regel |
|---|---|
| Ebenen | siehe A2; Gruppen geben keine Planrechte, sie dienen nur dem Chat |
| Phasen anlegen/ändern | HQ (Spieler), Missionsbau-Führung, Zeus-Führung; Missionsplaner und Admin überall |
| Links erzeugen | HQ, Missionsbau-/Zeus-Führung, Missionsplaner, Admin – nie mehr, als man selbst darf |
| Vererben, Archivieren, Endgültig löschen | Missionsplaner und Admin |
| Freigeben (*Berechtigungen*) | Missionsplaner, Admin und wer den Plan angelegt hat (Führungen nicht, sie könnten sich sonst selbst aussperren) |
| Phasen-Notizen schreiben | wer in der Ebene schreiben darf (HQ bei Spieler, Missionsbau, Zeus, Planer/Admin) |
| Schreiben über einen Link | je Ebene wählbar, nur in Ebenen, in denen der Ersteller selbst schreibt |
| Pläne erstellen | Rollen aus `CREATE_PLAN_ROLES` (Standard HQ, Missionsplaner, Admin) oder Häkchen am Konto |
| Projekte | nur Missionsplaner und Admin sehen den Bereich |
| ORBAT | siehe unten |
| API-Schlüssel | alle außer reine Spieler; ein Schlüssel gilt nur, solange sein Konto eine Rolle dafür hat |
| Marker-Sperre | gesperrte Marker ändert/löscht nur der Plan-Owner |

Alle Rechte prüft der Server bei jeder Aktion; Rechteänderungen wirken sofort, auch in offenen Plänen und Links.

**ORBAT**

- Anlegen, importieren, ändern, platzieren und löschen: nur Missionsplaner und Admin. Im Plan geht das auch direkt:
  Zahnrad in *ORBAT im Plan* oder *Einheit bearbeiten* im Bearbeiten-Fenster eines ORBAT-Markers. Ein neues Symbol wird
  auf die Marker übernommen, die noch das alte zeigen.
- **Freigaben** (⋯ → *Zugriff / Freigaben*) gehen an Rollen, Gruppen oder Personen, mit Suchfeld. *Lesen*: ORBAT ansehen,
  auch im Plan mit voller Stärke. *Bewegen*: zusätzlich die Marker dieser ORBAT verschieben, aber nur in Ebenen, die man
  ohnehin beschreiben darf. Beispiel: HQ verschiebt in der Spieler-Ebene, nicht in der Missionsplanung.
- Spieler ohne Freigabe sehen die eigene Seite (Freund, vermutlich Freund) vollständig und sonst nur die freigegebene Stärke.
- **Weitere Marker-Felder:** *Weitere Felder* im Assistenten und im Bearbeiten-Fenster: Menge, Typ, Geschwindigkeit,
  Höhe/Tiefe, Kampfwert, Landeskennung, Stabskommentar, Verstärkt/Vermindert, je nach Marker-Gruppe. Auf der Karte
  steht eine Kurzzeile, Land und Stabskommentar nur in der Info. Den Katalog *Felder je Marker-Gruppe*
  (`SIDC_AppendixConfig.json`) lädt man wie die anderen Kataloge hoch.
- **Seite:** alle sieben Identitäten (Pending, Unbekannt, vermutlich Freund, Freund, Neutral, Verdächtig, Feind).
- **Symbole:** APP-6E (Version 16). Der Server setzt das Bild aus den Ebenen in `backend/app/symbols/` zusammen
  (Herkunft und Lizenzen in `NOTICE.txt`). Ältere APP-6D-Codes behalten ihr bisheriges Bild.

## C2. Topbar im Plan

| Element | Funktion |
|---|---|
| **3D** | Kippen an/aus (in 2D nur drehen) |
| **Lock Rotation** / **↑** | Drehung sperren / nach Norden ausrichten |
| **Datum/Zeit** | Zeitstempel für Screenshot und Briefing (leer = jetzt) |
| **Kamera** | Screenshot |
| **Briefing** | PDF-Export |
| **Kartensprache** | Sprache der Ortsnamen (13 Sprachen) |
| **Lupe** | Im Plan suchen (`Strg+F` oder `/`, siehe B2) |
| **Präsentation**, **Versionen**, **Hilfe** | Vollbild · Versionsverlauf (sichern/wiederherstellen) · Kurzhilfe |
| **Zahnrad** | Einstellungen (siehe C4) |
| **Zugriff / Freigaben** | Freigaben und öffentliche Links (Owner) |
| Cursor-Anzeige rechts | X/Y-Koordinate und Höhe unter dem Mauszeiger |
| **UI Scale** | Marker- und Textgröße nur für dich |

Unter der Topbar liegt der **Zeitstrahl** (B3) mit Phasen-Notizen, Zoom, Ansicht Spieler/Missionsbau/Zeus und den
Reglern *Sichtbarkeit fremder Phasen* und *Transparenz Spieler ↔ Missionsbau*.

## C3. Menüs *Karte* und *Layer* (Werkzeugleiste)

- **Karte:** Satellit (auch vereinfacht), Gitter, Gebäude, Straßen, Gewässer, Stromleitungen, Bäume, Orte, Höhenlinien
  (alle 10 m), Höhenpunkte – je mit Deckkraft-Regler.
- **Layer:** BLUFOR / REDFOR / Zivil-GREENFOR / Unbekannt (automatisch nach Identität), eigene Layer des Plans
  (wer schreiben darf, legt sie an und ordnet Marker/Linien/Messlinien zu). Haken und Deckkraft gelten nur für dich.
- **ViewCube** unten rechts: Ansicht von oben / N / S / O / W, Ziehen dreht und kippt.

## C4. Einstellungen (Zahnrad)

Theme (Dunkel/Hell/System), im hellen Design zusätzlich die Farbe (Ocker als Standard, Terrakotta, Coyote, Oliv, Petrol, Türkis, Blau, Stahlblau; gilt pro Browser), Sprache, Tastenkürzel (Taste anklicken, neue Taste drücken, `Esc` bricht ab),
Topbar-Größe, **Marker-Anzeige** (*Marker-Texte anzeigen*, *Ausführliche Marker-Info beim Überfahren*),
Satellitenbild (Helligkeit/Kontrast/Sättigung), Straßenfarben, Benachrichtigungen, API-Tokens.

## C5. Projekt-Reiter

Projekte sehen nur Missionsplaner und Admin.

| Reiter | Inhalt |
|---|---|
| **Übersicht** | Stufe, Meilensteine, offene/fällige Aufgaben je Person, zuletzt Geändertes, neues Feedback |
| **Aktivität** | wer wann was gemacht hat |
| **Missionsbau** | Dateibaum + Markdown-Editor (`Strg+S` speichert, Konflikte werden gemeldet), Kommentare, Versionen, Bilder |
| **Verzeichnis** | Dateien nach Typ (Personen, Fraktionen, Orte, Szenen …) und **Auf der Karte** (alle Sterne/Notizen) |
| **Zeitleiste** | alle Überschriften mit Zeitangabe aus allen Dateien |
| **Pläne** | Pläne des Projekts (Ordner, Drag & Drop, bestehende Pläne hierher verschieben) |
| **Aufgaben** | Kanban mit Diskussion und Verlauf |
| **Feedback** | Rückmeldungen (intern und extern), zu Aufgabe machen |
| **Whiteboard** | Haftnotizen |
| **Mitglieder** | Nutzer/Gruppen und Rollen |

**Verknüpfungs-Codes:** Überall in Markdown lassen sich `{{doc:…}}`, `{{task:…}}`, `{{plan:…}}`, `{{note:…}}`,
`{{img:…}}` und `{{place:Karte:Ort}}` einsetzen (Knopf *Verweis einfügen* in der Formatierungsleiste oder *Code kopieren*
am Ziel). Sie erscheinen als Chip mit dem aktuellen Namen; nicht sichtbare Ziele als grauer Chip. Die Suche im
Projektkopf (`/`) findet Titel und Inhalte.

Ältere Projekte mit Dateien im früheren Bereich *Öffentlich* behalten diese; sie bleiben über Verweise, Verzeichnis und
Zeitleiste erreichbar.

## C6. Feedback von außen (ohne Login)

Der Projekt-Owner schaltet im Reiter *Feedback* die Schnittstelle ein (*Token erzeugen*). Wer den Link kennt, kann
Rückmeldungen einsenden und sieht nur den Projektnamen. *Neu erzeugen* macht das alte Token ungültig, *Abschalten*
schließt die Schnittstelle, archivierte Projekte nehmen nichts an. Grenzen: Titel 200, Text 5000, Name 80 Zeichen;
10 Einsendungen je IP und 10 Minuten, 60 je Projekt und Stunde, höchstens 5000 je Projekt. Das Feld `website` ist eine
Bot-Falle und muss leer bleiben. Hinweis: Die Sicherheitsrichtlinie der App verbietet das Einbetten per `<iframe>`; dafür
braucht die Route `#/feedback/<token>` eine Ausnahme im Proxy.

```bash
curl https://c2.example.org/api/public/feedback/<TOKEN>
# -> {"project":"Op Beispiel","kinds":["bug","idea","praise","other"]}
curl -X POST https://c2.example.org/api/public/feedback/<TOKEN> -H "Content-Type: application/json" \
  -d '{"title":"Brücke bei 040/040 fehlt","text":"Im Briefing erwähnt, auf der Karte nicht.","kind":"bug","name":"Max"}'
# -> 201 {"ok":true}   (404 unbekanntes Token, 410 Projekt archiviert, 429 zu viele Anfragen)
```

## C7. Admin-Bereich

Sidebar: **Benutzer & Gruppen**, **Log**, **Speicher**, **Einstellungen**.

- **Rollen vergeben:** Admins vergeben alle Rollen außer *Admin*; *Admin* vergibt nur der Local-Admin (das Konto aus der
  Server-Konfiguration). Missionsplaner vergeben *HQ*. Konten anlegen kann nur der Local-Admin.
- **Rollen aus OIDC-Gruppen** (optional, per `.env`): `OIDC_REQUIRED_GROUPS` regelt, wer überhaupt hineinkommt.
  `OIDC_HQ_GROUPS`, `OIDC_MISSION_BUILDER_GROUPS`, `OIDC_ZEUS_GROUPS` und `OIDC_TECHNICIAN_GROUPS` geben je eine Rolle;
  diese sind im Admin-Bereich als „aus der Anmeldung“ markiert. Von Hand vergebene Rollen bleiben erhalten.
- **Konto verbinden**: Ein Admin erzeugt bei einem lokalen Konto einen Einmal-Link (24 h gültig). Die Person öffnet ihn angemeldet und hängt damit ihre
  OIDC-Anmeldung an das bestehende Konto; danach gelten Passwort, alte Sitzungen und API-Tokens des Kontos nicht mehr. Der Start-Admin ist nicht verbindbar.
- **Weitere Schalter**: `LOCAL_LOGIN=bootstrap-admin` lässt lokal nur noch den Start-Admin als Notfallzugang zu (Formular unter `/?local=1`),
  `SESSION_TTL_HOURS` verkürzt die Sitzung, `OIDC_PROVIDER_NAME` setzt den Namen auf dem Anmeldeknopf, `OIDC_SCOPES`/`OIDC_GROUPS_CLAIM` passen Scopes und Gruppen-Claim an.
- **Benutzer & Gruppen** (Admin + Techniker, Techniker nur lesen): anlegen, Rolle, *Pläne erstellen*, *Missionsbau*, *Zeus*, aktiv/deaktiviert, Passwort-Reset,
  Discord-ID, löschen; Gruppen mit Mitgliedern und denselben Häkchen.
- **Log** (nur Admin): Login-Versuche und alle wichtigen Aktionen, filterbar.
- **Speicher** (Admin + Techniker): belegter, verfügbarer und gesamter Dateisystemspeicher für Karten und Uploads. Im Belegungsbalken sind die Dateien in diesen App-Verzeichnissen farbig markiert. Ein gemeinsam genutztes Dateisystem erscheint einmal. Darunter steht der erfasste Verbrauch je Projekt (Bilder, Dateien) und je Karte.
- **Einstellungen:** SIDC-Kataloge hochladen (`SIDC_AllMarkersCatalog.json`, `SIDC_QuickMarkerMenuCatalog.json`,
  `SIDC_PhaseLineStyleCatalog.json`, `SIDC_ModifierCatalog.json`, Übersetzungen `SIDC_Translations.xlsx`),
  **Karten** importieren (Download-Link, Direkt-Upload oder Gitea-Quelle). Die Kartenliste zeigt die letzte
  erfolgreiche Importart. Im Kartenmenü lässt sich der
  gespeicherte Download-Link unter **Quelle bearbeiten** ändern oder entfernen. Ein ZIP-Upload wird
  entpackt und als Archiv entfernt. Dateiname und Upload-Zeitpunkt neuer ZIP-Importe bleiben in den Karteninformationen sichtbar.
  **Mit ZIP-Datei aktualisieren** ersetzt den Karteninhalt durch einen neuen Upload.
  Discord-Brücke, Service-Neustart.

## C8. Karten-Pakete (`*_mappack_v*.zip`)

```
mappack.json                     (optional Manifest)
calibration.json                 (Ursprung + Skalierung)
mbtiles/sat.mbtiles              (Pflicht)
mbtiles/terrain.mbtiles          (optional, 3D + Höhenanzeige)
mbtiles/grid.mbtiles             (optional, Koordinatengitter)
mbtiles/dlc/<layer>_z<N>.mbtiles (optional, hochauflösende Zoomstufen)
topo.geojson                     (optional, Straßen/Wege)
locations.json                   (optional, benannte Orte)
contours.geojson / peaks.geojson (optional, Höhenlinien / Höhenpunkte)
```

Alles wird im ATAKmaps-Importer vorberechnet; C2 zeigt nur an. Ältere Packs mit roher `mapLocations_locations.json`
müssen im Importer verarbeitet und neu exportiert werden.

**Kartenserver für den lokalen ATAKmaps-Client:** Zahnrad → *API-Tokens* → Token erstellen (wird nur einmal angezeigt);
in ATAKmaps unter *Kartenserver* Adresse und Token eintragen. Ein Token gibt nur Lesezugriff auf Kartendaten, nichts
sonst; Widerrufen sperrt sofort. Neu importierte Karten verwirft der Client beim nächsten Abgleich aus dem Cache.

## C9. SIDC – Kurzreferenz

30-stelliger Code, im Client zusammengesetzt:

| Stelle (0-basiert) | Feld | gesetzt durch |
|---|---|---|
| 3 | Zugehörigkeit (Identität) | Marker-Auswahl |
| 6 | Status / Zustand | Modifikator 4 |
| 7 | HQ / Task Force / Dummy | Modifikator 3 |
| 8–9 | Echelon | nur Land-Einheiten |
| 10–15 | Haupticon (Entity/Typ/Subtyp) | Katalog |
| 16–17 / 18–19 | Modifikator 1 / 2 | *Erweitert* |

Symbole rendert milsymbol.js; fehlt eine Funktion, greift ein vorgerendertes PNG, sonst ein Ersatzpunkt.
