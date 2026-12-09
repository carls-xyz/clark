import type { DatabaseSync } from "node:sqlite";

/**
 * Agents créés par l'utilisateur (« Veille Shopify », « Correcteur de CV »…), à côté de l'équipe fixe.
 * Chacun a un nom, une spécialité, une mission et des consignes précises. On peut lui parler
 * directement, et Clark peut lui confier une mission (outil delegate).
 *
 * Droits, fixés ici par le code, jamais par le modèle : en lecture seule par défaut. Si l'utilisateur
 * le permet (« peut écrire »), l'agent écrit, mais CHAQUE écriture (fichier, note, commande) passe par
 * son accord (accès « ask »), et il tourne sur le moteur Claude, qui sait demander cet accord.
 */
export type CustomAgent = {
  id: number;
  role: string;
  name: string;
  specialty: string;
  mission: string;
  instructions: string;
  /** 1 : peut écrire, avec l'accord de l'utilisateur à chaque écriture. */
  can_write: number;
  created_at: string;
};

/** Le droit d'un agent perso : lecture seule, ou écriture avec accord à chaque fois. */
export const customAccess = (a: Pick<CustomAgent, "can_write">): "read" | "ask" => (a.can_write ? "ask" : "read");

/** Préfixe des rôles perso : jamais confondu avec un rôle de l'équipe ni un libellé de tâche (chat, dev:…). */
export const CUSTOM_PREFIX = "perso-";
export const isCustomRole = (role: unknown): role is string => typeof role === "string" && role.startsWith(CUSTOM_PREFIX);

type AgentInput = { name?: unknown; specialty?: unknown; mission?: unknown; instructions?: unknown; canWrite?: unknown };

const LIMITS = { name: 40, specialty: 40, mission: 300, instructions: 4000 };
export const MAX_CUSTOM_AGENTS = 20;

/** Le registre en mémoire, relu à chaque changement : les prompts et l'interface le consultent sans base. */
let registry: CustomAgent[] = [];
export const customAgents = (): CustomAgent[] => registry;
export const customAgent = (role: unknown): CustomAgent | null => (isCustomRole(role) ? (registry.find((a) => a.role === role) ?? null) : null);

const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\r/g, "").trim().slice(0, max) : "");

export function slugify(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return `${CUSTOM_PREFIX}${base || "agent"}`;
}

export class CustomAgents {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS custom_agents (
      id           INTEGER PRIMARY KEY,
      role         TEXT NOT NULL UNIQUE,
      name         TEXT NOT NULL,
      specialty    TEXT NOT NULL,
      mission      TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    if (!(db.prepare("PRAGMA table_info(custom_agents)").all() as { name: string }[]).some((c) => c.name === "can_write")) db.exec("ALTER TABLE custom_agents ADD COLUMN can_write INTEGER NOT NULL DEFAULT 0");
    this.reload();
  }

  reload(): CustomAgent[] {
    registry = this.db.prepare("SELECT id, role, name, specialty, mission, instructions, can_write, created_at FROM custom_agents ORDER BY id").all() as CustomAgent[];
    return registry;
  }

  list(): CustomAgent[] {
    return this.reload();
  }

  private check(input: AgentInput, except?: number): { error: string } | { name: string; specialty: string; mission: string; instructions: string; canWrite: number } {
    const name = clean(input.name, LIMITS.name);
    const specialty = clean(input.specialty, LIMITS.specialty);
    const mission = clean(input.mission, LIMITS.mission);
    const instructions = clean(input.instructions, LIMITS.instructions);
    if (name.length < 2) return { error: "Donne un nom à l'agent (2 caractères au moins)." };
    if (!specialty) return { error: "Indique sa spécialité, en quelques mots (par exemple « Veille e-commerce »)." };
    if (mission.length < 10) return { error: "Décris sa mission en une phrase : ce qu'il fait pour toi." };
    const clash = (this.db.prepare("SELECT id FROM custom_agents WHERE lower(name) = lower(?)").get(name) as { id: number } | undefined)?.id;
    if (clash !== undefined && clash !== except) return { error: `Un agent s'appelle déjà « ${name} ».` };
    if (["clark", "mousse", "braise", "guimauve", "lilas", "boulon"].includes(name.toLowerCase())) return { error: `« ${name} » est déjà le nom d'un agent de l'équipe.` };
    return { name, specialty, mission, instructions, canWrite: input.canWrite === true ? 1 : 0 };
  }

  add(input: AgentInput): CustomAgent | { error: string } {
    if (this.list().length >= MAX_CUSTOM_AGENTS) return { error: `${MAX_CUSTOM_AGENTS} agents perso au plus : supprimes-en un d'abord.` };
    const v = this.check(input);
    if ("error" in v) return v;
    let role = slugify(v.name);
    for (let i = 2; this.db.prepare("SELECT 1 FROM custom_agents WHERE role = ?").get(role); i++) role = `${slugify(v.name)}-${i}`;
    const r = this.db.prepare("INSERT INTO custom_agents (role, name, specialty, mission, instructions, can_write) VALUES (?, ?, ?, ?, ?, ?)").run(role, v.name, v.specialty, v.mission, v.instructions, v.canWrite);
    this.reload();
    return registry.find((a) => a.id === Number(r.lastInsertRowid))!;
  }

  /** Modifier un agent : son rôle (son adresse, ses conversations) ne change pas. */
  update(id: number, input: AgentInput): CustomAgent | { error: string } {
    if (!this.db.prepare("SELECT 1 FROM custom_agents WHERE id = ?").get(id)) return { error: "Agent introuvable" };
    const v = this.check(input, id);
    if ("error" in v) return v;
    this.db.prepare("UPDATE custom_agents SET name = ?, specialty = ?, mission = ?, instructions = ?, can_write = ? WHERE id = ?").run(v.name, v.specialty, v.mission, v.instructions, v.canWrite, id);
    this.reload();
    return registry.find((a) => a.id === id)!;
  }

  /** Supprimer un agent : ses conversations restent (relisibles), on ne peut plus lui écrire. */
  remove(id: number): boolean {
    const ok = this.db.prepare("DELETE FROM custom_agents WHERE id = ?").run(id).changes > 0;
    this.reload();
    return ok;
  }
}

/** Ce que l'agent reçoit pour se situer : qui il est, ce qu'il fait, comment, et ses droits. */
export function customIdentity(a: CustomAgent): string {
  return `Tu es ${a.name}, un agent créé par l'utilisateur dans l'équipe de Clark (${a.specialty}). Ta mission : ${a.mission}${a.instructions ? `\n\nTes consignes, écrites par l'utilisateur :\n${a.instructions}` : ""}

${
    a.can_write
      ? "Tu peux écrire (fichiers de ton dossier, notes, commandes), mais chaque écriture attend l'accord de l'utilisateur : un bouton s'affiche, et il peut refuser. Annonce en une phrase ce que tu vas écrire avant de le faire, écris le moins possible, et n'envoie rien vers l'extérieur."
      : "Tu lis seulement : tu ne modifies aucun fichier et tu n'envoies rien (le code te l'interdit de toute façon). Si la demande demande d'écrire ou d'agir, dis-le et propose de passer par Clark."
  }`;
}
