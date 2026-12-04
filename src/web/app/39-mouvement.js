// ── Mouvement : rendre visibles les changements qui comptent, sans rejouer à chaque mise à jour ──
// Le fil et la fiche sont redessinés à chaque état : une animation CSS simple repartirait en boucle.
// Ici, un élément n'est animé que s'il vient d'apparaître ou de changer (sa clé et sa valeur).
// Démarrage, passage de relais, attente d'un accord, arrivée d'un résultat. Mouvement réduit : rien
// ne bouge, et rien n'est caché (l'état final est celui affiché ; l'animation ne fait que l'amener).

const motionSeen = new Map();
let motionPrimed = false;

/** Les éléments suivis : [élément, clé, valeur, genre de mouvement à l'apparition, genre au changement]. */
function motionTargets() {
  const out = [];
  for (const el of document.querySelectorAll(".mission-card[data-mission]")) out.push([el, `carte:${el.dataset.mission}`, el.dataset.tone, "start", "change"]);
  for (const el of document.querySelectorAll(".mission-summary")) out.push([el, `fiche:${el.closest("[data-dev]")?.dataset.dev}`, el.dataset.tone, "start", "change"]);
  const live = document.querySelector("#thread .work-live");
  if (live) out.push([live, "travail", live.querySelector(".work-live-what")?.textContent ?? "", "start", "relay"]);
  for (const el of document.querySelectorAll("[data-dev-progress]")) out.push([el, `progres:${el.closest("[data-dev]")?.dataset.dev}`, el.textContent, "start", "relay"]);
  for (const el of document.querySelectorAll("#thread .work[data-work]")) out.push([el, `resultat:${el.dataset.work}`, "", "result", null]);
  const bar = document.getElementById("ask-bar");
  if (bar && !bar.hidden) out.push([bar, "accord", bar.dataset.key ?? "", "ask", "ask"]);
  return out;
}

function markMotion() {
  const full = document.documentElement.dataset.motion === "full";
  const now = new Map();
  for (const [el, key, value, appear, change] of motionTargets()) {
    now.set(key, value);
    if (!full || !motionPrimed) continue;
    const kind = !motionSeen.has(key) ? appear : motionSeen.get(key) !== value ? change : null;
    if (kind) el.dataset.enter = kind;
  }
  // Une clé disparue puis revenue (le bandeau d'accord, la ligne de travail) rejoue son apparition.
  motionSeen.clear();
  for (const [k, v] of now) motionSeen.set(k, v);
  motionPrimed = true;
}

document.addEventListener("animationend", (e) => {
  if (e.target.dataset?.enter) delete e.target.dataset.enter;
});
