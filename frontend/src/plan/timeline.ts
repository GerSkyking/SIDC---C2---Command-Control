// Zeitstrahl / Phasen: Spieler- und Missionsbau-Spur, Ziehen/Dauer ändern, Ansicht (Spieler/Missionsbau/Zeus),
// Phase anlegen/löschen, H-Stunde (DTG-Feld), Deckkraft fremder Phasen und der Präsentationsmodus.
import { api } from "../api";
import { t } from "../i18n";
import { icon } from "../icons";
import { confirmDialog, promptDialog, toast, toastError } from "../notify";
import type { ActAs, PhaseT, PlanCtx, Span } from "./ctx";
import { esc0, fmtInput, parseNaive } from "./geo";
import { openPhaseEdit } from "./phaseEdit";

export function initTimeline(ctx: PlanCtx): void {
  const { map, root, planId, snap, markers, annots, images, phases, phaseListeners, sig } = ctx;
  const canEdit = ctx.canEdit && !ctx.pub; // Phasen anlegen/ändern gehört nicht zu öffentlichen Links
  const { playerPhases, builderChildren, zeusChildren, activePlayerId, isNotesPhase, hk, canEditPlane, canEditPhase } = ctx.model;
  const dtgInput = root.querySelector<HTMLInputElement>("#dtg")!;
  dtgInput.title = t("phase.hHour");
  {
    const raw = snap.plan.h_hour as string | null | undefined;
    if (raw) dtgInput.value = fmtInput(parseNaive(raw));
  }
  dtgInput.addEventListener("change", () => {
    opStart = dtgInput.value ? new Date(dtgInput.value) : defaultHHour();
    void api.patchPlan(planId, { h_hour: dtgInput.value ? opStart.toISOString() : null }).catch((e) => toastError(e));
    renderTimeline();
    ctx.ui.repaintNotesTimes();
  });
  // ── Zeitstrahl / Phasen ───────────────────────────────────────────────
  const timelineEl = root.querySelector<HTMLDivElement>("#timeline")!;
  let foreignPhaseHintTimer = 0;
  sig.addEventListener("abort", () => window.clearTimeout(foreignPhaseHintTimer));
  let lastPhaseClick: { id: string; time: number; x: number; y: number } | undefined;
  timelineEl.addEventListener("mousedown", (event) => {
    if (!(event.target as Element).closest(".tl-bar") ||
        (event.target as Element).closest(".tl-edge, .tl-del, .tl-editbtn")) lastPhaseClick = undefined;
  }, { capture: true });

  const DUR = 60; // Standard-Dauer je Phase (min)
  const defaultHHour = (): Date => {
    const raw = snap.plan.h_hour as string | null | undefined;
    if (raw) return parseNaive(raw);
    // Ohne H-Zeit: frühester expliziter Phasenbeginn (alte Missionen), sonst heute 08:00.
    const starts = phases.filter((p) => p.start_at).map((p) => parseNaive(p.start_at as string).getTime());
    if (starts.length) return new Date(Math.min(...starts));
    const d = new Date();
    d.setHours(8, 0, 0, 0);
    return d;
  };
  let opStart = defaultHHour();

  let tlPxPerMin = Number(localStorage.getItem(`sidc_tl_zoom_${planId}`)) || 3.5;
  if (!Number.isFinite(tlPxPerMin) || tlPxPerMin <= 0) tlPxPerMin = 3.5;
  let timelineStart = 0;
  const setZoom = (v: number, anchorTime?: number, anchorPx?: number) => {
    tlPxPerMin = Math.max(0.015, Math.min(24, v));
    try {
      localStorage.setItem(`sidc_tl_zoom_${planId}`, String(tlPxPerMin));
    } catch {
      /* ignore */
    }
    renderTimeline();
    const sc = timelineEl.querySelector<HTMLElement>(".tl-scroll");
    if (sc && anchorTime != null && anchorPx != null) {
      sc.scrollLeft = ((anchorTime - timelineStart) / 60000) * tlPxPerMin - anchorPx;
    }
  };

  const computeSpans = (): Map<string, Span> => {
    const out = new Map<string, Span>();
    const H = opStart.getTime();
    const mk = (p: PhaseT, fallbackStart: number): Span => {
      let s: number;
      let e: number;
      if (p.start_at) {
        s = parseNaive(p.start_at).getTime();
        e = p.end_at ? parseNaive(p.end_at).getTime() : s + DUR * 60000;
      } else {
        s = fallbackStart;
        e = p.end_at ? parseNaive(p.end_at).getTime() : s + DUR * 60000;
      }
      if (!(e > s)) e = s + 15 * 60000;
      return { s, e };
    };
    const players = phases
      .filter((p) => (p.plane ?? "player") === "player")
      .sort((a, b) => a.ordering - b.ordering);
    let cursor = H;
    for (const p of players) {
      // Base der Spieler = Vorlage der Missionsbau-Base (Planung): gleiche Zeit, nicht eigenständig verschiebbar
      const tpl = p.locked ? phases.find((b) => b.plane === "builder" && b.parent_id === p.id && (b.sub_ordering ?? 0) === 0) : undefined;
      const sp = mk(tpl ?? p, cursor);
      out.set(p.id, sp);
      // Der Beginn der Base ist der Ursprung: die erste Phase danach startet dort, nicht erst nach der Base
      cursor = p.locked ? sp.s : sp.e;
    }
    const byParent = new Map<string, PhaseT[]>();
    // Missionsbau- und Zeusphasen hängen je Typ an ihrer Spielerphase (eigene Reihenfolge je Typ)
    for (const b of phases.filter((p) => p.plane === "builder" || p.plane === "zeus")) {
      const k = `${b.plane}|${b.parent_id ?? ""}`;
      (byParent.get(k) ?? byParent.set(k, []).get(k)!).push(b);
    }
    for (const [key, subs] of byParent) {
      const parent = out.get(key.slice(key.indexOf("|") + 1));
      subs.sort((a, b) => (a.sub_ordering ?? 0) - (b.sub_ordering ?? 0));
      let bc = parent ? parent.s : H;
      for (const b of subs) {
        let sp: Span;
        if (!b.start_at && !b.end_at && subs.length === 1 && parent) sp = { ...parent };
        else sp = mk(b, bc);
        out.set(b.id, sp);
        bc = sp.e;
      }
    }
    return out;
  };
  const assignRows = (ids: string[], spans: Map<string, Span>): Map<string, number> => {
    const rowEnd: number[] = [];
    const rowOf = new Map<string, number>();
    for (const id of ids.slice().sort((a, b) => spans.get(a)!.s - spans.get(b)!.s)) {
      const sp = spans.get(id)!;
      let r = rowEnd.findIndex((end) => end <= sp.s);
      if (r === -1) {
        r = rowEnd.length;
        rowEnd.push(sp.e);
      } else rowEnd[r] = sp.e;
      rowOf.set(id, r);
    }
    return rowOf;
  };
  const TICKS = [15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 20160, 40320];
  const tickMin = (): number => TICKS.find((m) => m * tlPxPerMin >= 68) ?? TICKS[TICKS.length - 1];
  const fmtTick = (d: Date, step: number): string => {
    const p = (n: number) => String(n).padStart(2, "0");
    if (step < 1440) {
      const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
      return d.getHours() === 0 && d.getMinutes() === 0 ? `${p(d.getDate())}.${p(d.getMonth() + 1)}.` : hm;
    }
    if (step < 10080) return `${p(d.getDate())}.${p(d.getMonth() + 1)}.`;
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.`;
  };
  // Phase per Server + lokal aktualisieren, dann neu zeichnen.
  const patchPhaseTimes = (id: string, s: number | null, e: number | null): void => {
    const p = phases.find((x) => x.id === id);
    if (!p) return;
    const oldS = p.start_at;
    const oldE = p.end_at;
    p.start_at = s == null ? null : new Date(s).toISOString();
    p.end_at = e == null ? null : new Date(e).toISOString();
    void api.patchPhase(planId, id, { start_at: p.start_at, end_at: p.end_at }).catch((err) => {
      // Rollback, sonst zeigt die UI Zeiten, die der Server nie bekommen hat
      p.start_at = oldS;
      p.end_at = oldE;
      renderTimeline();
      ctx.ui.repaintNotesTimes();
      toastError(err);
    });
    renderTimeline();
    ctx.ui.repaintNotesTimes();
  };
  function applyPhase(): void {
    renderTimeline();
    void ctx.ui.refreshMarkers();
    phaseListeners.forEach((f) => f());
    updatePresentBar();
  }
  function selectPhase(id: string): void {
    if (id === ctx.currentPhaseId || !phases.some((p) => p.id === id)) return;
    ctx.currentPhaseId = id;
    applyPhase();
  }
  function selectPlayerPhase(pid: string): void {
    ctx.currentPhaseId =
      ctx.actAs === "builder" ? builderChildren(pid)[0]?.id ?? pid : ctx.actAs === "zeus" ? zeusChildren(pid)[0]?.id ?? pid : pid;
    applyPhase();
  }
  function setActAs(next: ActAs): void {
    ctx.actAs = next;
    try {
      localStorage.setItem(`sidc_actas_${planId}`, next);
    } catch {
      /* ignore */
    }
    const pid = activePlayerId();
    // Ziel: Phase der neuen Ebene, die ich bearbeiten kann (nicht die gesperrte Base); gibt es keine, die Base bzw. die Elternphase
    const cands = next === "builder" ? builderChildren(pid) : next === "zeus" ? zeusChildren(pid) : [phases.find((p) => p.id === pid)!].filter(Boolean);
    const wr = (p: { locked?: boolean; plane?: string }) => !p.locked && canEditPlane((p.plane ?? "player") as "player" | "builder" | "zeus");
    const anyWritable = phases.find((p) => (p.plane ?? "player") === next && !isNotesPhase(p) && wr(p));
    ctx.currentPhaseId = cands.find(wr)?.id ?? (next === "player" || !cands.length ? anyWritable?.id : undefined) ?? cands[0]?.id ?? pid;
    applyPhase();
  }

  // ── Präsentationsmodus (Vollbild, nur Karte + Phasen-Umschalter) ──────
  let presentBar: HTMLElement | null = null;
  function updatePresentBar(): void {
    if (!presentBar) return;
    const list = playerPhases();
    const idx = list.findIndex((p) => p.id === activePlayerId());
    presentBar.querySelector(".pb-name")!.textContent =
      `${list[idx]?.name ?? "—"}  (${idx + 1}/${list.length})`;
  }
  function stepPhase(dir: number): void {
    const list = playerPhases();
    const idx = list.findIndex((p) => p.id === activePlayerId());
    const next = list[(idx + dir + list.length) % list.length];
    if (next) selectPlayerPhase(next.id);
  }
  function exitPresent(): void {
    root.classList.remove("presenting");
    presentBar?.remove();
    presentBar = null;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    document.removeEventListener("keydown", onPresentKey);
    map.resize();
  }
  const onPresentKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") exitPresent();
    else if (e.key === "ArrowRight" || e.key === "PageDown") stepPhase(1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") stepPhase(-1);
  };
  // Plan verlassen, ohne den Präsentationsmodus zu beenden → Vollbild/Leiste aufräumen
  sig.addEventListener("abort", () => {
    if (presentBar) exitPresent();
  });
  function startPresent(): void {
    root.classList.add("presenting");
    presentBar = document.createElement("div");
    presentBar.className = "present-bar";
    presentBar.innerHTML =
      `<button class="icon-btn" data-pb="prev" title="${t("common.prev")}">${icon("back")}</button>` +
      `<span class="pb-name"></span>` +
      `<button class="icon-btn" data-pb="next" title="${t("common.next")}">${icon("chevron")}</button>` +
      `<button class="icon-btn" data-pb="exit" title="${t("present.exit")}">${icon("x")}</button>`;
    root.appendChild(presentBar);
    presentBar.querySelector('[data-pb="prev"]')!.addEventListener("click", () => stepPhase(-1));
    presentBar.querySelector('[data-pb="next"]')!.addEventListener("click", () => stepPhase(1));
    presentBar.querySelector('[data-pb="exit"]')!.addEventListener("click", exitPresent);
    document.addEventListener("keydown", onPresentKey, { signal: sig });
    document.documentElement.requestFullscreen?.().catch(() => {});
    updatePresentBar();
    setTimeout(() => map.resize(), 60);
  }

  function addLocalPhase(p: PhaseT): void {
    phases.push({ ...p, notes: p.notes ?? "", plane: p.plane ?? "player" });
    phases.sort((a, b) => a.ordering - b.ordering || (a.sub_ordering ?? 0) - (b.sub_ordering ?? 0));
  }

  // Neue Spieler-Phase (Top-Level) anlegen — von Zeitstrahl-Leiste, Spieler-Lane-"+"
  // und Notiz-Fenster gemeinsam genutzt.
  async function addPlayerPhase(): Promise<void> {
    const name = await promptDialog(t("phase.namePrompt"), { value: `Phase ${playerPhases().length}` });
    if (!name) return;
    const p = await api.createPhase(planId, name);
    addLocalPhase(p as PhaseT);
    if (ctx.can.viewBuilder) {
      // die server-seitig gepaarte Builder-Phase nachladen
      for (const ph of await api.planPhases(planId))
        if (!phases.some((x) => x.id === ph.id)) addLocalPhase(ph as PhaseT);
    }
    selectPlayerPhase(p.id);
  }

  // Neue Missionsbau-Zwischenphase unter parentId — von Zeitstrahl-Leiste (Builder-
  // Lane-"+") und Notiz-Fenster gemeinsam genutzt.
  async function addSubPhase(parentId: string): Promise<void> {
    if (!parentId) return;
    const name = await promptDialog(t("mb.subPhaseName"), {
      value: `${playerPhases().findIndex((p) => p.id === parentId) + 1}.${builderChildren(parentId).length}`,
    });
    if (!name) return;
    const p = await api.createPhase(planId, name, { plane: "builder", parent_id: parentId });
    addLocalPhase(p as PhaseT);
    selectPhase(p.id);
  }

  // Neue Zeusphase unter parentId (Spielerphase) — nur mit zeus_phase.edit (Server prüft)
  async function addZeusPhase(parentId: string): Promise<void> {
    if (!parentId) return;
    const name = await promptDialog(t("zeus.phaseName"), { value: `Z${zeusChildren(parentId).length + 1}` });
    if (!name) return;
    const p = await api.createPhase(planId, name, { plane: "zeus", parent_id: parentId });
    addLocalPhase(p as PhaseT);
    selectPhase(p.id);
  }

  let tlFirstPaint = true;
  let tlKeepScroll = -1;
  function removePhaseLocal(delId: string): void {
    const gone = new Set([delId, ...phases.filter((p) => p.parent_id === delId).map((p) => p.id)]);
    for (let i = phases.length - 1; i >= 0; i--) if (gone.has(phases[i].id)) phases.splice(i, 1);
    for (const m of markers.values()) if (m.phase_id && gone.has(m.phase_id)) m.phase_id = null;
    for (const a of annots.values()) if (a.phase_id && gone.has(a.phase_id)) a.phase_id = null;
    for (const i of images.values()) if (i.phase_id && gone.has(i.phase_id)) i.phase_id = null;
    if (gone.has(ctx.currentPhaseId)) ctx.currentPhaseId = playerPhases()[0]?.id ?? "";
    applyPhase();
    ctx.ui.renderAnnots();
    ctx.ui.renderMapImages();
    ctx.ui.refreshImageRail();
  }
  function centerActivePhase(sc: HTMLElement): void {
    const active = sc.querySelector<HTMLElement>(".tl-bar.active");
    if (sc.clientWidth && active) {
      sc.scrollLeft = active.offsetLeft + (active.offsetWidth - sc.clientWidth) / 2;
    }
  }
  function renderTimeline(): void {
    const apid = activePlayerId();
    const prevScroll = timelineEl.querySelector<HTMLElement>(".tl-scroll")?.scrollLeft ?? -1;
    const spans = computeSpans();
    const step = tickMin();
    const stepMs = step * 60000;
    // Zeitbereich (Domäne)
    // Rand für das Zentrieren der ersten und letzten Phase, auch bei weitem Zoom.
    let dom0 = Infinity;
    let dom1 = -Infinity;
    for (const sp of spans.values()) {
      dom0 = Math.min(dom0, sp.s);
      dom1 = Math.max(dom1, sp.e);
    }
    if (!Number.isFinite(dom0)) {
      dom0 = opStart.getTime();
      dom1 = dom0 + 4 * 3600e3;
    }
    const first = dom0;
    const availW = Math.floor(timelineEl.clientWidth || window.innerWidth - 24);
    const padding = Math.max(12 * 3600e3, (availW / 2 / tlPxPerMin) * 60000);
    dom0 -= padding;
    dom1 += padding;
    timelineStart = dom0;
    const xOf = (t: number) => ((t - dom0) / 60000) * tlPxPerMin;
    const W = Math.max(200, xOf(dom1));

    const playersAll = phases.filter((p) => (p.plane ?? "player") === "player").map((p) => p.id);
    // Die Base der Spieler zeigt nur die M-Planungs-Spur (gleiche Zeit/gleicher Inhalt) – in der Spieler-Spur wäre sie doppelt
    const players = playersAll.filter((id) => !phases.find((x) => x.id === id)?.locked);
    // Missionsbau-Notizen sind ein Layer, keine Phase: nicht im Zeitstrahl
    // Untere Spur: Missionsbauphasen (Ansicht Missionsbau/Spieler) bzw. Zeusphasen (Ansicht Zeus)
    const lowerPlane: "builder" | "zeus" = ctx.actAs === "zeus" ? "zeus" : "builder";
    const builders = phases
      .filter((p) => p.plane === lowerPlane && !isNotesPhase(p))
      .map((p) => p.id);
    const rowP = assignRows(players, spans);
    // Spuren: Spieler, Missionsbau, Zeus (Zeus unter Missionsbau, damit die Zuordnung sichtbar bleibt)
    const builderIds = phases.filter((p) => p.plane === "builder" && !isNotesPhase(p)).map((p) => p.id);
    const zeusIds = phases.filter((p) => p.plane === "zeus").map((p) => p.id);
    const rowB = assignRows(builderIds, spans);
    const rowZ = assignRows(zeusIds, spans);
    const maxRow = (m: Map<string, number>) => Math.max(0, ...[...m.values()].map((r) => r + 1));
    // Mindesthöhe = Höhe mit einer Balkenreihe, damit eine leere Spur (z. B. Zeus ohne freigegebene Phasen) nicht springt
    const laneH = (n: number) => Math.max(32, n * 26 + 6);

    const ticks: string[] = [];
    const gridLines: string[] = [];
    for (let t = Math.ceil(dom0 / stepMs) * stepMs; t <= dom1; t += stepMs) {
      ticks.push(
        `<div class="tl-tick" style="left:${xOf(t)}px"><span>${fmtTick(new Date(t), step)}</span></div>`,
      );
      gridLines.push(`<div class="tl-gridline" style="left:${xOf(t)}px"></div>`);
    }
    const bar = (id: string, plane: "player" | "builder" | "zeus", row: number): string => {
      const editable = canEdit && canEditPhase(plane) && !ctx.model.isPlayerBase(id);
      const sp = spans.get(id)!;
      const p = phases.find((x) => x.id === id)!;
      const explicit = !!(p.start_at || p.end_at);
      const fixedRole = isNotesPhase(p);
      // Nur Anzeige: Phase einer Ebene, die ich nicht bearbeiten darf; Deckkraft folgt dem Regler „M-Planung“
      const zeusSeesPlayer = !fixedRole && plane === "player" && ctx.actAs === "zeus"; // Zeus-Ansicht: Spielerphasen als gedimmte Anzeige
      const viewOnly = !fixedRole && ((plane !== "player" && !ctx.model.canEditPlane(plane)) || (zeusSeesPlayer && !ctx.model.canEditPlane("player"))); // sonst wählbar (auch lesend)
      const left = xOf(sp.s);
      const w = Math.max(26, xOf(sp.e) - left);
      const dur = Math.round((sp.e - sp.s) / 60000);
      const durTxt = dur >= 1440 ? `${(dur / 1440).toFixed(1)} d` : dur >= 60 ? `${(dur / 60).toFixed(dur % 60 ? 1 : 0)} h` : `${dur} min`;
      return (
        `<div class="tl-bar ${viewOnly ? "tl-viewonly" : id === ctx.currentPhaseId || (p.plane === "builder" && p.locked && p.parent_id === ctx.currentPhaseId) ? "active" : ""} ${explicit ? "" : "tl-auto"} ${fixedRole ? "tl-notes" : ""} ${ctx.model.phaseOpacitySource(id) === "outOpacity" ? "tl-foreign" : ""} ${viewOnly || (plane === "builder" && ctx.actAs !== "builder" && !fixedRole) ? "tl-cross" : ""} ${zeusSeesPlayer ? "tl-zp" : ""}" ` +
        `data-pick="${id}" data-plane="${plane}" style="left:${left}px;width:${w}px;top:${row * 26}px" ` +
        `title="${esc0(p.name)} · ${fixedRole ? t("notes.layerHint") : durTxt}
${t("tip.tl.bar")}${editable && !fixedRole ? " · " + t("tip.tl.barDrag") : ""}">` +
        (editable && !fixedRole ? `<span class="tl-edge tl-edge-l" data-edge="l" data-id="${id}" title="${t("tip.tl.edgeL")}"></span>` : "") +
        (p.locked ? `<span class="tl-lock" title="${t("phase.lockedHint")}">${icon("lock", 10)}</span>` : "") +
        `<span class="tl-bar-name">${fixedRole ? "⚑ " : ""}${esc0(p.name)}</span>` +
        (editable && !fixedRole
          ? `<button type="button" class="tl-editbtn" data-edit="${id}" title="${t("phase.editTitle")}" aria-label="${t("phase.editTitle")}">${icon("edit", 13)}</button>`
          : "") +
        (editable && !fixedRole
          ? (p.locked
              ? ""
              : `<button type="button" class="tl-del" data-del="${id}" title="${t("common.delete")}" aria-label="${t("common.delete")}">${icon("x", 13)}</button>`) +
            `<span class="tl-edge tl-edge-r" data-edge="r" data-id="${id}" title="${t("tip.tl.edgeR")}"></span>`
          : "") +
        `</div>`
      );
    };

    // Phasen-Auswahl im Start-Band, auf dem Handy statt des Zeitstrahls.
    // Nur die Phasen der gewählten Ebene: Spieler = obere Spur, Missionsbau = untere Spur, Zeus = beides (freigegeben).
    // Die Ebene wählt die Spur, die Auswahl den Abschnitt darin. Die aktuelle Phase bleibt immer wählbar.
    const laneIds = ctx.actAs === "player" ? playersAll : builders;
    const selIds = laneIds.includes(ctx.currentPhaseId) || !phases.some((x) => x.id === ctx.currentPhaseId) ? laneIds : [ctx.currentPhaseId, ...laneIds];
    const phaseSel =
      `<select class="tl-phasesel" title="${t("phase.heading")}" aria-label="${t("phase.heading")}">` +
      selIds
        .map((id) => {
          const p = phases.find((x) => x.id === id)!;
          const flag = "";
          return `<option value="${id}" ${id === ctx.currentPhaseId ? "selected" : ""}>${flag}${esc0(p.name)}</option>`;
        })
        .join("") +
      `</select>`;
    // Wer nur Zeusphasen bearbeitet, braucht keine Ebenenauswahl (es gibt nur Zeus)
    const planeSeg =
      (ctx.can.viewBuilder || ctx.can.viewZeus) && (ctx.can.editPlayer || ctx.can.editBuilder)
        ? `<span class="segmented mb-actas" role="group" aria-label="${t("mb.actAs")}">` +
          `<button class="seg-btn ${ctx.actAs === "player" ? "active" : ""}" data-as="player" title="${t("tip.actAs.player")}">${t("mb.player")}</button>` +
          (ctx.can.viewBuilder ? `<button class="seg-btn ${ctx.actAs === "builder" ? "active" : ""}" data-as="builder" title="${t("tip.actAs.builder")}">${t("mb.builder")}</button>` : "") +
          (ctx.can.viewZeus ? `<button class="seg-btn ${ctx.actAs === "zeus" ? "active" : ""}" data-as="zeus" title="${t("tip.actAs.zeus")}">${t("mb.zeus")}</button>` : "") +
          `</span>`
        : "";
    const rbBig = (id: string, ic: string, label: string, title: string) =>
      `<button type="button" class="rb-big" id="${id}" title="${title}">${icon(ic, 22)}<span>${label}</span></button>`;
    const slot = (id: string, html: string) => {
      const el = root.querySelector<HTMLElement>(`#${id}`);
      if (el) el.innerHTML = html;
      return el;
    };
    const planeSlot = slot("rb-plane", planeSeg);
    planeSlot?.closest<HTMLElement>(".rb-grp")?.toggleAttribute("hidden", !planeSeg);
    // Ein einheitlicher „Phase“-Button: legt eine Phase der aktiven Ansicht an (Spieler, sonst Missionsbau/Zeus unter der gewählten Spielerphase)
    const playerOk = canEdit && ctx.can.createPlayerPhase;
    const lowerOk = canEdit && canEditPlane(lowerPlane) && (lowerPlane === "zeus" ? ctx.can.viewZeus : ctx.can.viewBuilder) && !!apid;
    const addTarget: "player" | "lower" | null =
      ctx.actAs === "player" ? (playerOk ? "player" : lowerOk ? "lower" : null) : lowerOk ? "lower" : playerOk ? "player" : null;
    slot("rb-phases-ctl",
      `<div class="tl-mobsel">${phaseSel}</div>` +
      (addTarget
        ? rbBig("ph-add", "plus", t("rb.addPhase"), addTarget === "player" ? t("phase.add") : t(lowerPlane === "zeus" ? "tip.tl.zeusAdd" : "tip.tl.subAdd"))
        : "") +
      (canEdit && !ctx.pub && (ctx.can.editPlayer || ctx.can.editBuilder || ctx.can.editZeus) ? rbBig("ph-copy", "clone", t("rb.copyPhase"), t("phase.copyHint")) : "") +
      rbBig("ph-notes", "notes", t("rb.notes"), t("notes.open") + hk("notes")));
    slot("rb-opacity",
      `<label class="rb-slider" title="${t("phase.outOpacityHint")}"><span>${t("phase.outOpacity")}</span>` +
      `<span class="rb-slider-row"><input type="range" id="ph-op" min="0" max="100" step="5" value="${ctx.outOpacity}" aria-label="${t("phase.outOpacity")}"/><span id="ph-op-v">${ctx.outOpacity}%</span></span></label>` +
      (ctx.actAs === "zeus"
        ? [["zp-op", "zeusPlayerOpacity", "mb.zeusPlayer"], ["zb-op", "zeusBuilderOpacity", "mb.zeusBuilder"]]
            .map(([id, key, lbl]) =>
              `<label class="rb-slider" title="${t("mb.zeusOpacityHint")}"><span>${t(lbl)}</span>` +
              `<span class="rb-slider-row"><input type="range" id="${id}" min="0" max="100" step="5" value="${ctx[key as "zeusPlayerOpacity"]}" aria-label="${t(lbl)}"/><span id="${id}-v">${ctx[key as "zeusPlayerOpacity"]}%</span></span></label>`)
            .join("")
        : ctx.can.viewBuilder || ctx.can.viewZeus || builderIds.length > 0
        ? `<label class="rb-slider" title="${t("mb.crossOpacityHint")}"><span>${t("mb.crossOpacity")}</span>` +
          `<span class="rb-slider-row"><input type="range" id="cross-op" min="0" max="100" step="5" value="${ctx.crossOpacity}" aria-label="${t("mb.crossOpacity")}"/><span id="cross-op-v">${ctx.crossOpacity}%</span></span></label>`
        : ""));
    const zoomOutHint = t("tl.zoomOut");
    const zoomInHint = t("tl.zoomIn");
    const playerHeight = laneH(maxRow(rowP));
    const builderHeight = laneH(maxRow(rowB));
    const zeusHeight = laneH(maxRow(rowZ));
    // Spieler/HQ sehen hier die Base und die für sie freigegebenen Phasen (der Server liefert nur diese)
    const showBuilderLane = ctx.can.viewBuilder || builderIds.length > 0;
    const showZeusLane = ctx.can.viewZeus;
    // Beschriftungen von unten gestapelt: Zeus ganz unten, Missionsbau darüber (Spuren grenzen mit 1 px Abstand aneinander)
    const laneLabel = (layer: ActAs, position: "upper" | "lower", height: number, bottom = 0) =>
      `<span class="tl-layer-label tl-layer-${position}" data-layer="${layer}" style="height:${height}px;${position === "lower" ? `bottom:${bottom}px` : ""}" ${ctx.actAs === layer ? 'aria-current="true"' : ""}>${t("mb." + layer)}</span>`;
    timelineEl.innerHTML =
      `<div class="tl">` +
      laneLabel("player", "upper", playerHeight) +
      (showBuilderLane ? laneLabel("builder", "lower", builderHeight, showZeusLane ? zeusHeight + 1 : 0) : "") +
      (showZeusLane ? laneLabel("zeus", "lower", zeusHeight) : "") +
      `<div class="tl-scroll" tabindex="0" role="region" aria-label="${t("rb.g.timeline")}"><div class="tl-canvas" style="width:${W}px">` +
      `<div class="tl-grid" aria-hidden="true">${gridLines.join("")}</div>` +
      `<div class="tl-lane tl-player" data-layer="player" style="height:${playerHeight}px">` +
      players.map((id) => bar(id, "player", rowP.get(id) ?? 0)).join("") +
      `</div>` +
      `<div class="tl-ruler">${ticks.join("")}</div>` +
      (showBuilderLane
        ? `<div class="tl-lane tl-builder" data-layer="builder" style="height:${builderHeight}px">` +
          builderIds.map((id) => bar(id, "builder", rowB.get(id) ?? 0)).join("") +
          `</div>`
        : "") +
      (showZeusLane
        ? `<div class="tl-lane tl-builder tl-zeus" data-layer="zeus" style="height:${zeusHeight}px;margin-top:1px">` +
          zeusIds.map((id) => bar(id, "zeus", rowZ.get(id) ?? 0)).join("") +
          `</div>`
        : "") +
      `</div></div>` +
      `<div class="tl-actions"><div class="tl-zoom" role="group" aria-label="${t("rb.g.timeline")}">` +
      `<button type="button" id="tl-zout" title="${zoomOutHint}" aria-label="${zoomOutHint}">${icon("zoomOut", 14)}</button>` +
      `<button type="button" id="tl-zin" title="${zoomInHint}" aria-label="${zoomInHint}">${icon("zoomIn", 14)}</button></div>` +
      (canEdit && ctx.can.createPlayerPhase ? `<button id="player-add" class="tl-subadd" title="${t("phase.add")}" aria-label="${t("phase.add")}">+</button>` : "") +
      `</div>` +
      (canEdit && canEditPlane("builder") && showBuilderLane
        ? `<button id="sub-add" class="tl-subadd" style="bottom:${(showZeusLane ? zeusHeight + 1 : 0) + 6}px" title="${t("tip.tl.subAdd")}" aria-label="${t("tip.tl.subAdd")}">+</button>`
        : "") +
      (canEdit && canEditPlane("zeus") && showZeusLane
        ? `<button id="zeus-add" class="tl-subadd" title="${t("tip.tl.zeusAdd")}" aria-label="${t("tip.tl.zeusAdd")}" style="position:absolute;right:6px;bottom:6px;z-index:3">+</button>`
        : "") +
      `</div>`;

    root.querySelectorAll<HTMLSelectElement>(".tl-phasesel").forEach((sel) =>
      sel.addEventListener("change", (e) => selectPhase((e.target as HTMLSelectElement).value)),
    );
    const scEl = timelineEl.querySelector<HTMLElement>(".tl-scroll")!;
    if (tlFirstPaint) {
      scEl.scrollLeft = Math.max(0, xOf(first) - 48);
      centerActivePhase(scEl);
      tlFirstPaint = false;
    } else if (tlKeepScroll >= 0) {
      scEl.scrollLeft = tlKeepScroll;
    } else if (prevScroll >= 0) {
      scEl.scrollLeft = prevScroll;
    }
    tlKeepScroll = -1;

    let pan: { id: number; x: number; scrollLeft: number } | undefined;
    scEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch" || e.button !== 0 || !e.isPrimary ||
          (e.target as Element).closest(".tl-bar, button") ||
          scEl.scrollWidth <= scEl.clientWidth) return;
      pan = { id: e.pointerId, x: e.clientX, scrollLeft: scEl.scrollLeft };
      scEl.setPointerCapture(e.pointerId);
      scEl.classList.add("is-panning");
    });
    scEl.addEventListener("pointermove", (e) => {
      if (pan?.id !== e.pointerId) return;
      scEl.scrollLeft = pan.scrollLeft + pan.x - e.clientX;
    });
    scEl.addEventListener("lostpointercapture", (e) => {
      if (pan?.id !== e.pointerId) return;
      pan = undefined;
      scEl.classList.remove("is-panning");
    });

    scEl.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = scEl.getBoundingClientRect();
      const px = e.clientX - r.left + scEl.scrollLeft;
      setZoom(tlPxPerMin * (e.deltaY < 0 ? 1.18 : 1 / 1.18), timelineStart + (px / tlPxPerMin) * 60000, e.clientX - r.left);
    });
    for (const [id, factor] of [["tl-zin", 1.7], ["tl-zout", 1 / 1.7]] as const) {
      timelineEl.querySelector<HTMLButtonElement>(`#${id}`)!.addEventListener("click", (e) => {
        const keyboard = e.detail === 0;
        setZoom(tlPxPerMin * factor);
        // Lupen: aktive Phase bleibt mittig (Strg+Mausrad zoomt dagegen um die Mausposition)
        const sc = timelineEl.querySelector<HTMLElement>(".tl-scroll");
        if (sc) centerActivePhase(sc);
        if (keyboard) timelineEl.querySelector<HTMLButtonElement>(`#${id}`)?.focus();
      });
    }

    root.querySelector("#ph-notes")?.addEventListener("click", () => ctx.ui.toggleNotesWin());
    root.querySelectorAll<HTMLButtonElement>("#rb-plane [data-as]").forEach((b) =>
      b.addEventListener("click", () => setActAs(b.dataset.as as ActAs)),
    );

    // Balken: klicken = wählen, ziehen = verschieben, Kanten = Dauer ändern
    const pickPhase = (id: string): void => {
      const p = phases.find((x) => x.id === id);
      if (!p) return;
      if (p.plane === "zeus" && ctx.can.viewZeus) {
        ctx.actAs = "zeus";
        try {
          localStorage.setItem(`sidc_actas_${planId}`, ctx.actAs);
        } catch {
          /* ignore */
        }
      } else if (ctx.can.viewBuilder && (ctx.actAs !== "zeus" || p.plane === "builder")) {
        const want = p.plane === "builder" ? "builder" : "player";
        if (ctx.actAs !== want) {
          ctx.actAs = want;
          try {
            localStorage.setItem(`sidc_actas_${planId}`, ctx.actAs);
          } catch {
            /* ignore */
          }
        }
      }
      ctx.currentPhaseId = id;
      applyPhase();
    };
    // Die Phasenauswahl zeichnet die Balken neu. Den zweiten Klick daher über die Phasen-ID erkennen.
    const clickPhase = (id: string, e: MouseEvent): void => {
      // Phasen einer Ebene, die ich nicht bearbeiten darf (z. B. M-Planung als Spieler/HQ), sind nur Anzeige: nicht wählbar
      const ph = phases.find((x) => x.id === id);
      if (ph && !isNotesPhase(ph) && ph.plane && ph.plane !== "player" && !ctx.model.canEditPlane(ph.plane)) return;
      if (ph && !isNotesPhase(ph) && (ph.plane ?? "player") === "player" && ctx.actAs === "zeus" && !ctx.model.canEditPlane("player")) return;
      const previous = lastPhaseClick;
      const doubleClick = previous?.id === id && e.timeStamp - previous.time <= 500 &&
        Math.hypot(e.clientX - previous.x, e.clientY - previous.y) <= 5;
      lastPhaseClick = doubleClick ? undefined : { id, time: e.timeStamp, x: e.clientX, y: e.clientY };
      pickPhase(id);
      if (doubleClick && root.querySelector(".notes-win")?.hasAttribute("hidden")) ctx.ui.toggleNotesWin();
    };
    const snap15 = (min: number) => Math.round(min / 15) * 15;
    timelineEl.querySelectorAll<HTMLElement>(".tl-bar").forEach((el) => {
      const id = el.dataset.pick!;
      const startDrag = (ev: MouseEvent, edge: "" | "l" | "r") => {
        if (ev.button !== 0) return;
        if (!canEdit || !canEditPhase((el.dataset.plane ?? "player") as "player" | "builder" | "zeus") || ctx.model.isPlayerBase(id) || isNotesPhase(phases.find((x) => x.id === id))) {
          if (!edge) clickPhase(id, ev);
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        const sp = { ...spans.get(id)! };
        const x0 = ev.clientX;
        const origLeft = parseFloat(el.style.left) || 0;
        const origW = parseFloat(el.style.width) || 26;
        let moved = false;
        const onMove = (e: MouseEvent) => {
          const dMin = snap15((e.clientX - x0) / tlPxPerMin);
          if (Math.abs(e.clientX - x0) > 3) moved = true;
          if (edge === "l") {
            el.style.left = `${origLeft + dMin * tlPxPerMin}px`;
            el.style.width = `${Math.max(15 * tlPxPerMin, origW - dMin * tlPxPerMin)}px`;
          } else if (edge === "r") {
            el.style.width = `${Math.max(15 * tlPxPerMin, origW + dMin * tlPxPerMin)}px`;
          } else {
            el.style.left = `${origLeft + dMin * tlPxPerMin}px`;
          }
        };
        const onUp = (e: MouseEvent) => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          const dMin = snap15((e.clientX - x0) / tlPxPerMin);
          if (!moved && !edge) {
            clickPhase(id, e);
            return;
          }
          lastPhaseClick = undefined;
          tlKeepScroll = scEl.scrollLeft;
          if (edge === "l") patchPhaseTimes(id, Math.min(sp.s + dMin * 60000, sp.e - 15 * 60000), sp.e);
          else if (edge === "r") patchPhaseTimes(id, sp.s, Math.max(sp.e + dMin * 60000, sp.s + 15 * 60000));
          else patchPhaseTimes(id, sp.s + dMin * 60000, sp.e + dMin * 60000);
        };
        document.addEventListener("mousemove", onMove, { signal: sig });
        document.addEventListener("mouseup", onUp, { signal: sig });
      };
      el.querySelector('[data-edge="l"]')?.addEventListener("mousedown", (e) => startDrag(e as MouseEvent, "l"));
      el.querySelector('[data-edge="r"]')?.addEventListener("mousedown", (e) => startDrag(e as MouseEvent, "r"));
      el.addEventListener("mousedown", (e) => {
        if ((e.target as HTMLElement).closest(".tl-edge, .tl-del, .tl-editbtn")) return;
        startDrag(e, "");
      });
      el.querySelector<HTMLButtonElement>(".tl-editbtn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        openPhaseEdit(ctx, id);
      });
      el.querySelector<HTMLButtonElement>(".tl-del")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!(await confirmDialog(t("phase.confirmDelete"), { danger: true, trash: true }))) return;
        await api.deletePhase(planId, id);
        removePhaseLocal(id);
      });
    });

    root.querySelector("#ph-add")?.addEventListener("click", () =>
      void (addTarget === "lower" ? (lowerPlane === "zeus" ? addZeusPhase(apid) : addSubPhase(apid)) : addPlayerPhase()));
    root.querySelector("#ph-copy")?.addEventListener("click", () => void openCopyPhase());
    timelineEl.querySelector("#player-add")?.addEventListener("click", () => void addPlayerPhase());
    timelineEl.querySelector("#sub-add")?.addEventListener("click", () => void addSubPhase(apid));
    timelineEl.querySelector("#zeus-add")?.addEventListener("click", () => void addZeusPhase(apid));

    const bindOpacity = (id: string, key: "outOpacity" | "crossOpacity" | "zeusPlayerOpacity" | "zeusBuilderOpacity", storageKey: string) => {
      const slider = root.querySelector<HTMLInputElement>(`#${id}`);
      if (!slider) return;
      const output = root.querySelector<HTMLSpanElement>(`#${id}-v`)!;
      const sync = () => {
        const percent = `${slider.value}%`;
        slider.style.setProperty("--rb-fill", percent);
        output.textContent = percent;
        if (key === "outOpacity") timelineEl.style.setProperty("--tl-foreign-opacity", percent);
        else if (key === "zeusPlayerOpacity") timelineEl.style.setProperty("--tl-zp-pct", percent);
        else timelineEl.style.setProperty("--tl-cross-pct", percent);
      };
      sync();
      slider.addEventListener("input", () => {
        ctx[key] = slider.valueAsNumber;
        sync();
        {
          // Kurz die betroffenen Balken hervorheben: Andere Phasen → fremde Phasen, M-Planung → Balken der anderen Ebene
          const cls = key === "outOpacity" ? "tl-show-foreign" : key === "zeusPlayerOpacity" ? "tl-show-zp" : "tl-show-cross";
          timelineEl.classList.add(cls);
          window.clearTimeout(foreignPhaseHintTimer);
          foreignPhaseHintTimer = window.setTimeout(() => timelineEl.classList.remove(cls), 900);
        }
        localStorage.setItem(storageKey, slider.value);
        void ctx.ui.refreshMarkers();
        ctx.ui.renderAnnots();
      });
    };
    bindOpacity("ph-op", "outOpacity", "sidc_phaseopacity");
    bindOpacity("cross-op", "crossOpacity", "sidc_crossopacity");
    bindOpacity("zp-op", "zeusPlayerOpacity", "sidc_zeusplayeropacity");
    bindOpacity("zb-op", "zeusBuilderOpacity", "sidc_zeusbuilderopacity");
  }
  // Ende der letzten Spielerphase eines Plans (dieser Plan: wie im Zeitstrahl berechnet; anderer Plan:
  // ab der ersten festen Zeit fortgeschrieben, ohne feste Zeiten unbekannt → null)
  async function lastPlayerEnd(pid: string): Promise<number | null> {
    if (pid === planId) {
      const sp = computeSpans();
      let end: number | null = null;
      for (const p of phases) if ((p.plane ?? "player") === "player" && !p.locked) end = Math.max(end ?? -Infinity, sp.get(p.id)?.e ?? -Infinity);
      return end != null && Number.isFinite(end) ? end : null;
    }
    const list = (await api.phases(pid)) as { plane: string; ordering: number; locked?: boolean; start_at?: string | null; end_at?: string | null }[];
    let cursor: number | null = null;
    for (const p of list.filter((x) => x.plane === "player").sort((a, b) => a.ordering - b.ordering)) {
      const s: number | null = p.start_at ? parseNaive(p.start_at).getTime() : cursor;
      cursor = p.locked ? s : p.end_at ? parseNaive(p.end_at).getTime() : s != null ? s + DUR * 60000 : null;
    }
    return cursor;
  }
  // ── Inhalt der aktuellen Phase in eine Phase (dieses oder eines anderen Plans) kopieren ──
  async function openCopyPhase(): Promise<void> {
    const src = phases.find((p) => p.id === ctx.currentPhaseId);
    if (!src) return;
    let plans: { id: string; name: string; map_id: string; level: string; project_name?: string }[] = [];
    try {
      const [own, inProj] = await Promise.all([api.plans(), api.plansInProjects()]);
      plans = [...own, ...inProj];
    } catch (e) {
      toastError(e);
      return;
    }
    // Nur bearbeitbare Pläne auf derselben Karte (Positionen sind Weltkoordinaten); doppelte Einträge
    // (eigener Plan, der zugleich in einem Projekt liegt) nur einmal
    const seen = new Set<string>();
    const otherMaps = plans.filter((p) => p.map_id !== ctx.mapId && (p.level === "editor" || p.level === "owner")).length;
    plans = plans.filter((p) => {
      if (seen.has(p.id) || p.map_id !== ctx.mapId || (p.level !== "editor" && p.level !== "owner")) return false;
      seen.add(p.id);
      return true;
    });
    plans.sort((a, b) => Number(b.id === planId) - Number(a.id === planId));
    document.querySelector(".copy-phase-dlg")?.remove();
    const back = document.createElement("div");
    back.className = "edit-modal copy-phase-dlg";
    const copyName = (pid: string) => (pid === planId ? `${src.name} ${t("phase.copySuffix")}` : src.name);
    back.innerHTML = `<div class="edit-panel mk-edit ws-palette cp-dlg" role="dialog" aria-modal="true" aria-labelledby="cp-title">
      <div class="mke-head">
        <span class="mke-ic">${icon("clone", 20)}</span>
        <strong id="cp-title">${t("phase.copy")}</strong>
        <button type="button" class="icon-btn mke-x" data-x title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button>
      </div>
      <div class="mke-panes">
      <p class="mke-note">${icon("clone", 14)} ${esc0(t("phase.copyIntro").replace("{name}", src.name))}</p>
      <section class="mke-sec">
        <h3>${t("phase.copyTargetSec")}</h3>
        <div class="mke-f"><label for="cp-plan">${t("phase.copyPlan")}</label><select id="cp-plan" data-cp-plan>${plans
          .map((p) => `<option value="${p.id}" ${p.id === planId ? "selected" : ""}>${esc0(p.project_name ? p.project_name + " / " : "")}${esc0(p.name)}${p.id === planId ? " (" + t("phase.copyThisPlan") + ")" : ""}</option>`)
          .join("")}</select></div>
        <div class="mke-f"><label for="cp-phase">${t("phase.copyTarget")}</label><select id="cp-phase" data-cp-phase></select></div>
        <div class="mke-f" data-cp-namewrap><label for="cp-name">${t("phase.copyNewName")}</label><input id="cp-name" data-cp-name value="${esc0(copyName(planId))}" autocomplete="off" /></div>
        <p class="mke-hint" data-cp-hint></p>
        ${otherMaps ? `<p class="mke-hint">${t("phase.copyOtherMaps").replace("{n}", String(otherMaps))}</p>` : ""}
      </section>
      </div>
      <div class="mke-foot"><span class="grow"></span><button type="button" data-cp-cancel>${t("common.cancel")}</button><button type="button" class="primary" data-cp-go>${t("phase.copyGo")}</button></div>
    </div>`;
    document.body.appendChild(back);
    const q = <T extends HTMLElement>(s: string): T => back.querySelector<T>(s)!;
    const planSel = q<HTMLSelectElement>("[data-cp-plan]");
    const phSel = q<HTMLSelectElement>("[data-cp-phase]");
    const nameWrap = q<HTMLElement>("[data-cp-namewrap]");
    const nameIn = q<HTMLInputElement>("[data-cp-name]");
    const hint = q<HTMLElement>("[data-cp-hint]");
    const goBtn = q<HTMLButtonElement>("[data-cp-go]");
    const syncTarget = () => {
      const isNew = !phSel.value;
      nameWrap.hidden = !isNew;
      hint.textContent = isNew ? t("phase.copyHintNew") : t("phase.copyHintAdd");
      goBtn.disabled = isNew && (!ctx.can.createPlayerPhase || !nameIn.value.trim());
    };
    let nameTouched = false;
    nameIn.addEventListener("input", () => {
      nameTouched = true;
      syncTarget();
    });
    const loadPhases = async () => {
      phSel.innerHTML = ctx.can.createPlayerPhase ? `<option value="">${t("phase.copyNew")}</option>` : "";
      if (!nameTouched) nameIn.value = copyName(planSel.value);
      try {
        const list = await api.phases(planSel.value);
        const nameOf = (id: string | null) => list.find((p) => p.id === id)?.name ?? "";
        phSel.innerHTML +=
          list
            // Quelle selbst und die feste Ebene „Missionsbau-Notizen“ sind keine sinnvollen Ziele
            .filter((p) => !(planSel.value === planId && p.id === src.id) && (p as { role?: string | null }).role !== "notes")
            // nur Phasen, die ich bearbeiten darf (Rolle des Phasentyps; Spieler-Base nie)
            .filter((p) => canEditPlane((p.plane ?? "player") as "player" | "builder" | "zeus") && !(p.plane === "player" && (p as { locked?: boolean }).locked))
            .map((p) => `<option value="${p.id}">${p.plane === "builder" ? "⚑ " : ""}${esc0(p.name)}${p.plane === "builder" && nameOf(p.parent_id) ? " (" + esc0(nameOf(p.parent_id)) + ")" : ""}</option>`)
            .join("");
      } catch {
        /* nur "neue Phase" */
      }
      syncTarget();
    };
    planSel.addEventListener("change", () => void loadPhases());
    phSel.addEventListener("change", syncTarget);
    void loadPhases();
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onEsc);
    const close = () => {
      document.removeEventListener("keydown", onEsc);
      back.remove();
    };
    back.addEventListener("mousedown", (e) => e.target === back && close());
    q("[data-x]").addEventListener("click", close);
    q("[data-cp-cancel]").addEventListener("click", close);
    goBtn.addEventListener("click", async () => {
      goBtn.disabled = true;
      try {
        const isNew = !phSel.value;
        const tgtPlan = planSel.value;
        // Startpunkt (Ende der letzten Spielerphase im Ziel) vor dem Kopieren bestimmen
        const startAt = isNew ? await lastPlayerEnd(tgtPlan) : null;
        const r = await api.copyPhase(planId, src.id, {
          target_plan_id: tgtPlan,
          target_phase_id: phSel.value || null,
          new_phase_name: nameIn.value.trim() || src.name,
        });
        // Neue Phase: Dauer der Quelle übernehmen und direkt anschließen
        const srcSpan = computeSpans().get(src.id);
        if (isNew && startAt != null && srcSpan) {
          try {
            const list = await api.phases(r.plan_id);
            const dst = list.find((p) => p.id === r.phase_id);
            const pid = dst?.plane === "builder" ? dst.parent_id : dst?.id;
            if (pid) {
              await api.patchPhase(r.plan_id, pid, {
                start_at: new Date(startAt).toISOString(),
                end_at: new Date(startAt + (srcSpan.e - srcSpan.s)).toISOString(),
              });
            }
          } catch (err) {
            toastError(err);
          }
        }
        close();
        const n = r.markers + r.strokes + r.annotations + r.images;
        toast(t("phase.copyDone").replace("{n}", String(n)));
        if (r.plan_id === planId) setTimeout(() => location.reload(), 600); // anderer Teilnehmer-/Live-Stand: neu laden
      } catch (err) {
        goBtn.disabled = false;
        toastError(err);
      }
    });
  }
  renderTimeline();
  // Fensterbreite geändert → Zeitachse neu auf die volle Breite ziehen
  {
    let lastW = timelineEl.clientWidth;
    let rt = 0;
    const ro = new ResizeObserver(() => {
      if (timelineEl.clientWidth === lastW) return;
      lastW = timelineEl.clientWidth;
      const sc = timelineEl.querySelector<HTMLElement>(".tl-scroll");
      if (sc) centerActivePhase(sc);
      window.clearTimeout(rt);
      rt = window.setTimeout(() => {
        renderTimeline();
        const resized = timelineEl.querySelector<HTMLElement>(".tl-scroll");
        if (resized) centerActivePhase(resized);
      }, 120);
    });
    ro.observe(timelineEl);
    sig.addEventListener("abort", () => {
      ro.disconnect();
      window.clearTimeout(rt);
    });
  }
  Object.assign(ctx.ui, {
    renderTimeline,
    applyPhase,
    selectPhase,
    selectPlayerPhase,
    stepPhase,
    startPresent,
    addPlayerPhase,
    addSubPhase,
    patchPhaseTimes,
    computeSpans,
  });
}
