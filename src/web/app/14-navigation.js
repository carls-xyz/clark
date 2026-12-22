// ── Le fil ouvert : un objectif, une tâche dev ou un groupe ──

let detail = null; // { kind: "goal" | "dev" | "group", id }
let devFocus = null; // { id, part : "diff" | "tests" | "carnet" | "journal" } : où ouvrir la fiche (liens de la carte de mission)

function renderDetailView() {
  const root = $("#detail");
  const dev = state.dev ?? { tasks: [], groups: [] };
  let title = "";
  let from = "";
  let html = "";
  let panelTask = null;
  if (detail?.kind === "goal") {
    const g = (state.goals ?? []).find((x) => x.id === detail.id);
    title = g ? g.objective : "Objectif introuvable";
    from = g ? "objectif" : "";
    html = g ? renderGoal(g) : `<p class="quiet">Cet objectif n'existe plus.</p>`;
  } else if (detail?.kind === "dev") {
    const t = [...dev.tasks, ...(dev.groups ?? []).flatMap((g) => g.tasks)].find((x) => x.id === detail.id);
    title = t ? t.title : "Tâche introuvable";
    from = t?.project ?? "";
    if (t && devFocus?.id === t.id) {
      // Le bon onglet (et le diff déplié) avant de dessiner ; le défilement, après.
      const tab = { diff: "fichiers", tests: "fichiers", carnet: "carnet", journal: t.steps?.length ? "journal" : t.summary ? "resume" : "tours" }[devFocus.part];
      if (tab) devTabs.set(t.id, tab);
      if (devFocus.part === "diff") openDiffTasks.add(String(t.id));
    }
    if (t) void wantDevDetail(t);
    // Une tâche à trancher place la comparaison sous sa carte de décision.
    html = t ? devDetailProblem(t) + (t.compareWith && !["review", "failed"].includes(t.status) ? renderCompare(t) : "") + renderDevTask(t) : `<p class="quiet">Cette tâche n'existe plus.</p>`;
    panelTask = t ?? null;
  } else if (detail?.kind === "group") {
    const g = (dev.groups ?? []).find((x) => x.id === detail.id);
    title = g ? g.title : "Groupe introuvable";
    from = g ? "groupe de tâches" : "";
    for (const t of g?.tasks ?? []) void wantDevDetail(t);
    html = g ? g.tasks.map(devDetailProblem).join("") + renderDevGroup(g) : `<p class="quiet">Ce groupe n'existe plus.</p>`;
  }
  $("#t-detail").innerHTML = crumbHtml(from, title);
  // À droite : projet, branche, modifications, tests, PR (40-panneau-tache.js).
  renderTaskPanel(panelTask);
  for (const form of root.querySelectorAll("[data-pr-form]")) {
    const f = prForms.get(form.dataset.prForm);
    if (f) Object.assign(f, { title: form.elements.title.value, body: form.elements.body.value });
  }
  const keep = [
    ...[...root.querySelectorAll(".optional-link[open]")].map((d) => `.optional-link[data-review-link="${d.dataset.reviewLink}"]`),
    ...[...root.querySelectorAll("[data-question]")].filter((c) => c.querySelector("details[open], input:focus") || c.querySelector("input")?.value).map((c) => `[data-question="${c.dataset.question}"]`),
    ...[...root.querySelectorAll("[data-dev-message]")].filter((f) => f.elements.text.value || f.contains(document.activeElement)).map((f) => `[data-dev="${f.closest("[data-dev]").dataset.dev}"] [data-dev-message]`),
    ...[...root.querySelectorAll("[data-dev-retouch]")].filter((f) => f.elements.instruction.value || f.contains(document.activeElement)).map((f) => `[data-dev="${f.closest("[data-dev]").dataset.dev}"] [data-dev-retouch]`),
    // Reprise des relectures (09-dev-relecture.js) : une URL de PR en cours de saisie.
    ...[...root.querySelectorAll("[data-review-link-form]")].filter((f) => f.elements.url.value || f.contains(document.activeElement)).map((f) => `[data-dev="${f.closest("[data-dev]").dataset.dev}"] [data-review-link-form]`),
    ...[...root.querySelectorAll("[data-dev-arbiter]")].filter((f) => f.contains(document.activeElement)).map((f) => `[data-dev="${f.closest("[data-dev]").dataset.dev}"] [data-dev-arbiter]`),
    ...[...root.querySelectorAll("[data-goal-answer]")].filter((f) => f.elements.note.value || f.contains(document.activeElement)).map((f) => `[data-goal="${f.closest("[data-goal]").dataset.goal}"] [data-goal-answer]`),
    // Un commentaire en cours d'écriture, un « Réessayer » ouvert, une décision en cours : gardés tels quels.
    ...(commentDraft && root.querySelector("[data-comment-form]") ? [`[data-dev="${commentDraft.task}"] [data-comment-form]`] : []),
    ...[...root.querySelectorAll(".dev-retry[open]")].map((d) => `[data-dev="${d.closest("[data-dev]").dataset.dev}"] .dev-retry`),
    ...[...root.querySelectorAll(".dev-compare-open[open]")].map((d) => `[data-dev="${d.closest("[data-dev]").dataset.dev}"] .dev-compare-open`),
    // Mission (38-mission.js) : une vérification d'aperçu en cours de saisie, son formulaire ouvert.
    ...[...root.querySelectorAll("[data-preview-form]")].filter((f) => f.elements.url.value || f.elements.checks.value || f.contains(document.activeElement)).map((f) => `[data-preview-form="${f.dataset.previewForm}"]`),
    ...[...root.querySelectorAll("details.mission-preview[open]")].map((d) => `[data-dev="${d.closest("[data-dev]").dataset.dev}"] details.mission-preview`),
    ...[...root.querySelectorAll("[data-gate-form]")].filter((f) => f.elements.resolution.value || f.contains(document.activeElement)).map((f) => `[data-gate="${f.closest("[data-gate]").dataset.gate}"]`),
  ];
  for (const d of root.querySelectorAll("[data-dev-diff][open]")) openDiffTasks.add(d.closest("[data-dev]").dataset.dev);
  const openDiffs = [...openDiffTasks];
  swap(root, html, keep);
  for (const id of openDiffs) root.querySelector(`[data-dev="${id}"] [data-dev-diff]`)?.setAttribute("open", "");
  if (devFocus && detail?.kind === "dev" && detail.id === devFocus.id) {
    const card = root.querySelector(`[data-dev="${devFocus.id}"]`);
    const target = { diff: "[data-dev-diff]", tests: ".dev-checks, .dev-tests", carnet: ".dev-tabs", journal: ".dev-tabs" }[devFocus.part];
    const el = target && card?.querySelector(target);
    // Le diff arrive après la fiche : on garde la cible jusqu'à ce qu'il soit chargé, puis un dernier défilement.
    const t = allDevTasks().find((x) => x.id === devFocus.id);
    if (devFocus.part !== "diff" || !t || devPatches.get(t.id)?.rounds === patchKey(t) || Date.now() - devFocus.at > 5000) devFocus = null;
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: "start" }));
  }
  // Un diff ouvert dont l'agent vient de finir un nouveau tour : on le recharge.
  for (const d of root.querySelectorAll("[data-dev-diff][open]")) {
    const id = Number(d.closest("[data-dev]").dataset.dev);
    const t = allDevTasks().find((x) => x.id === id);
    if (t && devPatches.get(id)?.rounds !== patchKey(t) && !patchLoading.has(id)) void loadPatch(id);
  }
}

// ── La barre de gauche : tes fils ──

const statusGlyph = {
  running: "running",
  active: "running",
  working: "running",
  preparing: "running",
  planning: "running",
  waiting: "wait",
  paused: "idle",
  review: "review",
  failed: "wait",
  done: "done",
  accepted: "done",
  integrated: "done",
  stopped: "idle",
  discarded: "idle",
};

/** « 14:02 » aujourd'hui, « hier », sinon « 12 nov. ». */
function convWhen(at) {
  const d = parseDate(at);
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "hier";
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

// L'agent d'une conversation (null : Clark) → son bonhomme et son nom.
const agentRole = (agent) => agent ?? "clark";
// Boulon (Code) n'a pas de conversation à lui : il travaille dans les tâches de code.
const EXTRA_CONTACTS = { code: { role: "code", name: "Boulon", badge: "Code" }, groupe: { role: "groupe", name: "Toute l'équipe", badge: "Avis croisés" } };
const contactOf = (agent) => (state.contacts ?? []).find((c) => c.role === (agent ?? null)) ?? EXTRA_CONTACTS[agent] ?? { role: null, name: "Clark", badge: "Chef d'orchestre" };
let listQuery = "";
/** Une conversation travaille-t-elle ? Seulement si une tâche en cours y a été demandée (pas toutes celles du même agent). */
const convBusy = (convId) => (state.running ?? []).some((t) => t.status === "running" && t.conversationId === convId);

/** L'état d'un fil, en mots courts, à côté de l'heure : attend ton accord, en cours. */
const FIL_STATES = {
  accord: { s: "wait", text: "Ton accord" },
  review: { s: "wait", text: "À relire" },
  failed: { s: "wait", text: "Arrêtée" },
  wait: { s: "wait", text: "T'attend" },
  run: { s: "running", text: "En cours" },
  prep: { s: "running", text: "Prépare" },
};
function filState(key) {
  const st = FIL_STATES[key];
  return st ? `<span class="fil-state" data-s="${st.s}">${st.text}</span>` : "";
}
const BRANCH_ICON = `<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5.5" r="1.5" /><path d="M4.5 5v6M11.5 7c0 3-7 2-7 4" /></svg>`;

/** Une ligne de la liste : la conversation, une tâche de code ou un objectif, tous de la même forme. */
function filRow({ href, who, title, meta = "", branch = false, live = false, state = "", at = null, unread = 0, current = false, lead = "" }) {
  return `<a class="conv-row fil-row${unread ? " unread" : ""}" href="${href}"${current ? ' aria-current="page"' : ""}>
    <span class="fil-l1"><span class="fil-who">${esc(who)}</span>${filState(state)}${at ? `<span class="conv-time">${esc(convWhen(at))}</span>` : ""}</span>
    <span class="conv-title${lead ? " fil-title-lead" : ""}">${lead}${esc(title)}</span>
    ${meta || unread ? `<span class="conv-bottom"><span class="conv-preview${branch ? " is-branch" : ""}${live ? " is-live" : ""}">${branch ? BRANCH_ICON : ""}${esc(meta)}</span>${unread ? `<span class="conv-unread" aria-label="${unread} non lu${unread > 1 ? "s" : ""}">${unread}</span>` : ""}</span>` : ""}
  </a>`;
}

const matchesList = (...texts) => !listQuery.trim() || texts.some((t) => t && matchesQuery(t, listQuery));

/**
 * La liste de gauche : une seule conversation (Clark), puis les tâches de code et les objectifs, rangés par
 * état (ce qui attend ton accord, ce qui tourne) ; les tâches finies sont repliées tout en bas, dans « Terminés ».
 */
let doneOpen = false; // « Terminés » déplié
try {
  doneOpen = localStorage.getItem("clark.doneOpen") === "1";
} catch {}
const DEV_RUNNING = ["waiting", "preparing", "working"];
const DEV_DONE = ["accepted", "discarded", "integrated", "stopped", "done"];

/**
 * Ce que fait une tâche de code en ce moment, en une ligne (comme les résumés en direct des sous-agents de Hublot) :
 * son dernier point d'étape s'il en a donné un, sinon sa dernière étape. null quand elle ne travaille pas.
 */
function devLive(t) {
  if (t.status !== "working" || t.waiting) return null;
  if (t.duo?.playing) return `${t.duo.playing} a la main${t.duo.label ? ` · ${t.duo.label}` : ""}`;
  const step = (t.steps ?? []).at(-1);
  const text = t.checkpoint?.trim() || step?.text?.trim();
  if (!text) return null;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Les fils qui ne sont pas des conversations : tâches de code, groupes de tâches, objectifs. */
function workItems() {
  const dev = state.dev ?? { tasks: [], groups: [] };
  const items = [];
  const devHref = (t) => `#dev/${t.id}`;
  const isCurrent = (href) => location.hash === href;
  for (const g of state.goals ?? []) {
    if (!["active", "waiting", "paused"].includes(g.status)) continue;
    const href = `#objectif/${g.id}`;
    const wait = g.status === "waiting";
    items.push({ group: wait ? "accord" : "run", at: g.updated ?? g.at, text: g.objective, html: filRow({ href, who: "objectif", title: g.objective, meta: wait ? "t'attend" : `${g.turns}/${g.maxTurns} tours`, state: wait ? "wait" : g.running && g.status === "active" ? "run" : "", at: g.updated ?? g.at, current: isCurrent(href) }) });
  }
  for (const g of dev.groups ?? []) {
    if (g.status !== "planning" && g.status !== "running") continue;
    const href = `#groupe/${g.id}`;
    const toReview = g.tasks.filter((t) => t.status === "review").length;
    items.push({ group: toReview ? "accord" : "run", at: g.at, text: g.title, html: filRow({ href, who: "groupe de tâches", title: g.title, meta: toReview ? `${toReview} à relire` : `${g.tasks.length} tâches`, state: toReview ? "review" : "run", at: g.at, current: isCurrent(href) }) });
  }
  for (const t of dev.tasks ?? []) {
    if (t.archived) continue;
    const group = devNeedsAttention(t) ? "accord" : DEV_RUNNING.includes(t.status) ? "run" : DEV_DONE.includes(t.status) ? "done" : null;
    if (!group) continue;
    const href = devHref(t);
    const state = t.status === "review" ? "review" : t.status === "failed" ? "failed" : t.status === "working" ? "run" : t.status === "preparing" || t.status === "waiting" ? "prep" : "";
    // En cours : ce qu'elle fait en ce moment remplace la branche (qui reste dans le panneau de droite).
    const live = devLive(t);
    const meta = live || t.branch || devStatus[t.status] || t.status;
    items.push({ group, at: t.at, pinned: t.pinned, text: `${t.title} ${t.project} ${t.branch ?? ""}`, html: filRow({ href, who: t.project, title: t.title, meta, branch: !live && Boolean(t.branch), live: Boolean(live), state, at: t.at, current: isCurrent(href) }) });
  }
  return items;
}

/** La conversation avec Clark, toujours en haut de la liste (la seule conversation). */
function clarkRow() {
  const c = (state.conversations ?? []).find((x) => x.id === state.conversationId);
  const current = view === "chat" && !pastId;
  const busy = convBusy(state.conversationId);
  const who = c?.preview_role === "user" ? "Toi : " : "";
  return filRow({
    href: "#conversation",
    who: "conversation",
    title: "Clark",
    // Le petit bonhomme de Clark (la mascotte) : il marche quand Clark écrit.
    lead: mascotSvg(busy ? "working" : "idle"),
    meta: busy ? "écrit…" : c?.preview ? who + c.preview : "Écris-lui ce que tu veux faire",
    state: busy ? "run" : "",
    at: c?.at ?? null,
    unread: current ? 0 : (c?.unread ?? 0),
    current,
  });
}

/** Clark en haut, puis le travail : ce qui attend ton accord, ce qui tourne, et les tâches finies repliées. */
function renderConversationList() {
  const work = workItems().filter((i) => matchesList(i.text));
  const byDate = (a, b) => String(b.at).localeCompare(String(a.at));
  const workIn = (g) => work.filter((i) => i.group === g).sort(byDate);
  const label = (text, n) => `<p class="threads-title fil-group"><span>${text}</span><span class="threads-count">${n}</span></p>`;
  const block = (text, items) => (items.length ? `${label(text, items.length)}${items.map((i) => i.html).join("")}` : "");
  const accord = workIn("accord");
  const running = workIn("run");
  const done = workIn("done");
  const doneBlock = done.length
    ? `<button type="button" class="fil-done" data-fil-done aria-expanded="${doneOpen}"><span>Terminés</span><span class="threads-count">${done.length}<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg></span></button>${doneOpen ? done.map((i) => i.html).join("") : ""}`
    : "";
  const searching = listQuery.trim();
  const empty = !accord.length && !running.length && !done.length;
  // Clark n'est plus dans cette liste : il est en tête de l'équipe, dans la carte de la barre.
  return `
    ${block("Attend ton accord", accord)}
    ${block("En cours", running)}
    ${empty ? `<p class="threads-empty">${searching ? "Aucune tâche ne correspond." : "Aucune tâche de code pour l'instant : demande-en une à Clark."}</p>` : ""}
    ${doneBlock}`;
}

// « Terminés » : déplié ou replié, gardé pour la prochaine fois.
$("#threads").addEventListener("click", (e) => {
  if (!e.target.closest("[data-fil-done]")) return;
  doneOpen = !doneOpen;
  try {
    localStorage.setItem("clark.doneOpen", doneOpen ? "1" : "0");
  } catch {}
  renderThreads();
  $("[data-fil-done]")?.focus();
});

function renderThreads() {
  const waiting = waitingCount();
  // À traiter est dans la colonne d'icônes : son compteur y est affiché.
  const count = $("#rail-count");
  count.hidden = !waiting;
  count.textContent = waiting ? String(waiting) : "";
  count.setAttribute("aria-label", `${waiting} t'attendent`);
  const html = renderConversationList();
  const nav = $("#threads");
  const key = focusKey(nav);
  nav.innerHTML = html;
  restoreFocus(nav, key);
  renderSide();
}

// ── Navigation : l'adresse dit ce qui est ouvert (#conversation, #objectif/3, #dev/5…) ──

let view = "chat";
// Conversation passée ouverte (#conversation/12) : son id, et ses messages une fois chargés.
let pastId = null;
let pastConv = null;
let pastScrolled = null;
let jumpBottom = false;

async function loadPast(id) {
  try {
    const r = await fetch(`/api/conversations/${id}`);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Erreur ${r.status}`);
    const c = await r.json();
    if (pastId === id) {
      pastConv = c;
      renderThread();
    }
  } catch (err) {
    if (pastId === id) thread.innerHTML = `<p class="inline-error">Conversation impossible à ouvrir : ${esc(err.message)}</p>`;
  }
}


function route() {
  const [head, arg, part] = location.hash.slice(1).split("/");
  detail = null;
  if (head === "a-traiter" || head === "a-toi" || head === "activite" || head === "historique" || head === "journal") {
    view = "inbox";
    // Le Journal : en cours, notes, décisions, historique ; « À traiter » : seulement ce qui t'attend.
    inboxMode = head === "journal" || head === "historique" || (head === "activite" && arg === "notes") ? "journal" : "waiting";
  }
  else if (head === "terminal") view = "terminal";
  else if (head === "idees") view = "ideas";
  else if (head === "calendrier") view = "calendar";
  else if (head === "sante") view = "health";
  else if (head === "tableau") view = "dashboard";
  else if (head === "code") view = "code";
  else if (head === "agents") view = "agents";
  else if (head === "navigateur") view = "browser";
  else if (head === "ordinateur") view = "computer";
  else if (head === "reglages" || head === "plugins") {
    view = "settings";
    const key = SETTINGS_ALIASES[arg] ?? (head === "plugins" ? "connexions" : arg);
    const before = settingsTab;
    settingsTab = SETTINGS_TABS.some((t) => t[0] === key) ? key : settingsTab;
    if (settingsTab !== before) $("#view-settings").scrollTop = 0;
  } else if ((head === "objectif" || head === "dev" || head === "groupe") && Number(arg)) {
    view = "detail";
    detail = { kind: head === "objectif" ? "goal" : head === "dev" ? "dev" : "group", id: Number(arg) };
    // « #dev/12/diff » (tests, carnet, journal) : la fiche s'ouvre sur ce qu'on vient voir (liens de la carte de mission).
    if (head === "dev" && part) devFocus = { id: Number(arg), part, at: Date.now() };
  } else if (head === "agent" && arg) {
    // Une seule conversation : on parle aux agents par Clark. Un ancien lien mène à la page Agents.
    view = "agents";
    history.replaceState(null, "", "#agents");
  } else {
    view = "chat";
    const id = head === "conversation" ? Number(arg) : 0;
    const before = pastId;
    // La conversation ouverte a son adresse courte (#conversation) ; les autres se relisent.
    pastId = id && state && id !== state.conversationId ? id : null;
    if (before && !pastId) jumpBottom = true;
    if (pastId && pastConv?.id !== pastId) {
      pastConv = null;
      void loadPast(pastId);
    }
  }
}

function renderView() {
  if (!state) return;
  if (view === "inbox") renderInbox();
  else if (view === "settings") renderSettingsPage();
  else if (view === "detail") renderDetailView();
  else if (view === "terminal") renderTerminal();
  else if (view === "ideas") renderIdeas();
  else if (view === "calendar") renderCalendar();
  else if (view === "health") renderHealth();
  else if (view === "dashboard") renderDashboard();
  else if (view === "code") renderCode();
  else if (view === "agents") renderAgents();
  else if (view === "browser") renderRemote();
  else if (view === "computer") renderComputer();
  renderDesign();
}
// Les formulaires et boutons appellent ces noms : tout passe par la vue ouverte.
const renderDev = () => renderView();
const renderPlugins = () => renderView();
const renderSettings = () => renderView();
const renderActivity = () => renderView();

function showView() {
  route();
  $("#app").dataset.view = view;
  for (const v of ["chat", "detail", "inbox", "settings", "terminal", "ideas", "calendar", "health", "dashboard", "code", "agents", "browser", "computer"]) $(`#view-${v}`).hidden = v !== view;
  // Colonne d'icônes : la section ouverte.
  for (const a of document.querySelectorAll(".rail-btn[data-view]")) {
    if (a.dataset.view === view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  markPlus();
  $("#app").removeAttribute("data-drawer");
  if (state) renderThreads();
  renderView();
  if (view === "inbox" && state) void loadHistory();
  if (view !== "inbox" || inboxMode !== "journal") leaveNotes();
  // Quitter la vue distante la ferme : l'agent retrouve la main sur le navigateur.
  if (view !== "browser" && remoteOpen) void stopRemote();
  // « N notes dans Activité » (au bas de la conversation) : on descend droit aux notes.
  if (view === "inbox" && location.hash === "#activite/notes") requestAnimationFrame(() => $("#h-notes")?.scrollIntoView({ block: "start" }));
  // Passer d'une conversation à l'autre redessine le fil.
  if (view === "chat" && state) {
    pastScrolled = null;
    renderThread();
  }
  if (view === "chat" && !pastId) thread.scrollTop = thread.scrollHeight;
}

window.addEventListener("hashchange", () => {
  // Retour arrière pendant que la palette est ouverte : elle ne reste pas sur la nouvelle vue.
  if (palette.open) palette.open = false;
  showView();
});

// Barre de gauche. Grand écran : entière, réduite (les icônes) ou fermée, gardé sur cet appareil.
// Petit écran : un tiroir par-dessus la page, refermé dès qu'on choisit quelque chose dedans.
const narrow = () => matchMedia("(max-width: 900px)").matches;
function setNav(mode) {
  if (narrow()) {
    if (mode === "closed") $("#app").removeAttribute("data-drawer");
    return;
  }
  $("#app").dataset.nav = mode;
  try {
    localStorage.setItem("clark.nav", mode);
  } catch {}
}
try {
  const saved = localStorage.getItem("clark.nav");
  if (saved === "rail" || saved === "closed") $("#app").dataset.nav = saved;
} catch {}

document.addEventListener("click", (e) => {
  const set = e.target.closest("[data-nav-set]");
  if (set) return setNav(set.dataset.navSet);
  // Le bouton menu seulement : #app porte aussi data-drawer quand le tiroir est ouvert.
  if (e.target.closest("button[data-drawer]")) {
    // Grand écran, barre fermée : le bouton menu la rouvre en entier.
    if (!narrow()) return setNav("full");
    $("#app").setAttribute("data-drawer", "open");
    $("#threads a")?.focus();
  } else if (e.target.closest("[data-drawer-close]")) $("#app").removeAttribute("data-drawer");
  // Un lien ou une ligne choisi dans le tiroir le referme, même si l'adresse ne change pas.
  else if (narrow() && e.target.closest("#sidebar a, #sidebar .conv-row, #sidebar #palette-open")) $("#app").removeAttribute("data-drawer");
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("#app").hasAttribute("data-drawer")) $("#app").removeAttribute("data-drawer");
});

side.addEventListener("toggle", (e) => {
  const d = e.target.closest?.("details[data-task]");
  if (!d) return;
  const id = Number(d.dataset.task);
  // Un <details> recréé déjà ouvert déclenche aussi « toggle » : on ne recharge que sur une vraie ouverture.
  if (d.open && !history.open.has(id)) {
    history.open.add(id);
    void loadDetail(id);
  } else if (!d.open) history.open.delete(id);
}, true);

side.addEventListener("click", (e) => {
  if (e.target.closest("[data-history-more]")) void loadHistory({ append: true });
});

let editing = null; // id de la proposition en cours de correction

const shortDate = (at) => parseDate(at).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
const isoToFr = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

function renderProposal(p) {
  const when = parseDate(p.at);
  const facts = [
    ["Source", esc(p.source ?? "non indiquée")],
    ["Proposé", `${shortDate(p.at)}, ${time(when)}${p.task && !(p.source ?? "").includes(p.task.replace(/…$/, "")) ? ` · pendant « ${esc(p.task)} »` : ""}`],
    ["Valable", p.expiresAt ? `jusqu'au ${isoToFr(p.expiresAt)}` : "sans limite"],
  ];
  return `<div class="card proposal" data-memory="${p.id}">
    <span class="kind-line">${esc(kindLabel[p.kind] ?? p.kind)}${p.replaces ? ` · correction du souvenir #${p.replaces.id}` : ""}</span>
    <p class="card-title">${esc(p.content)}</p>
    ${
      p.replaces
        ? `<p class="replaces"><span>Aujourd'hui :</span> ${esc(p.replaces.content ?? "")}<br><span>Reste en vigueur tant que tu n'as pas confirmé.</span></p>`
        : ""
    }
    <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    <div class="card-actions">
      <button type="button" class="btn primary" data-memory-action="confirm">Confirmer</button>
      <button type="button" class="btn secondary" data-memory-action="edit">Corriger</button>
      <button type="button" class="btn ghost" data-memory-action="ignore-open" aria-expanded="false">Ignorer</button>
    </div>
    ${refusePanel(MEMORY_REFUSE, 'data-memory-action="ignore"', `m${p.id}`)}
  </div>`;
}

function correctionForm(card, p) {
  const id = `fix-${p.id}`;
  return `<form class="fix" novalidate>
    <label for="${id}-text">Ce que Clark doit retenir</label>
    <textarea id="${id}-text" name="content" rows="3" maxlength="1000" aria-describedby="${id}-err">${esc(p.content)}</textarea>
    <label for="${id}-date">Valable jusqu'au <span class="optional">facultatif</span></label>
    <input id="${id}-date" name="expiresAt" type="date" value="${esc(p.expiresAt ?? "")}" />
    <p class="inline-error" id="${id}-err" role="alert" hidden></p>
    <div class="card-actions">
      <button type="submit" class="btn primary">Confirmer la correction</button>
      <button type="button" class="btn ghost" data-memory-action="cancel">Annuler</button>
    </div>
  </form>`;
}

function renderMemory(m) {
  const origin = m.source ? `source : ${esc(m.source)}` : "provenance inconnue";
  const extra = [m.corrected ? "corrigé par toi" : "", m.confirmedAt ? `confirmé le ${shortDate(m.confirmedAt)}` : "", m.expiresAt ? `jusqu'au ${isoToFr(m.expiresAt)}` : ""]
    .filter(Boolean)
    .join(" · ");
  return `<li>
    <span class="kind">${esc(kindLabel[m.kind] ?? m.kind)}</span>
    <span>${esc(m.content)}</span>
    <span class="origin">${origin}${extra ? ` · ${extra}` : ""}</span>
  </li>`;
}

async function answerMemory(card, body) {
  card.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await post(`/api/memories/${card.dataset.memory}`, body);
    if (editing === card.dataset.memory) editing = null;
  } catch (err) {
    card.querySelectorAll("button").forEach((b) => (b.disabled = false));
    const slot = card.querySelector(".fix .inline-error");
    if (slot) {
      slot.textContent = err.message;
      slot.hidden = false;
    } else {
      card.querySelector(":scope > .inline-error")?.remove();
      card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
    }
  }
}

/** Pourquoi un souvenir est ignoré : Clark ne le repropose pas, même reformulé. */
const MEMORY_REFUSE = [
  ["faux", "C'est faux"],
  ["inutile", "Pas utile à retenir"],
  ["deja", "Je le sais déjà"],
  ["autre", "Autre raison"],
];

side.addEventListener("click", (e) => {
  const button = e.target.closest("[data-memory-action]");
  if (!button) return;
  const card = button.closest("[data-memory]");
  const action = button.dataset.memoryAction;
  const p = state.proposals.find((x) => String(x.id) === card.dataset.memory);
  if (action === "edit" && p) {
    editing = card.dataset.memory;
    card.querySelector(".card-actions").outerHTML = correctionForm(card, p);
    const field = card.querySelector("textarea");
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  } else if (action === "cancel") {
    editing = null;
    render();
  } else if (action === "ignore-open") {
    toggleRefuse(card, button);
  } else if (action === "ignore") {
    void answerMemory(card, { action, reason: refuseReason(button) });
  } else if (action === "confirm") {
    void answerMemory(card, { action });
  }
});

side.addEventListener("submit", (e) => {
  const form = e.target.closest(".fix");
  if (!form) return;
  e.preventDefault();
  const content = form.elements.content.value.trim();
  const error = form.querySelector(".inline-error");
  if (content.length < 3) {
    error.textContent = "Écris au moins 3 caractères.";
    error.hidden = false;
    form.elements.content.setAttribute("aria-invalid", "true");
    form.elements.content.focus();
    return;
  }
  form.elements.content.removeAttribute("aria-invalid");
  error.hidden = true;
  void answerMemory(form.closest("[data-memory]"), { action: "correct", content, expiresAt: form.elements.expiresAt.value || null });
});

const kindLabel = { fact: "fait", preference: "préférence", project: "projet", person: "personne", event: "événement", lesson: "leçon" };

side.addEventListener("click", (e) => {
  if (e.target.closest("#notify-toggle")) void toggleNotifications();
  const retry = e.target.closest("[data-dev-detail-retry]");
  if (retry) {
    const id = Number(retry.dataset.devDetailRetry);
    devDetailTried.delete(id);
    void wantDevDetail(devTaskById(id));
  }
});

side.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-check-action]");
  if (!button) return;
  const card = button.closest("[data-check]");
  card.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await post(`/api/tasks/${card.dataset.check}`, { action: button.dataset.checkAction });
  } catch (err) {
    card.querySelectorAll("button").forEach((b) => (b.disabled = false));
    card.querySelector(".inline-error")?.remove();
    card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});

