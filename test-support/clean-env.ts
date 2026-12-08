/**
 * Chargé avant chaque fichier de test (`npm test`, option `--import`) : isole les tests des réglages
 * de l'utilisateur, qu'ils viennent de l'environnement ou du fichier .env local.
 *
 * 1. Retire les réglages `CLARK_*` hérités. Quand Clark lance les tests d'une tâche dev, il leur passe
 *    son propre environnement (Accords « tout », moteur de secours activé…) : les tests qui supposent
 *    ces réglages coupés par défaut échouaient alors sans rapport avec le code.
 * 2. Pointe `CLARK_ENV_FILE` vers un fichier absent, dans un dossier temporaire propre à ce processus :
 *    src/config.ts ne recharge pas le .env local, et une écriture de réglage depuis un test
 *    (setEnvVars sans fichier explicite) n'atteint jamais le vrai .env.
 * 3. Range les jetons OAuth des serveurs MCP dans un dossier temporaire, jamais dans data/mcp-oauth/.
 *
 * Un test qui a besoin d'un réglage le pose lui-même. Rien d'autre n'est touché.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

for (const key of Object.keys(process.env)) {
  if (key.startsWith("CLARK_")) delete process.env[key];
}
process.env.CLARK_ENV_FILE = join(mkdtempSync(join(tmpdir(), "clark-test-env-")), ".env");
process.env.CLARK_MCP_OAUTH_DIR = mkdtempSync(join(tmpdir(), "clark-test-mcp-oauth-"));
