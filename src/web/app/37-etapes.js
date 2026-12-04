// ── Étapes d'une réponse : repliées dans un résumé juste au-dessus d'elle ──
// Le fil montre d'abord ta demande et le résultat ; le détail (ce que Clark a lu, lancé, écrit, avec les
// résultats et les erreurs) se déplie. Construit depuis les étapes enregistrées (le même relevé qu'Activité).
// Les accords n'y sont jamais : ils restent dans le bandeau au-dessus du champ.

const workData = new Map(); // conversation → { key, byTask: Map(tâche → { round, missions }) }
const workOpen = new Set(); // tâches dépliées par l'utilisateur
let workLoading = null;

/** Recharge le relevé d'une conversation quand son fil a bougé (nouveau message, tâche finie). */
function loadWork(convId, messages) {
  if (!convId) return;
  const last = messages.at(-1);
  const key = `${messages.length}:${last?.id ?? 0}:${(state?.running ?? []).map((t) => `${t.id}${t.status}`).join(",")}`;
  if (workData.get(convId)?.key === key || workLoading === `${convId}:${key}`) return;
  workLoading = `${convId}:${key}`;
  fetch(`/api/agent-activity?conversation=${convId}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (!j) return;
      const byTask = new Map();
      let top = null;
      for (const r of j.rounds ?? []) {
        if (!r.agent) byTask.set(r.id, (top = { round: r, missions: [] }));
        else top?.missions.push(r);
      }
      workData.set(convId, { key, byTask });
      renderThread();
    })
    .catch(() => {})
    .finally(() => {
      if (workLoading === `${convId}:${key}`) workLoading = null;
    });
}

const WORK_PHRASES = [
  ["web", () => true, "page consultée", "pages consultées"],
  ["fichier", (s) => s.effect === "read", "fichier lu", "fichiers lus"],
  ["fichier", () => true, "fichier modifié", "fichiers modifiés"],
  ["code", () => true, "fichier modifié", "fichiers modifiés"],
  ["commande", () => true, "commande", "commandes"],
  ["mail", () => true, "action sur tes mails", "actions sur tes mails"],
  ["message", () => true, "action sur tes messages", "actions sur tes messages"],
  ["agenda", () => true, "action dans l'agenda", "actions dans l'agenda"],
  ["memoire", () => true, "recherche en mémoire", "recherches en mémoire"],
  ["coffre", () => true, "note du coffre", "notes du coffre"],
  ["agent", () => true, "agent sollicité", "agents sollicités"],
];

/** « 3 pages consultées · 1 commande » : les familles d'actions les plus présentes, d'après les étapes. */
function workPhrase(steps) {
  const counts = new Map();
  for (const s of steps) {
    const p = WORK_PHRASES.find(([k, ok]) => k === s.kind && ok(s));
    const label = p ? p : [null, null, "action", "actions"];
    const key = `${label[2]}|${label[3]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, n]) => `${n} ${k.split("|")[n > 1 ? 1 : 0]}`)
    .join(" · ");
}

const WORK_BAD = new Set(["error", "denied", "expired"]);

/** Le résumé replié d'une réponse, avec ses étapes dans l'ordre (celles des agents sollicités comprises). */
function workBlock(taskId, convId) {
  const w = workData.get(convId)?.byTask.get(taskId);
  if (!w) return "";
  const all = [...w.round.steps, ...w.missions.flatMap((m) => m.steps)];
  if (!all.length) return "";
  const errors = all.filter((s) => WORK_BAD.has(s.status)).length;
  const stopped = w.round.status === "failed" || w.round.status === "needs_check";
  const state = stopped ? (w.round.status === "failed" ? "Interrompu" : "À vérifier") : errors ? `${errors} erreur${errors > 1 ? "s" : ""}` : "";
  // Un tour terminé n'a plus d'étape « en cours » : celle qui l'était n'a jamais rendu de résultat.
  const settled = (r) => (s) => (s.status === "running" && r.status !== "running" && r.status !== "queued" ? { ...s, status: "unknown" } : s);
  const list = (steps, r = w.round) => `<ol class="act-steps">${steps.map(settled(r)).map(activityStep).join("")}</ol>`;
  const missions = w.missions
    .filter((m) => m.steps.length)
    .map((m) => `<p class="work-who">${esc(activityWho(m))} · mission${m.status === "failed" ? " · arrêtée" : ""}</p>${list(m.steps, m)}`)
    .join("");
  return `<details class="work"${workOpen.has(taskId) ? " open" : ""} data-work="${taskId}"${state ? ' data-bad="true"' : ""}>
    <summary>${CHEVRON}<span class="work-what">${esc(workPhrase(all))}</span>${state ? `<span class="work-state">${esc(state)}</span>` : ""}</summary>
    <div class="work-body">${w.round.steps.length ? list(w.round.steps) : ""}${missions}</div>
  </details>`;
}

/**
 * Où poser le résumé de chaque tour : sa première réponse de Clark ; sans réponse (tour interrompu),
 * sa première note, pour que l'erreur reste visible.
 */
function workFirsts(messages) {
  const reply = new Map();
  const note = new Map();
  for (const m of messages) {
    if (!m.taskId) continue;
    if (m.role === "clark" && !reply.has(m.taskId)) reply.set(m.taskId, m.id);
    if (m.role === "system" && !note.has(m.taskId)) note.set(m.taskId, m.id);
  }
  const out = new Set(reply.values());
  for (const [task, id] of note) if (!reply.has(task)) out.add(id);
  return out;
}

document.addEventListener(
  "toggle",
  (e) => {
    const w = e.target.matches?.("[data-work]") ? e.target : null;
    if (!w) return;
    const id = Number(w.dataset.work);
    if (w.open) workOpen.add(id);
    else workOpen.delete(id);
  },
  true,
);
