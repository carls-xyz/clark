import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Hub } from "../core/hub.ts";
import { googleStatus } from "../google/auth.ts";
import { listEvents } from "../google/calendar.ts";
import { searchMail } from "../google/gmail.ts";
import { localParts } from "./automations.ts";

/**
 * Porte du tour de veille, sans IA (idée des « script gates » de NanoClaw) : avant de réveiller le
 * modèle, Clark relève une empreinte de ce que le tour regarde (mails non lus des 3 derniers jours,
 * agenda des 3 prochains jours, souvenirs, propositions et décisions, idées gardées, date du jour).
 * Si le dernier tour n'avait rien trouvé (nothing_new) et que l'empreinte n'a pas bougé, le tour est
 * sauté : rien n'est consommé. Un tour part quand même au moins toutes les 6 h (iMessage et le
 * coffre ne sont pas dans l'empreinte), et « Faire un tour maintenant » passe toujours.
 */

/** Au-delà, un tour part même sans changement visible. */
export const GATE_MAX_SKIP_MS = 6 * 3_600_000;

export type GateSignals = { day: string; mails: string[]; events: string[]; memories: string; initiatives: string; ideas: string };

export function ensureGate(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS heartbeat_gate (
      id          INTEGER PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      task_id     INTEGER,
      skipped     INTEGER NOT NULL DEFAULT 0,
      at          INTEGER NOT NULL
    );
  `);
}

export const fingerprintOf = (s: GateSignals) => createHash("sha256").update(JSON.stringify(s)).digest("hex").slice(0, 32);

/** Les signaux du moment. Google absent ou en erreur : la liste reste vide (l'empreinte bouge si Google revient). */
export async function gateSignals(hub: Hub, now = new Date(), google = { status: googleStatus, mails: searchMail, events: listEvents }): Promise<GateSignals> {
  const db = hub.deps.store.db;
  const { store } = hub.deps;
  let mails: string[] = [];
  let events: string[] = [];
  if (google.status().connected) {
    try {
      mails = (await google.mails("is:unread newer_than:3d -category:promotions -category:social", 30)).map((m) => m.id);
    } catch {}
    try {
      events = (await google.events(now, new Date(now.getTime() + 3 * 86_400_000))).map((e) => `${e.title}@${e.start}`);
    } catch {}
  }
  const mem = db.prepare("SELECT count(*) AS n, max(id) AS last FROM memories WHERE archived = 0").get() as { n: number; last: number | null };
  return {
    day: localParts(now).date,
    mails: mails.sort(),
    events: events.sort(),
    memories: `${mem.n}:${mem.last ?? 0}`,
    initiatives: [...store.initiatives.pending(), ...store.initiatives.recentDecisions()].map((i) => `${i.id}:${i.status}`).join(","),
    ideas: store.ideas.byStatus("kept").map((i) => i.id).join(","),
  };
}

/** Faut-il sauter ce tour ? Oui si le dernier tour lancé n'a rien trouvé, avec la même empreinte, il y a moins de 6 h. */
export function shouldSkip(db: DatabaseSync, fingerprint: string, now = Date.now()): boolean {
  ensureGate(db);
  const last = db.prepare("SELECT fingerprint, task_id, at FROM heartbeat_gate WHERE task_id IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { fingerprint: string; task_id: number; at: number } | undefined;
  if (!last || last.fingerprint !== fingerprint || now - last.at >= GATE_MAX_SKIP_MS) return false;
  const task = db.prepare("SELECT status, outcome FROM tasks WHERE id = ?").get(last.task_id) as { status: string; outcome: string | null } | undefined;
  return task?.status === "done" && task.outcome === "quiet";
}

export function recordRun(db: DatabaseSync, fingerprint: string, taskId: number, now = Date.now()) {
  ensureGate(db);
  db.prepare("INSERT INTO heartbeat_gate (fingerprint, task_id, at) VALUES (?, ?, ?)").run(fingerprint, taskId, now);
}

export function recordSkip(db: DatabaseSync, fingerprint: string, now = Date.now()) {
  ensureGate(db);
  db.prepare("INSERT INTO heartbeat_gate (fingerprint, skipped, at) VALUES (?, 1, ?)").run(fingerprint, now);
  // On ne garde que l'historique récent.
  db.prepare("DELETE FROM heartbeat_gate WHERE at < ?").run(now - 7 * 86_400_000);
}

/** Le dernier tour sauté par la porte (ms), ou null : compte comme un tour pour l'intervalle. */
export function lastSkip(db: DatabaseSync): number | null {
  ensureGate(db);
  const r = db.prepare("SELECT max(at) AS at FROM heartbeat_gate WHERE skipped = 1").get() as { at: number | null };
  return r.at ?? null;
}
