import { isAccepting } from "./accepting.ts";
import type { Hub } from "../core/hub.ts";
import { OWNER_CHAT } from "../core/hub.ts";
import type { DevTask } from "./store.ts";
import { autoAccept, autoRepair } from "./code-autonomy.ts";
import { hasChecks } from "./checks.ts";
import { prHold } from "./pr-hold.ts";

/**
 * Pilote automatique (choisi par l'utilisateur au lancement d'une tâche de code, d'un groupe ou d'un
 * binôme) : Clark accepte seul une version prête dont les tests sont verts (et, en binôme, que
 * le relecteur a approuvée), réunit le groupe quand tout est accepté, puis ouvre la PR.
 * L'utilisateur ne valide qu'une fois : la fusion de la PR (sauf réglage « Tâches de code » sur « tout »,
 * où Clark fusionne aussi ses PR vertes, jamais une PR marquée « Sensible » : voir src/dev/pr.ts).
 *
 * Il s'arrête et rend la main dès que quelque chose demande un humain : tests rouges, désaccord
 * du binôme, relecture qui n'a pas abouti, décision à prendre, conflit qui ne se résout pas.
 */

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export type AutopilotDeps = {
  accept: (hub: Hub, id: number) => Promise<unknown>;
  integrate: (hub: Hub, groupId: number) => Promise<unknown>;
  draft: (hub: Hub, kind: "task" | "group", id: number) => { title: string; body: string } | null;
  openPr: (hub: Hub, kind: "task" | "group", id: number, input: { title: string; body: string }) => Promise<unknown>;
};

/** Le pilote choisi au lancement (la tâche ou son groupe), sans le réglage d'autonomie. */
export function chosenAutopilot(hub: Hub, t: Pick<DevTask, "autopilot" | "group_id">): boolean {
  if (t.autopilot) return true;
  return Boolean(t.group_id && hub.deps.store.dev.group(t.group_id)?.autopilot);
}

/**
 * Le pilote prend la main : choisi au lancement, ou réglage « Tâches de code » sur « accepte » ou « tout »
 * (src/dev/code-autonomy.ts). Une comparaison reste à l'utilisateur : c'est lui qui garde une des deux versions.
 */
export function isAutopilot(hub: Hub, t: Pick<DevTask, "autopilot" | "group_id"> & Partial<Pick<DevTask, "compare_with">>): boolean {
  if (chosenAutopilot(hub, t)) return true;
  return autoAccept() && !t.compare_with;
}

/** Pourquoi le pilote ne peut pas accepter cette version (null : il peut). */
export function autopilotBlocker(hub: Hub, t: DevTask): string | null {
  if (t.status !== "review") return "la tâche n'est pas prête";
  if (t.reviewer && t.review_state !== "approved") return t.review_state === "disagree" ? "les deux moteurs ne sont pas d'accord" : "la relecture croisée n'a pas abouti";
  const p = hub.deps.store.dev.project(t.project_id);
  // Par le réglage d'autonomie (pas un choix au lancement) : il faut une version relue ET des tests qui passent.
  if (!chosenAutopilot(hub, t)) {
    const duoDone = Boolean(t.duo) && (JSON.parse(t.duo!) as { phase?: string }).phase === "done";
    if (!duoDone && !(t.reviewer && t.review_state === "approved")) return "personne d'autre ne l'a relue (il faut Claude et Codex connectés)";
    if (!hasChecks(p)) return "le projet n'a pas de commande de test : rien ne prouve qu'elle marche";
  }
  if (hasChecks(p)) {
    const tests = t.tests ? (JSON.parse(t.tests) as { ok?: boolean; round?: number | null; timedOut?: boolean }) : null;
    if (!tests || tests.round !== t.rounds) return "les tests n'ont pas tourné sur cette version";
    if (!tests.ok) return tests.timedOut ? "les tests sont trop longs" : "les tests sont rouges";
  }
  return null;
}

const say = (hub: Hub, text: string) => hub.post(OWNER_CHAT, text, "system", "dev");

/** Une version vient d'être prête : le pilote l'accepte, ou rend la main en disant pourquoi. */
export async function autopilotReady(hub: Hub, id: number, deps: AutopilotDeps): Promise<void> {
  const { store } = hub.deps;
  const t = store.dev.get(id);
  if (!t || !isAutopilot(hub, t)) return;
  const name = `#${id} « ${short(t.title, 80)} »`;
  const blocker = autopilotBlocker(hub, t);
  if (blocker) {
    await say(hub, `Pilote automatique arrêté sur ${name} : ${blocker}. À toi de la relire dans Dev.`);
    return;
  }
  const r = await deps.accept(hub, id);
  if (r !== "done") {
    const why = typeof r === "object" && r && "error" in r ? String((r as { error: string }).error) : String(r);
    await say(hub, `Pilote automatique arrêté sur ${name} : l'acceptation a échoué (${short(why, 200)}).`);
    return;
  }
  const after = store.dev.get(id)!;
  if (after.group_id) return autopilotGroup(hub, after.group_id, deps);
  await openPr(hub, "task", id, deps);
}

/** Toutes les sous-tâches décidées : le pilote réunit le groupe, puis ouvre la PR. */
export async function autopilotGroup(hub: Hub, groupId: number, deps: AutopilotDeps): Promise<void> {
  const { store } = hub.deps;
  const g = store.dev.group(groupId);
  if (!g || !(g.autopilot || autoAccept()) || g.status !== "running") return;
  const tasks = store.dev.groupTasks(groupId);
  // Il reste du travail (sous-tâches en cours, en attente d'une décision ou d'une dépendance) : rien à réunir.
  if (!tasks.length || tasks.some((x) => x.status !== "accepted" && x.status !== "discarded")) return;
  // Une sous-tâche « acceptée » dont le commit n'est pas encore fait : sa propre acceptation relancera la réunion.
  if (tasks.some((x) => isAccepting(x.id))) return;
  const r = await deps.integrate(hub, groupId);
  if (r !== "done") {
    // Un conflit crée une tâche de résolution dans le groupe : le pilote la reprendra quand elle sera prête.
    const why = typeof r === "object" && r && "error" in r ? String((r as { error: string }).error) : String(r);
    if (r !== "already") await say(hub, `Pilote automatique, groupe #${groupId} : réunion pas encore possible (${short(why, 200)}).`);
    return;
  }
  await openPr(hub, "group", groupId, deps);
}

async function openPr(hub: Hub, kind: "task" | "group", id: number, deps: AutopilotDeps) {
  const draft = deps.draft(hub, kind, id);
  if (!draft) return;
  // « Laisse-la ouverte pour ma relecture » : la PR le dit, et Clark ne la fusionnera pas.
  const hold = prHold(hub, { kind, id });
  const toReview = !autoRepair() || hold ? " : à relire par l'utilisateur avant de fusionner" : "";
  const body = draft.body.replace(/, fait par Clark et relu par l'utilisateur\.$/, `, fait par Clark en pilote automatique (tests verts)${toReview}.`).replace(/, faite par Clark et relue par l'utilisateur\.$/, `, faite par Clark en pilote automatique (tests verts)${toReview}.`);
  const r = await deps.openPr(hub, kind, id, { title: draft.title, body });
  const label = kind === "task" ? `Tâche dev #${id}` : `Groupe #${id}`;
  if (r === "done") {
    const url = kind === "task" ? hub.deps.store.dev.get(id)?.pr_url : hub.deps.store.dev.group(id)?.pr_url;
    const next = hold
      ? `Tu as demandé de la laisser ouverte pour ta relecture : je ne la fusionne pas${autoRepair() ? " (je la répare encore si la CI le demande)" : ""}. À toi de la relire et de la fusionner.`
      : autoRepair()
        ? "Je la répare si la CI ou la relecture le demandent, et je la fusionne quand elle est verte (sauf si elle est marquée « Sensible »)."
        : "À toi de la relire et de la fusionner.";
    await say(hub, `Pilote automatique : ${label} terminé, PR ouverte${url ? ` : ${url}` : ""}. ${next}`);
  } else {
    const why = typeof r === "object" && r && "error" in r ? String((r as { error: string }).error) : String(r);
    await say(hub, `Pilote automatique : ${label} accepté, mais la PR n'a pas pu s'ouvrir (${short(why, 200)}). Ouvre-la depuis Dev.`);
  }
}
