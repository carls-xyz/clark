/**
 * État d'écriture du journal des étapes, gardé en mémoire (pas dans la base : c'est elle qui peut manquer).
 *
 * Le journal note l'intention de chaque action AVANT qu'elle tourne. S'il ne peut pas l'écrire (base
 * verrouillée, disque plein, erreur SQLite), une action qui modifie quelque chose est refusée : ce que
 * Clark fait doit toujours pouvoir se relire après coup. Une lecture peut passer.
 *
 * La panne reste signalée (page Santé, alerte urgente) jusqu'à la prochaine écriture réussie.
 */
export type JournalFailure = { since: string; lastAt: string; error: string; refused: number };

let failure: JournalFailure | null = null;

/** Une écriture du journal vient d'échouer. */
export function noteJournalFailure(err: unknown) {
  const error = (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 200);
  const now = new Date().toISOString();
  if (!failure) console.error("[clark] le journal des étapes ne peut plus écrire : les actions qui modifient quelque chose sont refusées —", error);
  failure = { since: failure?.since ?? now, lastAt: now, error, refused: failure?.refused ?? 0 };
}

/** Une action à effet vient d'être refusée faute de journal. */
export function noteJournalRefusal() {
  if (failure) failure.refused++;
}

/** Une écriture du journal a réussi : la panne est finie. */
export function noteJournalOk() {
  if (failure) console.log(`[clark] le journal des étapes écrit de nouveau (${failure.refused} action${failure.refused > 1 ? "s" : ""} refusée${failure.refused > 1 ? "s" : ""} pendant la panne)`);
  failure = null;
}

export const journalFailure = (): JournalFailure | null => (failure ? { ...failure } : null);

/** Ce que l'agent lit quand une action est refusée faute de journal. */
export const JOURNAL_REFUSAL =
  "Refusé : le journal de Clark ne peut pas écrire en ce moment (base verrouillée, disque plein ou erreur SQLite). " +
  "Aucune action qui modifie quelque chose ne passe tant qu'elle ne peut pas être notée avant. " +
  "Tu peux encore lire et chercher ; sinon arrête-toi et dis à l'utilisateur que le journal est en panne (page Santé).";

/**
 * Le journal peut-il écrire pour cette tâche ? Pour le serveur de mémoire de Codex, qui tourne dans son
 * propre processus : avant un outil à effet, il réécrit la ligne de la tâche (sans rien changer). Une base
 * verrouillée, un disque plein ou une erreur SQLite font échouer cette écriture comme ils feraient échouer
 * celle de l'étape : l'outil est alors refusé.
 */
export function canWriteJournal(db: { prepare(sql: string): { run(...a: any[]): unknown } }, taskId: number): boolean {
  try {
    db.prepare("UPDATE tasks SET updated_at = updated_at WHERE id = ?").run(taskId);
    return true;
  } catch (err) {
    noteJournalFailure(err);
    return false;
  }
}
