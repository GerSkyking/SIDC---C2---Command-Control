// Phasen-Notizen: frei verschiebbares Fenster mit Reiter je Phase (Markdown, Bilder, Zeiten), nach Ebenen gruppiert.
import { api } from "../api";
import { esc } from "../esc";
import { t } from "../i18n";
import { icon } from "../icons";
import { renderMarkdown } from "../md";
import { attachMdToolbar } from "../mdtoolbar";
import { toastError } from "../notify";
import { askConflict, conflictOf } from "./conflict";
import type { PlanCtx } from "./ctx";
import { parseNaive } from "./geo";
import { layerLabel } from "./model";

export function initPhaseNotes(ctx: PlanCtx): void {
  const { root, planId, phases, phaseListeners, access, projectId, sig } = ctx;
  const canEdit = !ctx.pub && ctx.access.write.length > 0;
  const { pickPlanImage, wireNoteImageRefs, wireRefs, viewLayers, layerPhases, layerOfPhase } = ctx.model;
  // Notizen ändern darf, wer in der Ebene der Phase schreibt
  const canEditPhase = (id: string): boolean => canEdit && access.write.includes(layerOfPhase(id)!);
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
        </header>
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
  const nEdit = notesWin.querySelector<HTMLTextAreaElement>(".notes-edit")!;
  if (canEdit) {
    attachMdToolbar(nEdit, { projectId: projectId ?? undefined });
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
  const setStatus = (key: string) => {
    if (!nStatus) return;
    nStatus.textContent = t(key);
    nStatus.dataset.state = key === "notes.saving" ? "saving" : key === "notes.saved" ? "saved" : key === "notes.saveFailed" ? "error" : "idle";
  };
  const timeOf = (x: number | undefined) => (x == null ? "" : new Date(x).toLocaleTimeString(undefined, { timeStyle: "short" }));
  let notesTabId = ctx.currentPhaseId;
  const saveTimers = new Map<string, number>();

  // Kopf der Notiz: Name und Kurzangaben der Phase (Bearbeiten über den Stift im Zeitstrahl)
  const renderNotesTimes = () => {
    const ph = phases.find((p) => p.id === notesTabId);
    if (!ph) return;
    const sp = ctx.ui.computeSpans().get(ph.id);
    const s0 = ph.start_at ? parseNaive(ph.start_at).getTime() : sp?.s;
    const e0 = ph.end_at ? parseNaive(ph.end_at).getTime() : sp?.e;
    const dt = (x: number) => new Date(x).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
    const tm = (x: number) => new Date(x).toLocaleTimeString(undefined, { timeStyle: "short" });
    const same = s0 != null && e0 != null && new Date(s0).toDateString() === new Date(e0).toDateString();
    const range = s0 != null ? `${dt(s0)}${e0 != null ? ` – ${same ? tm(e0) : dt(e0)}` : ""}` : "";
    const fixed = !!(ph.start_at || ph.end_at);
    nName.textContent = ph.name;
    nMeta.innerHTML =
      `<span>${esc(layerLabel(ph.plane))}</span>` +
      (range ? `<span class="np-time">${icon("clock", 13)} ${range}</span>` : "") +
      (fixed ? "" : `<span title="${t("tip.ph.auto")}">${t("notes.auto")}</span>`);
  };
  ctx.ui.repaintNotesTimes = () => {
    if (!notesWin.hidden) renderNotesTimes();
  };

  // Eigene, noch nicht gespeicherte Texte und der Stand, auf dem sie beruhen (je Phase): Weicht der Server
  // davon ab, hat inzwischen jemand anderes geschrieben.
  const drafts = new Map<string, string>();
  const bases = new Map<string, string>();
  const saving = new Set<string>();
  const saveNotes = async (id: string): Promise<void> => {
    window.clearTimeout(saveTimers.get(id));
    saveTimers.delete(id);
    const mine = drafts.get(id);
    if (mine === undefined || saving.has(id)) return; // läuft schon: danach geht es mit dem neuen Text weiter
    saving.add(id);
    let again = false;
    const done = (text: string) => {
      bases.set(id, text);
      const ph = phases.find((p) => p.id === id);
      if (drafts.get(id) === mine) {
        drafts.delete(id);
        if (ph) ph.notes = text;
        setStatus("notes.saved");
      } else again = true;
    };
    try {
      await api.patchPhase(planId, id, { notes: mine, expected_notes: bases.get(id) ?? "" });
      done(mine);
    } catch (err) {
      setStatus("notes.saveFailed");
      const c = conflictOf(err);
      if (!c || sig.aborted) toastError(err);
      else {
        const pick = await askConflict(c);
        if (pick === "mine") {
          bases.set(id, c.notes ?? "");
          again = true;
        } else if (pick === "theirs") {
          drafts.delete(id);
          bases.set(id, c.notes ?? "");
          const ph = phases.find((p) => p.id === id);
          if (ph) ph.notes = c.notes ?? "";
          if (notesTabId === id) paintNotes();
          setStatus("notes.autosave");
        }
      }
    } finally {
      saving.delete(id);
    }
    if (again) await saveNotes(id);
  };
  /** Offenen Text der gezeigten Phase sofort speichern (Phasenwechsel, Feld verlassen). */
  const flushNotes = () => void saveNotes(notesTabId);
  const editNotes = () => {
    const ph = phases.find((p) => p.id === notesTabId);
    if (!ph || !canEditPhase(ph.id)) return;
    const id = ph.id;
    ph.notes = nEdit.value;
    drafts.set(id, nEdit.value);
    window.clearTimeout(saveTimers.get(id));
    saveTimers.set(id, window.setTimeout(() => void saveNotes(id), 600));
    setStatus("notes.saving");
  };
  const paintNotes = () => {
    const shown = viewLayers().map((l) => ({ layer: l, list: layerPhases(l) })).filter((g) => g.list.length);
    const ph = shown.flatMap((g) => g.list).find((p) => p.id === notesTabId) ?? shown[0]?.list[0];
    if (!ph) return;
    notesTabId = ph.id;
    nEdit.readOnly = !canEditPhase(ph.id);
    const spans = ctx.ui.computeSpans();
    const row = (p: (typeof phases)[number]) => {
      const on = p.id === notesTabId;
      const has = !!(p.notes ?? "").trim();
      return (
        `<button type="button" class="nr-row ${on ? "active" : ""}" data-nt="${p.id}" ${on ? 'aria-current="true"' : ""}>` +
        `<span class="nr-dot ${has ? "on" : ""}" title="${t(has ? "notes.hasNote" : "notes.noNote")}"></span>` +
        `<span class="nr-name">${esc(p.name)}</span>` +
        `<span class="nr-time">${timeOf(spans.get(p.id)?.s)}</span></button>`
      );
    };
    const grp = (label: string, list: typeof phases) =>
      `<div class="nr-grp" role="group" aria-label="${esc(label)}"><div class="nr-h"><span>${esc(label)}</span></div><div class="nr-list">${list.map(row).join("")}</div></div>`;
    nRail.innerHTML = shown.map((g) => grp(layerLabel(g.layer), g.list)).join("");
    nRail.querySelectorAll<HTMLButtonElement>("[data-nt]").forEach((b) =>
      b.addEventListener("click", () => {
        flushNotes();
        notesTabId = b.dataset.nt!;
        paintNotes();
      }),
    );
    nRail.querySelector(".nr-row.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Nach dem Neuladen des Plans bleibt ein eigener, noch nicht gespeicherter Text stehen
    const draft = drafts.get(ph.id);
    if (draft === undefined) bases.set(ph.id, ph.notes ?? "");
    else ph.notes = draft;
    if (nEdit.value !== (ph.notes ?? "")) nEdit.value = ph.notes ?? "";
    nView.innerHTML = (ph.notes ?? "").trim() ? renderMarkdown(ph.notes ?? "") : `<p class="muted notes-empty">${t("notes.emptyView")}</p>`;
    wireNoteImageRefs(nView);
    wireRefs(nView);
    renderNotesTimes();
    applyMode();
  };
  nEdit.addEventListener("input", () => {
    editNotes();
    nRail.querySelector(".nr-row.active .nr-dot")?.classList.toggle("on", !!nEdit.value.trim());
    nView.innerHTML = renderMarkdown(nEdit.value);
    wireNoteImageRefs(nView);
    wireRefs(nView);
  });
  notesWin.querySelector(".notes-img")?.addEventListener("click", async () => {
    const pick = await pickPlanImage(notesTabId);
    if (!pick) return;
    const s = nEdit.selectionStart ?? nEdit.value.length;
    mode = "edit";
    applyMode();
    nEdit.value = nEdit.value.slice(0, s) + `{{img:${pick}}}` + nEdit.value.slice(s);
    nEdit.dispatchEvent(new Event("input"));
    nEdit.focus();
  });
  nEdit.addEventListener("blur", flushNotes);
  // Phasenwechsel → Reiter dieser Phase aktiv machen. Beim bloßen Neuladen des Plans bleibt der gewählte Reiter
  // stehen, sonst landet das Weitergeschriebene in der falschen Phase.
  let followed = ctx.currentPhaseId;
  phaseListeners.push(() => {
    flushNotes();
    if (followed !== ctx.currentPhaseId) notesTabId = followed = ctx.currentPhaseId;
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
