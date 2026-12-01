// ── Lentille de verre des Réglages : une pilule de verre qui suit la souris le long des rubriques ──
// Elle floute ce qui est dessous et montre, net et agrandi, le nom de la rubrique qu'elle traverse ;
// sans souris dessus, elle se pose sur la rubrique ouverte. Grand écran et souris seulement ; avec
// « Réduire les animations », elle se pose sans glisser. Tout l'état vit sur la barre elle-même
// (ce fichier peut être lu après le premier rendu des Réglages).

/** Pose (ou repose) la lentille sur la barre des rubriques, après chaque rendu de la barre. */
function mountSettingsLens(nav) {
  if (!nav || !window.matchMedia("(min-width: 901px) and (pointer: fine)").matches) {
    nav?.classList.remove("has-lens");
    return;
  }
  nav.classList.add("has-lens");
  const lens = document.createElement("span");
  lens.className = "glass-lens";
  lens.setAttribute("aria-hidden", "true");
  const inner = document.createElement("span");
  inner.className = "glass-lens-inner";
  // Le contenu agrandi : une copie des rubriques, inerte (ni lien, ni focus, ni lecteur d'écran).
  for (const a of nav.querySelectorAll(":scope > a")) {
    const c = document.createElement("span");
    c.className = `glass-lens-item${a.getAttribute("aria-current") === "page" ? " is-current" : ""}`;
    c.innerHTML = a.innerHTML;
    c.style.top = `${a.offsetTop}px`;
    c.style.left = `${a.offsetLeft}px`;
    c.style.width = `${a.offsetWidth}px`;
    c.style.height = `${a.offsetHeight}px`;
    inner.append(c);
  }
  lens.append(inner);
  nav.append(lens);
  const s = nav.lensState ?? (nav.lensState = { y: null, target: null, raf: 0, pointer: null });
  s.lens = lens;
  s.inner = inner;
  if (!nav.lensWired) wireSettingsLens(nav);
  // Première pose (ou après un rendu) : sur la rubrique survolée si la souris est là, sinon sur l'ouverte.
  settingsLensAim(nav, s.pointer);
  if (s.y === null) s.y = s.target;
  settingsLensDraw(nav);
}

function settingsLensReduced() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** La hauteur et la largeur de la lentille : celles d'une rubrique, un peu plus large. */
function settingsLensBox(nav) {
  const a = nav.querySelector(":scope > a");
  return { h: (a?.offsetHeight ?? 48) + 6, w: nav.clientWidth - 12, x: 6 };
}

/** Où la lentille doit aller : sous la souris (bornée à la barre), ou sur la rubrique ouverte (ou qui a le focus). */
function settingsLensAim(nav, pointerY) {
  const s = nav.lensState;
  const { h } = settingsLensBox(nav);
  const links = [...nav.querySelectorAll(":scope > a")];
  if (!links.length) return;
  const first = links[0].offsetTop - 3;
  const last = links.at(-1).offsetTop + links.at(-1).offsetHeight + 3 - h;
  if (pointerY !== null && pointerY !== undefined) {
    s.target = Math.min(last, Math.max(first, pointerY - h / 2));
    return;
  }
  const on = nav.querySelector(":scope > a:focus-visible") ?? nav.querySelector(':scope > a[aria-current="page"]') ?? links[0];
  s.target = on.offsetTop + on.offsetHeight / 2 - h / 2;
}

/** Une image : la lentille rejoint sa cible en douceur (sans rebond), et son contenu agrandi suit. */
function settingsLensDraw(nav) {
  const s = nav.lensState;
  if (!s?.lens?.isConnected) return;
  cancelAnimationFrame(s.raf);
  const step = () => {
    const gap = s.target - s.y;
    s.y = settingsLensReduced() || Math.abs(gap) < 0.3 ? s.target : s.y + gap * 0.22;
    const { h, w, x } = settingsLensBox(nav);
    const scale = 1.1;
    s.lens.style.width = `${w}px`;
    s.lens.style.height = `${h}px`;
    s.lens.style.transform = `translate(${x}px, ${s.y}px)`;
    // Agrandi autour du début des noms (pas du centre) : le texte grandit vers la droite sans être coupé.
    s.inner.style.transformOrigin = `${x + 8}px ${s.y + h / 2}px`;
    s.inner.style.transform = `translate(${-x}px, ${-s.y}px) scale(${scale})`;
    if (s.y !== s.target) s.raf = requestAnimationFrame(step);
  };
  s.raf = requestAnimationFrame(step);
}

function wireSettingsLens(nav) {
  nav.lensWired = true;
  nav.addEventListener("pointermove", (e) => {
    if (!nav.classList.contains("has-lens") || e.pointerType !== "mouse") return;
    const s = nav.lensState;
    s.pointer = e.clientY - nav.getBoundingClientRect().top + nav.scrollTop;
    settingsLensAim(nav, s.pointer);
    settingsLensDraw(nav);
  });
  nav.addEventListener("pointerleave", () => {
    const s = nav.lensState;
    if (!s) return;
    s.pointer = null;
    settingsLensAim(nav, null);
    settingsLensDraw(nav);
  });
  // Au clavier : la lentille va sur la rubrique qui a le focus.
  nav.addEventListener("focusin", () => {
    if (!nav.lensState || nav.lensState.pointer !== null) return;
    settingsLensAim(nav, null);
    settingsLensDraw(nav);
  });
  nav.addEventListener("scroll", () => settingsLensDraw(nav), { passive: true });
  window.addEventListener("resize", () => {
    if ($("#settings-tabs") === nav) renderSettingsLens();
  });
}

/** Après un changement de taille (ou de thème) : la lentille est reconstruite à la bonne mesure. */
function renderSettingsLens() {
  const nav = $("#settings-tabs");
  if (!nav) return;
  nav.querySelector(":scope > .glass-lens")?.remove();
  mountSettingsLens(nav);
}
