// ── Mission : où elle en est, au même endroit dans la conversation, la fiche et À traiter ──
// Tout vient de t.mission (src/dev/mission.ts) : verdict, vérifié, reste à vérifier, bloqué, action attendue.
// La conversation est le point de retour : une carte courte sous le dernier message qui parle de la tâche.

const MISSION_TONE = { "en cours": "wait", terminé: "ok", "à vérifier": "todo", bloqué: "bad", arrêté: "bad", accepté: "done", jeté: "done" };
const missionAsk = new Map(); // tâche → "question" | "retouche" (le petit formulaire ouvert dans la carte)
const missionOpen = new Set(); // détails dépliés par l'utilisateur (« carte:12 », « fiche:12 »)

function missionTag(m) {
  return `<span class="mission-tag" data-tone="${MISSION_TONE[m.verdict] ?? "wait"}">${esc(m.verdict)}</span>`;
}

const devTaskById = (id) => (state.dev?.tasks ?? []).find((x) => x.id === id) ?? (state.dev?.groups ?? []).flatMap((g) => g.tasks).find((x) => x.id === id) ?? null;

/** Les listes vérifié / reste / il restait, repliées : le détail à portée de clic. */
function missionLists(m) {
  const list = (title, items) => (items.length ? `<p class="mission-list-title">${title}</p><ul class="mission-list">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  return list("Vérifié", m.done) + list("Reste à vérifier", m.todo) + (m.blocked ? list("Il restait", m.blocked.remaining) : "");
}

/** Ce qui permet de repartir : visible dès que la mission est bloquée ou arrêtée. */
function missionResume(t) {
  const m = t.mission;
  if (m.verdict !== "bloqué" && m.verdict !== "arrêté") return "";
  return `<button type="button" class="btn primary" data-mission-resume="${t.id}">Reprendre</button>`;
}

/** Le petit formulaire de la carte : une question (rien ne change) ou une retouche (la copie change). */
function missionAskForm(t) {
  const kind = missionAsk.get(t.id);
  if (!kind) return "";
  const question = kind === "question";
  return `<form class="mission-ask" data-mission-form="${t.id}" data-kind="${kind}">
    <label class="visually-hidden" for="mission-ask-${t.id}">${question ? "Ta question sur le résultat" : "La retouche à faire"}</label>
    <textarea id="mission-ask-${t.id}" rows="2" placeholder="${question ? "Pourquoi as-tu changé… ?" : "Garde aussi la sélection dans l'adresse"}"></textarea>
    <p class="quiet mission-ask-hint">${question ? "Il répond dans le fil de la tâche, sans toucher au code." : "Il modifie la copie de la tâche ; tu relis ensuite la nouvelle version avant de garder quoi que ce soit."}</p>
    <div class="card-actions">
      <button type="submit" class="btn primary">${question ? "Poser la question" : "Demander la retouche"}</button>
      <button type="button" class="btn ghost" data-mission-cancel="${t.id}">Annuler</button>
    </div>
    <p class="inline-error" role="alert" hidden></p>
  </form>`;
}

/** Ta dernière question ou retouche depuis la conversation, et ce que l'agent a répondu (dans le fil de la tâche). */
function missionLastExchange(t) {
  const thread = t.thread ?? [];
  const mine = thread.map((e, i) => [e, i]).filter(([e]) => e.who === "toi").at(-1);
  if (!mine) return "";
  // La réponse la plus récente depuis ton message (le bilan, s'il est arrivé après « je m'y remets »).
  const reply = thread.slice(mine[1] + 1).filter((e) => e.who !== "toi" && e.who !== "github").at(-1);
  // Un extrait en texte simple : sans la mise en forme Markdown (gras, code, puces) qui s'afficherait brute.
  const plain = (s) => s.replace(/(\*\*|__|`)/g, "").replace(/^\s*[-*•]\s+/gm, "").replace(/\s+/g, " ").trim();
  const gist = (s) => {
    const p = plain(s);
    return p.length > 220 ? `${p.slice(0, 219)}…` : p;
  };
  return `<div class="mission-exchange">
    <p><span class="quiet">Toi :</span> ${esc(gist(mine[0].text))}</p>
    ${reply ? `<p><span class="quiet">${esc(reply.name ?? "L'agent")} :</span> ${esc(gist(reply.text))} <a href="#dev/${t.id}">Lire en entier</a></p>` : `<p class="quiet">${["waiting", "preparing", "working"].includes(t.status) ? "Il lira ton message à son prochain tour." : "Il te répond dans le fil de la tâche…"}</p>`}
  </div>`;
}

const PROOF_STATE = { ok: "fait", bad: "échec", wait: "en cours", todo: "à vérifier" };

/** Un lien de la carte : la fiche (même onglet) ou l'extérieur (PR, aperçu, CI) dans un nouvel onglet. */
function missionHref(t, href) {
  // L'aperçu local s'ouvre par son adresse du téléphone (Tailscale) quand on n'est pas sur le Mac.
  const r = t.previewRec;
  if (r && href === r.url && r.publicUrl && !["127.0.0.1", "localhost"].includes(location.hostname)) return r.publicUrl;
  return href;
}
function missionLink(t, l, cls = "") {
  return `<a${cls ? ` class="${cls}"` : ""} href="${esc(missionHref(t, l.href))}"${l.external ? ' target="_blank" rel="noreferrer noopener"' : ""}>${esc(l.label)}</a>`;
}

/**
 * Prêt à relire : ce qui a été livré, les contrôles de la version proposée (tests, CI, aperçu), ceux d'une
 * version précédente qui ne comptent plus, et ce qui attend la décision de l'utilisateur.
 */
function missionReviewBlock(t, r) {
  return `<p class="mission-delivered"><span class="mission-label">Livré</span> ${esc(r.delivered)}</p>
    <div class="mission-proof-block">
      <p class="mission-label">Contrôles de la version proposée <span class="quiet">· ${esc(r.version)}</span></p>
      <ul class="mission-proof">${r.checks
        .map((c) => `<li data-state="${c.state}"><span class="mission-proof-state">${PROOF_STATE[c.state] ?? c.state}</span><span>${esc(c.label)} : ${esc(c.text)}${c.url ? ` · ${missionLink(t, { label: "voir", href: c.url, external: !c.url.startsWith("#") })}` : ""}</span></li>`)
        .join("")}</ul>
      ${r.stale.length ? `<p class="mission-stale">Ne comptent pas pour cette version : ${r.stale.map(esc).join(" ; ")}.</p>` : ""}
    </div>
    ${r.hold ? `<p class="mission-hold">PR laissée ouverte pour ta relecture : Clark ne la fusionne pas.</p>` : ""}
    <p class="mission-expected"><strong>À toi :</strong> ${esc(r.decision)}</p>`;
}

/** L'action principale de la carte prête à relire ; « Voir l'aperçu » pas encore démarré : un bouton qui le lance. */
function missionPrimary(t, r) {
  if (r.primary.action === "preview") return `<button type="button" class="btn primary" data-mission-preview="${t.id}">${esc(r.primary.label)}</button>`;
  return missionLink(t, r.primary, "btn primary");
}

/** La carte de la conversation : ce qui a changé, où en est la vérification, l'action attendue. */
function missionCard(t) {
  const m = t.mission;
  if (!m) return "";
  const working = m.verdict === "en cours";
  const r = m.review;
  if (r) {
    return `<section class="mission-card" data-mission="${t.id}" data-tone="${MISSION_TONE[m.verdict] ?? "wait"}" aria-label="Tâche dev #${t.id}">
    <div class="mission-head">
      <a class="mission-title" href="#dev/${t.id}">${esc(t.title)}</a>
      ${missionTag(m)}
    </div>
    <p class="mission-meta">${esc(t.project)} · tâche #${t.id}</p>
    ${missionReviewBlock(t, r)}
    ${missionLastExchange(t)}
    ${missionAskForm(t)}
    <div class="card-actions mission-actions">
      ${missionPrimary(t, r)}
      ${missionAsk.has(t.id) ? "" : `<button type="button" class="btn ghost" data-mission-open="question" data-mission-id="${t.id}">Poser une question</button><button type="button" class="btn ghost" data-mission-open="retouche" data-mission-id="${t.id}">Demander une retouche</button>`}
    </div>
    <p class="mission-links">${[{ label: "Ouvrir la tâche", href: `#dev/${t.id}`, external: false }, ...r.links].map((l) => missionLink(t, l)).join(" · ")}</p>
  </section>`;
  }
  return `<section class="mission-card" data-mission="${t.id}" data-tone="${MISSION_TONE[m.verdict] ?? "wait"}" aria-label="Tâche dev #${t.id}">
    <div class="mission-head">
      <a class="mission-title" href="#dev/${t.id}">${esc(t.title)}</a>
      ${missionTag(m)}
    </div>
    <p class="mission-meta">${esc(t.project)} · tâche #${t.id}</p>
    <p class="mission-line">${esc(m.headline)}</p>
    ${m.expected ? `<p class="mission-expected"><strong>À toi :</strong> ${esc(m.expected)}</p>` : working ? `<p class="mission-expected quiet">Rien ne t'attend : il travaille.</p>` : ""}
    ${m.done.length || m.todo.length || m.blocked?.remaining.length ? `<details class="mission-detail" data-mission-detail="carte:${t.id}"${missionOpen.has(`carte:${t.id}`) ? " open" : ""}><summary>${CHEVRON}<span>Le détail</span></summary>${missionLists(m)}<p class="mission-links"><a href="#dev/${t.id}">Fichiers et diff</a>${t.tests ? ` · <a href="#dev/${t.id}">Tests</a>` : ""}${t.duo ? ` · <a href="#dev/${t.id}">Carnet</a>` : ""}${t.pr ? ` · <a href="${esc(t.pr)}" target="_blank" rel="noreferrer noopener">PR</a>` : ""}</p></details>` : ""}
    ${missionLastExchange(t)}
    ${missionAskForm(t)}
    <div class="card-actions mission-actions">
      ${missionResume(t)}
      <a class="btn ${missionResume(t) || missionAsk.has(t.id) ? "secondary" : "primary"}" href="#dev/${t.id}">Ouvrir la tâche</a>
      ${missionAsk.has(t.id) ? "" : `<button type="button" class="btn ghost" data-mission-open="question" data-mission-id="${t.id}">Poser une question</button>${working ? "" : `<button type="button" class="btn ghost" data-mission-open="retouche" data-mission-id="${t.id}">Demander une retouche</button>`}`}
    </div>
  </section>`;
}

/** Dans la fiche : le même verdict, en tête de la décision. */
function missionSummary(t) {
  const m = t.mission;
  if (!m) return "";
  if (m.review)
    return `<div class="mission-summary" data-tone="${MISSION_TONE[m.verdict] ?? "wait"}">
    <p class="mission-line">${missionTag(m)}<span>${esc(m.headline)}</span></p>
    ${missionReviewBlock(t, m.review)}
    <p class="mission-links">${[m.review.primary, ...m.review.links].filter((l) => !l.action && l.href !== `#dev/${t.id}`).map((l) => missionLink(t, l)).join(" · ")}</p>
  </div>`;
  return `<div class="mission-summary" data-tone="${MISSION_TONE[m.verdict] ?? "wait"}">
    <p class="mission-line">${missionTag(m)}<span>${esc(m.headline)}</span></p>
    ${m.expected ? `<p class="mission-expected"><strong>À toi :</strong> ${esc(m.expected)}</p>` : ""}
    ${m.done.length || m.todo.length || m.blocked?.remaining.length ? `<details class="mission-detail" data-mission-detail="fiche:${t.id}"${missionOpen.has(`fiche:${t.id}`) ? " open" : ""}><summary>${CHEVRON}<span>Vérifié et reste à vérifier</span></summary>${missionLists(m)}</details>` : ""}
  </div>`;
}

const CHECK_STATE = { todo: "à faire", passed: "passé", anomaly: "anomalie", unverifiable: "invérifiable" };

/** L'aperçu au même endroit : lancer la vérification, comprendre le blocage, reprendre, lire le bilan. */
function missionPreview(t) {
  const checks = t.previewChecks ?? [];
  const last = checks.at(-1);
  const form = `<form class="mission-preview-form" data-preview-form="${t.id}">
      <label for="pv-url-${t.id}">Adresse de l'aperçu</label>
      <input id="pv-url-${t.id}" name="url" type="url" inputmode="url" autocomplete="off" placeholder="https://mon-site-git-ma-branche.vercel.app" required />
      <label for="pv-checks-${t.id}">À vérifier <span class="optional">(un point par ligne)</span></label>
      <textarea id="pv-checks-${t.id}" name="checks" rows="3" placeholder="Le menu s'ouvre sur mobile&#10;Le lien Personnel mène à la bonne page"></textarea>
      <div class="card-actions"><button type="submit" class="btn secondary">Lancer la vérification</button></div>
      <p class="inline-error" role="alert" hidden></p>
    </form>`;
  if (!last) return `<details class="goal-log mission-preview"><summary>Vérifier l'aperçu</summary>${form}</details>`;
  const items = last.checks.length
    ? `<ul class="mission-checks">${last.checks.map((c) => `<li data-state="${c.state}"><span class="mission-check-state">${CHECK_STATE[c.state] ?? c.state}</span><span>${esc(c.label)}${c.note ? ` <span class="quiet">— ${esc(c.note)}</span>` : ""}</span></li>`).join("")}</ul>`
    : "";
  const head =
    last.status === "blocked"
      ? `<p class="mission-expected"><strong>Bloqué :</strong> ${esc(last.reason ?? "l'aperçu n'est pas accessible")}.</p>${last.unblock ? `<p class="quiet">Pour débloquer : ${esc(last.unblock)}</p>` : ""}<div class="card-actions"><button type="button" class="btn primary" data-mission-resume="${t.id}">Reprendre les contrôles</button></div>`
      : last.status === "running"
        ? `<p class="quiet">Clark vérifie l'aperçu…</p>`
        : `<p class="quiet">Bilan de la vérification.</p>`;
  return `<section class="card mission-preview" aria-label="Vérification de l'aperçu">
    <p class="dev-decision-label">Aperçu · <a href="${esc(last.url)}" target="_blank" rel="noreferrer noopener">${esc(last.url.replace(/^https?:\/\//, ""))}</a></p>
    ${head}${items}
    ${last.status === "done" ? `<details class="goal-log"><summary>Nouvelle vérification</summary>${form}</details>` : ""}
  </section>`;
}

/** Les cartes du fil : sous le dernier message qui parle de chaque tâche (« tâche dev #12 », « tâche de code #12 »). */
function missionMentions(messages) {
  const last = new Map();
  for (const m of messages) {
    if (m.role === "user") continue;
    for (const hit of m.text.matchAll(/t[aâ]che (?:dev|de code|de suivi) #(\d+)/gi)) last.set(Number(hit[1]), m.id);
  }
  const byMessage = new Map();
  for (const [task, msg] of last) {
    if (!devTaskById(task)?.mission) continue;
    byMessage.set(msg, [...(byMessage.get(msg) ?? []), task]);
  }
  return byMessage;
}

document.addEventListener("click", async (e) => {
  const open = e.target.closest("[data-mission-open]");
  if (open) {
    const id = Number(open.dataset.missionId);
    missionAsk.set(id, open.dataset.missionOpen);
    render();
    document.getElementById(`mission-ask-${id}`)?.focus();
    return;
  }
  const cancel = e.target.closest("[data-mission-cancel]");
  if (cancel) {
    missionAsk.delete(Number(cancel.dataset.missionCancel));
    render();
    return;
  }
  // « Voir l'aperçu » d'une version qui n'en a pas encore : Clark le lance, puis la fiche le montre.
  const preview = e.target.closest("[data-mission-preview]");
  if (preview) {
    const id = preview.dataset.missionPreview;
    preview.disabled = true;
    preview.textContent = "Ouverture…";
    try {
      await post(`/api/dev/tasks/${id}`, { action: "preview" });
      location.hash = `#dev/${id}`;
    } catch (err) {
      preview.disabled = false;
      preview.textContent = "Voir l'aperçu";
      preview.insertAdjacentHTML("afterend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
    }
    return;
  }
  const resume = e.target.closest("[data-mission-resume]");
  if (resume) {
    resume.disabled = true;
    try {
      await post(`/api/dev/tasks/${resume.dataset.missionResume}`, { action: "message", text: "reprends" });
    } catch (err) {
      resume.disabled = false;
      resume.insertAdjacentHTML("afterend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
    }
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-mission-form], [data-preview-form]");
  if (!form) return;
  e.preventDefault();
  const error = form.querySelector(".inline-error");
  error.hidden = true;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    if (form.dataset.previewForm) {
      const checks = form.elements.checks.value.split("\n").map((x) => x.trim()).filter(Boolean);
      await post(`/api/dev/tasks/${form.dataset.previewForm}`, { action: "preview-check", url: form.elements.url.value.trim(), checks });
    } else {
      const id = Number(form.dataset.missionForm);
      const text = form.querySelector("textarea").value.trim();
      if (!text) throw new Error(form.dataset.kind === "question" ? "Écris ta question." : "Décris la retouche.");
      // Une question finit par « ? » : l'agent répond sans modifier la copie ; une retouche la modifie.
      const said = form.dataset.kind === "question" && !/\?\s*$/.test(text) ? `${text} ?` : text;
      await post(`/api/dev/tasks/${id}`, { action: "message", text: said });
      missionAsk.delete(id);
      render();
    }
  } catch (err) {
    submit.disabled = false;
    error.textContent = err.message;
    error.hidden = false;
  }
});

document.addEventListener(
  "toggle",
  (e) => {
    const d = e.target.matches?.("[data-mission-detail]") ? e.target : null;
    if (!d) return;
    if (d.open) missionOpen.add(d.dataset.missionDetail);
    else missionOpen.delete(d.dataset.missionDetail);
  },
  true,
);
