import type { Hub } from "./hub.ts";
import { chooseForTier, isTier, QUOTA_LOWER_AT } from "./agent-tier.ts";
/** Réglage « Modèle des agents choisi par Clark » (Réglages › Moteurs), lu à chaque mission. */
const agentModelsOn = () => !["off", "0", "false", "non"].includes((process.env.CLARK_AGENT_MODELS ?? "on").trim().toLowerCase());
import { CATALOG, type CatalogRole } from "./plan.ts";
import { customAccess, customAgent } from "./custom-agents.ts";
import { NICKNAMES } from "./contacts.ts";
import { agentLabel, delegationsOf, missionPrompt, type Delegation } from "./delegation.ts";
import { startDevTask } from "../dev/runner.ts";
import { fixPr, prFixOfMission } from "../dev/pr.ts";
import { checkExistingPr, wantsFreshBranch } from "../dev/existing-pr.ts";
import { isStatusRequest, missionCandidates, missionLine, missionRoute, statusReply } from "../dev/mission.ts";
import { messageDevTask } from "../dev/runner.ts";

/**
 * Exécute les missions que Clark confie à son équipe (outil delegate) et les tâches de code
 * (start_code_task). Hors de la file de la conversation : Clark l'occupe en attendant la réponse.
 * Deux missions à la fois par défaut (pensé pour un Mac de 8 Go), réglable : « Missions d'équipe en même temps ».
 */
const maxAtOnce = () => {
  const n = Number(process.env.CLARK_TEAM_PARALLEL);
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n : 2;
};

export async function runDelegation(hub: Hub, d: Delegation): Promise<void> {
  const { journal, store } = hub.deps;
  const delegations = delegationsOf(store.db);
  const parent = journal.get(d.task_id);
  if (!parent) return delegations.finish(d.id, "failed", "la demande de Clark n'existe plus");
  if (d.role === "code") {
    const projects = store.dev.projects();
    const wanted = d.project?.toLowerCase();
    const match = wanted ? projects.filter((p) => p.name.toLowerCase().includes(wanted)) : projects;
    if (match.length !== 1) {
      const list = projects.map((p) => p.name).join(", ") || "aucun";
      return delegations.finish(
        d.id,
        "failed",
        projects.length ? `Précise le projet (${list}).` : "Aucun projet de code n'est ajouté dans Clark : propose à l'utilisateur d'en ajouter un dans Dev › Projets.",
      );
    }
    // Une PR que Clark suit (conflit, CI) : le travail se fait sur sa branche, et accepter met la PR à jour.
    // Une tâche ordinaire partirait d'une nouvelle branche et ouvrirait une seconde PR à côté.
    const pr = prFixOfMission(hub, match[0].id, d.mission);
    if (pr) {
      const f = await fixPr(hub, pr.ref, pr.what);
      if (f === "missing" || "error" in f) return delegations.finish(d.id, "failed", `PR #${pr.number} : ${f === "missing" ? "introuvable dans Dev" : f.error}`);
      delegations.setChild(d.id, f.id);
      const job = pr.what === "conflict" ? "je résous le conflit" : "je corrige la CI";
      await hub.postAs(parent.chat_id, `Je m'y mets : ${job} de la PR #${pr.number}, sur sa propre branche (tâche de code #${f.id}). Tu relis le diff ; l'accepter met la PR à jour, sans nouvelle PR.`, "code", parent.id);
      return delegations.finish(d.id, "done", `Tâche de suivi #${f.id} lancée sur la branche de la PR #${pr.number} (${pr.what === "conflict" ? "conflit" : "CI"}). Accepter la tâche pousse le commit sur la PR ; aucune autre PR n'est ouverte.`);
    }
    // Statut ou suivi d'une mission : une lecture directe des résultats enregistrés, pas d'agent.
    if (isStatusRequest(d.mission)) {
      const reply = statusReply(hub, match[0].id, d.mission, { project: match[0].name });
      if (reply) {
        await hub.postAs(parent.chat_id, reply.text, "code", parent.id);
        return delegations.finish(d.id, "done", `Rien lancé (lecture directe) : ${reply.text}`);
      }
    }
    // Publier ou suivre un travail dont la PR est déjà ouverte : pas d'agent pour le redécouvrir.
    const known = store.db.prepare("SELECT branch FROM dev_tasks WHERE project_id = ? AND status != 'discarded'").all(match[0].id) as { branch: string }[];
    const open = await checkExistingPr(hub, { projectId: match[0].id, text: d.mission, branches: known.map((k) => k.branch) });
    if (open.kind === "answer") {
      await hub.postAs(parent.chat_id, open.text, "code", parent.id);
      return delegations.finish(d.id, "done", `Rien lancé : ${open.text}`);
    }
    if (open.kind === "ask")
      return delegations.finish(d.id, "done", `Rien lancé. ${open.question} Pose la question à l'utilisateur (ask_user, réponses : ${open.options.join(", ")}), puis relance la mission en citant le numéro de la PR.`);
    if (open.kind === "fix") {
      const tracked = store.dev.watchedPrs().find((x) => x.project_id === match[0].id && x.url === open.pr.url);
      const f = startDevTask(hub, { projectId: match[0].id, instruction: d.mission, onBranch: open.pr.branch, prUrl: open.pr.url, ...(tracked ? { prOf: `${tracked.kind}:${tracked.id}` } : {}) });
      if (!f.ok) return delegations.finish(d.id, "failed", `Tâche de code refusée : ${f.error}`);
      delegations.setChild(d.id, f.id);
      await hub.postAs(parent.chat_id, `La PR #${open.pr.number} est déjà ouverte (${open.pr.url}) : je fais la correction sur sa branche ${open.pr.branch} (tâche de code #${f.id}). Tu relis le diff ; l'accepter met la PR à jour, sans nouvelle PR.`, "code", parent.id);
      return delegations.finish(d.id, "done", `Tâche de code #${f.id} lancée sur la branche de la PR #${open.pr.number} (${open.pr.branch}). Accepter la tâche pousse le commit sur cette PR ; aucune autre PR n'est ouverte.`);
    }
    // La mission a déjà sa tâche (en cours, à relire, arrêtée) : elle y continue, pas de deuxième copie.
    // « Pars de main sur une nouvelle branche » : une tâche neuve, jamais la reprise d'une autre.
    const candidates = wantsFreshBranch(d.mission) ? [] : missionCandidates(hub, match[0].id, d.mission, { project: match[0].name });
    // Plusieurs tâches ressemblent autant à la mission : on demande laquelle, rien n'est lancé ni repris.
    if (candidates.length > 1) {
      const list = candidates.slice(0, 4);
      const question = `Plusieurs tâches portent déjà une mission proche : ${list.map((t) => missionLine(hub, t)).join(", ")}. Laquelle continuer, ou une nouvelle tâche ?`;
      return delegations.finish(d.id, "done", `Rien lancé. ${question} Pose la question à l'utilisateur (ask_user, réponses : ${[...list.map((t) => `Tâche #${t.id}`), "Une nouvelle tâche"].join(", ")}), puis relance la mission en citant le numéro choisi (ou « nouvelle tâche, un seul agent »).`);
    }
    const existing = candidates.length === 1 && !/\bnouvelle t[aâ]che\b/i.test(d.mission) && !wantsFreshBranch(d.mission) ? candidates[0] : null;
    if (existing) {
      const r = await messageDevTask(hub, existing.id, d.mission);
      if (r === "done") {
        delegations.setChild(d.id, existing.id);
        await hub.postAs(parent.chat_id, `Cette mission a déjà sa tâche de code #${existing.id} (« ${existing.title} ») : je la continue dedans plutôt que d'en lancer une autre.`, "code", parent.id);
        return delegations.finish(d.id, "done", `Rien de nouveau lancé : la mission continue dans la tâche de code #${existing.id}, qui la portait déjà.`);
      }
    }
    // Une correction circonscrite : un agent ; un travail plus large : le binôme, si les deux moteurs sont là.
    const route = missionRoute(d.mission, { bothEngines: hub.canRun("claude") && hub.canRun("codex") });
    const r = startDevTask(hub, { projectId: match[0].id, instruction: d.mission, ...(route === "binome" ? { duo: true } : {}) });
    if (!r.ok) return delegations.finish(d.id, "failed", `Tâche de code refusée : ${r.error}`);
    delegations.setChild(d.id, r.id);
    const who = route === "binome" ? "en binôme (Claude et Codex, dans une seule copie)" : "avec un agent";
    await hub.postAs(parent.chat_id, `Je m'y mets ${who} : tâche de code #${r.id} sur ${match[0].name}, sur sa propre branche. Tu relis le diff avant de garder quoi que ce soit.`, "code", parent.id);
    return delegations.finish(d.id, "done", `Tâche de code #${r.id} lancée ${who} sur ${match[0].name}. Elle travaille en arrière-plan ; l'utilisateur sera prévenu quand elle sera prête à relire.`);
  }
  const role = d.role;
  // Un agent perso lit seulement (fixé par le code) ; un agent supprimé entre-temps ne part pas.
  const custom = customAgent(role);
  if (!custom && !(role in CATALOG)) return delegations.finish(d.id, "failed", `L'agent « ${role} » n'existe plus.`);
  // Agent perso autorisé à écrire : chaque écriture passe par l'accord de l'utilisateur, sur Claude ; sinon lecture seule.
  const claude = custom && customAccess(custom) === "ask" ? hub.executorNamed("claude") : null;
  const access = custom ? (claude ? "ask" : "read") : CATALOG[role as CatalogRole].access;
  const name = custom ? custom.name : NICKNAMES[role as CatalogRole];
  const childId = journal.create(parent.chat_id, role, missionPrompt(role, d.mission), parent.id);
  delegations.setChild(d.id, childId);
  const engine = claude ?? hub.executorFor(role);
  if (engine.name) journal.setEngine(childId, engine.name);
  // Le modèle de la mission : le niveau donné par Clark, traduit pour le moteur de l'agent (réglage « Modèle des agents »).
  const pick = agentModelsOn() && (engine.name === "claude" || engine.name === "codex") ? chooseForTier(hub, engine.name, isTier(d.tier) ? d.tier : "standard") : null;
  if (pick) {
    const what = `${pick.modelName ?? "modèle des réglages"} (${pick.tier}${pick.lowered ? `, au lieu de ${pick.asked} : quota au-dessus de ${QUOTA_LOWER_AT} %` : ""})`;
    void hub.noteFor(parent.chat_id, `${name} · ${what}${d.tier_reason ? ` : ${d.tier_reason}` : ""}`, parent.id);
  }
  try {
    const r = await engine.execute(hub.deps, childId, {
      prompt: missionPrompt(role, d.mission),
      resume: undefined,
      mode: "new",
      ...(pick?.model ? { model: pick.model } : {}),
      ...(pick?.effort ? { effort: pick.effort } : {}),
      access,
      approve: (req) => hub.approveTask(childId, req),
    });
    // Rien pu lire (accès manquant, outil refusé) : sa réponse ne repose sur rien, la mission a échoué.
    const blind = r.status === "done" ? journal.blind(childId) : null;
    if (blind) return delegations.finish(d.id, "failed", `${name} n'a rien pu lire (${blind.join(" ; ")}). Sa réponse ne repose sur rien de vérifié :\n\n${r.text}`);
    // La réponse de l'agent s'affiche dans la conversation, signée : on voit qui fait quoi.
    if (r.status === "done") await hub.postAs(parent.chat_id, r.text, role, parent.id);
    delegations.finish(d.id, r.status === "done" ? "done" : "failed", r.status === "done" ? r.text : `${name} s'est arrêté : ${r.text}`);
  } catch (err) {
    delegations.finish(d.id, "failed", `${agentLabel(role)} : ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function startDelegations(hub: Hub): () => void {
  const delegations = delegationsOf(hub.deps.store.db);
  // Missions coupées par un redémarrage, ou pas encore parties : Clark ne les attend plus (son tour a été
  // coupé aussi). Leur agent ne reste pas « en cours » pour toujours.
  for (const d of delegations.abandonAll("Clark a redémarré pendant la mission")) {
    const child = d.child_task_id ? hub.deps.journal.get(d.child_task_id) : undefined;
    if (child && (child.status === "running" || child.status === "queued")) hub.deps.journal.finish(child.id, "abandoned", "Clark a redémarré pendant la mission.", 0);
  }
  let active = 0;
  const tick = () => {
    if (!hub.deps.store.db.isOpen) return clearInterval(timer);
    while (active < maxAtOnce()) {
      const d = delegations.claim();
      if (!d) return;
      active++;
      void runDelegation(hub, d).finally(() => {
        active--;
        hub.touch();
      });
    }
  };
  const timer = setInterval(tick, 500);
  timer.unref();
  return () => clearInterval(timer);
}
