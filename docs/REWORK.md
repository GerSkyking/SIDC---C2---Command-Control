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

- Bisherige Missionsbauer erhalten die Rolle *Missionsbau* (nicht Missionsplaner).
- Admins aus OIDC-Gruppen werden dauerhafte, von Hand verwaltete Admins.
- **Freigaben an einzelne Personen oder Gruppen wirken nicht mehr.** Freigegeben für Spieler sind nur Pläne, die vorher mit
  der Gruppe *public* geteilt waren. Alle anderen sehen nur Missionsplaner, Admin und wer sie angelegt hat, bis sie pro
  Rolle freigegeben werden.
- Schreiben darf nur noch, wer die passende Rolle hat (z. B. HQ für die Spieler-Ebene), auch wenn er vorher Bearbeiter war.
- Öffentliche Links, die auf einen Zeitraum eingegrenzt waren, werden widerrufen.
- Die feste Ebene „Missionsbau-Notizen“ in Projekt-Plänen entfällt.

## Noch nicht enthalten

- Vorlagen-Builder für OPORD (verwalten eigener Vorlagen); Vorlagen liegen in `services/briefing_templates.py`
- OPORD für Gäste über Link, Kartenbild im Briefing, Schwärzen nicht sichtbarer Inhalte
- Projekt-Funktionen des 2. Schritts (Projektinhalte in Phasen, GitHub-Bauaufträge)
- Bilder nur einmal speichern
- Missionsbau-/Zeus-Führung aus OIDC-Gruppen

## Wo man etwas ändert

| Änderung | Datei |
|---|---|
| Wer darf was (Rollen, Ebenen, Briefing) | `backend/app/rights.py` |
| Briefing-Vorlagen | `backend/app/services/briefing_templates.py` |
| Briefing-Dialog | `frontend/src/plan/briefing.ts` |
| Listen auf der Startseite | `frontend/src/dashboard.ts`, `backend/app/routers/home.py` |
| @Rollen im Chat | `backend/app/services/mentions.py` (`ROLE_HANDLES`) |
