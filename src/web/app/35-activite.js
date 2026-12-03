// ── Activité : ce que les agents font, tour par tour, pour une tâche dev ou une conversation ──
// La discussion garde les messages ; ici, chaque exécution d'agent (un « tour ») avec ses étapes, en direct.

let activityOpen = false;
try {
  // Sur petit écran, le tiroir couvre la page : il ne se rouvre pas tout seul au chargement.
  activityOpen = localStorage.getItem("clark.activity") === "open" && !matchMedia("(max-width: 900px)").matches;
} catch {}
let actFilter = "tout";
let activityData = null; // { key, rounds }
let activityAt = 0;
let activityLoading = false;
const activityOutputs = new Map(); // étape → sa sortie (chargée à l'ouverture)
const activityToggled = new Map(); // tour → ouvert ou fermé par l'utilisateur

const ACTIVITY_FILTERS = [
  ["tout", "Tout"],
  ["commande", "Commandes"],
  ["fichier", "Fichiers"],
  ["test", "Tests"],
];
const ACTIVITY_WHAT = { travail: "travail", question: "question", relecture: "relecture", conversation: "réponse", mission: "mission" };
const ACTIVITY_ROUND = { running: "en cours", queued: "en attente", done: "fini", failed: "arrêté", needs_check: "à vérifier" };
const ACTIVITY_STEP = { running: "en cours", done: "fait", error: "erreur", denied: "refusé", expired: "expiré", awaiting_approval: "attend ton accord", unknown: "sans résultat" };

/** Ce dont on montre l'activité : la tâche dev affichée, ou la conversation ouverte. */
function activityContext() {
  const dev = location.hash.match(/^#dev\/(\d+)/);
  if (view === "detail" && dev) return { key: `dev:${dev[1]}`, query: `dev=${dev[1]}` };
  const conv = view === "chat" ? (pastId ?? state?.conversationId) : null;
  return conv ? { key: `conv:${conv}`, query: `conversation=${conv}` } : null;
}

const activityMatch = (s) =>
  actFilter === "tout" ||
  (actFilter === "commande" && s.kind === "commande") ||
  (actFilter === "fichier" && (s.kind === "fichier" || s.kind === "code")) ||
  (actFilter === "test" && s.kind === "commande" && /\b(test|tests|tsc|typecheck|lint|build|vitest|jest|pytest)\b/i.test(s.text));

function activityWho(r) {
  if (r.agent) return contactOf(r.agent)?.name ?? r.agent;
  return r.engine ? (ENGINE_NAMES[r.engine] ?? r.engine) : "Clark";
}

function activityStep(s) {
  const line = `${stepIcon(s.kind)}<span class="t" title="${esc(s.text)}">${esc(s.text)}</span><span class="s">${s.selfApproved ? "autorisé seul · " : ""}${ACTIVITY_STEP[s.status] ?? esc(s.status)}</span>`;
  if (!s.output) return `<li class="act-step" data-status="${esc(s.status)}" data-kind="${esc(s.kind)}"><div class="act-line">${line}</div></li>`;
  const out = activityOutputs.get(s.id);
  return `<li class="act-step" data-status="${esc(s.status)}" data-kind="${esc(s.kind)}"><details data-act-step="${s.id}"${out !== undefined ? " open" : ""}><summary class="act-line">${line}</summary><pre class="act-out">${out === undefined ? "" : out === null ? "Chargement…" : esc(out)}</pre></details></li>`;
}

function paintActivity() {
  const panel = $("#activity");
  panel.querySelector(".activity-filters").innerHTML = ACTIVITY_FILTERS.map(([k, l]) => `<button type="button" class="chip" data-activity-filter="${k}" aria-pressed="${k === actFilter}">${l}</button>`).join("");
  const body = $("#activity-body");
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
  const rounds = activityData?.rounds ?? [];
  if (!rounds.length) {
    body.innerHTML = `<p class="quiet act-empty">${activityLoading ? "Chargement…" : "Rien encore : l'activité des agents s'affichera ici."}</p>`;
    return;
  }
  body.innerHTML = rounds
    .map((r, i) => {
      const steps = r.steps.filter(activityMatch);
      const open = activityToggled.has(r.id) ? activityToggled.get(r.id) : i >= rounds.length - 2 || r.status === "running";
      const when = time(new Date(`${r.at.replace(" ", "T")}Z`));
      return `<details class="act-round" data-act-round="${r.id}" data-status="${esc(r.status)}"${open ? " open" : ""}>
        <summary><span class="act-who">${esc(activityWho(r))}</span><span class="quiet"> · ${ACTIVITY_WHAT[r.what] ?? esc(r.what)} · ${when} · ${ACTIVITY_ROUND[r.status] ?? esc(r.status)} · ${r.steps.length} action${r.steps.length > 1 ? "s" : ""}</span></summary>
        ${r.trigger ? `<p class="act-trigger">Suite à : « ${esc(r.trigger)} »</p>` : ""}
        ${steps.length ? `<ol class="act-steps">${steps.map(activityStep).join("")}</ol>` : `<p class="quiet act-none">${r.steps.length ? "Rien pour ce filtre." : "Aucune action."}</p>`}
      </details>`;
    })
    .join("");
  if (nearBottom) body.scrollTop = body.scrollHeight;
}

async function loadActivity(force = false) {
  const ctx = activityContext();
  if (!activityOpen || !ctx) return;
  const changed = activityData?.key !== ctx.key;
  if (!force && !changed && Date.now() - activityAt < 1500) return;
  if (activityLoading) return;
  activityLoading = true;
  activityAt = Date.now();
  if (changed) {
    activityData = { key: ctx.key, rounds: [] };
    activityToggled.clear();
    paintActivity();
  }
  try {
    const r = await fetch(`/api/agent-activity?${ctx.query}`);
    if (r.ok && activityContext()?.key === ctx.key) activityData = { key: ctx.key, rounds: (await r.json()).rounds ?? [] };
  } catch {}
  activityLoading = false;
  if (activityContext()?.key === ctx.key) paintActivity();
}

/** Appelé à chaque rafraîchissement de la page : le bouton, le panneau, et les données si elles ont pu bouger. */
function renderActPanel() {
  const ctx = activityContext();
  for (const b of document.querySelectorAll("[data-activity-toggle]")) {
    b.hidden = !ctx;
    b.setAttribute("aria-pressed", String(Boolean(activityOpen && ctx)));
  }
  const shown = Boolean(activityOpen && ctx);
  $("#activity").hidden = !shown;
  if (shown) $("#app").dataset.activity = "open";
  else delete $("#app").dataset.activity;
  if (shown) void loadActivity();
}

function setActivityOpen(open) {
  activityOpen = open;
  try {
    localStorage.setItem("clark.activity", open ? "open" : "closed");
  } catch {}
  renderActPanel();
  if (open) void loadActivity(true);
}

document.addEventListener("click", (e) => {
  if (e.target.closest("[data-activity-toggle]")) return setActivityOpen(!activityOpen);
  if (e.target.closest("[data-activity-open]")) return setActivityOpen(true);
  if (e.target.closest("[data-activity-close]")) return setActivityOpen(false);
  const f = e.target.closest("[data-activity-filter]");
  if (f) {
    actFilter = f.dataset.activityFilter;
    paintActivity();
  }
});

// Ouvrir un tour ou une étape : retenu, et la sortie de l'étape chargée à la demande.
document.addEventListener(
  "toggle",
  async (e) => {
    const round = e.target.closest?.("[data-act-round]");
    if (round && e.target === round) activityToggled.set(Number(round.dataset.actRound), round.open);
    const step = e.target.matches?.("[data-act-step]") ? e.target : null;
    if (!step) return;
    const id = Number(step.dataset.actStep);
    if (!step.open) return activityOutputs.delete(id);
    if (activityOutputs.has(id)) return;
    activityOutputs.set(id, null);
    step.querySelector(".act-out").textContent = "Chargement…";
    try {
      const r = await fetch(`/api/agent-activity/steps/${id}`);
      const o = r.ok ? await r.json() : null;
      activityOutputs.set(id, o?.output?.trim() || "Aucune sortie.");
    } catch {
      activityOutputs.set(id, "Sortie indisponible.");
    }
    const live = document.querySelector(`[data-act-step="${id}"] .act-out`);
    if (live) live.textContent = activityOutputs.get(id);
  },
  true,
);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && activityOpen && !$("#activity").hidden && matchMedia("(max-width: 900px)").matches) setActivityOpen(false);
});

window.addEventListener("hashchange", () => setTimeout(renderActPanel, 0));
