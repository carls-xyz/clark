// ── Bulles de la conversation : couleur, opacité, arrondi, espacement (Réglages › Toi et Clark) ──
// Gardé sur cet appareil (localStorage), appliqué par des variables CSS posées sur :root par le CSSOM :
// la CSP interdit les attributs style en ligne, pas el.style.setProperty.
// La couleur du texte n'est jamais choisie à la main : elle est calculée pour rester lisible
// (contraste d'au moins 4,5:1) sur la bulle telle qu'elle apparaît, fond de page compris.

const BUBBLE_KEY = "clark.bulles";
// Des teintes douces, les mêmes que celles du fond ASCII ; « neutre » suit le papier du thème.
const BUBBLE_COLORS = [
  ["accent", "Accent"],
  ["neutre", "Neutre"],
  ["ambre", "Ambre"],
  ["corail", "Corail"],
  ["mousse", "Mousse"],
  ["sarcelle", "Sarcelle"],
  ["cobalt", "Cobalt"],
  ["lilas", "Lilas"],
];
const BUBBLE_HEX = { ambre: "#d08a2c", corail: "#d9694f", mousse: "#6f9a52", sarcelle: "#2f9a95", cobalt: "#4a72d6", lilas: "#9a7bd1" };
// Bornes : en dessous de 40 % le fond de la page traverse trop la bulle pour lire confortablement.
const BUBBLE_ALPHA = [40, 100];
const BUBBLE_RADIUS = [0, 28];
const BUBBLE_GAP = [8, 40];
// Par défaut, les bulles d'Astryx : les deux sur le remplissage neutre, arrondi « chat » de 28 px.
const BUBBLE_DEFAULTS = { toi: { color: "neutre", alpha: 100 }, clark: { color: "neutre", alpha: 100 }, radius: 28, gap: 20 };

const clampNum = (v, [lo, hi], fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const validBubbleColor = (c, fallback) => (BUBBLE_COLORS.some(([k]) => k === c) || /^#[0-9a-f]{6}$/i.test(String(c)) ? String(c).toLowerCase() : fallback);

/** Les réglages lus et nettoyés : une valeur abîmée ou hors bornes retombe sur celle de départ. */
function readBubbles() {
  let raw = {};
  try {
    raw = JSON.parse(localStorage.getItem(BUBBLE_KEY) ?? "{}") ?? {};
  } catch {}
  const D = BUBBLE_DEFAULTS;
  const side = (k) => ({ color: validBubbleColor(raw[k]?.color, D[k].color), alpha: clampNum(raw[k]?.alpha, BUBBLE_ALPHA, D[k].alpha) });
  return { toi: side("toi"), clark: side("clark"), radius: clampNum(raw.radius, BUBBLE_RADIUS, D.radius), gap: clampNum(raw.gap, BUBBLE_GAP, D.gap) };
}

const sameBubbleSide = (a, b) => a.color === b.color && a.alpha === b.alpha;
const bubblesAreDefault = (b) =>
  sameBubbleSide(b.toi, BUBBLE_DEFAULTS.toi) && sameBubbleSide(b.clark, BUBBLE_DEFAULTS.clark) && b.radius === BUBBLE_DEFAULTS.radius && b.gap === BUBBLE_DEFAULTS.gap;

function writeBubbles(b) {
  try {
    if (bubblesAreDefault(b)) localStorage.removeItem(BUBBLE_KEY);
    else localStorage.setItem(BUBBLE_KEY, JSON.stringify(b));
  } catch {}
}

// ── Couleurs : du hex à la luminance, pour choisir l'encre lisible ──

function parseColor(s) {
  s = String(s).trim();
  let m = s.match(/^#([0-9a-f]{3})$/i);
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16));
  m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
  if (m) return [m[1], m[2], m[3]].map(Number);
  return null;
}

function luminance([r, g, b]) {
  const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** La bulle telle qu'on la voit : sa couleur posée sur le fond de la page avec son opacité. */
const blendOver = (fg, bg, alpha) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));

/** L'encre la plus lisible sur cette couleur : l'encre du papier ou le blanc, sinon le noir pur. */
function readableInk(rgb) {
  const inks = ["#ffffff", "#1c1b18"].map((h) => [h, contrastRatio(parseColor(h), rgb)]).sort((a, b) => b[1] - a[1]);
  if (inks[0][1] >= 4.5) return inks[0][0];
  return contrastRatio([0, 0, 0], rgb) > inks[0][1] ? "#000000" : inks[0][0];
}

const BUBBLE_PROPS = ["--bulle-toi-bg", "--bulle-toi-text", "--bulle-clark-bg", "--bulle-clark-text", "--bulle-clark-link", "--bulle-clark-code", "--bulle-r", "--msg-gap"];

/** Pose (ou retire) les variables des bulles sur :root, pour le thème affiché maintenant. */
function applyBubbles(b = readBubbles()) {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const token = (name) => parseColor(css.getPropertyValue(name)) ?? [128, 128, 128];
  const page = token("--bg");
  const set = (prop, value) => (value === null ? root.style.removeProperty(prop) : root.style.setProperty(prop, value));
  for (const [side, base] of [["toi", "--surface-2"], ["clark", "--surface-2"]]) {
    const { color, alpha } = b[side];
    if (sameBubbleSide(b[side], BUBBLE_DEFAULTS[side])) {
      for (const p of ["bg", "text", "link", "code"]) set(`--bulle-${side}-${p}`, null);
      continue;
    }
    const rgb = color === "accent" ? token("--accent") : color === "neutre" ? token(base) : parseColor(BUBBLE_HEX[color] ?? color);
    const ink = readableInk(blendOver(rgb, page, alpha / 100));
    set(`--bulle-${side}-bg`, `rgb(${rgb.join(" ")} / ${alpha / 100})`);
    set(`--bulle-${side}-text`, ink);
    // Chez Clark, les liens et le code prennent l'encre de la bulle : le bleu des liens n'est pas lisible sur toutes les teintes.
    if (side === "clark") {
      set("--bulle-clark-link", ink);
      set("--bulle-clark-code", `color-mix(in srgb, ${ink} 12%, transparent)`);
    }
  }
  set("--bulle-r", b.radius === BUBBLE_DEFAULTS.radius ? null : `${b.radius}px`);
  set("--msg-gap", b.gap === BUBBLE_DEFAULTS.gap ? null : `${b.gap}px`);
}

// ── Réglages : la rubrique « Bulles de la conversation » ──

function bubbleSideControls(side, label, b) {
  const cur = b[side];
  const custom = !BUBBLE_COLORS.some(([k]) => k === cur.color);
  return `<div class="set-line bulle-row" data-bulle-side="${side}">
      <div class="set-text"><span class="set-label" id="lbl-bulle-${side}">${label}</span></div>
      <fieldset class="fond-colors" aria-labelledby="lbl-bulle-${side}">${BUBBLE_COLORS.map(
        ([k, l]) => `<label class="fond-swatch" title="${l}"><input type="radio" name="bulle-${side}" value="${k}" data-bulle-color="${side}"${cur.color === k ? " checked" : ""} /><span class="fond-dot bulle-dot" data-couleur="${k}" data-bulle-dot="${side}" aria-hidden="true"></span><span class="visually-hidden">${l}</span></label>`,
      ).join("")}<label class="fond-swatch bulle-custom" title="Autre couleur"><input type="color" value="${custom ? cur.color : "#7a7a7a"}" data-bulle-custom="${side}"${custom ? " data-on" : ""} /><span class="fond-dot bulle-custom-dot" data-bulle-custom-dot="${side}" aria-hidden="true">+</span><span class="visually-hidden">Autre couleur</span></label></fieldset>
    </div>
    <div class="set-line bulle-row">
      <label class="set-label bulle-sub" for="bulle-${side}-alpha">Opacité</label>
      <span class="bulle-range"><input type="range" id="bulle-${side}-alpha" min="${BUBBLE_ALPHA[0]}" max="${BUBBLE_ALPHA[1]}" step="5" value="${cur.alpha}" data-bulle-alpha="${side}" /><output for="bulle-${side}-alpha">${cur.alpha} %</output></span>
    </div>`;
}

function buildBubbles() {
  const b = readBubbles();
  return `<div class="card set-group" data-setting-row="bulles">
      <div class="set-line set-line-wide">
        <div class="set-text"><span class="set-label">Aperçu</span><p class="quiet field-hint">Les changements s'appliquent tout de suite à la conversation. Gardés sur cet appareil.</p></div>
        <div class="bulle-apercu" aria-hidden="true">
          <div class="msg user"><div class="bubble">Tu peux relire la PR avant ce soir ?</div></div>
          <article class="msg clark"><span class="msg-avatar">${sprite("clark", { size: 26 })}</span><div class="msg-body"><div class="prose"><p>Oui : deux remarques sur <code>web.ts</code>, et un <a href="#reglages/toi" tabindex="-1">lien vers la PR</a>.</p></div></div></article>
          <article class="msg clark cont"><span class="msg-avatar"></span><div class="msg-body"><div class="prose"><p>Le reste est prêt.</p></div></div></article>
        </div>
      </div>
      ${bubbleSideControls("toi", "Tes bulles", b)}
      ${bubbleSideControls("clark", "Celles de Clark", b)}
      <div class="set-line bulle-row">
        <label class="set-label" for="bulle-radius">Arrondi</label>
        <span class="bulle-range"><input type="range" id="bulle-radius" min="${BUBBLE_RADIUS[0]}" max="${BUBBLE_RADIUS[1]}" step="2" value="${b.radius}" data-bulle-radius /><output for="bulle-radius">${b.radius} px</output></span>
      </div>
      <div class="set-line bulle-row">
        <label class="set-label" for="bulle-gap">Espace entre les messages</label>
        <span class="bulle-range"><input type="range" id="bulle-gap" min="${BUBBLE_GAP[0]}" max="${BUBBLE_GAP[1]}" step="2" value="${b.gap}" data-bulle-gap /><output for="bulle-gap">${b.gap} px</output></span>
      </div>
      <div class="set-line bulle-reset"${bubblesAreDefault(b) ? " hidden" : ""}>
        <button type="button" class="btn secondary" data-bulle-reset>Revenir à la valeur de départ</button>
      </div>
    </div>`;
}

/** Un changement dans la rubrique : enregistrer, appliquer, mettre les libellés à jour. Rend vrai s'il était pour elle. */
function onBubbleInput(t) {
  const card = t.closest?.('[data-setting-row="bulles"]');
  if (!card) return false;
  const b = readBubbles();
  if (t.matches("[data-bulle-color]")) {
    b[t.dataset.bulleColor].color = t.value;
    card.querySelector(`[data-bulle-custom="${t.dataset.bulleColor}"]`)?.removeAttribute("data-on");
  } else if (t.matches("[data-bulle-custom]")) {
    const side = t.dataset.bulleCustom;
    b[side].color = validBubbleColor(t.value, b[side].color);
    t.setAttribute("data-on", "");
    card.querySelectorAll(`[data-bulle-color="${side}"]`).forEach((r) => (r.checked = false));
  } else if (t.matches("[data-bulle-alpha]")) b[t.dataset.bulleAlpha].alpha = clampNum(t.value, BUBBLE_ALPHA, 100);
  else if (t.matches("[data-bulle-radius]")) b.radius = clampNum(t.value, BUBBLE_RADIUS, BUBBLE_DEFAULTS.radius);
  else if (t.matches("[data-bulle-gap]")) b.gap = clampNum(t.value, BUBBLE_GAP, BUBBLE_DEFAULTS.gap);
  else if (!t.matches("[data-bulle-reset]")) return false;
  if (t.matches("[data-bulle-reset]")) Object.assign(b, structuredClone(BUBBLE_DEFAULTS));
  writeBubbles(b);
  applyBubbles(b);
  syncBubbleCard(card, b);
  return true;
}

/** La pastille « Autre couleur » prend la couleur choisie (par le CSSOM : la CSP refuse style=""). */
function paintCustomDots(card, b) {
  for (const side of ["toi", "clark"]) {
    const dot = card.querySelector(`[data-bulle-custom-dot="${side}"]`);
    if (!dot) continue;
    const custom = !BUBBLE_COLORS.some(([k]) => k === b[side].color);
    if (custom) dot.style.setProperty("background", b[side].color);
    else dot.style.removeProperty("background");
    dot.classList.toggle("is-set", custom);
  }
}

function syncBubbleCard(card, b) {
  paintCustomDots(card, b);
  for (const side of ["toi", "clark"]) {
    const custom = !BUBBLE_COLORS.some(([k]) => k === b[side].color);
    card.querySelectorAll(`[data-bulle-color="${side}"]`).forEach((r) => (r.checked = r.value === b[side].color));
    const picker = card.querySelector(`[data-bulle-custom="${side}"]`);
    if (picker) picker.toggleAttribute("data-on", custom);
    const range = card.querySelector(`[data-bulle-alpha="${side}"]`);
    range.value = b[side].alpha;
    range.nextElementSibling.textContent = `${b[side].alpha} %`;
  }
  const radius = card.querySelector("[data-bulle-radius]");
  radius.value = b.radius;
  radius.nextElementSibling.textContent = `${b.radius} px`;
  const gap = card.querySelector("[data-bulle-gap]");
  gap.value = b.gap;
  gap.nextElementSibling.textContent = `${b.gap} px`;
  // Le bouton disparaît une fois tout revenu au départ : le focus passe d'abord à la première pastille.
  if (bubblesAreDefault(b) && document.activeElement?.matches?.("[data-bulle-reset]")) card.querySelector("[data-bulle-color]:checked")?.focus();
  card.querySelector(".bulle-reset").hidden = bubblesAreDefault(b);
}

// Les curseurs s'appliquent pendant qu'on les fait glisser, pas seulement au lâcher.
document.addEventListener("input", (e) => {
  if (e.target.matches?.('input[type="range"][data-bulle-alpha], input[type="range"][data-bulle-radius], input[type="range"][data-bulle-gap], input[type="color"][data-bulle-custom]')) onBubbleInput(e.target);
});
document.addEventListener("click", (e) => {
  const reset = e.target.closest?.("[data-bulle-reset]");
  if (reset) onBubbleInput(reset);
});
// Le thème change les couleurs « accent » et « neutre », et l'encre lisible : on recalcule.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyBubbles());
applyBubbles();
