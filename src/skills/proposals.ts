import type { DatabaseSync } from "node:sqlite";

/**
 * Les skills que Clark a proposé de ranger, et ce que l'utilisateur en a fait. Sert à ne jamais
 * reproposer un skill refusé (sous le même nom).
 */
export class SkillProposals {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS skill_proposals (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      outcome TEXT NOT NULL,
      answer TEXT,
      task_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
  }

  record(name: string, outcome: "saved" | "refused" | "expired" | "failed", opts: { answer?: string | null; taskId?: number } = {}) {
    this.db.prepare("INSERT INTO skill_proposals (name, outcome, answer, task_id) VALUES (?, ?, ?, ?)").run(name, outcome, opts.answer ?? null, opts.taskId ?? null);
  }

  /** Le dernier refus de ce nom, s'il y en a un (avec ce que l'utilisateur a répondu). */
  refused(name: string): { answer: string | null } | null {
    const r = this.db.prepare("SELECT answer FROM skill_proposals WHERE name = ? AND outcome = 'refused' ORDER BY id DESC LIMIT 1").get(name) as { answer: string | null } | undefined;
    return r ?? null;
  }
}
