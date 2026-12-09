import type { DatabaseSync } from "node:sqlite";
import type { Initiative } from "./initiatives.ts";
import type { Memory } from "../memory/store.ts";
import { OWNER_CHAT, type Hub } from "./hub.ts";
import { TEAM_LABEL } from "./team.ts";
import { controlGoal, createGoal } from "../scheduler/goals.ts";
import { localParts } from "../scheduler/automations.ts";

/**
 * Autonomie de Clark : ce qu'il peut décider seul, réglé par l'utilisateur type d'action par type
 * d'action (Réglages › Général › Autonomie). Par défaut, il demande.
 *
 * Quand il agit seul, il le note dans un journal (« j'ai fait X parce que Y »), le dit dans le
 * fil, et l'utilisateur peut annuler. Garde-fous fixes, quel que soit le réglage :
 *  - pas la nuit (22 h – 8 h), et pas plus de N décisions seul par jour ;
 *  - ces décisions-là n'envoient rien vers l'extérieur ; l'argent et les mots de passe restent interdits,
 *    une suppression définitive lui est toujours demandée (même avec Accords sur « tout seul ») ;
 *  - une correction de souvenir lui est toujours demandée.
 */
export type AutoKind = "veille" | "lancer" | "souvenir";

const SETTING: Record<AutoKind, [env: string, value: string]> = {
  veille: ["CLARK_AUTO_VEILLE", "agit"],
  lancer: ["CLARK_AUTO_LANCER", "seul"],
  souvenir: ["CLARK_AUTO_SOUVENIRS", "lui"],
};

export const isAutonomous = (kind: AutoKind) => process.env[SETTING[kind][0]]?.trim() === SETTING[kind][1];
export const QUIET_HOURS = { from: 22, to: 8 } as const;

const intEnv = (name: string, fallback: number) => {
  const v = process.env[name]?.trim();
  const n = Number(v);
  return v && Number.isInteger(n) ? n : fallback;
};
export const maxPerDay = () => intEnv("CLARK_AUTO_MAX", 10);
export const summaryHour = (): number | null => {
  const v = process.env.CLARK_AUTO_RESUME;
  if (v === undefined) return 21;
  return v.trim() === "" ? null : Number(v);
};

export type Decision = {
  id: number;
  kind: AutoKind;
  title: string;
  reason: string;
  /** Ce qui a été lancé ou retenu : « task », « goal » ou « memory », et son numéro. */
  ref_type: "task" | "goal" | "memory" | "memory-correction" | "memory-archive" | null;
  ref_id: number | null;
  status: "done" | "undone";
  undo_note: string | null;
  created_at: string;
  undone_at: string | null;
};

export class Decisions {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id         INTEGER PRIMARY KEY,
        kind       TEXT NOT NULL,
        title      TEXT NOT NULL,
        reason     TEXT NOT NULL,
        ref_type   TEXT,
        ref_id     INTEGER,
        status     TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','undone')),
        undo_note  TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        undone_at  TEXT
      );
      CREATE TABLE IF NOT EXISTS autonomy_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  add(d: { kind: AutoKind; title: string; reason: string; refType?: Decision["ref_type"]; refId?: number | null }): number {
    const r = this.db
      .prepare("INSERT INTO decisions (kind, title, reason, ref_type, ref_id) VALUES (?, ?, ?, ?, ?)")
      .run(d.kind, d.title.trim(), d.reason.trim(), d.refType ?? null, d.refId ?? null);
    return Number(r.lastInsertRowid);
  }

  setRef(id: number, refType: Decision["ref_type"], refId: number) {
    this.db.prepare("UPDATE decisions SET ref_type = ?, ref_id = ? WHERE id = ?").run(refType, refId, id);
  }

  get(id: number): Decision | undefined {
    return this.db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as Decision | undefined;
  }

  recent(limit = 30): Decision[] {
    return this.db.prepare("SELECT * FROM decisions ORDER BY id DESC LIMIT ?").all(limit) as Decision[];
  }

  /** Décisions prises depuis une date (UTC, format SQLite). */
  since(at: string): Decision[] {
    return this.db.prepare("SELECT * FROM decisions WHERE created_at >= ? ORDER BY id").all(at) as Decision[];
  }

  markUndone(id: number, note: string): boolean {
    return this.db.prepare("UPDATE decisions SET status = 'undone', undo_note = ?, undone_at = datetime('now') WHERE id = ? AND status = 'done'").run(note, id).changes > 0;
  }

  meta(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM autonomy_meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  setMeta(key: string, value: string) {
    this.db.prepare("INSERT INTO autonomy_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}

const byDb = new WeakMap<DatabaseSync, Decisions>();
export function decisionsOf(db: DatabaseSync): Decisions {
  let d = byDb.get(db);
  if (!d) byDb.set(db, (d = new Decisions(db)));
  return d;
}

/** Début du jour en heure locale, en UTC au format SQLite. */
export function localDayStart(now = new Date()): string {
  const p = localParts(now);
  const [y, m, d] = p.date.split("-").map(Number);
  // Décalage Paris/UTC à cet instant, arrondi au quart d'heure (tous les fuseaux en sont des multiples), appliqué
  // à minuit, heure locale. Arrondi à la minute, les secondes le faisaient glisser (« 23:01 » au lieu de « 23:00 ») :
  // la clé du jour changeait, et le résumé de 21 h partait deux fois.
  const QUARTER = 15 * 60_000;
  const offset = Math.round((Date.UTC(y, m - 1, d, p.hour, p.minute) - now.getTime()) / QUARTER) * QUARTER;
  const start = new Date(Date.UTC(y, m - 1, d) - offset);
  return start.toISOString().slice(0, 19).replace("T", " ");
}

/** Souvenirs retenus ou corrigés seul par jour : un plafond à part (une relecture en propose jusqu'à 8). */
export const MEMORY_MAX_PER_DAY = 30;
const MEMORY_REFS = new Set(["memory", "memory-correction"]);

/**
 * Clark peut-il décider seul maintenant ? Sinon, pourquoi (il redemande alors à l'utilisateur).
 * Les souvenirs ont leur propre plafond et ne comptent pas dans celui des autres décisions.
 */
export function canActAlone(decisions: Decisions, now = new Date(), kind: "decision" | "souvenir" = "decision"): { ok: true } | { ok: false; why: string } {
  const hour = localParts(now).hour;
  if (hour >= QUIET_HOURS.from || hour < QUIET_HOURS.to) return { ok: false, why: "la nuit, je te demande" };
  const day = decisions.since(localDayStart(now));
  const memory = (d: Decision) => d.kind === "souvenir" && MEMORY_REFS.has(d.ref_type ?? "");
  const today = day.filter((d) => (kind === "souvenir" ? memory(d) : d.kind !== "souvenir")).length;
  const max = kind === "souvenir" ? MEMORY_MAX_PER_DAY : maxPerDay();
  if (today >= max) return { ok: false, why: `j'ai déjà décidé seul ${today} fois aujourd'hui (plafond ${max})` };
  return { ok: true };
}

/**
 * Une correction sûre : sa source cite mot pour mot (entre guillemets, 12 caractères au moins) un message de
 * L'utilisateur des 14 derniers jours. Alors Clark peut la confirmer seul ; sinon elle reste à l'utilisateur.
 */
export function safeCorrection(db: DatabaseSync, m: Pick<Memory, "replaces_id" | "source">): boolean {
  if (m.replaces_id === null || !m.source) return false;
  const quotes = [...m.source.matchAll(/[«"“]\s*([^»"”]{12,400}?)\s*[»"”]/g)].map((q) => q[1].trim());
  return quotes.some((q) =>
    Boolean(db.prepare("SELECT 1 FROM messages WHERE role = 'user' AND created_at >= datetime('now', '-14 days') AND instr(lower(text), lower(?)) > 0 LIMIT 1").get(q)),
  );
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Une proposition acceptée (par l'utilisateur ou par Clark) : ce qu'elle lance. */
export function launchInitiative(hub: Hub, i: Initiative, onLaunched?: (ref: { type: "task" | "goal"; id: number }) => void) {
  const source = `initiative:${i.title}`;
  // La proposition garde ce qu'elle a lancé : c'est ce qui sera mesuré (critère de réussite, ton avis).
  const launched = (ref: { type: "task" | "goal"; id: number }) => {
    hub.deps.store.initiatives.linkExecution(i.id, ref);
    onLaunched?.(ref);
  };
  if (i.mode === "goal") {
    const id = createGoal(hub, i.action, undefined, "clark");
    launched({ type: "goal", id });
    return;
  }
  void hub.enqueue(OWNER_CHAT, i.action, i.mode === "team" ? TEAM_LABEL : "chat", source, { onCreated: (taskId) => launched({ type: "task", id: taskId }) });
}

/**
 * Branche l'autonomie sur Clark : les propositions et souvenirs que l'utilisateur lui a permis de
 * trancher seul le sont, dans les limites ; le reste suit le chemin habituel (accord de l'utilisateur).
 */
export function startAutonomy(hub: Hub, now: () => Date = () => new Date()): () => void {
  const { store } = hub.deps;
  const decisions = decisionsOf(store.db);

  hub.setAutonomy({
    launch: (i) => launchInitiative(hub, i),
    initiative: (i) => {
      const kind: AutoKind = i.mode === "chat" ? "veille" : "lancer";
      if (!isAutonomous(kind)) return false;
      const can = canActAlone(decisions, now());
      if (!can.ok) {
        void hub.post(OWNER_CHAT, `Je pourrais lancer « ${short(i.title, 100)} » seul, mais ${can.why} : je te le propose.`, "system");
        return false;
      }
      if (!store.initiatives.decide(i.id, "accepted", undefined, undefined, true)) return false;
      const id = decisions.add({ kind, title: i.title, reason: i.why });
      launchInitiative(hub, i, (ref) => decisions.setRef(id, ref.type, ref.id));
      const what = i.mode === "team" ? "J'ai lancé une équipe" : i.mode === "goal" ? "J'ai lancé un objectif" : "J'ai décidé seul";
      void hub.post(OWNER_CHAT, `${what} : « ${short(i.title, 120)} ». Pourquoi : ${short(i.why, 240)} Tu peux l'annuler dans À traiter.`, "system", "proposals");
      return true;
    },
    memory: (m) => {
      if (!isAutonomous("souvenir")) return false;
      // Une correction touche un fait déjà confirmé : seule une correction sûre (l'utilisateur cité mot pour mot) passe seule.
      const correction = m.replaces_id !== null;
      if (correction && !safeCorrection(store.db, m)) return false;
      if (!canActAlone(decisions, now(), "souvenir").ok) return false;
      const before = correction ? store.get(m.replaces_id!) : undefined;
      if (!store.confirm(m.id)) return false;
      if (correction) {
        decisions.add({ kind: "souvenir", title: short(`Corrigé : ${m.content}`, 200), reason: `Avant : ${short(before?.content ?? "", 160)} · Source : ${m.source ?? "inconnue"}`, refType: "memory-correction", refId: m.id });
        void hub.post(OWNER_CHAT, `J'ai corrigé un souvenir : « ${short(before?.content ?? "", 140)} » devient « ${short(m.content, 200)} ». Source : ${short(m.source ?? "", 160)}. Tu peux l'annuler dans À traiter.`, "system");
        return true;
      }
      decisions.add({ kind: "souvenir", title: short(m.content, 200), reason: `Source : ${m.source ?? "inconnue"}`, refType: "memory", refId: m.id });
      void hub.post(OWNER_CHAT, `J'ai retenu : « ${short(m.content, 200)} ». Source : ${short(m.source ?? "", 160)}. Tu peux l'annuler dans À traiter.`, "system");
      return true;
    },
  });

  // Propositions encore en attente (celles de Codex, dans un autre processus, et celles de la nuit ou d'au-delà
  // du plafond) : reprises dès que Clark peut de nouveau décider seul, au lieu d'attendre l'utilisateur pour toujours.
  const poll = setInterval(() => sweepProposals(hub, decisions, now()), 20_000);
  poll.unref();

  // Résumé du soir : ce que Clark a décidé seul aujourd'hui.
  const evening = setInterval(() => {
    const at = now();
    const hour = summaryHour();
    if (hour === null || localParts(at).hour !== hour) return;
    const day = localDayStart(at);
    if (decisions.meta("summary_day") === day) return;
    decisions.setMeta("summary_day", day);
    const list = decisions.since(day);
    if (!list.length) return;
    const lines = list.map((d) => `- ${d.status === "undone" ? "(annulé) " : ""}${d.title}`).join("\n");
    void hub.post(OWNER_CHAT, `Ce que j'ai décidé seul aujourd'hui (${list.length}) :\n${lines}\n\nTout est dans À traiter, avec de quoi annuler.`, "system", "proposals");
  }, 60_000);
  evening.unref();

  return () => {
    clearInterval(poll);
    clearInterval(evening);
  };
}

/** Les propositions en attente que Clark peut maintenant trancher seul (réglage « Clark confirme »). */
export function sweepProposals(hub: Hub, decisions: Decisions, at = new Date()): number {
  if (!isAutonomous("souvenir") || !canActAlone(decisions, at, "souvenir").ok) return 0;
  let done = 0;
  for (const p of hub.deps.store.proposals()) {
    if (p.source_task_id === null && !p.source) continue;
    if (hub.autoMemory(p as unknown as Memory)) done++;
    if (!canActAlone(decisions, at, "souvenir").ok) break;
  }
  if (done) hub.touch();
  return done;
}

/** Annuler une décision de Clark : arrêter ce qu'il a lancé, ou oublier ce qu'il a retenu. */
export function undoDecision(hub: Hub, id: number): { ok: true; note: string } | { ok: false; why: string } {
  const { store, journal } = hub.deps;
  const decisions = decisionsOf(store.db);
  const d = decisions.get(id);
  if (!d) return { ok: false, why: "Décision introuvable" };
  if (d.status === "undone") return { ok: false, why: "Déjà annulée" };
  let note: string;
  if (d.ref_type === "memory" && d.ref_id !== null) {
    if (!store.forget(d.ref_id)) return { ok: false, why: "Ce souvenir n'existe plus" };
    note = "souvenir oublié";
  } else if (d.ref_type === "memory-correction" && d.ref_id !== null) {
    // La correction s'en va, l'ancienne version revient en vigueur.
    const m = store.get(d.ref_id);
    if (!m) return { ok: false, why: "Ce souvenir n'existe plus" };
    store.forget(m.id);
    if (m.replaces_id !== null) store.restore(m.replaces_id);
    note = "correction annulée, l'ancienne version revient";
  } else if (d.ref_type === "memory-archive" && d.ref_id !== null) {
    if (!store.restore(d.ref_id)) return { ok: false, why: "Ce souvenir n'existe plus" };
    note = "souvenir remis en vigueur";
  } else if (d.ref_type === "goal" && d.ref_id !== null) {
    const r = controlGoal(hub, d.ref_id, "stop");
    if (r === "missing") return { ok: false, why: "Objectif introuvable" };
    note = r === "done" ? "objectif arrêté" : "objectif déjà terminé";
  } else if (d.ref_type === "task" && d.ref_id !== null) {
    const t = journal.get(d.ref_id);
    if (!t) return { ok: false, why: "Tâche introuvable" };
    if (!["queued", "running"].includes(t.status)) return { ok: false, why: "Trop tard : c'est déjà fait. Rien n'est parti à l'extérieur sans ton accord." };
    if (hub.stopTask(t.id) !== "stopped") return { ok: false, why: "Il démarre à l'instant : réessaie dans quelques secondes." };
    note = "arrêté en cours de route";
  } else return { ok: false, why: "Rien à annuler" };
  decisions.markUndone(id, note);
  // Une proposition lancée seule puis annulée par toi : comptée comme ratée dans le bilan.
  if (d.ref_type === "task" || d.ref_type === "goal") {
    const i = d.ref_id !== null ? store.initiatives.byExecution({ type: d.ref_type, id: d.ref_id }) : undefined;
    if (i) store.initiatives.setOutcome(i.id, "rate", `annulée par toi (${note})`);
  }
  void hub.post(OWNER_CHAT, `Annulé : « ${short(d.title, 120)} » (${note}).`, "system");
  hub.touch();
  return { ok: true, note };
}
