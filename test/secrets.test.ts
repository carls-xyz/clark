// Secrets hors de portée de l'agent (idée reprise d'Unharnessed : le système garde les clés).
// Les clés de .env ne vont qu'aux processus de Clark : jamais au moteur, à ses commandes ni au code d'un projet.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { AGENT_ENV_ALLOWLIST, agentEnv, SECRET_NAME } from "../src/core/agent-env.ts";
import { claudeEnv } from "../src/engines/claude-auth.ts";
import { codexProcessEnv, mcpEnvNames, writeCodexConfig } from "../src/engines/codex.ts";
import { runPrecheck } from "../src/scheduler/automation-run.ts";
import { Store } from "../src/memory/store.ts";

/** Les noms de .env.example : tout ce que l'utilisateur peut y ranger. */
const envExampleNames = readFileSync(resolve(import.meta.dirname, "../.env.example"), "utf8")
  .split("\n")
  .map((l) => l.match(/^([A-Z][A-Z0-9_]*)=/)?.[1])
  .filter((n): n is string => Boolean(n));

const SECRETS = {
  TELEGRAM_BOT_TOKEN: "bot123:secret",
  GOOGLE_CLIENT_SECRET: "gsecret",
  B2_ACCOUNT_KEY: "b2key",
  CLARK_BACKUP_PASSWORD_FILE: "/x/restic.pass",
  OPENAI_API_KEY: "sk-openai",
  OPENROUTER_API_KEY: "sk-or",
  NOTION_TOKEN: "ntn",
};

function withEnv<T>(vars: Record<string, string | undefined>, run: () => T): T {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    return run();
  } finally {
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

test("liste blanche : aucun nom de secret n'y passe (ce test doit échouer si on en ajoute un)", () => {
  for (const name of AGENT_ENV_ALLOWLIST) assert.doesNotMatch(name, SECRET_NAME, `${name} ressemble à un secret : il ne doit pas aller à l'agent`);
  // Rien de ce que .env peut contenir n'est transmis tel quel.
  for (const name of envExampleNames) assert.ok(!(AGENT_ENV_ALLOWLIST as readonly string[]).includes(name), `${name} (de .env) ne doit pas être dans la liste blanche`);
  // Le filtre reconnaît bien les secrets connus de Clark.
  for (const name of [...envExampleNames.filter((n) => !/^CLARK_(ENGINE|WEB_PORT|WEB_HOSTS|TAILSCALE_USERS|PREVIEW_HOST|OBSIDIAN_VAULT|BROWSER_EXECUTABLE|BROWSER_BLOCK|WHISPER_BIN|FFMPEG_BIN|SHELL|BRIEF_HOUR|IDEAS_HOUR|HEARTBEAT_MINUTES|MAX_USD_PER_DAY|MAX_USD_PER_TASK|ALERTS|PING_URL|PING_FAIL_ON_BAD|BACKUP_REPO|BACKUP_GOOGLE|BACKUP_DRILL_DAY)$|^OLLAMA_HOST$|^TELEGRAM_OWNER_ID$|^GOOGLE_CLIENT_ID$/.test(n)), ...Object.keys(SECRETS)])
    assert.match(name, SECRET_NAME, name);
});

test("agentEnv : seulement la liste blanche et ce que l'appelant ajoute", () => {
  const env = agentEnv({ CI: "1" }, { PATH: "/bin", HOME: "/h", ...SECRETS, CLARK_SANDBOX: "off" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", CI: "1" });
});

test("moteur Claude : ni Telegram, ni Google, ni restic ; la clé d'API seulement en mode API, retirée de ses commandes", () => {
  const sub = withEnv({ ...SECRETS, ANTHROPIC_API_KEY: undefined }, () => claudeEnv());
  for (const k of Object.keys(SECRETS)) assert.equal(sub[k], undefined, k);
  assert.equal(sub.ANTHROPIC_API_KEY, undefined);
  assert.equal(sub.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, undefined);
  assert.ok(sub.CLAUDE_CONFIG_DIR, "s'authentifie par son dossier Claude");
  assert.ok(sub.PATH);
  for (const k of Object.keys(sub)) assert.ok((AGENT_ENV_ALLOWLIST as readonly string[]).includes(k) || /^(CLAUDE_|ENABLE_CLAUDEAI_MCP_SERVERS$)/.test(k), `${k} ne devrait pas aller au moteur`);

  const api = withEnv({ ...SECRETS, ANTHROPIC_API_KEY: "sk-ant-x" }, () => claudeEnv());
  assert.equal(api.ANTHROPIC_API_KEY, "sk-ant-x", "le moteur en a besoin pour s'authentifier");
  assert.equal(api.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, "1", "Claude Code la retire de ses commandes, hooks et serveurs MCP");
  for (const k of Object.keys(SECRETS)) assert.equal(api[k], undefined, k);
});

test("moteur Codex : le processus reçoit la liste blanche et les variables des serveurs MCP ajoutés, ses commandes le strict minimum", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-secrets-"));
  const db = join(dir, "clark.db");
  const store = new Store(db);
  store.mcp.add({ name: "notion", transport: "stdio", command: "npx", args: ["-y", "x"], envVars: ["NOTION_TOKEN"] });
  assert.deepEqual(mcpEnvNames(db), ["NOTION_TOKEN"]);
  const env = codexProcessEnv(mcpEnvNames(db), { PATH: "/bin", HOME: "/h", ...SECRETS });
  // La clé OpenRouter va au processus Codex, qui en a besoin pour joindre OpenRouter ; aucun autre secret.
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", NOTION_TOKEN: "ntn", OPENROUTER_API_KEY: SECRETS.OPENROUTER_API_KEY });

  const home = join(dir, "codex-home");
  writeCodexConfig(home, db);
  const toml = readFileSync(join(home, "config.toml"), "utf8");
  assert.match(toml, /\[shell_environment_policy\]\ninherit = "core"/, "les commandes de Codex n'héritent ni de NOTION_TOKEN ni de la clé OpenRouter");
});

test("commande lancée par Clark (pré-vérification d'automatisation) : pas les secrets de .env", async () => {
  const out = await withEnv(SECRETS, () => runPrecheck("env | grep -E '^(CI|TELEGRAM|GOOGLE|B2_|OPENAI|OPENROUTER|NOTION|CLARK_)'", tmpdir()));
  assert.equal(out.ok, true);
  for (const [k, v] of Object.entries(SECRETS)) {
    assert.doesNotMatch(out.output, new RegExp(`^${k}=`, "m"), k);
    assert.ok(!out.output.includes(v), k);
  }
  assert.match(out.output, /^CI=1$/m);
});
