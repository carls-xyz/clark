// ── Agents : l'équipe de Clark, et les agents que tu crées (nom, spécialité, mission, consignes) ──

const AGENT_TEAM = [
  { role: null, name: "Clark", badge: "Chef d'orchestre", mission: "reçoit tes demandes, les découpe et confie chaque morceau au bon agent", href: "#conversation" },
  { role: "chercheur" },
  { role: "redacteur" },
  { role: "relecteur" },
  { role: "contenu" },
  { role: "code", name: "Boulon", badge: "Code", mission: "fait les tâches de code dans une copie de ton dépôt, sur sa propre branche", href: "#code" },
];
let agentEdit = null; // null (fermé), "new", ou l'id d'un agent perso
let agentError = "";
let agentRendered = "";

function agentCard(a, custom = null) {
  const c = a.role === null || a.name ? a : { ...contactOf(a.role), ...a };
  const href = c.href ?? `#agent/${c.role}`;
  const talk = c.role === "code" ? "Voir ses tâches" : "Discuter";
  return `<article class="agent-card" data-agent-card="${esc(c.role ?? "clark")}">
    <div class="agent-head">
      <span class="agent-avatar">${sprite(agentRole(c.role), { size: 30 })}</span>
      <div class="agent-id">
        <p class="agent-name">${esc(c.name)}</p>
        <p class="agent-badge">${esc(c.badge ?? custom?.specialty ?? "")}</p>
      </div>
      <a class="btn secondary agent-talk" href="${href}">${talk}</a>
    </div>
    <p class="agent-mission">${esc(c.mission ?? "")}</p>
    ${custom ? `<p class="agent-rights">${custom.canWrite ? "Écrit avec ton accord, à chaque fois" : "Lecture seule"}</p>` : ""}
    ${
      custom
        ? `${custom.instructions ? `<details class="agent-instructions"><summary>Ses consignes</summary><p>${esc(custom.instructions).replace(/\n/g, "<br>")}</p></details>` : ""}
      <div class="agent-actions">
        <button type="button" class="btn ghost" data-agent-edit="${custom.id}">Modifier</button>
        <button type="button" class="btn ghost" data-agent-del="${custom.id}">Supprimer</button>
      </div>`
        : ""
    }
  </article>`;
}

function agentForm() {
  if (agentEdit === null) return `<button type="button" class="btn primary" data-agent-new>Nouvel agent</button>`;
  const a = agentEdit === "new" ? { name: "", specialty: "", mission: "", instructions: "" } : ((state.customAgents ?? []).find((x) => x.id === agentEdit) ?? { name: "", specialty: "", mission: "", instructions: "" });
  return `<form class="card agent-form" data-agent-form novalidate>
    <h3 class="agent-form-title">${agentEdit === "new" ? "Nouvel agent" : `Modifier ${esc(a.name)}`}</h3>
    <div class="agent-form-row">
      <label>Nom<input name="name" type="text" maxlength="40" required value="${esc(a.name)}" placeholder="Veilleur" autocomplete="off" /></label>
      <label>Spécialité<input name="specialty" type="text" maxlength="40" required value="${esc(a.specialty)}" placeholder="Veille e-commerce" autocomplete="off" /></label>
    </div>
    <label>Sa mission, en une phrase<input name="mission" type="text" maxlength="300" required value="${esc(a.mission)}" placeholder="Repérer chaque semaine les produits qui montent sur Shopify et TikTok" autocomplete="off" /></label>
    <label>Ses consignes : ses tâches précises, comment les faire, ce qu'il doit te rendre
      <textarea name="instructions" rows="6" maxlength="4000" placeholder="1. Cherche les tendances de la semaine (sources : …).&#10;2. Garde 5 produits au plus, avec le lien et pourquoi ils montent.&#10;3. Rends un tableau court, sans blabla.">${esc(a.instructions)}</textarea>
    </label>
    <label class="radio agent-write"><input type="checkbox" name="canWrite"${a.canWrite ? " checked" : ""} /> <span>Peut écrire (fichiers, notes, commandes), avec ton accord à chaque fois</span></label>
    <p class="field-hint">Sans cette case, il lit seulement : ta mémoire, ton coffre Obsidian, tes mails, le web. Avec, chaque écriture t'affiche un bouton d'accord, et il travaille sur le moteur Claude. Il n'envoie jamais rien à l'extérieur. Tu peux lui parler directement, et Clark peut lui confier des missions.</p>
    <p class="agent-form-error" role="alert"${agentError ? "" : " hidden"}>${esc(agentError)}</p>
    <div class="agent-form-actions">
      <button type="submit" class="btn primary">${agentEdit === "new" ? "Créer l'agent" : "Enregistrer"}</button>
      <button type="button" class="btn ghost" data-agent-cancel>Annuler</button>
    </div>
  </form>`;
}

function renderAgents() {
  const box = $("#agents");
  if (!box || !state) return;
  const customs = state.customAgents ?? [];
  // Pas de redessin pendant une saisie : seulement si la liste ou le formulaire a changé.
  const key = JSON.stringify([customs, agentEdit, agentError, (state.contacts ?? []).length]);
  if (key === agentRendered) return;
  agentRendered = key;
  box.innerHTML = `
    <section class="agents-group" aria-labelledby="agents-mine">
      <div class="agents-group-head">
        <h2 class="agents-group-title" id="agents-mine">Tes agents</h2>
      </div>
      ${customs.length ? `<div class="agents-grid">${customs.map((c) => agentCard({ role: c.role, name: c.name, badge: c.specialty, mission: c.mission }, c)).join("")}</div>` : agentEdit === null ? `<p class="quiet agents-empty">Crée un agent pour une tâche que tu confies souvent : une veille, la relecture de tes candidatures, le suivi d'un projet. Donne-lui des consignes précises ; Clark pourra aussi lui confier des missions.</p>` : ""}
      ${agentForm()}
    </section>
    <section class="agents-group" aria-labelledby="agents-team">
      <h2 class="agents-group-title" id="agents-team">L'équipe de Clark</h2>
      <div class="agents-grid">${AGENT_TEAM.map((a) => agentCard(a)).join("")}</div>
    </section>`;
}

function agentFocusForm() {
  requestAnimationFrame(() => $("[data-agent-form] input[name=name]")?.focus());
}

$("#view-agents").addEventListener("click", async (e) => {
  if (e.target.closest("[data-agent-new]")) {
    agentEdit = "new";
    agentError = "";
    renderAgents();
    agentFocusForm();
    return;
  }
  const edit = e.target.closest("[data-agent-edit]");
  if (edit) {
    agentEdit = Number(edit.dataset.agentEdit);
    agentError = "";
    renderAgents();
    $("[data-agent-form]")?.scrollIntoView({ block: "nearest" });
    agentFocusForm();
    return;
  }
  if (e.target.closest("[data-agent-cancel]")) {
    agentEdit = null;
    agentError = "";
    renderAgents();
    return;
  }
  const del = e.target.closest("[data-agent-del]");
  if (del) {
    const a = (state.customAgents ?? []).find((x) => x.id === Number(del.dataset.agentDel));
    if (!a) return;
    if (!(await ask(`Supprimer ${a.name} ?`, "Ses conversations restent relisibles, mais tu ne pourras plus lui écrire, et Clark ne lui confiera plus de mission.", "Supprimer"))) return;
    try {
      await post("/api/agents/perso", { action: "supprimer", id: a.id });
    } catch (err) {
      agentError = err.message;
      agentRendered = "";
      renderAgents();
    }
  }
});

$("#view-agents").addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-agent-form]");
  if (!form) return;
  e.preventDefault();
  const f = form.elements;
  const body = { name: f.name.value, specialty: f.specialty.value, mission: f.mission.value, instructions: f.instructions.value, canWrite: f.canWrite.checked };
  // Vérification avant l'envoi : le premier champ manquant reçoit le focus et son message.
  const missing = !body.name.trim() ? ["name", "Donne un nom à l'agent."] : !body.specialty.trim() ? ["specialty", "Indique sa spécialité, en quelques mots."] : body.mission.trim().length < 10 ? ["mission", "Décris sa mission en une phrase."] : null;
  for (const el of form.querySelectorAll("[aria-invalid]")) el.removeAttribute("aria-invalid");
  if (missing) {
    agentError = missing[1];
    const err = form.querySelector(".agent-form-error");
    err.textContent = agentError;
    err.hidden = false;
    f[missing[0]].setAttribute("aria-invalid", "true");
    f[missing[0]].focus();
    return;
  }
  try {
    const r = await post("/api/agents/perso", agentEdit === "new" ? { action: "creer", ...body } : { action: "modifier", id: agentEdit, ...body });
    agentEdit = null;
    agentError = "";
    agentRendered = "";
    // Créé : on ouvre tout de suite une conversation avec lui.
    if (body && r.role && form.querySelector("[type=submit]").textContent.startsWith("Créer")) location.hash = `#agent/${r.role}`;
    else renderAgents();
  } catch (err) {
    agentError = err.message;
    const box = form.querySelector(".agent-form-error");
    box.textContent = agentError;
    box.hidden = false;
  }
});
