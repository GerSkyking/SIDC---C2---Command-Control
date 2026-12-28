// Live-Verbindung: WebSocket-Nachrichten verteilen (Marker/Linien/Notizen/Bilder/Präsenz),
// verlorene Änderungen melden und nach Reconnect/Phasen-Änderung per Snapshot neu laden (resync).
import { api, type ImagePlacement, type PlanImage } from "../api";
import { esc } from "../esc";
import { icon } from "../icons";
import { t } from "../i18n";
import { toast, toastError } from "../notify";
import type { WsMessage } from "../ws";
import type { Annot, Marker, PhaseT, PlanCtx, Stroke } from "./ctx";

export function initLive(ctx: PlanCtx): void {
  const { root, me, planId, markers, strokes, annots, images, placements, phases, peers, access } = ctx;
  const { upsertPeer, rememberInherited, defaultPhaseId, phaseById } = ctx.model;
  // ── WebSocket ──────────────────────────────────────────────────────────
  const socket = ctx.socket;
  let lastDropToast = 0;
  socket.onDropped = () => {
    // Nicht still verlieren: Nutzer sieht, dass die Änderung NICHT angekommen ist.
    if (Date.now() - lastDropToast < 3000) return;
    lastDropToast = Date.now();
    toast(t("ws.dropped"), { kind: "error" });
  };

  const presenceEl = root.querySelector<HTMLSpanElement>("#presence")!;
  const names = new Map<string, string>();
  const MAX_NAMES = 5;
  const renderPresence = () => {
    const all = [...names.values()];
    const full = all.slice(0, MAX_NAMES).map((n) => `<span class="badge" title="${esc(n)}">${esc(n)}</span>`).join("");
    const more = (n: number, label: string) =>
      `<span class="badge presence-more" title="${esc(label)}">${icon("eye", 13)}<span>${n}</span></span>`;
    const allTitle = all.join(", ");
    presenceEl.title = t("tip.live.presence");
    presenceEl.innerHTML = full + (all.length > MAX_NAMES ? more(all.length - MAX_NAMES, all.slice(MAX_NAMES).join(", ")).replace("<span>", "<span>+") : "");
    // Kein Platz → nur Auge + Gesamtzahl (Namen im Tooltip), damit die Leiste nicht überläuft
    if (all.length && presenceEl.scrollWidth > presenceEl.clientWidth + 1)
      presenceEl.innerHTML = more(all.length, allTitle);
  };
  new ResizeObserver(() => renderPresence()).observe(presenceEl.parentElement ?? presenceEl);

  // Rechte geändert (Rolle, Freigabe, Link): alles neu aufbauen
  let reloading = false;
  const checkAccess = (next: unknown): void => {
    if (reloading || !next || JSON.stringify(next) === JSON.stringify(ctx.serverAccess)) return;
    reloading = true;
    toast(t("rights.changed"), { kind: "info" });
    window.setTimeout(() => location.reload(), 800);
  };

  // Kleiner Hinweis, wenn jemand anderes gerade etwas geändert hat
  const hintEl = document.createElement("div");
  hintEl.className = "live-hint";
  hintEl.setAttribute("role", "status");
  hintEl.hidden = true;
  root.appendChild(hintEl);
  let hintTimer = 0;
  const changedBy = (by: unknown): void => {
    const name = typeof by === "string" && by !== me.id ? names.get(by) : undefined;
    if (!name) return;
    hintEl.textContent = t("live.changedBy").replace("{name}", () => name);
    hintEl.hidden = false;
    window.clearTimeout(hintTimer);
    hintTimer = window.setTimeout(() => (hintEl.hidden = true), 3000);
  };

  // Änderungen an geerbten Inhalten wirken im Ursprungsplan: beim ersten Mal je Phase sagen, wen das betrifft
  const warned = new Set<string>();
  const warnAffected = (phase: string): void => {
    if (warned.has(phase)) return;
    warned.add(phase);
    void api.inheritAffected(planId, phase)
      .then((r) => toast(t("inherit.affects").replace("{n}", String(r.count)) + " " + r.plans.join(", "), { kind: "info", timeout: 8000 }))
      .catch(() => {});
  };
  let rejectTimer = 0;
  const rawSend = socket.send.bind(socket);
  socket.send = (msg: WsMessage): boolean => {
    // Neues in die gewählte Ursprungsphase lenken (nur Planer/Admin in der Planung)
    if (/^(marker|annotation|placement)\.create$|^stroke\.commit$/.test(msg.type)) {
      const origin = access.manage ? ctx.inheritedSources.find((x) => x.phase_id === ctx.originTarget) : undefined;
      // Nur umlenken, wenn gerade dieselbe Ebene bearbeitet wird: sonst landete z. B. ein Zeus-Objekt
      // unbemerkt in der Missionsplanung und damit in allen erbenden Plänen
      const here = ctx.model.layerOfPhase((msg.data as { phase_id?: string } | undefined)?.phase_id ?? ctx.currentPhaseId);
      if (origin && msg.data && origin.layer === (here === "planning" ? "global" : here)) {
        msg = { ...msg, data: { ...(msg.data as Record<string, unknown>), phase_id: origin.phase_id, extra_phase_ids: [] } };
        ctx.inheritedPhases.set(origin.phase_id, origin.layer);
        warnAffected(origin.phase_id);
      }
    }
    const id = msg.id as string | undefined;
    const obj = id && /\.(modify|delete|move)$/.test(msg.type)
      ? markers.get(id) ?? strokes.get(id) ?? annots.get(id) ?? images.get(id) ?? placements.get(id)
      : undefined;
    const phase = (obj as { phase_id?: string | null } | undefined)?.phase_id;
    if (phase && ctx.inheritedPhases.has(phase)) warnAffected(phase);
    return rawSend(msg);
  };

  socket.on((msg: WsMessage) => {
    if (/\.(upsert|delete)$/.test(msg.type)) changedBy(msg.by);
    for (const o of [msg.marker, msg.stroke, msg.annotation, msg.image, msg.placement])
      if (o) rememberInherited(o);
    switch (msg.type) {
      case "hello":
        checkAccess(msg.access);
        // Bereits Anwesende kommen im hello (Join-Nachrichten davor hat dieser Client nie gesehen)
        names.clear();
        for (const p of (msg.peers as { uid: string; user: string }[] | undefined) ?? []) if (p.uid !== me.id) names.set(p.uid, p.user);
        renderPresence();
        ctx.ui.applyCaps();
        break;
      case "access.changed":
        checkAccess(msg.access);
        break;
      case "reject":
        if (msg.reason) toast(String(msg.reason), { kind: "error" });
        // Die Karte zeigt die eigene Änderung schon: zurück auf den Stand des Servers
        window.clearTimeout(rejectTimer);
        rejectTimer = window.setTimeout(() => void resync().catch(toastError), 250);
        break;
      case "presence.join":
        if (msg.uid !== me.id) names.set(msg.uid, msg.user);
        renderPresence();
        break;
      case "presence.leave":
        names.delete(msg.uid);
        peers.delete(msg.uid);
        renderPresence();
        ctx.ui.refreshPeers();
        break;
      case "presence.cursor":
        if (msg.uid !== me.id) {
          // Name aus dem Cursor-Paket nachtragen, falls join/hello ihn nicht geliefert hat
          if (msg.user && !names.has(msg.uid) && !String(msg.uid).startsWith("pub-")) { names.set(msg.uid, msg.user); renderPresence(); }
          upsertPeer(msg.uid, names.get(msg.uid) ?? msg.user ?? "?", msg.lng, msg.lat, !!msg.hl, (msg.arrow as [number, number] | null) ?? null);
          ctx.ui.refreshPeers();
        }
        break;
      case "marker.upsert":
        markers.set(msg.marker.id, msg.marker);
        void ctx.ui.refreshMarkers();
        ctx.ui.refreshAreas();
        if (msg.cid && ctx.pendingMarkerArea.has(msg.cid)) {
          ctx.pendingMarkerArea.delete(msg.cid);
          ctx.ui.startAreaDraw(msg.marker.id);
        }
        break;
      case "marker.delete":
        markers.delete(msg.id);
        void ctx.ui.refreshMarkers();
        break;
      case "stroke.upsert":
        strokes.set(msg.stroke.id, msg.stroke);
        ctx.ui.refreshStrokes();
        if (ctx.editStrokeId === msg.stroke.id) ctx.ui.refreshStrokeVerts();
        if (msg.cid) ctx.ui.strokeCommitted(msg.cid as string, msg.stroke.id);
        break;
      case "stroke.delete":
        strokes.delete(msg.id);
        ctx.ui.refreshStrokes();
        if (ctx.editStrokeId === msg.id) ctx.ui.setEditStroke(null);
        break;
      case "annotation.upsert": {
        const wasResizing = ctx.annotResizingId === msg.annotation.id;
        annots.set(msg.annotation.id, msg.annotation);
        if (!ctx.annotResizingId) ctx.ui.renderAnnots(); // während eines Resize nicht neu aufbauen
        else if (!wasResizing) ctx.ui.positionAnnots();
        if (msg.cid && msg.cid === ctx.pendingAnnotCid) {
          ctx.pendingAnnotCid = null;
          ctx.ui.openAnnotEditor(msg.annotation.id, true);
        }
        if (msg.cid && ctx.pendingStarArea.has(msg.cid)) {
          ctx.pendingStarArea.delete(msg.cid);
          ctx.ui.startAreaDraw(msg.annotation.id);
        }
        break;
      }
      case "annotation.delete":
        annots.delete(msg.id);
        ctx.ui.renderAnnots();
        break;
      case "image.upsert":
        images.set(msg.image.id, msg.image);
        if (!ctx.imgResizingId) ctx.ui.renderMapImages(); // Beschriftung/Notiz können in Hover/Popover sichtbar sein
        ctx.ui.refreshImageRail();
        break;
      case "image.delete":
        images.delete(msg.id);
        // Alle Platzierungen dieses Bilds lokal mit entfernen (Server-CASCADE
        // sendet dafür keine einzelnen placement.delete-Nachrichten).
        for (const p of [...placements.values()]) if (p.image_id === msg.id) placements.delete(p.id);
        ctx.ui.renderMapImages();
        ctx.ui.refreshImageRail();
        break;
      case "placement.upsert":
        placements.set(msg.placement.id, msg.placement);
        if (!ctx.imgResizingId) ctx.ui.renderMapImages();
        else ctx.ui.positionImages();
        ctx.ui.refreshImageRail();
        break;
      case "placement.delete":
        placements.delete(msg.id);
        ctx.ui.renderMapImages();
        ctx.ui.refreshImageRail();
        break;
    }
  });
  socket.connect();
  ctx.sig.addEventListener("abort", () => {
    window.clearTimeout(rejectTimer);
    socket.close();
  });
  // Phasen oder geerbte Inhalte haben sich geändert → alles neu holen
  let resyncSeq = 0;
  const resync = async (): Promise<void> => {
    const seq = ++resyncSeq;
    const sn = ctx.pub ? await api.publicSnapshot(ctx.pub.token) : await api.snapshot(planId);
    if (seq !== resyncSeq) return; // neuere Anfrage läuft/ist durch → diese (ältere) Antwort verwerfen
    checkAccess(sn.access);
    phases.splice(0, phases.length, ...[...((sn.phases ?? []) as PhaseT[])].sort((a, b) => a.ordering - b.ordering));
    ctx.inheritedPhases.clear();
    ctx.inheritedSources = sn.inherited_sources ?? [];
    for (const list of [sn.markers, sn.strokes, sn.annotations, sn.images, sn.image_placements])
      for (const o of list ?? []) rememberInherited(o);
    markers.clear();
    for (const m of sn.markers as Marker[]) markers.set(m.id, m);
    strokes.clear();
    for (const st of sn.strokes as Stroke[]) strokes.set(st.id, st);
    annots.clear();
    for (const a of (sn.annotations ?? []) as Annot[]) annots.set(a.id, a);
    images.clear();
    for (const i of (sn.images ?? []) as PlanImage[]) images.set(i.id, i);
    placements.clear();
    for (const p of (sn.image_placements ?? []) as ImagePlacement[]) placements.set(p.id, p);
    if (!phaseById(ctx.currentPhaseId)) ctx.currentPhaseId = defaultPhaseId();
    ctx.ui.applyPhase();
    ctx.ui.refreshStrokes();
    ctx.ui.renderAnnots();
    if (!ctx.imgResizingId) ctx.ui.renderMapImages();
    ctx.ui.refreshImageRail();
  };
  ctx.ui.resync = resync;
}
