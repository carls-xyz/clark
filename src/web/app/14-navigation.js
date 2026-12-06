// ── Le fil ouvert : un objectif, une tâche dev ou un groupe ──

let detail = null; // { kind: "goal" | "dev" | "group", id }
let devFocus = null; // { id, part : "diff" | "tests" | "carnet" | "journal" } : où ouvrir la fiche (liens de la carte de mission)

function renderDetailView() {
  const root = $("#detail");
  const dev = state.dev ?? { tasks: [], groups: [] };
  let title = "";
  let html = "";
  if (detail?.kind === "goal") {
    const g = (state.goals ?? []).find((x) => x.id === detail.id);
    title = g ? `Objectif #${g.id}` : "Objectif introuvable";
    html = g ? renderGoal(g) : `<p class="quiet">Cet objectif n'existe plus.</p>`;
  } else if (detail?.kind === "dev") {
    const t = [...dev.tasks, ...(dev.groups ?? []).flatMap((g) => g.tasks)].find((x) => x.id === detail.id);
    title = t ? t.title : "Tâche introuvable";
    if (t && devFocus?.id === t.id) {
      // Le bon onglet (et le diff déplié) avant de dessiner ; le défilement, après.
      const tab = { diff: "fichiers", tests: "fichiers", carnet: "carnet", journal: t.steps?.length ? "journal" : t.summary ? "resume" : "tours" }[devFocus.part];
      if (tab) devTabs.set(t.id, tab);
      if (devFocus.part === "diff") openDiffTasks.add(String(t.id));
    }
    // Une tâche à trancher place la comparaison sous sa carte de décision.
    html = t ? (t.compareWith && !["review", "failed"].includes(t.status) ? renderCompare(t) : "") + renderDevTask(t) : `<p class="quiet">Cette tâche n'existe plus.</p>`;
  } else if (detail?.kind === "group") {
    const g = (dev.groups ?? []).find((x) => x.id === detail.id);
    title = g ? g.title : "Groupe introuvable";
    html = g ? renderDevGroup(g) : `<p class="quiet">Ce groupe n'existe plus.</p>`;
  }
  $("#t-detail").textContent = title;
  for (const form of root.querySelectorAll("[data-pr-form]")) {
    const f = prForms.get(form.dataset.prForm);
    if (f) Object.assign(f, { title: form.elements.title.value, body: form.elements.body.value });
  }
  const keep = [
    ...[...root.querySelectorAll("[data-dev-message]")].filter((f) => f.elements.text.value || f.contains(document.activeElement)).map((f) => `[data-dev="${f.closest("[data-dev]").dataset.dev}"] [data-dev-message]`),
    ...[...root.querySelectorAll("[data-dev-retouch]")].filter((f) => f.elements.instruction.value || f.contains(document.activeElement)).map((f) => `[data-dev="${f.closest("[data-dev]").dataset.dev}"] [data-dev-retouch]`),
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

function threadItem(href, label, status, meta = "") {
  const current = location.hash === href || (href === "#conversation" && view === "chat");
  const s = statusGlyph[status] ?? "idle";
  return `<a class="thread-item" href="${href}" data-s="${s}" title="${esc(meta ? `${label} · ${meta}` : label)}"${current ? ' aria-current="page"' : ""}>
    ${s === "running" ? sprite("clark", { walking: true, size: 14 }) : `<span class="dot" data-s="${s}" aria-hidden="true"></span>`}
    <span class="thread-label">${esc(label)}</span>
    ${meta ? `<span class="thread-meta">${esc(meta)}</span>` : ""}
  </a>`;
}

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
// Sections repliées (« Épinglées », « Toutes les conversations ») et conversations dont les sous-conversations sont repliées.
let foldedSections = new Set();
let foldedParents = new Set();
try {
  foldedSections = new Set(JSON.parse(localStorage.getItem("clark.convSections") || "[]"));
  foldedParents = new Set(JSON.parse(localStorage.getItem("clark.convParents") || "[]"));
} catch {}
function saveFolds() {
  try {
    localStorage.setItem("clark.convSections", JSON.stringify([...foldedSections]));
    localStorage.setItem("clark.convParents", JSON.stringify([...foldedParents]));
  } catch {}
}

/** L'agent ouvert travaille : son bonhomme marche dans la liste. */
const agentBusy = (agent) => (state.conversationAgent ?? null) === (agent ?? null) && state.running.some((t) => t.status === "running");

/** Conversation en cours de renommage (son id), et l'ordre choisi pour la liste. */
let renamingId = null;
let convSort = "recent";
try {
  convSort = localStorage.getItem("clark.convSort") || "recent";
} catch {}
const SORTS = { recent: "Activité récente", created: "Date de création", name: "Nom" };
function sortConvs(list) {
  const by = {
    recent: (a, b) => String(b.at).localeCompare(String(a.at)) || b.id - a.id,
    created: (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id,
    name: (a, b) => a.title.localeCompare(b.title, "fr", { sensitivity: "base" }),
  }[convSort] ?? (() => 0);
  return [...list].sort(by);
}

/** Un contact ou une conversation : avatar, nom, aperçu du dernier message, heure, non-lus. */
/** Une conversation travaille-t-elle ? Seulement si une tâche en cours y a été demandée (pas toutes celles du même agent). */
const convBusy = (convId) => (state.running ?? []).some((t) => t.status === "running" && t.conversationId === convId);

function listRow({ href, agent, title, badge, preview, previewRole, at, unread, current, convId = null, pinned = false, convTitle = title, sub = false }) {
  const busy = convId !== null ? convBusy(convId) : agentBusy(agent);
  const who = previewRole === "user" ? "Toi : " : "";
  if (convId !== null && renamingId === convId) {
    return `<form class="conv-rename" data-conv-rename="${convId}">
      <label class="visually-hidden" for="conv-rename-${convId}">Nouveau nom de la conversation</label>
      <input id="conv-rename-${convId}" name="title" value="${esc(convTitle)}" maxlength="80" autocomplete="off" />
      <button type="submit" class="btn primary">OK</button>
      <button type="button" class="btn ghost" data-conv-rename-cancel>Annuler</button>
    </form>`;
  }
  const row = `<a class="conv-row${unread ? " unread" : ""}" href="${href}"${current ? ' aria-current="page"' : ""}>
    <span class="conv-avatar" data-agent="${esc(agentRole(agent))}">${sprite(agentRole(agent), { walking: busy, size: 26 })}</span>
    <span class="conv-main">
      <span class="conv-top"><span class="conv-title">${esc(title)}</span>${badge ? `<span class="conv-badge">${esc(badge)}</span>` : ""}${at ? `<span class="conv-time">${esc(convWhen(at))}</span>` : ""}</span>
      <span class="conv-bottom"><span class="conv-preview">${busy ? "écrit…" : preview ? esc(who + preview) : "Pas encore de message"}</span>${unread ? `<span class="conv-unread" aria-label="${unread} non lu${unread > 1 ? "s" : ""}">${unread}</span>` : ""}</span>
    </span>
  </a>`;
  if (convId === null) return row;
  // Le menu ⋯ est un bouton à côté du lien (un bouton ne se met pas dans un lien).
  return `<div class="conv-item${pinned ? " is-pinned" : ""}${sub ? " is-sub" : ""}" data-conv-item="${convId}">${row}<button type="button" class="conv-more" data-conv-menu="${convId}" aria-haspopup="menu" aria-label="Actions pour « ${esc(convTitle)} »" title="Renommer, épingler, supprimer"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor" /><circle cx="8" cy="8" r="1.2" fill="currentColor" /><circle cx="12.5" cy="8" r="1.2" fill="currentColor" /></svg></button></div>`;
}

const matchesList = (...texts) => !listQuery.trim() || texts.some((t) => t && matchesQuery(t, listQuery));

/** Les conversations : épinglées, non lues, puis toutes les autres. */
let convFolder = "";
let folderFormOpen = false; // le petit formulaire « Nouveau dossier » est ouvert
function renderConversationList() {
  const all = state.conversations ?? [];
  const folders = state.folders ?? [...new Set(all.map((c) => c.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
  if (convFolder && !folders.includes(convFolder)) convFolder = "";
  const list = convFolder ? all.filter((c) => c.folder === convFolder) : all;
  // Affichée en ce moment (l'ouverte, ou une passée qu'on relit) : sa ligne est mise en avant, sans non-lus.
  const isCurrent = (c) => view === "chat" && (pastId ? pastId === c.id : c.id === state.conversationId);
  const row = (c, extra = {}) =>
    listRow({
      ...extra,
      href: c.id === state.conversationId ? "#conversation" : `#conversation/${c.id}`,
      agent: c.agent,
      title: c.title,
      // Rangée sous sa conversation de départ, une sous-conversation n'a pas besoin de le dire ; seule, si.
      badge: [c.agent ? contactOf(c.agent).name : "", c.branch_of && !extra.sub ? "sous-conversation" : "", c.folder].filter(Boolean).join(" · "),
      preview: c.preview,
      previewRole: c.preview_role,
      at: c.at,
      unread: isCurrent(c) ? 0 : c.unread,
      current: isCurrent(c),
      convId: c.id,
      pinned: Boolean(c.pinned),
    });
  // Deux sections repliables : « Épinglées » et « Toutes les conversations » (une épinglée ne s'y répète pas).
  // Une sous-conversation se range sous sa conversation de départ quand celle-ci est dans la même section.
  const matching = list.filter((c) => matchesList(c.title, c.preview, contactOf(c.agent).name));
  const tree = (items) => {
    const ids = new Set(items.map((c) => c.id));
    const kidsOf = new Map();
    for (const c of items) if (c.branch_of && ids.has(c.branch_of) && c.branch_of !== c.id) kidsOf.set(c.branch_of, [...(kidsOf.get(c.branch_of) ?? []), c]);
    const nested = new Set([...kidsOf.values()].flat().map((c) => c.id));
    const draw = (c, depth) => {
      const kids = sortConvs(kidsOf.get(c.id) ?? []);
      const own = row(c, { sub: depth > 0 });
      if (!kids.length) return own;
      // Sous la conversation de départ : une ligne discrète pour montrer ou replier ses sous-conversations.
      const open = !foldedParents.has(c.id) && depth < 5;
      const n = `${kids.length} sous-conversation${kids.length > 1 ? "s" : ""}`;
      const toggle = `<button type="button" class="conv-kids-toggle" data-conv-fold="${c.id}" aria-expanded="${open}"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg>${n}</button>`;
      return `${own}<div class="conv-kids">${toggle}${open ? kids.map((k) => draw(k, depth + 1)).join("") : ""}</div>`;
    };
    return sortConvs(items.filter((c) => !nested.has(c.id))).map((c) => draw(c, 0)).join("");
  };
  const pinned = matching.filter((c) => c.pinned);
  const others = matching.filter((c) => !c.pinned);
  const section = (key, label, items, empty = "") => {
    const open = !foldedSections.has(key);
    return `<button type="button" class="threads-title threads-section" data-conv-section="${key}" aria-expanded="${open}"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round" /></svg><span>${label}</span><span class="threads-count">${items.length}</span></button>${open ? (items.length ? tree(items) : empty) : ""}`;
  };
  const sorter = `<label class="visually-hidden" for="conv-sort">Trier les conversations</label><select class="conv-sort" id="conv-sort">${Object.entries(SORTS)
    .map(([k, v]) => `<option value="${k}"${k === convSort ? " selected" : ""}>${v}</option>`)
    .join("")}</select>`;
  const filter = folders.length ? `<select class="conv-sort" id="conv-folder" aria-label="Dossier de conversations"><option value="">Tous les dossiers</option>${folders.map((name) => `<option value="${esc(name)}"${name === convFolder ? " selected" : ""}>${esc(name)}</option>`).join("")}</select>` : "";
  const newFolder = `<button type="button" class="conv-new-folder" data-folder-new aria-label="Nouveau dossier" title="Nouveau dossier"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1.8 4.2c0-.6.5-1.1 1.1-1.1h3l1.4 1.5h5.8c.6 0 1.1.5 1.1 1.1v6.4c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" /><path d="M8 7v4M6 9h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" /></svg></button>`;
  const folderForm = folderFormOpen
    ? `<form class="conv-rename conv-folder-form" data-folder-form>
        <label class="visually-hidden" for="new-folder-name">Nom du nouveau dossier</label>
        <input id="new-folder-name" name="name" maxlength="60" autocomplete="off" placeholder="Nom du dossier" />
        <button type="submit" class="btn primary">Créer</button>
        <button type="button" class="btn ghost" data-folder-cancel>Annuler</button>
      </form>`
    : "";
  // Un dossier choisi : il peut être vide (créé à l'instant), et se supprime d'ici.
  const folderFoot = convFolder
    ? `${list.length ? "" : `<p class="threads-empty">Dossier vide. Range une conversation ici depuis son menu « … ».</p>`}<p class="threads-empty"><button type="button" class="link" data-folder-delete>Supprimer le dossier « ${esc(convFolder)} »</button></p>`
    : "";
  return `${all.length ? `<div class="threads-title threads-title-row">${filter || "<span>Conversations</span>"}<span class="threads-tools">${newFolder}${sorter}</span></div>${folderForm}` : ""}
    ${pinned.length ? section("pinned", "Épinglées", pinned) : ""}
    ${others.length || !pinned.length ? section("all", "Toutes les conversations", others, listQuery.trim() ? `<p class="threads-empty">Rien ne correspond.</p>` : "") : ""}
    ${folderFoot}`;
}

// Replier ou montrer une section, ou les sous-conversations d'une conversation : gardé pour la prochaine fois.
$("#threads").addEventListener("click", (e) => {
  const sec = e.target.closest("[data-conv-section]");
  const fold = e.target.closest("[data-conv-fold]");
  if (!sec && !fold) return;
  if (sec) {
    const key = sec.dataset.convSection;
    foldedSections.has(key) ? foldedSections.delete(key) : foldedSections.add(key);
  } else {
    const id = Number(fold.dataset.convFold);
    foldedParents.has(id) ? foldedParents.delete(id) : foldedParents.add(id);
  }
  saveFolds();
  renderThreads();
  $(sec ? `[data-conv-section="${sec.dataset.convSection}"]` : `[data-conv-fold="${fold.dataset.convFold}"]`)?.focus();
});

// « Nouveau dossier » : un nom, et le dossier existe (vide) ; il est choisi tout de suite pour qu'on le voie.
$("#threads").addEventListener("click", async (e) => {
  if (e.target.closest("[data-folder-new]")) {
    folderFormOpen = true;
    renderThreads();
    return $("#new-folder-name")?.focus();
  }
  if (e.target.closest("[data-folder-cancel]")) {
    folderFormOpen = false;
    return renderThreads();
  }
  const del = e.target.closest("[data-folder-delete]");
  if (del) {
    const name = convFolder;
    if (!(await ask(`Supprimer le dossier « ${name} » ?`, "Ses conversations en sortent ; elles ne sont pas effacées.", "Supprimer"))) return;
    del.disabled = true;
    try {
      await post("/api/conversation-folders", { action: "delete", name });
      convFolder = "";
    } catch (err) {
      del.disabled = false;
      del.insertAdjacentHTML("afterend", ` <span class="inline-error" role="alert">${esc(err.message)}</span>`);
    }
  }
});

$("#threads").addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-folder-form]");
  if (!form) return;
  e.preventDefault();
  const input = form.elements.name;
  if (!input.value.trim()) return input.focus();
  try {
    const r = await post("/api/conversation-folders", { action: "create", name: input.value });
    folderFormOpen = false;
    convFolder = r.name;
    if (!state.folders?.includes(r.name)) state.folders = [...(state.folders ?? []), r.name].sort((a, b) => a.localeCompare(b, "fr"));
    renderThreads();
  } catch (err) {
    form.querySelector(".inline-error")?.remove();
    form.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});

$("#threads").addEventListener("keydown", (e) => {
  if (e.key === "Escape" && e.target.closest("[data-folder-form]")) {
    folderFormOpen = false;
    renderThreads();
  }
});

$("#threads").addEventListener("change", (e) => {
  if (e.target.id !== "conv-folder") return;
  convFolder = e.target.value;
  renderThreads();
  $("#conv-folder")?.focus();
});

function renderThreads() {
  const dev = state.dev ?? { tasks: [], groups: [] };
  const waiting = waitingCount();
  const live = [];
  for (const g of state.goals ?? []) {
    const item = { at: g.updated ?? g.at, html: threadItem(`#objectif/${g.id}`, g.objective, g.running && g.status === "active" ? "running" : g.status, g.status === "waiting" ? "t'attend" : `${g.turns}/${g.maxTurns}`) };
    if (["active", "waiting", "paused"].includes(g.status)) live.push(item);
  }
  for (const g of dev.groups ?? []) {
    const open = g.status === "planning" || g.status === "running";
    const toReview = g.tasks.filter((t) => t.status === "review").length;
    if (open) live.push({ at: g.at, html: threadItem(`#groupe/${g.id}`, g.title, g.status === "running" && toReview ? "review" : g.status, toReview ? `${toReview} à relire` : "groupe") });
  }
  for (const t of dev.tasks) {
    const open = ["preparing", "working", "review", "failed"].includes(t.status);
    const who = ENGINE_NAMES[t.engine ?? state.clark.engine.name] ?? "";
    const meta = t.compareWith ? `${who}${t.effort ? ` ${EFFORT_LABELS[t.effort] ?? t.effort}` : ""}` : t.status === "review" ? "à relire" : t.project;
    if (open) live.push({ at: t.at, html: threadItem(`#dev/${t.id}`, t.title, t.status, meta) });
  }
  const byDate = (a, b) => String(b.at).localeCompare(String(a.at));
  // Activité est dans la colonne d'icônes : son compteur y est affiché.
  const count = $("#rail-count");
  count.hidden = !waiting;
  count.textContent = waiting ? String(waiting) : "";
  count.setAttribute("aria-label", `${waiting} t'attendent`);
  const html = `
    ${live.length ? `<p class="threads-title">En cours</p>${live.sort(byDate).map((i) => i.html).join("")}` : ""}
    ${renderConversationList()}`;
  const nav = $("#threads");
  // Un nom en cours de frappe n'est pas effacé par une mise à jour.
  if (renamingId !== null && nav.contains(document.activeElement) && document.activeElement.closest("[data-conv-rename]")) return;
  // Un nom de dossier en cours de frappe non plus.
  if (folderFormOpen && nav.contains(document.activeElement) && document.activeElement.closest("[data-folder-form]") && $("#new-folder-name")?.value) return;
  const key = focusKey(nav);
  nav.innerHTML = html;
  restoreFocus(nav, key);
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

async function openAgentNav(role) {
  const r = await fetch(`/api/agents/${encodeURIComponent(role)}/open`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  const data = await r.json().catch(() => ({}));
  if (!location.hash.startsWith("#agent/")) return; // on est allé ailleurs entre-temps
  if (r.ok) return location.replace("#conversation");
  // Clark répond ailleurs : on relit la dernière conversation de l'agent, sans en changer.
  if (data.id) return location.replace(`#conversation/${data.id}`);
  location.replace("#conversation");
  sendError.textContent = data.error ?? "Conversation impossible à ouvrir.";
  sendError.hidden = false;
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
    // Un contact de l'équipe : on ouvre sa conversation (la plus récente, ou une neuve).
    view = "chat";
    void openAgentNav(arg);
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

