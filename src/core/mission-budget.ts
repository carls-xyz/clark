import type { DatabaseSync } from "node:sqlite";
import type { Approver } from "../policy/permissions.ts";

/**
 * Budget de tours par mission (idée reprise d'Unharnessed : le modèle n'a aucune autorité propre, le
 * système fixe ses limites).
 *
 * Une mission : une délégation (un agent de l'équipe) ou une tâche de code, relances comprises (limite
 * d'étapes atteinte, tests rouges, retouches). Un tour : une action de l'agent (commande, lecture, outil),
 * telle que le journal des étapes la compte. Au-delà du budget, l'agent s'arrête là où il en est et Clark te
 * demande, dans À traiter, s'il continue ; ton accord ajoute un budget entier, ton refus l'arrête proprement.
 * Ton accord seulement : jamais donné par Clark lui-même (réglage Accords), voir selfApproves.
 */
export const BUDGET_TOOL = "budget";
/** Une pause de budget attend ta réponse plus longtemps qu'un accord ordinaire (l'agent ne consomme rien en attendant). */
export const BUDGET_TIMEOUT_MS = 6 * 60 * 60 * 1000;

/** Réglage « Tours par mission » (Réglages › Moteurs). 0 : pas de limite. */
export function turnBudget(raw = process.env.CLARK_MAX_TURNS_PER_MISSION): number {
  const n = Number(raw?.trim());
  return raw?.trim() && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 500;
}

export const BUDGET_REFUSAL =
  "Refusé : le budget de tours de cette mission est atteint et l'utilisateur ne l'a pas prolongé. Arrête-toi maintenant : ne lance plus aucune action, réponds en résumant ce qui est fait et ce qui reste à faire.";
export const BUDGET_CONTINUE = "(Message de Clark, pas de l'utilisateur) l'utilisateur a prolongé le budget de tours de cette mission : reprends exactement où tu en étais.";

type Mission = { key: string; what: string; where: { sql: string; arg: string | number } };

/** La mission d'une tâche du journal : tâche de code (toutes ses exécutions) ou délégation. null : pas une mission. */
export function missionOf(db: DatabaseSync, taskId: number): Mission | null {
  const t = db.prepare("SELECT id, label FROM tasks WHERE id = ?").get(taskId) as { id: number; label: string } | undefined;
  if (!t) return null;
  const dev = t.label.match(/^dev:(\d+)$/);
  if (dev) return { key: `dev:${dev[1]}`, what: `la tâche de code #${dev[1]}`, where: { sql: "t.label = ?", arg: t.label } };
  try {
    const d = db.prepare("SELECT id, role FROM delegations WHERE child_task_id = ?").get(taskId) as { id: number; role: string } | undefined;
    if (d) return { key: `delegation:${d.id}`, what: `la mission confiée à ${d.role}`, where: { sql: "t.id = ?", arg: taskId } };
  } catch {}
  return null;
}

function ensureTable(db: DatabaseSync) {
  db.exec("CREATE TABLE IF NOT EXISTS mission_budgets (mission TEXT PRIMARY KEY, extra INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
}

/** Tours faits par la mission, et sa limite en vigueur (budget + prolongations accordées). */
export function missionUsage(db: DatabaseSync, m: Mission, budget = turnBudget()): { used: number; limit: number } {
  ensureTable(db);
  const used = (db.prepare(`SELECT COUNT(*) AS n FROM steps s JOIN tasks t ON t.id = s.task_id WHERE ${m.where.sql}`).get(m.where.arg) as { n: number }).n;
  const extra = (db.prepare("SELECT extra FROM mission_budgets WHERE mission = ?").get(m.key) as { extra: number } | undefined)?.extra ?? 0;
  return { used, limit: budget + extra };
}

function extend(db: DatabaseSync, key: string, by: number) {
  ensureTable(db);
  db.prepare("INSERT INTO mission_budgets (mission, extra) VALUES (?, ?) ON CONFLICT(mission) DO UPDATE SET extra = extra + excluded.extra, updated_at = datetime('now')").run(key, by);
}

export type MissionGuard = {
  /** Le budget est-il dépassé (sans rien demander) ? */
  over(): boolean;
  /** null : l'action peut passer (budget restant, ou prolongé par l'utilisateur). Sinon le refus à donner à l'agent. */
  check(): Promise<string | null>;
};

/** Le garde-fou d'une exécution, ou null si la tâche n'est pas une mission ou si le budget est coupé (0). */
export function missionGuard(db: DatabaseSync, taskId: number, approve: Approver): MissionGuard | null {
  const budget = turnBudget();
  if (budget <= 0) return null;
  const m = missionOf(db, taskId);
  if (!m) return null;
  let refused = false;
  let asking: Promise<string | null> | null = null;
  const over = () => {
    try {
      const u = missionUsage(db, m, budget);
      return u.used >= u.limit;
    } catch {
      return false; // journal illisible : le journal obligatoire refuse déjà les actions à effet
    }
  };
  return {
    over,
    check() {
      if (refused) return Promise.resolve(BUDGET_REFUSAL);
      if (!over()) return Promise.resolve(null);
      // Plusieurs actions en même temps : une seule question.
      asking ??= (async () => {
        const { used } = missionUsage(db, m, budget);
        const ok = await approve({
          tool: BUDGET_TOOL,
          summary: `Budget de tours atteint :\n${m.what[0].toUpperCase()}${m.what.slice(1)} a fait ${used} tours (budget ${budget} par mission, Réglages › Moteurs). L'agent est en pause. Continuer pour ${budget} tours de plus ?`,
          timeoutMs: BUDGET_TIMEOUT_MS,
        });
        if (ok) extend(db, m.key, budget);
        else refused = true;
        return ok ? null : BUDGET_REFUSAL;
      })().finally(() => (asking = null));
      return asking;
    },
  };
}
