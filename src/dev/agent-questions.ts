import { legacyOwner } from "../core/owner.ts";

/**
 * Les questions d'un agent de code, triées avant d'interrompre l'utilisateur.
 *
 * - Détail d'implémentation réversible que la consigne fixe assez : l'agent tranche seul (règle de son prompt).
 * - Arbitrage à l'intérieur du brief (contexte qui manque, choix entre deux options compatibles) : Clark relit
 *   la consigne et les échanges liés à la tâche ; s'il peut trancher, sa décision revient à l'agent dans le
 *   même appel (donc dans le tour en cours) et une trace courte s'ajoute à la Discussion.
 * - Décision de l'utilisateur (mission élargie, préférence inconnue, accord nécessaire) : la carte de question
 *   habituelle, avec les options et la recommandation de Clark. L'agent attend ; les règles d'accord restent.
 *
 * Ce fichier ne dépend pas du hub : l'outil ask_user l'appelle aussi depuis le serveur MCP de Codex, qui
 * demande alors le tri à Clark par son adresse interne.
 */

export type Triage =
  | { route: "clark"; decision: string; why: string }
  | { route: "user"; why: string; recommendation: string | null; accord: boolean };

export type TriageCall = (q: { taskId: number; question: string; options: string[] }) => Promise<Triage | null>;

let current: TriageCall | null = null;
/** Processus principal : le tri se fait sur place (voir agent-question-triage.ts). */
export const setLocalTriage = (f: TriageCall | null) => void (current = f);
export const localTriage = () => current;

/** Délai du tri : au-delà, la question part telle quelle à l'utilisateur. */
export const TRIAGE_TIMEOUT_MS = 45_000;

/** Hors du processus principal : le tri est demandé à Clark. Échec ou silence : null, la carte habituelle. */
export const remoteTriage: TriageCall = async (q) => {
  const url = process.env.CLARK_INTERNAL_URL;
  const token = process.env.CLARK_INTERNAL_TOKEN;
  if (!url || !token) return null;
  const res = await fetch(`${url}/internal/agent-question`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Clark-Internal": token },
    body: JSON.stringify(q),
    signal: AbortSignal.timeout(TRIAGE_TIMEOUT_MS),
  }).catch(() => null);
  if (!res?.ok) return null;
  const data = (await res.json().catch(() => null)) as { triage?: Triage | null } | null;
  return validTriage(data?.triage) ? data!.triage! : null;
};

export function validTriage(v: unknown): v is Triage {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  if (t.route === "clark") return typeof t.decision === "string" && t.decision.trim().length > 0;
  // « user », ou le prénom de l'utilisateur en minuscules : la route qu'écrivaient les agents d'avant le réglage.
  const legacy = legacyOwner().toLowerCase();
  return (t.route === "user" || (legacy !== "" && t.route === legacy)) && typeof t.accord === "boolean";
}

/**
 * Ce qui demande l'accord de l'utilisateur quel que soit le brief : supprimer, pousser sur la branche principale
 * ou en force, fusionner, publier, envoyer, payer, toucher aux secrets. Clark ne le décide jamais à sa place.
 */
const ACCORD = [
  /\b(supprim\w*|effac\w*|delete|d[ée]trui\w*)\s+(d[eu]s?\s+|l[ae]s?\s+|l'|ce(s|tte)?\s+|une?\s+|toute?s?\s+(l[ae]s?\s+)?)?(fichiers?|dossiers?|branches?|donn[ée]es|base|projets?|d[ée]p[oô]ts?|comptes?|pr|commits?|historique)\b/i,
  /\brm\s+-rf\b|\bdrop\s+table\b/i,
  /--force\b|\bforce[- ]?push/i,
  /\b(push\w*|pouss\w*)\b[^.\n]{0,30}\b(main|master)\b/i,
  /\b(fusionn\w*|merge\w*)\b[^.\n]{0,20}\b(pr|pull request|branches?)\b/i,
  /\b(publie\w*|publier|publication|d[ée]ploie\w*|d[ée]ploy\w*|en\s+production)\b/i,
  /\b(envoy\w*|send)\b|\be-?mails?\b|\bimessage\b/i,
  /\b(pa(ye|ie)\w*|achats?|achète\w*)\b/i,
  /\bsecrets?\b|(^|\s)\.env\b|\bcl[ée]s?\s+(d'?\s*)?api\b|\bmot\s+de\s+passe\b/i,
];

export function needsAccord(...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => Boolean(t) && ACCORD.some((re) => re.test(t!)));
}

/** Contexte lu par Clark pour trancher : la consigne, la mission d'origine, les échanges de la tâche. */
export type QuestionContext = {
  taskId: number;
  project: string;
  instruction: string;
  /** Missions (délégations) liées à la tâche ou à son projet, les plus proches d'abord. */
  briefs: string[];
  /** Les derniers échanges de la Discussion, déjà mis en forme (« toi : … », « clark : … »). */
  exchanges: string[];
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function triagePrompt(c: QuestionContext, question: string, options: string[]): string {
  const briefs = c.briefs.length ? c.briefs.map((b, i) => `Brief ${i + 1} : ${clip(b, 2500)}`).join("\n\n") : "(aucun brief en plus de la consigne)";
  const exchanges = c.exchanges.length ? c.exchanges.join("\n") : "(aucun échange)";
  return `L'agent de la tâche de code #${c.taskId} (projet ${c.project}) te pose une question en plein travail.

Consigne de la tâche :
${clip(c.instruction, 3000)}

Brief et mission d'origine :
${briefs}

Discussion de la tâche (les plus récents en dernier) :
${exchanges}

Question de l'agent : ${question}
${options.length ? `Options proposées : ${options.map((o, i) => `${i + 1}. ${o}`).join(" ; ")}` : "Pas d'options proposées."}

Décide qui tranche.
- "clark" : la consigne, le brief ou la discussion suffisent pour choisir. Un choix entre options compatibles avec le brief, ou un contexte que ces textes donnent. Ta décision tient dans le brief, ne change pas la mission et ne demande aucun accord.
- "user" : le choix élargit la mission (plus de fichiers, de pages ou de comportements que demandé), dépend d'une préférence de l'utilisateur que rien n'indique, ou demande son accord (supprimer, pousser, fusionner, publier, envoyer, payer, secrets). Dans le doute, "user".

Réponds uniquement par ce JSON :
{"route":"clark"|"user","decision":"le choix et comment l'appliquer, en une ou deux phrases (route clark)","why":"la phrase du brief ou de la discussion qui fonde le choix, ou ce qui manque","recommendation":"l'option que tu conseillerais à l'utilisateur, ou null","widens":true|false,"preference":true|false,"accord":true|false}`;
}

/**
 * La réponse du juge, ramenée aux règles : élargir la mission, une préférence inconnue ou un accord renvoient
 * toujours à l'utilisateur, même si le juge a dit « clark ». Illisible : null (la carte habituelle).
 */
export function parseTriage(raw: string, question: string, options: string[]): Triage | null {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return null;
  }
  const str = (k: string) => (typeof v[k] === "string" ? (v[k] as string).trim() : "");
  const decision = str("decision");
  const why = str("why");
  const recommendation = str("recommendation") && str("recommendation") !== "null" ? str("recommendation") : null;
  const accord = v.accord === true || needsAccord(question, ...options, decision);
  const toUser = v.route !== "clark" || v.widens === true || v.preference === true || accord || !decision;
  if (toUser) return { route: "user", why, recommendation, accord };
  return { route: "clark", decision: clip(decision, 600), why: clip(why, 300) };
}

/** Le texte de la carte : la question, puis la recommandation de Clark et, s'il le faut, l'accord. */
export function cardText(question: string, t: Extract<Triage, { route: "user" }>): string {
  const lines = [question.trim()];
  if (t.recommendation) lines.push(`Clark recommande : ${t.recommendation}${t.why ? ` (${clip(t.why, 160)})` : ""}.`);
  else if (t.why) lines.push(`Ce qui manque : ${clip(t.why, 200)}.`);
  if (t.accord) lines.push("Cette option demande ton accord : l'agent attend ta réponse.");
  return lines.join("\n");
}

/** Ce que l'agent reçoit quand Clark tranche (dans le même appel, donc dans le tour en cours). */
export const clarkDecisionReply = (t: Extract<Triage, { route: "clark" }>) =>
  `Décision de Clark (d'après le brief de la tâche, l'utilisateur n'est pas interrompu) : ${t.decision}${t.why ? `\nFondement : ${t.why}` : ""}\nApplique-la et continue.`;

/** Sans réponse de l'utilisateur à une question qui demandait son accord : l'option reste interdite. */
export const NO_ACCORD_REPLY =
  "Pas de réponse de l'utilisateur dans les 30 minutes : son accord n'est pas donné. N'applique pas cette option. Termine ce qui reste possible dans le brief sans elle, ou arrête-toi avec « BILAN : bloqué — accord de l'utilisateur sur : … ».";
