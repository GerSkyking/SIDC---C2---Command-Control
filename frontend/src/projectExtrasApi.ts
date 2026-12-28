// Phase 2 der Missionsbau-Werkzeuge (docs/MISSIONSBAU-WERKZEUGE.md): Projektstatus, Meilensteine,
// Datei-Kommentare und Datei-Versionen. ALLE Backend-Aufrufe dafür liegen hier; weicht die Antwort in Details ab,
// genügt eine Anpassung in dieser Datei. Listen werden auch als `{items:[…]}` akzeptiert.
import { req, type TaskComment } from "./api";

const enc = encodeURIComponent;

/** Antwort als Liste lesen – auch wenn das Backend sie in `{items:[…]}` einpackt. */
function asList<T>(r: unknown): T[] {
  if (Array.isArray(r)) return r as T[];
  const items = (r as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items as T[]) : [];
}

// ─── Karten-Notizen (Annotationen aller Pläne des Projekts) ───

export interface MapNote {
  id: string;
  plan_id: string;
  plan_name: string;
  text: string;
  title?: string | null;
  world_x: number;
  world_y: number;
  updated_at?: string | null;
  updated_by_label?: string | null;
  zeus_released?: boolean; // Einzelfreigabe für Zeus
  zeus_until?: string | null;
  /** liegt auf dem Layer „Missionsbau-Notizen" (nur Missionsbau) */
  mb?: boolean;
  href: string;
}

export const projectMapNotes = async (pid: string): Promise<MapNote[]> =>
  asList<MapNote>(await req<unknown>("GET", `/projects/${enc(pid)}/map-notes`));

// ─── Projektstatus & Meilensteine ─────────────────────────────────────────

export const STAGES = ["draft", "review", "test", "release"] as const;
export type ProjectStage = (typeof STAGES)[number];
export const isStage = (v: unknown): v is ProjectStage => STAGES.includes(v as ProjectStage);

export interface Milestone {
  id: string;
  title: string;
  due_date: string | null;
  done: boolean;
  ordering?: number;
}

export const stageApi = {
  set: (pid: string, stage: ProjectStage) => req<unknown>("PATCH", `/projects/${pid}`, { stage }),
};

export const milestoneApi = {
  list: async (pid: string): Promise<Milestone[]> => asList<Milestone>(await req<unknown>("GET", `/projects/${pid}/milestones`)),
  create: (pid: string, b: { title: string; due_date: string | null }) => req<Milestone>("POST", `/projects/${pid}/milestones`, b),
  patch: (pid: string, id: string, b: Partial<Pick<Milestone, "title" | "due_date" | "done">>) =>
    req<Milestone>("PATCH", `/projects/${pid}/milestones/${enc(id)}`, b),
  remove: (pid: string, id: string) => req<void>("DELETE", `/projects/${pid}/milestones/${enc(id)}`),
};

// ─── Datei-Kommentare & -Versionen ────────────────────────────────────────

export const docCommentApi = {
  list: async (pid: string, did: string): Promise<TaskComment[]> => asList<TaskComment>(await req<unknown>("GET", `/projects/${pid}/docs/${did}/comments`)),
  create: (pid: string, did: string, text: string) => req<TaskComment>("POST", `/projects/${pid}/docs/${did}/comments`, { text }),
  patch: (pid: string, did: string, cid: string, text: string) => req<TaskComment>("PATCH", `/projects/${pid}/docs/${did}/comments/${cid}`, { text }),
  remove: (pid: string, did: string, cid: string) => req<void>("DELETE", `/projects/${pid}/docs/${did}/comments/${cid}`),
};

export interface DocVersion {
  id: string;
  name?: string;
  created_at: string;
  saved_by?: string | null;
  saved_by_label?: string | null;
  author?: string | null;
  byte_size?: number;
  /** nur im Einzelabruf */
  content?: string;
}

/** Anzeigename des Speichernden (IDs ohne Namen werden nicht gezeigt). */
export function versionAuthor(v: DocVersion): string {
  const c = v.saved_by_label || v.author || v.saved_by || "";
  return /^[0-9a-f]{32}$/i.test(c) ? "" : c;
}

export const docVersionApi = {
  list: async (pid: string, did: string): Promise<DocVersion[]> => asList<DocVersion>(await req<unknown>("GET", `/projects/${pid}/docs/${did}/versions`)),
  get: (pid: string, did: string, vid: string) => req<DocVersion>("GET", `/projects/${pid}/docs/${did}/versions/${vid}`),
  restore: (pid: string, did: string, vid: string) => req<unknown>("POST", `/projects/${pid}/docs/${did}/versions/${vid}/restore`),
};
