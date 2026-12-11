// ── Code : les tâches de code, ce qui tourne (et ce que l'agent fait en ce moment), ce qui attend ta relecture, ce qui est fini ──
// Pour s'y retrouver : un filtre, un projet, un tri, le regroupement par projet ; chaque tâche se renomme,
// s'épingle en haut de sa partie, et une tâche finie se range (retrouvable dans « Rangées »).

const CODE_LIVE = new Set(["waiting", "preparing", "working"]);
const CODE_DONE = new Set(["accepted", "discarded", "failed"]);
const CODE_STATUS_ORDER = { working: 0, preparing: 1, waiting: 2, review: 3, failed: 4, accepted: 5, discarded: 6 };
const CODE_VIEW_KEY = "clark.codeView";
let codeShowAll = false;
let codeShowArchived = false;
let codeRenaming = null;

/** Réglages de la vue, gardés dans le navigateur : projet, tri, regroupement (le filtre texte reste le temps de la page). */
const codeView = (() => {
  const base = { filter: "", project: "", sort: "recent", group: false };
  try {
    const v = JSON.parse(localStorage.getItem(CODE_VIEW_KEY) || "{}");
    return { ...base, project: typeof v.project === "string" ? v.project : "", sort: ["recent", "project", "status"].includes(v.sort) ? v.sort : "recent", group: v.group === true };
  } catch {
    return base;
  }
})();
const saveCodeView = () => localStorage.setItem(CODE_VIEW_KEY, JSON.stringify({ project: codeView.project, sort: codeView.sort, group: codeView.group }));

const CODE_ICON = {
  pin: `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M9.5 2.5 13.5 6.5 11 7.5 8.5 10 8 13 3 8l3-.5L8.5 5Z M5.5 10.5 2.5 13.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>`,
  rename: `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M10.5 2.5l3 3-8 8H2.5v-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
  archive: `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2.5 3.5h11v3h-11zM3.5 6.5v6h9v-6M6.5 9h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>`,
};

function codeDiff(t) {
  const files = t.diff?.files ?? [];
  if (!t.diff) return "";
  return `<span>${files.length} fichier${files.length > 1 ? "s" : ""}</span> <span class="d-add">+${t.diff.added}</span> <span class="d-del">−${t.diff.removed}</span>`;
}

function codeMeta(t) {
  const engine = t.engine ? (t.engine === "codex" ? "Codex" : "Claude") : "";
  // Sous un intertitre de projet (ou un seul projet choisi), le répéter sur chaque ligne n'apprend rien.
  const project = codeView.project || codeView.group ? "" : esc(t.project);
  return [project, engine, t.rounds > 1 ? `${t.rounds} tours` : "", `#${t.id}`].filter(Boolean).join(" · ");
}

/** Le titre : un lien vers la fiche, ou le champ pour le renommer. Une tâche épinglée le dit avant son titre. */
function codeTitle(t) {
  if (codeRenaming === t.id)
    return `<form class="code-rename" data-code-rename="${t.id}">
      <label class="visually-hidden" for="code-rename-${t.id}">Nouveau titre de la tâche #${t.id}</label>
      <input id="code-rename-${t.id}" name="title" value="${esc(t.title)}" maxlength="120" autocomplete="off" required />
      <button type="submit" class="btn secondary">Renommer</button>
      <button type="button" class="btn ghost" data-code-act="cancel-rename">Annuler</button>
    </form>`;
  return `<a class="code-title" href="#dev/${t.id}">${t.pinned ? `<span class="code-pinned" title="Épinglée">${CODE_ICON.pin}<span class="visually-hidden">Épinglée : </span></span>` : ""}${esc(t.title)}</a>`;
}

/** Renommer, épingler, ranger (une tâche finie seulement : acceptée ou jetée). */
function codeActions(t, { archived = false } = {}) {
  if (archived) return `<span class="code-actions"><button type="button" class="btn ghost code-act-text" data-code-act="unarchive" data-id="${t.id}">Ressortir</button></span>`;
  const btn = (act, icon, label, pressed) =>
    `<button type="button" class="code-act" data-code-act="${act}" data-id="${t.id}" aria-label="${label}" title="${label}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}>${CODE_ICON[icon]}</button>`;
  return `<span class="code-actions">
    ${btn("rename", "rename", `Renommer la tâche #${t.id}`)}
    ${btn(t.pinned ? "unpin" : "pin", "pin", t.pinned ? `Désépingler la tâche #${t.id}` : `Épingler la tâche #${t.id}`, Boolean(t.pinned))}
    ${t.status === "accepted" || t.status === "discarded" ? btn("archive", "archive", `Ranger la tâche #${t.id}`) : ""}
  </span>`;
}

/** Une tâche qui tourne : son état, son point d'étape, et ses dernières actions (fichiers lus, modifiés, commandes). */
function codeLiveCard(t) {
  const step = t.waiting
    ? "En attente d'un agent libre."
    : t.status === "preparing"
      ? "Prépare sa copie du projet."
      : t.checkpoint || (t.steps.length ? "" : "Lit le projet.");
  return `<article class="card code-card" data-status="${t.status}" data-code-task="${t.id}">
    <div class="code-card-head">
      ${codeTitle(t)}
      <span class="code-card-side">
        <span class="tag dev-${t.status}">${t.status === "working" && !t.waiting ? sprite("clark", { walking: true, size: 14 }) : ""}${devStatus[t.status] ?? t.status}</span>
        ${codeActions(t)}
      </span>
    </div>
    <p class="code-meta">${codeMeta(t)}</p>
    ${step ? `<p class="code-now">${esc(step)}</p>` : ""}
    ${t.steps.length ? renderSteps(t.steps.slice(-6)) : ""}
  </article>`;
}

/** La première vraie phrase d'un résumé, sans la mise en forme Markdown (**, `, titres). */
const codePlain = (text) =>
  (text.split("\n").map((l) => l.replace(/^#+\s*/, "").replace(/[*`_]/g, "").replace(/^Résumé\s*[—:-]\s*/i, "").trim()).find((line) => line && !/^(?:verdict|bilan)\s*:/i.test(line)) ?? "");

function codeRow(t, opts = {}) {
  const summary = codePlain(t.summary ?? "");
  const pr = t.pr ? `<a href="${esc(t.pr)}" target="_blank" rel="noopener noreferrer">PR</a>` : "";
  const when = t.at ? convWhen(t.at) : "";
  return `<li class="code-row" data-status="${t.status}" data-code-task="${t.id}">
    <span class="code-row-head">${codeTitle(t)}</span>
    <span class="code-row-side"><span class="tag dev-${t.status}">${devStatus[t.status] ?? t.status}</span>${codeActions(t, opts)}</span>
    <span class="code-row-meta">${codeMeta(t)}${t.diff ? ` · ${codeDiff(t)}` : ""}${pr ? ` · ${pr}` : ""}${when ? ` · ${esc(when)}` : ""}</span>
    ${summary ? `<span class="code-row-summary">${esc(summary)}</span>` : ""}
  </li>`;
}

/** Dans « Plus », à côté de Code : combien de tâches de code tournent (rien quand aucune). */
function renderCodeCount() {
  const el = $("#code-count");
  if (!el || !state) return;
  const n = (state.dev?.tasks ?? []).filter((t) => CODE_LIVE.has(t.status)).length;
  el.hidden = n === 0;
  el.textContent = n > 9 ? "9+" : String(n);
  el.setAttribute("aria-label", n ? `${n} tâche${n > 1 ? "s" : ""} de code en cours` : "");
}

const codeMatches = (t) => {
  if (codeView.project && t.project !== codeView.project) return false;
  const q = codeView.filter.trim().toLowerCase();
  if (!q) return true;
  return [t.title, t.project, t.instruction ?? "", `#${t.id}`].some((x) => String(x).toLowerCase().includes(q));
};

/** Épinglées d'abord, puis le tri choisi ; à égalité, la plus récente. */
function codeSorted(list) {
  const recent = (a, b) => String(b.at).localeCompare(String(a.at)) || b.id - a.id;
  const by = {
    recent,
    project: (a, b) => a.project.localeCompare(b.project, "fr") || recent(a, b),
    status: (a, b) => (CODE_STATUS_ORDER[a.status] ?? 9) - (CODE_STATUS_ORDER[b.status] ?? 9) || recent(a, b),
  }[codeView.sort];
  return [...list].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || by(a, b));
}

/** Une partie : à plat, ou un intertitre par projet (dans l'ordre alphabétique). */
function codeBlock(list, render, wrap) {
  if (!codeView.group || codeView.project) return wrap(list.map(render).join(""));
  const projects = [...new Set(list.map((t) => t.project))].sort((a, b) => a.localeCompare(b, "fr"));
  return projects
    .map((p) => {
      const of = list.filter((t) => t.project === p);
      return `<h3 class="code-project">${esc(p)} <span class="code-n">${of.length}</span></h3>${wrap(of.map(render).join(""))}`;
    })
    .join("");
}

function codeToolbar(projects) {
  const seg = ["", ...projects]
    .map((p) => `<button type="button" data-code-project="${esc(p)}" aria-pressed="${codeView.project === p}">${p ? esc(p) : "Tous"}</button>`)
    .join("");
  return `<div class="code-toolbar" role="group" aria-label="Organiser les tâches de code">
    <div class="code-filter">
      <label class="visually-hidden" for="code-filter">Filtrer les tâches de code</label>
      <input id="code-filter" type="search" placeholder="Filtrer" autocomplete="off" value="${esc(codeView.filter)}" />
    </div>
    ${projects.length > 1 ? `<div class="code-seg" role="group" aria-label="Projet">${seg}</div>` : ""}
    <select class="chip-select code-sort" id="code-sort" aria-label="Trier les tâches">
      <option value="recent"${codeView.sort === "recent" ? " selected" : ""}>Récentes d'abord</option>
      <option value="project"${codeView.sort === "project" ? " selected" : ""}>Par projet</option>
      <option value="status"${codeView.sort === "status" ? " selected" : ""}>Par état</option>
    </select>
    ${projects.length > 1 && !codeView.project ? `<label class="code-group-toggle"><input type="checkbox" id="code-group"${codeView.group ? " checked" : ""} /> Grouper par projet</label>` : ""}
  </div>`;
}

function renderCode() {
  const box = $("#code");
  if (!box || !state) return;
  // Un renommage ou un filtre en cours de frappe survit au rafraîchissement : valeur et curseur remis en place.
  const active = document.activeElement;
  const typing = active?.closest?.("[data-code-rename]") ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
  const filterFocus = active?.id === "code-filter" ? { start: active.selectionStart } : null;
  const all = state.dev?.tasks ?? [];
  const archivedAll = state.dev?.archived ?? [];
  const projects = [...new Set([...all, ...archivedAll].map((t) => t.project))].sort((a, b) => a.localeCompare(b, "fr"));
  if (codeView.project && !projects.includes(codeView.project)) codeView.project = "";
  const tasks = codeSorted(all.filter(codeMatches));
  const live = tasks.filter((t) => CODE_LIVE.has(t.status));
  const review = tasks.filter((t) => t.status === "review");
  const done = tasks.filter((t) => CODE_DONE.has(t.status));
  const shown = codeShowAll || codeView.filter.trim() ? done : done.slice(0, 15);
  const archived = codeSorted(archivedAll.filter(codeMatches));
  const filtered = Boolean(codeView.filter.trim() || codeView.project);
  const list = (rows) => `<ul class="code-list">${rows}</ul>`;
  renderCodeCount();
  box.innerHTML = `
    ${all.length + archivedAll.length ? codeToolbar(projects) : ""}
    <section class="code-group" aria-labelledby="code-live">
      <h2 class="code-group-title" id="code-live">En cours <span class="code-n">${live.length}</span></h2>
      ${live.length ? codeBlock(live, codeLiveCard, (x) => x) : `<p class="quiet">${filtered ? "Aucune tâche en cours ne correspond." : "Aucune tâche de code ne tourne."}</p>`}
    </section>
    ${
      review.length
        ? `<section class="code-group" aria-labelledby="code-review">
      <h2 class="code-group-title" id="code-review">À relire <span class="code-n">${review.length}</span></h2>
      ${codeBlock(review, (t) => codeRow(t), list)}
    </section>`
        : ""
    }
    <section class="code-group" aria-labelledby="code-done">
      <h2 class="code-group-title" id="code-done">Terminées <span class="code-n">${done.length}</span></h2>
      ${done.length ? codeBlock(shown, (t) => codeRow(t), list) : `<p class="quiet">${filtered ? "Aucune tâche terminée ne correspond." : "Rien de terminé pour l'instant."}</p>`}
      ${done.length > shown.length ? `<button type="button" class="btn ghost code-more" data-code-all>Voir les ${done.length - shown.length} autres</button>` : ""}
    </section>
    ${
      archivedAll.length
        ? `<section class="code-group" aria-labelledby="code-archived">
      <h2 class="code-group-title" id="code-archived">Rangées <span class="code-n">${archived.length}</span>
        <button type="button" class="btn ghost code-archived-toggle" data-code-archived aria-expanded="${codeShowArchived}">${codeShowArchived ? "Masquer" : "Afficher"}</button></h2>
      ${codeShowArchived ? (archived.length ? codeBlock(archived, (t) => codeRow(t, { archived: true }), list) : `<p class="quiet">Aucune tâche rangée ne correspond.</p>`) : ""}
    </section>`
        : ""
    }`;
  if (typing) {
    const input = box.querySelector("[data-code-rename] input");
    if (input) {
      input.value = typing.value;
      input.focus();
      input.setSelectionRange(typing.start, typing.end);
    }
  } else if (filterFocus) {
    const input = $("#code-filter");
    input?.focus();
    input?.setSelectionRange(filterFocus.start, filterFocus.start);
  }
}

async function codeAct(button, body) {
  button.disabled = true;
  try {
    await post(`/api/dev/tasks/${button.dataset.id}`, body);
  } catch (err) {
    button.disabled = false;
    button.closest("[data-code-task]")?.insertAdjacentHTML("beforeend", `<p class="inline-error code-error" role="alert">${esc(err.message)}</p>`);
  }
}

$("#view-code").addEventListener("click", (e) => {
  if (e.target.closest("[data-code-all]")) {
    codeShowAll = true;
    return renderCode();
  }
  if (e.target.closest("[data-code-archived]")) {
    codeShowArchived = !codeShowArchived;
    return renderCode();
  }
  const project = e.target.closest("[data-code-project]");
  if (project) {
    codeView.project = project.dataset.codeProject;
    saveCodeView();
    return renderCode();
  }
  const b = e.target.closest("[data-code-act]");
  if (!b) return;
  const act = b.dataset.codeAct;
  if (act === "cancel-rename") {
    codeRenaming = null;
    return renderCode();
  }
  if (act === "rename") {
    codeRenaming = Number(b.dataset.id);
    renderCode();
    const input = $(`#code-rename-${codeRenaming}`);
    input?.focus();
    input?.select();
    return;
  }
  if (act === "pin" || act === "unpin") return void codeAct(b, { action: "pin", pinned: act === "pin" });
  if (act === "archive" || act === "unarchive") return void codeAct(b, { action: "archive", archived: act === "archive" });
});

$("#view-code").addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-code-rename]");
  if (!form) return;
  e.preventDefault();
  const id = Number(form.dataset.codeRename);
  const submit = form.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    await post(`/api/dev/tasks/${id}`, { action: "rename", title: form.elements.title.value });
    codeRenaming = null;
    renderCode();
  } catch (err) {
    submit.disabled = false;
    form.querySelector(".inline-error")?.remove();
    form.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});

$("#view-code").addEventListener("keydown", (e) => {
  if (e.key === "Escape" && e.target.closest("[data-code-rename]")) {
    codeRenaming = null;
    renderCode();
  }
});

$("#view-code").addEventListener("input", (e) => {
  if (e.target.id !== "code-filter") return;
  codeView.filter = e.target.value;
  renderCode();
});

$("#view-code").addEventListener("change", (e) => {
  if (e.target.id === "code-sort") codeView.sort = e.target.value;
  else if (e.target.id === "code-group") codeView.group = e.target.checked;
  else return;
  saveCodeView();
  renderCode();
});
