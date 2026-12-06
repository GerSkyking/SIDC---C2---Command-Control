# Rechte und Rollen — technische Beschreibung

Gilt ab dem Rechte-Umbau (Branch `reworkUserrights`). Anwender-Sicht: `HANDBUCH.md` (A1/A2, C1).

## 1. Ebenen

1. **Konto-Rollen** (Flags am Nutzer oder an einer Gruppe, addieren sich): `is_player`, `is_hq`, `is_builder_viewer`
   (Missionsbau), `is_zeus`, `is_mission_builder` (Missionsplanung), `is_technician`; Admin = `role == "admin"`; Real Admin =
   Admin ohne OIDC-Identität (`is_local_admin`).
2. **Berechtigungskatalog** (`backend/app/permissions.py`): Rollen → `PERM_*`. Deny by default. Real Admin = alle Rechte.
3. **Plan-ACL** (viewer < editor < owner, plus Einzelrechte setzen/bewegen/löschen/malen): wirkt zusätzlich, ersetzt die Rolle nie.
4. **Phasentyp × Rolle:** `plane_allowed(db, user, project_id, plane, action)` für Spieler-, Missionsbau- und Zeusphasen.
5. **Projektmitgliedschaft** und Inhaltssichtbarkeit (Missionsbau-Bereich, Notizen).
6. **Freigabelinks** mit Zielgruppe.

## 2. Katalog

| Recht | Spieler | HQ | Missionsbau | Zeus | Missionsplanung | Admin | Real Admin |
|---|---|---|---|---|---|---|---|
| `player_phase.view` | ✔ | ✔ | – | ✔ | ✔ | – | ✔ |
| `player_phase.edit` | ✔ | ✔ | – | – | ✔ | – | ✔ |
| `player_phase.create` | – | ✔ | – | – | – | – | ✔ |
| `builder_phase.view` | – | – | ✔ | ✔ | ✔ | – | ✔ |
| `builder_phase.edit` | – | – | – | – | ✔ | – | ✔ |
| `zeus_phase.view` / `.edit` | – | – | – | ✔ | ✔ | – | ✔ |
| `opord.generate` | – | ✔ | – | – | – | – | ✔ (noch nicht durchgesetzt, Feature offen) |
| `projects.access` | – | – | – | – | ✔ | – | ✔ |
| `orbat.access` | – | – | – | – | ✔ | – | ✔ |
| `sharing.{player,builder,zeus}.create` | – | – | – | – | ✔ | – | ✔ |
| `admin.permissions` / `.logs` / `.storage` / `.settings` | – | – | – | – | – | ✔ | ✔ |

Techniker: `admin.storage`, `admin.settings`. Löschen ist an Bearbeiten gekoppelt.

## 3. Durchsetzung (Server)

- `deps.require_permission(perm)`: Admin-Endpunkte (Rechte, Log, Speicher, Einstellungen, Kataloge, Rechtstexte).
- `deps.require_project_access`: Router-Dependency auf `/projects…` (inkl. Werkzeuge) und `/project-folders`. Erlaubt mit
  `projects.access` oder — nur für das Projekt in der URL — als Projekt-Missionsplaner (`is_builder` am Mitglied). Reine
  Projektmitglieder (viewer/editor) werden mit 403 abgewiesen; ihre Plan-Rechte laufen weiter über `/plans…`.
- `require_permission("orbat.access")`: Router-Dependency auf `/api/orbats…`. `/plans/{id}/orbats` bleibt mit Plan-Zugriff lesbar.
- `plane_allowed`: REST (`plans.py`, `plan_images.py`, `projects.py`, `project_tools.py`), WebSocket (`live.py`, Gate vor jeder
  Marker-/Strich-/Annotationsaktion), öffentliche Links (`public.py`).
- Zeusphasen sind für Nutzer ohne `zeus_phase.view` unsichtbar (Liste, Snapshot, Bilder, Klonen, Links, WS-Broadcast).
- Zeus sieht alle Missionsbauphasen (`sees_all_builder_phases`); die Felder `zeus_released`/`zeus_until` bleiben gespeichert, haben aber keine Wirkung.

## 4. Freigabelinks

`PublicShare.audience` ∈ `player|builder|zeus`. Anlegen/Ändern: Plan-Owner **und** `sharing.<audience>.create`. Sichtbar ist je
Zielgruppe: player = Spielerphasen; builder = zusätzlich Missionsbauphasen; zeus = zusätzlich Zeusphasen. Bearbeiten (wenn der
Link es erlaubt) nur den Phasentyp der Zielgruppe. `include_builder` bleibt als abgeleitetes Feld.

## 5. OIDC-Gruppen

Je Rolle eine Einstellung (kommagetrennt, leer = von Hand pflegen): `OIDC_PLAYER_GROUPS`, `OIDC_HQ_GROUPS`,
`OIDC_BUILDER_VIEWER_GROUPS` (Missionsbau), `OIDC_ZEUS_GROUPS`, `OIDC_MISSION_BUILDER_GROUPS` (Missionsplanung),
`OIDC_ADMIN_GROUPS`, `OIDC_CREATE_PLANS_GROUPS`, `OIDC_TECHNICIAN_GROUPS`, `OIDC_MANAGE_MAPS_GROUPS`. Gesetzte Rollen werden bei
jedem Login genau nach den Gruppen gesetzt und im Admin-Bereich gesperrt.

## 6. Frontend

`api.can(me, perm)` und `Me.permissions`; im Plan `ctx.can` (view/edit je Phasentyp, `createPlayerPhase`), beim Öffnen vom Server
(`hello.perm`) überschrieben. Sidebar: Projekte/ORBAT nach `projects.access`/`orbat.access`. Das Frontend blendet nur aus; der Server entscheidet.

## 7. Migrationen

`0056_role_flags` (Flags `is_player`, `is_hq`, `is_builder_viewer`), `0057_share_audience` (`audience`; `include_builder` → `builder`).

## 8. Offen

OPORD-Generierung (`opord.generate` ist im Katalog, aber an keinem Endpunkt durchgesetzt); Techniker/`can_manage_maps`/`can_create_plans`
und Discord-Anbindung unverändert.
