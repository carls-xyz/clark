import { OWNER_CHAT, type Hub } from "../core/hub.ts";
import { notifyAllowed, notifyPrefs, type NotifyKind } from "../core/notify.ts";
import { inThread } from "../core/thread.ts";
import { isDevChat } from "../dev/store.ts";
import type { Task } from "../tasks/journal.ts";

/**
 * Ce qui t'attend, en bref : de quoi compter et notifier, sans l'état complet de l'interface.
 * Envoyé à un onglet caché et à l'app Mac, seulement quand il change (/api/events?veille=…).
 */

/** Le texte seul, sans la mise en forme markdown (aperçus, notifications). */
export function plainPreview(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/^\s*(#+|[-•>]|\d+[.)])\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

const clip = (text: string, n = 180) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** Les mêmes listes que l'état complet (mêmes noms), réduites à ce que lit une notification. */
export function attention(hub: Hub, titleOf: (t: Task) => string) {
  const { journal, conversation } = hub.deps;
  const chatOf = (id: number) => journal.get(id)?.chat_id;
  const reply = conversation.messagesOf(conversation.current(OWNER_CHAT), 30).filter((m) => m.role === "clark" && inThread(m, OWNER_CHAT, chatOf)).at(-1);
  return {
    running: journal.unfinished().filter((t) => t.chat_id === OWNER_CHAT).length,
    questions: hub.questions().map((q) => ({ id: q.id, agent: q.agent, question: clip(q.question) })),
    approvals: hub.approvals(OWNER_CHAT).map((a) => ({ id: a.id, agent: a.agent ?? null, summary: clip(a.summary) })),
    checks: journal.awaitingCheck().filter((t) => !isDevChat(t.chat_id)).map((t) => ({ id: t.id, prompt: clip(titleOf(t)) })),
    posts: hub.posts().map((p) => ({ id: p.id, title: clip(p.title) })),
    mails: hub.mails().map((m) => ({ id: m.id, to: m.to_addr, subject: clip(m.subject) })),
    initiatives: hub.initiatives().map((i) => ({ id: i.id, title: clip(i.title), why: clip(i.why) })),
    messages: reply ? [{ id: reply.id, role: reply.role, text: clip(reply.text) }] : [],
    notify: { prefs: notifyPrefs() },
  };
}

/** Une notification à montrer sur le Mac. `card` : une demande qui attend, retirée du Mac dès que tu as répondu. */
export type MacNotice = { id: string; title: string; body: string; hash: string; card: boolean };

/** Une réponse ou une note plus vieille n'est plus une nouvelle (app rouverte, fin des heures calmes). */
const FRESH_MS = 10 * 60_000;
/** Les demandes ont leur propre notification (la carte) : la note du fil qui les annonce ferait doublon. */
const NOTE_TITLE: Partial<Record<NotifyKind, string>> = {
  reply: "Clark a répondu",
  dev: "Tâche de code",
  pr: "Pull request",
  stalled: "Agent silencieux",
  system: "Clark",
  health: "Santé de Clark",
  alert: "Alerte de Clark",
  digest: "Pendant tes heures calmes",
};

/**
 * Pour l'app Mac : le compte du bonhomme, et les notifications permises (Réglages › Notifications,
 * heures calmes). Clark choisit, l'app ne fait que montrer celles qu'elle n'a pas encore vues.
 */
export function macAttention(hub: Hub, titleOf: (t: Task) => string, now = new Date()) {
  const a = attention(hub, titleOf);
  const notices: MacNotice[] = [];
  const add = (kind: NotifyKind, n: MacNotice) => {
    if (notifyAllowed("mac", kind, undefined, now)) notices.push(n);
  };
  const who = (agent: string | null) => (agent ? `Le ${agent}` : "Clark");
  const card = (id: string, title: string, body: string): MacNotice => ({ id, title, body: clip(plainPreview(body)), hash: "#a-traiter", card: true });
  for (const x of a.questions) add("approval", card(`question-${x.id}`, `${who(x.agent)} te pose une question`, x.question));
  // Un accord se lit tel quel : sans ses « ~ » ou « * », une commande en deviendrait une autre.
  for (const x of a.approvals) add("approval", { ...card(`accord-${x.id}`, `${who(x.agent)} demande ton accord`, ""), body: x.summary.replace(/\s+/g, " ").trim() });
  for (const x of a.checks) add("approval", card(`verifier-${x.id}`, "Tâche à vérifier", x.prompt));
  for (const x of a.posts) add("approval", card(`contenu-${x.id}`, "Contenu à valider", x.title));
  for (const x of a.mails) add("approval", card(`mail-${x.id}`, `Mail à valider pour ${x.to}`, x.subject));
  for (const x of a.initiatives) add("proposals", card(`proposition-${x.id}`, `Clark te propose : ${x.title}`, x.why));
  for (const m of hub.deps.conversation.recent(OWNER_CHAT, 30)) {
    const kind = (m.kind ?? (m.role === "clark" ? "reply" : "system")) as NotifyKind;
    const title = NOTE_TITLE[kind];
    if (m.role === "user" || !title || now.getTime() - Date.parse(`${m.created_at.replace(" ", "T")}Z`) > FRESH_MS) continue;
    add(kind, { id: `message-${m.id}`, title, body: clip(plainPreview(m.text)), hash: kind === "reply" ? "#conversation" : "#a-traiter", card: false });
  }
  return { waiting: a.questions.length + a.approvals.length + a.checks.length + a.posts.length + a.mails.length, running: a.running, notices };
}
