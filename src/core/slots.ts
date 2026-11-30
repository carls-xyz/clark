import type { DatabaseSync } from "node:sqlite";

/**
 * Plafond global d'agents (Mac de 8 Go) : au plus N agents travaillent en même temps, quel que soit
 * leur rôle (demande, équipe, délégation, tâche de code, tour de fond). Réglage : CLARK_MAX_AGENTS, 3.
 *
 * - Les demandes de l'utilisateur, et tout ce qu'elles lancent (délégations, agents d'équipe), passent
 *   avant les tours de fond : seuls les agents de l'utilisateur comptent contre elles, un tour de fond
 *   déjà parti ne les fait jamais attendre.
 * - Un tour de fond (veille, idées, brief, automatisation) attend qu'il y ait de la place en tout, et
 *   qu'aucune demande de l'utilisateur n'attende.
 * - Pas d'interblocage : un agent qui attend sa délégation ne compte pas, sa place va à celle-ci.
 */
export const maxAgents = () => {
  const n = Number(process.env.CLARK_MAX_AGENTS);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 10) : 3;
};

/** Racine de la tâche : la demande d'origine, en remontant les parents. */
function rootOf(db: DatabaseSync, taskId: number): { source: string | null } | undefined {
  let id: number | null = taskId;
  for (let i = 0; id !== null && i < 20; i++) {
    const t = db.prepare("SELECT parent_id, source FROM tasks WHERE id = ?").get(id) as { parent_id: number | null; source: string | null } | undefined;
    if (!t) return undefined;
    if (t.parent_id === null) return { source: t.source };
    id = t.parent_id;
  }
  return undefined;
}

/** Un tour que l'utilisateur n'a pas demandé lui-même. */
export function isBackground(db: DatabaseSync, taskId: number): boolean {
  const source = rootOf(db, taskId)?.source ?? "";
  return source === "clark" || source.startsWith("automation:");
}

/** L'agent attend une délégation : il ne travaille pas, sa place est à elle. */
function waitingOnDelegation(db: DatabaseSync, taskId: number): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM delegations WHERE task_id = ? AND status IN ('pending', 'running') LIMIT 1").get(taskId));
  } catch {
    return false; // pas encore de table des délégations
  }
}

type Waiter = { taskId: number; user: boolean; wake: () => void };

export class Slots {
  private readonly db: DatabaseSync;
  private readonly active = new Set<number>();
  private readonly waiting: Waiter[] = [];
  private readonly poll: NodeJS.Timeout;

  constructor(db: DatabaseSync) {
    this.db = db;
    // L'état « attend sa délégation » change sans prévenir (autre processus) : on relit régulièrement.
    this.poll = setInterval(() => this.admit(), 500);
    this.poll.unref();
  }

  private working(): { all: number; user: number } {
    let all = 0;
    let user = 0;
    for (const id of this.active) {
      if (waitingOnDelegation(this.db, id)) continue;
      all++;
      if (!isBackground(this.db, id)) user++;
    }
    return { all, user };
  }

  private canStart(w: Waiter, n: { all: number; user: number }): boolean {
    const max = maxAgents();
    if (w.user) return n.user < max;
    return n.all < max && !this.waiting.some((x) => x.user);
  }

  /** Fait entrer, dans l'ordre et en priorité les demandes de l'utilisateur, ceux qui ont une place. */
  private admit() {
    for (const user of [true, false]) {
      for (const w of this.waiting.filter((x) => x.user === user)) {
        if (!this.canStart(w, this.working())) continue;
        this.waiting.splice(this.waiting.indexOf(w), 1);
        this.active.add(w.taskId);
        w.wake();
      }
    }
  }

  /** Attend une place pour cette tâche ; renvoie de quoi la rendre. */
  async acquire(taskId: number): Promise<() => void> {
    const release = () => {
      if (this.active.delete(taskId)) this.admit();
    };
    if (this.active.has(taskId)) return () => {};
    const w: Waiter = { taskId, user: !isBackground(this.db, taskId), wake: () => {} };
    const started = new Promise<void>((r) => (w.wake = r));
    this.waiting.push(w);
    this.admit();
    await started;
    return release;
  }

  /** Pour l'interface et les tests : qui travaille, qui attend. */
  state() {
    return { max: maxAgents(), active: [...this.active], waiting: this.waiting.map((w) => ({ taskId: w.taskId, user: w.user })) };
  }

  stop() {
    clearInterval(this.poll);
  }
}
