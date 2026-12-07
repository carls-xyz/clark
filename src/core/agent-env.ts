/**
 * Ce que l'agent reçoit de l'environnement de Clark (idée reprise d'Unharnessed : le système garde les clés).
 *
 * Clark charge .env dans son propre processus : jetons Telegram, identifiants Google, mot de passe restic,
 * clés d'API… Ils ne servent qu'à Clark. Le moteur (Claude Code, Codex), ses commandes shell et le code
 * d'un projet lancé pour une tâche (tests, aperçu) ne reçoivent qu'une LISTE BLANCHE explicite : de quoi
 * trouver les outils et écrire des fichiers temporaires. Tout le reste reste chez Clark.
 *
 * Exceptions, ajoutées par l'appelant et seulement là où elles servent :
 * - le moteur Claude reçoit ANTHROPIC_API_KEY s'il passe par l'API (sinon il s'authentifie par son dossier
 *   data/claude-home), et Claude Code la retire de ses commandes (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB) ;
 * - Codex reçoit les variables que déclarent les serveurs MCP ajoutés (il les leur transmet), mais ses
 *   commandes n'héritent que du strict minimum (shell_environment_policy, voir src/engines/codex.ts).
 */
export const AGENT_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "__CF_USER_TEXT_ENCODING",
  // Le chemin de l'agent SSH (pas une clé) : git push par SSH, après l'accord, dans une tâche de code.
  "SSH_AUTH_SOCK",
] as const;

/**
 * Un nom de variable qui porte un secret : jamais dans la liste blanche (vérifié par test/secrets.test.ts).
 * Volontairement large : mieux vaut refuser un nom anodin que laisser passer une clé.
 */
export const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS_?FILE|CREDENTIAL|AUTH(?!_SOCK)|COOKIE|SESSION|PRIVATE|^B2_|^AWS_|^GOOGLE_|^TELEGRAM_|^CLARK_|^ANTHROPIC_|^OPENAI_|^RESTIC_/i;

/** L'environnement de l'agent : la liste blanche, plus ce que l'appelant ajoute explicitement. */
export function agentEnv(extra: Record<string, string | undefined> = {}, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of AGENT_ENV_ALLOWLIST) {
    const v = source[name];
    if (v !== undefined) env[name] = v;
  }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v;
  return env;
}
