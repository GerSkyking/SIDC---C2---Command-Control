# SIDC – C2 – Handbuch

Stand **2026-11-11**. Das Handbuch ist nach Aufgaben aufgebaut: Teil A erklärt das Grundprinzip, Teil B die typischen
Abläufe Schritt für Schritt, Teil C ist das Nachschlagewerk. Änderungen stehen im [`CHANGELOG`](../CHANGELOG.md),
Betrieb/Installation im [`README`](../README.md).

---

# Teil A – Grundprinzip

## A1. Rollen

Rollen sind **vordefinierte Gruppen** (Admin → *Benutzer & Gruppen* → *Gruppen*), jede mit einer Liste von Rechten. Ein Konto wird einer oder mehreren Gruppen zugeordnet; die Rechte addieren sich, es gibt keine Rangfolge. Der Admin kann die Rechte einer vordefinierten Gruppe erweitern oder kürzen („Auf Standard zurücksetzen“ stellt die Auslieferung wieder her) und **eigene Gruppen** anlegen, die vordefinierte Gruppen enthalten (*Enthält Gruppen*) und zusätzliche Rechte tragen: Konto → eigene Gruppe → Systemgruppe + Zusatzrechte. Im Konto-Dialog zeigt *Wirksame Rechte* das Ergebnis.

| Rolle | Was sie tut |
|---|---|
| **Spieler** | plant auf der Karte in Spielerphasen (Marker, Linien, Textfelder) |
| **HQ** | wie Spieler, darf zusätzlich **Spielerphasen anlegen/ändern/löschen**, Phasen kopieren, das **ORBAT** nutzen und **Freigabelinks für Spieler** erzeugen |
| **Missionsbau** | Personen/Gruppen, die im Auftrag der Missionsplanung bauen: sieht und bearbeitet die Inhalte der **M-Planungs-Ebene**, kein Projekt-Bereich |
| **Zeus** | leitet die Mission: eigene **Zeusphasen** (parallel zur Spielerphase) bearbeiten, Spieler- und Missionsbauphasen nur ansehen |
| **Missionsplanung** | bearbeitet Spieler-Inhalte (nicht die Phasenstruktur), M-Planungs- und Zeusphasen, Projekte, ORBAT, erstellt Freigabelinks (alle Zielgruppen) |
| **Admin** | nur Verwaltung: Rechte, Log, Speicher, Einstellungen – keine Planinhalte |
| **The Real Admin** | lokaler Admin (ohne OIDC-Identität): alle Rechte und Eigentümer jedes Plans/Projekts |

Wer keiner Gruppe angehört, hat keine Planrechte. Neue Nutzer sind standardmäßig Spieler (Admins nicht). Die Gruppe **Spieler** zusammen mit
Missionsbau oder Zeus gibt über die Spieler-Rechte mehr als gewollt; der Gruppen-Dialog warnt davor. **Admins** können über das Zeilenmenü
*Als Benutzer anzeigen* die App mit den Rechten eines Kontos sehen und testen (Leiste unten mit *Beenden*; nur der Real Admin; Profil und
API-Tokens bleiben gesperrt, das Protokoll vermerkt es).

## A2. Wer darf was? (Phasentypen)

| Phasentyp | Sehen | Bearbeiten |
|---|---|---|
| **Spielerphase** | Spieler, HQ, Missionsbau, Zeus, Missionsplanung | Inhalte: HQ, Missionsplanung (Spieler nur lesen und Zeigen); Phasen anlegen/ändern/löschen: nur HQ und Real Admin |
| **Base der Spieler** (gesperrt) | alle | niemand – Zeit und Inhalt kommen aus der M-Planungs-Base |
| **Missionsbauphase** (Ebene „M-Planung“) | Missionsbau, Zeus, Missionsplanung; Spieler nur die Base und für Spieler freigegebene Phasen | Missionsbau, Missionsplanung |
| **Zeusphase** | Zeus, Missionsplanung | Zeus, Missionsplanung |
| **Missionsbau-Notizen & pinke Sterne** | Missionsplanung/Missionsbau; Zeus nur nach Einzelfreigabe je Stern („Für Zeus freigeben“ im Bearbeiten-Fenster, Reiter Zuordnung) | Missionsplanung, Missionsbau |
| Gelbe Sterne / normale Notizen | alle | wie Spielerphase |

Zusätzlich gilt weiter die Plan-Freigabe (*Nur ansehen* / *Mitarbeiten* / *Verwalter*): die Rolle entscheidet über den Phasentyp, die
Freigabe über den einzelnen Plan. In **Projektplänen** haben Missionsplanung (*Mitarbeiten*) und Zeus (*Nur ansehen*) automatisch Zugriff, weil sie alle Projekte sehen; weitere Stufen (z. B. Verwalter) gibt die Freigabe. Die frühere Zeus-Freigabe einzelner Missionsbauphasen entfällt (Zeus sieht alle).
**Ebenen-Regel:** Objekte der M-Planungs-Ebene sind in der Spieler- und Zeus-Ansicht nur zu sehen, geändert werden sie in der Ebene M-Planung.

## A3. Begriffe

| Begriff | Bedeutung |
|---|---|
| **Plan** | eine Karte mit Markern, Linien, Textfeldern, Bildern – gemeinsam in Echtzeit bearbeitet |
| **Phase** | ein Zeitabschnitt im Zeitstrahl. Jedes Element gehört zu einer Phase (Standard: die gerade aktive). Es gibt **Spieler-Phasen** (obere Spur), **M-Planungs-Phasen** (mittlere Spur, Missionsbau/-planung) und **Zeusphasen** (untere Spur) |
| **Layer** | eine Sichtbarkeits-Gruppe, die du ein-/ausblenden und abdunkeln kannst: automatisch nach Identität (BLUFOR/REDFOR/…), eigene Layer pro Plan und – im Projekt-Plan – **Missionsbau-Notizen & Sterne** |
| **Karte** | die Grundkarte selbst (Satellit, Gitter, Höhenlinien, Orte …) – im Menü *Karte* |
| **Projekt** | die Klammer um eine Mission im Bereich *Missionsbau*: Dateien, Pläne, Aufgaben, Whiteboard, Feedback |
| **Stern** | ein markierter Ort im Plan, der auf etwas im Projekt zeigt (Aufgabe, Haftnotiz, Datei …). **Gelb** = für alle, **pink** = nur Missionsbau |

---

# Teil B – Abläufe

## B1. Einen Plan anlegen und teilen

1. Sidebar → **Pläne** → Name und Karte wählen → *Erstellen*. Pläne lassen sich in **Ordnern** ablegen (Drag & Drop).
2. Im Plan **Export & Freigabe → Berechtigungen** (nur Verwalter): Nutzer oder Gruppen als *Nur ansehen*, *Mitarbeiten* oder
   *Verwalter* eintragen. Einzelhäkchen gibt es nicht mehr: was jemand tun darf, bestimmt seine Rolle bzw. Gruppe je Phasentyp. Eine
   **Gruppe** kann nur Verwalter werden, wenn sie das Recht *Pläne erstellen* hat; verschachtelte Gruppen werden aufgelöst.
3. Optional einen **Freigabelink** (ohne Login, Zielgruppe Spieler/M-Planung/Zeus, mit Ablaufdatum, widerrufbar) erzeugen:
   *Export & Freigabe → Teilen*. Dafür braucht man das Recht der jeweiligen Zielgruppe (HQ: Spieler; Missionsplanung: alle) und mindestens
   *Mitarbeiten* im Plan.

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

- Der **Zeitstrahl** oben zeigt die Phasen als Balken. Klick wählt eine Phase, Ziehen verschiebt sie, an den Kanten
  änderst du die Dauer. Der Knopf **Phase** (Start) und das **+** an der Spur legen eine Phase der aktiven Ebene an; **Kopieren**
  (Start) übernimmt den Inhalt der aktiven Phase in eine andere (auch eines anderen Plans) – Quelle muss sichtbar, Ziel bearbeitbar
  sein, die Base der Spieler ist nie Ziel.
  Die erste Phase **Base** ist gesperrt: die Base der Spieler zeigt Zeit und Inhalt der M-Planungs-Base und lässt sich nicht ändern.
  Im Zeitstrahl steht die Base nur in der Spur **M-Planung**; Spieler und HQ sehen dort die Base und die für sie freigegebenen Phasen (Regler *Transparenz Spieler ↔ M-Planung*, er gilt auch für die Base, da sie organisatorisch zur Planung gehört).
  Die Ebene **Spieler / M-Planung / Zeus** wählst du im Band *Ebene*; Planung und Missionsbau starten in M-Planung.
- **Zeigen** (`A`) geht immer, in jeder Phase und Ebene, auch bei Nur-Lese-Zugriff.
- Neue Elemente landen in der **aktiven Phase**. Im Bearbeiten-Fenster lässt sich die Phase ändern; über *Weitere Phasen*
  erscheint ein Element in mehreren Phasen.
- **Andere Phasen** (Regler, Gruppe „Sichtbarkeit“): wie stark Elemente anderer Phasen durchscheinen.
  In der **Zeus-Ansicht** gilt „Andere Phasen“ nur für die Zeusphasen; Spieler- und M-Planungs-Inhalt regeln „Zeus ↔ Spieler“ und „Zeus ↔ M-Planung“. Wer nur Zeusphasen bearbeiten darf, sieht keine Ebenenauswahl und startet direkt in Zeus.
- **Phasen-Notizen** (`Y` oder Doppelklick auf einen Balken): Markdown-Text je Phase, auch mit Bildern.
- Wird eine Spieler-Phase gelöscht, bleiben ihre Elemente als „global“ (immer sichtbar) erhalten; Inhalte gelöschter
  Missionsbau-Phasen werden mitgelöscht.

## B4. Eine Mission bauen (Missionsbau)

1. **Projekt anlegen:** Sidebar → **Missionsbau** → *Neues Projekt*. Du bist Owner. Unter **Mitglieder** holst du
   Leute oder Gruppen dazu (*Betrachter* lesen, *Bearbeiter* schreiben) – so lagerst du Teile an Einzelne aus.
   **Wer das Recht „Projekte“ hat, sieht jedes Projekt automatisch** (ohne Mitglied zu sein): Missionsplanung als
   *Bearbeiter*, Zeus als *Betrachter* (Gesamtumfang der Planung). Das Recht vergibt der Admin über die Gruppen; alle
   anderen sehen ein Projekt nur als Mitglied. Projekte anlegen darf nur die Missionsplanung.
2. **Konzept schreiben:** Reiter **Missionsbau** = Dateibaum mit Markdown-Dateien (nur Missionsbau). *Neue Datei* bietet
   Vorlagen (Missionskonzept, Befehl 5-Absatz, Briefing, Charakter, Fraktion, Ort, Szene). Überschriften mit Uhrzeit
   (`## 06:30 Anmarsch`, `## T+01:30 Feindkontakt`) erscheinen automatisch in der **Zeitleiste**; der Reiter
   **Verzeichnis** sortiert die Dateien nach Typ.
3. **Plan im Projekt anlegen:** Reiter **Pläne** → Plan erstellen. Pläne behalten ihre eigene Freigabe (B1) – die
   Projektrolle gibt keine Planrechte.
4. **Orte markieren:** im Plan Werkzeug **Ort markieren** (Kartennadel mit Stern) – siehe **B5**.
5. **Arbeit verteilen:** Reiter **Aufgaben** (Kanban: Offen · In Arbeit · Review · Erledigt) mit Zuständigen, Fälligkeit,
   Priorität; Fragen klärst du in der *Diskussion* der Aufgabe (`@name`, `@projekt`).
6. **Vorgaben im Plan:** Missionsbau-Phasen (untere Spur im Zeitstrahl) enthalten, was nur der Missionsbau sehen soll.
   Ansicht oben umschalten: **Spieler** (Vorschau wie ein Spieler, nur deine Sterne/Notizen bleiben sichtbar) ·
   **Missionsbau** · **Zeus**.
7. **Freigeben:** M-Planungs-Phase → Stift am Balken → *Für Spieler freigeben* (wirkt wie Base; bei der Base selbst entfällt der
   Schalter). In der Spieler-Ansicht erscheinen freigegebene Inhalte (außer der Base) gemäß Regler *Transparenz Spieler ↔ M-Planung*
   und sind dort nur lesbar. Für Zeus ist keine Freigabe nötig – Zeus sieht alle M-Planungsphasen.
8. **Stand verfolgen:** **Übersicht** (offene Aufgaben je Person, Fälliges, Meilensteine, Projektstufe
   Entwurf → Review → Test → Freigabe), **Aktivität**, **Feedback** (auch von außen, siehe C6).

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
3. **Sichtbar für:** *Alle (normale Notiz)* → **gelber Stern** in der gewählten Phase · *Nur Missionsbau* → **pinker
   Stern** auf dem Layer *Missionsbau-Notizen* (phasenunabhängig, Spieler sehen ihn nie, Zeus erst nach Freigabe).
   *Nur Missionsbau* ist vorausgewählt.
4. *Anlegen*. Neues (Verzeichnis-Eintrag, Aufgabe, Haftnotiz) braucht Bearbeiter-Recht im Projekt; fehlt es, sind die
   Knöpfe gesperrt und der Dialog sagt, warum (z. B. „nicht im Projekt eingetragen“).

**Bereich um den Stern:** Wie groß der Platz ist, legst du mit einem Bereich fest – beim Anlegen per Häkchen *Danach
Bereich um den Stern zeichnen* oder später über den Knopf *Bereich* am Stern. Linksklicks setzen die Ecken; ein Klick auf
den (grün markierten) Startpunkt schließt die Fläche, sie wird schraffiert (Füllung 25 %, Rand 50 %). Eine offene Linie
übernimmst du mit ✓, Enter oder Rechtsklick; Esc bricht ab. Später: Bereich anklicken → Ecken ziehen, in der Leiste
*Fertig*, *Neu zeichnen* oder *Entfernen*. Verschiebst du den Stern, wandert der Bereich mit. Farbe und Sichtbarkeit
folgen dem Stern (pink = nur Missionsbau, gelb = alle). Unter dem Stern steht klein die **Größe** des Bereichs (Fläche,
z. B. 2,4 ha; bei offener Linie die Länge) – sie aktualisiert sich beim Zeichnen und Ecken-Ziehen.

Auf der Karte: Neben dem Stern stehen die verknüpften Ziele – Klick öffnet sie (in einem neuen Tab). Die Beschreibung
erscheint beim Überfahren. Darüber erscheinen die Knöpfe Einklappen · Bearbeiten · Löschen; sie bleiben
nach dem Verlassen kurz stehen, damit du sie auch beim eingeklappten Stern erreichst. Im Projekt zeigt jedes
Ziel unter **„Erwähnt in …“**, auf welchem Plan es markiert ist, und **Verzeichnis → Auf der Karte** listet alle Sterne
und Notizen aller Pläne (pink/gelb) mit Sprung an die Stelle. Im Menü **Layer** blendest du *Missionsbau-Notizen &
Sterne* aus oder ab.

**Textfelder** (`T`) funktionieren genauso: Ein Missionsbauer wählt im Editor *Sichtbar für* (in der
Missionsbau-Ansicht ist *Nur Missionsbau* vorausgewählt), alle anderen setzen normale Notizen in einer Phase.

## B6. Als Zeus arbeiten

1. Admin setzt das Häkchen **Zeus** an Nutzer oder Gruppe.
2. Im Plan oben auf **Zeus** umschalten. Spieler- und Missionsbauphasen siehst du nur zum Ansehen.
3. Mit **+** an der Zeus-Spur (unterste Spur) legst du **Zeusphasen** an (Unterphase der gewählten Spielerphase). Nur dort
   darfst du bearbeiten; Spieler sehen sie nie.
4. M-Planungs-Notizen und pinke Sterne siehst du ebenfalls (nur lesen).

**Freigabelinks mit Zielgruppe:** Wer das Recht hat (Missionsplanung, Real Admin; HQ nur für Spieler), wählt beim Link *Spieler*, *Missionsbau*
oder *Zeus*. Die Zielgruppe bestimmt die sichtbaren Phasentypen; bearbeiten kann der Link nur den Phasentyp der Zielgruppe.

## B7. Briefing und Export

- **Briefing-PDF** (Topbar): je Phase eine Seite mit Kartenausschnitt, Phasen-Notizen und Bildern; Missionsbauer wählen
  *Spieler* oder *Missionsbau*.
- **Screenshot** (Kamera): nur Karteninhalt, Auflösung/Format wählbar, militärischer DTG unten links.
- **Präsentationsmodus**: Vollbild ohne Bedienelemente für die Besprechung.
- Dateien im Projekt: *Als Markdown herunterladen* und *Drucken / PDF*.

## B8. Zusammenarbeit

- **Chat** (Sidebar): Direktnachrichten, Gruppen, Chats zu einer Gruppe oder einem Projekt. Enter sendet,
  Umschalt+Enter = neue Zeile. Oben die feste Unterhaltung **System** mit allen Benachrichtigungen.
- **Benachrichtigungen außerhalb der Seite** (Zahnrad → *Benachrichtigungen*): Erwähnungen, Zuweisungen und neue Zugriffe
  an *Discord-DM*, *Web-Push*, *ntfy*, *Gotify*, *Matrix*, *Webhook* oder *E-Mail*. Pro Kanal wählbar, welche Arten
  ankommen; *Testnachricht* prüft den Kanal. Auf Discord-DMs lässt sich direkt antworten. Web-Push auf dem iPhone nur,
  wenn die Seite zum Home-Bildschirm hinzugefügt wurde.
- **Discord-Brücke:** Ein Gruppen-Chat läuft synchron mit einem Discord-Kanal (Admin → Einstellungen → *Discord-Brücke*, oder
  Code aus dem Chat-Kopf mit `/c2 link` in Discord).

---

# Teil C – Nachschlagen

## C1. Rechte im Detail

| Recht | Bedeutung |
|---|---|
| Rolle `admin` / `user` | Admin = reiner Verwalter (Rechte, Log, Speicher, Einstellungen). Planinhalte, Projekte und ORBAT nur über Rollen bzw. als **Real Admin** (lokaler Admin ohne OIDC-Identität: alles) |
| **Techniker** | Speicher + Einstellungen (Kataloge, Rechtstexte, Neustart; Karten nur ansehen – verwalten braucht zusätzlich *Karten verwalten*), Benutzer und Rechte nur lesen, Gruppen anlegen, Mitglieder rechtefreier Gruppen setzen; normale Pläne wie ein Admin |
| **Karten verwalten** | Karten importieren/aktualisieren/löschen, ohne Admin zu sein |
| Gruppe **public** | Systemgruppe, jeder Nutzer ist implizit Mitglied — z. B. um einen Projektplan für alle freizugeben |
| **Projekte / ORBAT** | Zugriff nur mit der Rolle Missionsplanung (bzw. Real Admin); Projekt-Missionsplaner nur im eigenen Projekt. Projektrollen viewer/editor allein reichen nicht. Technische Details: `docs/RECHTE.md` |
| Missionsbau im Projekt | Häkchen am Projektmitglied: Missionsbau-Recht nur in diesem Projekt und seinen Plänen; vergeben kann es nur ein globaler Missionsbauer (Rechte aus Projekt/Gruppe sind nicht weitergebbar) |
| **Pläne erstellen** | Häkchen an Nutzer oder Gruppe |
| **Spieler / HQ / Missionsbau / Zeus / Missionsplanung** | Häkchen an Nutzer oder Gruppe (siehe A1, A2) |
| Plan `viewer` | ansehen |
| Plan `editor` | Einzelrechte setzen · bewegen · löschen · malen |
| Plan `owner` | alles + Freigaben, Umbenennen, Klonen, Löschen, Versionen wiederherstellen, öffentliche Links |
| Projekt `viewer` / `editor` / `owner` | lesen / schreiben (Dateien, Aufgaben, Whiteboard) / zusätzlich Mitglieder, Archivieren, Löschen |
| Marker-Sperre | gesperrte Marker ändert/löscht nur der Plan-Owner; sperren und entsperren darf, wer bewegen darf |

Alle Rechte prüft der Server bei jeder Aktion. Plan-Ordner: anlegen darf, wer Pläne erstellen darf; umbenennen, verschieben,
löschen der Ersteller und der Admin. Archivierte Projekte sind schreibgeschützt.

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

Unter der Topbar liegt der **Zeitstrahl** (B3) mit Phasen-Notizen, Zoom, den Spuren Spieler/M-Planung/Zeus und den
Reglern *Andere Phasen* und *Spieler ↔ M-Planung*.

## C3. Menüs *Karte* und *Layer* (Werkzeugleiste)

- **Karte:** Satellit (auch vereinfacht), Gitter, Gebäude, Straßen, Gewässer, Stromleitungen, Bäume, Orte, Höhenlinien
  (alle 10 m), Höhenpunkte – je mit Deckkraft-Regler.
- **Layer:** BLUFOR / REDFOR / Zivil-GREENFOR / Unbekannt (automatisch nach Identität), eigene Layer des Plans
  (Bearbeiter legen sie an und ordnen Marker/Linien/Messlinien zu) und im Projekt-Plan für den Missionsbau
  *Missionsbau-Notizen & Sterne*. Haken und Deckkraft gelten nur für dich.
- **ViewCube** unten rechts: Ansicht von oben / N / S / O / W, Ziehen dreht und kippt.

## C4. Einstellungen (Zahnrad)

Theme (Dunkel/Hell/System), im hellen Design zusätzlich die Farbe (Ocker als Standard, Terrakotta, Coyote, Oliv, Petrol, Türkis, Blau, Stahlblau; gilt pro Browser), Sprache, Tastenkürzel (Taste anklicken, neue Taste drücken, `Esc` bricht ab),
Topbar-Größe, **Marker-Anzeige** (*Marker-Texte anzeigen*, *Ausführliche Marker-Info beim Überfahren*),
Satellitenbild (Helligkeit/Kontrast/Sättigung), Straßenfarben, Benachrichtigungen, API-Tokens.

## C5. Projekt-Reiter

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

- **Rechte vergeben** (Rollen, Häkchen an Nutzern/Gruppen) dürfen nur **lokale Admins** (ohne OIDC-Identität). Für Gruppenrechte muss der Admin nicht selbst Mitglied der Gruppe sein.
  Mitglieder von Gruppen mit Rechten setzt nur ein lokaler Admin. Mit OIDC kommen die Rechte aus dem Identity-Provider.
- **Rechte aus OIDC-Gruppen** (optional, per `.env`): Mit `OIDC_REQUIRED_GROUPS` kommt nur hinein, wer eine der Zugangsgruppen im Token hat
  (sonst Ablehnungsseite, kein Konto; verliert jemand die Gruppe, wird das Konto beim nächsten Login deaktiviert und bei Rückkehr wieder aktiviert).
  `OIDC_ADMIN_GROUPS`, `OIDC_MISSION_BUILDER_GROUPS`, `OIDC_ZEUS_GROUPS`, `OIDC_CREATE_PLANS_GROUPS`, `OIDC_TECHNICIAN_GROUPS` und
  `OIDC_MANAGE_MAPS_GROUPS` sowie die neuen Rollen `OIDC_PLAYER_GROUPS`, `OIDC_HQ_GROUPS` und `OIDC_BUILDER_VIEWER_GROUPS` (Missionsbau) binden je ein Recht an Gruppen: Jeder Login setzt es genau nach den Gruppen, der Admin-Bereich zeigt es bei
  OIDC-Konten gesperrt („aus der Anmeldung“). Jede Gruppe gibt nur ihr eigenes Recht. Lokale Konten bleiben von Hand pflegbar, der Start-Admin bleibt immer Admin.
  Ohne diese Einstellungen bleibt alles wie bisher.
- **Konto verbinden**: Ein Admin erzeugt bei einem lokalen Konto einen Einmal-Link (24 h gültig). Die Person öffnet ihn angemeldet und hängt damit ihre
  OIDC-Anmeldung an das bestehende Konto; danach gelten Passwort, alte Sitzungen und API-Tokens des Kontos nicht mehr. Der Start-Admin ist nicht verbindbar.
- **Weitere Schalter**: `LOCAL_LOGIN=bootstrap-admin` lässt lokal nur noch den Start-Admin als Notfallzugang zu (Formular unter `/?local=1`),
  `SESSION_TTL_HOURS` verkürzt die Sitzung, `OIDC_PROVIDER_NAME` setzt den Namen auf dem Anmeldeknopf, `OIDC_SCOPES`/`OIDC_GROUPS_CLAIM` passen Scopes und Gruppen-Claim an.
- **Benutzer & Gruppen** (Admin + Techniker, Techniker nur lesen): anlegen, Gruppen, Einzelrechte, aktiv/deaktiviert, Passwort-Reset, *Als Benutzer anzeigen* (nur Real Admin),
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
