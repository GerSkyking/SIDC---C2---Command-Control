// Phasen-Notizen: frei verschiebbares Fenster mit Reiter je Phase (Markdown, Bilder, Zeiten,
// Missionsbau-Freigaben für Spieler/Zeus).
import { api } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { renderMarkdown } from "../md";
import { attachMdToolbar } from "../mdtoolbar";
import { toastError } from "../notify";
import { ZEUS_DEFAULT_H, type PlanCtx } from "./ctx";
import { esc0, fmtInput, parseNaive, parseUtc } from "./geo";

export function initPhaseNotes(ctx: PlanCtx): void {
  const { root, planId, phases, phaseListeners, canEdit, isMB, projectId, sig } = ctx;
  const { isNotesPhase, pickPlanImage, wireNoteImageRefs, wireRefs } = ctx.model;
  // ── Phasen-Notizen: frei verschiebbares Fenster mit Reiter je Phase ────
  const notesWin = document.createElement("div");
  notesWin.className = "notes-win ws-palette";
  notesWin.hidden = true;
  notesWin.innerHTML = `
    <div class="notes-head"><span class="notes-title">${t("notes.title")}</span><span class="grow"></span>
      <button type="button" class="notes-x icon-btn" title="${t("common.close")}" aria-label="${t("common.close")}">${icon("x", 16)}</button></div>
    <div class="notes-body">
      <nav class="notes-rail" aria-label="${t("notes.phases")}"></nav>
      <section class="notes-main">
        <header class="np-head">
          <div class="np-titles"><h2 class="np-name"></h2><p class="np-meta"></p></div>
          <button type="button" class="np-edit icon-btn" aria-expanded="false" aria-controls="notes-times" title="${t("notes.details")}" aria-label="${t("notes.details")}">${icon("edit", 15)}</button>
        </header>
        <div class="notes-times" id="notes-times" hidden></div>
        ${
          canEdit
            ? `<div class="notes-tools">
          <button type="button" class="notes-img np-tool np-icon" title="${t("notes.insertImage")}" aria-label="${t("notes.insertImage")}">${icon("image", 18)}</button>
          <span class="grow"></span>
          <button type="button" class="np-preview np-tool" aria-pressed="false">${icon("eye", 17)} <span>${t("notes.preview")}</span></button>
        </div>`
            : ""
        }
        <textarea class="notes-edit" placeholder="${t("notes.hint")}" aria-label="${t("notes.text")}" ${canEdit ? "" : "readonly"}></textarea>
        <div class="notes-view"></div>
        ${canEdit ? `<footer class="notes-foot"><span class="notes-status" data-state="idle" role="status" aria-live="polite">${t("notes.autosave")}</span></footer>` : ""}
      </section>
    </div>`;
  root.appendChild(notesWin);
  const placeNotesWin = () => {
    const w = notesWin.offsetWidth || 640;
    // Standard: knapp unter der Timeline, rechts mit Abstand vor dem Reiter „Bilder“ (live gemessen,
    // passt so auch bei eingeklapptem Band oder ohne Bilder-Reiter)
    const tl = document.getElementById("timeline")?.getBoundingClientRect();
    const rail = document.querySelector<HTMLElement>(".img-rail-tab");
    const railLeft = rail && !rail.hidden && rail.offsetWidth ? rail.getBoundingClientRect().left : window.innerWidth;
    let pos = { x: railLeft - w - 12, y: tl && tl.height ? tl.bottom + 8 : 96 };
    try {
      const raw = localStorage.getItem("sidc_noteswin");
      if (raw) pos = JSON.parse(raw);
    } catch {
      /* ignore */
    }
    // Immer sichtbar halten, auch wenn die gespeicherte Position von einem
    // größeren Fenster stammt.
    const x = Math.max(0, Math.min(pos.x, window.innerWidth - w - 8));
    const y = Math.max(0, Math.min(pos.y, window.innerHeight - 80));
    notesWin.style.left = `${x}px`;
    notesWin.style.top = `${y}px`;
    fitNotesWin();
  };
  // Höhe an den Platz unterhalb der aktuellen Position anpassen: nur wenn das Fenster
  // sonst unten abgeschnitten würde, wird es kleiner und scrollbar. Mobil sitzt es
  // als Blatt unten (CSS), dort bleibt die CSS-Grenze maßgeblich.
  const fitNotesWin = () => {
    if (window.matchMedia("(max-width: 760px)").matches) {
      notesWin.style.maxHeight = "";
      return;
    }
    const top = Math.max(0, parseInt(notesWin.style.top) || 0);
    notesWin.style.maxHeight = `${Math.max(140, window.innerHeight - top - 8)}px`;
  };
  window.addEventListener("resize", fitNotesWin, { signal: sig });
  placeNotesWin();
  const nRail = notesWin.querySelector<HTMLElement>(".notes-rail")!;
  // Schmale Leiste: Phasenzeilen auch per Ziehen (Maus/Stift) und normalem Mausrad
  // seitlich verschieben; Touch scrollt nativ. Nach einem Ziehen kein Klick auf die Phase.
  const listAt = (el: EventTarget | null) => (el as HTMLElement | null)?.closest?.<HTMLElement>(".nr-list") ?? null;
  const overflows = (l: HTMLElement) => l.scrollWidth - l.clientWidth > 1;
  let railDrag: { list: HTMLElement; id: number; x: number; left: number; moved: boolean } | undefined;
  nRail.addEventListener("pointerdown", (e) => {
    const list = listAt(e.target);
    if (!list || e.pointerType === "touch" || e.button !== 0 || !overflows(list)) return;
    railDrag = { list, id: e.pointerId, x: e.clientX, left: list.scrollLeft, moved: false };
  }, { signal: sig });
  nRail.addEventListener("pointermove", (e) => {
    if (!railDrag || e.pointerId !== railDrag.id) return;
    const dx = e.clientX - railDrag.x;
    if (!railDrag.moved && Math.abs(dx) < 4) return;
    if (!railDrag.moved) {
      railDrag.moved = true;
      railDrag.list.setPointerCapture(e.pointerId);
      railDrag.list.classList.add("dragging");
    }
    railDrag.list.scrollLeft = railDrag.left - dx;
  }, { signal: sig });
  const endRailDrag = (e: PointerEvent) => {
    if (!railDrag || e.pointerId !== railDrag.id) return;
    const { list, moved } = railDrag;
    railDrag = undefined;
    list.classList.remove("dragging");
    if (moved) {
      // den folgenden Klick (Phase wechseln) verschlucken
      const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
      nRail.addEventListener("click", swallow, { capture: true, once: true, signal: sig });
      setTimeout(() => nRail.removeEventListener("click", swallow, { capture: true }), 0);
    }
  };
  nRail.addEventListener("pointerup", endRailDrag, { signal: sig });
  nRail.addEventListener("pointercancel", endRailDrag, { signal: sig });
  nRail.addEventListener("wheel", (e) => {
    const list = listAt(e.target);
    if (!list || !overflows(list) || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    list.scrollLeft += e.deltaY;
  }, { passive: false, signal: sig });
  const nTimes = notesWin.querySelector<HTMLDivElement>(".notes-times")!;
  const nEdit = notesWin.querySelector<HTMLTextAreaElement>(".notes-edit")!;
  if (canEdit) {
    attachMdToolbar(nEdit, { projectId: projectId ?? undefined, isBuilder: isMB });
    // Umschalter der Formatierleiste in die Werkzeugzeile über dem Text
    const tg = notesWin.querySelector<HTMLElement>(".mdtb-toggle");
    if (tg) {
      tg.classList.remove("icon-btn");
      tg.classList.add("np-tool", "np-icon");
      tg.innerHTML = icon("keyboard", 18);
      tg.setAttribute("aria-label", t("notes.format"));
      tg.title = t("notes.format");
      notesWin.querySelector(".notes-tools")!.prepend(tg);
    }
  }
  const nView = notesWin.querySelector<HTMLDivElement>(".notes-view")!;
  const nName = notesWin.querySelector<HTMLElement>(".np-name")!;
  const nMeta = notesWin.querySelector<HTMLElement>(".np-meta")!;
  const nEditBtn = notesWin.querySelector<HTMLButtonElement>(".np-edit")!;
  const nStatus = notesWin.querySelector<HTMLElement>(".notes-status");
  const nPrev = notesWin.querySelector<HTMLButtonElement>(".np-preview");
  const editBox = (nEdit.closest(".mdtb") as HTMLElement | null) ?? nEdit;
  // Schreiben oder Vorschau (ohne Schreibrecht nur Vorschau)
  let mode: "edit" | "view" = canEdit ? "edit" : "view";
  const applyMode = () => {
    editBox.hidden = mode !== "edit";
    nView.hidden = mode !== "view";
    nPrev?.setAttribute("aria-pressed", String(mode === "view"));
    const tg = notesWin.querySelector<HTMLElement>(".mdtb-toggle");
    if (tg) tg.hidden = mode !== "edit";
  };
  applyMode();
  nPrev?.addEventListener("click", () => {
    mode = mode === "view" ? "edit" : "view";
    applyMode();
    if (mode === "edit") nEdit.focus();
  });
  // Phasendaten (Name, Zeiten, Freigaben) auf- und zuklappen
  nEditBtn.addEventListener("click", () => {
    nTimes.hidden = !nTimes.hidden;
    nEditBtn.setAttribute("aria-expanded", String(!nTimes.hidden));
    if (!nTimes.hidden) nTimes.querySelector<HTMLInputElement>("input:not([disabled])")?.focus();
  });
  const setStatus = (key: string) => {
    if (!nStatus) return;
    nStatus.textContent = t(key);
    nStatus.dataset.state = key === "notes.saving" ? "saving" : key === "notes.saved" ? "saved" : key === "notes.saveFailed" ? "error" : "idle";
  };
  const timeOf = (x: number | undefined) => (x == null ? "" : new Date(x).toLocaleTimeString(undefined, { timeStyle: "short" }));
  let notesTabId = ctx.currentPhaseId;
  const saveTimers = new Map<string, number>();

  const renderNotesTimes = () => {
    const ph = phases.find((p) => p.id === notesTabId);
    if (!ph) {
      nTimes.innerHTML = "";
      return;
    }
    const sp = ctx.ui.computeSpans().get(ph.id);
    const val = (raw: string | null | undefined, fb?: number) =>
      raw ? fmtInput(parseNaive(raw)) : fb != null ? fmtInput(new Date(fb)) : "";
    const edT = canEdit && !isNotesPhase(ph);
    {
      const s0 = ph.start_at ? parseNaive(ph.start_at).getTime() : sp?.s;
      const e0 = ph.end_at ? parseNaive(ph.end_at).getTime() : sp?.e;
      const dt = (x: number) => new Date(x).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
      const tm = (x: number) => new Date(x).toLocaleTimeString(undefined, { timeStyle: "short" });
      const same = s0 != null && e0 != null && new Date(s0).toDateString() === new Date(e0).toDateString();
      const range = s0 != null ? `${dt(s0)}${e0 != null ? ` – ${same ? tm(e0) : dt(e0)}` : ""}` : "";
      const fixed = !!(ph.start_at || ph.end_at);
      nName.textContent = `${isNotesPhase(ph) ? "⚑ " : ""}${ph.name}`;
      const plane = (ph.plane ?? "player") === "builder" ? t("mb.builder") : t("mb.player");
      nMeta.innerHTML =
        `<span>${esc(plane)}</span>` +
        (range ? `<span class="np-time">${icon("clock", 13)} ${range}</span>` : "") +
        (isNotesPhase(ph) ? "" : `<span title="${t(fixed ? "tip.ph.times" : "tip.ph.auto")}">${t(fixed ? "notes.fixed" : "notes.auto")}</span>`) +
        (ph.plane === "builder" && ph.player_released ? `<span class="np-tag">${icon("check", 12)} ${t("mb.player")}</span>` : "") +
        (ph.plane === "builder" && ph.zeus_released ? `<span class="np-tag">${icon("check", 12)} Zeus</span>` : "");
      nEditBtn.hidden = !(edT || (isMB && canEdit));
      if (nEditBtn.hidden) {
        nTimes.hidden = true;
        nEditBtn.setAttribute("aria-expanded", "false");
      }
    }
    nTimes.innerHTML =
      `<label class="nt-f nt-name"><span>${t("common.name")}</span><input data-nname ${edT ? "" : "disabled"} value="${esc0(ph.name)}"/></label>` +
      `<div class="nt-pair">` +
      `<label class="nt-f" title="${t("tip.ph.times")}"><span>${t("phase.start")}</span><input type="datetime-local" data-nstart ${edT ? "" : "disabled"} value="${val(ph.start_at, sp?.s)}"/></label>` +
      `<label class="nt-f" title="${t("tip.ph.times")}"><span>${t("phase.end")}</span><input type="datetime-local" data-nend ${edT ? "" : "disabled"} value="${val(ph.end_at, sp?.e)}"/></label>` +
      `</div>` +
      (isNotesPhase(ph)
        ? ""
        : ph.start_at || ph.end_at
          ? `<div class="nt-auto">${canEdit ? `<button type="button" class="nt-clear" data-ntclear title="${t("tip.ph.clear")}">${icon("x", 12)} ${t("notes.timesClear")}</button>` : ""}</div>`
          : `<div class="nt-auto muted" title="${t("tip.ph.auto")}">${icon("clock", 12)} ${t("notes.timesAuto")}</div>`) +
      (isNotesPhase(ph)
        ? `<p class="nt-notes-info">⚑ ${t("notes.layerHint")}</p>` + (isMB ? `<span class="nt-zbadge" role="status">${t("notes.perPin")}</span>` : "")
        : "") +
      (isMB && canEdit && ph.plane === "builder" && !isNotesPhase(ph)
        ? `<div class="nt-zeus"><h4>${t("notes.release")}</h4>` +
          `<label class="nt-sw" title="${t("tip.ph.playerRel")}"><input type="checkbox" class="sw" role="switch" data-prel ${ph.player_released ? "checked" : ""}/> <span>${t("phase.playerRelease")}</span></label>` +
          `<label class="nt-sw" title="${t("tip.ph.zeusRel")}"><input type="checkbox" class="sw" role="switch" data-zrel ${ph.zeus_released ? "checked" : ""}/> <span>${t("zeus.release")}</span></label>` +
          `<label class="nt-f"><span>${t("zeus.hours")}</span><span class="nt-zrow"><input type="number" min="0" step="1" data-zhours value="${
            ph.zeus_released && ph.zeus_until
              ? Math.max(1, Math.round((parseUtc(ph.zeus_until) - Date.now()) / 3600e3))
              : ph.zeus_released
                ? ""
                : String(ZEUS_DEFAULT_H)
          }" placeholder="${t("zeus.unlimited")}" title="${t("zeus.hoursHint")}"/>` +
          `<button type="button" class="zq" data-zq="${ZEUS_DEFAULT_H}" title="${t("tip.ph.zq").replace("{h}", String(ZEUS_DEFAULT_H))}">${ZEUS_DEFAULT_H} h</button>` +
          `<button type="button" class="zq" data-zq="" title="${t("tip.ph.zqInf")}">${t("zeus.unlimited")}</button></span></label>` +
          (ph.zeus_released && ph.zeus_until
            ? `<span class="muted nt-until">${t("zeus.until")} ${new Date(parseUtc(ph.zeus_until)).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>`
            : "") +
          `</div>`
        : "");
    if (!canEdit) return;
    const sendZeus = async () => {
      const rel = nTimes.querySelector<HTMLInputElement>("[data-zrel]")!.checked;
      const hv = nTimes.querySelector<HTMLInputElement>("[data-zhours]")!.value.trim();
      try {
        const upd = await api.patchPhase(planId, ph.id, { zeus_released: rel, zeus_hours: hv === "" ? null : Number(hv) });
        ph.zeus_released = upd.zeus_released;
        ph.zeus_until = upd.zeus_until;
      } catch (e) {
        toastError(e);
      }
      ctx.ui.renderTimeline();
      renderNotesTimes();
    };
    nTimes.querySelector("[data-prel]")?.addEventListener("change", async (e) => {
      try {
        const upd = await api.patchPhase(planId, ph.id, { player_released: (e.target as HTMLInputElement).checked });
        ph.player_released = upd.player_released;
      } catch (err) {
        toastError(err);
      }
      renderNotesTimes();
      ctx.ui.applyPhase();
    });
    nTimes.querySelector("[data-zrel]")?.addEventListener("change", () => void sendZeus());
    // Schnellknöpfe: Freigabe sofort setzen (leer = unbegrenzt)
    nTimes.querySelectorAll<HTMLButtonElement>("[data-zq]").forEach((b) =>
      b.addEventListener("click", async () => {
        const h = b.dataset.zq ? Number(b.dataset.zq) : null;
        try {
          const upd = await api.patchPhase(planId, ph.id, { zeus_released: true, zeus_hours: h });
          ph.zeus_released = upd.zeus_released;
          ph.zeus_until = upd.zeus_until;
        } catch (e) {
          toastError(e);
        }
        ctx.ui.renderTimeline();
        renderNotesTimes();
      }),
    );
    nTimes.querySelector("[data-zhours]")?.addEventListener("change", () => {
      if (nTimes.querySelector<HTMLInputElement>("[data-zrel]")!.checked) void sendZeus();
    });
    const get = (s: string) => {
      const v = nTimes.querySelector<HTMLInputElement>(s)!.value;
      return v ? parseNaive(v).getTime() : null;
    };
    const commit = () => ctx.ui.patchPhaseTimes(ph.id, get("[data-nstart]"), get("[data-nend]"));
    nTimes.querySelector("[data-nstart]")?.addEventListener("change", commit);
    nTimes.querySelector("[data-nend]")?.addEventListener("change", commit);
    nTimes.querySelector("[data-ntclear]")?.addEventListener("click", () => ctx.ui.patchPhaseTimes(ph.id, null, null));
    nTimes.querySelector<HTMLInputElement>("[data-nname]")?.addEventListener("change", (e) => {
      const nm = (e.target as HTMLInputElement).value.trim();
      if (!nm || nm === ph.name) return;
      ph.name = nm;
      // gepaarte Builder-/Spieler-Phase gleich mit umbenennen (Altverhalten)
      void api.renamePhase(planId, ph.id, nm).catch((err) => toastError(err));
      ctx.ui.renderTimeline();
      paintNotes();
    });
  };
  ctx.ui.repaintNotesTimes = () => {
    if (!notesWin.hidden) renderNotesTimes();
  };

  const flushNotes = () => {
    const ph = phases.find((p) => p.id === notesTabId);
    if (!ph || !canEdit) return;
    if (ph.notes === nEdit.value) return;
    ph.notes = nEdit.value;
    // Timer je Phase: schneller Phasenwechsel darf die ausstehende Speicherung der vorigen nicht verwerfen
    window.clearTimeout(saveTimers.get(ph.id));
    saveTimers.set(
      ph.id,
      window.setTimeout(() => {
        saveTimers.delete(ph.id);
        void api
          .updatePhaseNotes(planId, ph.id, ph.notes)
          .then(() => setStatus("notes.saved"))
          .catch((err) => {
            setStatus("notes.saveFailed");
            toastError(err);
          });
      }, 600),
    );
    setStatus("notes.saving");
  };
  const paintNotes = () => {
    const ph = phases.find((p) => p.id === notesTabId) ?? phases[0];
    if (!ph) return;
    notesTabId = ph.id;
    const playerP = phases.filter((p) => (p.plane ?? "player") !== "builder");
    const builderP = phases.filter((p) => (p.plane ?? "player") === "builder" && !isNotesPhase(p));
    const spans = ctx.ui.computeSpans();
    const row = (p: (typeof phases)[number]) => {
      const on = p.id === notesTabId;
      const has = !!(p.notes ?? "").trim();
      return (
        `<button type="button" class="nr-row ${on ? "active" : ""}" data-nt="${p.id}" ${on ? 'aria-current="true"' : ""}>` +
        `<span class="nr-dot ${has ? "on" : ""}" title="${t(has ? "notes.hasNote" : "notes.noNote")}"></span>` +
        `<span class="nr-name">${isNotesPhase(p) ? "⚑ " : ""}${esc(p.name)}</span>` +
        `<span class="nr-time">${timeOf(spans.get(p.id)?.s)}</span></button>`
      );
    };
    const grp = (label: string, list: typeof phases) =>
      `<div class="nr-grp" role="group" aria-label="${esc(label)}"><div class="nr-h"><span>${esc(label)}</span></div><div class="nr-list">${list.map(row).join("")}</div></div>`;
    nRail.innerHTML = grp(t("mb.player"), playerP) + (builderP.length ? grp(t("mb.builder"), builderP) : "");
    nRail.querySelectorAll<HTMLButtonElement>("[data-nt]").forEach((b) =>
      b.addEventListener("click", () => {
        flushNotes();
        notesTabId = b.dataset.nt!;
        paintNotes();
      }),
    );
    nRail.querySelector(".nr-row.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    nEdit.value = ph.notes ?? "";
    nView.innerHTML = (ph.notes ?? "").trim() ? renderMarkdown(ph.notes ?? "") : `<p class="muted notes-empty">${t("notes.emptyView")}</p>`;
    wireNoteImageRefs(nView);
    wireRefs(nView);
    renderNotesTimes();
    applyMode();
  };
  nEdit.addEventListener("input", () => {
    flushNotes();
    nRail.querySelector(".nr-row.active .nr-dot")?.classList.toggle("on", !!nEdit.value.trim());
    nView.innerHTML = renderMarkdown(nEdit.value);
    wireNoteImageRefs(nView);
    wireRefs(nView);
  });
  notesWin.querySelector(".notes-img")?.addEventListener("click", async () => {
    const pick = await pickPlanImage();
    if (!pick) return;
    const s = nEdit.selectionStart ?? nEdit.value.length;
    mode = "edit";
    applyMode();
    nEdit.value = nEdit.value.slice(0, s) + `{{img:${pick}}}` + nEdit.value.slice(s);
    nEdit.dispatchEvent(new Event("input"));
    nEdit.focus();
  });
  nEdit.addEventListener("blur", flushNotes);
  // Phasenwechsel → Reiter dieser Phase aktiv machen
  phaseListeners.push(() => {
    flushNotes();
    notesTabId = ctx.currentPhaseId;
    paintNotes();
  });
  notesWin.querySelector(".notes-x")!.addEventListener("click", () => (notesWin.hidden = true));
  ctx.ui.toggleNotesWin = () => {
    notesWin.hidden = !notesWin.hidden;
    if (!notesWin.hidden) {
      placeNotesWin(); // gegen off-screen gespeicherte Position
      paintNotes();
    }
  };
  // Ziehen am Kopf
  {
    const head = notesWin.querySelector<HTMLDivElement>(".notes-head")!;
    let dx = 0;
    let dy = 0;
    const onMove = (e: MouseEvent) => {
      notesWin.style.left = `${e.clientX - dx}px`;
      notesWin.style.top = `${Math.max(0, e.clientY - dy)}px`;
      fitNotesWin();
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      localStorage.setItem(
        "sidc_noteswin",
        JSON.stringify({ x: parseInt(notesWin.style.left), y: parseInt(notesWin.style.top) }),
      );
    };
    head.addEventListener("mousedown", (e) => {
      if ((e.target as HTMLElement).closest(".notes-x")) return;
      dx = e.clientX - notesWin.offsetLeft;
      dy = e.clientY - notesWin.offsetTop;
      document.addEventListener("mousemove", onMove, { signal: sig });
      document.addEventListener("mouseup", onUp, { signal: sig });
    });
  }
}
