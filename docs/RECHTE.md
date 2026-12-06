# Rechte und Rollen — technische Beschreibung

Gilt ab dem Rechte-Umbau (Branch `reworkUserrights`). Anwender-Sicht: `HANDBUCH.md` (A1/A2, C1).

## 1. Ebenen

1. **Gruppen und Rollen:** Rechte hängen an **Gruppen**. Vordefinierte Systemgruppen (`groups.system_key`: Spieler, HQ,
   Missionsbau, Zeus, Missionsplanung, Admin, Techniker) sind die Rollen; ihre Rechte
   (`group_permissions`) darf der Admin erweitern oder kürzen („Auf Standard zurücksetzen“ stellt `SYSTEM_ROLES` wieder her).
   Eigene Gruppen können Rechte tragen und andere Gruppen **verschachteln** (`group_parents`): Konto → eigene Gruppe →
   Systemgruppe (+ zusätzliche Rechte). Wirksam ist die Vereinigung über alle Gruppen und Elterngruppen (Kreise werden
   abgelehnt). Konten mit Rolle `admin` gehören implizit zur Gruppe Admin; der Real Admin (`is_local_admin`, Admin ohne
   OIDC-Identität) hat immer alle Rechte und ist keine Gruppe.
2. **Berechtigungskatalog** (`backend/app/permissions.py`): Rollen → `PERM_*`. Deny by default. Real Admin = alle Rechte.
3. **Plan-Freigabe (ACL)** legt fest, *wer* den Plan sieht: Nur ansehen (viewer, bremst auf Lesen) < Mitarbeiten (editor: alles, was die Rolle/Gruppe im Phasentyp erlaubt) < Verwalter (owner: freigeben, Links, Zugriff, löschen). Sie ersetzt die Rolle nie und gibt keine Phasenrechte. Die früheren Häkchen setzen/bewegen/löschen/malen werden nicht mehr gelesen (Migration 0060 setzt sie auf an). Gruppen lösen Verschachtelung auf (`subjects_of` nutzt `_closure`). **Gruppen als Verwalter** nur mit dem Recht `plans.create` (sonst 400, Migration stuft bestehende zu Mitarbeiten herab); die Kandidatenliste liefert dafür `permissions` und `can_own`.
4. **Phasentyp × Rolle:** `plane_allowed(db, user, project_id, plane, action)` für Spieler-, Missionsbau- und Zeusphasen.
5. **Projektmitgliedschaft** und Inhaltssichtbarkeit (Missionsbau-Bereich, Notizen).
6. **Freigabelinks** mit Zielgruppe.

## 2. Katalog

| Recht | Spieler | HQ | Missionsbau | Zeus | Missionsplanung | Admin | Real Admin |
|---|---|---|---|---|---|---|---|
| `player_phase.view` | ✔ | ✔ | – | ✔ | ✔ | – | ✔ |
| `player_phase.edit` | – | ✔ | – | – | ✔ | – | ✔ |
| `player_phase.create` | – | ✔ | – | – | – | – | ✔ |
| `builder_phase.view` | – | – | ✔ | ✔ | ✔ | – | ✔ |
| `builder_phase.edit` | – | – | ✔ | – | ✔ | – | ✔ |
| `zeus_phase.view` / `.edit` | – | – | – | ✔ | ✔ | – | ✔ |
| `opord.generate` | – | ✔ | – | – | – | – | ✔ (noch nicht durchgesetzt, Feature offen) |
| `projects.access` | – | – | – | ✔ | ✔ | – | ✔ |
| `orbat.access` | – | ✔ | – | ✔ | ✔ | – | ✔ |
| `sharing.player.create` | – | ✔ | – | – | ✔ | – | ✔ |
| `sharing.{builder,zeus}.create` | – | – | – | – | ✔ | – | ✔ |
| `admin.permissions` / `.logs` / `.storage` / `.settings` | – | – | – | – | – | ✔ | ✔ |

Weitere Rechte: `plans.create` (Pläne erstellen; Standard bei Missionsplanung und Techniker), `plans.manage_all` (alle normalen
Pläne verwalten, Techniker), `maps.manage` (Karten verwalten; Standard bei Admin). „Pläne erstellen“ und „Karten verwalten“ sind
Einzelrechte: einer Gruppe als Recht hinzufügbar oder direkt am Konto gesetzt (`user_permissions`, Altfelder `can_create_plans`/`can_manage_maps`). Techniker: `admin.storage`, `admin.settings`, `plans.create`,
`plans.manage_all`. Löschen ist an Bearbeiten gekoppelt. Die Tabelle zeigt die Standardrechte; maßgeblich sind die Werte in der DB.

Verwaltung: `GET /api/admin/permission-catalog`, Gruppen `POST/PATCH /api/admin/groups` (`permissions`, `parent_ids`),
`POST /api/admin/groups/{id}/reset`, `PUT /api/admin/users/{id}/groups`. Rechte, Elterngruppen und Rollenzuordnung ändert nur
der Real Admin. Die Gruppe Admin behält immer `admin.permissions`. Die Altfelder (`is_zeus` …) in der API sind eine Sicht auf
die Mitgliedschaft in der jeweiligen Systemgruppe; die Spalten an `users`/`groups` werden nicht mehr gelesen (Migration 0058
hat sie in Mitgliedschaften überführt).

## 3. Durchsetzung (Server)

- `deps.require_permission(perm)`: Admin-Endpunkte (Rechte, Log, Speicher, Einstellungen, Kataloge, Rechtstexte).
- `deps.require_project_access`: Router-Dependency auf `/projects…` (inkl. Werkzeuge) und `/project-folders`. Erlaubt mit
  `projects.access` oder — nur für das Projekt in der URL — als Projekt-Missionsplaner (`is_builder` am Mitglied). Reine
  Projektmitglieder (viewer/editor) werden mit 403 abgewiesen; ihre Plan-Rechte laufen weiter über `/plans…`.
- `require_permission("orbat.access")`: Router-Dependency auf `/api/orbats…`. Wer `orbat.access` hat, **sieht alle ORBATs** (mindestens Lesen); Bearbeiten braucht weiter die Freigabe je ORBAT (Ersteller, Editor-Freigabe, Real Admin). `/plans/{id}/orbats` bleibt mit Plan-Zugriff lesbar.
- `plane_allowed`: REST (`plans.py`, `plan_images.py`, `projects.py`, `project_tools.py`), WebSocket (`live.py`, Gate vor jeder
  Marker-/Strich-/Annotationsaktion), öffentliche Links (`public.py`).
- Zeusphasen sind für Nutzer ohne `zeus_phase.view` unsichtbar (Liste, Snapshot, Bilder, Klonen, Links, WS-Broadcast).
- Zeus sieht alle Missionsbauphasen (`sees_all_builder_phases`); die Felder `zeus_released`/`zeus_until` bleiben gespeichert, haben aber keine Wirkung.

## 4. Freigabelinks

`PublicShare.audience` ∈ `player|builder|zeus`. Anlegen/Ändern: Plan-Owner **und** `sharing.<audience>.create`. Sichtbar ist je
Zielgruppe: player = Spielerphasen; builder = zusätzlich Missionsbauphasen; zeus = zusätzlich Zeusphasen. Bearbeiten (wenn der
Link es erlaubt) nur den Phasentyp der Zielgruppe. `include_builder` bleibt als abgeleitetes Feld.

## 5. OIDC-Gruppen

Je Rolle (= Systemgruppe) eine Einstellung (kommagetrennt, leer = von Hand pflegen); der Abgleich setzt die Mitgliedschaft in der Systemgruppe: `OIDC_PLAYER_GROUPS`, `OIDC_HQ_GROUPS`,
`OIDC_BUILDER_VIEWER_GROUPS` (Missionsbau), `OIDC_ZEUS_GROUPS`, `OIDC_MISSION_BUILDER_GROUPS` (Missionsplanung),
`OIDC_ADMIN_GROUPS`, `OIDC_CREATE_PLANS_GROUPS`, `OIDC_TECHNICIAN_GROUPS`, `OIDC_MANAGE_MAPS_GROUPS`. Gesetzte Rollen werden bei
jedem Login genau nach den Gruppen gesetzt und im Admin-Bereich gesperrt.

**Abdeckung der Standardgruppen:** Alle sieben Systemgruppen sind anbindbar – Spieler, HQ, Missionsbau, Zeus, Missionsplanung, Techniker über je eine Einstellung, Admin über `OIDC_ADMIN_GROUPS`. Die Rechte selbst stammen aus der Systemgruppe (nicht aus dem Token); ändern sich Standardrechte (z. B. Spieler nur lesen, Zeus mit Projekten/ORBAT), gilt das ohne weitere OIDC-Einstellung. Ein Test (`test_oidc_maps_every_default_group_to_its_rights`) meldet je Gruppe eine Person per OIDC an und prüft die Rechte. `docker-compose.example.yml` reicht alle Variablen an den Container durch (`OIDC_PLAYER_GROUPS`, `OIDC_HQ_GROUPS`, `OIDC_BUILDER_VIEWER_GROUPS` fehlten dort bisher).

## 6. Frontend

`api.can(me, perm)` und `Me.permissions`; im Plan `ctx.can` (view/edit je Phasentyp, `createPlayerPhase`), beim Öffnen vom Server
(`hello.perm`) überschrieben. Sidebar: Projekte/ORBAT nach `projects.access`/`orbat.access`. Das Frontend blendet nur aus; der Server entscheidet.

## 7a. Migrationen

`0056_role_flags` (Flags), `0057_share_audience` (`audience`), `0058_role_groups` (Rollen als Gruppen), `0059_rights_as_permissions` (Einzelrechte),
`0060_plan_acl_simplify` (Gruppen-Verwalter nur mit `plans.create`, Häkchen zurückgesetzt), `0061_hq_orbat_sharing` (HQ + `orbat.access`,
`sharing.player.create`). **Standardrechte liegen in `group_permissions`**: Änderungen an `SYSTEM_ROLES` wirken nur in neuen Datenbanken, für
bestehende braucht es eine Migration.

## 7b. Phasenmodell und Ansicht

- **Spieler-Base** (Spielerphase mit `locked`) ist für alle schreibgeschützt (WS-Gate in `live.py`, `PATCH/DELETE` 403 in `plans.py`); Zeit
  und Inhalt stammen von der gepaarten M-Planungs-Base (`sub_ordering 0`), die allen sichtbar ist. Weitere M-Planungsphasen sind nur mit
  `player_released` für Spieler sichtbar (wirkt wie Base, nur lesbar).
- Spielerphasen anlegen/ändern/löschen: `player_phase.create`; Inhalte darin: `player_phase.edit`. **Phasen-Notizen** schreibt, wer Inhalte des Phasentyps bearbeiten darf (`PATCH` mit nur `notes`, `_require_notes_edit`), nicht erst mit `player_phase.create`.
- **Phase kopieren** (`POST /plans/{id}/phases/{pid}/copy`): Quelle sichtbar, Ziel nach Rolle×Phasentyp bearbeitbar, nie Spieler-Base.
- **Ebenen-Regel** (nur Frontend, `model.elementReadonly`): Objekte einer M-Planungsphase sind in Spieler-/Zeus-Ansicht schreibgeschützt;
  der Server prüft Rolle × Phasentyp, nicht die Ansicht.
- **Freigabelinks:** Anlegen/Ändern/Liste für Mitarbeitende (editor) mit `sharing.<ziel>.create`; Widerruf Owner jeden, Mitarbeitende nur die eigene Zielgruppe.
- **Zeigen** (`presence.cursor`) ist nie an Rechte oder Phase gebunden.

## 8. Offen

OPORD-Generierung (`opord.generate` ist im Katalog, aber an keinem Endpunkt durchgesetzt); Techniker/`can_manage_maps`/`can_create_plans`
und Discord-Anbindung unverändert.

## 9. Als Benutzer anzeigen (Impersonate)

Nur der Real Admin (lokaler Admin) kann in *Benutzer & Gruppen* über das Zeilenmenü **Als Benutzer anzeigen** die App mit den
Rechten eines anderen aktiven Kontos sehen und bedienen, um Berechtigungen zu testen. Technik: `POST /auth/impersonate/{id}` setzt
das Sitzungs-Cookie auf den Zielnutzer und legt die Admin-Sitzung in einem zweiten signierten Cookie (`sidc_imp`, 8 h) ab;
`POST /auth/impersonate/stop` oder Abmelden beendet es. `GET /auth/me` liefert `impersonating_from` (Admin-Name), das Frontend zeigt
dann unten eine Leiste mit „Beenden“. Gesperrt bleiben in dieser Sitzung Profil/Einstellungen ändern, Konto löschen und API-Tokens
(`deps._IMP_BLOCKED`); verschachteltes Impersonate ist nicht möglich. Audit: `impersonate.start`/`impersonate.stop`; Einträge, die
in der Sitzung entstehen, tragen `impersonated_by`. Aktionen laufen als Zielnutzer (Pläne, Marker, Chat) und sind echte Änderungen.


### 7c. Spieler = nur lesen (Migration 0062)

Die Systemgruppe **Spieler** hat nur noch `player_phase.view`: Plan ansehen und Zeigen. Inhalte der Spielerphasen (Marker, Striche, Notizen …) bearbeitet das **HQ** (`player_phase.edit`). `0062_player_read_only` entfernt das Recht aus bestehenden Datenbanken.

### 7d. Projekte: Sichtbarkeit über Gruppenrechte (Migration 0063)

**Regel:** Wer `projects.access` hat (über eine Gruppe), sieht **jedes** Projekt – auch ein neu angelegtes, ohne Mitgliedereintrag (`project_baseline_role` in `permissions.py`). Die Grundrolle ergibt sich aus den Gruppenrechten:

| Gruppenrechte | Grundrolle in jedem Projekt |
|---|---|
| `projects.access` **und** `builder_phase.edit` (Missionsplanung, eigene Gruppen mit beidem) | `editor` |
| `projects.access` ohne `builder_phase.edit` (Zeus, eigene Gruppen) | `viewer` |
| kein `projects.access` (Spieler, HQ, Missionsbau …) | keine – nur über Projekt-Mitgliedschaft (eigener Eintrag oder Gruppe) |

Eine Projekt-Mitgliedschaft kann nur **darüber hinaus** gehen (z. B. `owner`), nie darunter. Betroffen sind Projektliste, Projektrolle (`project_role`) und Projektordner (`visible_project_ids`). Real Admin ist unverändert `owner` überall.

Gruppen mit diesem Recht (Standard): **Missionsplanung** und **Zeus** (Zeus bekommt `projects.access` und `orbat.access` mit Migration `0063_zeus_projects_orbat`). Wer weitere Gruppen oder Konten einbeziehen will, gibt ihnen im Admin-Bereich das Recht „Projekte“ – die Sichtbarkeit folgt automatisch.

**Nicht geändert:** Projekte **anlegen** bleibt der Missionsplanung vorbehalten; **Projektpläne:** wer ein Projekt über `projects.access` sieht, hat in dessen Plänen mindestens die Grundstufe aus `project_baseline_role` (`project_plan_baseline`: Missionsplanung und Zeus *Mitarbeiten* – bearbeiten darf jeder trotzdem nur seine Phasentypen; Gruppen mit `projects.access` ohne Bearbeitungsrecht *Nur ansehen*; höhere Stufen nur über die Plan-Freigabe). Pläne ohne Projekt bleiben reine Plan-Freigabe; eine Projekt-Mitgliedschaft allein öffnet keinen Plan. Missionsbau-Dokumente brauchen weiter die Missionsbau-Rolle.

### 7e. Zeus und der Layer „Missionsbau-Notizen“

Zeus sieht alle Missionsbauphasen (inkl. Phasen-Notizen und Inhalten) generell (`builder_phase.view`). **Ausnahme:** Sterne/Pins auf dem Layer „Missionsbau-Notizen“ (Phase mit `role = notes`) sieht Zeus nur nach **Einzelfreigabe je Stern** (`zeus_released`, optional mit Frist `zeus_until`). Die Freigabe setzt nur der Missionsbau, im Bearbeiten-Fenster des Sterns (Reiter *Zuordnung*, „Für Zeus freigeben“: aus / 72 h / unbegrenzt). Durchgesetzt im Snapshot (`get_snapshot`) und beim Live-Broadcast (`notes_layer`: nur Sockets mit Missionsbau-Rolle, Zeus nur bei Freigabe; Rücknahme sendet `annotation.delete` an Zeus). Spieler und HQ sehen den Layer nie.
