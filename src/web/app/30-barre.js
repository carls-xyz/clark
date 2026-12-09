// ── Barre de gauche : Fils et À traiter en haut, le reste derrière « Plus » (menu sur place, et ⌘K) ──

const plusMenu = $("#plus-menu");
const plusOpen = $("#plus-open");

// Deux boutons ouvrent ce menu : « Plus » dans la colonne d'icônes, et dans la carte de la barre dépliée.
let plusInvoker = plusOpen;
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest?.('[popovertarget="plus-menu"]');
  if (b) plusInvoker = b;
});
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.closest?.('[popovertarget="plus-menu"]')) plusInvoker = e.target.closest('[popovertarget="plus-menu"]');
});

/** Le menu s'ouvre à droite du bouton, sans sortir de l'écran. */
function placePlusMenu() {
  const r = plusInvoker.getBoundingClientRect();
  plusMenu.style.left = `${Math.round(r.right + 8)}px`;
  const h = plusMenu.offsetHeight || 320;
  plusMenu.style.top = `${Math.round(Math.max(8, Math.min(r.top - 8, window.innerHeight - h - 8)))}px`;
}
plusMenu.addEventListener("toggle", (e) => {
  const open = e.newState === "open";
  for (const b of document.querySelectorAll('[popovertarget="plus-menu"]')) b.setAttribute("aria-expanded", String(open && b === plusInvoker));
  if (open) {
    placePlusMenu();
    plusMenu.querySelector('.plus-item[aria-current="page"], .plus-item')?.focus();
  }
});
// Un choix ferme le menu (la navigation suit le lien).
plusMenu.addEventListener("click", (e) => {
  if (e.target.closest(".plus-item")) plusMenu.hidePopover();
});
// Flèches haut/bas dans le menu.
plusMenu.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const items = [...plusMenu.querySelectorAll(".plus-item")];
  const i = items.indexOf(document.activeElement);
  items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  e.preventDefault();
});
window.addEventListener("resize", () => plusMenu.matches(":popover-open") && placePlusMenu());

/** La section ouverte : marquée dans le menu, et « Plus » marqué actif quand elle est dedans. */
function markPlus() {
  // Appelée par showView, qui peut tourner avant ce fichier : les éléments sont relus ici.
  const plusOpen = document.getElementById("plus-open");
  const plusMenu = document.getElementById("plus-menu");
  if (!plusOpen || !plusMenu) return;
  const journal = view === "inbox" && inboxMode === "journal";
  const inMenu = ["code", "dashboard", "agents", "ideas", "calendar", "terminal", "health"].includes(view) || journal;
  if (inMenu) plusOpen.setAttribute("aria-current", "page");
  else plusOpen.removeAttribute("aria-current");
  // Le Journal est dans « Plus » : À traiter n'est pas la section ouverte.
  if (journal) document.querySelector('.rail-btn[data-view="inbox"]')?.removeAttribute("aria-current");
  // La carte de la barre : son lien marqué, et « Plus » quand la section ouverte est dans le menu.
  for (const a of document.querySelectorAll(".side-link[data-view]")) {
    const current = a.dataset.view === "inbox-journal" ? journal : a.dataset.view === "inbox" ? view === "inbox" && !journal : a.dataset.view === view;
    if (current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const sidePlus = document.getElementById("side-plus");
  if (sidePlus) {
    if (["dashboard", "agents", "ideas", "calendar", "terminal", "health"].includes(view)) sidePlus.setAttribute("aria-current", "page");
    else sidePlus.removeAttribute("aria-current");
  }
  for (const a of plusMenu.querySelectorAll(".plus-item")) {
    const current = a.dataset.view === "inbox-journal" ? journal : a.dataset.view === view;
    if (current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

/** Sur « Plus » : le total des nombres des sections cachées (code en cours, idées, veilles, terminal, santé). */
function renderPlusCount() {
  const plusOpen = document.getElementById("plus-open");
  const plusMenu = document.getElementById("plus-menu");
  if (!plusOpen || !plusMenu) return;
  let n = 0;
  for (const c of plusMenu.querySelectorAll(".plus-count")) if (!c.hidden) n += Number.parseInt(c.textContent, 10) || 1;
  const badge = $("#plus-count");
  badge.hidden = n === 0;
  badge.textContent = n > 9 ? "9+" : String(n);
  plusOpen.setAttribute("aria-label", n ? `Plus, ${n} nouveauté${n > 1 ? "s" : ""}` : "Plus");
  // Dans la carte, Code a sa propre ligne : son nombre y est montré, et pas compté dans « Plus ».
  const code = plusMenu.querySelector("#code-count");
  const codeN = code && !code.hidden ? Number.parseInt(code.textContent, 10) || 1 : 0;
  const sideCode = document.getElementById("side-code");
  if (sideCode) {
    sideCode.hidden = !codeN;
    sideCode.textContent = codeN ? String(codeN) : "";
  }
  const sideN = n - codeN;
  const sidePlusCount = document.getElementById("side-plus-count");
  if (sidePlusCount) {
    sidePlusCount.hidden = sideN <= 0;
    sidePlusCount.textContent = sideN > 9 ? "9+" : String(sideN);
  }
}
// Les nombres du menu sont mis à jour par leur page (idées, calendrier…) : on suit leurs changements.
new MutationObserver(renderPlusCount).observe(plusMenu, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
renderPlusCount();
