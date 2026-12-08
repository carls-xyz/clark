// ── Réseaux sociaux : contenus validés, prêts à publier ─────────────────

function renderPublished(list) {
  if (!list.length) return "";
  return `<section class="block" aria-labelledby="h-publish">
    <div class="block-head"><h2 class="block-title" id="h-publish">Prêts à publier</h2><span class="block-count">${list.length}</span></div>
    <ul class="memories">${list
      .map(
        (p) => `<li>
          <span class="kind">${esc(p.platform)} · validé ${p.at ? shortDate(p.at) : ""}</span>
          <span>${esc(p.title)}</span>
          <span class="origin"><a href="${esc(p.media)}" download>Télécharger la vidéo</a> · ${esc((p.file ?? "").split("/workspace/")[1] ?? "")}</span>
        </li>`,
      )
      .join("")}</ul>
  </section>`;
}

// ── Automatisations planifiées ───────────────────────────────────────────

let autoFormOpen = false;
const lastStatus = { queued: "en file", running: "en cours", done: "faite", failed: "échec", needs_check: "à vérifier", abandoned: "abandonnée" };

function renderAutomationForm() {
  return `<form class="card auto-form" id="auto-form" novalidate>
    <label for="af-name">Nom</label>
    <input id="af-name" name="name" type="text" maxlength="80" placeholder="Point candidatures" />
    <label for="af-prompt">Consigne</label>
    <textarea id="af-prompt" name="prompt" rows="3" maxlength="4000" placeholder="Fais le point sur mes candidatures et propose les relances du jour"></textarea>
    <div class="auto-when">
      <div>
        <label for="af-frequency">Fréquence</label>
        <select id="af-frequency" name="frequency">
          <option value="daily">Chaque jour</option>
          <option value="weekdays" selected>En semaine</option>
          <option value="weekly">Chaque semaine</option>
          <option value="hourly">Chaque heure</option>
        </select>
      </div>
      <div class="af-weekday" hidden>
        <label for="af-weekday">Jour</label>
        <select id="af-weekday" name="weekday">
          ${["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"].map((d, i) => `<option value="${i + 1}">${d}</option>`).join("")}
        </select>
      </div>
      <div>
        <label for="af-time">Heure</label>
        <input id="af-time" name="time" type="time" value="09:00" />
      </div>
    </div>
    <label for="af-kind">Ce qu'elle lance</label>
    <select id="af-kind" name="kind">
      <option value="chat">Un message à Clark</option>
      <option value="team">L'équipe d'agents</option>
      <option value="dev"${(state.dev?.projects ?? []).length ? "" : " disabled"}>Une tâche dev, à relire</option>
    </select>
    <div class="af-project" hidden>
      <label for="af-project">Projet</label>
      <select id="af-project" name="projectId">${(state.dev?.projects ?? []).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
    </div>
    <div class="af-thread">
      <label for="af-thread">Où</label>
      <select id="af-thread" name="thread">
        <option value="main">Dans ta conversation</option>
        <option value="own">Dans son propre fil (le résultat t'est annoncé)</option>
        <option value="calendar">Dans le calendrier (rien dans ta conversation)</option>
      </select>
    </div>
    <label for="af-engine">Moteur et modèle</label>
    <select id="af-engine" name="engine"><option value="|">Moteur principal, réglages actuels</option>${(state.engines ?? [])
      .filter((e) => e.ready !== false)
      .map(
        (e) => `<optgroup label="${esc(ENGINE_NAMES[e.name] ?? e.name)}"><option value="${e.name}|">${esc(ENGINE_NAMES[e.name] ?? e.name)} · modèle des réglages</option>${(e.models ?? [])
          .map((m) => `<option value="${e.name}|${esc(m.id)}">${esc(ENGINE_NAMES[e.name] ?? e.name)} · ${esc(m.name)}</option>`)
          .join("")}</optgroup>`,
      )
      .join("")}</select>
    <label for="af-effort">Effort</label>
    <select id="af-effort" name="effort"><option value="">Celui des réglages</option>${[...new Set((state.engines ?? []).flatMap((e) => (e.models ?? []).flatMap((m) => m.efforts ?? [])))]
      .map((x) => `<option value="${x}">${esc(EFFORT_LABELS[x] ?? x)}</option>`)
      .join("")}</select>
    <label for="af-precheck">Pré-vérification <span class="optional">(facultatif)</span></label>
    <input id="af-precheck" name="precheck" type="text" maxlength="300" autocomplete="off" spellcheck="false" placeholder="gh pr list --state open | grep -q ." aria-describedby="af-precheck-hint" />
    <p class="quiet field-hint" id="af-precheck-hint">Une commande lancée juste avant : si elle échoue, l'occurrence est sautée et rien n'est consommé. Exemple : seulement s'il y a des PR ouvertes.</p>
    <label class="team-toggle" for="af-readonly"><input type="checkbox" id="af-readonly" name="readOnly" /> Lecture seule : rien ne peut être écrit, créé ni envoyé</label>
    <label class="team-toggle" for="af-vault"><input type="checkbox" id="af-vault" name="vaultAccord" /> Demander mon accord avant chaque écriture dans le coffre Obsidian</label>
    <label class="team-toggle" for="af-paused"><input type="checkbox" id="af-paused" name="paused" /> Créer en pause, pour l'essayer avec « Lancer maintenant » d'abord</label>
    <p class="inline-error" id="af-error" role="alert" hidden></p>
    <div class="card-actions">
      <button type="submit" class="btn primary">Créer</button>
      <button type="button" class="btn ghost" data-auto="cancel">Annuler</button>
    </div>
  </form>`;
}

function renderAutomations(list) {
  const items = list
    .map(
      (a) => `<div class="card auto${a.enabled ? "" : " off"}" data-automation="${a.id}">
        <p class="card-title">${esc(a.name)}${a.kind === "team" ? ` <span class="kind-line inline">équipe</span>` : a.kind === "dev" ? ` <span class="kind-line inline">tâche dev · ${esc(a.project ?? "?")}</span>` : ""}${a.thread === "own" ? ` <span class="kind-line inline">fil à part</span>` : a.thread === "calendar" ? ` <span class="kind-line inline">calendrier</span>` : ""}</p>
        <p class="auto-meta">${esc(a.schedule)} · prochaine : ${esc(a.next)}${a.engine ? ` · ${esc(ENGINE_NAMES[a.engine] ?? a.engine)}${a.model ? ` ${esc(a.model)}` : ""}${a.effort ? `, effort ${esc(EFFORT_LABELS[a.effort] ?? a.effort)}` : ""}` : ""}</p>
        ${a.precheck ? `<p class="auto-meta">Seulement si <code>${esc(a.precheck)}</code> réussit</p>` : ""}
        ${a.readOnly ? `<p class="auto-meta">Lecture seule</p>` : ""}
        ${a.vaultAccord ? `<p class="auto-meta">Te demande ton accord avant d'écrire dans le coffre</p>` : ""}
        <p class="auto-prompt" title="${esc(a.prompt)}">${esc(a.prompt)}</p>
        ${
          a.runs?.length
            ? `<details class="goal-log auto-runs"${ficheOpenIn(a.runs) ? " open" : ""}><summary>Dernières exécutions (${a.runs.length})</summary><ul class="auto-run-list">${a.runs
                .map((r) => {
                  const when = `${shortDate(r.at)} ${time(parseDate(r.at))}${r.manual ? " · à la main" : ""}`;
                  const what =
                    r.status === "skipped"
                      ? `sautée${r.note ? ` : ${esc(r.note)}` : ""}`
                      : r.status === "failed"
                        ? `en échec : ${esc(r.note ?? "")}`
                        : r.dev
                          ? `<a href="#dev/${r.dev.id}">tâche dev #${r.dev.id}</a> · ${devStatus[r.dev.status] ?? esc(r.dev.status ?? "?")}`
                          : r.task
                            ? lastStatus[r.task] ?? esc(r.task)
                            : r.phase === "precheck"
                              ? "pré-vérification en cours…"
                              : r.phase === "launching"
                                ? "lancement en cours…"
                                : "lancée";
                  // Fiche d'échec (34-fiche-echec.js) : dernière étape réussie, erreur, journal, même cause ailleurs.
                  const fiche = r.fiche ? ` <button type="button" class="link" data-fiche="${r.id}" aria-expanded="${ficheOpen.has(r.id)}">${ficheOpen.has(r.id) ? "Fermer la fiche" : "Fiche"}</button>` : "";
                  return `<li><span class="quiet">${when}</span><span>${what}${fiche}</span>${renderFicheSlot(r.id)}</li>`;
                })
                .join("")}</ul></details>`
            : ""
        }
        <div class="card-actions">
          <button type="button" class="btn secondary" data-auto="run">Lancer maintenant</button>
          <ui-menu data-auto-more>
            <ui-menu-trigger><button type="button" class="btn secondary more-btn" aria-label="Plus d'actions pour « ${esc(a.name)} »"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3" fill="currentColor" /><circle cx="8" cy="8" r="1.3" fill="currentColor" /><circle cx="12.5" cy="8" r="1.3" fill="currentColor" /></svg></button></ui-menu-trigger>
            <ui-menu-content class="menu-more" align="start">
              ${a.kind === "dev" ? "" : a.thread === "calendar" ? `<ui-menu-item value="calendar">Voir le calendrier</ui-menu-item><ui-menu-item value="thread:main">Remettre dans la conversation</ui-menu-item>` : `<ui-menu-item value="thread:calendar">Mettre dans le calendrier</ui-menu-item>`}
              <ui-menu-item value="${a.enabled ? "disable" : "enable"}">${a.enabled ? "Couper" : "Réactiver"}</ui-menu-item>
              <ui-menu-separator></ui-menu-separator>
              <ui-menu-item value="delete" class="danger">Supprimer</ui-menu-item>
            </ui-menu-content>
          </ui-menu>
        </div>
      </div>`,
    )
    .join("");
  return `<section class="block" aria-labelledby="h-auto">
    <div class="block-head"><h2 class="block-title" id="h-auto">Automatisations</h2>${list.length ? `<span class="block-count">${list.length}</span>` : ""}</div>
    ${list.length ? items : autoFormOpen ? "" : `<p class="quiet">Aucune. Une automatisation lance une consigne toute seule, à heure fixe (heure de Paris).</p>`}
    ${autoFormOpen ? renderAutomationForm() : `<button type="button" class="btn secondary auto-new" data-auto="new">Nouvelle automatisation</button>`}
  </section>`;
}

side.addEventListener("change", (e) => {
  if (e.target.id === "af-frequency") side.querySelector(".af-weekday").hidden = e.target.value !== "weekly";
  if (e.target.id === "af-kind") {
    side.querySelector(".af-project").hidden = e.target.value !== "dev";
    side.querySelector(".af-thread").hidden = e.target.value === "dev";
  }
});

// Le menu « … » d'une automatisation : ses choix passent par le même chemin que les boutons.
document.addEventListener("action", (e) => {
  const menu = e.target.closest?.("[data-auto-more]");
  if (!menu) return;
  const [action, thread] = String(e.detail.value).split(":");
  if (action === "calendar") {
    location.hash = "#calendrier";
    return;
  }
  const proxy = document.createElement("button");
  proxy.type = "button";
  proxy.hidden = true;
  proxy.dataset.auto = action;
  if (thread) proxy.dataset.thread = thread;
  menu.closest("[data-automation]").querySelector(".card-actions").append(proxy);
  proxy.click();
  proxy.remove();
}, true);

side.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-auto]");
  if (!button) return;
  const action = button.dataset.auto;
  if (action === "new") {
    autoFormOpen = true;
    render();
    side.querySelector("#af-name")?.focus();
    return;
  }
  if (action === "cancel") {
    autoFormOpen = false;
    render();
    return;
  }
  const card = button.closest("[data-automation]");
  if (action === "delete" && !(await ask("Supprimer cette automatisation ?", "Elle ne se lancera plus. Les tâches déjà faites restent dans l'historique.", "Supprimer"))) return;
  button.disabled = true;
  try {
    await post(`/api/automations/${card.dataset.automation}`, action === "thread" ? { action, thread: button.dataset.thread } : { action });
  } catch (err) {
    button.disabled = false;
    card.querySelector(".inline-error")?.remove();
    card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});

side.addEventListener("submit", async (e) => {
  const form = e.target.closest("#auto-form");
  if (!form) return;
  e.preventDefault();
  const f = form.elements;
  const error = form.querySelector("#af-error");
  const body = {
    name: f.name.value.trim(),
    prompt: f.prompt.value.trim(),
    frequency: f.frequency.value,
    time: f.time.value,
    weekday: Number(f.weekday.value),
    kind: f.kind.value,
    projectId: f.kind.value === "dev" ? Number(f.projectId.value) : null,
    thread: f.thread.value,
    engine: f.engine.value.split("|")[0],
    model: f.engine.value.split("|")[1] ?? "",
    effort: f.engine.value.split("|")[0] ? f.effort.value : "",
    precheck: f.precheck.value.trim(),
    vaultAccord: f.vaultAccord.checked,
    readOnly: f.readOnly.checked,
    enabled: !f.paused.checked,
  };
  // Vérifié aussi par le serveur ; ici, pour placer le message à côté du bon champ.
  const fail = (msg, field) => {
    error.textContent = msg;
    error.hidden = false;
    form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
    if (field) {
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", "af-error");
      field.focus();
    }
  };
  if (body.name.length < 2) return fail("Donne un nom (2 caractères au moins)", f.name);
  if (body.prompt.length < 5) return fail("Écris la consigne (5 caractères au moins)", f.prompt);
  if (!/^\d\d:\d\d$/.test(body.time)) return fail("Choisis une heure", f.time);
  if (form.dataset.busy) return; // double clic, ou Entrée deux fois : une seule création
  form.dataset.busy = "1";
  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    await post("/api/automations", body);
    autoFormOpen = false;
    render();
  } catch (err) {
    fail(err.message);
  } finally {
    delete form.dataset.busy;
    if (submit) submit.disabled = false;
  }
});

// ── Historique des automatisations : période, bandeau de synthèse, liste par pages ──
// Lu à la demande par /api/automations/history (pas dans l'état poussé). Les comptes du bandeau
// portent sur toute la période, pages suivantes comprises : c'est le serveur qui les fait.

const autoHist = { days: 30, page: 1, data: null, loading: false, error: "", stamp: null, seq: 0 };
const AH_LABELS = { success: "Réussie", interrupted: "Interrompue", failed: "En échec", skipped: "Sautée", running: "En cours", unknown: "Inconnue" };
const AH_BAND = [
  ["success", "Réussies"],
  ["interrupted", "Interrompues"],
  ["failed", "En échec"],
];

/** Durée lisible : « 0 s », « 42 s », « 3 min 05 s », « 1 h 02 min ». Inconnue : null. */
function autoHistDuration(s) {
  if (s === null || s === undefined || !Number.isFinite(s)) return null;
  const pad2 = (n) => String(n).padStart(2, "0");
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${pad2(s % 60)} s`;
  return `${Math.floor(s / 3600)} h ${pad2(Math.floor((s % 3600) / 60))} min`;
}

/** Ce qui change quand une exécution part ou finit : la liste est alors relue. */
function autoHistStamp() {
  return (state.automations ?? []).map((a) => (a.runs ?? []).map((r) => `${r.id}:${r.status}:${r.task ?? ""}:${r.dev?.status ?? ""}`).join(",")).join("|");
}

/** Relit la période et la page choisies. Depuis un rendu en cours, pas de second rendu imbriqué. */
async function loadAutoHist({ fromRender = false } = {}) {
  const seq = ++autoHist.seq;
  const { days, page } = autoHist;
  autoHist.loading = true;
  autoHist.stamp = autoHistStamp();
  if (!fromRender && view === "settings") renderSettingsPage();
  try {
    const res = await fetch(`/api/automations/history?jours=${days}&page=${page}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `Erreur ${res.status}`);
    if (seq !== autoHist.seq) return; // une période ou une page plus récente a été demandée
    autoHist.data = data;
    autoHist.page = data.page;
    autoHist.error = "";
  } catch (err) {
    if (seq !== autoHist.seq) return;
    autoHist.error = err.message;
  } finally {
    if (seq === autoHist.seq) {
      autoHist.loading = false;
      if (view === "settings") renderSettingsPage();
    }
  }
}

function renderAutoHistBand(d, loading) {
  const total = d ? d.total : null;
  const cells = AH_BAND.map(
    ([key, label]) => `<div class="ah-cell" data-outcome="${key}">
      <span class="ah-label"><span class="ah-mark" aria-hidden="true"></span>${label}</span>
      <span class="ah-num">${d ? d.counts[key] : "–"}</span>
    </div>`,
  ).join("");
  const others = d ? [d.counts.skipped ? `${d.counts.skipped} sautée${d.counts.skipped > 1 ? "s" : ""}` : "", d.counts.running ? `${d.counts.running} en cours` : "", d.counts.unknown ? `${d.counts.unknown} inconnue${d.counts.unknown > 1 ? "s" : ""}` : ""].filter(Boolean) : [];
  const line = loading
    ? "Chargement…"
    : d
      ? `${total} exécution${total > 1 ? "s" : ""} sur ${d.days} jours${others.length ? ` · hors bandeau : ${others.join(", ")}` : ""}`
      : "";
  return `<div class="ah-band${loading ? " is-loading" : ""}" role="group" aria-label="Synthèse sur ${autoHist.days} jours">${cells}</div>
    <p class="ah-sum quiet" role="status">${esc(line)}</p>`;
}

function renderAutoHistRows(d) {
  return d.rows
    .map((r) => {
      const at = parseDate(r.at);
      const dur = autoHistDuration(r.seconds);
      const link = r.devId ? ` · <a href="#dev/${r.devId}">tâche dev #${r.devId}</a>` : "";
      const title = r.note ? ` title="${esc(r.note)}"` : "";
      return `<tr data-outcome="${r.outcome}">
        <th scope="row" class="ah-name"><span>${esc(r.name)}</span>${r.manual ? `<span class="ah-sub">à la main</span>` : ""}</th>
        <td class="ah-date"><time datetime="${esc(r.at.replace(" ", "T"))}Z">${esc(shortDate(r.at))} ${esc(time(at))}</time></td>
        <td class="ah-status"${title}><span class="ah-mark" aria-hidden="true"></span>${AH_LABELS[r.outcome] ?? esc(r.outcome)}${link}</td>
        <td class="ah-dur">${dur === null ? `<span aria-label="durée inconnue">—</span>` : dur}</td>
      </tr>`;
    })
    .join("");
}

function renderAutomationHistory() {
  // Une exécution vient de partir ou de finir : on relit la période affichée.
  // Relu seulement quand la rubrique est visible (onglet « Ce qu'il fait seul », ou une recherche).
  const shown = settingsTab === "seul" || settingsQuery.trim();
  if (shown && !autoHist.loading && autoHist.stamp !== autoHistStamp()) void loadAutoHist({ fromRender: true });
  const loading = autoHist.loading;
  // Pendant un changement de période ou de page, l'ancien contenu reste en place (atténué) :
  // la mise en page ne saute pas. Une période qui n'a pas pu être lue n'affiche pas l'ancienne.
  const d = autoHist.data && (loading || autoHist.data.days === autoHist.days) ? autoHist.data : null;
  const range = `<div class="dash-range ah-range" role="group" aria-label="Période de l'historique">${[7, 30, 90]
    .map((n) => `<button type="button" data-ah-days="${n}" aria-pressed="${n === autoHist.days}" aria-label="${n} jours">${n} j</button>`)
    .join("")}</div>`;
  let body;
  if (autoHist.error && !d) body = `<p class="inline-error" role="alert">Historique indisponible : ${esc(autoHist.error)}</p>`;
  else if (!d) body = "";
  else if (!d.total) body = `<p class="quiet ah-empty">Aucune exécution sur ${d.days} jours.</p>`;
  else
    body = `<div class="ah-table-wrap"><table class="ah-table">
        <caption class="visually-hidden">Exécutions sur ${d.days} jours, page ${d.page} sur ${d.pages}</caption>
        <thead><tr><th scope="col">Automatisation</th><th scope="col">Date</th><th scope="col">Statut</th><th scope="col" class="ah-dur">Durée</th></tr></thead>
        <tbody>${renderAutoHistRows(d)}</tbody>
      </table></div>
      ${
        d.pages > 1
          ? `<nav class="ah-pages" aria-label="Pages de l'historique">
          <button type="button" class="btn secondary" data-ah-page="prev"${d.page <= 1 ? " disabled" : ""}>Précédente</button>
          <span class="quiet">Page ${d.page} sur ${d.pages}</span>
          <button type="button" class="btn secondary" data-ah-page="next"${d.page >= d.pages ? " disabled" : ""}>Suivante</button>
        </nav>`
          : ""
      }
      ${autoHist.error ? `<p class="inline-error" role="alert">${esc(autoHist.error)}</p>` : ""}`;
  return `<section class="block ah" aria-labelledby="h-auto-hist" aria-busy="${loading}">
    <div class="block-head"><h2 class="block-title" id="h-auto-hist">Historique des automatisations</h2>${range}</div>
    ${renderAutoHistBand(d, loading)}
    <div class="ah-list${loading && d ? " is-loading" : ""}">${body}</div>
  </section>`;
}

side.addEventListener("click", (e) => {
  const days = e.target.closest("[data-ah-days]");
  if (days) {
    const n = Number(days.dataset.ahDays);
    if (n === autoHist.days && autoHist.data?.days === n) return;
    autoHist.days = n;
    autoHist.page = 1;
    void loadAutoHist();
    return;
  }
  const page = e.target.closest("[data-ah-page]");
  if (page && !page.disabled) {
    // « prev » / « next » plutôt qu'un numéro : le bouton garde le focus d'une page à l'autre.
    const last = autoHist.data?.pages ?? 1;
    autoHist.page = Math.min(last, Math.max(1, autoHist.page + (page.dataset.ahPage === "next" ? 1 : -1)));
    void loadAutoHist();
  }
});

const teamStatus = {
  waiting: "en attente",
  queued: "en file",
  running: "en cours",
  done: "fait",
  needs_check: "à vérifier",
  failed: "échec",
  abandoned: "abandonné",
};

const engineNames = { claude: "Claude", codex: "Codex" };
const roleNames = { plan: "Plan", chercheur: "Chercheur", contenu: "Contenu", redacteur: "Rédacteur", relecteur: "Relecteur", temporaire: "Temporaires", synthese: "Synthèse" };

/** Moteur par rôle : affiché seulement quand il diffère du moteur principal, ou qu'il manque. */
function renderRoleEngines(clark) {
  const special = (clark.roleEngines ?? []).filter((r) => r.special);
  if (!special.length) return "";
  const items = special.map(
    (r) =>
      `${roleNames[r.role] ?? r.role} → ${engineNames[r.actual] ?? r.actual}${r.actual !== r.wanted ? ` (${engineNames[r.wanted] ?? r.wanted} indisponible)` : ""}`,
  );
  return `<p class="channels">Moteurs par rôle : ${esc(items.join(" · "))}</p>`;
}

/** Arbre de l'équipe : Plan → Chercheur → Rédacteur → Relecteur, avec le statut de chacun. */
function renderTeam(team) {
  // Le moteur de chaque agent n'est affiché que si l'équipe en mélange plusieurs (regard croisé).
  const mixed = new Set(team.agents.map((a) => a.engine).filter(Boolean)).size > 1;
  return `<div class="team">
    <p class="team-plan"><span>Plan</span> ${esc(team.plan)}</p>
    <ol class="team-agents">${team.agents
      .map(
        (a) => `<li data-status="${a.status}">
          <span class="dot" aria-hidden="true"></span>
          <span class="who">${sprite(a.temporary ? "temporaire" : a.role ?? roleOfName(a.name), { walking: a.status === "running" })}${esc(a.name)}${a.round && a.round > 1 ? ` <span class="round">v${a.round}</span>` : ""}${a.temporary ? ` <span class="round">temporaire</span>` : ""}${mixed && a.engine ? ` <span class="round">${esc(engineNames[a.engine] ?? a.engine)}</span>` : ""}</span>
          <span class="state">${teamStatus[a.status] ?? esc(a.status)}</span>
          ${a.after ? `<span class="detail wrap">${esc(a.after)}</span>` : ""}
          ${a.checkpoint ? `<span class="checkpoint" title="Point d'étape de l'agent">${esc(a.checkpoint)}</span>` : ""}
          ${a.detail ? `<span class="detail" title="${esc(a.detail)}">${esc(a.detail)}</span>` : ""}
        </li>`,
      )
      .join("")}</ol>
  </div>`;
}

// ── Tour de veille : propositions de Clark ──────────────────────────────

function heartbeatLine(h) {
  if (!h || h.minutes <= 0) return `<p class="quiet">Tour de veille coupé.</p>`;
  const next = h.next ? new Date(h.next).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : null;
  const when = h.why === "prochain tour" && next ? `prochain tour à ${next}` : h.why === "maintenant" ? "tour en cours de lancement" : h.why;
  return `<p class="quiet">Tour de veille toutes les ${h.minutes} min, de 8 h à 22 h : ${esc(when)}. <button type="button" class="link" data-heartbeat="run">Faire un tour maintenant</button></p>`;
}

const INITIATIVE_CATEGORY = { relance: "Relance", echeance: "Échéance", tri: "Tri", dev: "Dev", compte: "Compte", info: "Lire, résumer", autre: "Autre" };
const DECLINE_KIND = [
  ["pas_utile", "Pas utile"],
  ["pas_maintenant", "Pas maintenant"],
  ["deja_fait", "Déjà fait"],
  ["autre", "Autre raison"],
];
const OUTCOME_LABEL = { atteint: ["Critère atteint", "idea-go"], partiel: ["En partie", "idea-later"], rate: ["Raté", "cal-failed"], termine: ["Terminé", ""] };

function initiativeCards(list) {
  return list
    .map(
      (i) => `<div class="card" data-initiative="${i.id}">
        <div class="idea-tags"><span class="tag">Proposition</span>${i.category && i.category !== "autre" ? `<span class="tag idea-origin">${esc(INITIATIVE_CATEGORY[i.category] ?? i.category)}</span>` : ""}</div>
        <p class="card-title">${esc(i.title)}</p>
        <p class="card-note">${esc(i.why)}</p>
        ${i.source ? `<p class="auto-meta">source : ${esc(i.source)}</p>` : ""}
        <p class="auto-prompt" title="${esc(i.action)}">Si tu acceptes : ${esc(i.action)}</p>
        ${i.success ? `<p class="auto-meta">Réussi si : ${esc(i.success)}</p>` : ""}
        <div class="card-actions">
          <button type="button" class="btn primary" data-initiative-action="accept">Accepter</button>
          <button type="button" class="btn ghost" data-initiative-decline-open aria-expanded="false">Refuser</button>
        </div>
        <div class="initiative-decline refuse-panel" role="group" aria-label="Pourquoi tu refuses" hidden>
          <label class="visually-hidden" for="refuse-i${i.id}">Pourquoi, en quelques mots (facultatif)</label>
          <input id="refuse-i${i.id}" class="refuse-why" type="text" maxlength="200" placeholder="Pourquoi ? (facultatif, Entrée pour refuser)" autocomplete="off" />
          <div class="card-actions"><span class="quiet refuse-as">Refuser comme :</span>${DECLINE_KIND.map(([k, l]) => `<button type="button" class="btn ghost" data-initiative-action="decline" data-kind="${k}">${l}</button>`).join("")}</div>
        </div>
      </div>`,
    )
    .join("");
}

/** Propositions terminées : le résultat, et ton avis en un clic (pendant 3 jours). */
function feedbackCards(list) {
  return list
    .map((i) => {
      const o = OUTCOME_LABEL[i.outcome] ?? ["Terminé", ""];
      return `<div class="card" data-initiative="${i.id}">
        <div class="idea-tags"><span class="tag ${o[1]}">${o[0]}</span></div>
        <p class="card-title">${esc(i.title)}</p>
        ${i.success ? `<p class="auto-meta">Réussi si : ${esc(i.success)}</p>` : ""}
        ${i.note ? `<p class="card-note">${esc(i.note)}</p>` : ""}
        <div class="card-actions">
          <span class="quiet">C'était utile ?</span>
          <button type="button" class="btn secondary" data-initiative-feedback="utile">Utile</button>
          <button type="button" class="btn ghost" data-initiative-feedback="inutile">Pas utile</button>
        </div>
      </div>`;
    })
    .join("");
}

/** Activité › Bilan des propositions : par catégorie sur 30 jours, et le parcours des 10 dernières. */
function renderInitiativeBilan() {
  const loop = state.initiativeLoop;
  if (!loop || (!loop.stats.length && !loop.recent.length)) return "";
  const rate = (a, b) => (b ? `${Math.round((a / b) * 100)} %` : "—");
  const rows = loop.stats
    .map(
      (c) => `<tr>
        <th scope="row">${esc(c.label)}${c.verdict === "eviter" ? ` <span class="tag cal-failed">à éviter</span>` : c.verdict === "marche" ? ` <span class="tag idea-go">ça marche</span>` : ""}</th>
        <td>${c.proposed}</td><td>${rate(c.accepted, c.proposed)}</td><td>${rate(c.reached, c.finished)}</td><td>${rate(c.useful, c.feedback)}</td>
      </tr>`,
    )
    .join("");
  const step = (i) => {
    if (i.status === "pending") return "en attente";
    if (i.status === "declined") return `refusée${i.declineKind ? ` (${(DECLINE_KIND.find(([k]) => k === i.declineKind) ?? ["", ""])[1].toLowerCase()})` : ""}`;
    const parts = [i.auto ? "lancée seule" : "acceptée"];
    if (i.outcome) parts.push((OUTCOME_LABEL[i.outcome] ?? ["terminé"])[0].toLowerCase());
    // Acceptées avant la boucle d'initiatives : pas de tâche liée, rien à mesurer.
    else if (i.taskId || i.goalId) parts.push("en cours");
    if (i.feedback) parts.push(i.feedback === "utile" ? "utile" : "pas utile");
    return parts.join(" · ");
  };
  const recent = loop.recent
    .map((i) => `<li><span class="quiet">${shortDate(i.at)}</span><span>${esc(i.title)}</span><span class="tag">${esc(INITIATIVE_CATEGORY[i.category] ?? i.category)}</span><span class="quiet">${esc(step(i))}</span></li>`)
    .join("");
  return `<h2 class="activity-group" id="h-bilan">Bilan des propositions</h2>
    ${rows ? `<table class="bilan-table"><caption class="visually-hidden">Par catégorie, sur 30 jours</caption><thead><tr><th scope="col">30 jours</th><th scope="col">Proposées</th><th scope="col">Acceptées</th><th scope="col">Critère atteint</th><th scope="col">Utiles</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
    ${recent ? `<ul class="health-list">${recent}</ul>` : ""}
    <p class="quiet">Le tour de veille reçoit ce bilan : une catégorie « à éviter » n'est plus proposée, sauf urgence.</p>`;
}

function renderInitiatives(list, heartbeat) {
  const cards = initiativeCards(list);
  return `<section class="block" aria-labelledby="h-initiatives">
    <div class="block-head"><h2 class="block-title" id="h-initiatives">Propositions de Clark</h2>${list.length ? `<span class="block-count">${list.length}</span>` : ""}</div>
    ${cards || `<p class="quiet">Aucune pour l'instant.</p>`}
    ${heartbeatLine(heartbeat)}
  </section>`;
}

// ── Mails : chaque envoi attend ton accord, sur le texte exact ─────────────

/** Mail à valider : dans le fil, comme une demande d'accord, avec le texte exact. */
function renderMailCard(m) {
  return `<section class="ask" data-mail="${m.id}" aria-label="Mail à valider">
    <div class="ask-head"><h2 class="ask-title">${sprite("clark", { size: 18 })}${m.reply ? "Clark veut répondre à un mail" : "Clark veut envoyer un mail"}</h2></div>
    <p class="ask-why">Il part tel quel si tu cliques sur Envoyer. Rien ne part sans toi.</p>
    <dl class="mail-head">
      <dt>À</dt><dd>${esc(m.to)}</dd>
      ${m.cc ? `<dt>Cc</dt><dd>${esc(m.cc)}</dd>` : ""}
      <dt>Objet</dt><dd>${esc(m.subject)}</dd>
    </dl>
    <pre class="mail-body">${esc(m.body)}</pre>
    <div class="ask-actions">
      <button type="button" class="btn primary" data-mail-action="send">Envoyer</button>
      <button type="button" class="btn secondary" data-mail-action="refuse">Refuser</button>
    </div>
  </section>`;
}

side.addEventListener("click", async (e) => {
  const mailButton = e.target.closest("[data-mail-action]");
  if (mailButton) {
    const card = mailButton.closest("[data-mail]");
    card.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      await post(`/api/mails/${card.dataset.mail}`, { action: mailButton.dataset.mailAction });
    } catch (err) {
      card.querySelectorAll("button").forEach((b) => (b.disabled = false));
      card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
    }
    return;
  }
  const run = e.target.closest("[data-heartbeat]");
  if (run) {
    run.disabled = true;
    try {
      await post("/api/heartbeat/run", {});
      run.textContent = "Tour lancé";
    } catch (err) {
      run.disabled = false;
      run.insertAdjacentHTML("afterend", `<span class="inline-error" role="alert"> ${esc(err.message)}</span>`);
    }
    return;
  }
  // Refuser : les raisons apparaissent (pas utile, pas maintenant, déjà fait, autre).
  const open = e.target.closest("[data-initiative-decline-open]");
  if (open) {
    const row = open.closest("[data-initiative]").querySelector(".initiative-decline");
    row.hidden = !row.hidden;
    open.setAttribute("aria-expanded", String(!row.hidden));
    if (!row.hidden) row.querySelector(".refuse-why")?.focus();
    return;
  }
  const fb = e.target.closest("[data-initiative-feedback]");
  if (fb) {
    const card = fb.closest("[data-initiative]");
    card.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      await post(`/api/initiatives/${card.dataset.initiative}`, { action: "feedback", value: fb.dataset.initiativeFeedback });
    } catch (err) {
      card.querySelectorAll("button").forEach((b) => (b.disabled = false));
      card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
    }
    return;
  }
  const button = e.target.closest("[data-initiative-action]");
  if (!button) return;
  const card = button.closest("[data-initiative]");
  card.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    const why = button.dataset.initiativeAction === "decline" ? (card.querySelector(".refuse-why")?.value.trim() ?? "") : "";
    await post(`/api/initiatives/${card.dataset.initiative}`, { action: button.dataset.initiativeAction, ...(button.dataset.kind ? { kind: button.dataset.kind } : {}), ...(why ? { reason: why } : {}) });
  } catch (err) {
    card.querySelectorAll("button").forEach((b) => (b.disabled = false));
    card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});

