// Hinweisleiste, solange ein Admin die App „als Benutzer anzeigen“ nutzt (Impersonate). Immer sichtbar, Beenden mit einem Klick.
import { api, type Me } from "./api";
import { esc } from "./esc";
import { t } from "./i18n";
import { toastError } from "./notify";

const ID = "imp-banner";

export function renderImpersonationBanner(me: Me | null): void {
  document.getElementById(ID)?.remove();
  if (!me?.impersonating_from) return;
  const bar = document.createElement("div");
  bar.id = ID;
  bar.className = "imp-banner";
  bar.setAttribute("role", "status");
  bar.innerHTML = `<span>${esc(t("imp.banner").replace("{name}", me.display_name || me.username).replace("{admin}", me.impersonating_from))}</span>
    <button type="button">${t("imp.stop")}</button>`;
  bar.querySelector("button")!.addEventListener("click", async () => {
    try {
      await api.stopImpersonate();
      location.hash = "#/admin";
      location.reload();
    } catch (e) {
      toastError(e);
    }
  });
  document.body.append(bar);
}
