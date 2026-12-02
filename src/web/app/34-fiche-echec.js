// ── Fiche d'échec d'une exécution d'automatisation ──────────────────────
// Ouverte depuis « Dernières exécutions » d'une automatisation (06). Ses données viennent de
// /api/automations/runs/:id/fiche, déjà assainies et bornées par le serveur : rien n'est recalculé ici.

// Lus par renderAutomations (06) au rendu : var, pour exister avant ce fichier.
// ficheOpen : exécution dont la fiche est dépliée → exécution affichée (elle-même, ou une exécution d'origine du groupe).
var ficheOpen = new Map();
var ficheData = new Map();

/** La fiche est-elle ouverte pour une des exécutions de cette liste ? (Pour garder le dépliant ouvert.) */
function ficheOpenIn(runs) {
  return (runs ?? []).some((r) => ficheOpen.has(r.id));
}

async function loadFiche(id) {
  try {
    const res = await fetch(`/api/automations/runs/${id}/fiche`);
    const data = await res.json().catch(() => ({}));
    ficheData.set(id, res.ok ? data : { error: data.error ?? `Erreur ${res.status}` });
  } catch (err) {
    ficheData.set(id, { error: err.message });
  }
  render();
}

function ficheWhen(at) {
  return at ? `${shortDate(at)} ${time(parseDate(at))}` : "date inconnue";
}

function renderFicheBody(d) {
  if (!d) return `<p class="quiet">Chargement…</p>`;
  if (d.error) return `<p class="inline-error">Fiche indisponible : ${esc(d.error)}</p>`;
  const interrupted = d.outcome === "interrupted";
  const engine = d.engine ? esc(ENGINE_NAMES[d.engine] ?? d.engine) : "Moteur inconnu";
  const head = `<p class="fiche-state" data-outcome="${esc(d.outcome)}">${interrupted ? "Interrompue" : "En échec"}${interrupted && d.interruption ? ` · ${esc(d.interruption)}` : ""}</p>
    <p class="auto-meta">${esc(d.run.name)} · ${esc(d.run.kind)} · ${engine} · ${ficheWhen(d.run.at)}${d.run.manual ? " · à la main" : ""}${d.run.taskId ? ` · tâche #${d.run.taskId}` : ""}${d.run.devTaskId ? ` · <a href="#dev/${d.run.devTaskId}">tâche dev #${d.run.devTaskId}</a>` : ""}</p>`;
  const traces =
    d.traces === "absent"
      ? `<p class="quiet">Traces absentes : exécution sans tâche enregistrée (ancienne, ou arrêtée avant de partir).</p>`
      : d.traces === "partial"
        ? `<p class="quiet">Traces partielles : la tâche existe, mais aucune étape n'a été enregistrée.</p>`
        : "";
  const last = `<dt>Dernière étape réussie</dt><dd>${d.lastSuccess ? esc(d.lastSuccess.text) : d.traces === "ok" ? "Aucune étape réussie" : "Inconnue"}</dd>`;
  const message = d.firstError.message
    ? `<code>${esc(d.firstError.message)}</code>`
    : d.firstError.omitted
      ? `<span class="quiet">Message omis : il n'a pas pu être nettoyé de façon sûre.</span>`
      : `<span class="quiet">Erreur inconnue</span>`;
  const error = `<dt>${interrupted ? "Où elle s'est arrêtée" : "Première erreur bloquante"}</dt><dd>${esc(d.firstError.step)}${interrupted && !d.firstError.message && !d.firstError.omitted ? "" : `<br />${message}`}</dd>`;
  const log = d.log.lines.length
    ? `<p class="field-label">Journal</p><ol class="fiche-log">${d.log.lines.map((l) => `<li><span class="quiet">${esc(l.status)}</span> ${esc(l.text)}</li>`).join("")}</ol>`
    : "";
  const omitted = d.log.omitted ? `<p class="quiet">${d.log.omitted} ligne${d.log.omitted > 1 ? "s" : ""} omise${d.log.omitted > 1 ? "s" : ""} (pas nettoyable de façon sûre).</p>` : "";
  const group = d.group
    ? `<p class="field-label">Même cause</p>
      <p class="auto-meta">${d.group.count} exécution${d.group.count > 1 ? "s" : ""} en échec sur les ${d.group.window} dernières, toutes automatisations confondues${d.group.kinds.length > 1 ? ` (${d.group.kinds.map(esc).join(", ")})` : ""}.</p>
      <ul class="fiche-group">${d.group.runs
        .map((g) =>
          g.runId === d.run.id
            ? `<li><span class="quiet">${ficheWhen(g.at)}</span> ${esc(g.name)} · ${esc(g.kind)} (celle-ci)</li>`
            : `<li><span class="quiet">${ficheWhen(g.at)}</span> <button type="button" class="link" data-fiche-show="${g.runId}">${esc(g.name)} · ${esc(g.kind)}</button></li>`,
        )
        .join("")}</ul>`
    : interrupted
      ? `<p class="quiet">Une interruption n'est pas regroupée avec les échecs.</p>`
      : `<p class="quiet">Pas de regroupement : la cause est inconnue ou n'a pas pu être nettoyée.</p>`;
  return `${head}${traces}<dl class="fiche-facts">${last}${error}</dl>${log}${omitted}${group}`;
}

/** L'emplacement de la fiche sous une exécution de la liste (vide si elle est fermée). */
function renderFicheSlot(runId) {
  if (!ficheOpen.has(runId)) return "";
  const shown = ficheOpen.get(runId);
  const back = shown !== runId ? `<button type="button" class="link" data-fiche-back="${runId}">Revenir à cette exécution</button>` : "";
  return `<div class="fiche-echec" data-fiche-slot="${runId}">${back}${renderFicheBody(ficheData.get(shown))}</div>`;
}

document.addEventListener("click", (e) => {
  const toggle = e.target.closest?.("[data-fiche]");
  if (toggle) {
    const id = Number(toggle.dataset.fiche);
    if (ficheOpen.has(id)) ficheOpen.delete(id);
    else {
      ficheOpen.set(id, id);
      void loadFiche(id);
    }
    render();
    return;
  }
  // Une exécution d'origine du groupe : sa fiche s'affiche à la place, avec un retour.
  const show = e.target.closest?.("[data-fiche-show]");
  if (show) {
    const base = Number(show.closest("[data-fiche-slot]").dataset.ficheSlot);
    const id = Number(show.dataset.ficheShow);
    ficheOpen.set(base, id);
    void loadFiche(id);
    render();
    return;
  }
  const back = e.target.closest?.("[data-fiche-back]");
  if (back) {
    const id = Number(back.dataset.ficheBack);
    ficheOpen.set(id, id);
    void loadFiche(id);
    render();
  }
});
