import type { EngineName } from "../config.ts";
import type { Hub } from "../core/hub.ts";
import { ENGINE_NAME } from "./binome.ts";
import { DEV_QUESTION_PREFIX, devChat, type DevTask } from "./store.ts";

/**
 * Le fil d'une tâche de code : la discussion entre l'utilisateur et l'agent (ou le binôme), à côté du
 * diff, des tests et du carnet. Trois façons d'écrire :
 * - « Poser une question » : l'agent répond en lisant la copie, sans y écrire (rien n'est relancé) ;
 * - « Demander une modification » : une retouche, sur la même copie ;
 * - pendant le travail, un message : il part avec le prochain tour (ou relais) de l'agent.
 * À la fin, une synthèse y est déposée : ce qui a changé, ce qui a été testé, ce qui reste à décider.
 */

export type ThreadEntry = {
  who: "toi" | "claude" | "codex" | "clark";
  kind: "question" | "modification" | "message" | "reponse" | "synthese";
  text: string;
  at: string;
  /** Un message en attente du prochain tour, ou une question en attente de sa réponse. */
  pending?: boolean;
};

export function readThread(t: Pick<DevTask, "thread">): ThreadEntry[] {
  if (!t.thread) return [];
  try {
    const v = JSON.parse(t.thread);
    return Array.isArray(v) ? (v as ThreadEntry[]) : [];
  } catch {
    return [];
  }
}

const writeThread = (hub: Hub, id: number, entries: ThreadEntry[]) => hub.deps.store.dev.update(id, { thread: JSON.stringify(entries.slice(-200)) });

export function addThread(hub: Hub, id: number, e: Omit<ThreadEntry, "at">) {
  const t = hub.deps.store.dev.get(id);
  if (!t) return;
  writeThread(hub, id, [...readThread(t), { ...e, at: new Date().toISOString() }]);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Un message de l'utilisateur pendant que l'agent travaille : noté, il partira avec le prochain tour. */
export function noteDevTask(hub: Hub, id: number, text: string): { error: string } | "done" | "missing" {
  const t = hub.deps.store.dev.get(id);
  if (!t) return "missing";
  if (text.trim().length < 2) return { error: "Écris ton message" };
  if (t.status !== "working" && t.status !== "preparing") return { error: "L'agent ne travaille plus : pose une question ou demande une modification." };
  addThread(hub, id, { who: "toi", kind: "message", text: clip(text.trim(), 4000), pending: true });
  return "done";
}

/**
 * Les messages en attente, pour le prochain tour : rendus comme une note en tête de la consigne, puis
 * marqués comme transmis. Vide : null.
 */
export function takePendingMessages(hub: Hub, id: number): string | null {
  const t = hub.deps.store.dev.get(id);
  if (!t) return null;
  const entries = readThread(t);
  const waiting = entries.filter((e) => e.kind === "message" && e.pending);
  if (!waiting.length) return null;
  writeThread(hub, id, entries.map((e) => (e.kind === "message" && e.pending ? { ...e, pending: false } : e)));
  return `[Messages de Charles pendant le travail — à prendre en compte dans ce tour :]\n${waiting.map((e) => `- ${e.text}`).join("\n")}`;
}

/** La consigne d'une question : l'agent explique, en lisant la copie, sans rien modifier. */
export function questionPrompt(t: DevTask, question: string): string {
  return `[Question de Charles sur la tâche dev #${t.id}]
Charles relit votre travail dans la copie : ${t.worktree}
Il pose une question. Réponds-y en lisant la copie autant qu'il faut, sans rien modifier (cette étape est en lecture seule) : explique tes choix, cite les fichiers concernés, dis franchement si un point mérite d'être revu. Pas de « BILAN » : c'est une réponse, pas un tour de travail.

Question : ${question}`;
}

/**
 * « Poser une question » : l'agent qui a la main (le dernier à avoir travaillé) répond depuis sa propre
 * conversation, en lecture seule. La tâche ne change pas d'état et la copie n'est pas touchée.
 */
export function askDevTask(hub: Hub, id: number, question: string): { error: string } | "done" | "missing" {
  const { store, journal } = hub.deps;
  const t = store.dev.get(id);
  if (!t) return "missing";
  if (question.trim().length < 2) return { error: "Écris ta question" };
  if (t.status === "working" || t.status === "preparing") return { error: "L'agent travaille : ton message partira avec son prochain tour (Envoyer au binôme)." };
  if (!t.base_commit) return { error: "La copie de cette tâche n'a jamais été préparée : rien à expliquer pour l'instant." };
  const engine = (t.engine === "claude" || t.engine === "codex" ? t.engine : null) as EngineName | null;
  addThread(hub, id, { who: "toi", kind: "question", text: clip(question.trim(), 4000), pending: true });
  const label = `${DEV_QUESTION_PREFIX}${id}`;
  let taskId: number | null = null;
  void hub
    .enqueue(devChat(id), questionPrompt(t, question.trim()), label, label, { access: "read", onCreated: (x) => (taskId = x), ...(engine ? { engine } : {}) })
    .then(() => {
      const run = taskId ? journal.get(taskId) : undefined;
      const answer = run?.status === "done" && run.result?.trim() ? run.result.trim() : `Pas de réponse${run?.result ? ` : ${clip(run.result, 300)}` : ""}.`;
      const now = store.dev.get(id);
      if (!now) return;
      // La question passe « répondue », puis la réponse s'ajoute, signée de l'agent.
      writeThread(hub, id, readThread(now).map((e) => (e.kind === "question" && e.pending ? { ...e, pending: false } : e)));
      // Signée du moteur qui a vraiment répondu (le principal quand la tâche n'en fixe pas).
      const by = run?.engine === "claude" || run?.engine === "codex" ? run.engine : (engine ?? "clark");
      addThread(hub, id, { who: by, kind: "reponse", text: clip(answer, 8000) });
    });
  return "done";
}

/** « Demander une modification » depuis le fil : notée, puis la retouche part sur la même copie. */
export function noteChangeRequest(hub: Hub, id: number, text: string) {
  addThread(hub, id, { who: "toi", kind: "modification", text: clip(text.trim(), 4000) });
}

/** Le nom à afficher pour l'auteur d'une entrée. */
export const whoName = (who: ThreadEntry["who"]) => (who === "toi" ? "Toi" : who === "clark" ? "Clark" : ENGINE_NAME[who]);
