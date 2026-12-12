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
