// Eigenes Benachrichtigungs-/Dialog-System — ersetzt native alert/confirm/prompt.
import { t } from "./i18n";
import { esc } from "./esc";
import { icon } from "./icons";

export type ToastKind = "info" | "success" | "error" | "warn";

let host: HTMLElement | null = null;
function toastHost(): HTMLElement {
  if (!host || !document.body.contains(host)) {
    host = document.createElement("div");
    host.className = "toast-host ws-palette"; // Farben der Arbeitsfläche, auch außerhalb von .workspace-shell
    document.body.appendChild(host);
  }
  placeToastHost(host);
  return host;
}

/** Desktop: oben rechts unter Kopf- bzw. Reiterzeile, rechtsbündig mit ihren Knöpfen; mobil bleibt es unten (CSS). */
function placeToastHost(h: HTMLElement): void {
  if (window.matchMedia("(max-width: 760px)").matches) {
    h.style.top = h.style.right = "";
    h.classList.remove("toast-top");
    return;
  }
  // Planeditor: unter der Reiterzeile (sonst verdeckt die Meldung Reiter und Einklappen), sonst unter der Kopfleiste
  const tabs = document.querySelector<HTMLElement>(".plan-topbar .pt-tabs");
  const head = document.querySelector<HTMLElement>(".pt-head") ?? document.querySelector<HTMLElement>(".topbar");
  const r = (tabs?.getClientRects().length ? tabs : head)?.getBoundingClientRect();
  if (!r || !r.height) {
    h.style.top = h.style.right = "";
    h.classList.remove("toast-top");
    return;
  }
  const ctl = head!.querySelector<HTMLElement>(".pt-controls") ?? head;
  h.classList.add("toast-top");
  h.style.top = `${Math.round(r.bottom + 8)}px`;
  h.style.right = `${Math.max(8, Math.round(window.innerWidth - ctl!.getBoundingClientRect().right))}px`;
}

export function toast(message: string, opts: { kind?: ToastKind; timeout?: number } = {}): void {
  const kind = opts.kind ?? "info";
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.setAttribute("role", kind === "error" ? "alert" : "status");
  const ic = { error: "alert-circle", warn: "alert", success: "check", info: "info-circle" }[kind] ?? "info-circle";
  el.innerHTML = `<span class="toast-ic" aria-hidden="true">${icon(ic, 16)}</span><span class="toast-msg"></span><button class="toast-x icon-btn" aria-label="${t("common.close")}">${icon("x", 13)}</button>`;
  el.querySelector(".toast-msg")!.textContent = message;
  toastHost().appendChild(el);
  const remove = () => {
    el.classList.add("toast-out");
    setTimeout(() => el.remove(), 200);
  };
  el.querySelector(".toast-x")!.addEventListener("click", remove);
  const ms = opts.timeout ?? (kind === "error" ? 7000 : 4000);
  if (ms > 0) setTimeout(remove, ms);
}

/** Bequemer Fehler-Toast aus einem catch-Wert. */
export function toastError(e: unknown, fallback?: string): void {
  const msg =
    e instanceof Error ? e.message : typeof e === "string" && e ? e : fallback || t("common.error");
  toast(msg, { kind: "error" });
}

/**
 * A11y für Modal-Overlays: role=dialog + aria-modal, Tab-Fokusfalle, Fokus-Rückgabe beim
 * Entfernen aus dem DOM. Nach dem Befüllen (innerHTML) und Anhängen aufrufen.
 */
export function a11yModal(back: HTMLElement, label?: string): void {
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  const lbl = label ?? back.querySelector("h1, strong")?.textContent?.trim();
  if (lbl) back.setAttribute("aria-label", lbl);
  back.querySelectorAll<HTMLElement>("button[title]:not([aria-label])").forEach((b) =>
    b.setAttribute("aria-label", b.getAttribute("title")!),
  );
  const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  back.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = [...back.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
      (x) => !(x as HTMLButtonElement).disabled && x.offsetParent !== null,
    );
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    const a = document.activeElement;
    if (e.shiftKey && (a === first || !back.contains(a))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (a === last || !back.contains(a))) {
      e.preventDefault();
      first.focus();
    }
  });
  // Fokus ins Modal, falls noch nichts darin fokussiert ist
  setTimeout(() => {
    if (!back.contains(document.activeElement)) {
      (back.querySelector<HTMLElement>("input, select, textarea, button") ?? back).focus?.();
    }
  }, 0);
  const mo = new MutationObserver(() => {
    if (!back.isConnected) {
      mo.disconnect();
      if (prev?.isConnected) prev.focus();
    }
  });
  mo.observe(document.body, { childList: true });
}

interface ConfirmOpts {
  title?: string;
  okLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  trash?: boolean; // Lösch-Dialog: Papierkorb-Icon (rot) im OK-Button
}

/**
 * Kleiner modaler Dialog im Stil der Arbeitsbereich-Dialoge (plan-create). Er hängt in der
 * .workspace-shell, falls vorhanden, und übernimmt so deren Palette; sonst im body mit .ws-palette.
 * Gibt beim Schließen den Fokus an das vorher fokussierte Element zurück.
 */
function smallDialog(inner: string): { dialog: HTMLDialogElement; finish: () => void } {
  const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = document.createElement("dialog");
  dialog.className = "plan-create app-dialog";
  const shell = document.querySelector(".workspace-shell");
  // Ohne Arbeitsfläche (Planeditor, öffentliche Ansicht) bzw. aus einem Palette-Dialog heraus: Palette direkt setzen
  if (!shell || prev?.closest("dialog.ws-palette")) dialog.classList.add("ws-palette");
  dialog.innerHTML = inner;
  (shell ?? document.body).append(dialog);
  const finish = () => {
    if (dialog.open) dialog.close();
    dialog.remove();
    if (prev?.isConnected) prev.focus();
  };
  return { dialog, finish };
}

export interface FormDialogOpts {
  title: string;
  /** Inhalt des Rumpfes; Felder als `.field` (Label + Eingabe) */
  body: string;
  /** Beschriftung der Hauptaktion rechts; weglassen = nur „Schließen“ */
  okLabel?: string;
  okIcon?: string;
  danger?: boolean;
  /** statt „Abbrechen“ links, z. B. „Schließen“ */
  cancelLabel?: string;
  cls?: string;
}

/**
 * Gemeinsames Formular-Fenster im Stil der Arbeitsbereich-Dialoge (plan-create): Kopf mit Titel und ✕,
 * Rumpf, Fußzeile mit „Abbrechen“ links und der Aktion rechts. Der Aufrufer hängt sich an `submit` (Aktion)
 * und `close` (Aufräumen) und öffnet nichts selbst: Das Fenster ist schon modal geöffnet.
 * Esc, ✕, „Abbrechen“ und Klick daneben schließen; der Fokus geht an den Auslöser zurück.
 */
export function formDialog(o: FormDialogOpts): { dialog: HTMLDialogElement; form: HTMLFormElement; ok: HTMLButtonElement | null; close: () => void } {
  const id = `app-dlg-${++dialogSeq}`;
  const { dialog, finish } = smallDialog(`<form class="plan-create-form" novalidate>
      <header class="plan-create-head"><h2 id="${id}-t">${esc(o.title)}</h2>
        <button type="button" class="icon-btn" data-c aria-label="${t("common.close")}" title="${t("common.close")}">${icon("x", 18)}</button>
      </header>
      <div class="plan-create-body app-dialog-body project-create-fields">${o.body}</div>
      <footer class="plan-create-foot">
        <button type="button" data-c>${esc(o.cancelLabel ?? (o.okLabel ? t("common.cancel") : t("common.close")))}</button>
        ${o.okLabel ? `<button type="submit" class="${o.danger ? "danger" : "primary"}" data-ok>${o.okIcon ? icon(o.okIcon, 16) + " " : ""}${esc(o.okLabel)}</button>` : ""}
      </footer></form>`);
  dialog.classList.add("form-dialog");
  if (o.cls) dialog.classList.add(...o.cls.split(" "));
  dialog.setAttribute("aria-labelledby", `${id}-t`);
  const close = () => finish();
  dialog.addEventListener("close", finish);
  dialog.addEventListener("mousedown", (e) => e.target === dialog && close());
  dialog.querySelectorAll("[data-c]").forEach((b) => b.addEventListener("click", close));
  dialog.showModal();
  dialog.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea")?.focus();
  return { dialog, form: dialog.querySelector("form")!, ok: dialog.querySelector<HTMLButtonElement>("[data-ok]"), close };
}

let dialogSeq = 0;

export function confirmDialog(message: string, opts: ConfirmOpts = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const id = `app-dlg-${++dialogSeq}`;
    const { dialog, finish } = smallDialog(`<form class="plan-create-form" method="dialog">
      ${opts.title ? `<header class="plan-create-head"><h2 id="${id}-t"></h2></header>` : ""}
      <div class="plan-create-body app-dialog-body"><p class="app-dialog-msg" id="${id}-m"></p></div>
      <footer class="plan-create-foot">
        <button type="button" data-c>${esc(opts.cancelLabel ?? t("common.cancel"))}</button>
        <button type="button" class="${opts.danger ? "danger" : "primary"}" data-ok>${opts.trash ? icon("trash", 16) + " " : ""}${esc(opts.okLabel ?? t("common.ok"))}</button>
      </footer></form>`);
    if (opts.title) dialog.querySelector(`#${id}-t`)!.textContent = opts.title;
    dialog.querySelector(`#${id}-m`)!.textContent = message;
    dialog.setAttribute("aria-labelledby", opts.title ? `${id}-t` : `${id}-m`);
    if (opts.title) dialog.setAttribute("aria-describedby", `${id}-m`);
    const cancel = dialog.querySelector<HTMLButtonElement>("[data-c]")!;
    const ok = dialog.querySelector<HTMLButtonElement>("[data-ok]")!;
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      finish();
      resolve(v);
    };
    dialog.addEventListener("keydown", (e) => {
      // Enter bestätigt (außer auf „Abbrechen"); verhindert, dass der Tastendruck nach dem
      // Schließen den Auslöser erneut betätigt.
      if (e.key === "Enter" && document.activeElement !== cancel) {
        e.preventDefault();
        done(true);
      }
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      done(false);
    });
    dialog.addEventListener("mousedown", (e) => e.target === dialog && done(false));
    cancel.addEventListener("click", () => done(false));
    ok.addEventListener("click", () => done(true));
    dialog.showModal();
    ok.focus();
  });
}

interface PromptOpts {
  title?: string;
  value?: string;
  okLabel?: string;
  placeholder?: string;
  /** Pflichtangabe: kein Abbrechen, Esc/Klick daneben schließen nicht, leere Eingabe wird nicht gesendet */
  required?: boolean;
}

export function promptDialog(message: string, opts: PromptOpts = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const id = `app-dlg-${++dialogSeq}`;
    const { dialog, finish } = smallDialog(`<form class="plan-create-form" method="dialog">
      ${opts.title ? `<header class="plan-create-head"><h2 id="${id}-t"></h2></header>` : ""}
      <div class="plan-create-body app-dialog-body project-create-fields">
        <div class="field"><label for="${id}-in" id="${id}-m"></label><input id="${id}-in" autocomplete="off" /></div>
      </div>
      <footer class="plan-create-foot">
        ${opts.required ? "" : `<button type="button" data-c>${esc(t("common.cancel"))}</button>`}
        <button type="submit" class="primary" data-ok>${esc(opts.okLabel ?? t("common.ok"))}</button>
      </footer></form>`);
    if (opts.title) dialog.querySelector(`#${id}-t`)!.textContent = opts.title;
    dialog.querySelector(`#${id}-m`)!.textContent = message;
    dialog.setAttribute("aria-labelledby", opts.title ? `${id}-t` : `${id}-m`);
    const inp = dialog.querySelector<HTMLInputElement>(`#${id}-in`)!;
    inp.value = opts.value ?? "";
    if (opts.placeholder) inp.placeholder = opts.placeholder;
    let settled = false;
    const done = (v: string | null) => {
      if (settled) return;
      settled = true;
      finish();
      resolve(v);
    };
    dialog.querySelector("form")!.addEventListener("submit", (e) => {
      // Enter im Feld sendet; preventDefault, damit der Auslöser den Tastendruck nicht erneut erhält
      e.preventDefault();
      if (opts.required && !inp.value.trim()) return;
      done(inp.value);
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      if (!opts.required) done(null);
    });
    dialog.addEventListener("mousedown", (e) => e.target === dialog && !opts.required && done(null));
    dialog.querySelector("[data-c]")?.addEventListener("click", () => done(null));
    dialog.showModal();
    inp.focus();
    inp.select();
  });
}
