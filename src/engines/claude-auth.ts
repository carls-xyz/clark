import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { paths } from "../config.ts";
import { agentEnv } from "../core/agent-env.ts";

/**
 * Accès de Clark à Claude, sans clé API : ton propre abonnement Claude (Pro, Max…),
 * connecté par le flux officiel d'Anthropic (`claude auth login`), dans un dossier
 * Claude propre à Clark (data/claude-home), séparé de ton ~/.claude.
 *
 * Ce que permet Anthropic (code.claude.com/docs/en/legal-and-compliance) : l'usage
 * ordinaire et individuel de Claude Code et de l'Agent SDK avec un abonnement. Clark ne
 * lit, ne copie et ne stocke jamais d'identifiant : c'est Claude Code qui s'en charge.
 */
export const CLAUDE_LOGIN_COMMAND = `CLAUDE_CONFIG_DIR="${paths.claudeHome}" claude auth login`;

export type ClaudeAuth = {
  mode: "api" | "subscription" | "none";
  /** « Claude Max »… si Claude Code le donne. */
  plan: string | null;
  problem: string | null;
};

/** Environnement de Claude Code pour Clark : son propre dossier de configuration. */
export function claudeEnv(): Record<string, string | undefined> {
  mkdirSync(paths.claudeHome, { recursive: true });
  // Liste blanche (src/core/agent-env.ts) : ni Telegram, ni Google, ni restic. La clé d'API seulement
  // si Claude passe par l'API, et Claude Code la retire alors de ses commandes, hooks et serveurs MCP.
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim() || undefined;
  return {
    ...agentEnv(),
    ...(apiKey ? { ANTHROPIC_API_KEY: apiKey, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" } : {}),
    CLAUDE_CONFIG_DIR: paths.claudeHome,
    CLAUDE_AGENT_SDK_CLIENT_APP: "clark/0.4",
    // Pas de contexte d'un million de jetons : avec un abonnement, il exige des crédits payants
    // (« Usage credits required for 1M context »). Claude Code résume la conversation à la place.
    // CLARK_CLAUDE_1M=on pour le garder (crédits activés sur claude.ai).
    ...(process.env.CLARK_CLAUDE_1M?.trim() === "on" ? {} : { CLAUDE_CODE_DISABLE_1M_CONTEXT: "1" }),
    // Pas les connecteurs de ton compte claude.ai (Gmail, Canva, WordPress…) : des centaines
    // d'outils qui remplissaient la mémoire de travail de chaque tâche. Clark a les siens.
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  };
}

/**
 * Comment Clark accède à Claude. Avec une clé API, elle sert. Sinon, on demande à
 * Claude Code s'il est connecté dans le dossier de Clark (sans jamais afficher de jeton).
 */
export function checkClaudeAuth(hasApiKey: boolean, run: typeof execFileSync = execFileSync): ClaudeAuth {
  if (hasApiKey) return { mode: "api", plan: null, problem: null };
  let out: string;
  try {
    out = String(run("claude", ["auth", "status", "--json"], { env: claudeEnv(), encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch (err) {
    // Pas connecté : Claude Code répond quand même en JSON, mais avec un code d'erreur.
    const stdout = (err as { stdout?: unknown }).stdout;
    if (!stdout) return { mode: "none", plan: null, problem: `Claude Code introuvable ou injoignable (${err instanceof Error ? err.message.split("\n")[0] : String(err)})` };
    out = String(stdout);
  }
  try {
    const s = JSON.parse(out);
    if (s.loggedIn) {
      const plan = typeof s.subscriptionType === "string" ? `Claude ${s.subscriptionType.charAt(0).toUpperCase()}${s.subscriptionType.slice(1)}` : null;
      return { mode: "subscription", plan, problem: null };
    }
    return { mode: "none", plan: null, problem: "not_logged_in" };
  } catch {
    return { mode: "none", plan: null, problem: "réponse illisible de Claude Code" };
  }
}

/** Ce que répond Claude Code quand la connexion ne vaut plus rien (session expirée, jeton refusé). Lu sur une erreur, jamais sur une réponse. */
const AUTH_LOST = /failed to authenticate|oauth (?:session|token) (?:has )?expired|invalid authentication credentials|authentication_error|please run \/login/i;
export const isAuthLost = (error: string) => AUTH_LOST.test(error);

/** Accès dont l'usage n'est pas lisible (clé API) : au bout de ce délai, une session signalée expirée est réessayée. */
export const EXPIRED_RETRY_MS = 6 * 3600_000;

/** Problème affiché quand la session a expiré : `claude auth status` se dit encore connecté, mais tout échoue. */
export const SESSION_EXPIRED = "session expirée";

/**
 * La connexion de Clark à Claude, suivie pendant qu'il tourne :
 * - une relecture qui n'aboutit pas (Mac chargé, commande trop lente) ne fait pas croire à une déconnexion ;
 * - une session expirée, vue sur l'erreur d'une tâche, reste signalée jusqu'à la preuve du contraire
 *   (usage du forfait relu, ou connexion refaite), car `claude auth status` ne la voit pas.
 */
export function createClaudeLink(start: ClaudeAuth, now: () => number = Date.now) {
  let auth = start;
  let expiredAt: number | null = null;
  let usageSeen = false;
  return {
    current: (): ClaudeAuth => (expiredAt !== null ? { mode: "none", plan: auth.plan, problem: SESSION_EXPIRED } : auth),
    reread(next: ClaudeAuth) {
      const unsure = next.mode === "none" && next.problem !== "not_logged_in";
      if (unsure && auth.mode !== "none") return;
      auth = next;
      // Vraiment déconnecté : la prochaine connexion repart de zéro.
      if (next.mode === "none") expiredAt = null;
    },
    /** Une tâche vient d'échouer sur la connexion. */
    lost() {
      if (auth.mode !== "none") expiredAt ??= now();
    },
    /** L'usage du forfait vient d'être relu, ou pas. Un accès qui ne le donne jamais est réessayé après EXPIRED_RETRY_MS. */
    usage(read: boolean) {
      if (read) usageSeen = true;
      if (read || (!usageSeen && expiredAt !== null && now() - expiredAt >= EXPIRED_RETRY_MS)) expiredAt = null;
    },
    /** Tu viens de te reconnecter. */
    reconnected() {
      expiredAt = null;
    },
  };
}

/** Dernier état relevé (la vérification lance un processus : on ne la refait pas à chaque tâche). */
let current: ClaudeAuth = { mode: "none", plan: null, problem: "not_checked" };
export const setClaudeAuth = (a: ClaudeAuth) => void (current = a);
export const claudeAuth = () => current;
