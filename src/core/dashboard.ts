// Tableau de bord : l'activité de l'utilisateur, jour par jour, avec Clark et en dehors (agenda, coffre, GitHub),
// et ses objectifs (chiffrés, mesurés ici ; ou libres, avec des étapes cochées à la main).
import type { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { statSync } from "node:fs";
import { join } from "node:path";
import { OWNER_CHAT } from "./conversation.ts";
import { addDays, dayBounds } from "./daily-journal.ts";
import { parisParts } from "../scheduler/automations.ts";
import { CLARK_DIR, listNotes } from "../obsidian/vault.ts";

const run = promisify(execFile);

/** Les mesures suivies : d'où elles viennent, et comment on les dit. */
export const METRICS = {
  demandes: { label: "Demandes à Clark", unit: "demande", source: "clark" },
  taches: { label: "Travaux confiés terminés", unit: "travail", source: "clark" },
  code: { label: "Tâches de code", unit: "tâche de code", source: "clark" },
  pr: { label: "PR fusionnées", unit: "PR", source: "clark" },
  commits: { label: "Commits GitHub", unit: "commit", source: "github" },
  notes: { label: "Notes Obsidian écrites", unit: "note", source: "obsidian" },
  agenda: { label: "Heures d'agenda", unit: "heure", source: "agenda" },
} as const;
export type Metric = keyof typeof METRICS;
export const METRIC_KEYS = Object.keys(METRICS) as Metric[];

export type DayRow = { day: string } & Record<Metric, number>;
export type SourceStatus = { ok: boolean; detail: string | null };
export type Sources = Record<"clark" | "github" | "obsidian" | "agenda", SourceStatus>;

/** Les jours de `from` à `to` inclus (AAAA-MM-JJ, heure de Paris). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 1000; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Un horodatage de la base (UTC « AAAA-MM-JJ HH:MM:SS ») ramené au jour de Paris. */
export const dbDay = (at: string) => parisParts(new Date(`${at.replace(" ", "T")}Z`)).date;

const emptyRow = (day: string): DayRow => ({ day, ...(Object.fromEntries(METRIC_KEYS.map((k) => [k, 0])) as Record<Metric, number>) });

/** Ce qui vient de la base de Clark : demandes, tâches menées à bien, tâches de code, PR fusionnées. */
export function clarkActivity(db: DatabaseSync, from: string, to: string): Map<string, Partial<Record<Metric, number>>> {
  const start = dayBounds(from).start;
  const end = dayBounds(to).end;
  const out = new Map<string, Partial<Record<Metric, number>>>();
  const add = (at: string, m: Metric, n = 1) => {
    const day = dbDay(at);
    const row = out.get(day) ?? {};
    row[m] = (row[m] ?? 0) + n;
    out.set(day, row);
  };
  const has = (t: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t));
  // Demandes : les messages de l'utilisateur à Clark (interface, Telegram, iMessage), toutes conversations.
  for (const r of db.prepare("SELECT created_at AS at FROM messages WHERE chat_id = ? AND role = 'user' AND created_at >= ? AND created_at < ?").all(OWNER_CHAT, start, end) as { at: string }[]) add(r.at, "demandes");
  // Travaux confiés : ce que l'utilisateur a confié à une équipe, un groupe ou un objectif, fini sans échec.
  // Les réponses en conversation n'y sont pas : elles sont déjà comptées comme demandes.
  for (const r of db
    .prepare(
      "SELECT updated_at AS at FROM tasks WHERE parent_id IS NULL AND status = 'done' AND ((label <> 'chat' AND source IN ('web','telegram','imessage')) OR source LIKE 'goal:%') AND updated_at >= ? AND updated_at < ?",
    )
    .all(start, end) as { at: string }[])
    add(r.at, "taches");
  if (has("dev_tasks")) {
    for (const r of db.prepare("SELECT created_at AS at FROM dev_tasks WHERE created_at >= ? AND created_at < ?").all(start, end) as { at: string }[]) add(r.at, "code");
    // PR fusionnées : l'état suivi de la PR dit MERGED ; la date est celle du dernier suivi de la tâche.
    for (const r of db.prepare("SELECT updated_at AS at, pr_status AS s FROM dev_tasks WHERE pr_status IS NOT NULL AND updated_at >= ? AND updated_at < ?").all(start, end) as { at: string; s: string }[]) {
      try {
        if (JSON.parse(r.s)?.state === "MERGED") add(r.at, "pr");
      } catch {
        // État illisible : pas compté.
      }
    }
  }
  return out;
}

/** Notes du coffre écrites ou retouchées par l'utilisateur, par jour (date de modification ; le dossier de Clark exclu). */
export function vaultActivity(root: string | null, from: string, to: string): { days: Map<string, number>; status: SourceStatus } {
  const days = new Map<string, number>();
  if (!root) return { days, status: { ok: false, detail: "Coffre Obsidian non relié" } };
  try {
    for (const rel of listNotes(root)) {
      if (rel === CLARK_DIR || rel.startsWith(`${CLARK_DIR}/`)) continue;
      const day = parisParts(statSync(join(root, rel)).mtime).date;
      if (day < from || day > to) continue;
      days.set(day, (days.get(day) ?? 0) + 1);
    }
    return { days, status: { ok: true, detail: null } };
  } catch (err) {
    return { days, status: { ok: false, detail: `Coffre illisible : ${err instanceof Error ? err.message : String(err)}` } };
  }
}

export type CommitSearch = (args: string[]) => Promise<string>;
const realGh: CommitSearch = async (args) =>
  (await run(process.env.CLARK_GH_BIN?.trim() || "gh", args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } })).stdout;

/** Commits de l'utilisateur sur GitHub (tous ses dépôts visibles par gh), par jour de Paris. 10 pages de 100 au plus. */
export async function githubActivity(from: string, gh: CommitSearch = realGh): Promise<{ days: Map<string, number>; status: SourceStatus; truncated: boolean }> {
  const days = new Map<string, number>();
  try {
    const login = (await gh(["api", "user", "-q", ".login"])).trim();
    if (!login) return { days, status: { ok: false, detail: "gh n'est pas connecté" }, truncated: false };
    let total = 0;
    let seen = 0;
    for (let page = 1; page <= 10; page++) {
      const out = await gh(["api", "-X", "GET", "search/commits", "-f", `q=author:${login} author-date:>=${from}`, "-f", "per_page=100", "-f", `page=${page}`, "-f", "sort=author-date"]);
      const r = JSON.parse(out) as { total_count?: number; items?: { commit?: { author?: { date?: string } } }[] };
      total = r.total_count ?? 0;
      const items = r.items ?? [];
      for (const it of items) {
        const at = it.commit?.author?.date;
        if (!at) continue;
        const day = parisParts(new Date(at)).date;
        days.set(day, (days.get(day) ?? 0) + 1);
      }
      seen += items.length;
      if (items.length < 100 || seen >= total) break;
    }
    return { days, status: { ok: true, detail: null }, truncated: seen < total };
  } catch (err) {
    // Le message d'erreur de gh, sans la ligne « Command failed : <chemin> <arguments> » qui n'apprend rien.
    const e = err as { message?: string; stderr?: string; code?: string };
    const raw = (e.stderr?.trim() || e.message || String(err)).split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("Command failed")) ?? "";
    const detail = e.code === "ENOENT" || /ENOENT/.test(e.message ?? "") ? "gh n'est pas installé" : /auth login|not logged/i.test(raw) ? "gh n'est pas connecté (gh auth login)" : `GitHub injoignable${raw ? ` : ${raw.slice(0, 120)}` : ""}`;
    return { days, status: { ok: false, detail }, truncated: false };
  }
}

export type AgendaEvent = { start: string; end: string; allDay: boolean };

/** Heures occupées par jour : les événements avec une heure (les journées entières ne comptent pas), coupés à minuit. */
export function agendaHours(events: AgendaEvent[]): Map<string, number> {
  const days = new Map<string, number>();
  for (const e of events) {
    if (e.allDay || !e.start || !e.end) continue;
    let a = new Date(e.start).getTime();
    const b = new Date(e.end).getTime();
    if (!(b > a)) continue;
    // Découpe à minuit, heure de Paris : un événement de 22 h à 2 h compte 2 h la veille et 2 h le lendemain.
    while (a < b) {
      const day = parisParts(new Date(a)).date;
      const dayEnd = Date.parse(`${dayBounds(day).end.replace(" ", "T")}Z`);
      const until = Math.min(b, dayEnd > a ? dayEnd : b);
      days.set(day, (days.get(day) ?? 0) + (until - a) / 3600_000);
      a = until;
    }
  }
  for (const [d, h] of days) days.set(d, Math.round(h * 10) / 10);
  return days;
}

/** Assemble les jours, de `from` à `to`, avec chaque mesure (0 quand rien). */
export function mergeDays(from: string, to: string, clark: Map<string, Partial<Record<Metric, number>>>, extra: Partial<Record<Metric, Map<string, number>>>): DayRow[] {
  return daysBetween(from, to).map((day) => {
    const row = emptyRow(day);
    Object.assign(row, clark.get(day) ?? {});
    for (const [m, map] of Object.entries(extra) as [Metric, Map<string, number>][]) row[m] = map.get(day) ?? 0;
    return row;
  });
}

// ── Objectifs ─────────────────────────────────────────────────────────

export type Period = "jour" | "semaine" | "mois";
export const PERIODS: Period[] = ["jour", "semaine", "mois"];
export type PersonalGoal = {
  id: number;
  kind: "chiffre" | "libre";
  title: string;
  metric: Metric | null;
  target: number | null;
  period: Period | null;
  created_at: string;
  done_at: string | null;
  steps: { id: number; text: string; done: boolean }[];
};

export class PersonalGoals {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS personal_goals (
        id         INTEGER PRIMARY KEY,
        kind       TEXT NOT NULL CHECK (kind IN ('chiffre','libre')),
        title      TEXT NOT NULL,
        metric     TEXT,
        target     REAL,
        period     TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        done_at    TEXT,
        archived   INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS personal_goal_steps (
        id       INTEGER PRIMARY KEY,
        goal_id  INTEGER NOT NULL REFERENCES personal_goals(id) ON DELETE CASCADE,
        text     TEXT NOT NULL,
        done_at  TEXT,
        position INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  list(): PersonalGoal[] {
    const goals = this.db.prepare("SELECT id, kind, title, metric, target, period, created_at, done_at FROM personal_goals WHERE archived = 0 ORDER BY done_at IS NOT NULL, id").all() as Omit<PersonalGoal, "steps">[];
    const steps = this.db.prepare("SELECT id, goal_id, text, done_at FROM personal_goal_steps ORDER BY position, id").all() as { id: number; goal_id: number; text: string; done_at: string | null }[];
    return goals.map((g) => ({ ...g, steps: steps.filter((s) => s.goal_id === g.id).map((s) => ({ id: s.id, text: s.text, done: Boolean(s.done_at) })) }));
  }

  get(id: number): PersonalGoal | null {
    return this.list().find((g) => g.id === id) ?? null;
  }

  /** Un objectif chiffré : « au moins `target` `metric` par `period` ». */
  addMetric(metric: string, target: number, period: string): { id: number } | { error: string } {
    if (!METRIC_KEYS.includes(metric as Metric)) return { error: "Mesure inconnue" };
    if (!PERIODS.includes(period as Period)) return { error: "Période attendue : jour, semaine ou mois" };
    if (!Number.isFinite(target) || target <= 0 || target > 10_000) return { error: "Cible attendue : un nombre positif" };
    const m = METRICS[metric as Metric];
    const title = `${m.label} : au moins ${target} par ${period}`;
    const r = this.db.prepare("INSERT INTO personal_goals (kind, title, metric, target, period) VALUES ('chiffre', ?, ?, ?, ?)").run(title, metric, target, period);
    return { id: Number(r.lastInsertRowid) };
  }

  /** Un objectif libre, avec ses étapes (une par ligne). */
  addFree(title: string, steps: string[] = []): { id: number } | { error: string } {
    const t = title.trim().slice(0, 200);
    if (!t) return { error: "Donne un titre à l'objectif" };
    const r = this.db.prepare("INSERT INTO personal_goals (kind, title) VALUES ('libre', ?)").run(t);
    const id = Number(r.lastInsertRowid);
    steps
      .map((s) => s.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 30)
      .forEach((s, i) => this.db.prepare("INSERT INTO personal_goal_steps (goal_id, text, position) VALUES (?, ?, ?)").run(id, s, i));
    return { id };
  }

  addStep(goalId: number, text: string): boolean {
    const t = text.trim().slice(0, 200);
    if (!t || !this.get(goalId)) return false;
    const pos = (this.db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM personal_goal_steps WHERE goal_id = ?").get(goalId) as { p: number }).p;
    this.db.prepare("INSERT INTO personal_goal_steps (goal_id, text, position) VALUES (?, ?, ?)").run(goalId, t, pos);
    return true;
  }

  toggleStep(stepId: number, done: boolean): boolean {
    return this.db.prepare(`UPDATE personal_goal_steps SET done_at = ${done ? "datetime('now')" : "NULL"} WHERE id = ?`).run(stepId).changes > 0;
  }

  removeStep(stepId: number): boolean {
    return this.db.prepare("DELETE FROM personal_goal_steps WHERE id = ?").run(stepId).changes > 0;
  }

  /** Un objectif libre marqué atteint (ou rouvert). */
  setDone(id: number, done: boolean): boolean {
    return this.db.prepare(`UPDATE personal_goals SET done_at = ${done ? "datetime('now')" : "NULL"} WHERE id = ?`).run(id).changes > 0;
  }

  remove(id: number): boolean {
    this.db.prepare("DELETE FROM personal_goal_steps WHERE goal_id = ?").run(id);
    return this.db.prepare("DELETE FROM personal_goals WHERE id = ?").run(id).changes > 0;
  }
}

/** Le premier jour de la période qui contient `day` (lundi pour la semaine, le 1er pour le mois). */
export function periodStart(day: string, period: Period): string {
  if (period === "jour") return day;
  if (period === "mois") return `${day.slice(0, 7)}-01`;
  const [y, m, d] = day.split("-").map(Number);
  const wd = (new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay() + 6) % 7; // 0 = lundi
  return addDays(day, -wd);
}

export type GoalProgress = { value: number; target: number; periodStart: string; reached: boolean; streak: number; streakKnown: boolean };

/**
 * Où en est un objectif chiffré : la période en cours, et la série de périodes passées atteintes d'affilée
 * (dans les jours fournis ; `streakKnown` faux si la série remonte au-delà).
 */
export function goalProgress(g: Pick<PersonalGoal, "metric" | "target" | "period">, rows: DayRow[], today: string): GoalProgress | null {
  if (!g.metric || !g.target || !g.period) return null;
  const sum = (from: string, to: string) => rows.filter((r) => r.day >= from && r.day <= to).reduce((n, r) => n + r[g.metric as Metric], 0);
  const start = periodStart(today, g.period);
  const value = Math.round(sum(start, today) * 10) / 10;
  const first = rows[0]?.day ?? today;
  let streak = 0;
  let streakKnown = false;
  let end = addDays(start, -1);
  while (true) {
    const s = periodStart(end, g.period);
    if (s < first) {
      streakKnown = false;
      break;
    }
    if (sum(s, end) < g.target) {
      streakKnown = true;
      break;
    }
    streak++;
    end = addDays(s, -1);
  }
  const reached = value >= g.target;
  return { value, target: g.target, periodStart: start, reached, streak: streak + (reached ? 1 : 0), streakKnown };
}

// ── Le relevé envoyé à l'interface ───────────────────────────────────

export const RANGES = [7, 30, 90] as const;
export type Range = (typeof RANGES)[number];
/** Jours relus au moins, pour que la série d'un objectif au mois puisse remonter de quelques périodes. */
const LOOKBACK_MIN = 120;

export type DashboardDeps = {
  db: DatabaseSync;
  vault: () => string | null;
  googleConnected: () => boolean;
  events: (from: Date, to: Date) => Promise<AgendaEvent[]>;
  gh?: CommitSearch;
  now?: () => Date;
};

type Cached<T> = { key: string; at: number; value: T };

export function createDashboard(deps: DashboardDeps) {
  const goals = new PersonalGoals(deps.db);
  const now = deps.now ?? (() => new Date());
  let gh: Cached<Awaited<ReturnType<typeof githubActivity>>> | null = null;
  let agenda: Cached<{ days: Map<string, number>; status: SourceStatus }> | null = null;

  async function github(from: string) {
    if (gh && gh.key <= from && Date.now() - gh.at < 15 * 60_000) return gh.value;
    const value = await githubActivity(from, deps.gh);
    // Une erreur n'est gardée qu'une minute : un réseau revenu se voit vite.
    gh = { key: from, at: value.status.ok ? Date.now() : Date.now() - 14 * 60_000, value };
    return value;
  }

  async function calendar(from: string, to: string) {
    if (!deps.googleConnected()) return { days: new Map<string, number>(), status: { ok: false, detail: "Google n'est pas connecté" } };
    const key = `${from}|${to}`;
    if (agenda && agenda.key === key && Date.now() - agenda.at < 10 * 60_000) return agenda.value;
    try {
      const start = new Date(`${dayBounds(from).start.replace(" ", "T")}Z`);
      const end = new Date(`${dayBounds(to).end.replace(" ", "T")}Z`);
      const value = { days: agendaHours(await deps.events(start, end)), status: { ok: true, detail: null } };
      agenda = { key, at: Date.now(), value };
      return value;
    } catch (err) {
      return { days: new Map<string, number>(), status: { ok: false, detail: `Agenda illisible : ${err instanceof Error ? err.message.split("\n")[0].slice(0, 120) : String(err)}` } };
    }
  }

  async function report(range: Range) {
    const today = parisParts(now()).date;
    const from = addDays(today, -(range - 1));
    const prevFrom = addDays(from, -range);
    const readFrom = addDays(today, -(Math.max(range * 2, LOOKBACK_MIN) - 1));
    const [git, cal] = await Promise.all([github(readFrom), calendar(prevFrom, today)]);
    const vault = vaultActivity(deps.vault(), readFrom, today);
    const all = mergeDays(readFrom, today, clarkActivity(deps.db, readFrom, today), { commits: git.days, notes: vault.days, agenda: cal.days });
    const total = (a: string, b: string) =>
      Object.fromEntries(METRIC_KEYS.map((m) => [m, Math.round(all.filter((r) => r.day >= a && r.day <= b).reduce((n, r) => n + r[m], 0) * 10) / 10])) as Record<Metric, number>;
    const sources: Sources = { clark: { ok: true, detail: null }, github: git.status, obsidian: vault.status, agenda: cal.status };
    return {
      today,
      range,
      from,
      rows: all.filter((r) => r.day >= from),
      totals: total(from, today),
      previous: total(prevFrom, addDays(from, -1)),
      sources,
      githubTruncated: git.truncated,
      metrics: METRICS,
      goals: goals.list().map((g) => ({ ...g, progress: g.kind === "chiffre" ? goalProgress(g, all, today) : null })),
    };
  }

  return { report, goals };
}
export type Dashboard = ReturnType<typeof createDashboard>;
