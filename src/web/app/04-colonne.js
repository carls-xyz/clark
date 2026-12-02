// ── Colonne : à vérifier, en cours, budget, mémoire ─────────────────────

/**
 * Refuser avec une raison : des raisons rapides, et un champ libre (facultatif) que Clark retient
 * pour ne pas reproposer la même chose. `attr` désigne l'action envoyée par chaque bouton.
 */
function refusePanel(kinds, attr, id) {
  return `<div class="refuse-panel" role="group" aria-label="Pourquoi tu refuses" hidden>
    <label class="visually-hidden" for="refuse-${id}">Pourquoi, en quelques mots (facultatif)</label>
    <input id="refuse-${id}" class="refuse-why" type="text" maxlength="200" placeholder="Pourquoi ? (facultatif, Entrée pour refuser)" autocomplete="off" />
    <div class="card-actions"><span class="quiet refuse-as">Refuser comme :</span>${kinds.map(([k, l]) => `<button type="button" class="btn ghost" ${attr} data-refuse-kind="${k}" data-refuse-label="${esc(l)}">${esc(l)}</button>`).join("")}</div>
  </div>`;
}

/** La raison envoyée : le bouton choisi, puis ce que l'utilisateur a écrit. */
function refuseReason(button) {
  const why = button.closest(".refuse-panel")?.querySelector(".refuse-why")?.value.trim() ?? "";
  const label = button.dataset.refuseLabel ?? "";
  return why ? (button.dataset.refuseKind === "autre" ? why : `${label} : ${why}`) : label;
}

// Entrée dans le champ : le refus part avec ce qui est écrit, comme « Autre raison » (les boutons restent pour une raison rapide).
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || !e.target.classList?.contains("refuse-why") || !e.target.value.trim()) return;
  const send = e.target.closest(".refuse-panel")?.querySelector('[data-refuse-kind="autre"], [data-kind="autre"]');
  if (!send) return;
  e.preventDefault();
  send.click();
});

/** Ouvre ou ferme le panneau de refus d'une carte, focus sur le champ. */
function toggleRefuse(card, opener) {
  const panel = card.querySelector(".refuse-panel");
  if (!panel) return;
  panel.hidden = !panel.hidden;
  opener?.setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) panel.querySelector(".refuse-why")?.focus();
}

/** Une icône par famille d'action (mémoire, coffre, agent, web…), au trait, de la couleur du texte. */
const STEP_ICON = {
  memoire: '<circle cx="8" cy="8" r="5.2"/><path d="M8 5.2v3l2 1.3"/>',
  coffre: '<path d="M4 2.5h6l2.5 2.5v8.5H4z"/><path d="M6.2 7.5h4M6.2 10h4"/>',
  agent: '<circle cx="8" cy="5.5" r="2.4"/><path d="M3.5 13.5c.6-2.4 2.3-3.6 4.5-3.6s3.9 1.2 4.5 3.6"/>',
  web: '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.6 1.7 2.3 3.5 2.3 5.5S9.6 11.8 8 13.5C6.4 11.8 5.7 10 5.7 8S6.4 4.2 8 2.5"/>',
  fichier: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  commande: '<rect x="2.2" y="3" width="11.6" height="10" rx="1.6"/><path d="m4.8 6.5 1.8 1.5-1.8 1.5M8.4 10h2.8"/>',
  mail: '<rect x="2.2" y="3.8" width="11.6" height="8.4" rx="1.4"/><path d="m2.8 4.6 5.2 4 5.2-4"/>',
  agenda: '<rect x="2.5" y="3.5" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3"/>',
  message: '<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>',
  code: '<path d="m5.5 5-3 3 3 3M10.5 5l3 3-3 3"/>',
  autre: '<circle cx="8" cy="8" r="1.4"/>',
};
const stepIcon = (kind) => `<svg class="step-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${STEP_ICON[kind] ?? STEP_ICON.autre}</svg>`;

function renderSteps(steps) {
  const label = { running: "en cours", done: "fait", error: "erreur", denied: "refusé", expired: "expiré", awaiting_approval: "attend ton accord", unknown: "sans résultat" };
  return `<ul class="steps">${steps
    .map(
      (s) => `<li data-status="${s.status}" data-kind="${esc(s.kind ?? "autre")}">
        ${stepIcon(s.kind)}
        <span class="t" title="${esc(s.text)}">${esc(s.text)}</span>
        <span class="s">${label[s.status] ?? s.status}</span>
      </li>`,
    )
    .join("")}</ul>`;
}

const planNames = { plus: "ChatGPT Plus", pro: "ChatGPT Pro", free: "ChatGPT Free", team: "ChatGPT Team", business: "ChatGPT Business", enterprise: "ChatGPT Enterprise", edu: "ChatGPT Edu" };

function resetText(ms) {
  if (!ms) return "remise à zéro : heure inconnue";
  const d = new Date(ms);
  const t = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return sameDay(d, new Date()) ? `remise à zéro à ${t}` : `remise à zéro le ${d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} à ${t}`;
}

/** Quota de l'abonnement ChatGPT : chiffres donnés par Codex, rien d'estimé. */
function renderQuota(q, engine) {
  const head = `<div class="block-head"><h2 class="block-title" id="h-quota">Quota Codex</h2>${q?.plan ? `<span class="block-count">${esc(planNames[q.plan] ?? q.plan)}</span>` : ""}</div>`;
  if (!q || q.windows.length === 0) {
    const why = engine.ready === false ? "Inconnu tant que Clark n'est pas connecté à ChatGPT." : "Codex n'a pas encore donné de chiffres.";
    return `<section class="block" aria-labelledby="h-quota">${head}<p class="quiet">${why}</p></section>`;
  }
  const rows = q.windows
    .map((w) => {
      const pct = Math.round(w.usedPercent);
      const level = q.reached || pct >= 100 ? " full" : pct >= 90 ? " near" : "";
      return `<div class="quota-row">
        <div class="quota-line"><span>${esc(w.label)}</span><span class="quota-pct">${pct} % utilisés</span></div>
        <div class="bar${level}" role="progressbar" aria-label="${esc(w.label)} : part du quota utilisée" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span data-ratio="${pct / 100}"></span></div>
        <p class="quiet">${resetText(w.resetsAt)}</p>
      </div>`;
    })
    .join("");
  const alert = q.reached ? `<p class="quota-alert">Limite atteinte : Clark ne pourra plus répondre avant la remise à zéro.</p>` : "";
  const when = new Date(q.readAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return `<section class="block" aria-labelledby="h-quota">${head}${alert}${rows}<p class="quota-read">lu à ${when}</p></section>`;
}

