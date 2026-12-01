/**
 * Ce que l'agent a déjà écrit pendant un tour (texte entre deux outils, message en cours) : gardé en
 * mémoire le temps du tour. Si l'utilisateur arrête la réponse, ce brouillon est rendu au lieu d'être perdu.
 */
const drafts = new Map<number, Map<string, string>>();

/** Pose (ou remplace) un morceau du brouillon d'une tâche : une clé par bloc de texte. */
export function draftPart(taskId: number, key: string, text: string) {
  const parts = drafts.get(taskId) ?? new Map<string, string>();
  parts.set(key, text);
  drafts.set(taskId, parts);
}

/** Ajoute à un morceau (texte reçu par petits bouts). */
export function draftAppend(taskId: number, key: string, delta: string) {
  draftPart(taskId, key, (drafts.get(taskId)?.get(key) ?? "") + delta);
}

/** Le brouillon de la tâche, une seule fois (il est oublié ensuite). Vide : null. */
export function takeDraft(taskId: number): string | null {
  const parts = drafts.get(taskId);
  drafts.delete(taskId);
  const text = parts ? [...parts.values()].map((t) => t.trim()).filter(Boolean).join("\n\n") : "";
  return text || null;
}
