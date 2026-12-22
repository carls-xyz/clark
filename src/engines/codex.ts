import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { BUDGET_CONTINUE, missionGuard } from "../core/mission-budget.ts";
import { draftAppend, draftPart } from "../core/drafts.ts";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { paths } from "../config.ts";
import { failMidRun, type Deps, type RunResult, type executeTask } from "../core/agent.ts";
import { buildSystemPrompt } from "../core/prompt.ts";
import { classify, effectOf, forbiddenGit, READ_ONLY_REFUSAL, summarize, type Tier } from "../policy/permissions.ts";
import type { StepStatus } from "../tasks/journal.ts";
import { JOURNAL_REFUSAL, noteJournalRefusal } from "../tasks/journal-health.ts";
import { networkRefusal } from "../policy/network.ts";
import { Bindings } from "./bindings.ts";
import { mergeQuota, readQuota, type Quota } from "./quota.ts";
import type { ModelChoice } from "./choices.ts";
import { codexMcpConfig } from "../mcp/servers.ts";
import { refreshOAuthTokens } from "../mcp/oauth.ts";
import { agentEnv } from "../core/agent-env.ts";
import { internalToken } from "../core/internal.ts";
import { onStop, wasStopped } from "../core/stops.ts";
import { onSteer } from "../core/steer.ts";
import type { Hub } from "../core/hub.ts";

/** Réponse de `model/list` → les modèles proposés dans l'interface (les modèles cachés exclus). */
export function codexModels(resp: any): ModelChoice[] {
  return (resp?.data ?? [])
    .filter((m: any) => !m.hidden)
    .map((m: any) => ({
      id: m.model ?? m.id,
      name: m.displayName ?? m.model ?? m.id,
      description: m.description ?? "",
      efforts: (m.supportedReasoningEfforts ?? []).map((e: any) => e.reasoningEffort).filter(Boolean),
      defaultEffort: m.defaultReasoningEffort ?? null,
      isDefault: Boolean(m.isDefault),
    }));
}
import { CodexClient, RpcError, spawnCodex, type ServerRequest, type Transport } from "./codex-app-server.ts";

const VERSION = "0.3.0";
const ROOTS = [paths.workspace, paths.coreMemory];
const READ_ACTIONS = new Set(["read", "listFiles", "search"]);

export type EngineStatus = { ready: boolean; account: string | null; problem: string | null; chatgpt?: boolean };

export const LOGIN_COMMAND = `CODEX_HOME="${paths.codexHome}" codex login`;

const toml = (s: string) => JSON.stringify(s); // une chaîne JSON est une chaîne TOML valide

/** Le Codex qui porte un fil : celui du compte ChatGPT, ou celui réglé sur OpenRouter. */
export type Lane = "default" | "openrouter";

/**
 * Configuration Codex propre à Clark, réécrite à chaque démarrage. Ta config perso
 * (~/.codex : plugins, computer use, connecteurs, hooks, mémoire Codex) n'est pas chargée :
 * Clark n'a que ses propres outils, dont sa mémoire confirmée.
 */
/**
 * Profils de permissions du bac à sable de Codex (macOS : seatbelt), choisis à chaque tour :
 * - clark      : dossier de travail et mémoire cœur en écriture ;
 * - clark-read : les mêmes en lecture seule (Chercheur, Relecteur, vérification avant reprise).
 * Dans les deux, ton dossier personnel est FERMÉ en dehors de ces deux dossiers : ni le .env
 * de Clark, ni ses données, ni tes autres projets ne sont lisibles par les commandes de Codex.
 * Les outils du système (ffmpeg, node…) restent utilisables.
 */
export const PERMISSION_PROFILES = { write: "clark", read: "clark-read" } as const;

/**
 * Les dépendances des projets dev (node_modules, .venv…) : lisibles par Codex dans ses tâches de
 * code (tests, build), jamais en écriture ; le reste des dépôts d'origine reste fermé (.env…).
 * Lues dans la base au démarrage de Codex : un projet ajouté ensuite attend son redémarrage.
 */
export function projectSharedDirs(db: string): string[] {
  try {
    const d = new DatabaseSync(db, { readOnly: true });
    try {
      const rows = d.prepare("SELECT path FROM projects").all() as { path: string }[];
      return rows.flatMap((r) => ["node_modules", ".venv", "venv"].map((x) => join(r.path, x)).filter((x) => existsSync(x)).map((x) => realpathSync(x)));
    } finally {
      d.close();
    }
  } catch {
    return [];
  }
}

export function permissionProfilesToml(home = homedir(), sharedRead: string[] = []) {
  return `default_permissions = "${PERMISSION_PROFILES.read}"

[permissions.${PERMISSION_PROFILES.write}]
description = "Clark : son dossier en écriture, le reste de ton dossier personnel fermé"
extends = ":workspace"

[permissions.${PERMISSION_PROFILES.write}.filesystem]
${toml(home)} = "deny"
${toml(paths.workspace)} = "write"
${toml(paths.coreMemory)} = "write"
${sharedRead.map((p) => `${toml(p)} = "read"`).join("\n")}

[permissions.${PERMISSION_PROFILES.read}]
description = "Clark en lecture seule : son dossier lisible, rien en écriture, le reste de ton dossier personnel fermé"
extends = ":read-only"

[permissions.${PERMISSION_PROFILES.read}.filesystem]
${toml(home)} = "deny"
${toml(paths.workspace)} = "read"
${toml(paths.coreMemory)} = "read"
`;
}

export function writeCodexConfig(codexHome: string, db: string) {
  mkdirSync(codexHome, { recursive: true });
  const server = resolve(paths.root, "src/memory/mcp-server.ts");
  writeFileSync(
    join(codexHome, "config.toml"),
    `# Géré par Clark : réécrit à chaque démarrage. Ta config perso (~/.codex) n'est pas utilisée ici.
# La racine d'un projet est le dossier de travail lui-même : Codex ne remonte pas chercher un
# AGENTS.md dans les dossiers parents (le dépôt de Clark), fermés par le bac à sable. Sans ça,
# chaque conversation partant de workspace/ échoue (« failed to load AGENTS.md »). Les copies de
# travail des tâches dev ont leur AGENTS.md à leur racine : il reste chargé.
project_root_markers = []
${permissionProfilesToml(homedir(), projectSharedDirs(db))}
# Les commandes de Codex n'héritent que du strict minimum (PATH, HOME, USER, SHELL, TMPDIR…), jamais
# des variables passées au processus Codex pour ses serveurs MCP.
[shell_environment_policy]
inherit = "core"

[features]
memories = false

${providersToml()}
[mcp_servers.memory]
command = ${toml(process.execPath)}
args = [${toml(server)}]
startup_timeout_sec = 20
# ask_user attend la réponse de l'utilisateur jusqu'à 30 minutes.
tool_timeout_sec = 1900

[mcp_servers.memory.env]
CLARK_DB = ${toml(db)}
CLARK_INTERNAL_URL = ${toml(`http://127.0.0.1:${process.env.CLARK_WEB_PORT?.trim() || "4310"}`)}
CLARK_INTERNAL_TOKEN = ${toml(internalToken())}
`,
    { mode: 0o600 },
  );
  // Le jeton du navigateur y est écrit : fichier lisible par toi seul.
  chmodSync(join(codexHome, "config.toml"), 0o600);
}

/** `/bin/zsh -lc 'touch a.txt'` → `touch a.txt`, pour afficher la vraie commande. */
export function unwrapShell(command: string): string {
  const m = command.match(/^\S*\/(?:ba|z)?sh -l?c '([\s\S]*)'$/);
  return m ? m[1].replace(/'\\''/g, "'") : command;
}

/** Une commande que Codex a lui-même analysée comme lecture seule (lire, chercher, lister), sans autre action. */
export function readOnlyCommand(item: any): boolean {
  const actions: any[] = item?.type === "commandExecution" ? (item.commandActions ?? []) : [];
  return actions.length > 0 && actions.every((a) => READ_ACTIONS.has(a?.type));
}

/** Ce qu'une étape de Codex devient dans le journal de Clark (même vocabulaire que le moteur Claude). */
export function stepOf(item: any): { tool: string; input: Record<string, unknown> } | null {
  switch (item?.type) {
    case "commandExecution": {
      const command = unwrapShell(String(item.command ?? ""));
      const actions: any[] = item.commandActions ?? [];
      // Une commande qui ne fait que lire (cat, ls, rg…) est une lecture : rejouable après une coupure.
      if (actions.length && actions.every((a) => READ_ACTIONS.has(a.type))) {
        const a = actions[0];
        const tool = a.type === "read" ? "Read" : a.type === "search" ? "Grep" : "Glob";
        return { tool, input: { file_path: a.path ?? undefined, query: a.query ?? undefined, command } };
      }
      return { tool: "Bash", input: { command } };
    }
    case "fileChange": {
      const files = (item.changes ?? []).map((c: any) => String(c.path));
      return { tool: "Edit", input: { file_path: files[0], files } };
    }
    case "mcpToolCall":
      return { tool: `mcp__${item.server}__${item.tool}`, input: (item.arguments ?? {}) as Record<string, unknown> };
    case "webSearch":
      return { tool: "WebSearch", input: { query: item.query ?? item.action?.query ?? "" } };
    case "dynamicToolCall":
      return { tool: String(item.tool), input: (item.arguments ?? {}) as Record<string, unknown> };
    default:
      return null;
  }
}

function outputOf(item: any): string {
  if (item.type === "commandExecution") return item.aggregatedOutput ?? `code de sortie ${item.exitCode ?? "?"}`;
  if (item.type === "fileChange") return (item.changes ?? []).map((c: any) => `${c.kind?.type ?? "?"} ${c.path}`).join("\n");
  if (item.type === "mcpToolCall") {
    if (item.error) return `erreur : ${JSON.stringify(item.error)}`;
    const content = item.result?.content;
    return Array.isArray(content) ? content.map((c: any) => c.text ?? "").join("\n") : JSON.stringify(item.result ?? "");
  }
  return "";
}

/** Les variables déclarées par les serveurs MCP ajoutés (noms seulement), lues dans la base au lancement de Codex. */
export function mcpEnvNames(db: string): string[] {
  try {
    const d = new DatabaseSync(db, { readOnly: true });
    try {
      const rows = d.prepare("SELECT env_vars, token_var FROM mcp_servers").all() as { env_vars: string; token_var: string | null }[];
      return [...new Set(rows.flatMap((r) => [...(JSON.parse(r.env_vars) as string[]), ...(r.token_var ? [r.token_var] : [])]))];
    } finally {
      d.close();
    }
  } catch {
    return [];
  }
}

/**
 * OpenRouter : un seul compte pour des centaines de modèles (Gemini, Mistral, DeepSeek, Llama, Qwen…).
 * Codex le pilote comme un fournisseur de plus, au format « Responses » (le seul qu'il accepte encore) :
 * outils de Clark, bac à sable et accords restent ceux de Codex.
 */
export const OPENROUTER = { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", envKey: "OPENROUTER_API_KEY" } as const;

export const openRouterKey = (source: NodeJS.ProcessEnv = process.env) => source[OPENROUTER.envKey]?.trim() ?? "";

/** Le bloc de config.toml qui déclare OpenRouter, seulement quand sa clé est là. */
export function providersToml(source: NodeJS.ProcessEnv = process.env): string {
  if (!openRouterKey(source)) return "";
  return `
[model_providers.${OPENROUTER.id}]
name = ${toml(OPENROUTER.name)}
base_url = ${toml(OPENROUTER.baseUrl)}
env_key = ${toml(OPENROUTER.envKey)}
wire_api = "responses"
`;
}

/** Les modèles OpenRouter portent ce préfixe dans le sélecteur, pour les distinguer de ceux de ChatGPT. */
export const OPENROUTER_PREFIX = "openrouter:";

/** « openrouter:google/gemini-x » → modèle « google/gemini-x » chez OpenRouter ; sinon le modèle tel quel, chez ChatGPT. */
export function splitModel(id: string | null): { model: string | null; provider: string | null } {
  if (id?.startsWith(OPENROUTER_PREFIX)) return { model: id.slice(OPENROUTER_PREFIX.length), provider: OPENROUTER.id };
  return { model: id, provider: null };
}

/** Les modèles OpenRouter retenus dans Réglages (CLARK_OPENROUTER_MODELS, séparés par des virgules). */
export const openRouterWanted = (source: NodeJS.ProcessEnv = process.env) =>
  (source.CLARK_OPENROUTER_MODELS ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Catalogue public d'OpenRouter (sans clé) → les modèles retenus, s'ils savent appeler des outils (Clark
 * ne marche pas sans). Un modèle retenu qui n'existe pas ou ne sait pas le faire est signalé, pas proposé.
 */
export async function openRouterModels(wanted: string[], fetchImpl: typeof fetch = fetch): Promise<{ models: ModelChoice[]; skipped: string[] }> {
  if (!wanted.length) return { models: [], skipped: [] };
  const res = await fetchImpl(`${OPENROUTER.baseUrl}/models`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`OpenRouter : liste des modèles indisponible (${res.status})`);
  const all = ((await res.json()) as { data?: any[] }).data ?? [];
  const byId = new Map(all.map((m) => [m.id as string, m]));
  const models: ModelChoice[] = [];
  const skipped: string[] = [];
  for (const id of wanted) {
    const m = byId.get(id);
    const params: string[] = m?.supported_parameters ?? [];
    if (!m || !params.includes("tools")) {
      skipped.push(id);
      continue;
    }
    models.push({
      id: `${OPENROUTER_PREFIX}${id}`,
      name: `${m.name ?? id} · OpenRouter`,
      description: "",
      efforts: params.includes("reasoning_effort") ? ["low", "medium", "high"] : [],
      defaultEffort: null,
    });
  }
  return { models, skipped };
}

/**
 * L'environnement du processus Codex : liste blanche, variables des serveurs MCP ajoutés, et la clé
 * OpenRouter si elle existe. Jamais .env en entier ; ses commandes n'en héritent pas (shell_environment_policy).
 */
export function codexProcessEnv(mcpNames: string[], source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const names = openRouterKey(source) ? [...mcpNames, OPENROUTER.envKey] : mcpNames;
  return agentEnv(Object.fromEntries(names.map((n) => [n, source[n]])), source);
}

/**
 * Moteur Codex : Clark pilote le Codex App Server officiel, connecté au compte ChatGPT
 * de l'utilisateur. Même contrat que le moteur Claude : journal des étapes, validations par
 * bouton, reprise du fil après un redémarrage.
 */
/**
 * Le serveur « memory » (les outils de Clark) est-il branché sur ce fil ? « missing » : échoué, absent ou
 * sans outils ; « ok » ; « unknown » : Codex ne sait pas répondre (ancienne version, délai), on n'y touche pas.
 * Pendant son démarrage, on attend (20 s au plus, comme startup_timeout_sec).
 */
export async function memoryStatus(c: { request: (method: string, params: unknown) => Promise<any> }, threadId: string, waitMs = 20_000): Promise<"ok" | "missing" | "unknown"> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    let res: any;
    try {
      res = await Promise.race([
        c.request("mcpServerStatus/list", { threadId, serverName: "memory", detail: "toolsAndAuthOnly" }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("délai")), 10_000).unref?.()),
      ]);
    } catch {
      return "unknown";
    }
    const entry = (res?.data ?? []).find((x: any) => x?.name === "memory");
    if (!entry) return "missing";
    const state = entry.runtimeStatus ?? null;
    if ((state === "starting" || state === "notStarted") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    if (state && state !== "connected") return "missing";
    return Object.keys(entry.tools ?? {}).length ? "ok" : "missing";
  }
}

export function createCodexEngine(
  opts: { model?: string | null; codexHome?: string; db?: string; transport?: (lane: Lane) => Transport; onQuota?: (q: Quota | null) => void; checkTools?: boolean; fetch?: typeof fetch } = {},
) {
  const codexHome = opts.codexHome ?? paths.codexHome;
  // Variables transmises au processus Codex : la liste blanche, plus celles des serveurs MCP ajoutés
  // (Codex les leur passe par leur nom). Ses commandes n'en héritent pas (shell_environment_policy).
  let spawnedWith = new Set<string>();
  // Un Codex par fournisseur : Codex ne lance un tour que chez le fournisseur réglé pour tout son
  // processus (« This chat uses openrouter, but your current provider is openai »), même quand le fil a
  // été ouvert chez un autre. Les fils OpenRouter ont donc leur propre Codex, lancé au premier besoin,
  // avec le même dossier (fils, config) et la même liste blanche.
  const makeTransport =
    opts.transport ??
    ((lane: Lane) => {
      const names = mcpEnvNames(opts.db ?? paths.db);
      spawnedWith = new Set(names);
      return spawnCodex({ codexHome, env: codexProcessEnv(names), args: lane === "openrouter" ? ["-c", `model_provider=${toml(OPENROUTER.id)}`] : [] });
    });
  const routes = new Map<string, (req: ServerRequest) => Promise<unknown>>();
  const clients = new Map<Lane, CodexClient>();
  const starting = new Map<Lane, Promise<CodexClient>>();
  let lastQuota: Quota | null = null;
  const publishQuota = (q: Quota | null) => {
    lastQuota = q;
    opts.onQuota?.(q);
  };

  const connect = async (lane: Lane = "default"): Promise<CodexClient> => {
    const live = clients.get(lane);
    if (live?.alive) return live;
    const pending = starting.get(lane);
    if (pending) return pending;
    const launch = (async () => {
      if (!opts.transport) writeCodexConfig(codexHome, opts.db ?? paths.db);
      const c = new CodexClient(makeTransport(lane));
      c.onServerRequest(async (req) => {
        const route = routes.get(req.params?.threadId);
        if (!route) throw new RpcError(-32000, "Aucune tâche Clark en cours sur ce fil : refusé.");
        return route(req);
      });
      // Codex prévient quand le quota bouge (à chaque tour) : on fusionne dans la dernière lecture.
      c.onNotification((n) => {
        if (n.method === "account/rateLimits/updated") publishQuota(mergeQuota(lastQuota, n.params));
      });
      await c.initialize(VERSION);
      clients.set(lane, c);
      return c;
    })().finally(() => starting.delete(lane));
    starting.set(lane, launch);
    return launch;
  };

  /** Codex est-il lancé et connecté à un compte ? Affiché dans l'interface. */
  const status = async (): Promise<EngineStatus> => {
    try {
      const c = await connect();
      const r = await c.request("account/read", {});
      if (!r?.account) return openRouterKey() ? { ready: true, account: OPENROUTER.name, problem: null, chatgpt: false } : { ready: false, account: null, problem: "not_logged_in" };
      const a = r.account;
      const label = a.type === "chatgpt" ? `ChatGPT ${a.planType ?? ""}`.trim() : a.type;
      return { ready: true, account: openRouterKey() ? `${label} + ${OPENROUTER.name}` : label, problem: null, chatgpt: true };
    } catch (err) {
      return { ready: false, account: null, problem: err instanceof Error ? err.message : String(err) };
    }
  };

  /**
   * Relit le quota auprès de Codex. Échec (Codex injoignable, pas connecté…) : l'erreur
   * remonte, pour que l'appelant sache que les chiffres n'ont pas été revérifiés.
   */
  const quota = async (): Promise<Quota | null> => {
    const c = await connect();
    const q = readQuota(await c.request("account/rateLimits/read", {}));
    if (!q) throw new Error("Codex n'a pas donné de chiffres de quota");
    publishQuota(q);
    return q;
  };

  /**
   * Relecture PÉRIODIQUE du quota (tous les quarts d'heure, et à la demande depuis Réglages). Hors ligne
   * (Mac sans réseau, réveil), Codex répond « error sending request » à chaque passage : une ligne par
   * relecture remplissait le journal et la page Santé d'une même panne. Comme le ping externe, une ligne
   * au premier échec d'une série, avec la vraie raison, puis une au retour : jamais une par relecture.
   * Une série ne regroupe que la MÊME cause (même code d'erreur et même message, au caractère près) : une autre
   * cause qui suit sans lecture réussie entre les deux (délai dépassé, réponse sans chiffres…) est
   * écrite à son tour, pour rester visible dans Santé. La ligne dit « échec » quelle que soit la cause :
   * une raison sans mot d'échec (« Codex n'a pas donné de chiffres de quota ») est comptée elle aussi.
   * L'échec ne remonte pas (la dernière lecture reste affichée), il est seulement écrit au journal.
   */
  let missedReads = 0;
  let failingCause: string | null = null;
  const pollQuota = async (): Promise<Quota | null> => {
    try {
      const q = await quota();
      if (missedReads) console.log(`[clark] quota Codex relu de nouveau, après ${missedReads} relecture${missedReads > 1 ? "s" : ""} sans réponse`);
      missedReads = 0;
      failingCause = null;
      return q;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // Clé EXACTE (code RPC + message, rien n'est gommé) : « HTTP status 401 » puis « 500 » sont deux causes,
      // même si la signature de Santé (qui efface les chiffres) les regroupe. Gardée en mémoire seulement.
      const cause = `${err instanceof RpcError ? err.code : "-"}:${why}`;
      if (cause !== failingCause) console.warn("[clark] échec de la relecture du quota Codex (une ligne par cause, jusqu'au retour) :", why);
      failingCause = cause;
      missedReads++;
      return null;
    }
  };

  /**
   * Les modèles proposés : ceux du compte ChatGPT (s'il est connecté), puis ceux d'OpenRouter retenus
   * dans Réglages (si sa clé est là). Sans aucun des deux, l'erreur de ChatGPT remonte.
   */
  const models = async (): Promise<ModelChoice[]> => {
    const c = await connect();
    const account = await c.request("account/read", {}).catch(() => null);
    const chatgpt = account?.account ? codexModels(await c.request("model/list", { limit: 100 })) : [];
    const router = openRouterKey() ? (await openRouterModels(openRouterWanted(), opts.fetch)).models : [];
    if (!account?.account && !openRouterKey()) return codexModels(await c.request("model/list", { limit: 100 }));
    return [...chatgpt, ...router];
  };

  const execute: typeof executeTask = async (deps: Deps, taskId, run): Promise<RunResult> => {
    const { config, store, journal } = deps;
    const task = journal.get(taskId);
    if (!task) throw new Error(`Tâche ${taskId} introuvable`);
    journal.setStatus(taskId, "running");
    // « ask » : Codex ne sait pas demander ton accord écriture par écriture ; il lit seulement, plutôt que d'écrire sans accord.
    const readOnly = run.access === "read" || run.access === "ask";
    journal.setAccess(taskId, readOnly ? "read" : "write"); // lu aussi par le serveur de mémoire
    // Budget de tours de la mission : Codex ne sait pas attendre au milieu d'une commande ; au-delà du
    // budget, le tour est interrompu, Clark te demande (À traiter), et ton accord relance la suite du fil.
    const guard = missionGuard(store.db, taskId, run.approve);
    let budgetPause: Promise<boolean> | null = null;
    let budgetStopped = false;

    const stop = (text: string): RunResult => {
      journal.finish(taskId, "failed", text, 0, run.attempt);
      return { text, costUsd: 0, status: "failed" };
    };

    // Un serveur MCP ajouté depuis le lancement de Codex déclare une variable qu'il n'a pas reçue : Codex
    // est relancé, seulement s'il ne travaille sur rien d'autre (sinon ce serveur attend la prochaine fois).
    const missing = store.mcp.enabled().flatMap((m) => [...m.envVars, ...(m.tokenVar ? [m.tokenVar] : [])]).filter((n) => process.env[n] && !spawnedWith.has(n));
    if (missing.length && [...clients.values()].some((x) => x.alive) && routes.size === 0 && !opts.transport) {
      console.log(`[clark] Codex relancé pour transmettre ${missing.join(", ")} à un serveur MCP ajouté`);
      for (const x of clients.values()) x.close();
      clients.clear();
    }
    // Modèle et puissance choisis dans l'interface (sinon .env, sinon le défaut de Codex), lus à chaque tâche.
    // Un modèle « openrouter:… » part chez OpenRouter, avec sa clé ; les autres chez ChatGPT.
    const choice = store.choices.get("codex");
    const { model, provider } = splitModel(run.model ?? choice.model ?? opts.model ?? null);
    const effort = run.effort ?? choice.effort;
    if (provider && !openRouterKey()) return stop(`Ce modèle passe par OpenRouter, mais sa clé manque : ajoute OPENROUTER_API_KEY dans le .env de Clark, puis réessaie.`);

    let c: CodexClient;
    try {
      c = await connect(provider === OPENROUTER.id ? "openrouter" : "default");
      if (!provider) {
        const account = await c.request("account/read", {});
        if (!account?.account) return stop(`Je ne suis pas connecté à ChatGPT. Lance cette commande dans un terminal, puis réessaie :\n\n\`${LOGIN_COMMAND}\``);
      }
    } catch (err) {
      return stop(`Impossible de lancer Codex : ${err instanceof Error ? err.message : String(err)}`);
    }
    const threadOpts = {
      cwd: run.cwd ?? paths.workspace,
      // Tâche de code : les commandes dans le bac à sable passent sans bouton (tests, build) ; seule
      // une demande d'en sortir arrive à l'utilisateur. Ailleurs : chaque commande non sûre lui est demandée.
      approvalPolicy: run.codeTask && !readOnly ? "on-request" : "untrusted",
      // Profil du bac à sable : dossier personnel fermé, dossier de Clark en écriture ou en lecture.
      permissions: readOnly ? PERMISSION_PROFILES.read : PERMISSION_PROFILES.write,
      developerInstructions: buildSystemPrompt(store, paths.coreMemory, undefined, run.prompt),
      ...(model ? { model } : {}),
      // Fournisseur explicite dès qu'OpenRouter existe : un fil repris sur l'autre fournisseur est refusé par
      // Codex, et la tâche repart sur un fil neuf (mémoire longue intacte) plutôt que d'envoyer le mauvais modèle.
      ...(provider ? { modelProvider: provider } : openRouterKey() ? { modelProvider: "openai" } : {}),
    };

    // Clé de liaison du fil : transmise au serveur de mémoire que Codex lance pour ce fil.
    const bindings = new Bindings(store.db);
    // Serveurs MCP ajoutés par l'utilisateur : passés au fil, sans redémarrer Codex.
    await refreshOAuthTokens(store.mcp.enabled());
    const userMcp = codexMcpConfig(store.mcp.enabled());
    const withBinding = (binding: string) => ({ ...threadOpts, config: { ...userMcp, "mcp_servers.memory.env.CLARK_BINDING": binding } });

    // ── Fil de conversation : reprise ou nouveau ─────────────────────────
    let threadId: string | null = null;
    let binding = "";
    let note = "";
    const prior = run.resume?.startsWith("codex:") ? run.resume.slice(6) : null;
    if (run.resume && !prior) {
      if (run.mode === "recovery") return failMidRun(journal, taskId, new Error("cette tâche avait commencé avec le moteur Claude, Codex ne peut pas la reprendre"), run.attempt);
      if (task.parent_id === null) store.clearSession(task.chat_id);
      note = "(Nouvelle conversation : la précédente tournait sur le moteur Claude. Ma mémoire longue est intacte.)\n\n";
    }
    if (prior) {
      try {
        binding = bindings.forThread(prior);
        threadId = (await c.request("thread/resume", { threadId: prior, ...withBinding(binding), excludeTurns: true })).thread.id;
      } catch (err) {
        if (run.mode !== "new" || journal.steps(taskId).length > 0) return failMidRun(journal, taskId, err, run.attempt);
        console.warn("[clark] fil Codex introuvable, nouveau fil :", err instanceof Error ? err.message : err);
        if (task.parent_id === null) store.clearSession(task.chat_id);
        note = "(Je n'ai pas pu rouvrir notre conversation précédente, j'en ai commencé une nouvelle. Ma mémoire longue est intacte.)\n\n";
      }
    }
    // Un fil repris garde le serveur de mémoire qu'il avait : s'il ne l'a jamais eu (démarrage raté), chaque
    // reprise héritait du défaut, sans vault_read ni history_search. Vérifié à l'ouverture ; sinon fil neuf.
    const checkTools = opts.checkTools ?? !opts.transport;
    if (threadId && checkTools && (await memoryStatus(c, threadId)) === "missing") {
      if (run.mode !== "new" || journal.steps(taskId).length > 0)
        return failMidRun(journal, taskId, new Error("la conversation Codex de cette tâche a perdu les outils de Clark (serveur de mémoire) ; relance-la, elle repartira sur une conversation neuve"), run.attempt);
      console.warn(`[clark] fil Codex ${threadId} sans le serveur de mémoire : nouveau fil`);
      if (task.parent_id === null) store.clearSession(task.chat_id);
      threadId = null;
      note = "(Mes outils ne répondaient plus dans notre conversation précédente : j'en ai ouvert une nouvelle. Ma mémoire longue est intacte.)\n\n";
    }
    try {
      for (let attempt = 0; !threadId; attempt++) {
        binding = bindings.forThread(null);
        const fresh = (await c.request("thread/start", withBinding(binding))).thread.id as string;
        bindings.attach(binding, fresh);
        if (!checkTools || (await memoryStatus(c, fresh)) !== "missing") threadId = fresh;
        else if (attempt >= 1) return stop("Codex n'a pas pu brancher les outils de Clark (serveur de mémoire) sur sa conversation, deux fois de suite. Rien n'a été fait : relance la tâche, ou passe-la sur le moteur Claude.");
        else console.warn(`[clark] fil Codex ${fresh} ouvert sans le serveur de mémoire : nouvel essai`);
      }
    } catch (err) {
      return stop(`Codex n'a pas pu ouvrir de conversation : ${err instanceof Error ? err.message : String(err)}`);
    }
    const session = `codex:${threadId}`;
    journal.setSession(taskId, session);
    if (task.parent_id === null) store.setSession(task.chat_id, session); // un agent d'équipe garde son fil pour lui

    // ── Un tour : étapes, validations, réponse ──────────────────────────
    const items = new Map<string, any>();
    let finalText = "";
    let lastText = "";
    let lastError: string | null = null;

    const announce = (item: any) => {
      const step = stepOf(item);
      if (!step) return;
      journal.announceStep({ taskId, toolUseId: item.id, tool: step.tool, input: step.input, tier: classify(step.tool, step.input, ROOTS), attempt: run.attempt });
    };

    // Même règle que pour Claude (src/policy/permissions.ts) : l'intention est écrite avant l'action, et
    // une action à effet est refusée si le journal ne peut pas l'écrire (une lecture passe).
    const noteStep = (itemId: string, tool: string, input: Record<string, unknown>, tier: Tier, status: StepStatus) =>
      journal.tryRecordStep({ taskId, toolUseId: itemId, tool, input, tier, status, attempt: run.attempt });
    const audit = (tool: string, decision: string, input: Record<string, unknown>) => {
      try {
        store.audit(tool, decision, input);
      } catch {}
    };
    // Codex ne voit qu'un « refusé » sans raison : la raison lui est glissée dans le tour, une fois.
    let turnId: string | undefined;
    const told = new Set<string>();
    // Tant que l'identifiant du tour n'est pas connu (réponse à turn/start), le message attend.
    const waiting: string[] = [];
    const steer = (text: string) =>
      void c.request("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text: `(Message de Clark, pas de l'utilisateur) ${text}`, text_elements: [] }] }).catch(() => {});
    const tellAgent = (text: string) => {
      if (told.has(text)) return;
      told.add(text);
      if (turnId) steer(text);
      else waiting.push(text);
    };
    const noJournal = (tool: string, input: Record<string, unknown>) => {
      noteJournalRefusal();
      audit(tool, "denied-journal", input);
      tellAgent(JOURNAL_REFUSAL);
      return false;
    };

    const ask = async (itemId: string, tool: string, input: Record<string, unknown>, summary: string) => {
      if (budgetPause || budgetStopped) {
        noteStep(itemId, tool, input, "ask", "denied");
        audit(tool, "denied-budget", input);
        return false;
      }
      if (readOnly) {
        // Lecture seule : refusé par Clark sans rien demander à l'utilisateur.
        noteStep(itemId, tool, input, "ask", "denied");
        audit(tool, "denied-read-only", input);
        return false;
      }
      // Même garde-fou que pour Claude : pas de push forcé ni de push sur la branche principale.
      const noGit = typeof input.command === "string" ? forbiddenGit(input.command, run.baseBranch ?? undefined) : null;
      if (noGit) {
        noteStep(itemId, tool, input, "ask", "denied");
        audit(tool, "denied-git", input);
        return false;
      }
      const writes = effectOf(tool) === "write";
      if (!noteStep(itemId, tool, input, "ask", "awaiting_approval") && writes) return noJournal(tool, input);
      audit(tool, "ask", input);
      const ok = await run.approve({ tool, summary });
      const noted = noteStep(itemId, tool, input, "ask", ok ? "running" : "denied");
      audit(tool, ok ? "allow" : "deny", input);
      if (ok && !noted && writes) return noJournal(tool, input);
      return ok;
    };

    /**
     * Accord pour un appel d'outil MCP, selon la politique de Clark : la même que pour le moteur
     * Claude (src/policy/permissions.ts). Lecture seule : aucune écriture. Outils de Clark et serveurs
     * déclarés en lecture seule : sans bouton, ils gardent leurs propres garde-fous (boîte d'envoi,
     * accords du navigateur, refus d'écrire). Tout autre serveur : l'accord de l'utilisateur, à chaque appel.
     */
    const refused = new Set<string>();
    const allowMcpTool = async (itemId: string, tool: string, input: Record<string, unknown>) => {
      const tier = classify(tool, input, ROOTS);
      if (readOnly && effectOf(tool) === "write") {
        noteStep(itemId, tool, input, tier, "denied");
        audit(tool, "denied-read-only", input);
        refused.add(itemId);
        return false;
      }
      if (tier === "auto") {
        // L'intention de l'appel est écrite avant de l'accepter : sans journal, un outil à effet est refusé.
        if (!noteStep(itemId, tool, input, tier, "running") && effectOf(tool) === "write") {
          refused.add(itemId);
          return noJournal(tool, input);
        }
        audit(tool, tier, input);
        return true;
      }
      const ok = await ask(itemId, tool, input, summarize(tool, input));
      if (!ok) refused.add(itemId);
      return ok;
    };
    /**
     * L'appel d'outil en cours auquel se rapporte une demande d'accord : même serveur, même outil. Deux
     * appels du même outil peuvent être en cours ensemble : on prend celui qui a les mêmes arguments, et
     * seulement un appel auquel on n'a pas encore répondu (le plus ancien) : une seconde demande pour le
     * même appel ne vient pas de Codex, elle est refusée.
     */
    const answered = new Set<string>();
    const pendingMcpCall = (server: string, tool: string, input: Record<string, unknown>): { id: string } | undefined => {
      const running = [...items.values()].filter((i) => i.type === "mcpToolCall" && i.server === server && i.tool === tool && i.status === "inProgress");
      const args = JSON.stringify(input);
      const same = running.filter((i) => JSON.stringify(i.arguments ?? {}) === args);
      const pool = same.length ? same : running;
      return pool.find((i) => !answered.has(i.id));
    };

    routes.set(threadId, async (req) => {
      const p = req.params ?? {};
      switch (req.method) {
        case "item/commandExecution/requestApproval": {
          const command = unwrapShell(String(p.command ?? items.get(p.itemId)?.command ?? ""));
          // Lecture seule (relecteur, critique de plan, chercheur) : une commande que Codex classe lui-même comme
          // pure lecture (cat, sed -n, rg, ls…) passe. Le bac à sable « clark-read » interdit toute écriture au
          // niveau du système ; sans cela, l'agent ne lisait que le diff, à l'aveugle. Le reste est refusé.
          if (readOnly && readOnlyCommand(items.get(p.itemId))) {
            const step = stepOf(items.get(p.itemId)) ?? { tool: "Bash", input: { command } };
            // Une pure lecture : elle passe même si le journal ne peut pas l'écrire.
            noteStep(p.itemId, step.tool, step.input, "workspace", "running");
            audit(step.tool, "read-only-command", step.input);
            return { decision: "accept" };
          }
          // Réseau limité par domaine : une commande vers un domaine non autorisé est refusée sans te la demander.
          const noNet = networkRefusal(command, p.cwd ?? threadOpts.cwd);
          if (noNet) {
            noteStep(p.itemId, "Bash", { command }, "ask", "denied");
            audit("Bash", "denied-network", { command });
            tellAgent(noNet);
            return { decision: "decline" };
          }
          const where = p.cwd && resolve(p.cwd) !== resolve(paths.workspace) ? `\nDossier : ${p.cwd}` : "";
          const why = p.reason ? `\n\nRaison donnée : ${p.reason}` : "";
          const ok = await ask(p.itemId, "Bash", { command }, `Commande shell :\n${command}${where}${why}`);
          return { decision: ok ? "accept" : "decline" };
        }
        case "item/fileChange/requestApproval": {
          const files: string[] = (items.get(p.itemId)?.changes ?? []).map((ch: any) => String(ch.path));
          const root = p.grantRoot ? `\nAccès en écriture demandé sur : ${p.grantRoot}` : "";
          const why = p.reason ? `\n\nRaison donnée : ${p.reason}` : "";
          const ok = await ask(p.itemId, "Edit", { file_path: files[0], files }, `Modification de fichiers :\n${files.join("\n") || "(fichiers non précisés)"}${root}${why}`);
          return { decision: ok ? "accept" : "decline" };
        }
        case "mcpServer/elicitation/request": {
          // Deux demandes arrivent par ce canal. Un serveur MCP qui veut une saisie de l'utilisateur :
          // toujours refusé. Et l'accord pour un appel d'outil MCP (`codex_approval_kind`) : Clark
          // applique alors sa politique. Tout refuser privait Codex de la mémoire, des mails et de
          // l'agenda, sans que l'utilisateur voie la moindre demande.
          const decline = { action: "decline", content: null, _meta: null };
          const meta = p._meta ?? {};
          if (meta.codex_approval_kind !== "mcp_tool_call" || typeof p.serverName !== "string" || typeof meta.tool_name !== "string") return decline;
          const tool = `mcp__${p.serverName}__${meta.tool_name}`;
          const input = (meta.tool_params ?? {}) as Record<string, unknown>;
          // La demande doit correspondre à un appel annoncé et encore en cours (son début la précède) :
          // sans lui, rien ne prouve qu'elle vient de Codex, et rien ne pourrait être journalisé.
          const item = pendingMcpCall(p.serverName, meta.tool_name, input);
          if (!item) {
            console.warn(`[clark] accord demandé pour ${tool} sans appel en cours : refusé`);
            return decline;
          }
          answered.add(item.id);
          // Accepté pour cet appel seulement : jamais « pour la session » ni « toujours » (`persist`).
          return (await allowMcpTool(item.id, tool, input)) ? { action: "accept", content: {}, _meta: null } : decline;
        }
        case "item/tool/requestUserInput": {
          // Codex demande l'accord pour un outil MCP (serveur réglé sur « demander ») : on le
          // transmet à l'utilisateur. Seulement « Allow » (cet appel) ou « Cancel » ; jamais
          // « pour la session » ni « toujours », qui contourneraient les demandes suivantes.
          const item = items.get(p.itemId);
          const qs: any[] = p.questions ?? [];
          if (item?.type !== "mcpToolCall" || qs.length !== 1) return { answers: {} };
          const q = qs[0];
          const labels: string[] = (q.options ?? []).map((o: any) => String(o.label));
          const allow = labels.find((l) => l === "Allow");
          const cancel = labels.find((l) => l === "Cancel") ?? labels.find((l) => /^(cancel|decline|deny)/i.test(l));
          const tool = `mcp__${item.server}__${item.tool}`;
          const input = (item.arguments ?? {}) as Record<string, unknown>;
          const ok = allow ? await ask(p.itemId, tool, input, summarize(tool, input)) : false;
          const answer = ok ? allow : cancel;
          return answer ? { answers: { [q.id]: { answers: [answer] } } } : { answers: {} };
        }
        default:
          // Élargissement de permissions, outils dynamiques… : refusé, jamais accordé en silence.
          throw new RpcError(-32000, `Clark refuse cette demande (${req.method}).`);
      }
    });

    let off = () => {};
    type TurnEnd = { status: string; error: string | null };
    let done: (r: TurnEnd) => void = () => {};
    let outcome = new Promise<TurnEnd>((r) => (done = r));
    {
      off = c.onNotification((n) => {
        if (n.method === "clark/exited") return done({ status: "crashed", error: n.params.reason });
        const p = n.params;
        if (!p || p.threadId !== threadId) return;
        if (n.method === "item/started") {
          items.set(p.item.id, p.item);
          announce(p.item);
          if (guard && !budgetPause && !budgetStopped && stepOf(p.item) && guard.over()) {
            budgetPause = guard.check().then((refusal) => refusal === null);
            void c.request("turn/interrupt", { threadId, turnId }).catch(() => {});
          }
        } else if (n.method === "item/completed") {
          const item = p.item;
          items.set(item.id, item);
          if (item.type === "agentMessage") {
            lastText = item.text ?? lastText;
            if (item.text) draftPart(taskId, item.id, item.text);
            if (item.phase === "final_answer") finalText = item.text ?? finalText;
            return;
          }
          const step = stepOf(item);
          if (!step) return;
          announce(item); // au cas où le début n'aurait pas été vu
          if (item.status === "declined" || (refused.has(item.id) && item.status !== "completed")) {
            // Refusé par Clark ou par l'utilisateur : « refusé », pas « en erreur » (Codex rend un échec pour un outil MCP décliné).
            noteStep(item.id, step.tool, step.input, refused.has(item.id) ? classify(step.tool, step.input, ROOTS) : "ask", "denied");
          } else {
            journal.completeStep(item.id, outputOf(item), item.status === "failed");
          }
          if (item.type === "mcpToolCall" && item.server === "memory") store.syncExternal();
        } else if (n.method === "item/agentMessage/delta" && typeof p.delta === "string" && p.itemId) {
          // Le message s'écrit par petits bouts : gardé comme brouillon si la réponse est arrêtée.
          draftAppend(taskId, p.itemId, p.delta);
        } else if (n.method === "error" && !p.willRetry) {
          lastError = p.error?.message ?? null;
        } else if (n.method === "turn/completed") {
          done({ status: p.turn?.status ?? "failed", error: p.turn?.error?.message ?? lastError });
        }
      });
    }

    let result: { status: string; error: string | null };
    // Pendant ce tour, et seulement pendant ce tour, le fil est lié à cette tâche.
    bindings.setTask(binding, taskId);
    let offStop = () => {};
    try {
      const started = await c.request("turn/start", {
        threadId,
        input: [{ type: "text", text: run.prompt, text_elements: [] }, ...(run.images ?? []).map((path) => ({ type: "localImage", path }))],
        approvalPolicy: run.codeTask && !readOnly ? "on-request" : "untrusted",
        // Profil choisi à chaque tour : un fil peut passer en lecture seule (vérification avant reprise).
        // Pas de réseau, dossier personnel fermé ; les demandes d'élargissement sont refusées plus haut.
        permissions: readOnly ? PERMISSION_PROFILES.read : PERMISSION_PROFILES.write,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
      turnId = started?.turn?.id;
      if (turnId) for (const text of waiting.splice(0)) steer(text);
      offStop = onStop(taskId, () => void c.request("turn/interrupt", { threadId, turnId }).catch(() => {}));
      // Message de l'utilisateur pendant le tour : glissé dans le tour en cours (turn/steer).
      const offSteer =
        task.parent_id === null && turnId
          ? onSteer(taskId, async (text) => {
              await c.request("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text, text_elements: [] }] });
              return true;
            })
          : () => {};
      try {
        result = await outcome;
        // Pause de budget : on attend ta réponse ; ton accord relance le fil là où il en était.
        while (budgetPause) {
          const go = await budgetPause;
          budgetPause = null;
          if (!go) {
            budgetStopped = true;
            break;
          }
          finalText = "";
          outcome = new Promise<TurnEnd>((r) => (done = r));
          const again = await c.request("turn/start", {
            threadId,
            input: [{ type: "text", text: BUDGET_CONTINUE, text_elements: [] }],
            approvalPolicy: run.codeTask && !readOnly ? "on-request" : "untrusted",
            permissions: readOnly ? PERMISSION_PROFILES.read : PERMISSION_PROFILES.write,
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          });
          turnId = again?.turn?.id;
          result = await outcome;
        }
      } finally {
        offSteer();
      }
    } catch (err) {
      offStop();
      off();
      routes.delete(threadId);
      bindings.setTask(binding, null);
      return failMidRun(journal, taskId, err, run.attempt);
    }
    offStop();
    off();
    routes.delete(threadId);
    bindings.setTask(binding, null);

    if (result.status === "crashed") return failMidRun(journal, taskId, new Error(result.error ?? "Codex s'est arrêté"), run.attempt);
    // Le tour a consommé du quota ChatGPT : on relit l'état complet (un échec ici n'est pas grave, on
    // réessaiera). Un tour OpenRouter n'en consomme pas : il est facturé à l'usage.
    if (!provider) quota().catch((err) => console.warn("[clark] quota non relu :", err instanceof Error ? err.message : err));

    store.addSpend(0, task.label); // abonnement : pas de coût à l'appel, mais la trace du jour compte (brief)
    let text: string;
    let status: RunResult["status"];
    if (budgetStopped) {
      status = "failed";
      text = `Arrêté : le budget de tours de cette mission est atteint (Réglages › Moteurs) et tu ne l'as pas prolongé.${lastText ? `\n\nOù j'en étais :\n${lastText}` : ""}`;
      journal.setEndReason(taskId, "stopped", run.attempt);
    } else if (result.status === "completed") {
      status = "done";
      text = finalText || lastText || "(pas de réponse)";
    } else if (result.status === "interrupted") {
      status = "failed";
      const stopped = wasStopped(taskId);
      text = stopped ? "Arrêté à ta demande avant la fin." : "Je me suis arrêté avant la fin. Dis-moi si je continue.";
      journal.setEndReason(taskId, stopped ? "stopped" : "interrupted", run.attempt);
    } else {
      status = "failed";
      text = `Codex a échoué : ${result.error ?? "raison inconnue"}`;
      journal.setEndReason(taskId, "error", run.attempt);
    }
    text = note + text.trim();
    if (!(run.keepOpen && status === "done")) journal.finish(taskId, status, text, 0, run.attempt);
    return { text, costUsd: 0, status };
  };

  return {
    execute,
    status,
    quota,
    pollQuota,
    models,
    lastQuota: () => lastQuota,
    close() {
      for (const x of clients.values()) x.close();
      // Fermé volontairement : le prochain appel relance un Codex neuf au lieu d'écrire à l'ancien.
      clients.clear();
    },
  };
}

/**
 * Codex : connexion, modèles et quota du compte ChatGPT, relus sans envoyer de message. C'est la relecture
 * du démarrage, du quart d'heure (refreshEngines) et du bouton de Réglages. Le quota passe par pollQuota :
 * une ligne au journal par série d'échecs de même cause, pas une par relecture.
 */
export async function refreshCodexState(
  codex: Pick<ReturnType<typeof createCodexEngine>, "status" | "models" | "pollQuota" | "close">,
  hub: Pick<Hub, "setConnection" | "setCatalog">,
  opts: { keepRunning: boolean },
): Promise<void> {
  const s = await codex.status();
  hub.setConnection("codex", {
    ready: s.ready,
    account: s.account,
    problem: s.ready ? null : s.problem === "not_logged_in" ? `pas connecté. Lance une fois : ${LOGIN_COMMAND}` : s.problem,
  });
  try {
    hub.setCatalog("codex", { models: await codex.models(), readAt: Date.now() });
  } catch (err) {
    hub.setCatalog("codex", null, err instanceof Error ? err.message : String(err));
  }
  // Le quota est celui du compte ChatGPT : rien à relire avec OpenRouter seul (il facture à l'usage).
  if (s.ready && s.chatgpt !== false) await codex.pollQuota();
  // Codex pas connecté et pas utilisé : on ne le garde pas lancé entre deux relectures.
  if (!s.ready && !opts.keepRunning) codex.close();
}

/**
 * Connexion de Codex avec une clé d'API OpenAI (au lieu du compte ChatGPT) : la clé est donnée à
 * « codex login --with-api-key » par l'entrée standard, jamais en argument (elle ne s'affiche pas
 * dans la liste des processus). Codex la garde dans le dossier de Clark. Renvoie true si c'est fait.
 */
export function loginCodexWithKey(key: string, run: typeof spawnSync = spawnSync): boolean {
  const r = run("codex", ["login", "--with-api-key"], { input: `${key}\n`, env: { ...process.env, CODEX_HOME: paths.codexHome }, timeout: 30_000, encoding: "utf8" });
  return r.status === 0;
}
