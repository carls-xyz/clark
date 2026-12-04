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

// Sections dépliables : ouvertes ou fermées par l'utilisateur (sinon, Actions ouverte).
const actSections = new Map();
const actSecOpen = (k) => (actSections.has(k) ? actSections.get(k) : k === "actions");

const ENV_ICON = {
  projet: '<path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"/>',
  branche: '<circle cx="5" cy="4" r="1.5"/><circle cx="5" cy="12" r="1.5"/><circle cx="11" cy="6" r="1.5"/><path d="M5 5.5v5M11 7.5c0 2-2 2.5-6 3"/>',
  depot: '<path d="M4 2.5h7.5v11H4.8a1.3 1.3 0 0 1 0-2.6h6.7"/>',
  moteur: '<rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2"/>',
  accords: '<path d="M8 2.2 3 4v4c0 3 2.2 5 5 5.8 2.8-.8 5-2.8 5-5.8V4z"/><path d="m5.8 8 1.6 1.6 2.8-3"/>',
  objectif: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.5"/>',
  quota: '<path d="M2.5 11a5.5 5.5 0 0 1 11 0"/><path d="m8 11 2.5-3"/>',
  tests: '<path d="M6 2.5h4M7 2.5v4L3.5 12.5a.8.8 0 0 0 .7 1.2h7.6a.8.8 0 0 0 .7-1.2L9 6.5v-4"/>',
  modifs: '<circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="12" r="1.5"/><path d="M4.5 5.5v5M11.5 10.5V7a2 2 0 0 0-2-2H7"/><path d="m8.5 3.5-1.5 1.5 1.5 1.5"/>',
};
const envIcon = (k) => (ENV_ICON[k] ? `<svg class="step-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${ENV_ICON[k]}</svg>` : stepIcon(k));
const CHEVRON = '<svg class="act-chev" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function envRow(icon, label, value, title = value) {
  if (!value) return "";
  return `<div class="act-env-row"><dt>${envIcon(icon)}${label}</dt><dd title="${esc(title)}">${esc(value)}</dd></div>`;
}

function actSection(key, icon, label, value, body, extra = "") {
  return `<details class="act-sec" data-act-sec="${key}"${actSecOpen(key) ? " open" : ""}>
    <summary>${envIcon(icon)}<span class="act-sec-label">${label}</span><span class="act-sec-value">${value}</span>${extra}${CHEVRON}</summary>
    <div class="act-sec-body">${body}</div>
  </details>`;
}

/** Le quota du moteur qui travaille : la fenêtre la plus entamée en résumé, toutes en détail. */
function actQuota(engineName) {
  const e = (state.engines ?? []).find((x) => x.name === engineName) ?? (state.engines ?? []).find((x) => x.main);
  const ws = e?.quota?.windows ?? [];
  if (!ws.length) return "";
  const top = ws.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const pct = Math.round(top.usedPercent);
  const level = e.quota.reached || pct >= 100 ? " full" : pct >= 90 ? " near" : "";
  const gauge = `<span class="bar act-gauge${level}" role="progressbar" aria-label="Quota ${esc(ENGINE_NAMES[e.name] ?? e.name)} le plus entamé" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span data-ratio="${Math.min(pct, 100) / 100}"></span></span>`;
  return actSection("quota", "quota", `Quota ${esc(ENGINE_NAMES[e.name] ?? e.name)}`, `${pct} %`, quotaRows(e.quota, e.name, true), gauge);
}

function actRounds() {
  const rounds = activityData?.rounds ?? [];
  const filters = `<div class="activity-filters" role="group" aria-label="Filtrer les actions">${ACTIVITY_FILTERS.map(([k, l]) => `<button type="button" class="chip" data-activity-filter="${k}" aria-pressed="${k === actFilter}">${l}</button>`).join("")}</div>`;
  if (!rounds.length) return `<p class="quiet act-empty">${activityLoading ? "Chargement…" : "Rien encore : les actions des agents s'afficheront ici."}</p>`;
  return (
    filters +
    rounds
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
      .join("")
  );
}

function actActions() {
  const rounds = activityData?.rounds ?? [];
  const n = rounds.reduce((a, r) => a + r.steps.length, 0);
  const live = rounds.some((r) => r.status === "running");
  return actSection("actions", "commande", "Actions", rounds.length ? `${live ? '<span class="act-live" aria-hidden="true"></span>' : ""}${n}` : activityLoading ? "…" : "0", actRounds());
}

const accordsText = () => {
  const s = (state.settings ?? []).find((x) => x.key === "autoAccords");
  return s ? (s.options.find(([v]) => v === s.value)?.[1] ?? s.value) : null;
};

/** Une tâche dev : où elle tourne, puis ce qu'elle a produit. */
function actDev(id) {
  const t = (state.dev?.tasks ?? []).find((x) => x.id === id) ?? (state.dev?.groups ?? []).flatMap((g) => g.tasks).find((x) => x.id === id);
  if (!t) return actActions();
  const p = (state.dev?.projects ?? []).find((x) => x.name === t.project);
  const main = (state.engines ?? []).find((x) => x.main);
  const engineName = t.engine ?? p?.engine ?? main?.name ?? state.clark?.engine?.name;
  const engine = [ENGINE_NAMES[engineName] ?? (engineName === "demo" ? "Démo" : engineName), p?.model, p?.effort ? (EFFORT_LABELS[p.effort] ?? p.effort) : null].filter(Boolean).join(" · ");
  const env = `<section class="act-env" aria-labelledby="act-env-h"><h3 class="act-h" id="act-env-h">Environnement</h3><dl>
    ${envRow("projet", "Projet", t.project, p?.path ?? t.project)}
    ${envRow("branche", "Branche", t.branch)}
    ${envRow("depot", "Dépôt", p?.repo ?? (p ? "local, sans GitHub" : null))}
    ${envRow("moteur", "Moteur", engine)}
    ${envRow("accords", "Accords", accordsText())}
  </dl></section>`;
  const files = t.diff?.files ?? [];
  const filesRow = actSection(
    "fichiers",
    "fichier",
    "Fichiers",
    files.length ? `${files.length} <span class="d-add">+${t.diff.added}</span> <span class="d-del">−${t.diff.removed}</span>` : "aucun",
    files.length
      ? `<ul class="act-files">${files.map((f) => `<li><span class="t" title="${esc(f.path)}">${esc(f.path)}</span><span class="quiet">${f.binary ? "binaire" : `<span class="d-add">+${f.added}</span> <span class="d-del">−${f.removed}</span>`}</span></li>`).join("")}</ul>`
      : `<p class="quiet act-empty">Aucun fichier changé pour l'instant.</p>`,
  );
  const tests = t.tests;
  const testsValue = tests?.running ? "en cours" : tests ? (tests.ok ? "réussis" : tests.timedOut ? "trop longs" : "en échec") : p?.test ? "pas lancés" : "aucun";
  const testsRow = actSection(
    "tests",
    "tests",
    "Tests",
    `<span${tests && !tests.running && !tests.ok ? ' class="act-bad"' : ""}>${testsValue}</span>`,
    tests && !tests.running ? `<pre class="act-out">${esc(tests.output || "(aucune sortie)")}</pre>` : `<p class="quiet act-empty">${p?.test ? `Commande : <code>${esc(p.test)}</code>` : "Pas de commande de test pour ce projet."}</p>`,
  );
  const h = t.prStatus?.headline;
  const modValue = t.pr ? "1 pull request" : t.commit ? "1 commit" : "rien encore";
  const modBody = t.pr
    ? `${h ? renderPrHeadline(h) : `<p class="quiet">Pull request : <a href="${esc(t.pr)}" target="_blank" rel="noreferrer noopener">${esc(t.pr.replace(/^https:\/\/github\.com\//, ""))}</a></p>`}${t.commit ? `<p class="quiet">Commit <code>${esc(t.commit.slice(0, 7))}</code></p>` : ""}`
    : t.commit
      ? `<p class="quiet">Commit <code>${esc(t.commit.slice(0, 7))}</code> sur ${esc(t.branch ?? "sa branche")}, pas encore de pull request.</p>`
      : `<p class="quiet act-empty">Ni commit ni pull request : le travail est dans la copie de la tâche.</p>`;
  const modRow = actSection("modifs", "modifs", "Modifications", modValue, modBody);
  return env + actQuota(engineName) + actActions() + filesRow + testsRow + modRow;
}

/** Une conversation : avec qui, sur quoi, et ce que Clark et ses agents y ont fait. */
function actConversation(id) {
  const c = (state.conversations ?? []).find((x) => x.id === id);
  const main = (state.engines ?? []).find((x) => x.main);
  const engineName = c?.engine ?? main?.name ?? state.clark?.engine?.name;
  const eng = (state.engines ?? []).find((x) => x.name === engineName);
  const model = c?.engine ? c.model : main?.choice?.model;
  const modelName = model ? (eng?.models?.find((m) => m.id === model)?.name ?? model) : null;
  const effort = !c?.engine && main?.choice?.effort ? (EFFORT_LABELS[main.choice.effort] ?? main.choice.effort) : null;
  const engine = [ENGINE_NAMES[engineName] ?? (engineName === "demo" ? "Démo" : engineName), modelName, effort].filter(Boolean).join(" · ");
  const who = c?.agent ? (contactOf(c.agent)?.name ?? c.agent) : "Clark";
  const env = `<section class="act-env" aria-labelledby="act-env-h"><h3 class="act-h" id="act-env-h">Environnement</h3><dl>
    ${envRow("agent", "Avec", who)}
    ${envRow("moteur", "Moteur", engine)}
    ${envRow("projet", "Dossier", c?.folder)}
    ${envRow("objectif", "Objectif", c?.goal)}
    ${envRow("accords", "Accords", accordsText())}
  </dl></section>`;
  return env + actQuota(engineName) + actActions();
}

let actPainted = "";
function paintActivity() {
  const ctx = activityContext();
  const body = $("#activity-body");
  if (!ctx || !body) return;
  const html = ctx.key.startsWith("dev:") ? actDev(Number(ctx.key.slice(4))) : actConversation(Number(ctx.key.slice(5)));
  if (html === actPainted && body.childElementCount) return;
  actPainted = html;
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
  body.innerHTML = html;
  body.querySelectorAll("[data-ratio]").forEach((el) => (el.style.width = `${Number(el.dataset.ratio) * 100}%`));
  if (nearBottom && actSecOpen("actions")) body.scrollTop = body.scrollHeight;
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
  if (shown) {
    paintActivity();
    void loadActivity();
  }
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
    if (e.target.matches?.("[data-act-sec]")) actSections.set(e.target.dataset.actSec, e.target.open);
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
    // La même étape peut être ouverte dans Activité et dans le fil : toutes ses sorties se remplissent.
    for (const live of document.querySelectorAll(`[data-act-step="${id}"] .act-out`)) live.textContent = activityOutputs.get(id);
  },
  true,
);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && activityOpen && !$("#activity").hidden && matchMedia("(max-width: 900px)").matches) setActivityOpen(false);
});

window.addEventListener("hashchange", () => setTimeout(renderActPanel, 0));
