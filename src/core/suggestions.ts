/**
 * Réponses proposées sous un message de Clark : quand sa réponse attend une suite de l'utilisateur (un choix, une
 * confirmation, une question), Clark ajoute en fin de message un bloc
 *
 *   <propositions>
 *   - Oui, vas-y
 *   - Non, attends
 *   </propositions>
 *
 * Le serveur retire le bloc du texte (fil, Telegram, iMessage, journal) et garde les propositions avec le message.
 * Un clic en envoie une comme message ordinaire de l'utilisateur : rien n'est déclenché par le bouton lui-même, les
 * accords s'appliquent ensuite comme pour un message tapé.
 */

export const SUGGESTION_MAX_LENGTH = 60;
export const SUGGESTION_MAX_COUNT = 4;

/** Le bloc, fermé ou non (une réponse coupée en route ne doit pas laisser de balise visible). */
const BLOCK = /<propositions>([\s\S]*?)(?:<\/propositions>|$)/gi;

/** Les propositions d'une liste brute : une par ligne, puces retirées, courtes, sans doublon, de 2 à 4. */
export function cleanSuggestions(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of lines) {
    const s = raw
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
      .replace(/^[«"`]+|[»"`]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!s || s.length > SUGGESTION_MAX_LENGTH) continue;
    if (out.some((o) => o.toLowerCase() === s.toLowerCase())) continue;
    out.push(s);
    if (out.length === SUGGESTION_MAX_COUNT) break;
  }
  // Une seule proposition n'est pas un choix : on n'en montre aucune.
  return out.length >= 2 ? out : [];
}

/** Le texte sans bloc de propositions, et les propositions du dernier bloc (vide s'il n'y en a pas). */
export function extractSuggestions(text: string): { text: string; suggestions: string[] } {
  if (!/<propositions>/i.test(text)) return { text, suggestions: [] };
  const bodies: string[] = [];
  const cleaned = text.replace(BLOCK, (_, body: string) => {
    bodies.push(body);
    return "";
  });
  const last = bodies.at(-1);
  const suggestions = last === undefined ? [] : cleanSuggestions(last.split("\n"));
  return { text: cleaned.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim(), suggestions };
}

/** Lues en base (JSON) : une liste propre, vide si la colonne est vide ou abîmée. */
export function parseStoredSuggestions(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? cleanSuggestions(v.filter((x): x is string => typeof x === "string")) : [];
  } catch {
    return [];
  }
}

/**
 * Les propositions servies pour un fil : seulement sur le dernier message, et seulement s'il est de Clark.
 * Dès que l'utilisateur a répondu (ou qu'un autre message de Clark suit), elles disparaissent.
 */
export function suggestionsFor<M extends { id: number; role: string; suggestions?: string | null }>(list: readonly M[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  // Les notes du système (étapes, accords) ne comptent pas : seul compte le dernier échange entre l'utilisateur et Clark.
  const last = [...list].reverse().find((m) => m.role !== "system");
  if (last?.role === "clark") {
    const s = parseStoredSuggestions(last.suggestions);
    if (s.length) out.set(last.id, s);
  }
  return out;
}

/** La consigne donnée à Clark (prompt de conversation). */
export const SUGGESTIONS_RULE = `Réponses proposées :
- Quand ta réponse attend une suite de {{OWNER}} (un choix entre des options, une confirmation, une question fermée), termine-la par un bloc de 2 à 4 réponses courtes qu'il pourra choisir d'un clic, 60 caractères au plus chacune, écrites comme lui les dirait :
<propositions>
- Oui, vas-y
- Non, garde la version actuelle
</propositions>
- Le bloc est retiré du texte affiché : ne le mentionne pas et ne répète pas ces réponses dans ton message.
- Pas de bloc quand rien n'attend {{OWNER}} (information, compte rendu, tâche terminée sans question).
- Une proposition n'est qu'un message de {{OWNER}} : elle ne remplace jamais l'accord par bouton pour envoyer, supprimer, payer ou publier.`;
