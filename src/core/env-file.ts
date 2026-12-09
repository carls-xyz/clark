import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { paths } from "../config.ts";

/**
 * Les variables de .env que l'utilisateur peut régler depuis l'interface (Réglages › Connexions,
 * Moteurs) au lieu d'ouvrir le fichier : identifiants Google, Telegram, clés d'API, coffre, etc.
 *
 * Seules celles de cette liste (et celles déclarées par un outil externe ajouté) s'écrivent : jamais
 * une variable qui changerait la façon dont node ou le système se lancent. Un secret ne repart jamais
 * vers la page : elle ne voit que « renseigné » ou non.
 */
export type EnvVarDef = {
  name: string;
  /** Clé, jeton, mot de passe : jamais renvoyé à la page. */
  secret: boolean;
  /** Lu à chaque usage (now) ou seulement au démarrage de Clark (restart). */
  apply: "now" | "restart";
};

export const ENV_VARS: EnvVarDef[] = [
  { name: "GOOGLE_CLIENT_ID", secret: false, apply: "now" },
  { name: "GOOGLE_CLIENT_SECRET", secret: true, apply: "now" },
  { name: "TELEGRAM_BOT_TOKEN", secret: true, apply: "restart" },
  { name: "SLACK_USER_TOKEN", secret: true, apply: "now" },
  { name: "TELEGRAM_OWNER_ID", secret: false, apply: "restart" },
  { name: "ANTHROPIC_API_KEY", secret: true, apply: "restart" },
  { name: "OPENAI_API_KEY", secret: true, apply: "restart" },
  { name: "CLARK_OBSIDIAN_VAULT", secret: false, apply: "restart" },
  { name: "CLARK_IMESSAGE_SELF", secret: false, apply: "restart" },
  { name: "CLARK_WEB_HOSTS", secret: false, apply: "restart" },
  { name: "CLARK_TAILSCALE_USERS", secret: false, apply: "restart" },
  { name: "CLARK_PREVIEW_HOST", secret: false, apply: "restart" },
  { name: "CLARK_BROWSER_BLOCK", secret: false, apply: "now" },
];

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Variables qui changent le lancement de node, du shell ou de l'éditeur de liens : jamais par l'interface. */
const FORBIDDEN = /^(PATH|HOME|SHELL|USER|TMPDIR|NODE_.*|NPM_.*|DYLD_.*|LD_.*|BASH_.*|ENV|IFS|PS4|PYTHON.*|PERL.*|RUBY.*|GIT_.*|SSH_.*|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|CLARK_(?!OBSIDIAN_VAULT$|IMESSAGE_SELF$|WEB_HOSTS$|TAILSCALE_USERS$|BROWSER_BLOCK$).*)$/;

export const envFile = () => process.env.CLARK_ENV_FILE?.trim() || resolve(paths.root, ".env");

/** La définition d'une variable réglable : de la liste, ou déclarée par un outil externe (toujours traitée en secret). */
export function envDef(name: string, extra: readonly string[] = []): EnvVarDef | null {
  const known = ENV_VARS.find((d) => d.name === name);
  if (known) return known;
  if (extra.includes(name) && NAME.test(name) && !FORBIDDEN.test(name)) return { name, secret: true, apply: "now" };
  return null;
}

/** Ce que la page peut voir : renseignée ou non, et la valeur seulement si ce n'est pas un secret. */
export function envView(extra: readonly string[] = []) {
  const out: Record<string, { set: boolean; value: string | null; secret: boolean }> = {};
  for (const d of [...ENV_VARS, ...extra.map((n) => envDef(n, extra)).filter((d): d is EnvVarDef => d !== null)]) {
    const v = process.env[d.name]?.trim() ?? "";
    out[d.name] = { set: v !== "", value: d.secret || !v ? null : v, secret: d.secret };
  }
  return out;
}

/**
 * Une valeur sur une ligne de .env, relue telle quelle par node : nue si elle n'a que des caractères
 * simples, sinon entre apostrophes (rien n'y est interprété), ou entre accents graves. null : impossible.
 */
function quote(v: string): string | null {
  if (/^[A-Za-z0-9_@.,:/+\-=]*$/.test(v)) return v;
  if (!v.includes("'")) return `'${v}'`;
  if (!v.includes("`")) return `\`${v}\``;
  return null;
}

/**
 * Écrit des variables dans .env (null : la retire) en gardant le reste du fichier tel quel, puis les
 * applique à ce processus. Renvoie s'il faut redémarrer Clark pour qu'elles prennent effet.
 */
export function setEnvVars(values: Record<string, unknown>, extra: readonly string[] = [], file = envFile()): { error: string } | { ok: true; restart: boolean } {
  const entries = Object.entries(values);
  if (!entries.length) return { error: "Rien à enregistrer" };
  const defs: [EnvVarDef, string | null][] = [];
  for (const [name, raw] of entries) {
    const d = envDef(name, extra);
    if (!d) return { error: `Variable non réglable ici : ${name}` };
    if (raw !== null && typeof raw !== "string") return { error: `Valeur invalide pour ${name}` };
    const v = raw === null ? null : raw.trim();
    if (v !== null && /[\r\n\0]/.test(v)) return { error: `${name} : une seule ligne, sans caractère spécial` };
    if (v !== null && v.length > 4096) return { error: `${name} : valeur trop longue` };
    if (v !== null && quote(v) === null) return { error: `${name} : la valeur ne peut pas contenir à la fois ' et \`` };
    defs.push([d, v === "" ? null : v]);
  }
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  for (const [d, v] of defs) {
    // Une variable écrite plusieurs fois : node garde la dernière. On n'en laisse qu'une, à la place de la première.
    const re = new RegExp(`^\\s*(export\\s+)?${d.name}\\s*=`);
    const at = lines.findIndex((l) => re.test(l));
    for (let i = lines.length - 1; i > at && at >= 0; i--) if (re.test(lines[i])) lines.splice(i, 1);
    if (v === null) {
      if (at >= 0) lines.splice(at, 1);
    } else if (at >= 0) lines[at] = `${d.name}=${quote(v)!}`;
    else {
      if (lines.length && lines.at(-1) === "") lines.pop();
      lines.push(`${d.name}=${quote(v)!}`, "");
    }
  }
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, lines.join("\n"), { mode: 0o600 });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
  for (const [d, v] of defs) {
    if (v === null) delete process.env[d.name];
    else process.env[d.name] = v;
  }
  return { ok: true, restart: defs.some(([d]) => d.apply === "restart") };
}
