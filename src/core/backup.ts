import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { localParts } from "../scheduler/automations.ts";

/**
 * Sauvegardes.
 *
 * - Locale : chaque nuit à 3 h, une copie cohérente de la base (VACUUM INTO, même pendant que Clark tourne),
 *   vérifiée (PRAGMA integrity_check), dans data/backups/clark-AAAA-MM-JJ.db. Les 7 dernières sont gardées.
 * - Hors machine (facultative, CLARK_BACKUP_REPO) : chaque nuit à 3 h 30, une « copie préparée » (la base
 *   vérifiée, la mémoire cœur, la personnalité, la connexion Google, le dossier de travail sans les copies des
 *   tâches dev, et un manifeste) part dans un dépôt restic, chiffré. Rien n'est lu directement dans le dossier
 *   de Clark : .env et les connexions des moteurs ne peuvent pas s'y glisser.
 * - Exercice de restauration, chaque semaine : la dernière sauvegarde (distante, sinon locale) est restaurée
 *   dans un dossier temporaire et vérifiée. Le résultat est sur la page Santé ; un échec y fait une alerte.
 */
export const KEEP_BACKUPS = 7;
export const BACKUP_HOUR = 3;
export const REMOTE_MINUTE = 30;
export const DRILL_HOUR = 4;
/** Sans exercice réussi depuis tant de jours : un point sur la page Santé. */
export const DRILL_MAX_DAYS = 8;
/** Rétention restic : 7 quotidiennes, 4 hebdomadaires, 6 mensuelles ; données supprimées le dimanche seulement. */
export const RETENTION = ["--keep-daily", "7", "--keep-weekly", "4", "--keep-monthly", "6"];

/** Jamais dans une sauvegarde, même placés dans un dossier copié. */
const SECRET = /^\.env|^auth\.json$|\.pem$|\.key$|^id_(rsa|ed25519|ecdsa)|^credentials|^\.netrc$|restic-password/i;

/** Les tables qu'un exercice de restauration relit. */
const CORE_TABLES = ["memories", "messages", "tasks"];

/** Vérifie une base : intégrité, et (si demandé) que les tables principales se lisent. Renvoie l'erreur, ou null. */
export function checkDatabase(file: string, tables: string[] = []): string | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const r = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string } | undefined;
    if (r?.integrity_check !== "ok") return `intégrité : ${r?.integrity_check ?? "illisible"}`;
    for (const t of tables) db.prepare(`SELECT count(*) AS n FROM ${t}`).get();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message.split("\n")[0] : String(err);
  } finally {
    db?.close();
  }
}

/** Copie à chaud, puis vérifiée ; une copie abîmée est supprimée et l'erreur levée. */
function vacuumInto(db: DatabaseSync, file: string, check: (file: string) => string | null = checkDatabase) {
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const bad = check(file);
  if (bad) {
    rmSync(file, { force: true });
    throw new Error(`copie de la base abîmée (${bad})`);
  }
}

export function backupNow(db: DatabaseSync, dir: string, day: string, keep = KEEP_BACKUPS, check?: (file: string) => string | null): string | null {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `clark-${day}.db`);
  if (existsSync(file)) return null;
  vacuumInto(db, file, check);
  const old = readdirSync(dir)
    .filter((f) => /^clark-\d{4}-\d{2}-\d{2}\.db$/.test(f))
    .sort()
    .slice(0, -keep);
  for (const f of old) rmSync(join(dir, f), { force: true });
  return file;
}

// ── La copie préparée ─────────────────────────────────────────────────

export type Manifest = { version: 1; at: string; host: string; commit: string | null; files: { path: string; size: number; sha256: string }[] };

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else if (e.isFile()) out.push(relative(base, p));
  }
  return out.sort();
}

/**
 * Prépare dans `out` (vidé d'abord) ce qui part en sauvegarde : la base vérifiée, memory/, personnalite.md,
 * data/google/ (sauf google: false), workspace/ sans dev/, et manifest.json. Aucun secret (voir SECRET).
 */
export function prepareBundle(opts: { root: string; db: DatabaseSync; out: string; google?: boolean; commit?: string | null; now?: Date }): Manifest {
  const { root, out } = opts;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "data"), { recursive: true });
  vacuumInto(opts.db, join(out, "data", "clark.db"));
  const keep = (src: string) => !SECRET.test(basename(src));
  const copy = (from: string, to: string, filter: (src: string) => boolean = keep) => {
    if (existsSync(from)) cpSync(from, to, { recursive: true, filter, dereference: false });
  };
  copy(join(root, "memory"), join(out, "memory"));
  copy(join(root, "personnalite.md"), join(out, "personnalite.md"));
  if (opts.google !== false) copy(join(root, "data", "google"), join(out, "data", "google"));
  const dev = join(root, "workspace", "dev");
  copy(join(root, "workspace"), join(out, "workspace"), (src) => keep(src) && src !== dev && !src.startsWith(`${dev}/`));
  const files = listFiles(out).map((p) => ({ path: p, size: statSync(join(out, p)).size, sha256: sha256(join(out, p)) }));
  const manifest: Manifest = { version: 1, at: (opts.now ?? new Date()).toISOString(), host: hostname(), commit: opts.commit ?? null, files };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  return manifest;
}

/** Vérifie une copie restaurée : manifeste, chaque fichier (taille, empreinte), et la base. Renvoie l'erreur, ou null. */
export function verifyBundle(dir: string): string | null {
  const mf = join(dir, "manifest.json");
  if (!existsSync(mf)) return "manifeste absent";
  let m: Manifest;
  try {
    m = JSON.parse(readFileSync(mf, "utf8")) as Manifest;
  } catch {
    return "manifeste illisible";
  }
  for (const f of m.files) {
    const p = join(dir, f.path);
    if (!existsSync(p)) return `fichier manquant : ${f.path}`;
    if (statSync(p).size !== f.size || sha256(p) !== f.sha256) return `fichier différent : ${f.path}`;
  }
  const db = join(dir, "data", "clark.db");
  if (!existsSync(db)) return "base absente";
  const bad = checkDatabase(db, CORE_TABLES);
  return bad ? `base : ${bad}` : null;
}

/** Dans une restauration restic, la copie est rangée sous son chemin d'origine : on retrouve le dossier du manifeste. */
export function findBundle(dir: string): string | null {
  if (existsSync(join(dir, "manifest.json"))) return dir;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const found = findBundle(join(dir, e.name));
    if (found) return found;
  }
  return null;
}

// ── L'état des sauvegardes (page Santé, alertes) ──────────────────────

export type Result = { at: string; ok: boolean; detail: string | null };
export type BackupStatus = { local: Result | null; remote: (Result & { snapshots: number | null }) | null; drill: (Result & { source: "distante" | "locale" }) | null };

export class BackupStatusStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
  }
  get(): BackupStatus {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = 'backup_status'").get() as { value: string } | undefined;
    try {
      return { local: null, remote: null, drill: null, ...(row ? (JSON.parse(row.value) as Partial<BackupStatus>) : {}) };
    } catch {
      return { local: null, remote: null, drill: null };
    }
  }
  set(patch: Partial<BackupStatus>) {
    const next = { ...this.get(), ...patch };
    this.db.prepare("INSERT INTO app_settings (key, value) VALUES ('backup_status', ?) ON CONFLICT DO UPDATE SET value = excluded.value, updated_at = datetime('now')").run(JSON.stringify(next));
  }
}

// ── restic ────────────────────────────────────────────────────────────

export type ResticRun = (args: string[], env: NodeJS.ProcessEnv) => Promise<string>;

/** Ce que veut dire le code de sortie de restic, quand il s'arrête sans rien écrire. */
const RESTIC_CODES: Record<number, string> = {
  1: "erreur de restic",
  3: "sauvegarde incomplète : des fichiers n'ont pas pu être lus",
  10: "dépôt introuvable",
  11: "dépôt verrouillé par une autre opération",
  12: "mot de passe du dépôt refusé",
  130: "interrompu",
};

/** Le message d'un restic en échec : sa dernière ligne d'erreur, sinon son code de sortie et ce qu'il veut dire. Jamais la commande. */
export function resticFailure(args: string[], stderr: string, err: { code?: unknown; signal?: unknown; killed?: boolean }): string {
  const said = stderr.trim().split("\n").filter(Boolean).at(-1);
  if (said) return `restic ${args[0]} : ${said}`.slice(0, 300);
  if (err.killed || err.signal) return `restic ${args[0]} arrêté${err.signal ? ` (${String(err.signal)})` : ""}${err.killed ? " : délai dépassé ou Mac en veille" : ""}`;
  const code = typeof err.code === "number" ? err.code : null;
  return code === null ? `restic ${args[0]} a échoué sans message` : `restic ${args[0]} : ${RESTIC_CODES[code] ?? "échec"} (code ${code})`;
}

/** Le vrai restic. La sortie d'erreur remonte dans le message (sans secret : rien n'est passé en argument). */
export const realRestic: ResticRun = (args, env) =>
  new Promise((resolve, reject) => {
    execFile("restic", args, { env, timeout: 60 * 60_000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(resticFailure(args, String(stderr), err as { code?: unknown; signal?: unknown; killed?: boolean })));
      else resolve(String(stdout));
    });
  });

/** Variables passées à restic : le dépôt, le fichier du mot de passe, les identifiants du stockage. Pas le reste de .env. */
const PASS_THROUGH = /^(B2_|AWS_|AZURE_|GOOGLE_PROJECT_ID$|GOOGLE_APPLICATION_CREDENTIALS$|OS_|ST_|RCLONE_|HOME$|PATH$|TMPDIR$|USER$|LANG$)/;

export type RemoteConfig = { repo: string; passwordFile: string };

export function remoteConfig(env: NodeJS.ProcessEnv = process.env): RemoteConfig | { error: string } | null {
  const repo = env.CLARK_BACKUP_REPO?.trim();
  if (!repo) return null;
  const passwordFile = env.CLARK_BACKUP_PASSWORD_FILE?.trim();
  if (!passwordFile) return { error: "CLARK_BACKUP_PASSWORD_FILE manque (le fichier du mot de passe du dépôt)" };
  if (!existsSync(passwordFile)) return { error: `fichier du mot de passe introuvable : ${passwordFile}` };
  return { repo, passwordFile };
}

export function resticEnv(cfg: RemoteConfig, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { RESTIC_REPOSITORY: cfg.repo, RESTIC_PASSWORD_FILE: cfg.passwordFile };
  for (const [k, v] of Object.entries(env)) if (PASS_THROUGH.test(k) && v !== undefined) out[k] = v;
  return out;
}

/**
 * Un restic tué en route (délai dépassé, Mac en veille) laisse son verrou : tout ce qui suit est refusé
 * (« dépôt verrouillé »), nuit après nuit. « restic unlock » ne retire que les verrous morts (processus disparu,
 * ou plus de 30 min sans signe de vie) : un envoi en cours, même depuis une autre machine, garde le sien.
 * Un échec ici se tait : l'opération suivante dira la vraie cause.
 */
const dropDeadLocks = (run: ResticRun, env: NodeJS.ProcessEnv) => run(["unlock", "--quiet"], env).catch(() => "");

export const BUNDLE_DIR = (root: string) => join(root, "data", "backups", "lot");

/**
 * Sauvegarde distante : copie préparée (dans un dossier fixe : restic regroupe par chemin), envoi, rétention ;
 * les données en trop ne sont supprimées que le dimanche (prune, le plus coûteux). Renvoie le nombre de sauvegardes.
 * Une fois l'envoi réussi, tes données sont à l'abri : un rangement raté ensuite est signalé par `warn`, pas levé.
 */
export async function remoteBackup(opts: { root: string; db: DatabaseSync; cfg: RemoteConfig; run?: ResticRun; env?: NodeJS.ProcessEnv; commit?: string | null; now?: Date; warn?: (why: string) => void }): Promise<number | null> {
  const run = opts.run ?? realRestic;
  const env = resticEnv(opts.cfg, opts.env);
  const out = BUNDLE_DIR(opts.root);
  const now = opts.now ?? new Date();
  try {
    prepareBundle({ root: opts.root, db: opts.db, out, google: (opts.env ?? process.env).CLARK_BACKUP_GOOGLE?.trim().toLowerCase() !== "off", commit: opts.commit, now });
    await dropDeadLocks(run, env);
    await run(["backup", out, "--tag", "clark", "--host", hostname(), "--quiet"], env);
    try {
      const sunday = localParts(now).weekday === 7;
      await run(["forget", "--tag", "clark", "--group-by", "host,tags", ...RETENTION, ...(sunday ? ["--prune"] : []), "--quiet"], env);
      const list = JSON.parse(await run(["snapshots", "--tag", "clark", "--json"], env)) as unknown[];
      return Array.isArray(list) ? list.length : null;
    } catch (err) {
      opts.warn?.(err instanceof Error ? err.message : String(err));
      return null;
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** Restaure une sauvegarde restic (« latest » ou un identifiant) dans `target`, et rend le dossier de la copie. */
export async function remoteFetch(opts: { cfg: RemoteConfig; snapshot: string; target: string; run?: ResticRun; env?: NodeJS.ProcessEnv }): Promise<string> {
  const run = opts.run ?? realRestic;
  const env = resticEnv(opts.cfg, opts.env);
  const id = opts.snapshot === "latest" ? "latest" : opts.snapshot.replace(/[^\w]/g, "");
  await run(["restore", id, "--tag", "clark", "--target", opts.target], env);
  const dir = findBundle(opts.target);
  if (!dir) throw new Error("restauration sans manifeste (ce n'est pas une sauvegarde de Clark ?)");
  return dir;
}

/**
 * Exercice de restauration. Avec un dépôt : restic check, puis la dernière sauvegarde restaurée à part et vérifiée.
 * Sans : la dernière sauvegarde locale, vérifiée. Le dossier temporaire est toujours supprimé.
 */
export async function drill(opts: { backupDir: string; cfg: RemoteConfig | null; run?: ResticRun; env?: NodeJS.ProcessEnv; now?: Date }): Promise<Result & { source: "distante" | "locale" }> {
  const at = (opts.now ?? new Date()).toISOString();
  const tmp = mkdtempSync(join(tmpdir(), "clark-exercice-"));
  try {
    if (opts.cfg) {
      const run = opts.run ?? realRestic;
      await dropDeadLocks(run, resticEnv(opts.cfg, opts.env));
      await run(["check", "--quiet"], resticEnv(opts.cfg, opts.env));
      const dir = await remoteFetch({ cfg: opts.cfg, snapshot: "latest", target: tmp, run, env: opts.env });
      const bad = verifyBundle(dir);
      return { at, ok: !bad, detail: bad, source: "distante" };
    }
    const last = existsSync(opts.backupDir)
      ? readdirSync(opts.backupDir)
          .filter((f) => /^clark-\d{4}-\d{2}-\d{2}\.db$/.test(f))
          .sort()
          .at(-1)
      : undefined;
    if (!last) return { at, ok: false, detail: "aucune sauvegarde locale", source: "locale" };
    const copy = join(tmp, last);
    cpSync(join(opts.backupDir, last), copy);
    const bad = checkDatabase(copy, CORE_TABLES);
    return { at, ok: !bad, detail: bad ? `${last} : ${bad}` : last, source: "locale" };
  } catch (err) {
    return { at, ok: false, detail: err instanceof Error ? err.message : String(err), source: opts.cfg ? "distante" : "locale" };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Jour de l'exercice (1 = lundi … 7 = dimanche), ou null s'il est coupé. */
export function drillDay(env: NodeJS.ProcessEnv = process.env): number | null {
  const v = (env.CLARK_BACKUP_DRILL_DAY ?? "7").trim().toLowerCase();
  if (v === "off" || v === "0") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 7 ? n : 7;
}

/**
 * La planification : un relevé toutes les 10 minutes. À partir de 3 h : la copie locale du jour ; à partir de 3 h 30 :
 * la sauvegarde distante, rattrapée si le Mac dormait ou s'est endormi pendant (voir remoteDue) ; 4 h le jour
 * choisi : l'exercice. Une ligne au journal par opération, jamais par relevé.
 */

/** Entre deux essais de sauvegarde distante qui ont échoué, et au plus tant d'essais par créneau. */
export const REMOTE_RETRY_MS = 30 * 60_000;
export const REMOTE_MAX_TRIES = 4;

/** Le créneau de la sauvegarde distante qu'on doit avoir fait : 3 h 30 aujourd'hui s'il est passé, sinon hier (heure locale). */
export function remoteSlot(now: Date): string {
  const p = localParts(now);
  const passed = p.hour > BACKUP_HOUR || (p.hour === BACKUP_HOUR && p.minute >= REMOTE_MINUTE);
  if (passed) return p.date;
  return localParts(new Date(now.getTime() - 86_400_000)).date;
}

/**
 * Faut-il lancer la sauvegarde distante ? Oui si aucune n'a réussi depuis le créneau (3 h 30), quelle que soit
 * l'heure : un Mac endormi à 3 h 30 la rattrape à son réveil. Après un échec (coupure par la veille, réseau),
 * on réessaie au bout de 30 min, 4 fois au plus par créneau.
 */
export function remoteDue(now: Date, lastOk: string | null, tries: { slot: string; count: number; last: number }): boolean {
  const slot = remoteSlot(now);
  const start = slotStart(slot).getTime();
  if (lastOk && Date.parse(lastOk) >= start) return false; // déjà faite pour ce créneau
  if (tries.slot === slot && (tries.count >= REMOTE_MAX_TRIES || now.getTime() - tries.last < REMOTE_RETRY_MS)) return false;
  return now.getTime() >= start;
}

/** L'instant du créneau (3 h 30 heure locale) du jour donné. */
function slotStart(day: string): Date {
  // 3 h 30 heure locale (à Paris : 2 h 30 UTC en hiver, 1 h 30 en été) : on cherche l'instant qui affiche 03:30.
  for (const utcHour of [1, 2]) {
    const d = new Date(`${day}T0${utcHour}:${String(REMOTE_MINUTE).padStart(2, "0")}:00Z`);
    const p = localParts(d);
    if (p.date === day && p.hour === BACKUP_HOUR && p.minute === REMOTE_MINUTE) return d;
  }
  return new Date(`${day}T02:${REMOTE_MINUTE}:00Z`);
}

let remoteWork = false;
/** Un envoi ou un exercice de restauration est en cours : le Mac ne doit pas s'endormir dessus. */
export const backupRunning = () => remoteWork;

export function startBackups(db: DatabaseSync, dir: string, opts: { root?: string; status?: BackupStatusStore; run?: ResticRun; commit?: () => string | null; now?: () => Date } = {}): () => void {
  const now = opts.now ?? (() => new Date());
  const status = opts.status;
  let tries = { slot: "", count: 0, last: 0 };
  let drillDone: string | null = null;
  let busy = false;
  const tick = async () => {
    const p = localParts(now());
    if (!db.isOpen || busy) return;
    busy = true;
    try {
      // La copie locale du jour, dès 3 h (ou au réveil si le Mac dormait) : une seule par jour.
      if (p.hour >= BACKUP_HOUR) {
        try {
          const file = backupNow(db, dir, p.date);
          if (file) {
            console.log(`[clark] base sauvegardée : ${file}`);
            status?.set({ local: { at: now().toISOString(), ok: true, detail: basename(file) } });
          }
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          console.warn("[clark] sauvegarde de la base impossible :", why);
          status?.set({ local: { at: now().toISOString(), ok: false, detail: why } });
        }
      }
      const cfg = remoteConfig();
      const lastOk = status?.get().remote?.ok ? status.get().remote!.at : null;
      if (opts.root && status && cfg && remoteDue(now(), lastOk, tries)) {
        const slot = remoteSlot(now());
        tries = { slot, count: tries.slot === slot ? tries.count + 1 : 1, last: now().getTime() };
        if ("error" in cfg) {
          status.set({ remote: { at: now().toISOString(), ok: false, detail: cfg.error, snapshots: null } });
          console.warn(`[clark] sauvegarde distante : ${cfg.error}`);
        } else {
          remoteWork = true;
          try {
            let left: string | null = null;
            const n = await remoteBackup({ root: opts.root, db, cfg, run: opts.run, commit: opts.commit?.() ?? null, now: now(), warn: (why) => (left = why) });
            status.set({ remote: { at: now().toISOString(), ok: true, detail: left, snapshots: n ?? status.get().remote?.snapshots ?? null } });
            console.log(`[clark] sauvegarde distante faite (${n ?? "?"} gardées)${left ? ` ; rangement des anciennes raté : ${left}` : ""}`);
          } catch (err) {
            const why = err instanceof Error ? err.message : String(err);
            status.set({ remote: { at: now().toISOString(), ok: false, detail: why, snapshots: status.get().remote?.snapshots ?? null } });
            console.warn(`[clark] sauvegarde distante impossible : ${why}`);
          } finally {
            remoteWork = false;
          }
        }
      }
      const day = drillDay();
      if (status && day !== null && p.weekday === day && p.hour === DRILL_HOUR && drillDone !== p.date) {
        drillDone = p.date;
        const c = remoteConfig();
        remoteWork = true;
        const r = await drill({ backupDir: dir, cfg: c && !("error" in c) ? c : null, run: opts.run, now: now() });
        status.set({ drill: r });
        console.log(r.ok ? `[clark] exercice de restauration réussi (${r.source})` : `[clark] exercice de restauration en échec (${r.source}) : ${r.detail}`);
      }
    } finally {
      busy = false;
      remoteWork = false;
    }
  };
  const timer = setInterval(() => void tick(), 10 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
