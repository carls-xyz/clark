import type { Hub } from "../core/hub.ts";
import type { Question } from "../core/questions.ts";
import { needsAccord, parseTriage, setLocalTriage, triagePrompt, TRIAGE_TIMEOUT_MS, type QuestionContext, type Triage, type TriageCall } from "./agent-questions.ts";
import { devOfLabel } from "./store.ts";
import { addThread, readThread } from "./thread.ts";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Les briefs d'une même mission restent proches : au-delà de 3 jours, une délégation du projet n'en fait plus partie. */
const BRIEF_DAYS = 3;

type DelegationRow = { task_id: number; mission: string; child_task_id: number | null };

/**
 * Ce que Clark relit pour trancher : la consigne, les missions qui ont lancé la tâche (et la demande de l'utilisateur
 * derrière chacune), sinon les dernières missions du même projet, puis la Discussion de la tâche.
 */
export function questionContext(hub: Hub, devId: number): QuestionContext | null {
  const { store, journal } = hub.deps;
  const t = store.dev.get(devId);
  if (!t) return null;
  const project = store.dev.project(t.project_id)?.name ?? "?";
  let rows: DelegationRow[] = [];
  try {
    rows = store.db.prepare("SELECT task_id, mission, child_task_id FROM delegations WHERE role = 'code' AND child_task_id = ? ORDER BY id DESC LIMIT 3").all(devId) as DelegationRow[];
    // Tâche relancée ou déplacée (la #36 vient d'une tâche déplacée) : le brief est dans les missions récentes du projet.
    if (!rows.length) {
      rows = store.db
        .prepare(`SELECT task_id, mission, child_task_id FROM delegations WHERE role = 'code' AND project = ? AND created_at >= datetime('now', '-${BRIEF_DAYS} days') ORDER BY id DESC LIMIT 3`)
        .all(project) as DelegationRow[];
    }
  } catch {} // pas de table des missions : la tâche vient de Dev, la consigne suffit
  const briefs: string[] = [];
  for (const r of rows) {
    const asked = journal.get(r.task_id)?.prompt?.trim();
    briefs.push(`${r.child_task_id ? `(mission de la tâche #${r.child_task_id}) ` : ""}${r.mission.trim()}${asked ? `\nDemande de l'utilisateur : ${clip(asked, 1200)}` : ""}`);
  }
  const exchanges = readThread(t)
    .filter((e) => e.kind !== "github")
    .slice(-12)
    .map((e) => `${e.who} : ${clip(e.text.replace(/\s+/g, " "), 400)}`);
  return { taskId: devId, project, instruction: t.instruction, briefs, exchanges };
}

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("délai du tri dépassé")), ms).unref?.())]);

/**
 * Le tri d'une question d'agent, dans le processus principal. null : ce n'est pas une tâche de code (la carte
 * habituelle, sans changement). Sans juge (pas de moteur Claude), la question part à l'utilisateur, accord signalé.
 */
export function createTriage(hub: Hub, judge: ((prompt: string) => Promise<string>) | undefined = hub.judge): TriageCall {
  return async ({ taskId, question, options }) => {
    const task = hub.deps.journal.get(taskId);
    const devId = task ? devOfLabel(task.label) : null;
    if (!devId) return null;
    const c = questionContext(hub, devId);
    if (!c) return null;
    let triage: Triage | null = null;
    if (judge) {
      try {
        triage = parseTriage(await withTimeout(judge(triagePrompt(c, question, options)), TRIAGE_TIMEOUT_MS), question, options);
      } catch (err) {
        console.warn(`[clark] tri de la question de la tâche dev #${devId} impossible :`, err instanceof Error ? err.message : err);
      }
    }
    triage ??= { route: "user", why: "", recommendation: null, accord: needsAccord(question, ...options) };
    addThread(hub, devId, {
      who: "clark",
      kind: "message",
      text:
        triage.route === "clark"
          ? `Question de l'agent : ${clip(question, 200)}\nTranché sans t'interrompre : ${clip(triage.decision, 300)}${triage.why ? `\nD'après : ${clip(triage.why, 200)}` : ""}`
          : `Question de l'agent, posée à toi : ${clip(question, 200)}${triage.accord ? "\nElle demande ton accord : l'agent attend." : ""}`,
    });
    return triage;
  };
}

/** Une question en attente qui vient du tour d'une tâche de code (son agent attend dans ce tour). */
export function pendingDevQuestion(hub: Hub, devId: number): Question | null {
  return hub.deps.store.questions.pending().find((q) => devOfLabel(hub.deps.journal.get(q.task_id)?.label ?? "") === devId) ?? null;
}

/**
 * Le processus principal trie les questions des agents de code ; une réponse de l'utilisateur (carte, ou message
 * dans la Discussion) s'inscrit dans la Discussion de la tâche, et repart à l'agent dans son tour en cours.
 */
export function installAgentQuestions(hub: Hub): () => void {
  setLocalTriage(createTriage(hub));
  const off = hub.deps.store.questions.onEvent((event, q) => {
    if (event !== "changed" || !q || q.status !== "answered" || !q.answer) return;
    const devId = devOfLabel(hub.deps.journal.get(q.task_id)?.label ?? "");
    if (devId) addThread(hub, devId, { who: "toi", kind: "message", text: `Réponse à la question de l'agent : ${clip(q.answer, 600)}` });
  });
  return () => {
    off();
    setLocalTriage(null);
  };
}
