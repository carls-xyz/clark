import type { DevTask } from "./store.ts";

/**
 * Le texte d'une PR ouverte par Clark : ce que le changement apporte, puis ce que Clark a vérifié sur ce
 * commit. Le compte rendu de l'agent parle aussi de sa propre cuisine (bac à sable, git, « la PR reste à
 * ouvrir »), qui est fausse une fois la PR ouverte : ces phrases sont retirées, et les vérifications viennent
 * des résultats enregistrés, jamais de ce que l'agent affirme.
 */

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’`]/g, "'");

// Ce qui décrit le travail de l'agent dans sa copie, pas le changement : à ne pas mettre dans la PR.
const PROCESS =
  /bac a sable|sandbox|hors (?:du|de la) (?:bac|copie)|copie de travail|metadonnees git|\bgit\b|\b(?:pull request|pr)\b.*\b(?:ouvrir|a ouvrir|ouverte|pousser)\b|\b(?:ouvrir|pousser|push)\b.*\b(?:pr|pull request|branche)\b|\breseau\b|pas pu (?:lancer|executer|verifier|faire tourner)|empeche(?:nt)? (?:l'execution|de lancer)|(?:tests?|verifications?)\b.*\b(?:pas|non) (?:pu|lance|execute)|reste(?:nt)? a (?:verifier|lancer) hors/;

/** Le compte rendu de l'agent, sans le « BILAN » ni ce qui parle de son bac à sable, de git ou de la PR. */
export function changeDescription(summary: string | null | undefined): string {
  const text = (summary ?? "").replace(/\n?\s*BILAN\s*:.*$/is, "").trim();
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      if (lines.length && lines.at(-1) !== "") lines.push("");
      continue;
    }
    // Une phrase finit sur « . », « ! » ou « ? » suivi d'un espace et d'une majuscule : pas sur style.css.
    const kept = line.split(/(?<=[.!?])\s+(?=[A-ZÀ-ÖØ-Þ«"(`])/).filter((s) => !PROCESS.test(fold(s)));
    const out = kept.join(" ").trimEnd();
    // Une puce ou un titre vidé de son texte disparaît avec lui.
    if (out.replace(/^[\s#>*\-•\d.)]+/, "").trim()) lines.push(out);
  }
  while (lines.at(-1) === "") lines.pop();
  return lines.join("\n").trim();
}

type Tests = { ok?: boolean; running?: boolean; round?: number | null; steps?: { label?: string; command?: string; ok?: boolean }[] };
type Preview = { ready_round?: number | null };
const parse = <T>(s: string | null | undefined): T | null => {
  try {
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
};

/** Ce que Clark a vérifié sur la version acceptée (tests, aperçu, relecture croisée), en une ligne ; null si rien. */
export function verifiedLine(t: Pick<DevTask, "tests" | "preview" | "rounds" | "reviewer" | "review_state">, engineName: (e: string) => string): string | null {
  const parts: string[] = [];
  const tests = parse<Tests>(t.tests);
  const thisVersion = (round: number | null | undefined) => typeof round !== "number" || round === t.rounds;
  if (tests && !tests.running && thisVersion(tests.round)) {
    const steps = (tests.steps ?? []).filter((s) => s.command);
    const names = steps.length ? steps.map((s) => `\`${s.command}\``).join(", ") : "les tests du projet";
    parts.push(tests.ok ? `${names} ${steps.length > 1 ? "réussis" : "réussi"}` : `${names} en échec`);
  }
  if (parse<Preview>(t.preview)?.ready_round === t.rounds) parts.push("aperçu démarré");
  if (t.reviewer && t.review_state === "approved") parts.push(`relecture croisée approuvée par ${engineName(t.reviewer)}`);
  return parts.length ? `Vérifié par Clark sur ce commit : ${parts.join(", ")}.` : null;
}
