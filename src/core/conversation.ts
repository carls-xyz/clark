import { extractSuggestions } from "./suggestions.ts";
import type { DatabaseSync } from "node:sqlite";
import { userTimeZone } from "./timezone.ts";

/** Clark n'a qu'un interlocuteur : l'utilisateur. Une seule conversation, quel que soit le canal. */
export const OWNER_CHAT = 1;

/**
 * Fil de la conversation, tel que l'utilisateur le voit : ses messages, les réponses
 * de Clark et les notes du système (reprise, validation…). Il est durable, pour
 * que l'interface web retrouve l'historique après un rechargement ou un redémarrage.
 * Ce n'est pas la mémoire de l'agent : celle-ci vit dans la session du SDK et les souvenirs.
 */
export type Role = "user" | "clark" | "system";

export type Message = {
  id: number;
  chat_id: number;
  role: Role;
  text: string;
  task_id: number | null;
  /** Canal d'origine d'un message de l'utilisateur : "web", "telegram" ou "clark" (brief). */
  source: string | null;
  /** Genre de notification (reply, approval, dev, pr, stalled, proposals, system) : décide où elle part. */
  kind: string | null;
  /** Agent qui a écrit (conversation « Toute l'équipe ») ; null : l'agent de la conversation. */
  agent?: string | null;
  /** Réponses proposées sous un message de Clark (JSON, voir suggestions.ts) ; null : aucune. */
  suggestions?: string | null;
  created_at: string;
};

/** Note posée quand l'utilisateur ouvre une nouvelle conversation (aussi envoyée sur Telegram). */
export const NEW_CONVERSATION_NOTE = "Nouvelle conversation. Ma mémoire longue reste intacte.";
/** Une seule conversation avec Clark : après une longue pause, il repart d'un contexte neuf, dans le même fil. */
export const FRESH_CONTEXT_NOTE = "Contexte neuf après une pause. Ma mémoire longue et cette conversation restent intactes.";

/** Un message de l'utilisateur ou d'un agent dans la conversation c (les notes du système ne comptent pas). */
const HAS_CONTENT = "EXISTS (SELECT 1 FROM messages hc WHERE hc.conversation_id = c.id AND hc.role != 'system')";

/** Titre d'une conversation sans message de l'utilisateur : sa date. */
/** Un nom de dossier propre : espaces réduits, 60 caractères au plus. Vide : null. */
const folderName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 60) || null;

function untitled(createdAt: string): string {
  const d = new Date(`${createdAt.replace(" ", "T")}Z`);
  return `Conversation du ${d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: userTimeZone() })}`;
}

export type ConversationRow = { id: number; chat_id: number; title: string | null; session_id: string | null; agent: string | null; seen_id: number; pinned: number; created_at: string; updated_at: string; folder: string | null; goal: string | null; engine: string | null; model: string | null };
export type ConversationSummary = { id: number; title: string; agent: string | null; at: string; created_at: string; preview: string | null; preview_role: string | null; unread: number; pinned: number; folder: string | null; branch_of: number | null; goal: string | null; engine: string | null; model: string | null };
/** Ce que l'utilisateur fixe en ouvrant une conversation (fenêtre « Nouvelle conversation ») : tout est facultatif. */
export type ConversationSetup = { title?: string | null; folder?: string | null; goal?: string | null; engine?: string | null; model?: string | null };
/** Le message d'où part une sous-conversation, et la conversation qui le contient. */
export type BranchSource = { conversationId: number; title: string; messageId: number; role: string; text: string };

export class Conversation {
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(m: Message) => void>();

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id         INTEGER PRIMARY KEY,
        chat_id    INTEGER NOT NULL,
        role       TEXT NOT NULL CHECK (role IN ('user','clark','system')),
        text       TEXT NOT NULL,
        task_id    INTEGER,
        source     TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
    `);
    const cols = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "kind")) db.exec("ALTER TABLE messages ADD COLUMN kind TEXT");
    // Plusieurs conversations par canal : chacune garde ses messages et sa session de l'agent.
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id         INTEGER PRIMARY KEY,
        chat_id    INTEGER NOT NULL,
        title      TEXT,
        session_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS conversation_current (
        chat_id         INTEGER PRIMARY KEY,
        conversation_id INTEGER NOT NULL
      );
    `);
    // Colonne du titre automatique ajoutée tôt : le découpage des très vieilles bases (plus bas) écrit déjà des titres.
    const needsTitleAuto = !(db.prepare("PRAGMA table_info(conversations)").all() as { name: string }[]).some((c) => c.name === "title_auto");
    if (needsTitleAuto) db.exec("ALTER TABLE conversations ADD COLUMN title_auto INTEGER NOT NULL DEFAULT 0");
    // Quand la conversation ouverte l'a été : une conversation rouverte n'est pas « inactive depuis longtemps ».
    const curCols = db.prepare("PRAGMA table_info(conversation_current)").all() as { name: string }[];
    if (!curCols.some((c) => c.name === "opened_at")) db.exec("ALTER TABLE conversation_current ADD COLUMN opened_at TEXT");
    // L'agent qui a écrit ce message (conversation « Toute l'équipe » : chacun signe sa réponse).
    if (!cols.some((c) => c.name === "agent")) db.exec("ALTER TABLE messages ADD COLUMN agent TEXT");
    // Les réponses proposées par Clark sous son message (JSON) : gardées pour survivre à un rechargement.
    if (!cols.some((c) => c.name === "suggestions")) db.exec("ALTER TABLE messages ADD COLUMN suggestions TEXT");
    if (!cols.some((c) => c.name === "conversation_id")) {
      db.exec("ALTER TABLE messages ADD COLUMN conversation_id INTEGER");
      this.splitOldMessages();
    }
    db.exec("CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, id)");
    const convCols = db.prepare("PRAGMA table_info(conversations)").all() as { name: string }[];
    if (!convCols.some((c) => c.name === "folder")) db.exec("ALTER TABLE conversations ADD COLUMN folder TEXT");
    // Fixés à l'ouverture : l'objectif (donné à l'agent avec le premier message), et un moteur/modèle propre
    // à cette conversation (null : celui de Clark, qui suit le sélecteur).
    if (!convCols.some((c) => c.name === "goal")) db.exec("ALTER TABLE conversations ADD COLUMN goal TEXT");
    if (!convCols.some((c) => c.name === "engine")) db.exec("ALTER TABLE conversations ADD COLUMN engine TEXT");
    if (!convCols.some((c) => c.name === "model")) db.exec("ALTER TABLE conversations ADD COLUMN model TEXT");
    // Sous-conversation : le message d'où elle part (sa conversation se retrouve par lui).
    if (!convCols.some((c) => c.name === "branch_message_id")) db.exec("ALTER TABLE conversations ADD COLUMN branch_message_id INTEGER");
    // Dossiers créés par l'utilisateur : gardés même vides (une conversation y entre ensuite).
    db.exec("CREATE TABLE IF NOT EXISTS conversation_folders (chat_id INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (chat_id, name))");
    // L'agent à qui l'utilisateur parle (null : Clark), et le dernier message qu'il a vu (non-lus).
    if (!convCols.some((c) => c.name === "agent")) db.exec("ALTER TABLE conversations ADD COLUMN agent TEXT");
    // Épinglée par l'utilisateur : en tête de la liste, quoi qu'il arrive.
    if (!convCols.some((c) => c.name === "pinned")) db.exec("ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    // Titre automatique : 1 = tiré de ton premier message (à remplacer par un vrai titre), 2 = titre trouvé par Clark,
    // 0 = donné par toi (ne bouge plus).
    if (needsTitleAuto) {
      // Les titres existants qui sont le début du premier message : à retitrer à la prochaine réponse.
      db.exec(`UPDATE conversations SET title_auto = 1 WHERE title IS NOT NULL AND title = substr(trim(replace(replace(
        (SELECT m.text FROM messages m WHERE m.conversation_id = conversations.id AND m.role = 'user' ORDER BY m.id LIMIT 1), char(10), ' '), char(13), ' ')), 1, 80)`);
    }
    if (!convCols.some((c) => c.name === "seen_id")) {
      db.exec("ALTER TABLE conversations ADD COLUMN seen_id INTEGER NOT NULL DEFAULT 0");
      // Tout ce qui existait déjà est considéré comme lu.
      db.exec("UPDATE conversations SET seen_id = COALESCE((SELECT MAX(id) FROM messages m WHERE m.conversation_id = conversations.id), 0)");
    }
    // Titres trouvés par Clark restés en JSON brut ({"titre": "…"}, réponse de Codex) : remis en texte.
    for (const c of db.prepare("SELECT id, title FROM conversations WHERE title_auto = 2 AND title LIKE '{%'").all() as { id: number; title: string }[]) {
      const t = cleanTitle(c.title);
      if (t) db.prepare("UPDATE conversations SET title = ? WHERE id = ?").run(t, c.id);
    }
  }

  /**
   * Avant les conversations, « Nouvelle conversation » posait juste une note dans un fil unique :
   * ce fil est découpé à chaque note, chaque morceau devient une conversation.
   */
  private splitOldMessages() {
    const rows = this.db.prepare("SELECT id, chat_id, role, text, created_at FROM messages ORDER BY id").all() as Pick<Message, "id" | "chat_id" | "role" | "text" | "created_at">[];
    const current = new Map<number, number>();
    const setConv = this.db.prepare("UPDATE messages SET conversation_id = ? WHERE id = ?");
    this.db.exec("BEGIN");
    try {
      for (const r of rows) {
        let conv = current.get(r.chat_id);
        if (conv === undefined || (r.role === "system" && r.text === NEW_CONVERSATION_NOTE)) {
          conv = this.create(r.chat_id, r.created_at);
          current.set(r.chat_id, conv);
        }
        setConv.run(conv, r.id);
        this.touchConversation(conv, r.role, r.text, r.created_at);
      }
      for (const [chat, conv] of current) this.setCurrent(chat, conv);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private create(chatId: number, at?: string, agent: string | null = null): number {
    const r = at
      ? this.db.prepare("INSERT INTO conversations (chat_id, created_at, updated_at) VALUES (?, ?, ?)").run(chatId, at, at)
      : this.db.prepare("INSERT INTO conversations (chat_id, agent) VALUES (?, ?)").run(chatId, agent);
    return Number(r.lastInsertRowid);
  }

  private setCurrent(chatId: number, conversationId: number) {
    this.db
      .prepare(
        "INSERT INTO conversation_current (chat_id, conversation_id, opened_at) VALUES (?, ?, datetime('now')) ON CONFLICT(chat_id) DO UPDATE SET conversation_id = excluded.conversation_id, opened_at = excluded.opened_at",
      )
      .run(chatId, conversationId);
  }

  /**
   * Depuis combien d'heures la conversation ouverte est calme : son dernier message de toi ou
   * d'un agent, ou le moment où tu l'as ouverte s'il est plus récent. null : elle est vide.
   */
  idleHours(chatId: number, now = new Date()): number | null {
    const id = this.current(chatId);
    const used = this.db.prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND role != 'system' LIMIT 1").get(id);
    if (!used) return null;
    const row = this.db
      .prepare("SELECT max(c.updated_at, COALESCE(cc.opened_at, c.updated_at)) AS at FROM conversations c JOIN conversation_current cc ON cc.conversation_id = c.id WHERE c.id = ? AND cc.chat_id = ?")
      .get(id, chatId) as { at: string } | undefined;
    if (!row?.at) return null;
    return (now.getTime() - Date.parse(`${row.at.replace(" ", "T")}Z`)) / 3_600_000;
  }

  /** Titre trouvé par Clark : seulement à la place d'un titre automatique (jamais d'un titre que tu as donné). */
  setAutoTitle(id: number, title: string): boolean {
    const t = title.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!t) return false;
    return this.db.prepare("UPDATE conversations SET title = ?, title_auto = 2 WHERE id = ? AND title_auto = 1").run(t, id).changes > 0;
  }

  /** La conversation attend-elle un vrai titre (le sien est le début de ton premier message) ? */
  wantsTitle(id: number): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM conversations WHERE id = ? AND title_auto = 1").get(id));
  }

  /**
   * Un message de l'utilisateur ou d'un agent date la conversation (la liste se trie sur la dernière
   * activité) ; le premier message de l'utilisateur lui donne son titre. Les notes du système ne comptent pas.
   */
  private touchConversation(id: number, role: Role, text: string, at?: string) {
    if (role === "system") return;
    const title = role === "user" ? text.replace(/\s+/g, " ").trim().slice(0, 80) || null : null;
    this.db
      .prepare("UPDATE conversations SET updated_at = COALESCE(?, datetime('now')), title_auto = CASE WHEN title IS NULL AND ? IS NOT NULL THEN 1 ELSE title_auto END, title = COALESCE(title, ?) WHERE id = ?")
      .run(at ?? null, title, title, id);
  }

  /** La conversation ouverte sur ce canal (créée au besoin). */
  current(chatId: number): number {
    const row = this.db.prepare("SELECT conversation_id FROM conversation_current WHERE chat_id = ?").get(chatId) as { conversation_id: number } | undefined;
    if (row) return row.conversation_id;
    const id = this.create(chatId);
    this.setCurrent(chatId, id);
    return id;
  }

  conversation(id: number): ConversationRow | undefined {
    return this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as ConversationRow | undefined;
  }

  /**
   * Une conversation neuve devient l'ouverte. Celle d'avant resert seulement si elle est vraiment vide :
   * aucun message (ni de l'utilisateur, ni de Clark : un brief ou une alerte en font une vraie conversation),
   * rien de fixé à l'ouverture, et le même agent.
   */
  startNew(chatId: number, agent: string | null = null, setup: ConversationSetup = {}): number {
    const cur = this.current(chatId);
    const c = this.conversation(cur);
    const used = this.db.prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND role != 'system' LIMIT 1").get(cur);
    const blank = !used && c && c.title === null && c.goal === null && c.folder === null && c.engine === null;
    const id = blank && (c.agent ?? null) === agent ? cur : this.create(chatId, undefined, agent);
    if (id !== cur) this.setCurrent(chatId, id);
    this.applySetup(id, setup);
    return id;
  }

  /** Titre (donné par l'utilisateur : il ne bouge plus), dossier, objectif, moteur et modèle de la conversation. */
  private applySetup(id: number, setup: ConversationSetup) {
    const title = setup.title?.replace(/\s+/g, " ").trim().slice(0, 80) || null;
    if (title) this.db.prepare("UPDATE conversations SET title = ?, title_auto = 0 WHERE id = ?").run(title, id);
    if (setup.folder?.trim()) this.setFolder(id, setup.folder);
    const goal = setup.goal?.trim().slice(0, 2000) || null;
    if (goal) this.db.prepare("UPDATE conversations SET goal = ? WHERE id = ?").run(goal, id);
    if (setup.engine) this.db.prepare("UPDATE conversations SET engine = ?, model = ? WHERE id = ?").run(setup.engine, setup.model?.trim() || null, id);
  }

  /** La conversation la plus récente avec cet agent (null : Clark) : d'abord une où il s'est passé quelque chose. */
  latestWith(chatId: number, agent: string | null): number | null {
    const row = this.db
      .prepare(`SELECT c.id FROM conversations c WHERE c.chat_id = ? AND c.agent IS ?
        ORDER BY (c.title IS NULL AND NOT ${HAS_CONTENT}), c.updated_at DESC, c.id DESC LIMIT 1`)
      .get(chatId, agent) as { id: number } | undefined;
    return row?.id ?? null;
  }

  /** Une conversation qui a du contenu (un message de l'utilisateur ou d'un agent) : on peut la lister, la rouvrir. */
  hasContent(id: number): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM conversations c WHERE c.id = ? AND (c.title IS NOT NULL OR ${HAS_CONTENT})`).get(id));
  }

  /**
   * La conversation d'une tâche : celle de son premier message sur ce canal, sinon celle de la
   * tâche qui l'a lancée (avis d'un membre du groupe, mission confiée par Clark…). Une note posée
   * ailleurs (alerte sur le fil de l'utilisateur pour une tâche du tour de veille) ne l'attire pas.
   */
  conversationForTask(taskId: number, chatId: number): number | null {
    const own = this.db
      .prepare("SELECT conversation_id FROM messages WHERE task_id = ? AND chat_id = ? AND conversation_id IS NOT NULL ORDER BY id LIMIT 1")
      .get(taskId, chatId) as { conversation_id: number } | undefined;
    if (own) return own.conversation_id;
    if (!this.hasTasks()) return null;
    const seen = new Set<number>([taskId]);
    let id: number | null = taskId;
    while (id !== null) {
      const row = this.db.prepare("SELECT parent_id FROM tasks WHERE id = ?").get(id) as { parent_id: number | null } | undefined;
      id = row?.parent_id ?? null;
      if (id === null || seen.has(id)) return null;
      seen.add(id);
      const up = this.db
        .prepare("SELECT conversation_id FROM messages WHERE task_id = ? AND chat_id = ? AND conversation_id IS NOT NULL ORDER BY id LIMIT 1")
        .get(id, chatId) as { conversation_id: number } | undefined;
      if (up) return up.conversation_id;
    }
    return null;
  }

  private tasksTable: boolean | null = null;
  private hasTasks(): boolean {
    if (!this.tasksTable) this.tasksTable = Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get());
    return this.tasksTable;
  }

  /** La conversation où une tâche a été demandée (null : pas encore de message). */
  conversationOfTask(taskId: number): number | null {
    const row = this.db.prepare("SELECT conversation_id FROM messages WHERE task_id = ? AND conversation_id IS NOT NULL ORDER BY id LIMIT 1").get(taskId) as { conversation_id: number } | undefined;
    return row?.conversation_id ?? null;
  }

  /** L'utilisateur a vu la conversation jusqu'à son dernier message. */
  markSeen(id: number) {
    this.db.prepare("UPDATE conversations SET seen_id = COALESCE((SELECT MAX(id) FROM messages WHERE conversation_id = ?), seen_id) WHERE id = ?").run(id, id);
  }

  /** Rouvre une conversation passée de ce canal. */
  switchTo(chatId: number, id: number): boolean {
    const c = this.conversation(id);
    if (!c || c.chat_id !== chatId) return false;
    this.setCurrent(chatId, id);
    return true;
  }

  /** La session de l'agent gardée avec la conversation, pour la reprendre plus tard. */
  saveSession(id: number, sessionId: string | null) {
    this.db.prepare("UPDATE conversations SET session_id = ? WHERE id = ?").run(sessionId, id);
  }

  /** Les conversations où il s'est passé quelque chose, la plus récemment active d'abord. */
  list(chatId: number, limit = 50): ConversationSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.title, c.agent, c.pinned, c.folder, c.goal, c.engine, c.model, c.updated_at AS at, c.created_at,
           (SELECT bm.conversation_id FROM messages bm WHERE bm.id = c.branch_message_id) AS branch_of,
           (SELECT m.text FROM messages m WHERE m.conversation_id = c.id AND m.role != 'system' ORDER BY m.id DESC LIMIT 1) AS preview,
           (SELECT m.role FROM messages m WHERE m.conversation_id = c.id AND m.role != 'system' ORDER BY m.id DESC LIMIT 1) AS preview_role,
           (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'clark' AND m.id > c.seen_id) AS unread
         FROM conversations c
         WHERE c.chat_id = ? AND (c.title IS NOT NULL OR c.goal IS NOT NULL OR c.engine IS NOT NULL OR c.folder IS NOT NULL OR c.branch_message_id IS NOT NULL OR ${HAS_CONTENT})
         ORDER BY c.updated_at DESC, c.id DESC LIMIT ?`,
      )
      .all(chatId, limit) as ConversationSummary[];
    // Sans message de l'utilisateur (que des réponses, des rappels) : un titre quand même.
    return rows.map((r) => ({ ...r, title: r.title ?? untitled(r.created_at) }));
  }

  /** L'utilisateur renomme une conversation (le titre ne bouge plus ensuite). */
  rename(id: number, title: string): boolean {
    const t = title.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!t) return false;
    return this.db.prepare("UPDATE conversations SET title = ?, title_auto = 0 WHERE id = ?").run(t, id).changes > 0;
  }

  setPinned(id: number, pinned: boolean): boolean {
    return this.db.prepare("UPDATE conversations SET pinned = ? WHERE id = ?").run(pinned ? 1 : 0, id).changes > 0;
  }

  /**
   * Ouvre une sous-conversation à partir d'un message (de l'utilisateur ou d'un agent) d'une conversation
   * de ce canal : une conversation neuve, avec le même agent, qui se souvient du message d'origine.
   */
  branchFrom(chatId: number, messageId: number): number | null {
    const m = this.db.prepare("SELECT m.conversation_id AS conv FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ? AND m.chat_id = ? AND c.chat_id = ? AND m.role != 'system'").get(messageId, chatId, chatId) as { conv: number } | undefined;
    if (!m) return null;
    const id = this.create(chatId, undefined, this.conversation(m.conv)?.agent ?? null);
    this.db.prepare("UPDATE conversations SET branch_message_id = ? WHERE id = ?").run(messageId, id);
    this.setCurrent(chatId, id);
    return id;
  }

  /** Le dernier message (de l'utilisateur ou d'un agent) d'une conversation : d'où part une sous-conversation ouverte depuis la liste. */
  lastMessageId(id: number): number | null {
    const r = this.db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND role != 'system' ORDER BY id DESC LIMIT 1").get(id) as { id: number } | undefined;
    return r?.id ?? null;
  }

  /** D'où part cette sous-conversation (null : ce n'en est pas une, ou le message a été effacé). */
  branchSource(id: number): BranchSource | null {
    const r = this.db
      .prepare(`SELECT m.id AS messageId, m.role, m.text, m.conversation_id AS conversationId, p.title, p.created_at
        FROM conversations c JOIN messages m ON m.id = c.branch_message_id JOIN conversations p ON p.id = m.conversation_id WHERE c.id = ?`)
      .get(id) as { messageId: number; role: string; text: string; conversationId: number; title: string | null; created_at: string } | undefined;
    if (!r) return null;
    return { conversationId: r.conversationId, title: r.title ?? untitled(r.created_at), messageId: r.messageId, role: r.role, text: r.text };
  }

  /** Une conversation où l'utilisateur n'a encore rien écrit. */
  isFresh(id: number): boolean {
    return !this.db.prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND role = 'user' LIMIT 1").get(id);
  }

  setFolder(id: number, name: string): void {
    const folder = folderName(name);
    this.db.prepare("UPDATE conversations SET folder = ? WHERE id = ?").run(folder, id);
    const c = this.conversation(id);
    if (folder && c) this.db.prepare("INSERT OR IGNORE INTO conversation_folders (chat_id, name) VALUES (?, ?)").run(c.chat_id, folder);
  }

  /** Les dossiers du canal : ceux créés (même vides) et ceux qu'une conversation porte, par ordre alphabétique. */
  folders(chatId: number): string[] {
    const rows = this.db
      .prepare("SELECT name FROM conversation_folders WHERE chat_id = ? UNION SELECT folder AS name FROM conversations WHERE chat_id = ? AND folder IS NOT NULL")
      .all(chatId, chatId) as { name: string }[];
    return rows.map((r) => r.name).sort((a, b) => a.localeCompare(b, "fr"));
  }

  /** Crée un dossier vide. null : nom vide. */
  addFolder(chatId: number, name: string): string | null {
    const folder = folderName(name);
    if (!folder) return null;
    this.db.prepare("INSERT OR IGNORE INTO conversation_folders (chat_id, name) VALUES (?, ?)").run(chatId, folder);
    return folder;
  }

  /** Supprime un dossier : ses conversations en sortent (elles ne sont pas effacées). */
  removeFolder(chatId: number, name: string) {
    this.db.prepare("DELETE FROM conversation_folders WHERE chat_id = ? AND name = ?").run(chatId, name);
    this.db.prepare("UPDATE conversations SET folder = NULL WHERE chat_id = ? AND folder = ?").run(chatId, name);
  }

  /** Efface une conversation et ses messages, pour de bon (les tâches restent dans Activité). */
  remove(id: number) {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM conversation_current WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Les messages d'une conversation, du plus ancien au plus récent. */
  messagesOf(id: number, limit = 200): Message[] {
    return (
      this.db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?").all(id, limit) as Message[]
    ).reverse();
  }

  /**
   * Où va un message qui ne suit aucune tâche. Ce que Clark poste de lui-même (rappel, décision
   * prise seul, souvenir retenu) va dans sa conversation à lui, pas dans celle d'un agent que
   * l'utilisateur a ouverte. Le reste (ce que l'utilisateur écrit, la note « Nouvelle conversation ») : l'ouverte.
   */
  private homeOf(m: { chatId: number; role: Role; text: string; agent?: string | null }): number {
    const cur = this.current(m.chatId);
    if (m.role === "user" || m.agent || m.text === NEW_CONVERSATION_NOTE) return cur;
    if ((this.conversation(cur)?.agent ?? null) === null) return cur;
    return this.latestWith(m.chatId, null) ?? this.create(m.chatId);
  }

  /**
   * Réparation des messages rangés avant ces règles : la suite d'une tâche rejoint la conversation
   * de la tâche (avis du groupe arrivés après « Nouvelle conversation », réponse du tour de veille
   * attirée par une alerte sur le fil de l'utilisateur). Sans effet sur ce qui est déjà bien rangé.
   */
  repairTaskMessages(): number {
    const rows = this.db.prepare("SELECT id, chat_id, task_id, conversation_id FROM messages WHERE task_id IS NOT NULL ORDER BY id").all() as {
      id: number;
      chat_id: number;
      task_id: number;
      conversation_id: number | null;
    }[];
    const move = this.db.prepare("UPDATE messages SET conversation_id = ? WHERE id = ?");
    const first = new Map<string, number>();
    let moved = 0;
    for (const r of rows) {
      const key = `${r.task_id}:${r.chat_id}`;
      let want = first.get(key);
      if (want === undefined) {
        // La tâche-mère d'abord : le premier message d'un avis a pu partir au mauvais endroit.
        want = this.parentConversation(r.task_id, r.chat_id) ?? r.conversation_id ?? undefined;
        if (want === undefined) continue;
        // Rangé dans une conversation d'un autre canal : il revient dans celle du sien.
        if (this.conversation(want)?.chat_id !== r.chat_id) want = this.current(r.chat_id);
        first.set(key, want);
      }
      if (r.conversation_id !== want) {
        move.run(want, r.id);
        moved++;
      }
    }
    // La date d'une conversation : sa dernière activité (message de l'utilisateur ou d'un agent).
    this.db.exec(`UPDATE conversations SET updated_at = COALESCE(
      (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = conversations.id AND m.role != 'system'), created_at)`);
    return moved;
  }

  private parentConversation(taskId: number, chatId: number): number | null {
    if (!this.hasTasks()) return null;
    const row = this.db.prepare("SELECT parent_id FROM tasks WHERE id = ?").get(taskId) as { parent_id: number | null } | undefined;
    return row?.parent_id ? this.conversationForTask(row.parent_id, chatId) : null;
  }

  onAdd(listener: (m: Message) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  add(m: { chatId: number; role: Role; text: string; taskId?: number; source?: string; kind?: string; agent?: string | null }): Message {
    // La suite d'une tâche (réponse, étape) reste dans la conversation où elle a été demandée,
    // même si l'utilisateur en a ouvert une autre entre-temps.
    const conv = (m.taskId === undefined ? null : this.conversationForTask(m.taskId, m.chatId)) ?? this.homeOf(m);
    // Un message de Clark : son bloc de réponses proposées est retiré du texte et gardé à part.
    const { text, suggestions } = m.role === "clark" ? extractSuggestions(m.text) : { text: m.text, suggestions: [] };
    const r = this.db
      .prepare("INSERT INTO messages (chat_id, role, text, task_id, source, kind, conversation_id, agent, suggestions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(m.chatId, m.role, text, m.taskId ?? null, m.source ?? null, m.kind ?? (m.role === "clark" ? "reply" : m.role === "system" ? "system" : null), conv, m.agent ?? null, suggestions.length ? JSON.stringify(suggestions) : null);
    this.touchConversation(conv, m.role, text);
    const saved = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(Number(r.lastInsertRowid)) as Message;
    for (const listener of this.listeners) listener(saved);
    return saved;
  }

  get(id: number): Message | undefined {
    return this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as Message | undefined;
  }

  /** Les derniers messages, du plus ancien au plus récent. */
  recent(chatId: number, limit = 200): Message[] {
    return (
      this.db.prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?").all(chatId, limit) as Message[]
    ).reverse();
  }
}

/** Heures de calme avant qu'un message ouvre une nouvelle conversation (Réglages › Conversations). 0 : jamais. */
export function newConversationHours(): number {
  const n = Number(process.env.CLARK_NEW_CONVERSATION_HOURS?.trim() || "4");
  return Number.isFinite(n) && n >= 0 ? n : 4;
}

/** Le titre rendu par le modèle, nettoyé : une ligne, sans guillemets ni point final, 60 caractères au plus. */
export function cleanTitle(raw: string): string | null {
  // Certains moteurs (Codex) répondent en JSON, {"titre": "…"} : on garde le texte du titre.
  const json = jsonTitle(raw);
  if (json !== null) raw = json;
  const line = raw.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const t = line
    .replace(/^(titre\s*:\s*)/i, "")
    .replace(/^[«"'`*\s]+|[»"'`*\s.]+$/g, "")
    .trim();
  if (t.length < 2 || t.length > 60) return null;
  return t;
}

/** Le titre d'une réponse JSON ({"titre": "…"}, {"title": "…"}, au besoin dans un bloc ```json), sinon null. */
export function jsonTitle(raw: string): string | null {
  const body = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  if (!body.startsWith("{")) return null;
  try {
    const o = JSON.parse(body) as Record<string, unknown>;
    const v = o.titre ?? o.title ?? Object.values(o).find((x) => typeof x === "string");
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

/** La consigne pour titrer une conversation, à partir de son début. */
export function titlePrompt(first: string, reply: string): string {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  return `Donne un titre à cette conversation, pour la retrouver dans une liste : 2 à 6 mots, en français, le sujet concret (pas « Question » ni « Demande »), sans guillemets, sans point final. Réponds par le titre seul.

Message de l'utilisateur :
${clip(first, 1200)}

Réponse :
${clip(reply, 1200)}`;
}
