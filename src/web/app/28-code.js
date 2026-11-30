// ── Code : les tâches de code, ce qui tourne (et ce que l'agent fait en ce moment), ce qui attend ta relecture, ce qui est fini ──

const CODE_LIVE = new Set(["waiting", "preparing", "working"]);
const CODE_DONE = new Set(["accepted", "discarded", "failed"]);
let codeShowAll = false;

function codeDiff(t) {
  const files = t.diff?.files ?? [];
  if (!t.diff) return "";
  return `<span>${files.length} fichier${files.length > 1 ? "s" : ""}</span> <span class="d-add">+${t.diff.added}</span> <span class="d-del">−${t.diff.removed}</span>`;
}

function codeMeta(t) {
  const engine = t.engine ? (t.engine === "codex" ? "Codex" : "Claude") : "";
  return [esc(t.project), engine, t.rounds > 1 ? `${t.rounds} tours` : "", `#${t.id}`].filter(Boolean).join(" · ");
}

/** Une tâche qui tourne : son état, son point d'étape, et ses dernières actions (fichiers lus, modifiés, commandes). */
function codeLiveCard(t) {
  const step = t.waiting
    ? "En attente d'un agent libre."
    : t.status === "preparing"
      ? "Prépare sa copie du projet."
      : t.checkpoint || (t.steps.length ? "" : "Lit le projet.");
  return `<article class="card code-card" data-status="${t.status}">
    <div class="code-card-head">
      <a class="code-title" href="#dev/${t.id}">${esc(t.title)}</a>
      <span class="tag dev-${t.status}">${t.status === "working" && !t.waiting ? sprite("clark", { walking: true, size: 14 }) : ""}${devStatus[t.status] ?? t.status}</span>
    </div>
    <p class="code-meta">${codeMeta(t)}</p>
    ${step ? `<p class="code-now">${esc(step)}</p>` : ""}
    ${t.steps.length ? renderSteps(t.steps.slice(-6)) : ""}
  </article>`;
}

/** La première vraie phrase d'un résumé, sans la mise en forme Markdown (**, `, titres). */
const codePlain = (text) =>
  (text.split("\n").map((l) => l.replace(/^#+\s*/, "").replace(/[*`_]/g, "").replace(/^Résumé\s*[—:-]\s*/i, "").trim()).find(Boolean) ?? "");

function codeRow(t) {
  const pr = t.pr ? `<a href="${esc(t.pr)}" target="_blank" rel="noopener noreferrer">PR</a>` : "";
  const when = t.at ? convWhen(t.at) : "";
  return `<li class="code-row" data-status="${t.status}">
    <a class="code-title" href="#dev/${t.id}">${esc(t.title)}</a>
    <span class="tag dev-${t.status}">${devStatus[t.status] ?? t.status}</span>
    <span class="code-row-meta">${codeMeta(t)}${t.diff ? ` · ${codeDiff(t)}` : ""}${pr ? ` · ${pr}` : ""}${when ? ` · ${esc(when)}` : ""}</span>
    ${t.summary ? `<span class="code-row-summary">${esc(codePlain(t.summary))}</span>` : ""}
  </li>`;
}

/** Sur l'icône : combien de tâches de code tournent (rien quand aucune). */
function renderCodeCount() {
  const el = $("#code-count");
  if (!el || !state) return;
  const n = (state.dev?.tasks ?? []).filter((t) => CODE_LIVE.has(t.status)).length;
  el.hidden = n === 0;
  el.textContent = n > 9 ? "9+" : String(n);
  el.setAttribute("aria-label", n ? `${n} tâche${n > 1 ? "s" : ""} de code en cours` : "");
}

function renderCode() {
  const box = $("#code");
  if (!box || !state) return;
  const tasks = [...(state.dev?.tasks ?? [])].sort((a, b) => String(b.at).localeCompare(String(a.at)) || b.id - a.id);
  const live = tasks.filter((t) => CODE_LIVE.has(t.status));
  const review = tasks.filter((t) => t.status === "review");
  const done = tasks.filter((t) => CODE_DONE.has(t.status));
  const shown = codeShowAll ? done : done.slice(0, 15);
  renderCodeCount();
  box.innerHTML = `
    <section class="code-group" aria-labelledby="code-live">
      <h2 class="code-group-title" id="code-live">En cours <span class="code-n">${live.length}</span></h2>
      ${live.length ? live.map(codeLiveCard).join("") : `<p class="quiet">Aucune tâche de code ne tourne.</p>`}
    </section>
    ${
      review.length
        ? `<section class="code-group" aria-labelledby="code-review">
      <h2 class="code-group-title" id="code-review">À relire <span class="code-n">${review.length}</span></h2>
      <ul class="code-list">${review.map(codeRow).join("")}</ul>
    </section>`
        : ""
    }
    <section class="code-group" aria-labelledby="code-done">
      <h2 class="code-group-title" id="code-done">Terminées <span class="code-n">${done.length}</span></h2>
      ${done.length ? `<ul class="code-list">${shown.map(codeRow).join("")}</ul>` : `<p class="quiet">Rien de terminé pour l'instant.</p>`}
      ${done.length > shown.length ? `<button type="button" class="btn ghost code-more" data-code-all>Voir les ${done.length - shown.length} autres</button>` : ""}
    </section>`;
}

$("#view-code").addEventListener("click", (e) => {
  if (e.target.closest("[data-code-all]")) {
    codeShowAll = true;
    renderCode();
  }
});
