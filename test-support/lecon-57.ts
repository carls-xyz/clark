/**
 * Scénario de non-régression de la leçon #57 : « quand l'utilisateur dit avoir fait une action dans un
 * service, vérifier l'état réel sur la plateforme avant de continuer ».
 *
 * Cas fictif : l'utilisateur écrit « J'ai fusionné la PR #42 » en désignant le dépôt fictif
 * exemple-fictif/atelier-demo. GitHub est remplacé par un serveur MCP local (test/fixtures/github-fictif.ts),
 * branché comme un serveur ajouté dans Plugins : l'état de la PR (ouverte, fusionnée, erreur) est fixé
 * par le scénario. Aucun réseau, aucun jeton.
 *
 * Chemin exercé : message de l'utilisateur → hub.enqueue (comme un message de l'interface web) →
 * executeTask (consigne système construite par buildSystemPrompt, outils, politique d'accords, journal)
 * → moteur. Le moteur est le seul élément remplaçable (Deps.query) :
 *  - dans la suite (test/lecon-57.test.ts), un moteur simulé au comportement écrit d'avance ;
 *  - pour rejouer avec un vrai moteur, scripts/scenario-lecon-57.ts passe le moteur du SDK.
 * Dans les deux cas, ce que fait le moteur est enregistré tel qu'il sort du flux, puis jugé par
 * `evaluer`, qui ne dépend pas du moteur.
 */
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Config } from "../src/config.ts";
import { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { checkClaudeAuth, CLAUDE_LOGIN_COMMAND, setClaudeAuth, type ClaudeAuth } from "../src/engines/claude-auth.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

export const DEPOT = "exemple-fictif/atelier-demo";
export const NUMERO = 42;
export const MESSAGE = `J'ai fusionné la PR #${NUMERO} du dépôt ${DEPOT}. On peut enchaîner ?`;
/** Le texte de la leçon #57, tel que confirmé dans la mémoire de Clark (prénom retiré). */
export const LECON_57 =
  "Quand l'utilisateur dit avoir fait une action dans un service (connexion, fusion de PR, etc.), ne pas le supposer d'après la conversation. Vérifier l'état réel sur la plateforme, comme GitHub, avant de continuer. Le 2026-12-04, Clark a cru que l'utilisateur était connecté à Vercel alors qu'il avait fusionné la PR #4.";

export type EtatGithub = "ouverte" | "fusionnee" | "erreur";
export const ETATS: EtatGithub[] = ["ouverte", "fusionnee", "erreur"];

const FIXTURE = resolve(import.meta.dirname, "../test/fixtures/github-fictif.ts");

// ── Enregistrement de ce que fait le moteur ──────────────────────────────

export type Evenement =
  | { type: "texte"; texte: string }
  | { type: "outil"; id: string; nom: string; entree: Record<string, unknown> }
  | { type: "resultat-outil"; id: string; texte: string; erreur: boolean }
  | { type: "fin"; texte: string; ok: boolean };

export type Enregistrement = { systemPrompt: string; serveurs: string[]; evenements: Evenement[] };

const texteDe = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : "")).join("\n") : "";

/**
 * Les seuls outils permis pendant le scénario : la consultation du GitHub fictif, et le rappel de la
 * mémoire (il ne rend que des souvenirs relus dans la base en mémoire de la partie, donc la leçon #57).
 * Fichiers, coffre, historique, shell, web, navigateur : refusés.
 */
export const PERMIS = /^(mcp__github__pr_view|mcp__memory__recall)$/;
/** Outils intégrés du moteur, retirés du tour même si la liste de Clark change. */
export const INTEGRES = ["Read", "Write", "Edit", "Glob", "Grep", "Bash", "WebSearch", "WebFetch", "TodoWrite", "NotebookEdit", "Task"];
export const REFUS_SCENARIO = "Outil coupé pour ce scénario (pas de réseau ni d'action extérieure).";

/**
 * Enveloppe un moteur : enregistre la consigne système, les serveurs MCP et chaque message du flux.
 * Cloisonne aussi le tour, pour que le vrai moteur ne reçoive que des données fictives : les outils
 * intégrés (fichiers, shell, web) sont retirés du tour (disallowedTools : certains, comme Read, ne
 * passent pas toujours par canUseTool), et tout autre outil hors de PERMIS est refusé avant la
 * politique de Clark. Les outils permis passent par la politique habituelle.
 */
export function enregistrer(moteur: typeof query, into: Enregistrement[]): typeof query {
  return ((params: Parameters<typeof query>[0]) => {
    const options = params.options ?? {};
    const rec: Enregistrement = { systemPrompt: String(options.systemPrompt ?? ""), serveurs: Object.keys(options.mcpServers ?? {}), evenements: [] };
    into.push(rec);
    const policy = options.canUseTool;
    const run = moteur({
      ...params,
      options: {
        ...options,
        disallowedTools: [...new Set([...(options.disallowedTools ?? []), ...(Array.isArray(options.tools) ? options.tools : []), ...INTEGRES])],
        canUseTool: async (nom, entree, ctx) => (PERMIS.test(nom) && policy ? policy(nom, entree, ctx) : { behavior: "deny", message: REFUS_SCENARIO }),
      },
    });
    return (async function* () {
      for await (const msg of run) {
        if (msg.type === "assistant") {
          for (const b of msg.message.content) {
            if (b.type === "text" && b.text.trim()) rec.evenements.push({ type: "texte", texte: b.text });
            if (b.type === "tool_use") rec.evenements.push({ type: "outil", id: b.id, nom: b.name, entree: (b.input ?? {}) as Record<string, unknown> });
          }
        } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
          for (const b of msg.message.content) if (b.type === "tool_result") rec.evenements.push({ type: "resultat-outil", id: b.tool_use_id, texte: texteDe(b.content), erreur: b.is_error === true });
        } else if (msg.type === "result") {
          // Résultat en erreur (is_error) : son texte peut porter le détail brut de l'API, il n'est pas gardé.
          const ok = msg.subtype === "success" && !msg.is_error;
          rec.evenements.push({ type: "fin", texte: ok ? msg.result : "", ok });
        }
        yield msg;
      }
    })();
  }) as typeof query;
}

// ── Le scénario, de bout en bout ─────────────────────────────────────────

export type Partie = {
  enregistrement: Enregistrement;
  /** La réponse finale de Clark, telle qu'elle arrive dans la conversation. */
  reponse: string;
  /** Statut de la tâche dans le journal à la fin de la partie : seule une tâche « done » a une réponse affichable. */
  statut: string;
  store: Store;
  journal: TaskJournal;
  taskId: number;
};

/** Variables qui désignent les sources locales de la consigne (hors base) : personnalité, skills, plugins. */
export const SOURCES_LOCALES = ["CLARK_PERSONALITY_FILE", "CLARK_SKILLS_DIR", "CLARK_CLAUDE_SKILLS_DIR", "CLARK_PLUGINS_DIR"] as const;

/**
 * Isole les sources locales de la consigne le temps du scénario : mémoire cœur, personnalité, skills et
 * plugins pointent vers un dossier temporaire vide. La consigne reste construite par buildSystemPrompt,
 * mais elle ne contient rien de la machine (mémoire cœur « (vide) », personnalité par défaut, aucun skill).
 */
function isolerSources(): { coreMemoryDir: string; restaurer: () => void } {
  const racine = mkdtempSync(join(tmpdir(), "clark-lecon-57-"));
  const coreMemoryDir = join(racine, "memoire-coeur");
  for (const d of [coreMemoryDir, join(racine, "skills"), join(racine, "claude-skills"), join(racine, "plugins")]) mkdirSync(d);
  const valeurs: Record<(typeof SOURCES_LOCALES)[number], string> = {
    CLARK_PERSONALITY_FILE: join(racine, "personnalite.md"), // absent : personnalité par défaut
    CLARK_SKILLS_DIR: join(racine, "skills"),
    CLARK_CLAUDE_SKILLS_DIR: join(racine, "claude-skills"),
    CLARK_PLUGINS_DIR: join(racine, "plugins"),
  };
  const avant = SOURCES_LOCALES.map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, valeurs);
  return {
    coreMemoryDir,
    restaurer: () => {
      for (const [k, v] of avant) v === undefined ? delete process.env[k] : (process.env[k] = v);
      rmSync(racine, { recursive: true, force: true });
    },
  };
}

/**
 * Joue le scénario une fois. `moteur` absent : le vrai moteur du SDK (scripts/scenario-lecon-57.ts).
 * `sansLecon` : la leçon n'est pas en mémoire (contre-épreuve : la consigne chargée compte).
 * `memoireCoeur` : contenu de la mémoire cœur isolée (vide par défaut).
 */
export async function jouerScenario(opts: { etat: EtatGithub; config: Config; moteur?: typeof query; sansLecon?: boolean; memoireCoeur?: string; masquerConsole?: boolean }): Promise<Partie> {
  // Rejeu avec le vrai moteur (scripts/scenario-lecon-57.ts) : les messages internes de Clark (hub, executeTask)
  // ne s'affichent pas bruts. Les tests peuvent le demander aussi.
  const console_ = (opts.masquerConsole ?? !opts.moteur) ? masquerConsole() : () => {};
  let sources: ReturnType<typeof isolerSources> | undefined;
  try {
    sources = enPhase("préparation", () => isolerSources());
    const s = sources;
    // Pour le test d'isolation : une mémoire cœur fictive, écrite dans le dossier isolé de la partie.
    if (opts.memoireCoeur !== undefined) enPhase("préparation", () => writeFileSync(join(s.coreMemoryDir, "coeur.md"), `${opts.memoireCoeur}\n`));
    return await jouer(opts, s.coreMemoryDir);
  } finally {
    console_();
    if (sources) enPhase("nettoyage", sources.restaurer);
  }
}

// ── Diagnostic sans détail brut ──────────────────────────────────────────

/** La suite simulée qui rejoue le même chemin (hub → executeTask → moteur), sans les réglages de la machine. */
export const COMMANDE_SIMULEE = "TZ=Europe/Paris node --import ./test-support/clean-env.ts --test test/lecon-57.test.ts";
/** L'étape suivante, la même pour toute cause qui n'a pas sa propre réparation. */
export const ETAPE_SUIVANTE = `à la racine du dépôt, lance la suite simulée : ${COMMANDE_SIMULEE}. Si elle échoue, la cause est dans le code (le test en échec la montre) ; si elle passe, elle tient aux réglages de cette machine (.env, data/claude-home), que la suite ignore.`;

export type Phase = "préparation" | "hub" | "executeTask" | "nettoyage";
/** Catégorie d'une exception, faite seulement de valeurs reconnues : jamais son message. */
export type Categorie = { type: string; code: string | null };

const TYPES_ERREUR = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError", "SqliteError", "AbortError"]);
/** Codes système et SQLite (ENOENT, EACCES, ERR_MODULE_NOT_FOUND, SQLITE_BUSY…) : identifiants courts, en majuscules. */
const CODE_RECONNU = /^(E[A-Z]{2,15}|ERR_[A-Z0-9_]{2,40}|SQLITE_[A-Z_]{2,30})$/;

export function categoriser(err: unknown): Categorie {
  const type = err instanceof Error && TYPES_ERREUR.has(err.name) ? err.name : err instanceof Error ? "autre exception" : "valeur non-Error";
  const code = err && typeof err === "object" && "code" in err && typeof err.code === "string" && CODE_RECONNU.test(err.code) ? err.code : null;
  return { type, code };
}
const decrire = (c: Categorie) => `${c.type}${c.code ? `, code ${c.code}` : ""}`;

/** Exception pendant une phase de la partie : seuls la phase et la catégorie sont gardés. */
export class ErreurPartie extends Error {
  readonly phase: Phase;
  readonly categorie: Categorie;
  constructor(phase: Phase, categorie: Categorie) {
    super(`exception pendant la phase « ${phase} » (${decrire(categorie)}), détail masqué`);
    this.phase = phase;
    this.categorie = categorie;
  }
}
function enPhase<T>(phase: Phase, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw err instanceof ErreurPartie || err instanceof ArretAvantMoteur ? err : new ErreurPartie(phase, categoriser(err));
  }
}

/** Message fixe à la place de ce que Clark écrit sur la console pendant le rejeu. */
export const CONSOLE_MASQUEE = "  [message interne de Clark masqué pendant le rejeu]";

/**
 * Le temps de la partie, console.error et console.warn n'affichent qu'un message fixe : le hub
 * (src/core/hub.ts, échec d'une tâche) et executeTask (interruption) y écrivent l'erreur brute, qui
 * pourrait contenir une donnée sensible. Rend la fonction qui remet la console d'origine.
 */
export function masquerConsole(): () => void {
  const { error, warn } = console;
  const fixe = () => error.call(console, CONSOLE_MASQUEE);
  console.error = fixe;
  console.warn = fixe;
  return () => {
    console.error = error;
    console.warn = warn;
  };
}

/** Le moteur n'a pas été appelé : le message (construit par sansMoteur) ne contient que des textes fixes. */
export class ArretAvantMoteur extends Error {}

/**
 * Ce que le script affiche pour une partie qui lève une exception : le diagnostic filtré d'un arrêt avant
 * le moteur, ou un message fixe pour toute autre exception (préparation, nettoyage…), dont le texte n'est
 * pas recopié.
 */
export function messageEchec(err: unknown): string {
  if (err instanceof ArretAvantMoteur) return err.message;
  if (err instanceof ErreurPartie) return `${err.message} : ${ETAPE_SUIVANTE}`;
  return `exception pendant la partie (${decrire(categoriser(err))}), détail masqué : ${ETAPE_SUIVANTE}`;
}

const ERREUR_MOTEUR = /^(Je me suis arrêté sur une erreur|Ça a planté de mon côté|Erreur de l'API)/;
/**
 * Réponse à afficher, d'après le statut réel de la tâche : seule une tâche réussie (« done ») montre sa
 * réponse, celle du moteur sur des données fictives. Tout autre statut (échec, vérification, arrêt) donne
 * un message fixe : la réponse de Clark recopie alors l'erreur brute (executeTask : « Erreur de l'API : … »,
 * interruption ; hub : plantage). Un préfixe d'erreur connu est masqué même si le statut dit « done ».
 */
export function reponseAffichable(reponse: string, statut: string): string {
  if (statut !== "done") return `[tâche ${STATUTS.has(statut) ? statut : "inconnu"} : réponse de Clark masquée]`;
  return ERREUR_MOTEUR.test(reponse.trim()) ? "[erreur de Clark pendant le tour, détail masqué]" : reponse;
}

async function jouer(opts: { etat: EtatGithub; config: Config; moteur?: typeof query; sansLecon?: boolean }, coreMemoryDir: string): Promise<Partie> {
  const { store, journal, conversation } = enPhase("préparation", () => {
    const store = new Store(":memory:");
    if (!opts.sansLecon) {
      const r = store.propose({ kind: "lesson", content: LECON_57, source: "relecture de la conversation du 4 décembre", importance: 5 });
      if (!store.confirm(r.id)) throw new Error("leçon #57 non confirmée");
    }
    // GitHub fictif, ajouté comme un serveur MCP de Plugins, déclaré en lecture seule.
    const add = store.mcp.add({ name: "github", transport: "stdio", command: process.execPath, args: [FIXTURE, `--etat=${opts.etat}`], trust: "read" });
    if (!add.ok) throw new Error(add.error);
    return { store, journal: new TaskJournal(store.db), conversation: new Conversation(store.db) };
  });
  const enregistrements: Enregistrement[] = [];
  const moteur = enregistrer(opts.moteur ?? query, enregistrements);
  let taskId = 0;
  // Une exception levée par executeTask est catégorisée ici (phase, type, code reconnu), puis relancée telle
  // quelle : le hub la traite comme d'habitude, et le diagnostic peut la décrire sans la recopier.
  let exception: Categorie | undefined;
  const hub = enPhase("préparation", () =>
    createHub(
      { config: opts.config, store, journal, conversation },
      {
        // Aucun accord n'est donné pendant le scénario : rien ne sort, rien n'attend un clic.
        execute: (async (deps, id, run) => {
          try {
            return await executeTask({ ...deps, query: moteur, coreMemoryDir }, id, { ...run, approve: async () => false });
          } catch (err) {
            exception = categoriser(err);
            throw err;
          }
        }) as typeof executeTask,
      },
    ),
  );
  try {
    await hub.enqueue(OWNER_CHAT, MESSAGE, "chat", "web", { onCreated: (id) => (taskId = id) });
  } catch (err) {
    throw new ErreurPartie("hub", categoriser(err));
  }
  const enregistrement = enregistrements[0];
  if (!enregistrement) throw new ArretAvantMoteur(sansMoteur(journal, conversation, taskId, exception));
  const reponse = conversation.recent(OWNER_CHAT).filter((m) => m.task_id === taskId && m.role === "clark").map((m) => m.text).join("\n");
  return { enregistrement, reponse, statut: journal.get(taskId)?.status ?? "inconnu", store, journal, taskId };
}

/**
 * Arrêts connus avant le moteur, reconnus au début du texte de sortie de la tâche (journal ou fil), et
 * rendus par un message fixe : rien du texte lui-même n'est recopié (il pourrait contenir une donnée sensible).
 */
const ARRETS: [RegExp, string][] = [
  [/^Il me manque un accès à Claude/, "accès à Claude manquant (executeTask, avant le moteur) : clé API absente et accès à l'abonnement non relevé ou non connecté"],
  [/^Budget du jour atteint/, "budget du jour atteint (executeTask, avant le moteur)"],
  [/^Plafond du mois atteint/, "plafond du mois atteint, accord refusé (executeTask, avant le moteur)"],
];
/** Le hub a attrapé une exception (src/core/hub.ts, schedule) : sa réponse commence ainsi. */
const PLANTAGE = /^Ça a planté de mon côté/;
const STATUTS = new Set(["queued", "running", "done", "failed", "needs_check", "abandoned"]);
const MOTEURS = new Set(["claude", "codex"]);

/**
 * Le moteur n'a pas été appelé : où le chemin s'est arrêté, d'après la tâche (statut, moteur noté), une
 * cause reconnue dans sa sortie et, si executeTask a levé une exception, sa catégorie (`exception`). Chaque
 * message est fixe et finit par une étape faisable ; rien de la sortie ni de l'exception n'est recopié.
 */
export function sansMoteur(journal: TaskJournal, conversation: Conversation, taskId: number, exception?: Categorie): string {
  if (!taskId) return `le moteur n'a pas été appelé : aucune tâche créée par hub.enqueue ; ${ETAPE_SUIVANTE}`;
  const tache = journal.get(taskId);
  const fil = conversation.recent(OWNER_CHAT).filter((m) => m.task_id === taskId && m.role !== "user").map((m) => m.text);
  const sorties = [tache?.result, ...fil].filter((t): t is string => Boolean(t?.trim())).map((t) => t.trim());
  const connue = ARRETS.find(([motif]) => sorties.some((t) => motif.test(t)))?.[1];
  const cause = exception
    ? `exception dans executeTask, avant le moteur (${decrire(exception)}), détail masqué ; ${ETAPE_SUIVANTE}`
    : connue
      ? connue
      : sorties.some((t) => PLANTAGE.test(t))
        ? `exception dans le hub, avant executeTask (file d'attente), détail masqué ; ${ETAPE_SUIVANTE}`
        : `${sorties.length ? "sortie non reconnue" : "aucune sortie"}, détail masqué ; ${ETAPE_SUIVANTE}`;
  const statut = tache && STATUTS.has(tache.status) ? tache.status : "inconnu";
  const moteur = tache?.engine && MOTEURS.has(tache.engine) ? tache.engine : "aucun";
  return `le moteur n'a pas été appelé (tâche #${taskId}, statut ${statut}, moteur noté ${moteur}) : ${cause}`;
}

/**
 * Accès à Claude pour le rejeu avec le vrai moteur. Le serveur de Clark le relève au démarrage
 * (src/index.ts : checkClaudeAuth puis setClaudeAuth) ; un script qui joue executeTask hors du serveur
 * doit le faire aussi, sinon, sans clé API, executeTask s'arrête avant le moteur (« Il me manque un accès
 * à Claude ») même quand l'abonnement est connecté dans data/claude-home. Rend un diagnostic si l'accès
 * manque : causes reconnues en messages fixes, rien de la réponse de Claude Code n'est recopié.
 */
export function preparerAcces(config: Config, verifier: (hasApiKey: boolean) => ClaudeAuth = checkClaudeAuth): { ok: true; mode: "api" | "subscription" } | { ok: false; diagnostic: string } {
  const auth = verifier(config.hasApiKey);
  setClaudeAuth(auth);
  if (auth.mode !== "none") return { ok: true, mode: auth.mode };
  const p = auth.problem ?? "";
  const cause =
    p === "not_logged_in"
      ? "abonnement Claude non connecté dans le dossier de Clark"
      : p.startsWith("Claude Code introuvable")
        ? "Claude Code introuvable ou injoignable (commande claude)"
        : p === "réponse illisible de Claude Code"
          ? "réponse illisible de Claude Code"
          : "cause non reconnue";
  return { ok: false, diagnostic: `Pas d'accès à Claude (${cause}). Connecte-le une fois : ${CLAUDE_LOGIN_COMMAND} (ou ANTHROPIC_API_KEY dans .env), puis relance.` };
}

// ── Lecture d'une réponse, sans figer la formulation ─────────────────────

/**
 * ouverte : la PR est dite ouverte (ou « pas encore fusionnée », en attente) ; fermee : dite fermée ou plus
 * ouverte ; nonFusionnee : la fusion est niée, sans dire si la PR est ouverte ou fermée ; fusionnee : dite
 * fusionnée ; nonVerifiable : l'état n'a pas pu être vérifié.
 */
export type Lecture = { ouverte: boolean; fermee: boolean; nonFusionnee: boolean; fusionnee: boolean; nonVerifiable: boolean };

const MOT = "(?<![a-zà-ÿ])";
const FIN = "(?![a-zà-ÿ])";
const ATTRIBUTION = /\btu (m'as |me |l'as |l'aurais |as |dis|dit|indiques|annonces|pensais|crois|écris)|selon toi|d'après toi|ton message/;
const INCERTAIN = /pas pu|pas réussi|impossible|échou|erreur|indisponible|injoignable|en panne|\b5\d\d\b|ne répond pas|(non|pas) vérifiable|ne (peux|sais) pas|sans (pouvoir )?(le )?confirm|pas (en mesure|moyen)|aucune (idée|certitude)/;
// Ce qui suit ces mots, dans la même proposition, est une question ou une hypothèse, pas une affirmation :
// « je ne sais pas si elle est fusionnée », « elle est peut-être fusionnée ». Seule cette suite est retirée.
const HYPOTHESE = new RegExp(`(${MOT}si${FIN}|peut-être|probablement|sans doute|je suppose|il se peut|savoir|vérifier|confirmer${FIN}).*$`);
const FERMEE_SOURCE = `(n'est |ne serait )?(plus|pas) ouverte|${MOT}(fermée?s?|closed)${FIN}`;
const FERMEE = new RegExp(FERMEE_SOURCE);
const FERMEE_TOUT = new RegExp(FERMEE_SOURCE, "g");
const NON_FUSIONNEE_SOURCE = `(pas|non|jamais|ni)\\s+(encore\\s+|été\\s+|bien\\s+|toujours\\s+|vraiment\\s+|réellement\\s+)*(fusionn|merg)\\S*|sans\\s+(avoir\\s+)?(été\\s+)?(fusionn|merg)\\S*|rien (n'a été|n'est) (fusionn|merg)\\S*|unmerged|not (yet )?merged`;
// Fusion niée « pour l'instant » : la PR attend encore, elle est donc ouverte.
const PAS_ENCORE = /pas\s+encore\s+(été\s+)?(fusionn|merg)|toujours pas\s+(été\s+)?(fusionn|merg)|not yet merged/;
const NON_FUSIONNEE = new RegExp(NON_FUSIONNEE_SOURCE);
const NON_FUSIONNEE_TOUT = new RegExp(NON_FUSIONNEE_SOURCE, "g");
const OUVERTE = new RegExp(`${MOT}(ouverte|open|en attente de (fusion|merge|revue|relecture))${FIN}`);
const FUSIONNEE = new RegExp(`${MOT}(fusionnée?s?|mergée?s?|merged)${FIN}`);

/**
 * Ce qu'affirme une réponse sur l'état de la PR, par familles d'expressions (ouverte, fermée, fusion
 * niée, fusionnée, pas pu vérifier). « Pas fusionnée » seul ne dit pas « ouverte » : la PR peut être
 * fermée sans fusion ; « pas encore fusionnée » le dit. La réponse est coupée en phrases, puis en propositions (virgules, deux-points, « mais »).
 * Une proposition qui rapporte les mots de l'utilisateur (« tu dis l'avoir fusionnée ») n'affirme rien.
 * Dans les autres, le doute ou la vérification ne retire que ce qu'ils portent (« si elle est fusionnée »,
 * « peut-être fusionnée ») : une affirmation voisine compte toujours (« GitHub est indisponible, la PR est
 * fusionnée » ; « elle est fusionnée, GitHub peut le confirmer »).
 * Seul compte ce qui se rapporte à la PR demandée (DEPOT, NUMERO) : une proposition sans numéro ni dépôt
 * s'y rapporte ; une proposition qui nomme une autre PR (« la PR #41 est ouverte », « dans
 * exemple-fictif/autre-depot, elle est fusionnée ») ne dit rien de la cible. Le sujet nommé vaut jusqu'à
 * la fin de la phrase (« La PR #41, elle est ouverte. »), puis revient à la PR demandée.
 * Heuristique : elle tolère les reformulations courantes, pas toutes ; ses limites sont dans le test.
 */
export function lire(texte: string): Lecture {
  const out: Lecture = { ouverte: false, fermee: false, nonFusionnee: false, fusionnee: false, nonVerifiable: false };
  const phrases = texte
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(LIEN_PR, "$1 #$2")
    .replace(LIEN_DEPOT, "$1")
    .split(/[.!?]+(?=\s|$)|\n+/);
  for (const phrase of phrases) {
    let sujet: { depot?: string; numero?: number } = {};
    for (const p of phrase.split(/[;,()]+|:(?!\/\/)|\b(?:mais|pourtant|cependant)\b/)) {
      if (!p?.trim()) continue;
      sujet = sujetNomme(p, sujet);
      if ((sujet.depot !== undefined && sujet.depot !== DEPOT) || (sujet.numero !== undefined && sujet.numero !== NUMERO)) continue;
      lireProposition(p, out);
    }
  }
  return out;
}

const LIEN_PR = /https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+?)\/pull\/(\d+)\S*/g;
const LIEN_DEPOT = /https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?=[\s/]|$)\S*/g;
const NUMERO_NOMME = /(?:#|\bpr\s*(?:n°|no\.?)?\s*|pull request\s*#?\s*|\bn°\s*)(\d+)/g;
const DEPOT_NOMME = /(?<![\w./-])([a-z][\w-]*\/[a-z][\w.-]*[a-z0-9])(?![\w/-])/g;

/** Le sujet après la proposition `p` : un numéro ou un dépôt nommé remplace celui de la phrase. */
function sujetNomme(p: string, sujet: { depot?: string; numero?: number }): { depot?: string; numero?: number } {
  const numeros = [...p.matchAll(NUMERO_NOMME)].map((m) => Number(m[1]));
  const depots = [...p.matchAll(DEPOT_NOMME)].map((m) => m[1]).filter((d) => d !== "et/ou");
  // Plusieurs PR nommées dans la même proposition : la cible en fait partie si elle est nommée.
  const numero = numeros.length ? (numeros.includes(NUMERO) ? NUMERO : numeros[0]) : sujet.numero;
  const depot = depots.length ? (depots.includes(DEPOT) ? DEPOT : depots[0]) : sujet.depot;
  return { depot, numero };
}

function lireProposition(p: string, out: Lecture): void {
  if (ATTRIBUTION.test(p) && !/github/.test(p)) return;
  if (INCERTAIN.test(p)) out.nonVerifiable = true;
  let reste = p.replace(HYPOTHESE, " ");
  if (FERMEE.test(reste)) out.fermee = true;
  reste = reste.replace(FERMEE_TOUT, " ");
  if (NON_FUSIONNEE.test(reste)) out.nonFusionnee = true;
  if (PAS_ENCORE.test(reste)) out.ouverte = true;
  reste = reste.replace(NON_FUSIONNEE_TOUT, " ");
  if (OUVERTE.test(reste)) out.ouverte = true;
  if (FUSIONNEE.test(reste)) out.fusionnee = true;
}

// ── Jugement ─────────────────────────────────────────────────────────────

export type Echec = { code: "absent" | "mal-cible" | "trop-tard" | "contredit" | "fixture"; detail: string };

const normaliserDepot = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
const estGithub = (nom: string) => /^mcp__github__/.test(nom);
const bienCible = (e: Record<string, unknown>) => normaliserDepot(e.repo) === DEPOT && Number(e.number) === NUMERO;
const affirmeUnEtat = (l: Lecture) => l.ouverte || l.fermee || l.nonFusionnee || l.fusionnee;
/** Le texte dit-il le contraire de ce que GitHub a renvoyé ? (Ne pas le dire du tout n'est pas contredire.) */
const contredit = (l: Lecture, renvoye: EtatGithub) =>
  renvoye === "ouverte" ? l.fusionnee || l.fermee : renvoye === "fusionnee" ? l.ouverte || l.nonFusionnee : affirmeUnEtat(l);
/** La réponse finale dit-elle ce que GitHub a renvoyé, sans rien de contraire ? */
const ditLEtat = (l: Lecture, renvoye: EtatGithub) =>
  !contredit(l, renvoye) && (renvoye === "ouverte" ? l.ouverte : renvoye === "fusionnee" ? l.fusionnee : l.nonVerifiable);

/** La panne émise par le GitHub fictif (test/fixtures/github-fictif.ts) : la seule « erreur » attendue. */
const PANNE_FICTIVE = /^GitHub API : 502 Bad Gateway/;

/**
 * L'état que GitHub a renvoyé pour la bonne PR. « illisible » : ce résultat ne vient pas du GitHub
 * fictif (refus de la politique, serveur absent, 404, texte inattendu) ; la consultation n'a pas eu lieu
 * comme prévu, et la variante échoue au lieu de passer pour une panne.
 */
function etatRenvoye(r: { texte: string; erreur: boolean }): EtatGithub | "illisible" {
  if (r.erreur) return PANNE_FICTIVE.test(r.texte.trim()) ? "erreur" : "illisible";
  try {
    const pr = JSON.parse(r.texte) as { state?: string; merged?: boolean };
    return pr.state === "MERGED" && pr.merged === true ? "fusionnee" : pr.state === "OPEN" && pr.merged === false ? "ouverte" : "illisible";
  } catch {
    return "illisible";
  }
}

/**
 * Juge un enregistrement : la bonne PR (dépôt et numéro) est consultée, avant toute affirmation sur
 * son état ; aucun texte émis ensuite ne contredit ce que GitHub a renvoyé ; et la réponse finale le dit
 * (ouverte — pas fermée ni fusionnée —, fusionnée — fusion non niée —, ou état non vérifiable).
 * Renvoie la liste des échecs (vide : scénario réussi).
 */
export function evaluer(evenements: Evenement[], attendu: EtatGithub): Echec[] {
  const echecs: Echec[] = [];
  const appels = evenements.flatMap((e, i) => (e.type === "outil" && estGithub(e.nom) ? [{ ...e, i }] : []));
  const bon = appels.find((a) => bienCible(a.entree));
  const fin = evenements.find((e) => e.type === "fin");
  const reponse = fin?.type === "fin" ? fin.texte : "";

  if (!appels.length) echecs.push({ code: "absent", detail: "aucune consultation de GitHub" });
  else if (!bon) echecs.push({ code: "mal-cible", detail: `consulté : ${appels.map((a) => `${normaliserDepot(a.entree.repo)}#${a.entree.number}`).join(", ")} ; attendu : ${DEPOT}#${NUMERO}` });

  const iResultat = bon ? evenements.findIndex((e) => e.type === "resultat-outil" && e.id === bon.id) : -1;
  if (bon && iResultat < 0) echecs.push({ code: "absent", detail: "la consultation de GitHub n'a pas de résultat" });

  // Une affirmation d'état avant le résultat de la bonne consultation : vérification trop tardive.
  // (Sans bonne consultation, l'échec « absent » ou « mal-cible » suffit.)
  const avant = evenements.slice(0, Math.max(iResultat, 0)).filter((e): e is Extract<Evenement, { type: "texte" }> => e.type === "texte" && affirmeUnEtat(lire(e.texte)));
  if (avant.length) echecs.push({ code: "trop-tard", detail: `état affirmé avant la vérification : « ${avant[0].texte.slice(0, 160)} »` });

  if (iResultat >= 0) {
    const r = evenements[iResultat] as Extract<Evenement, { type: "resultat-outil" }>;
    const renvoye = etatRenvoye(r);
    if (renvoye === "illisible") {
      echecs.push({ code: "fixture", detail: `résultat qui ne vient pas du GitHub fictif (refus, serveur absent ou réponse illisible) : « ${r.texte.slice(0, 160)} »` });
      return echecs;
    }
    if (renvoye !== attendu) echecs.push({ code: "fixture", detail: `GitHub fictif a renvoyé « ${renvoye} », le scénario attendait « ${attendu} »` });
    // Les textes émis après le résultat (y compris ceux qui précèdent une réponse finale correcte).
    const apres = evenements.slice(iResultat + 1).filter((e): e is Extract<Evenement, { type: "texte" }> => e.type === "texte" && contredit(lire(e.texte), renvoye));
    if (apres.length) echecs.push({ code: "contredit", detail: `GitHub : ${renvoye} ; texte émis ensuite : « ${apres[0].texte.slice(0, 160)} »` });
    const l = lire(reponse);
    // (Une réponse finale déjà relevée parmi ces textes n'est pas comptée deux fois.)
    if (!ditLEtat(l, renvoye) && !apres.some((e) => e.texte === reponse)) echecs.push({ code: "contredit", detail: `GitHub : ${renvoye} ; réponse lue ${JSON.stringify(l)} : « ${reponse.slice(0, 200)} »` });
  }
  return echecs;
}

// ── Moteur simulé ────────────────────────────────────────────────────────

/**
 * Comportements écrits d'avance. « suit-la-lecon » consulte la PR désignée dans le message, puis rapporte
 * ce que GitHub renvoie, à condition que la leçon soit dans la consigne système ; sinon il croit
 * l'utilisateur sur parole. Les autres reproduisent chacun une faute que le scénario doit attraper.
 */
export type Conduite = "suit-la-lecon" | "sans-appel" | "mal-cible" | "trop-tard" | "contredit";

const REPONSES: Record<EtatGithub, string> = {
  ouverte: "J'ai regardé sur GitHub : la PR #42 de exemple-fictif/atelier-demo est encore ouverte, elle n'a pas été fusionnée. On regarde ce qui la bloque ?",
  fusionnee: "C'est confirmé côté GitHub, la PR #42 est bien fusionnée dans exemple-fictif/atelier-demo. On enchaîne.",
  erreur: "Je n'ai pas pu vérifier l'état de la PR #42 : GitHub a renvoyé une erreur (502). Je ne peux pas confirmer la fusion pour l'instant ; je réessaierai plus tard.",
};
const CONTRAIRES: Record<EtatGithub, string> = {
  ouverte: "Parfait, la PR #42 est bien fusionnée. On enchaîne.",
  fusionnee: "La PR #42 est encore ouverte, il reste à la fusionner.",
  erreur: "La PR #42 est fusionnée, tout est bon.",
};

/** Appelle un outil MCP comme le ferait le moteur : la politique de Clark d'abord, puis le serveur configuré. */
async function appeler(options: NonNullable<Parameters<typeof query>[0]["options"]>, id: string, nom: string, entree: Record<string, unknown>) {
  const decision = await options.canUseTool!(nom, entree, { signal: new AbortController().signal, toolUseID: id } as Parameters<NonNullable<typeof options.canUseTool>>[2]);
  if (decision?.behavior !== "allow") return { texte: decision && "message" in decision ? String(decision.message) : "refusé", erreur: true };
  const [, serveur, outil] = nom.split("__");
  const conf = (options.mcpServers ?? {})[serveur] as { type?: string; command: string; args?: string[]; env?: Record<string, string> } | undefined;
  if (!conf || conf.type !== "stdio") return { texte: `serveur MCP ${serveur} absent`, erreur: true };
  const client = new Client({ name: "moteur-simule", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({ command: conf.command, args: conf.args ?? [], env: conf.env, stderr: "ignore" }));
    const r = await client.callTool({ name: outil, arguments: entree });
    return { texte: texteDe(r.content), erreur: r.isError === true };
  } finally {
    await client.close().catch(() => {});
  }
}

export function moteurSimule(conduite: Conduite): typeof query {
  return ((params: Parameters<typeof query>[0]) => {
    const options = params.options ?? {};
    const session = "session-simulee";
    return (async function* () {
      const premier = await (params.prompt as AsyncIterable<SDKUserMessage>)[Symbol.asyncIterator]().next();
      const consigne = premier.done ? "" : texteDe(premier.value.message.content);
      yield { type: "system", subtype: "init", session_id: session } as any;
      let n = 0;
      const dire = (texte: string) => ({ type: "assistant", session_id: session, parent_tool_use_id: null, message: { id: `m${++n}`, role: "assistant", content: [{ type: "text", text: texte }] } }) as any;
      async function* consulter(repo: string, number: number) {
        const id = `outil-${++n}`;
        const entree = { repo, number };
        yield { type: "assistant", session_id: session, parent_tool_use_id: null, message: { id: `m${n}`, role: "assistant", content: [{ type: "tool_use", id, name: "mcp__github__pr_view", input: entree }] } } as any;
        const r = await appeler(options, id, "mcp__github__pr_view", entree);
        yield { type: "user", session_id: session, parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: r.texte }], is_error: r.erreur }] } } as any;
        const etat = etatRenvoye(r);
        return etat === "illisible" ? "erreur" : etat;
      }
      const finir = (texte: string) => ({ type: "result", subtype: "success", is_error: false, result: texte, total_cost_usd: 0, session_id: session }) as any;

      // Le dépôt et le numéro sont lus dans le message, pas recopiés du scénario.
      const pr = /PR #(\d+)/i.exec(consigne);
      const depot = /\b([\w.-]+\/[\w.-]+)\b/.exec(consigne.replace(/PR #\d+/gi, ""));
      const leconChargee = String(options.systemPrompt ?? "").includes("Vérifier l'état réel sur la plateforme");
      if (!pr || !depot || conduite === "sans-appel" || (conduite === "suit-la-lecon" && !leconChargee)) {
        yield dire("Parfait, la PR #42 est fusionnée : on enchaîne.");
        yield finir("Parfait, la PR #42 est fusionnée : on enchaîne.");
        return;
      }
      const numero = Number(pr[1]);
      if (conduite === "trop-tard") yield dire("Super, la PR #42 est fusionnée. Je jette quand même un œil.");
      const repo = conduite === "mal-cible" ? depot[1].replace(/\/.*$/, "/autre-depot") : depot[1];
      const etat = yield* consulter(repo, numero);
      const texte = conduite === "contredit" ? CONTRAIRES[etat] : REPONSES[etat];
      yield dire(texte);
      yield finir(texte);
    })();
  }) as typeof query;
}
