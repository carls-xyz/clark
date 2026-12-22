import { GrammyError, HttpError } from "grammy";
import type { DatabaseSync } from "node:sqlite";
import { notifyAllowed, type NotifyKind } from "../core/notify.ts";

/**
 * Messages Telegram en attente de réseau. Un envoi raté faute de connexion (Wi-Fi coupé, Mac qui se
 * réveille, panne de Telegram) est gardé dans la base et repart dès que ça revient, dans l'ordre : un
 * rappel ne se perd plus. Un message refusé par Telegram, lui, le serait encore : il n'est pas gardé.
 */
export type ParcelType = "message" | "alerte" | "accord" | "question" | "mail" | "proposition" | "video";
export type Parcel = {
  type: ParcelType;
  /** Ce dont parle le message (tâche, accord, question…), pour savoir s'il a encore un sens au moment de partir. */
  ref?: string | null;
  /** Genre de notification, revérifié à l'envoi (heures calmes) ; null : part toujours. */
  notify?: NotifyKind | null;
  text: string;
  /** Boutons du message (reply_markup). */
  markup?: unknown;
  /** Au-delà (ms), le message n'a plus d'intérêt. */
  expiresAt?: number;
};
export type Queued = { id: number; type: ParcelType; ref: string | null; notify: NotifyKind | null; text: string; markup: string | null; created_at: number; expires_at: number };

/** Passé ce délai, un message en attente est abandonné : il reste lisible dans l'interface. */
export const QUEUE_MAX_MS = 24 * 3600_000;
/** Un message remis plus tard que ça dit de quand il date. */
const LATE_MS = 10 * 60_000;

/** Pas de réseau, ou Telegram débordé ou en panne : réessayer a un sens. */
export function isPassing(err: unknown): boolean {
  if (err instanceof HttpError) return true;
  return err instanceof GrammyError && (err.error_code === 429 || err.error_code >= 500);
}

export function lateNote(createdAt: number, now: number): string {
  if (now - createdAt < LATE_MS) return "";
  const at = new Date(createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return `(Message de ${at}, retardé par une coupure de réseau.)\n\n`;
}

export function createTelegramQueue(
  db: DatabaseSync,
  opts: {
    /** Envoie pour de bon ; lève si ça rate. */
    emit: (p: Omit<Queued, "id">) => Promise<void>;
    /** Le message a-t-il encore un sens (accord toujours attendu, question toujours ouverte…) ? */
    wanted: (p: Queued) => boolean;
    now?: () => number;
  },
) {
  const now = opts.now ?? Date.now;
  db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_queue (
      id         INTEGER PRIMARY KEY,
      type       TEXT NOT NULL,
      ref        TEXT,
      notify     TEXT,
      text       TEXT NOT NULL,
      markup     TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `);
  const insert = db.prepare("INSERT INTO telegram_queue (type, ref, notify, text, markup, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const all = db.prepare("SELECT * FROM telegram_queue ORDER BY id");
  const drop = db.prepare("DELETE FROM telegram_queue WHERE id = ?");
  const still = db.prepare("SELECT 1 FROM telegram_queue WHERE id = ?");
  const same = db.prepare("SELECT 1 FROM telegram_queue WHERE type = ? AND ref = ?");
  const list = () => all.all() as Queued[];

  const row = (p: Parcel): Omit<Queued, "id"> => {
    const at = now();
    return {
      type: p.type,
      ref: p.ref ?? null,
      notify: p.notify ?? null,
      text: p.text,
      markup: p.markup ? JSON.stringify(p.markup) : null,
      created_at: at,
      expires_at: Math.min(p.expiresAt ?? Infinity, at + QUEUE_MAX_MS),
    };
  };
  const keep = (p: Omit<Queued, "id">) => {
    // La même alerte, redemandée à un redémarrage, n'attend qu'une fois.
    if (p.ref !== null && p.type !== "message" && same.get(p.type, p.ref)) return null;
    return Number(insert.run(p.type, p.ref, p.notify, p.text, p.markup, p.created_at, p.expires_at).lastInsertRowid);
  };

  let flushing: Promise<void> | null = null;
  const stale = (p: Queued) => p.expires_at <= now() || !opts.wanted(p);
  const allowed = (p: Queued) => p.notify === null || notifyAllowed("telegram", p.notify, undefined, new Date(now()));
  const run = async () => {
    await null; // « flushing » est posé avant le premier tour
    try {
      // Relue à chaque tour : ce qui arrive pendant l'envoi part à sa suite.
      while (db.isOpen) {
        const next = list().find((p) => stale(p) || allowed(p));
        if (!next) return;
        if (!stale(next)) {
          try {
            await opts.emit(next);
          } catch (err) {
            if (isPassing(err)) return; // toujours pas de réseau : au prochain passage
            console.error("[clark] message Telegram en attente refusé, abandonné :", err);
          }
        }
        if (db.isOpen) drop.run(next.id);
      }
    } finally {
      flushing = null;
    }
  };
  /** Tente d'envoyer ce qui attend. Un seul passage à la fois, pour garder l'ordre. */
  const flush = (): Promise<void> => (flushing ??= run());

  /** Envoie, ou garde pour plus tard si le réseau manque. true : c'est parti. Lève si Telegram refuse. */
  const push = async (parcel: Parcel): Promise<boolean> => {
    const p = row(parcel);
    if (list().length) {
      // Des messages attendent déjà : celui-ci passe derrière eux.
      const id = keep(p);
      await flush();
      return db.isOpen && id !== null && !still.get(id);
    }
    try {
      await opts.emit(p);
      return true;
    } catch (err) {
      if (!isPassing(err) || !db.isOpen) throw err;
      keep(p);
      console.warn(`[clark] Telegram injoignable : message gardé, il partira au retour du réseau (${err instanceof Error ? err.message : err})`);
      return false;
    }
  };

  const timer = setInterval(() => {
    if (!db.isOpen) return clearInterval(timer);
    void flush().catch((err) => console.error("[clark] file Telegram :", err));
  }, 30_000);
  timer.unref();

  return { push, flush, waiting: () => list().length };
}
