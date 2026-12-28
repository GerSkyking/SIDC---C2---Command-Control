import { t } from "./i18n";
import { pubMode } from "./pubmode";
// Dünne fetch-Hülle. Session läuft über das HttpOnly-Cookie, daher nur credentials:"include".

export class ApiError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) {
    super(message);
  }
}

export interface PlacedRef {
  type: string;
  id: string;
  label: string;
}
export interface PlacedItem extends PlacedRef {
  text: string;
  image: string;
}

export async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "include",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail: any = res.statusText;
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {
      /* kein JSON */
    }
    const message = typeof detail === "string" ? detail : detail?.message ?? res.statusText;
    throw new ApiError(res.status, message, detail);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

// ─── Rechte (siehe backend/app/rights.py, der Server ist maßgeblich) ───
export type Layer = "player" | "mb" | "zeus" | "planning" | "global";
export type View = "player" | "mb" | "zeus" | "planning";
export type Release = "player" | "mb" | "zeus";
export type Role = "player" | "hq" | "mb" | "mb_lead" | "zeus" | "zeus_lead" | "planner" | "admin" | "technician" | "local_admin";
/** Was die angemeldete Person (oder ein Link) in einem Plan darf. */
export interface Access {
  roles: Role[];
  read: Layer[];
  write: Layer[];
  phase_create: Layer[];
  manage: boolean;
  owner: boolean;
  can_link: boolean;
  /** Rollenfamilien, für die man den Plan freigeben darf */
  release: Release[];
  views: View[];
  /** ORBAT ändern und platzieren: nur in der Planer-Ansicht (nur im Browser gesetzt) */
  orbat?: boolean;
  /** Ansicht „Spieler“ bei Planer/Admin: alles nur lesen (nur im Browser gesetzt) */
}
export interface Me {
  id: string;
  username: string;
  display_name?: string;
  roles: Role[];
  can_create_plans: boolean;
  is_manager: boolean; // Missionsplaner oder Admin
  is_admin: boolean;
  is_local_admin: boolean;
  has_orbats?: boolean;
  can_manage_settings: boolean; // Admin oder Techniker
  grantable_roles: Role[];
  name_locked?: boolean; // Anzeigename kommt aus OIDC
  ui_settings?: Record<string, unknown>;
}
export interface MapInventoryItem {
  key: string;
  kind: "tiles" | "geojson" | "json";
  present: boolean;
  bytes?: number;
  error?: string;
  empty?: boolean;
  // Kacheln
  zooms?: Record<string, number>;
  tiles?: number;
  minzoom?: number;
  maxzoom?: number;
  gaps?: number[];
  meta_mismatch?: boolean;
  dlc?: number[];
  bounds?: string;
  // GeoJSON / JSON
  features?: number;
  groups?: { label: string; count: number }[];
}
export interface MapInventory {
  exists: boolean;
  items: MapInventoryItem[];
  has_3d: boolean;
}

export interface MapItem {
  id: string;
  name: string;
  status: string;
  error: string | null;
}
export interface MapImportSource {
  url: string | null;
  zip_filename: string | null;
  zip_uploaded_at: string | null;
}

export interface ApiTokenItem {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string | null;
  last_used_at: string | null;
  expires_at: string | null;
  revoked: boolean;
}

export interface MapSource {
  id: string;
  kind: string;
  name: string;
  base_url: string;
  repo: string;
  subpath: string;
  ref: string;
  has_token: boolean;
}
export interface PlanItem {
  id: string;
  name: string;
  map_id: string;
  folder_id: string | null;
  ordering: number;
  level: "viewer" | "editor" | "owner";
  project_id?: string | null;
  released?: Release[];
  archived_at?: string | null;
  created_by?: string | null;
  /** nur in Planlisten: Rollen, für die man freigeben darf, und ob man Links erstellen darf */
  release?: Release[];
  can_link?: boolean;
}
export interface ProjectPlanItem extends PlanItem {
  project_name: string;
}
export interface PlanFolder {
  id: string;
  name: string;
  parent_id: string | null;
  ordering: number;
  /** Ersteller (fehlt bei Alt-Ordnern) – steuert, wer Umbenennen/Löschen angezeigt bekommt */
  created_by?: string | null;
}
export interface Favorite {
  id: string;
  label: string;
  sidc: string;
  rotation_degrees: number;
  unit_text: string;
  ai_text: string;
  channel?: string;
  is_multipoint: boolean;
  max_line_points: number;
  tint?: string;
}
export interface Phase {
  id: string;
  name: string;
  ordering: number;
  notes: string;
  plane: Layer;
  /** feste Kopie einer geerbten Phase (Archiv oder gelöschter Ursprung) */
  copy?: boolean;
  start_at?: string | null;
  end_at?: string | null;
}
export type NewPhase = Phase & { suggest_link?: { token: string; label: string } | null };
export type TrashedPhase = Phase & { deleted_at: string };
export interface InheritSource {
  phase_id: string;
  phase_name: string;
  plan_id: string;
  plan_name: string;
  layer: Layer;
  shown_as: Layer;
  counts: Record<string, number>;
}
export type InheritLinkRow = InheritSource & { id: string };
export interface InheritOutgoing {
  phases: (InheritSource & { heirs: { link_id: string; plan_id: string; plan_name: string }[] })[];
  targets: { id: string; name: string }[];
}
export interface PlanLayer {
  id: string;
  name: string;
  color: number;
  ordering: number;
  is_default?: boolean;
}
export interface PlanVersionRow {
  id: string;
  label: string;
  created_at: string;
  author: string;
  marker_count: number;
  stroke_count: number;
  /** Version enthält OPORD/Briefing */
  has_briefings: boolean;
}
export interface AdminUser {
  id: string;
  username: string;
  display_name?: string;
  /** von Hand vergebene Rollen */
  roles: Role[];
  /** Rollen aus der Anmeldung (OIDC), hier nicht änderbar */
  oidc_roles: Role[];
  can_create_plans: boolean;
  can_create_plans_effective: boolean;
  is_active: boolean;
  is_local: boolean;
  protected?: boolean;
  /** Mit einer Identität des Anmeldedienstes (OIDC) verbunden. */
  has_oidc?: boolean;
  /** Start-Admin: lokaler Notfallzugang, lässt sich nicht verbinden. */
  is_bootstrap?: boolean;
}
export interface PlanImage {
  id: string;
  plan_id?: string;
  phase_id: string | null;
  filename: string;
  content_type: string;
  byte_size: number;
  natural_w: number;
  natural_h: number;
  caption: string;
  note: string;
  author?: string | null;
  inherited?: Layer;
}
/** Eine Platzierung eines PlanImage auf der Karte — ein Bild kann beliebig oft
 * (auch in mehreren Phasen) platziert werden. */
export interface ImagePlacement {
  id: string;
  image_id: string;
  plan_id?: string;
  phase_id: string | null;
  world_x: number;
  world_y: number;
  map_width: number;
  scale_fixed: boolean;
  ref_zoom: number;
  /** weitere Phasen (gleiche Ebene), in denen die Platzierung ebenfalls sichtbar ist */
  extra_phase_ids?: string[];
  /** wer das Bild auf die Karte gesetzt hat (Anzeigename; Gäste mit „(Gast)“) */
  author?: string | null;
  inherited?: Layer;
}
// ─── Projekte (docs/PROJEKTE.md) ──────────────────────────────
export type TaskStatus = "open" | "doing" | "review" | "done";
export type TaskPriority = "low" | "normal" | "high";
export type NoteColor = "yellow" | "green" | "blue" | "pink" | "orange" | "gray";
/** Was beim Zurückholen eines archivierten Plans zur Wahl steht. */
export interface ArchiveInfo {
  archived: boolean;
  can_relink: boolean;
  links: number;
  orbats: number;
  contents: number;
  /** Phasen, deren Vorlage es nicht mehr gibt */
  lost: string[];
}
export interface ProjectItem {
  id: string;
  name: string;
  description: string;
  archived: boolean;
  plan_count: number;
  open_tasks: number;
  my_open_tasks: number;
  updated_at: string | null;
  folder_id?: string | null;
}
export interface ProjectFolder {
  id: string;
  name: string;
  parent_id: string | null;
  ordering?: number;
  created_by?: string | null;
}
export interface ProjectDetail {
  id: string;
  name: string;
  description: string;
  archived: boolean;
  /** Projektstatus (Phase 2): draft | review | test | release; fehlt bei älteren Backends */
  stage?: string;
}
/** Was am Projekt hängt: Rückfrage vor dem Löschen. */
export interface ProjectUsage {
  plans: number;
  placed: number;
  placed_plans: string[];
}
export interface TrashedProject extends ProjectUsage {
  id: string;
  name: string;
  deleted_at: string | null;
  deleted_by: string | null;
}
/** Wer eine Aufgabe übernehmen kann. */
export interface ProjectPerson {
  user_id: string;
  label: string;
}
export interface ProjectDocNode {
  id: string;
  parent_id: string | null;
  kind: "folder" | "doc";
  name: string;
  byte_size: number;
  updated_at: string;
  updated_by?: string | null;
  /** Dokumenttyp (Vorlage): "" | mission | briefing | opord | character | faction | place | scene */
  doc_type?: string;
}
export interface ProjectDoc extends ProjectDocNode {
  content: string;
}
export interface ProjectImage {
  id: string;
  plan_id: string;
  plan_name: string;
  filename: string;
  caption: string;
  byte_size: number;
  natural_w: number;
  natural_h: number;
  created_at: string;
  author?: string | null;
}
export interface ProjectNote {
  id: string;
  text: string;
  color: NoteColor;
  x: number;
  y: number;
  w: number;
  h: number;
  updated_by?: string | null;
  /** Verknüpfte Aufgabe / verknüpfter Nutzer ("" beim Senden = Verknüpfung entfernen) */
  task_id?: string | null;
  task_title?: string | null;
  user_id?: string | null;
  user_label?: string | null;
}
export interface NoteLink {
  id: string;
  from_id: string;
  to_id: string;
}
export interface ProjectTask {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee_id: string | null;
  assignee_label?: string | null;
  due_date: string | null;
  ordering: number;
  plan_id: string | null;
  plan_name?: string | null;
  doc_id: string | null;
  doc_name?: string | null;
  done_at?: string | null;
}
export interface ChatConversation {
  id: string;
  kind: "dm" | "group";
  name: string;
  source_type: "group" | "project" | "role" | null;
  source_id: string | null;
  other_user_id: string | null;
  member_count: number;
  is_owner: boolean;
  unread: number;
  updated_at: string | null;
  last: { text: string; user_label: string | null; created_at: string } | null;
}
export interface ChatMessage {
  id: string;
  user_id: string | null;
  user_label: string | null;
  text: string;
  mentions: { type: "user" | "group" | "project"; id: string; token: string }[];
  origin?: string | null;
  created_at: string;
  edited_at: string | null;
  mine: boolean;
}
export interface BridgeOverview {
  enabled: boolean;
  channels: { provider: string; external_id: string; name: string; group_name: string; updated_at: string | null }[];
  conversations: { id: string; name: string }[];
  links: { id: string; conversation_id: string; conversation_name: string; provider: string; external_id: string; channel_name: string; group_name: string }[];
}
export interface NotifyField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder: string;
}
export interface NotifyType {
  type: string;
  label: string;
  help: string;
  fields: NotifyField[];
  form: boolean;
  available: boolean;
}
export type NotifyKind = "task_mention" | "chat_mention" | "assigned" | "plan_shared" | "doc_mention";
export interface NotifyChannel {
  id: string;
  type: string;
  name: string;
  kinds: NotifyKind[];
  enabled: boolean;
  config: Record<string, unknown> & { _set?: string[] };
  last_ok_at: string | null;
  last_error: string;
}
export interface ChatNotification {
  id: string;
  kind: NotifyKind;
  plan_id?: string | null;
  actor_id: string | null;
  actor_label: string | null;
  title: string;
  text: string;
  project_id: string | null;
  project_name: string | null;
  task_id: string | null;
  conversation_id: string | null;
  read: boolean;
  created_at: string;
}
export interface ChatPeople {
  users: { id: string; label: string; username: string }[];
  roles: Role[];
  groups: { id: string; name: string }[];
  projects: { id: string; name: string }[];
}
export interface Mentionable {
  type: "user" | "role" | "group" | "project";
  id: string;
  handle: string;
  label: string;
}
export interface TaskComment {
  id: string;
  task_id: string;
  user_id: string | null;
  user_label: string | null;
  text: string;
  mentions: { type: "user" | "group" | "project"; id: string; token: string }[];
  created_at: string;
  edited_at: string | null;
  can_edit: boolean;
  can_delete: boolean;
}
export interface ActivityEntry {
  id: string;
  kind: string;
  target_type: "task" | "doc" | "note" | "project";
  target_id: string | null;
  target_title: string;
  user_id: string | null;
  user_label: string | null;
  detail: Record<string, unknown>;
  created_at: string;
}
export interface ActivitySummaryRow {
  user_id: string | null;
  label: string | null;
  count: number;
  last: string | null;
}
export interface ProjectOverview {
  open_by_assignee: { user_id: string | null; label: string; open: number; doing: number; review: number }[];
  due_soon: ProjectTask[];
  overdue: ProjectTask[];
  recent_docs: { id: string; name: string; kind?: string; updated_at: string; updated_by?: string | null }[];
  recent_plans: { id: string; name: string; updated_at?: string | null }[];
  counts: { docs: number; images: number; plans: number; tasks_open: number };
}
export interface ProjectStorageRow {
  project_id: string;
  name: string;
  images_bytes: number;
  docs_bytes: number;
  plans_count: number;
  total_bytes: number;
}
export interface StorageFilesystem {
  areas: ("maps" | "uploads")[];
  total_bytes: number;
  used_bytes: number;
  available_bytes: number;
  app_bytes: number;
}
export interface DbStorage {
  total_bytes: number;
  tables: { name: string; bytes: number }[];
}
export interface MapStorageRow {
  map_id: string;
  name: string;
  status: string;
  bytes: number;
}
export interface AdminGroup {
  id: string;
  name: string;
  is_system?: boolean;
  member_ids: string[];
}
export interface AclCandidate {
  subject_type: "user" | "group";
  subject_id: string;
  name: string;
}
export interface OrbatNode {
  id: string;
  parent_id: string | null;
  name: string;
  sidc: string;
  qty_planned: number | null;
  qty_current: number | null;
  status: "active" | "damaged" | "destroyed";
  ordering: number;
  notes: string;
  rel_visible?: boolean;
  rel_show_type?: boolean;
  rel_strength?: number;
  released?: boolean;
}
export interface Orbat {
  id: string;
  name: string;
  affiliation: "friend" | "assumed" | "neutral" | "unknown" | "pending" | "suspect" | "hostile";
  notes?: string;
  level?: "viewer" | "editor" | null;
  is_owner?: boolean;
  nodes?: OrbatNode[];
  released?: boolean;
}
export interface ShareOpts {
  label?: string;
  layers?: Release[];
  phase_ids?: string[];
  all_phases?: boolean;
  write_layers?: Release[];
  until_archive?: boolean;
  expires_days?: number;
}
export type LinkState =
  | "active" | "revoked" | "expired" | "deleted" | "archived" | "unreleased" | "no_access" | "phases_gone";
export interface ShareLink {
  token: string;
  plan_id: string;
  label: string;
  layers: Release[];
  phase_ids: string[];
  all_phases: boolean;
  can_write: boolean;
  write_layers: Release[];
  until_archive: boolean;
  state: LinkState;
  state_by: string;
  created_by: string | null;
  creator: string;
  created_at: string;
  expires_at: string | null;
  plan_name?: string;
}
export interface HomePlan {
  plan_id: string;
  name: string;
  map_id: string;
  project: string;
  folder: string;
  released: Release[];
  updated_at: string;
  at?: string | null;
  roles?: Role[];
}
export interface HomeData {
  recent: HomePlan[];
  shared: HomePlan[];
  links: { token: string; label: string; name: string; state: LinkState; state_by: string; at: string }[];
  stale: HomePlan[];
}
export type BriefingKind = "opord" | "mb" | "zeus";
export interface BriefingBlock {
  type: "heading" | "text" | "field" | "auto" | "image" | "page";
  title: string;
  text: string;
  source: string;
  image_id: string;
}
export interface BriefingTemplate {
  id: string;
  name: string;
  blocks: BriefingBlock[];
  created_by: string;
  updated_at: string;
  can_change: boolean;
}
export interface BriefingDoc {
  kind: BriefingKind;
  blocks: BriefingBlock[];
  saved: boolean;
  can_write: boolean;
  updated_at: string | null;
  updated_by: string;
  unit: { name: string; url: string; logo_url: string };
}
export interface AuditRow {
  ts: string;
  user: string;
  action: string;
  target: string;
  detail: Record<string, unknown>;
}

/** Rohes ZIP per XHR hochladen (Fortschrittsanzeige, Cookie-Auth). */
function uploadZip<T>(url: string, file: File, onProgress?: (pct: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", "application/zip");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.((e.loaded / e.total) * 100);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new ApiError(xhr.status, xhr.statusText || `HTTP ${xhr.status}`));
        }
      } else {
        let d = xhr.statusText;
        try {
          d = JSON.parse(xhr.responseText).detail ?? d;
        } catch {
          /* nicht-JSON */
        }
        reject(new ApiError(xhr.status, d || `HTTP ${xhr.status}`));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, t("err.uploadNetwork")));
    xhr.send(file);
  });
}

export const api = {
  me: () => req<Me>("GET", "/auth/me"),
  saveSettings: (patch: Record<string, unknown>) => req<Me>("PATCH", "/auth/me/settings", patch),
  saveDisplayName: (display_name: string) => req<Me>("PATCH", "/auth/me", { display_name }),
  login: (username: string, password: string) =>
    req<Me>("POST", "/auth/login", { username, password }),
  logout: () => req<void>("POST", "/auth/logout"),
  uiDefaults: () => req<{ road_colors: { main: string; secondary: string; path: string } }>("GET", "/api/ui-defaults"),
  /** `provider_name`: Name des Anmeldedienstes für die Anmeldeseite; fehlt, wenn nicht eingestellt (AUTH-R-001). */
  oidcEnabled: () =>
    req<{ enabled: boolean; local_login?: "all" | "bootstrap-admin"; provider_name?: string }>("GET", "/auth/oidc/enabled"),
  /** Verknüpfungscode für den folgenden OIDC-Login vormerken (AUTH-R-014). */
  oidcLinkStart: (code: string) =>
    req<{ ok: boolean; valid: boolean; account: string | null; owner_session: boolean }>("POST", "/auth/oidc/link", { code }),

  maps: () => req<MapItem[]>("GET", "/api/maps"),
  mapInventory: (id: string) => req<MapInventory>("GET", `/api/maps/${id}/inventory`),
  mapImportMethods: () => req<Record<string, string>>("GET", "/api/maps/import-methods"),
  importMap: (id: string, name: string, url: string) =>
    req<MapItem>("POST", "/api/maps", { id, name, url }),
  reimportMap: (id: string) => req<MapItem>("POST", `/api/maps/${id}/reimport`),
  uploadMapFile: (id: string, name: string, file: File, onProgress?: (pct: number) => void) =>
    uploadZip<MapItem>(`/api/maps/${id}/upload?${new URLSearchParams({ name, filename: file.name })}`, file, onProgress),
  mapImportSource: (id: string) => req<MapImportSource>("GET", `/api/maps/${encodeURIComponent(id)}/source`),
  updateMapImportSource: (id: string, url: string | null) =>
    req<MapImportSource>("PATCH", `/api/maps/${encodeURIComponent(id)}/source`, { url }),
  apiTokens: () => req<ApiTokenItem[]>("GET", "/api/tokens"),
  createApiToken: (name: string, expires_days: number | null) =>
    req<ApiTokenItem & { token: string }>("POST", "/api/tokens", { name, expires_days }),
  revokeApiToken: (id: string) => req<{ ok: boolean }>("DELETE", `/api/tokens/${id}`),
  deleteMap: (id: string) => req<void>("DELETE", `/api/maps/${id}`),
  restartBackend: () => req<{ message: string }>("POST", "/api/admin/restart"),

  mapSources: () => req<MapSource[]>("GET", "/api/map-sources"),
  createMapSource: (url: string, name = "", token = "") =>
    req<MapSource>("POST", "/api/map-sources", { url, name, token: token || null }),
  deleteMapSource: (id: string) => req<void>("DELETE", `/api/map-sources/${id}`),
  mapSourceFiles: (id: string, all = false) =>
    req<{ name: string; size: number; download_url: string; path: string }[]>(
      "GET",
      `/api/map-sources/${id}/files${all ? "?all=true" : ""}`,
    ),
  importFromSource: (id: string, name: string, source_id: string, file: string) =>
    req<MapItem>("POST", "/api/maps/import-from-source", { id, name, source_id, file }),
  importCatalogFromSource: (sourceId: string, path: string, target: string) =>
    req<{ ok: boolean; target: string; bytes: number }>(
      "POST",
      `/api/map-sources/${sourceId}/import-catalog`,
      { path, target },
    ),

  catalogStatus: () => req<Record<string, boolean>>("GET", "/api/catalog"),
  uploadCatalog: async (name: string, file: File) => {
    const isXlsx = /\.xlsx$/i.test(file.name);
    const r = await fetch(`/api/admin/catalog/${name}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": isXlsx
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "application/json",
      },
      body: isXlsx ? file : await file.text(),
    });
    if (!r.ok) {
      const body = await r.text().catch(() => "");
      let detail = body;
      try {
        detail = JSON.parse(body).detail ?? body;
      } catch {
        /* nicht-JSON (z.B. nginx-Fehlerseite) */
      }
      if (r.status === 413 || /request entity too large/i.test(body)) {
        detail = t("err.proxyTooLarge");
      }
      throw new ApiError(r.status, detail || `HTTP ${r.status}`);
    }
    return r.json();
  },
  deleteCatalog: (name: string) => req<void>("DELETE", `/api/admin/catalog/${name}`),

  exportMyData: async (): Promise<{ blob: Blob; filename: string }> => {
    const r = await fetch("/auth/me/export", { method: "GET", credentials: "include" });
    if (!r.ok) throw new ApiError(r.status, r.statusText);
    const cd = r.headers.get("content-disposition") || "";
    const m = /filename="?([^"]+)"?/.exec(cd);
    return { blob: await r.blob(), filename: m ? m[1] : "sidc-daten.zip" };
  },
  deleteMyAccount: () => req<{ ok: boolean }>("DELETE", "/auth/me"),

  legal: (page: "imprint" | "privacy") => req<{ content: string | null }>("GET", `/api/legal/${page}`),
  uploadLegal: async (page: "imprint" | "privacy", file: File) => {
    const r = await fetch(`/api/admin/legal/${page}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: await file.text(),
    });
    if (!r.ok) {
      const body = await r.text().catch(() => "");
      let detail = body;
      try {
        detail = JSON.parse(body).detail ?? body;
      } catch {
        /* nicht-JSON */
      }
      throw new ApiError(r.status, detail || `HTTP ${r.status}`);
    }
    return r.json();
  },
  deleteLegal: (page: "imprint" | "privacy") => req<void>("DELETE", `/api/admin/legal/${page}`),

  favorites: () => req<Favorite[]>("GET", "/api/favorites"),
  addFavorite: (f: Omit<Favorite, "id">) => req<Favorite>("POST", "/api/favorites", f),
  deleteFavorite: (id: string) => req<void>("DELETE", `/api/favorites/${id}`),

  adminUsers: () => req<AdminUser[]>("GET", "/api/admin/users"),
  createUser: (b: { username: string; password: string; display_name?: string; roles: Role[]; can_create_plans: boolean }) =>
    req<AdminUser>("POST", "/api/admin/users", b),
  patchUser: (id: string, b: Partial<{ roles: Role[]; can_create_plans: boolean; is_active: boolean; password: string; display_name: string }>) =>
    req<AdminUser>("PATCH", `/api/admin/users/${id}`, b),
  deleteUser: (id: string) => req<void>("DELETE", `/api/admin/users/${id}`),
  adminOidcLink: (id: string) =>
    req<{ code: string; path: string; expires_at: string }>("POST", `/api/admin/users/${id}/oidc-link`),
  adminGroups: () => req<AdminGroup[]>("GET", "/api/admin/groups"),
  createGroup: (name: string) => req<AdminGroup>("POST", "/api/admin/groups", { name }),
  patchGroup: (id: string, name: string) => req<AdminGroup>("PATCH", `/api/admin/groups/${id}`, { name }),

  orbats: () => req<Orbat[]>("GET", "/api/orbats"),
  createOrbat: (b: { name: string; affiliation: string; notes?: string }) =>
    req<Orbat>("POST", "/api/orbats", b),
  orbat: (id: string) => req<Orbat>("GET", `/api/orbats/${id}`),
  patchOrbat: (id: string, b: Partial<{ name: string; affiliation: string; notes: string }>) =>
    req<Orbat>("PATCH", `/api/orbats/${id}`, b),
  deleteOrbat: (id: string) => req<void>("DELETE", `/api/orbats/${id}`),
  exportOrbat: (id: string) => req<Record<string, unknown>>("GET", `/api/orbats/${id}/export`),
  importOrbat: (file: unknown) => req<Orbat>("POST", "/api/orbats/import", file),
  createNode: (oid: string, b: Partial<OrbatNode> & { parent_id?: string | null }) =>
    req<OrbatNode>("POST", `/api/orbats/${oid}/nodes`, b),
  patchNode: (oid: string, nid: string, b: Partial<OrbatNode>) =>
    req<OrbatNode>("PATCH", `/api/orbats/${oid}/nodes/${nid}`, b),
  deleteNode: (oid: string, nid: string) => req<void>("DELETE", `/api/orbats/${oid}/nodes/${nid}`),
  cloneNode: (oid: string, nid: string) => req<OrbatNode>("POST", `/api/orbats/${oid}/nodes/${nid}/clone`),
  orbatAcl: (id: string) =>
    req<{ entries: any[]; candidates: AclCandidate[] }>("GET", `/api/orbats/${id}/acl`),
  putOrbatAcl: (id: string, entries: any[]) => req<any>("PUT", `/api/orbats/${id}/acl`, entries),
  // player: die Ansicht „Spieler“ zeigt nur die freigegebene Stärke
  planOrbats: (planId: string, player = false) =>
    req<Orbat[]>("GET", `/plans/${planId}/orbats${player ? "?view=player" : ""}`),
  addPlanOrbat: (planId: string, orbat_id: string) =>
    req<void>("POST", `/plans/${planId}/orbats`, { orbat_id }),
  removePlanOrbat: (planId: string, orbatId: string) =>
    req<void>("DELETE", `/plans/${planId}/orbats/${orbatId}`),
  setGroupMembers: (id: string, userIds: string[]) => req<AdminGroup>("PUT", `/api/admin/groups/${id}/members`, userIds),
  deleteGroup: (id: string) => req<void>("DELETE", `/api/admin/groups/${id}`),
  adminAudit: (q: { limit?: number; offset?: number; action?: string; user?: string }) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
    return req<{ items: AuditRow[]; offset: number; limit: number }>("GET", `/api/admin/audit?${p}`);
  },

  plans: () => req<PlanItem[]>("GET", "/plans"),
  plansInProjects: () => req<ProjectPlanItem[]>("GET", "/plans/in-projects"),
  createPlan: (name: string, map_id: string, folder_id: string | null = null, released: Release[] = [], project_id?: string) =>
    req<PlanItem>("POST", "/plans", { name, map_id, folder_id, released, project_id }),
  setRelease: (planId: string, released: Release[]) => req<PlanItem>("PUT", `/plans/${planId}/release`, { released }),
  archivedPlans: () => req<PlanItem[]>("GET", "/plans?archived=true"),
  archiveInfo: (planId: string) => req<ArchiveInfo>("GET", `/plans/${planId}/archive`),
  archivePlan: (planId: string) => req<PlanItem>("POST", `/plans/${planId}/archive`),
  unarchivePlan: (planId: string, relink: boolean) => req<PlanItem>("POST", `/plans/${planId}/unarchive`, { relink }),
  startPlan: (planId: string, at: string) => req<Phase[]>("POST", `/plans/${planId}/start`, { at }),
  home: () => req<HomeData>("GET", "/home"),
  myLinks: () => req<ShareLink[]>("GET", "/shares/mine"),
  revokeMyLink: (token: string) => req<{ ok: boolean }>("DELETE", `/shares/${token}`),
  briefings: (planId: string) => req<{ kind: BriefingKind; can_write: boolean }[]>("GET", `/plans/${planId}/briefings`),
  briefing: (planId: string, kind: BriefingKind, lang: string) => req<BriefingDoc>("GET", `/plans/${planId}/briefings/${kind}?lang=${lang}`),
  saveBriefing: (planId: string, kind: BriefingKind, blocks: BriefingBlock[], expected_updated_at?: string | null) =>
    req<BriefingDoc>("PUT", `/plans/${planId}/briefings/${kind}`, { blocks, ...(expected_updated_at === undefined ? {} : { expected_updated_at }) }),
  resetBriefing: (planId: string, kind: BriefingKind, lang: string) =>
    req<BriefingDoc>("DELETE", `/plans/${planId}/briefings/${kind}?lang=${lang}`),
  briefingTemplates: (planId: string, kind: BriefingKind) =>
    req<BriefingTemplate[]>("GET", `/plans/${planId}/briefings/${kind}/templates`),
  saveBriefingTemplate: (planId: string, kind: BriefingKind, name: string, blocks: BriefingBlock[], replace = false) =>
    req<BriefingTemplate>("POST", `/plans/${planId}/briefings/${kind}/templates?replace=${replace}`, { name, blocks }),
  deleteBriefingTemplate: (planId: string, kind: BriefingKind, id: string) =>
    req<{ ok: boolean }>("DELETE", `/plans/${planId}/briefings/${kind}/templates/${id}`),
  snapshot: (planId: string) => req<any>("GET", `/plans/${planId}/snapshot`),
  renamePlan: (planId: string, name: string) => req<PlanItem>("PATCH", `/plans/${planId}`, { name }),
  deletePlan: (planId: string) => req<void>("DELETE", `/plans/${planId}`),
  uploadThumbnail: async (planId: string, png: Blob) => {
    const res = await fetch(`/plans/${planId}/thumbnail`, {
      method: "PUT",
      credentials: "include",
      headers: { "content-type": "image/png" },
      body: png,
    });
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
    return res;
  },
  uploadPlanImage: async (
    planId: string,
    file: File,
    o: { phase_id?: string | null; caption?: string; w?: number; h?: number } = {},
  ): Promise<PlanImage> => {
    const q = new URLSearchParams();
    if (o.phase_id) q.set("phase_id", o.phase_id);
    if (o.caption) q.set("caption", o.caption);
    if (o.w) q.set("w", String(o.w));
    if (o.h) q.set("h", String(o.h));
    const r = await fetch(pubMode.token ? `/public/plans/${pubMode.token}/images?${q}` : `/plans/${planId}/images?${q}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": file.type, "x-filename": encodeURIComponent(file.name), ...(pubMode.token ? { "x-guest-name": encodeURIComponent(pubMode.name) } : {}) },
      body: file,
    });
    if (!r.ok) throw new ApiError(r.status, (await r.json().catch(() => ({}))).detail || r.statusText);
    return r.json();
  },
  planImages: (planId: string) => req<PlanImage[]>("GET", `/plans/${planId}/images`),
  planImageUrl: (planId: string, id: string) =>
    pubMode.token ? `/public/plans/${pubMode.token}/images/${id}/raw` : `/plans/${planId}/images/${id}/raw`,
  publicImageUrl: (token: string, id: string) => `/public/plans/${token}/images/${id}/raw`,
  trash: () => req<PlanItem[]>("GET", "/plans/trash"),
  undeletePlan: (planId: string) => req<PlanItem>("POST", `/plans/${planId}/undelete`),
  purgePlan: (planId: string) => req<void>("DELETE", `/plans/${planId}/purge`),
  planLayers: (planId: string) => req<PlanLayer[]>("GET", `/plans/${planId}/layers`),
  createLayer: (planId: string, name: string) => req<PlanLayer>("POST", `/plans/${planId}/layers`, { name }),
  deleteLayer: (planId: string, layerId: string) => req<void>("DELETE", `/plans/${planId}/layers/${layerId}`),
  planPhases: (planId: string) => req<Phase[]>("GET", `/plans/${planId}/phases`),
  createPhase: (planId: string, body: { name?: string; plane: Layer; start_at?: string; end_at?: string }) =>
    req<NewPhase>("POST", `/plans/${planId}/phases`, body),
  patchPhase: (planId: string, phaseId: string, body: { name?: string; notes?: string; expected_notes?: string; start_at?: string; end_at?: string }) =>
    req<Phase>("PATCH", `/plans/${planId}/phases/${phaseId}`, body),
  phaseTrash: (planId: string) => req<TrashedPhase[]>("GET", `/plans/${planId}/phases-trash`),
  restorePhase: (planId: string, phaseId: string) => req<Phase>("POST", `/plans/${planId}/phases/${phaseId}/restore`),
  purgePhase: (planId: string, phaseId: string) => req<{ ok: boolean }>("DELETE", `/plans/${planId}/phases/${phaseId}/purge`),
  inherited: (planId: string) => req<InheritLinkRow[]>("GET", `/plans/${planId}/inherit`),
  inheritOutgoing: (planId: string) => req<InheritOutgoing>("GET", `/plans/${planId}/inherit/outgoing`),
  addInherit: (planId: string, phase_ids: string[]) => req<InheritLinkRow[]>("POST", `/plans/${planId}/inherit`, { phase_ids }),
  removeInherit: (planId: string, linkId: string) => req<{ ok: boolean }>("DELETE", `/plans/${planId}/inherit/${linkId}`),
  inheritAffected: (planId: string, phaseId: string) =>
    req<{ source: string; count: number; plans: string[] }>("GET", `/plans/${planId}/inherit/affected/${phaseId}`),
  patchPlan: (planId: string, body: { name?: string; h_hour?: string | null }) =>
    req<PlanItem>("PATCH", `/plans/${planId}`, body),
  copyPhase: (planId: string, phaseId: string, body: { target_plan_id: string; target_phase_id?: string | null; new_phase_name?: string }) =>
    req<{ plan_id: string; phase_id: string; markers: number; strokes: number; annotations: number; images: number }>(
      "POST",
      `/plans/${planId}/phases/${phaseId}/copy`,
      body,
    ),
  deletePhase: (planId: string, phaseId: string) =>
    req<void>("DELETE", `/plans/${planId}/phases/${phaseId}`),
  planShares: (planId: string) => req<ShareLink[]>("GET", `/plans/${planId}/shares`),
  createShare: (planId: string, opts: ShareOpts) => req<ShareLink>("POST", `/plans/${planId}/shares`, opts),
  patchShare: (planId: string, token: string, opts: ShareOpts) =>
    req<ShareLink>("PATCH", `/plans/${planId}/shares/${token}`, opts),
  addSharePhase: (planId: string, token: string, phase_id: string) =>
    req<ShareLink>("POST", `/plans/${planId}/shares/${token}/phases`, { phase_id }),
  revokeShare: (planId: string, token: string) => req<{ ok: boolean }>("DELETE", `/plans/${planId}/shares/${token}`),
  publicSnapshot: (token: string) => req<any>("GET", `/public/plans/${token}`),
  // Platzierte Projektinhalte, mit token über einen öffentlichen Link
  placedList: (planId: string, token?: string) =>
    req<PlacedRef[]>("GET", token ? `/public/plans/${token}/content` : `/plans/${planId}/content`),
  placedItem: (planId: string, type: string, id: string, token?: string) =>
    req<PlacedItem>("GET", `${token ? `/public/plans/${token}` : `/plans/${planId}`}/content/${type}/${encodeURIComponent(id)}`),
  clonePlan: (planId: string, name: string, copy_release: boolean, folder_id: string | null = null, copy_briefings = true) =>
    req<PlanItem>("POST", `/plans/${planId}/clone`, { name, copy_release, folder_id, copy_briefings }),
  movePlan: (planId: string, folder_id: string | null) =>
    req<PlanItem>("POST", `/plans/${planId}/move`, { folder_id }),
  saveVersion: (planId: string, label: string) =>
    req<{ id: string }>("POST", `/plans/${planId}/versions`, { label }),
  planVersions: (planId: string) => req<PlanVersionRow[]>("GET", `/plans/${planId}/versions`),
  deleteVersion: (planId: string, versionId: string) =>
    req<void>("DELETE", `/plans/${planId}/versions/${versionId}`),
  restoreVersion: (planId: string, versionId: string, briefings = false) =>
    req<void>("POST", `/plans/${planId}/restore/${versionId}`, { briefings }),

  folders: () => req<PlanFolder[]>("GET", "/folders"),
  createFolder: (name: string, parent_id: string | null = null) =>
    req<PlanFolder>("POST", "/folders", { name, parent_id }),
  renameFolder: (id: string, name: string) => req<PlanFolder>("PATCH", `/folders/${id}`, { name }),
  moveFolder: (id: string, parent_id: string | null) =>
    req<PlanFolder>("PATCH", `/folders/${id}`, parent_id === null ? { move_to_root: true } : { parent_id }),
  deleteFolder: (id: string) => req<void>("DELETE", `/folders/${id}`),

  // ─── Missionsbau-Projekte ───
  projects: () => req<ProjectItem[]>("GET", "/projects"),
  createProject: (name: string, description = "", folder_id: string | null = null) =>
    req<ProjectDetail>("POST", "/projects", { name, description, folder_id }),
  projectFolderList: () => req<ProjectFolder[]>("GET", "/project-folders"),
  createProjectFolder: (name: string, parent_id: string | null = null) =>
    req<ProjectFolder>("POST", "/project-folders", { name, parent_id }),
  renameProjectFolder: (id: string, name: string) => req<ProjectFolder>("PATCH", `/project-folders/${id}`, { name }),
  moveProjectFolder: (id: string, parent_id: string | null) =>
    req<ProjectFolder>("PATCH", `/project-folders/${id}`, parent_id === null ? { move_to_root: true } : { parent_id }),
  deleteProjectFolder: (id: string) => req<void>("DELETE", `/project-folders/${id}`),
  moveProject: (id: string, folder_id: string | null) => req<ProjectDetail>("PATCH", `/projects/${id}`, { folder_id }),
  project: (id: string) => req<ProjectDetail>("GET", `/projects/${id}`),
  patchProject: (id: string, b: Partial<{ name: string; description: string; archived: boolean; folder_id: string | null }>) =>
    req<ProjectDetail>("PATCH", `/projects/${id}`, b),
  deleteProject: (id: string) => req<void>("DELETE", `/projects/${id}`),
  projectUsage: (id: string) => req<ProjectUsage>("GET", `/projects/${id}/usage`),
  projectTrash: () => req<TrashedProject[]>("GET", "/projects/trash"),
  undeleteProject: (id: string) => req<unknown>("POST", `/projects/${id}/undelete`),
  purgeProject: (id: string) => req<unknown>("DELETE", `/projects/${id}/purge`),
  /** Nutzer mit Projektzugriff – Auswahl für Aufgaben-Zuständige. */
  projectAssignees: (id: string) => req<ProjectPerson[]>("GET", `/projects/${id}/assignees`),
  projectActivity: (id: string, q: { task_id?: string; limit?: number; before?: string } = {}) => {
    const qs = new URLSearchParams();
    if (q.task_id) qs.set("task_id", q.task_id);
    if (q.limit) qs.set("limit", String(q.limit));
    if (q.before) qs.set("before", q.before);
    const s = qs.toString();
    return req<ActivityEntry[]>("GET", `/projects/${id}/activity${s ? "?" + s : ""}`);
  },
  chatConversations: () => req<ChatConversation[]>("GET", "/chat/conversations"),
  chatUnread: () => req<{ chats: number; notifications: number; total: number }>("GET", "/chat/unread"),
  chatUsers: () => req<ChatPeople>("GET", "/chat/users"),
  createChat: (b: { kind: "dm" | "group"; user_id?: string; name?: string; member_ids?: string[]; source_type?: "group" | "project" | "role"; source_id?: string }) =>
    req<ChatConversation>("POST", "/chat/conversations", b),
  chatRename: (id: string, name: string) => req<ChatConversation>("PATCH", `/chat/conversations/${id}`, { name }),
  chatMembers: (id: string) => req<{ user_id: string; label: string; is_owner: boolean }[]>("GET", `/chat/conversations/${id}/members`),
  chatPutMembers: (id: string, b: { add?: string[]; remove?: string[] }) => req<unknown>("PUT", `/chat/conversations/${id}/members`, b),
  chatLeave: (id: string) => req<void>("POST", `/chat/conversations/${id}/leave`),
  chatHide: (id: string) => req<{ ok: boolean }>("POST", `/chat/conversations/${id}/hide`),
  chatDelete: (id: string) => req<{ ok: boolean }>("DELETE", `/chat/conversations/${id}`),
  chatRead: (id: string) => req<void>("POST", `/chat/conversations/${id}/read`),
  chatMentionables: (id: string) => req<Mentionable[]>("GET", `/chat/conversations/${id}/mentionables`),
  chatMessages: (id: string, before?: string) =>
    req<ChatMessage[]>("GET", `/chat/conversations/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  postChatMessage: (id: string, text: string) => req<ChatMessage>("POST", `/chat/conversations/${id}/messages`, { text }),
  patchChatMessage: (id: string, mid: string, text: string) =>
    req<ChatMessage>("PATCH", `/chat/conversations/${id}/messages/${mid}`, { text }),
  deleteChatMessage: (id: string, mid: string) => req<void>("DELETE", `/chat/conversations/${id}/messages/${mid}`),
  chatNotifications: () => req<ChatNotification[]>("GET", "/chat/notifications"),
  chatReadNotifications: (b: { ids?: string[]; all?: boolean }) => req<void>("POST", "/chat/notifications/read", b),
  replyNotification: (id: string, text: string) => req<unknown>("POST", `/chat/notifications/${id}/reply`, { text }),
  notifyTypes: () => req<{ types: NotifyType[]; kinds: NotifyKind[] }>("GET", "/notify/types"),
  notifyChannels: () => req<NotifyChannel[]>("GET", "/notify/channels"),
  createNotifyChannel: (b: { type: string; name?: string; config: Record<string, string>; kinds: NotifyKind[] }) =>
    req<NotifyChannel>("POST", "/notify/channels", b),
  patchNotifyChannel: (id: string, b: { name?: string; config?: Record<string, string>; kinds?: NotifyKind[]; enabled?: boolean }) =>
    req<NotifyChannel>("PATCH", `/notify/channels/${id}`, b),
  deleteNotifyChannel: (id: string) => req<void>("DELETE", `/notify/channels/${id}`),
  testNotifyChannel: (id: string) => req<void>("POST", `/notify/channels/${id}/test`),
  bridgeMe: () => req<{ enabled: boolean; identities: { provider: string; external_id: string }[] }>("GET", "/bridge/me"),
  bridgeCode: (b: { kind: "user" | "conv"; conversation_id?: string }) =>
    req<{ code: string; expires_in: number }>("POST", "/bridge/code", b),
  bridgeUnlinkIdentity: (provider: string) => req<void>("DELETE", `/bridge/identities/${provider}`),
  bridgeLinks: (cid: string) =>
    req<{ id: string; provider: string; external_id: string; channel_name: string; group_name: string }[]>("GET", `/bridge/conversations/${cid}/links`),
  bridgeAdminOverview: () => req<BridgeOverview>("GET", "/bridge/admin/overview"),
  bridgeAdminLink: (b: { conversation_id: string; provider: string; external_id: string }) => req<{ id: string }>("POST", "/bridge/admin/links", b),
  bridgeAdminIdentities: () => req<Record<string, string>>("GET", "/bridge/admin/identities"),
  bridgeAdminSetIdentity: (userId: string, external_id: string) =>
    req<void>("PUT", `/bridge/admin/identities/${userId}`, { external_id }),
  bridgeAdminClearIdentity: (userId: string) => req<void>("DELETE", `/bridge/admin/identities/${userId}`),
  bridgeAdminUnlink: (id: string) => req<void>("DELETE", `/bridge/admin/links/${id}`),
  bridgeDeleteLink: (id: string) => req<void>("DELETE", `/bridge/links/${id}`),
  webpushKey: () => req<{ key: string }>("GET", "/notify/webpush/key"),
  webpushSubscribe: (b: { endpoint: string; keys: { p256dh: string; auth: string }; name?: string }) =>
    req<NotifyChannel>("POST", "/notify/webpush", b),
  chatClearNotifications: () => req<void>("DELETE", "/chat/notifications"),
  projectMentionables: (id: string) => req<Mentionable[]>("GET", `/projects/${id}/mentionables`),
  taskComments: (id: string, tid: string) => req<TaskComment[]>("GET", `/projects/${id}/tasks/${tid}/comments`),
  createTaskComment: (id: string, tid: string, text: string) =>
    req<TaskComment>("POST", `/projects/${id}/tasks/${tid}/comments`, { text }),
  patchTaskComment: (id: string, tid: string, cid: string, text: string) =>
    req<TaskComment>("PATCH", `/projects/${id}/tasks/${tid}/comments/${cid}`, { text }),
  deleteTaskComment: (id: string, tid: string, cid: string) =>
    req<void>("DELETE", `/projects/${id}/tasks/${tid}/comments/${cid}`),
  projectActivitySummary: (id: string, days = 7) =>
    req<ActivitySummaryRow[]>("GET", `/projects/${id}/activity/summary?days=${days}`),
  projectOverview: (id: string) => req<ProjectOverview>("GET", `/projects/${id}/overview`),
  projectDocs: (id: string) => req<ProjectDocNode[]>("GET", `/projects/${id}/docs`),
  createProjectDoc: (
    id: string,
    b: { parent_id?: string | null; kind: "folder" | "doc"; name: string; content?: string; doc_type?: string },
  ) => req<ProjectDoc>("POST", `/projects/${id}/docs`, b),
  projectDoc: (id: string, docId: string) => req<ProjectDoc>("GET", `/projects/${id}/docs/${docId}`),
  patchProjectDoc: (
    id: string,
    docId: string,
    b: { name?: string; content?: string; parent_id?: string | null; expected_updated_at?: string; doc_type?: string },
  ) => req<ProjectDoc>("PATCH", `/projects/${id}/docs/${docId}`, b),
  deleteProjectDoc: (id: string, docId: string) => req<void>("DELETE", `/projects/${id}/docs/${docId}`),
  projectImages: (id: string) => req<ProjectImage[]>("GET", `/projects/${id}/images`),
  patchProjectImage: (id: string, imageId: string, b: { caption?: string; note?: string }) =>
    req<ProjectImage>("PATCH", `/projects/${id}/images/${imageId}`, b),
  deleteProjectImage: (id: string, imageId: string) => req<void>("DELETE", `/projects/${id}/images/${imageId}`),
  projectNotes: (id: string) => req<ProjectNote[]>("GET", `/projects/${id}/notes`),
  createProjectNote: (id: string, b: Partial<ProjectNote>) => req<ProjectNote>("POST", `/projects/${id}/notes`, b),
  patchProjectNote: (id: string, nid: string, b: Partial<ProjectNote>) =>
    req<ProjectNote>("PATCH", `/projects/${id}/notes/${nid}`, b),
  deleteProjectNote: (id: string, nid: string) => req<void>("DELETE", `/projects/${id}/notes/${nid}`),
  noteLinks: (id: string) => req<NoteLink[]>("GET", `/projects/${id}/note-links`),
  createNoteLink: (id: string, from_id: string, to_id: string) =>
    req<NoteLink>("POST", `/projects/${id}/note-links`, { from_id, to_id }),
  deleteNoteLink: (id: string, lid: string) => req<void>("DELETE", `/projects/${id}/note-links/${lid}`),
  projectTasks: (id: string, q: { assignee?: string; status?: string } = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
    const qs = p.toString();
    return req<ProjectTask[]>("GET", `/projects/${id}/tasks${qs ? "?" + qs : ""}`);
  },
  createProjectTask: (id: string, b: Partial<ProjectTask>) => req<ProjectTask>("POST", `/projects/${id}/tasks`, b),
  patchProjectTask: (id: string, tid: string, b: Partial<ProjectTask>) =>
    req<ProjectTask>("PATCH", `/projects/${id}/tasks/${tid}`, b),
  deleteProjectTask: (id: string, tid: string) => req<void>("DELETE", `/projects/${id}/tasks/${tid}`),
  moveProjectTask: (id: string, tid: string, status: TaskStatus, ordering: number) =>
    req<ProjectTask>("POST", `/projects/${id}/tasks/${tid}/move`, { status, ordering }),
  projectPlans: (id: string) => req<PlanItem[]>("GET", `/projects/${id}/plans`),
  projectFolders: (id: string) => req<PlanFolder[]>("GET", `/folders?project_id=${id}`),
  setPlanProject: (planId: string, project_id: string | null, folder_id: string | null = null) =>
    req<PlanItem>("POST", `/plans/${planId}/project`, { project_id, folder_id }),
  createPlanIn: (name: string, map_id: string, folder_id: string | null, project_id: string) =>
    req<PlanItem>("POST", "/plans", { name, map_id, folder_id, project_id }),
  createFolderIn: (name: string, parent_id: string | null, project_id: string) =>
    req<PlanFolder>("POST", "/folders", { name, parent_id, project_id }),
  adminProjectStorage: () => req<ProjectStorageRow[]>("GET", "/api/admin/projects/storage"),
  adminMapStorage: () => req<MapStorageRow[]>("GET", "/api/admin/maps/storage"),
  adminSystemStorage: () => req<StorageFilesystem[]>("GET", "/api/admin/system/storage"),
  adminDbStorage: () => req<DbStorage>("GET", "/api/admin/db/storage"),
};
