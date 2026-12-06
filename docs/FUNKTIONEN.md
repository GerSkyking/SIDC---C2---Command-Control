# SIDC – C2 – Funktionsübersicht

Kompakte Übersicht, **was das Tool heute kann** (Stand 2026-11-15). Details und Bedienung: [`HANDBUCH.md`](HANDBUCH.md),
Änderungen: [`../CHANGELOG.md`](../CHANGELOG.md).

## 1. Plattform
- Browser-Tool für gemeinsame Einsatzplanung in **Echtzeit** (WebSocket, autoritativer Server, Redis-Backplane).
- FastAPI + PostgreSQL, Frontend TypeScript/Vite/MapLibre, Docker-Stack; UI **Deutsch/Englisch**, Kartenlabels in 13 Sprachen.
- Login lokal (Bootstrap-Admin) und optional **OIDC**; Sessions per HttpOnly-Cookie.
- Optional per Einstellung: Zugang nur mit einer **Zugangsgruppe** aus dem OIDC-Token (sonst Ablehnungsseite, kein Konto), **Rechte aus Gruppen** (Admin, Spieler, HQ, Missionsbau, Missionsplanung, Zeus, Pläne erstellen, Techniker, Karten verwalten; Abgleich bei jedem Login), Anzeigename aus dem Token, Anmeldung ohne E-Mail-Scope, lokale Anmeldung nur noch als **Notfallzugang** des Start-Admins (`/?local=1`), Sitzungsdauer in Stunden, Name des Anmeldedienstes auf dem Anmeldeknopf (`OIDC_PROVIDER_NAME`). Ohne diese Einstellungen bleibt alles wie bisher.
- Bestehende Konten lassen sich über einen Einmal-Link mit der Anmeldung beim OIDC-Provider **verbinden** (Admin-Bereich). Konten mit OIDC-Identität melden sich nicht lokal an; der Start-Admin bleibt lokal und ist nicht verbindbar.

## 2. Rollen & Rechte
Technische Beschreibung: `docs/RECHTE.md`.
| Rolle / Recht | Bedeutung |
|---|---|
| **Spieler** | plant in Spielerphasen |
| **HQ** | wie Spieler, legt Spielerphasen an, nutzt das ORBAT, erzeugt Spieler-Freigabelinks |
| **Missionsbau** | baut im Auftrag der Missionsplanung: sieht und bearbeitet die M-Planungs-Ebene |
| **Zeus** | bearbeitet eigene Zeusphasen, sieht Spieler- und Missionsbauphasen (nur lesen) |
| **Missionsplanung** | bearbeitet Spieler-Inhalte, M-Planungs- und Zeusphasen, Projekte, ORBAT, Freigabelinks |
| **Admin** | nur Verwaltung (Rechte, Log, Speicher, Einstellungen) |
| **The Real Admin** | lokaler Admin ohne OIDC-Identität: alle Rechte |
| Nutzer / Gruppen | Rollen auch über Gruppen; „darf Pläne erstellen" |
| Plan-ACL viewer / editor / owner | Editor mit Einzelrechten setzen · bewegen · löschen · malen; wirkt zusätzlich zur Rolle |
| Marker-Lock | gesperrte Marker nur vom Owner änderbar |

Alle Rechte werden serverseitig je Operation geprüft.

## 3. Pläne
- Ordner/Unterordner mit Drag & Drop, klonen (inkl. Phasen, Layer, Marker, Linien), Papierkorb.
- Der Papierkorb merkt sich, wer einen Plan gelöscht hat.
- **Versionsverlauf** mit Wiederherstellen, **öffentliche Nur-Ansehen-Links** (Token, Ablauf, widerrufbar, Phasen/Zeit-Eingrenzung).
- ACL-Editor, Briefing-**PDF-Export** (je Phase eine Seite inkl. Notizen und Bilder), **Screenshot** (Auflösung/Format wählbar, DTG).

## 4. Karte
- 2D/3D (Terrain), Kompass, „nach Norden", Koordinaten-Grid, Höhenlinien, Höhenpunkte, Orte.
- Menü **Karte** mit Deckkraft je Ebene: Sat, Sat (vereinfacht), Gitter, Gebäude, Straßen, Gewässer, Stromleitungen, Bäume, Orte (Karten-Einstellungen pro Nutzer im Zahnrad).
- **ViewCube** unten rechts (TOP + N/S/O/W + Ecken, Ziehen dreht/kippt, Home).
- Karten-Import per Link, Upload oder Gitea-Quelle; DLC-Zoomstufen; Kartenserver für den lokalen ATAKmaps-Client.
- Karten-Beschriftungen bleiben unter Flächen halb sichtbar; die Kartengröße wird beim Import gespeichert.
- **Suche im Plan** (Lupe, `Strg+F` / `/`): Marker, Notizen/Sterne, benannte Linien/Flächen, Punkte (Text), Kartenbilder, Ortsnamen, Phasen; umlaut-tolerant, Wortanfang vor Teiltreffer. Auswahl fliegt hin und hebt ~3 s hervor (Ring bzw. leuchtender Umriss), wechselt bei Bedarf die Phase und blendet ausgeblendete Layer ein; respektiert die Sichtbarkeit der aktuellen Ansicht.

## 5. Marker
- **Wizard**: QuickMenü (Kategorien mit ↳), Katalog, **Marker-Baukasten** (Dropdowns, Live-Vorschau, **SIDC-Nummer-Eingabe**), Modifikatoren, Echelon, Richtung, Texte, Farbe, Sperren/Zeitstempel.
- Symbole über milsymbol.js; Nur-Text-Marker; eigene Farbe; Icon-Größe je Marker + persönlicher Größenregler („UI Scale", einklappbar).
- **Hover**: Info + Icons Löschen (mit Bestätigung) · Verschieben · Bearbeiten.
- Favoriten (inkl. Farbe), Kopieren/Ausschneiden/Einfügen, Undo/Redo.
- Marker per **Rechtsklick-Ziehen drehen**; **Bereich um einen Marker** (Linie/Fläche mit Farbe, Muster, Stärke; Zahnrad-Dialog); der Wizard merkt sich die letzten Einstellungen; Volltextsuche für Modifikatoren; PNG-Icons aus dem Export werden bevorzugt.
- **ORBAT**-Verknüpfung (Stärke, Verluste, Freigabe von Feindmarkern für Spieler).

## 6. Layer
- Auto-Layer **BLUFOR / REDFOR / Zivil-GREENFOR / Unbekannt** nach Identität.
- Eigene Layer pro Plan (anlegen/löschen); Zuordnung bei Markern, Linien, Lineal („Auto" = Auto-Layer).
- Im Projekt-Plan für den Missionsbau: Layer **Missionsbau-Notizen & Sterne** (phasenunabhängig, nie für Spieler, für Zeus nur einzeln freigegeben).
- Haken + Deckkraft je Nutzer lokal.

## 7. Phasen (Zeitstrahl)
- Spieler-, **M-Planungs-** und **Zeusphasen** als drei Spuren im Zeitstrahl, Zeiten ziehbar, H-Hour; die Base der Spieler ist gesperrt und folgt der M-Planungs-Base (Zeit/Inhalt). Phase kopieren für alle mit Ebenenrecht.
- **Jedes Element gehört zu mindestens einer Phase** (Standard: aktuelle); **Mehrfach-Phasen** für Marker, Linien, Lineal, Notizen.
- Fremdphasen mit einstellbarer Transparenz; Präsentationsmodus; M-Planungsphasen für Spieler freigeben (nur lesbar), Zeusphasen; „Zeigen“ immer verfügbar.
- **Phase kopieren** in einen anderen Plan oder eine andere Phase (ORBAT-Verknüpfung bleibt erhalten); Zeitstrahl über die volle Breite.
- **Phasen-Notizen** (Markdown, Bilder einbettbar), Doppelklick auf eine Phase öffnet sie.
- **Markdown-Toolbar** (Tastatur-Icon) in allen Markdown-Feldern: Formatierung per Klick – fett/kursiv/durchgestrichen/hervorheben, Listen, Aufgaben, Tabellen, Hinweise, Code, Mathe, Kommentare, Trennlinie.

## 8. Werkzeuge
| Werkzeug | Taste | Funktion |
|---|---|---|
| Karte bewegen | W | Pan/Drehen, Marker ziehen, Linien/Messlinien auswählen |
| Zeigen | A | Laser-Punkt mit Spielerfarbe, gelber Ring, Pfeil (rechte Maustaste) |
| Zeichnen | D | Phase-Lines mit Farbe/Breite, Phase, Weitere Phasen, Layer; Klick auf den Startpunkt schließt zur **benannten Fläche** (Name, SIDC-Symbol, Schraffur an/aus, Flächengröße am Schwerpunkt); Undo/Redo |
| Punkt | P | einfacher Punkt (Stroke `kind: "dot"`): Farbe aus der Palette oder frei wählbar, Größe klein/mittel/groß, optionaler Text daneben (Punktfarbe mit Kontrast-Halo), Phase/Weitere Phasen/Layer; Panel beweglich/anheftbar, Werkzeug bleibt aktiv; Bearbeiten per Zahnrad, Ziehen verschiebt, Undo/Redo, Radierer, Suche über den Text, öffentliche Ansicht |
| Marker verschieben | M | (mobil) Marker per Touch ziehen |
| Lineal | F | mehrsegmentig, Teil-/Gesamtstrecke (3D-Höhe), Phase/Layer-Menü |
| Radierer | S | Kreis mit einstellbarer Größe (Panel verschiebbar/fixierbar) |
| Text | T | Markdown-Textfelder auf der Karte (einklappbar, mit Karte skalierbar) |
| Marker setzen | Leertaste | Position wählen, Wizard; „Platzieren" auch oben im QuickMenü |
| Favoriten | R | Schnellauswahl gespeicherter Marker |
| Ort markieren | – | nur Projekt-Pläne: Klick setzt einen **Stern**, danach „Was ist hier?“ → Aufgabe, Haftnotiz, Verknüpfung oder Kartennotiz; gelb = alle, pink = nur Missionsbau; optionaler Bereich (Linie/Fläche) mit Größe unter dem Stern |

- Mittlere Maustaste pannt in allen Werkzeugen; Rechtsklick-Menü im Karten-Werkzeug; Panels frei verschiebbar + fixierbar.
- Linien und Flächen: **Zwischenpunkte** einfügen, **Füllmuster** (schräg/senkrecht/waagerecht/gekreuzt/voll) und Füllstärke, Farbe aus Palette oder frei auch beim Bearbeiten.
- **Messlinien des Lineals werden gespeichert** und für alle synchronisiert (Phase, weitere Phasen, Layer; Undo, Radierer, Stützpunkte bearbeiten wie bei Zeichenlinien).
- Öffentliche Ansicht zeigt Bereiche um Marker und den Stil der Sternbereiche.
- Tasten sind im Zahnrad pro Nutzer änderbar; dort auch *Marker-Texte* und *Marker-Info* (Marker-Anzeige).

## 9. Bilder
- Bild-Sidebar: hochladen, benennen, Phase zuordnen, Notiz; mehrfach auf der Karte platzierbar (verschieben/skalieren), Lightbox.

## 10. Zeus-Workflow
1. Admin setzt „Zeus" an Nutzer oder Gruppe.
2. Zeus schaltet im Zeitstrahl auf **Zeus** und legt mit **+** Zeusphasen unter einer Spielerphase an. Spieler- und Missionsbauphasen sind nur lesbar; die Freigabe einzelner Missionsbauphasen entfällt, Zeus sieht alle.
3. Alternativ „Für Spieler freigeben": M-Planungs-Inhalt erscheint bei Spielern wie die Base-Phase (nur lesbar).
4. Freigabelinks tragen eine Zielgruppe (Spieler, M-Planung, Zeus); HQ darf Spieler-Links erzeugen.
5. Admins können über *Als Benutzer anzeigen* (Impersonate) die Ansicht eines Kontos testen.

## 11. Admin
- Nutzer/Gruppen (Rollen, Missionsbau, **Zeus**, Passwort-Reset), Log, Config (SIDC-Kataloge, Übersetzungen, Karten, Quellen), Service-Neustart.
- Persönliche API-Tokens für den lokalen Client.
- **Speicher**: belegter Platz je Projekt und je Karte.
- Der Start-Admin ist geschützt (nicht löschbar, Rechte und Passwort nur über die Server-Konfiguration); Passwort-Reset auch per Kommandozeile (`python -m app.cli reset-password`).
