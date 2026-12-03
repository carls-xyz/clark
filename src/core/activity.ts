import type { DatabaseSync } from "node:sqlite";
import { stepView, type Step, type StepKind } from "../tasks/journal.ts";
import { DEV_LABEL_PREFIX, DEV_QUESTION_PREFIX, DEV_REVIEW_PREFIX, devChat } from "../dev/store.ts";

/**
 * Le panneau « Activité » : tout ce que les agents ont fait pour une tâche dev ou une conversation, tour par
 * tour (une exécution d'agent = un tour), avec ses étapes. La discussion, elle, ne garde que les messages.
 */
export type ActivityStep = { id: number; kind: StepKind; text: string; status: string; at: string; effect: string; output: boolean; selfApproved: boolean };
export type ActivityRound = {
  id: number;
  /** Le moteur qui a travaillé (claude, codex), ou l'agent de l'équipe à qui Clark a confié une partie. */
  engine: string | null;
  agent: string | null;
  what: "travail" | "question" | "relecture" | "conversation" | "mission";
  at: string;
  status: string;
  /** Ce qui a lancé ce tour : le message de l'utilisateur (court), s'il y en a un. */
  trigger: string | null;
  steps: ActivityStep[];
};

type Row = { id: number; label: string; status: string; engine: string | null; created_at: string; parent_id: number | null; prompt: string };

const MAX_STEPS = 200;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function stepsOf(db: DatabaseSync, taskId: number): ActivityStep[] {
  const rows = db.prepare("SELECT * FROM steps WHERE task_id = ? ORDER BY id DESC LIMIT ?").all(taskId, MAX_STEPS) as (Step & { created_at: string; approved_by: string | null })[];
  return rows.reverse().map((s) => ({ id: s.id, ...stepView(s.tool, s.input), status: s.status, at: s.created_at, effect: s.effect, output: Boolean(s.output), selfApproved: s.approved_by === "clark" }));
}

const whatOf = (label: string): ActivityRound["what"] =>
  label.startsWith(DEV_QUESTION_PREFIX) ? "question" : label.startsWith(DEV_REVIEW_PREFIX) ? "relecture" : label.startsWith(DEV_LABEL_PREFIX) ? "travail" : label === "chat" ? "conversation" : "mission";

/** Une tâche dev : ses tours de travail, ses questions et ses relectures, avec le message qui a lancé chacun. */
export function devActivity(db: DatabaseSync, devId: number, thread: { who: string; text: string; at: string }[] = [], limit = 40): ActivityRound[] {
  const rows = db
    .prepare("SELECT id, label, status, engine, created_at, parent_id, prompt FROM tasks WHERE chat_id = ? OR label IN (?, ?) ORDER BY id DESC LIMIT ?")
    .all(devChat(devId), `${DEV_QUESTION_PREFIX}${devId}`, `${DEV_REVIEW_PREFIX}${devId}`, limit) as Row[];
  const mine = thread.filter((e) => e.who === "toi").map((e) => ({ ...e, t: Date.parse(e.at) }));
  const ordered = rows.reverse();
  return ordered.map((r, i) => {
    const start = Date.parse(`${r.created_at.replace(" ", "T")}Z`);
    const prev = i ? Date.parse(`${ordered[i - 1].created_at.replace(" ", "T")}Z`) : 0;
    const said = mine.filter((m) => m.t <= start + 2000 && m.t > prev + 2000).at(-1);
    return { id: r.id, engine: r.engine, agent: null, what: whatOf(r.label), at: r.created_at, status: r.status, trigger: said ? short(said.text, 160) : null, steps: stepsOf(db, r.id) };
  });
}

/** Une conversation : les tours de Clark (un par message), et ceux des agents à qui il a confié une mission. */
export function conversationActivity(db: DatabaseSync, conversationId: number, limit = 40): ActivityRound[] {
  const tops = db
    .prepare(
      `SELECT t.id, t.label, t.status, t.engine, t.created_at, t.parent_id, t.prompt FROM tasks t
       WHERE t.id IN (SELECT DISTINCT task_id FROM messages WHERE conversation_id = ? AND task_id IS NOT NULL) AND t.parent_id IS NULL
       ORDER BY t.id DESC LIMIT ?`,
    )
    .all(conversationId, limit) as Row[];
  const out: ActivityRound[] = [];
  for (const r of tops.reverse()) {
    const said = db.prepare("SELECT text FROM messages WHERE task_id = ? AND role = 'user' ORDER BY id LIMIT 1").get(r.id) as { text: string } | undefined;
    out.push({ id: r.id, engine: r.engine, agent: null, what: whatOf(r.label), at: r.created_at, status: r.status, trigger: said ? short(said.text, 160) : null, steps: stepsOf(db, r.id) });
    // Les agents de l'équipe (missions confiées par Clark pendant ce tour).
    for (const c of db.prepare("SELECT id, label, status, engine, created_at, parent_id, prompt FROM tasks WHERE parent_id = ? ORDER BY id").all(r.id) as Row[])
      out.push({ id: c.id, engine: c.engine, agent: c.label, what: "mission", at: c.created_at, status: c.status, trigger: null, steps: stepsOf(db, c.id) });
  }
  return out;
}

/** Le résultat d'une étape (la fin de la sortie d'une commande, ce qu'a rendu un outil), à la demande. */
export function stepOutput(db: DatabaseSync, stepId: number): { tool: string; input: string; output: string | null } | null {
  const s = db.prepare("SELECT tool, input, output FROM steps WHERE id = ?").get(stepId) as { tool: string; input: string; output: string | null } | undefined;
  return s ? { tool: s.tool, input: short(s.input, 4000), output: s.output } : null;
}
