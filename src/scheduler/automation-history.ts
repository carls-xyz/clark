import type { AutomationRun } from "./automations.ts";

/**
 * Historique des automatisations (Réglages › Ce qu'il fait seul) : chaque exécution sur une
 * période, avec son issue réelle et sa durée, et les comptes de toute la période (pas seulement
 * de la page affichée), pour le bandeau de synthèse.
 *
 * L'issue se lit d'abord sur la tâche lancée (son statut fait foi), puis sur l'exécution :
 *   réussie     : tâche faite (y compris « rien de neuf »), tâche dev arrivée au bout (à relire, acceptée, jetée) ;
 *   interrompue : arrêt de Clark avant la tâche, tâche abandonnée ou en attente de vérification
 *                 après un redémarrage. Ce n'est pas un échec : rien n'a dit que ça ne marchait pas ;
 *   en échec    : tâche en échec, compte rendu « pas abouti », lancement impossible (projet retiré…) ;
 *   sautée      : la pré-vérification a dit non, rien n'a tourné ;
 *   en cours    : pré-vérification, lancement ou tâche pas finie.
 * Seules les trois premières vont dans le bandeau ; les autres restent visibles dans la liste.
 */
export type RunOutcome = "success" | "interrupted" | "failed" | "skipped" | "running" | "unknown";

/** Périodes proposées, en jours (les mêmes que le Tableau de bord). */
export const HISTORY_PERIODS = [7, 30, 90] as const;
export type HistoryPeriod = (typeof HISTORY_PERIODS)[number];
export const HISTORY_PAGE_SIZE = 20;

/** Note posée au redémarrage sur une exécution coupée avant sa tâche (Automations.recoverInterrupted). */
const CUT_NOTE = /^Interrompue par un arrêt de Clark/;

type TaskLike = { status: string; created_at: string; updated_at: string; outcome?: "quiet" | "failed" | null };
type DevLike = { status: string };

/** Secondes entre deux dates SQLite UTC (« AAAA-MM-JJ HH:MM:SS »), null si l'une est illisible. */
function secondsBetween(from: string, to: string): number | null {
  const a = Date.parse(`${from.replace(" ", "T")}Z`);
  const b = Date.parse(`${to.replace(" ", "T")}Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.round((b - a) / 1000);
}

/**
 * L'issue réelle d'une exécution et sa durée (secondes, null si inconnue). La durée est celle
 * de la tâche, de sa création à sa fin, seulement quand elle s'est terminée d'elle-même (faite
 * ou en échec) : une tâche interrompue, en cours ou une tâche dev (dont la date bouge à chaque
 * relecture) n'a pas de durée fiable, on ne l'invente pas. Zéro reste zéro.
 */
export function runOutcome(run: Pick<AutomationRun, "status" | "phase" | "note">, task?: TaskLike | null, dev?: DevLike | null): { outcome: RunOutcome; seconds: number | null } {
  if (run.note && CUT_NOTE.test(run.note)) return { outcome: "interrupted", seconds: null };
  if (task) {
    const seconds = task.status === "done" || task.status === "failed" ? secondsBetween(task.created_at, task.updated_at) : null;
    if (task.status === "abandoned" || task.status === "needs_check") return { outcome: "interrupted", seconds: null };
    if (task.status === "queued" || task.status === "running") return { outcome: "running", seconds: null };
    if (task.status === "failed" || task.outcome === "failed") return { outcome: "failed", seconds };
    if (task.status === "done") return { outcome: "success", seconds };
    return { outcome: "unknown", seconds: null };
  }
  if (dev) {
    if (dev.status === "failed") return { outcome: "failed", seconds: null };
    if (dev.status === "review" || dev.status === "accepted" || dev.status === "discarded") return { outcome: "success", seconds: null };
    return { outcome: "running", seconds: null };
  }
  if (run.status === "skipped") return { outcome: "skipped", seconds: null };
  if (run.status === "failed") return { outcome: "failed", seconds: null };
  if (run.phase) return { outcome: "running", seconds: null };
  return { outcome: "unknown", seconds: null };
}

export type HistoryRow = {
  id: number;
  automationId: number;
  name: string;
  at: string;
  manual: boolean;
  outcome: RunOutcome;
  seconds: number | null;
  note: string | null;
  taskId: number | null;
  devId: number | null;
};

export type HistoryCounts = Record<RunOutcome, number>;

export type HistoryPage = {
  days: HistoryPeriod;
  from: string;
  page: number;
  pages: number;
  total: number;
  counts: HistoryCounts;
  rows: HistoryRow[];
};

/** Date SQLite UTC (« AAAA-MM-JJ HH:MM:SS »), comme created_at. */
export const sqliteUtc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

/**
 * Une page de l'historique. Les comptes portent sur toute la période : chaque exécution est
 * classée (lecture de sa tâche), puis la page est découpée. Même sur 90 jours d'une
 * automatisation horaire, ça reste quelques milliers de lignes.
 */
export function automationHistory(
  runs: (AutomationRun & { name: string })[],
  lookup: { task: (id: number) => TaskLike | null | undefined; dev: (id: number) => DevLike | null | undefined },
  opts: { days: HistoryPeriod; from: string; page: number; pageSize?: number },
): HistoryPage {
  const size = opts.pageSize ?? HISTORY_PAGE_SIZE;
  const counts: HistoryCounts = { success: 0, interrupted: 0, failed: 0, skipped: 0, running: 0, unknown: 0 };
  const all: HistoryRow[] = runs.map((r) => {
    const task = r.task_id ? lookup.task(r.task_id) : null;
    const dev = !task && r.dev_task_id ? lookup.dev(r.dev_task_id) : null;
    const { outcome, seconds } = runOutcome(r, task, dev);
    counts[outcome]++;
    return {
      id: r.id,
      automationId: r.automation_id,
      name: r.name,
      at: r.created_at,
      manual: r.manual === 1,
      outcome,
      seconds,
      note: r.note,
      taskId: r.task_id,
      devId: r.dev_task_id,
    };
  });
  const pages = Math.max(1, Math.ceil(all.length / size));
  const page = Math.min(Math.max(1, Math.floor(opts.page) || 1), pages);
  return { days: opts.days, from: opts.from, page, pages, total: all.length, counts, rows: all.slice((page - 1) * size, page * size) };
}
