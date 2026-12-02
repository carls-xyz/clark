// ── Barre de gauche : largeur réglable ──
// On tire sur son bord droit (souris ou doigt), ou on ajuste au clavier avec les flèches.
// Double-clic : retour à la largeur de départ. Grand écran seulement : sur téléphone la barre
// est un tiroir à largeur fixe. La CSP interdit les styles en ligne : la largeur passe par la
// variable --nav-w, posée par le CSSOM.

const navResize = $("#nav-resize");
const NAV_KEY = "clark.nav-w";
const NAV_MIN = 288; // icônes (52px) + des titres encore lisibles
const NAV_MAX = 560;
const NAV_MAIN_MIN = 480; // la conversation garde au moins cette place
const NAV_STEP = 16;
const navDefault = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nav-w")) || 340;

let navWanted = navDefault; // la largeur choisie ; l'affichée peut être plus petite si la fenêtre l'est
const navMax = () => Math.max(NAV_MIN, Math.min(NAV_MAX, window.innerWidth - NAV_MAIN_MIN));
const navClamp = (w) => Math.round(Math.min(navMax(), Math.max(NAV_MIN, w)));

function applyNavWidth() {
  const w = navClamp(navWanted);
  $("#app").style.setProperty("--nav-w", `${w}px`);
  navResize.setAttribute("aria-valuemin", String(NAV_MIN));
  navResize.setAttribute("aria-valuemax", String(navMax()));
  navResize.setAttribute("aria-valuenow", String(w));
  navResize.setAttribute("aria-valuetext", `${w} pixels`);
}

function setNavWidth(w, save = true) {
  navWanted = navClamp(w);
  applyNavWidth();
  if (!save) return;
  try {
    if (navWanted === navDefault) localStorage.removeItem(NAV_KEY);
    else localStorage.setItem(NAV_KEY, String(navWanted));
  } catch {}
}

try {
  const saved = Number(localStorage.getItem(NAV_KEY));
  if (saved > 0) navWanted = saved;
} catch {}
applyNavWidth();
window.addEventListener("resize", applyNavWidth);

let navDrag = null; // { id, x, w }
navResize.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  navResize.setPointerCapture(e.pointerId);
  navDrag = { id: e.pointerId, x: e.clientX, w: $("#sidebar").getBoundingClientRect().width };
  navResize.setAttribute("data-dragging", "");
  $("#app").setAttribute("data-nav-resizing", "");
});
navResize.addEventListener("pointermove", (e) => {
  if (navDrag?.id !== e.pointerId) return;
  navWanted = navClamp(navDrag.w + e.clientX - navDrag.x);
  applyNavWidth();
});
function endNavDrag(e) {
  if (navDrag?.id !== e.pointerId) return;
  navDrag = null;
  navResize.removeAttribute("data-dragging");
  $("#app").removeAttribute("data-nav-resizing");
  setNavWidth(navWanted);
}
navResize.addEventListener("pointerup", endNavDrag);
navResize.addEventListener("pointercancel", endNavDrag);
navResize.addEventListener("lostpointercapture", endNavDrag);

navResize.addEventListener("dblclick", () => setNavWidth(navDefault));

navResize.addEventListener("keydown", (e) => {
  const step = e.shiftKey ? NAV_STEP * 4 : NAV_STEP;
  const current = navClamp(navWanted);
  let next = null;
  if (e.key === "ArrowLeft") next = current - step;
  else if (e.key === "ArrowRight") next = current + step;
  else if (e.key === "Home") next = NAV_MIN;
  else if (e.key === "End") next = navMax();
  else if (e.key === "Enter") next = navDefault;
  if (next === null) return;
  e.preventDefault();
  setNavWidth(next);
});
