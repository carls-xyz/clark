import type { DatabaseSync } from "node:sqlite";
import type { Store } from "../memory/store.ts";
import { MEMORY_KINDS, type MemoryKind } from "../memory/store.ts";
import { FRESH_CONTEXT_NOTE, NEW_CONVERSATION_NOTE, type Conversation, type Message } from "./conversation.ts";
import { userTimeZone } from "./timezone.ts";

/**
 * Mémoire de séance. Une seule conversation avec Clark : après une longue pause, il repart d'un
 * contexte neuf. Juste avant, la séance qui se termine est résumée (ce qui a été dit, décidé, ce qui
 * reste ouvert) ; le résumé est relu au début de la séance suivante, dans le prompt système. Les
 * faits durables qu'il contient sont proposés comme souvenirs (l'utilisateur confirme, comme toujours).
 *
 * C'est la couche entre la conversation en cours et le journal quotidien (qui ne couvre que les
 * jours passés) : elle garde le fil d'une séance à l'autre dans la même journée.
 */

export type SessionNote = { resume: string; decide: string[]; ouvert: string[]; souvenirs: { kind: MemoryKind; content: string }[] };

/** Le résumé n'est plus relu au-delà : le journal quotidien a pris le relais. */
const NOTE_TTL_HOURS = 30;
const MAX_MESSAGES = 60;
const MAX_CHARS = 14_000;

export function ensureSessionNotes(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_notes (
      id              INTEGER PRIMARY KEY,
      chat_id         INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      until_message   INTEGER NOT NULL,
      note            TEXT NOT NULL,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

const isBreak = (m: Message) => m.role === "system" && (m.text === FRESH_CONTEXT_NOTE || m.text === NEW_CONVERSATION_NOTE);

/** Les échanges de la séance qui se termine : depuis le dernier contexte neuf, les tiens et ceux de Clark. */
export function sessionTranscript(conversation: Conversation, conversationId: number): { text: string; until: number } | null {
  const all = conversation.messagesOf(conversationId, 400);
  let start = 0;
  for (let i = all.length - 1; i >= 0; i--) if (isBreak(all[i])) { start = i + 1; break; }
  const exchanges = all.slice(start).filter((m) => m.role === "user" || m.role === "clark").slice(-MAX_MESSAGES);
  if (!exchanges.some((m) => m.role === "user")) return null;
  let text = exchanges.map((m) => `${m.role === "user" ? "L'utilisateur" : "Clark"} : ${m.text.replace(/\s+/g, " ").slice(0, 700)}`).join("\n");
  if (text.length > MAX_CHARS) text = text.slice(-MAX_CHARS);
  return { text, until: exchanges.at(-1)!.id };
}

export function sessionPrompt(transcript: string): string {
  return `Voici une séance de conversation entre l'utilisateur et son assistant Clark, qui vient de se terminer après une longue pause.

${transcript}

Résume-la pour que Clark reprenne le fil à la séance suivante. Réponds uniquement par un bloc JSON :
{"resume": "2 à 4 phrases : de quoi on a parlé, où on en est", "decide": ["ce qui a été décidé, une ligne chacun"], "ouvert": ["ce qui reste à faire ou en attente, une ligne chacun"], "souvenirs": [{"kind": "fact|preference|project|person|event|lesson", "content": "un fait durable sur l'utilisateur, compréhensible hors contexte, dates en absolu"}]}

Règles : en français, sans rien inventer ; « decide », « ouvert » et « souvenirs » peuvent être vides ; au plus 5 éléments par liste ; dans « souvenirs », seulement ce qui servira encore dans des semaines (pas le détail de la séance).`;
}

/** Le JSON du modèle, nettoyé ; null s'il est illisible ou vide. */
export function parseSessionNote(raw: string): SessionNote | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let data: any;
  try {
    data = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const line = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.map(line).filter(Boolean).slice(0, 5) : []);
  const resume = line(data?.resume) ? String(data.resume).replace(/\s+/g, " ").trim().slice(0, 900) : "";
  if (!resume) return null;
  const souvenirs = (Array.isArray(data?.souvenirs) ? data.souvenirs : [])
    .map((s: any) => ({ kind: (MEMORY_KINDS as readonly string[]).includes(s?.kind) ? (s.kind as MemoryKind) : "fact", content: line(s?.content) }))
    .filter((s: { content: string }) => s.content.length >= 3)
    .slice(0, 5);
  return { resume, decide: list(data?.decide), ouvert: list(data?.ouvert), souvenirs };
}

/**
 * Résume la séance qui se termine, la range, et propose ses faits durables comme souvenirs.
 * Renvoie le résumé, ou null (rien à résumer, modèle absent ou réponse illisible).
 */
export async function summarizeSession(
  deps: { store: Store; conversation: Conversation },
  chatId: number,
  think: (prompt: string) => Promise<string>,
  at: Date = new Date(),
): Promise<SessionNote | null> {
  const convId = deps.conversation.current(chatId);
  const t = sessionTranscript(deps.conversation, convId);
  if (!t) return null;
  const note = parseSessionNote(await think(sessionPrompt(t.text)));
  if (!note) return null;
  ensureSessionNotes(deps.store.db);
  deps.store.db.prepare("INSERT INTO session_notes (chat_id, conversation_id, until_message, note) VALUES (?, ?, ?, ?)").run(chatId, convId, t.until, JSON.stringify(note));
  const day = at.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: userTimeZone() });
  for (const s of note.souvenirs) {
    try {
      deps.store.propose({ kind: s.kind, content: s.content, source: `Résumé de la séance du ${day} avec l'utilisateur`, importance: 2 });
    } catch {}
  }
  return note;
}

/** Pour le prompt système : le dernier résumé de séance, s'il date de moins de 30 h. */
export function sessionNoteForPrompt(db: DatabaseSync, chatId: number): string {
  ensureSessionNotes(db);
  const row = db
    .prepare(`SELECT note, created_at FROM session_notes WHERE chat_id = ? AND created_at >= datetime('now', '-${NOTE_TTL_HOURS} hours') ORDER BY id DESC LIMIT 1`)
    .get(chatId) as { note: string; created_at: string } | undefined;
  if (!row) return "";
  const n = JSON.parse(row.note) as SessionNote;
  const when = new Date(`${row.created_at.replace(" ", "T")}Z`).toLocaleString("fr-FR", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: userTimeZone() });
  const bullets = (title: string, items: string[]) => (items.length ? `\n\n${title} :\n${items.map((i) => `- ${i}`).join("\n")}` : "");
  return `Résumé de la séance qui s'est terminée ${when} (ta session d'agent est neuve, le fil de la conversation, lui, continue) :\n\n${n.resume}${bullets("Décidé", n.decide)}${bullets("Encore ouvert", n.ouvert)}`;
}
