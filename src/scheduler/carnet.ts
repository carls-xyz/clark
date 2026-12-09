import type { DatabaseSync } from "node:sqlite";
import type { Hub } from "../core/hub.ts";
import { readProjectBlock, updateProjectBlock } from "../obsidian/project-block.ts";
import { vaultPath } from "../obsidian/vault.ts";
import { localParts } from "./automations.ts";
import { userTimeZone } from "../core/timezone.ts";

/**
 * Carnet d'évaluation des routines (benchmark sur quelques jours) : une note du coffre où l'utilisateur juge
 * chaque passage. Clark n'y remplit que ce qu'il sait établir lui-même, dans des blocs à lui
 * (« <!-- clark:j1-agenda:debut --> »…) : l'heure observée du déclenchement, la tâche et son état,
 * où retrouver le résultat, un extrait, et les accords demandés. Sans IA, toutes les 10 minutes.
 * Aucun passage enregistré pour un jour écoulé : « déclenchement non observé ». Le reste de la note
 * (le jugement, les reprises, les minutes) est à l'utilisateur, et n'est jamais touché.
 */

export type CarnetRoutine = { automationId: number; key: string; time: string; result: string };
export type CarnetConfig = { note: string; days: string[]; routines: CarnetRoutine[] };

const KEY = "carnet";

const ensure = (db: DatabaseSync) => db.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))");

export function carnetConfig(db: DatabaseSync): CarnetConfig | null {
  ensure(db);
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(KEY) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as CarnetConfig) : null;
}

export function setCarnetConfig(db: DatabaseSync, cfg: CarnetConfig | null) {
  ensure(db);
  if (cfg === null) db.prepare("DELETE FROM app_settings WHERE key = ?").run(KEY);
  else db.prepare("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, JSON.stringify(cfg));
}

/** Vérifie un carnet envoyé par l'interface : une note de Clark/, des jours AAAA-MM-JJ, des routines existantes. */
export function validCarnet(raw: unknown, automationIds: number[]): CarnetConfig | string {
  const c = raw as Partial<CarnetConfig> | null;
  if (!c || typeof c.note !== "string" || !c.note.startsWith("Clark/") || !c.note.endsWith(".md")) return "Note attendue dans Clark/, en .md.";
  if (!Array.isArray(c.days) || !c.days.length || c.days.length > 31 || !c.days.every((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))) return "Jours attendus au format AAAA-MM-JJ (31 au plus).";
  if (!Array.isArray(c.routines) || !c.routines.length) return "Au moins une routine.";
  for (const r of c.routines) {
    if (!automationIds.includes(Number(r?.automationId))) return `Automatisation inconnue : ${r?.automationId}.`;
    if (typeof r.key !== "string" || !/^[a-z][a-z0-9-]{1,20}$/.test(r.key)) return "Clé de routine : minuscules, chiffres et tirets.";
    if (typeof r.time !== "string" || !/^\d{2}:\d{2}$/.test(r.time)) return "Heure attendue HH:MM.";
    if (typeof r.result !== "string" || r.result.length > 300) return "Où retrouver le résultat : 300 caractères au plus.";
  }
  return { note: c.note, days: c.days, routines: c.routines.map((r) => ({ automationId: Number(r.automationId), key: r.key, time: r.time, result: r.result })) };
}

/** « 2026-12-09 21:30:12 » (UTC, base) → « 21:30 » heure locale. */
const parisTime = (utc: string) => {
  const p = localParts(new Date(`${utc.replace(" ", "T")}Z`));
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};
const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: userTimeZone() });
const STATUS: Record<string, string> = { done: "terminée", failed: "en échec", running: "en cours", queued: "en attente", abandoned: "abandonnée", stopped: "arrêtée" };

/** Le contenu du bloc d'un jour et d'une routine, à cet instant. */
export function carnetBlock(db: DatabaseSync, r: CarnetRoutine, day: string, now = new Date()): string {
  const runs = db
    .prepare("SELECT * FROM automation_runs WHERE automation_id = ? AND manual = 0 AND slot LIKE ? ORDER BY id")
    .all(r.automationId, `${day}T%`) as { id: number; status: string; phase: string | null; note: string | null; task_id: number | null; created_at: string }[];
  const today = localParts(now).date;
  const lines: string[] = [];
  if (!runs.length) {
    const [h, m] = r.time.split(":").map(Number);
    const p = localParts(now);
    const late = day < today || (day === today && p.hour * 60 + p.minute >= h * 60 + m + 60);
    lines.push(late ? "- Déclenchement non observé." : `- En attente : prévu à ${r.time}.`);
  }
  for (const run of runs) {
    const task = run.task_id ? (db.prepare("SELECT id, status, result, created_at FROM tasks WHERE id = ?").get(run.task_id) as { id: number; status: string; result: string | null; created_at: string } | undefined) : undefined;
    if (!task && run.phase === "waiting" && run.status === "started") {
      lines.push(`- Déclenchement observé à ${parisTime(run.created_at)}, en attente de la routine précédente (une à la fois).`);
      continue;
    }
    if (!task) {
      lines.push(`- Déclenchement observé à ${parisTime(run.created_at)}, ${run.status === "skipped" ? "sauté" : "sans tâche"}${run.note ? ` : ${run.note}` : ""}.`);
      continue;
    }
    lines.push(`- Déclenchement observé à ${parisTime(task.created_at)} (tâche #${task.id}, ${STATUS[task.status] ?? task.status}).`);
    lines.push(`- Où retrouver le résultat : ${r.result.replace("{jour}", longDay(day))}, tâche #${task.id}.`);
    const excerpt = task.result?.replace(/\s+/g, " ").trim();
    if (excerpt) lines.push(`- Extrait : « ${excerpt.length > 280 ? `${excerpt.slice(0, 280)}…` : excerpt} »`);
    const asks = db.prepare("SELECT status, answer, created_at, answered_at FROM questions WHERE task_id = ? ORDER BY id").all(task.id) as { status: string; answer: string | null; created_at: string; answered_at: string | null }[];
    for (const q of asks)
      lines.push(`- Accord demandé à ${parisTime(q.created_at)} : ${q.status === "answered" ? `« ${q.answer} » à ${parisTime(q.answered_at!)}` : q.status === "expired" ? "sans réponse" : "en attente de ta réponse"}.`);
  }
  lines.push(`- (Rempli par Clark, ${parisTime(now.toISOString().slice(0, 19).replace("T", " "))}.)`);
  return lines.join("\n");
}

/** Met à jour les blocs du carnet qui ont changé. Renvoie le nombre de blocs écrits. */
export function fillCarnet(db: DatabaseSync, root: string, cfg: CarnetConfig, now = new Date()): number {
  const today = localParts(now).date;
  let written = 0;
  cfg.days.forEach((day, i) => {
    if (day > today) return;
    for (const r of cfg.routines) {
      const block = `j${i + 1}-${r.key}`;
      const read = readProjectBlock(root, cfg.note, block);
      if ("error" in read) continue;
      const content = carnetBlock(db, r, day, now);
      // La ligne « Rempli par Clark » change à chaque passage : on ne réécrit que si le reste a changé.
      const strip = (t: string) => t.replace(/\n?- \(Rempli par Clark, [^)]*\)\.?/g, "").trim();
      if (strip(read.content) === strip(content)) continue;
      const res = updateProjectBlock(root, cfg.note, content, read.fingerprint, { block });
      if (res.status === "updated") written++;
    }
  });
  return written;
}

/** Toutes les 10 minutes, si un carnet est en cours. */
export function startCarnet(hub: Hub): () => void {
  const tick = () => {
    const cfg = carnetConfig(hub.deps.store.db);
    const root = vaultPath();
    if (!cfg || !root) return;
    try {
      const n = fillCarnet(hub.deps.store.db, root, cfg);
      if (n) console.log(`[clark] carnet d'évaluation : ${n} bloc(s) rempli(s)`);
    } catch (err) {
      console.warn("[clark] carnet d'évaluation :", err instanceof Error ? err.message : err);
    }
  };
  const timer = setInterval(tick, 10 * 60_000);
  timer.unref();
  const first = setTimeout(tick, 60_000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
