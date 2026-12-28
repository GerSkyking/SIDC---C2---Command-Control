# Rework: neues Rechtesystem

Arbeitsstand auf dem Branch `Rework`. Die Spezifikation wird noch verändert, deshalb ist der Bau
auf Austauschbarkeit ausgelegt.

## Ziel

Eine benutzbare Testversion von C2 mit dem neuen Rechtesystem: Rollen statt Einzelfreigaben, vier
Ebenen mit eigenen Phasen, Ansicht umschalten, Vererbung, öffentliche Links und ein erstes
Briefing. Die vorhandene Oberfläche bleibt, Neues sieht genauso aus.

## Leitlinien

- **Regeln sind Daten.** Wer was darf, steht als Tabellen in `backend/app/rights.py`. REST,
  WebSocket, Snapshot und Links fragen nur dieses Modul. Eine Änderung an der Spezifikation ist im
  Normalfall eine Änderung an einer Tabelle.
- **Server entscheidet.** Die Oberfläche blendet nur aus, was der Server ohnehin verweigert.
- **In Scheiben bauen.** Jede Scheibe läuft und hat Tests.

## Scheiben

1. Rechte-Kern: Rollen mit Quelle (OIDC/manuell), Ebenen, Freigabe pro Rolle
2. Phasen: Zeit, Automatik beim Missionsbeginn, Papierkorb
3. Echtzeit und Snapshot filtern nach Ebene
4. Oberfläche: Freigabe, Ansicht umschalten, Regler pro Ebene, Rollenverwaltung
5. Öffentliche Links und Gäste
6. Vererbung (Missionsplanung Global), Archiv
7. Dashboard, Log, Deaktivieren
8. Briefing (OPORD)

## Bewusst später

- GitHub-Bauaufträge und übrige Projekt-Funktionen (2. Schritt laut Spezifikation)
- Vorlagen-Builder für OPORD im vollen Umfang (Parameter sind in der Spezifikation noch offen)
- Alles unter „Für später vorgemerkt“ in der Spezifikation

## Testversion ausprobieren

- **Vorher die Datenbank sichern** (`deploy/backup.sh`). Die Migration `0056_rights_v2` lässt sich nicht zurückdrehen;
  zurück geht es nur über das Backup.
- Am besten zuerst mit einer **Kopie** der Daten oder einer leeren Installation testen.
- Image: `ghcr.io/<repo>:Rework` (baut der Workflow bei jedem Push auf `Rework`).
- Nach dem Start im Log nach `Alembic-Migration fehlgeschlagen` suchen. Kommt die Zeile vor, nicht weiterarbeiten.
- `.env` anpassen: `OIDC_ADMIN_GROUPS`, `OIDC_CREATE_PLANS_GROUPS` und `OIDC_MANAGE_MAPS_GROUPS` gibt es nicht mehr;
  neu sind `OIDC_HQ_GROUPS`, `CREATE_PLAN_ROLES`, `UNIT_NAME`, `UNIT_URL`, `UNIT_LOGO_URL`.

### Was sich für vorhandene Daten ändert

- **API-Tokens reiner Spieler funktionieren nach dem Update nicht mehr** (auch für den lokalen Kartenclient). Wer ihn nutzt,
  braucht eine Rolle, z. B. HQ.
- Bisherige Missionsbauer erhalten die Rolle *Missionsbau* (nicht Missionsplaner).
- Admins aus OIDC-Gruppen werden dauerhafte, von Hand verwaltete Admins.
- **Freigaben an einzelne Personen oder Gruppen wirken nicht mehr.** Freigegeben für Spieler sind nur Pläne, die vorher mit
  der Gruppe *public* geteilt waren. Alle anderen sehen nur Missionsplaner, Admin und wer sie angelegt hat, bis sie pro
  Rolle freigegeben werden.
- Schreiben darf nur noch, wer die passende Rolle hat (z. B. HQ für die Spieler-Ebene), auch wenn er vorher Bearbeiter war.
- Öffentliche Links, die auf einen Zeitraum eingegrenzt waren, werden widerrufen.
- Die feste Ebene „Missionsbau-Notizen“ in Projekt-Plänen entfällt.

## Abgleich mit „Rechte in C2 v2“

Stand nach der Prüfung Punkt für Punkt.

| Abschnitt | Stand | Anmerkung |
|---|---|---|
| §1 Rollen, Unterrollen, Quellen OIDC/manuell, Live-Prüfung | umgesetzt | |
| §1 Konto deaktivieren, Local-Admin-Passwort per Befehl, Pläne-erstellen je Nutzer | umgesetzt | `python -m app.cli reset-password` |
| §2 Globale Rechte, Sortieren, Techniker ohne Speicher | umgesetzt | |
| §3 Zugang, Ebenen, Phasen, Papierkorb, Start-Fenster, „gerade von X geändert“ | umgesetzt | |
| §3 Neue Phase beginnt am Ende der gewählten | **abweichend** | sie schließt an die letzte Phase derselben Ebene an (sonst Lücke) |
| §3 Keine Zeitzonen | **teilweise** | gespeichert als UTC, angezeigt in Browser-Zeit; in anderer Zeitzone verschobene Uhrzeit |
| §3 OPORD-Schreibrechte | umgesetzt | |
| §3 ORBAT: Spieler nur freigegebene Stärke | teilweise | gilt für Gegner/neutral; eigene Kräfte sehen Spieler vollständig (ältere Festlegung) |
| §4 Vorschau, lebende Verknüpfung, nur gleiche Karte, keine Ketten, alle Inhalte, Zielphase | umgesetzt | |
| §4 Missionsplanung für alle sichtbar | umgesetzt | auch für Link-Gäste |
| §4 „Diese Änderung betrifft N Pläne“ vorher | teilweise | Hinweis beim ersten Ändern je Phase, keine Rückfrage davor |
| §4 Archiv mit Wahl, Ursprung löschen, Karte gelöscht | umgesetzt | fester Stand samt ORBAT und platzierten Inhalten (Migration 0061) |
| §4 Plan aus Papierkorb: Verknüpfung wählen | teilweise | die Verknüpfung bleibt automatisch bestehen |
| §4 Bilder nur einmal speichern | **offen** | braucht Umbau der Bild-Speicherung samt Migration |
| §5 Öffentliche Links und Gäste | umgesetzt | |
| §6 Ansicht umschalten | umgesetzt | die Einschränkung auf die gewählte Ansicht gilt in der Oberfläche; der Server erlaubt, was die Rollen zusammen erlauben |
| §6 Spieler ohne Regler | **abweichend** | Regler für fremde Phasen und Missionsplanung Global |
| §7 Chat, @Rollen, Discord nur Admin, API nicht für reine Spieler | umgesetzt | |
| §8 Entfallenes | umgesetzt | |
| §9 Projekte nur Planer/Admin, Inhalte in Phasen platzieren, Fenster zum Lesen | umgesetzt | über Stern oder Textfeld; eigene Leseseite mit Drucken / PDF, auch für Gäste |
| §9 GitHub-Bauaufträge | offen | 2. Schritt |
| §10 Dashboard, Log 90 Tage, Archiv | umgesetzt | „lange nicht angesehen“ zählt Aufrufe aller Personen |
| §11 Für später vorgemerkt | offen | |

## Nachträge nach der ersten Testversion

| Thema | Stand | Anmerkung |
|---|---|---|
| Local-Admin hat alle Rollen | umgesetzt | |
| OPORD: eigene Vorlagen speichern/laden mit Ersteller, *Abbrechen* | umgesetzt | **abweichend** von §2 „Vorlagen verwalten: Missionsplaner, Admin“: speichern darf, wer das Briefing schreibt |
| Archiv als eigener Reiter | umgesetzt | |
| Mitgliederverwaltung und Feedback in Projekten | entfernt | Migration 0060 löscht die Tabellen endgültig |
| Projekt-Papierkorb | umgesetzt | mit Anzeige, wo Inhalte noch benutzt werden |
| Konflikthinweis bei Phasen-Notizen und Briefing | umgesetzt | |
| ORBAT-Freigaben an Rollen/Gruppen, *Lesen* und *Bewegen* | umgesetzt | ORBAT-Seite auch für Freigegebene sichtbar; Bewegen nur in beschreibbaren Ebenen |
| Freigeben nur durch Planer, Admin und Ersteller | umgesetzt | |
| Phasen-Notizen nach dem Schreibrecht der Ebene | umgesetzt | |
| Öffentliche Links: Lesen/Schreiben je Ebene | umgesetzt | Migration 0059 |
| Alte ORBAT-Freigaben mit Bewegen-Häkchen | wirken wieder | vor dem Update unter *Zugriff / Freigaben* prüfen |
| ORBAT im Plan bearbeiten | umgesetzt | nur in der Planer-Ansicht; das Zahnrad am ORBAT-Marker öffnet das Einheiten-Fenster |
| Planer/Admin in den Ansichten sind die Führung der Rolle | umgesetzt | entspricht §6 („Spieler plus HQ“); ORBAT-Marker und *Berechtigungen* bleiben in der Planer-Ansicht |
| Ansichtswechsel ohne Neuladen | umgesetzt | die Ansicht wird komplett neu aufgebaut, Karte und Ausschnitt bleiben |
| Zusatzfelder des SIDC-Frameworks am Marker | umgesetzt | Menge, Typ, Tempo, Höhe, Kampfwert, Land, Stabskommentar, +/−; Gruppen wie `SIDC_AppendixConfig.conf`; nicht in Favoriten |
| Sieben Identitäten | umgesetzt | |
| APP-6E-Symbole | umgesetzt | neue Codes brauchen die Kataloge aus dem aktuellen SIDC-Framework |

## Noch nicht enthalten

- Eigener Vorlagen-Builder für OPORD (Vorlagen entstehen aus einem ausgefüllten Briefing)
- OPORD für Gäste über Link, Kartenbild im Briefing, Schwärzen nicht sichtbarer Inhalte
- Bilder nur einmal speichern, GitHub-Bauaufträge
- Missionsbau-/Zeus-Führung aus OIDC-Gruppen

## Wo man etwas ändert

| Änderung | Datei |
|---|---|
| Wer darf was (Rollen, Ebenen, Briefing) | `backend/app/rights.py` |
| Mitgelieferte Briefing-Vorlage | `backend/app/services/briefing_templates.py` |
| Eigene Briefing-Vorlagen | `backend/app/routers/briefings.py`, `frontend/src/plan/briefingTemplates.ts` |
| Symbole zusammensetzen | `backend/app/services/symbols.py` |
| Zusatzfelder am Marker | `frontend/src/sidc/amplifiers.ts`, `backend/app/services/marker_extras.py` |
| Briefing-Dialog | `frontend/src/plan/briefing.ts` |
| Listen auf der Startseite | `frontend/src/dashboard.ts`, `backend/app/routers/home.py` |
| Platzierte Projektinhalte | `backend/app/services/placed.py`, `frontend/src/plan/placed.ts` |
| @Rollen im Chat | `backend/app/services/mentions.py` (`ROLE_HANDLES`) |
