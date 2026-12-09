import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ownerName } from "../core/owner.ts";
import { redactSecrets } from "../core/redact.ts";
import { stepView, type EndReason, type Step, type StepKind, type Task } from "../tasks/journal.ts";
import { INTERRUPTED_RUN_NOTE, type AutomationRun } from "./automations.ts";

/**
 * Fiche d'échec d'une exécution d'automatisation : la dernière étape réussie, la première erreur
 * bloquante, quelques lignes de journal, et les autres exécutions en échec pour la même cause.
 *
 * Tout ce qui sort d'ici est ASSAINI côté serveur (secrets, adresses, chemins personnels, numéros) et
 * BORNÉ ; une ligne qui ne peut pas l'être de façon fiable est omise, jamais montrée « au mieux ».
 * La signature de regroupement est calculée sur ces textes assainis : moteur + étape + erreur normalisée,
 * de façon prudente (une erreur inconnue n'est jamais regroupée).
 *
 * Lecture seule : rien n'est écrit en base. Les anciennes exécutions (sans étapes, sans moteur, sans
 * cause de fin) donnent des états explicites (« Étape inconnue », « traces absentes »).
 */

/** Où chercher les autres échecs pour le compteur : les N dernières exécutions, toutes automatisations confondues. */
export const GROUP_WINDOW = 200;
/** Exécutions d'origine listées sous le compteur (le compteur, lui, compte tout le périmètre). */
const GROUP_LIST = 20;
const ERROR_CHARS = 300;
const LINE_CHARS = 200;
const LOG_LINES = 5;
export const UNKNOWN_STEP = "Étape inconnue";

export type FailureOutcome = "failed" | "interrupted";

export type FailureCard = {
  run: { id: number; automationId: number; name: string; kind: string; at: string; manual: boolean; taskId: number | null; devTaskId: number | null };
  outcome: FailureOutcome;
  /** Pour une interruption : par qui ou quoi (arrêt de Clark, à ta demande, coupure du moteur). */
  interruption: string | null;
  engine: string | null;
  /** absent : aucune trace (ancienne exécution, ou échec avant la tâche) ; partial : tâche sans étapes ; ok. */
  traces: "absent" | "partial" | "ok";
  lastSuccess: { text: string; at: string } | null;
  firstError: {
    step: string;
    /** null : pas de message (inconnue) ou omis (pas assainissable). */
    message: string | null;
    omitted: boolean;
  };
  log: { lines: { status: string; text: string }[]; omitted: number };
  group: { signature: string; count: number; window: number; runs: GroupRun[]; kinds: string[] } | null;
};

export type GroupRun = { runId: number; automationId: number; name: string; kind: string; at: string; taskId: number | null };

// ── Assainissement ─────────────────────────────────────────────────────

/** Ce qui ne s'assainit pas de façon fiable : la ligne entière est omise. */
const UNSAFE = [/-----BEGIN [A-Z ]*PRIVATE KEY/i, /\bssh-(?:rsa|ed25519) AAAA/];

const MASKS: [RegExp, string][] = [
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 •••"],
  [/\b(authorization|cookie|set-cookie)\s*[:=]\s*[^\s,;]+(?:\s+[^\s,;]+)?/gi, "$1: •••"],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, "•••"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "•••"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "•••"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "•••"],
  // Mot-clé suivi d'une valeur : la valeur part.
  [/\b(password|passwd|pwd|mot de passe|secret|client_secret|token|access_token|refresh_token|api[_-]?key|apikey|private[_-]?key|session(?:id)?)(["']?\s*[:=]\s*)(["']?)[^\s"',;&]+/gi, "$1$2$3•••"],
  // Identifiants dans une adresse, puis paramètres et fragment.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, "$1•••@"],
  [/\b(https?:\/\/[^\s?#"'<>«»)]+)[?#][^\s"'<>«»)]*/gi, "$1?•••"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "•••@•••"],
  // Dossier personnel : le nom du compte part.
  [/\/(?:Users|home)\/[^/\s"'«»]+/g, "~"],
  [/\b[A-Z]:\\Users\\[^\\\s"']+/gi, "~"],
  // IBAN, cartes, téléphones.
  [/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g, "•••"],
  [/\b\d(?:[ -]?\d){12,18}\b/g, "•••"],
  [/(?:\+\d{1,3}[ .-]?|\b0)[1-9](?:[ .-]?\d{2}){4}\b/g, "•••"],
  // Longs jetons : 24+ caractères mêlant lettres et chiffres, ou 32+ hexadécimaux.
  [/\b(?=[A-Za-z0-9_-]{24,}\b)(?=[A-Za-z_-]*\d)(?=[0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, "•••"],
];

/** Après masquage, un mot-clé sensible suivi d'autre chose qu'un masque : pas fiable, on omet. */
const LEFTOVER = /\b(password|passwd|mot de passe|secret|token|api[_-]?key|private[_-]?key|cookie|authorization)\b\s*["']?\s*[:=]\s*["']?(?!•••)\S/i;

/**
 * Une ligne assainie et bornée, ou null si elle ne peut pas l'être de façon fiable.
 * Exportée pour les tests ; la fiche ne sert jamais un texte qui n'est pas passé par ici.
 */
export function sanitizeLine(raw: string | null | undefined, max = LINE_CHARS): string | null {
  if (raw === null || raw === undefined) return null;
  let text = String(raw)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  if (UNSAFE.some((re) => re.test(text))) return null;
  text = redactSecrets(text);
  for (const [re, by] of MASKS) text = text.replace(re, by);
  if (LEFTOVER.test(text)) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// ── Erreur et signature ────────────────────────────────────────────────

/** Messages qui ne disent rien de la cause : jamais regroupés. */
const VAGUE = /^(?:raison inconnue|pas abouti|pas aboutie|erreur|erreur inconnue|unknown|unknown error|error|failed|échec|\(pas de réponse\)|raison non donnée|codex s'est arrêté)\.?$/i;

/**
 * Erreur normalisée, de façon PRUDENTE, sur un texte déjà assaini : seules les parties qui varient d'une
 * exécution à l'autre sans changer la cause sont remplacées (dates, heures, identifiants longs, grands
 * nombres, dossiers temporaires). Les petits nombres (codes HTTP, codes de sortie), les hôtes et les
 * chemins restent : 429 et 500 ne sont pas la même cause. Contrairement à `errorSignature` (page Santé),
 * qui remplace tous les chiffres. null : erreur inconnue ou trop vague pour être regroupée.
 */
export function normalizeError(message: string | null): string | null {
  if (!message) return null;
  const text = message.trim();
  if (!text || VAGUE.test(text)) return null;
  const key = text
    .normalize("NFC")
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?\b/g, "<date>")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, "<heure>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/g, "<id>")
    .replace(/(?:\/private)?\/(?:tmp|var\/folders)\/\S+/g, "<tmp>")
    .replace(/\b\d{5,}\b/g, "<n>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|secondes?|min|minutes?)\b/g, "<durée>")
    .replace(/\s+/g, " ")
    .replace(/[\s.;:,]+$/, "")
    .trim()
    .slice(0, 200);
  if (!key || VAGUE.test(key)) return null;
  return key;
}

/** La signature : moteur + étape + erreur normalisée. null si l'erreur est inconnue. */
export function failureSignature(engine: string | null, stepKey: string, normalized: string | null): string | null {
  if (!normalized) return null;
  return createHash("sha256").update(["v1", engine ?? "?", stepKey, normalized].join("\u0000")).digest("hex").slice(0, 16);
}

/**
 * La raison d'un échec, extraite des messages fixes écrits par Clark (src/engines/codex.ts,
 * src/core/agent.ts). Les mêmes préfixes que l'auto-amélioration (src/core/improve.ts). Sinon : la
 * première ligne. `engineStart` : l'échec est arrivé au démarrage du moteur, avant toute étape.
 */
function reasonOf(result: string | null): { reason: string | null; engineStart: boolean } {
  const text = (result ?? "").trim().replace(/^\((?:Nouvelle conversation : |Je n'ai pas pu rouvrir notre conversation)[^\n]*\)\s*/, "");
  if (!text) return { reason: null, engineStart: false };
  const line = text.split("\n")[0];
  let m = /^Codex a échoué : (.*)$/.exec(line);
  if (m) return { reason: m[1], engineStart: false };
  m = /^Je me suis arrêté sur une erreur \((.*)\)\.(?: Aucune écriture n'était en cours.*)?$/.exec(line);
  if (m) return { reason: m[1], engineStart: false };
  m = /^Impossible de lancer Codex : (.*)$/.exec(line);
  if (m) return { reason: m[1], engineStart: true };
  if (/^Je ne suis pas connecté à ChatGPT/.test(line)) return { reason: "Codex n'est pas connecté à ChatGPT", engineStart: true };
  if (/^Il me manque un accès à Claude/.test(line)) return { reason: "Accès à Claude manquant", engineStart: true };
  m = /^Codex n'a pas pu ouvrir de conversation(.*)$/.exec(line);
  if (m) return { reason: line, engineStart: true };
  return { reason: line, engineStart: false };
}

// ── Lecture des données ────────────────────────────────────────────────

type RunRow = AutomationRun & { name: string | null; kind: string | null; a_engine: string | null };
type TaskRow = Task & { outcome?: string | null; outcome_note?: string | null; end_reason?: string | null };
type DevRow = { id: number; status: string; error: string | null; engine: string | null };

const KIND_LABEL: Record<string, string> = { chat: "message", team: "équipe", dev: "tâche dev" };
const PRIVATE_KINDS = new Set<StepKind>(["memoire", "coffre", "mail", "agenda", "message", "agent", "code"]);
const PRIVATE_TEXT: Partial<Record<StepKind, string>> = {
  memoire: "mémoire",
  coffre: "coffre Obsidian",
  mail: "mails",
  agenda: "agenda",
  message: "message",
  agent: "confie une mission à un agent",
  code: "lance une tâche de code",
};
const STEP_STATUS: Record<string, string> = { done: "réussie", verified: "vérifiée", error: "erreur", denied: "refusée", expired: "expirée", running: "coupée", awaiting_approval: "en attente" };

/** Le nom court d'un outil, pour la signature : « mcp__memory__recall » → « recall ». */
const toolKey = (tool: string) => tool.replace(/^mcp__[a-z0-9_-]+__/, "");

/** Ce que fait une étape, assaini ; les familles privées (mémoire, mails, messages…) sans leur contenu. */
function stepText(s: Step): string | null {
  const v = stepView(s.tool, s.input);
  if (PRIVATE_KINDS.has(v.kind)) return PRIVATE_TEXT[v.kind] ?? toolKey(s.tool);
  // La recherche web porte la question de l'utilisateur : seulement le fait.
  if (s.tool === "WebSearch") return "cherche sur le web";
  const name = ownerName();
  return sanitizeLine(name ? v.text.split(name).join("l'utilisateur") : v.text, LINE_CHARS);
}

function stepsOf(db: DatabaseSync, taskId: number): Step[] {
  return db.prepare("SELECT * FROM steps WHERE task_id = ? OR task_id IN (SELECT id FROM tasks WHERE parent_id = ?) ORDER BY id").all(taskId, taskId) as Step[];
}

function taskOf(db: DatabaseSync, id: number | null): TaskRow | undefined {
  return id ? (db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined) : undefined;
}

function devOf(db: DatabaseSync, id: number | null): DevRow | undefined {
  if (!id) return undefined;
  try {
    return db.prepare("SELECT id, status, error, engine FROM dev_tasks WHERE id = ?").get(id) as DevRow | undefined;
  } catch {
    return undefined; // base sans la table dev (tests réduits)
  }
}

function runRow(db: DatabaseSync, id: number): RunRow | undefined {
  return db.prepare("SELECT r.*, a.name AS name, a.kind AS kind, a.engine AS a_engine FROM automation_runs r LEFT JOIN automations a ON a.id = r.automation_id WHERE r.id = ?").get(id) as RunRow | undefined;
}

/** Le moteur de la tâche, ou de ses agents (équipe), ou celui de la tâche dev. */
function engineOf(db: DatabaseSync, task: TaskRow | undefined, dev: DevRow | undefined): string | null {
  if (task?.engine) return task.engine;
  if (task) {
    const child = db.prepare("SELECT engine FROM tasks WHERE parent_id = ? AND engine IS NOT NULL ORDER BY id LIMIT 1").get(task.id) as { engine: string } | undefined;
    if (child) return child.engine;
  }
  return dev?.engine ?? null;
}

const endReasonOf = (t: TaskRow | undefined): EndReason | null =>
  t?.end_reason === "interrupted" || t?.end_reason === "stopped" || t?.end_reason === "error" ? t.end_reason : null;

/**
 * Échec, interruption, ou rien à montrer (null : pas en échec). Le signal du moteur (end_reason) d'abord ;
 * pour les anciennes tâches, les messages fixes de Clark (comme `userStopped`, src/core/health.ts).
 */
function classify(run: RunRow, task: TaskRow | undefined, dev: DevRow | undefined): { outcome: FailureOutcome; interruption: string | null } | null {
  if (run.status === "failed" && (run.note ?? "").startsWith(INTERRUPTED_RUN_NOTE)) return { outcome: "interrupted", interruption: "Arrêt de Clark avant la création de la tâche" };
  if (task) {
    const why = endReasonOf(task);
    const result = task.result ?? "";
    if (why === "stopped" || (!why && /Arrêté à ta demande/.test(result))) return { outcome: "interrupted", interruption: "Arrêtée à ta demande" };
    if (why === "interrupted" || (!why && /Je me suis arrêté avant la fin/.test(result))) return { outcome: "interrupted", interruption: "Le moteur s'est arrêté avant la fin" };
    if (task.status === "abandoned") return { outcome: "interrupted", interruption: "Coupée par un redémarrage, puis abandonnée" };
    if (task.status === "needs_check" && /^J'ai été coupé/.test(result)) return { outcome: "interrupted", interruption: "Coupée par un redémarrage pendant une écriture" };
    if (task.status === "failed" || task.status === "needs_check" || run.status === "failed") return { outcome: "failed", interruption: null };
    return null;
  }
  if (dev) return dev.status === "failed" ? { outcome: "failed", interruption: null } : null;
  return run.status === "failed" ? { outcome: "failed", interruption: null } : null;
}

type Core = {
  run: RunRow;
  task: TaskRow | undefined;
  dev: DevRow | undefined;
  steps: Step[];
  outcome: FailureOutcome;
  interruption: string | null;
  engine: string | null;
  stepKey: string;
  stepLabel: string;
  message: string | null;
  omitted: boolean;
  failing: Step | undefined;
  lastDone: Step | undefined;
  signature: string | null;
};

/** Le cœur de la fiche (sans le journal ni le groupe) : aussi ce qui sert à compter les autres échecs. */
function core(db: DatabaseSync, run: RunRow): Core | null {
  const task = taskOf(db, run.task_id);
  const dev = devOf(db, run.dev_task_id);
  const kind = classify(run, task, dev);
  if (!kind) return null;
  const steps = task ? stepsOf(db, task.id) : [];
  const engine = engineOf(db, task, dev);
  let lastDoneIdx = -1;
  steps.forEach((s, i) => {
    if (s.status === "done" || s.status === "verified") lastDoneIdx = i;
  });
  const lastDone = lastDoneIdx >= 0 ? steps[lastDoneIdx] : undefined;
  // L'étape bloquante : la première après la dernière réussite qui a échoué, été refusée, expirée ou coupée.
  const failing = steps.slice(lastDoneIdx + 1).find((s) => s.status === "error" || s.status === "denied" || s.status === "expired" || s.status === "running");

  // Le message d'erreur : ce que l'agent a dit (report_failure), le message du moteur, la note de l'exécution, la tâche dev.
  let raw: string | null = null;
  let engineStart = false;
  if (task) {
    if (task.outcome === "failed" && task.outcome_note) raw = task.outcome_note;
    else {
      const r = reasonOf(task.result);
      raw = r.reason;
      engineStart = r.engineStart;
    }
  } else if (dev) raw = dev.error;
  else raw = run.note;
  if ((!raw || VAGUE.test(raw.trim())) && failing?.output) raw = failing.output.split("\n").find((l) => l.trim()) ?? null;

  let stepKey = "?";
  let stepLabel = UNKNOWN_STEP;
  if (failing) {
    stepKey = toolKey(failing.tool);
    stepLabel = stepText(failing) ?? toolKey(failing.tool);
  } else if (engineStart) {
    stepKey = "demarrage-moteur";
    stepLabel = "Démarrage du moteur";
  } else if (!task && !dev && run.status === "failed" && kind.outcome === "failed") {
    stepKey = "lancement";
    stepLabel = "Lancement de l'automatisation";
  }

  const message = sanitizeLine(raw, ERROR_CHARS);
  const omitted = Boolean(raw && raw.trim()) && message === null;
  // Seuls les échecs se regroupent : une interruption n'est pas une cause d'erreur.
  const signature = kind.outcome === "failed" && !omitted ? failureSignature(engine, stepKey, normalizeError(message)) : null;
  return { run, task, dev, steps, ...kind, engine, stepKey, stepLabel, message, omitted, failing, lastDone, signature };
}

/** Quelques lignes du journal autour de l'échec : jusqu'à l'étape bloquante (ou la dernière), assainies. */
function logOf(c: Core): FailureCard["log"] {
  if (!c.steps.length) return { lines: [], omitted: 0 };
  const end = c.failing ? c.steps.indexOf(c.failing) : c.steps.length - 1;
  const slice = c.steps.slice(Math.max(0, end - LOG_LINES + 1), end + 1);
  const lines: FailureCard["log"]["lines"] = [];
  let omitted = 0;
  for (const s of slice) {
    const text = stepText(s);
    if (!text) {
      omitted++;
      continue;
    }
    let detail = "";
    // La sortie d'une étape en erreur, première ligne seulement, et jamais celle d'une famille privée.
    if ((s.status === "error" || s.status === "denied") && s.output && !PRIVATE_KINDS.has(stepView(s.tool, s.input).kind)) {
      const out = sanitizeLine(s.output.split("\n").find((l) => l.trim()) ?? "", 160);
      if (out) detail = ` — ${out}`;
      else if (s.output.trim()) omitted++;
    }
    lines.push({ status: STEP_STATUS[s.status] ?? s.status, text: `${text}${detail}` });
  }
  return { lines, omitted };
}

function groupOf(db: DatabaseSync, c: Core): FailureCard["group"] {
  if (!c.signature) return null;
  const recent = db
    .prepare("SELECT r.*, a.name AS name, a.kind AS kind, a.engine AS a_engine FROM automation_runs r LEFT JOIN automations a ON a.id = r.automation_id ORDER BY r.id DESC LIMIT ?")
    .all(GROUP_WINDOW) as RunRow[];
  const same: GroupRun[] = [];
  for (const r of recent) {
    // Une exécution encore en cours ou sautée n'est pas un échec : pas besoin de la relire en entier.
    if (r.status === "skipped") continue;
    const other = r.id === c.run.id ? c : core(db, r);
    if (other?.signature !== c.signature) continue;
    same.push({ runId: r.id, automationId: r.automation_id, name: r.name ?? "Automatisation supprimée", kind: KIND_LABEL[r.kind ?? ""] ?? "?", at: r.created_at, taskId: r.task_id });
  }
  // L'exécution affichée est toujours comptée, même si elle sort du périmètre (plus ancienne).
  if (!same.some((g) => g.runId === c.run.id))
    same.push({ runId: c.run.id, automationId: c.run.automation_id, name: c.run.name ?? "Automatisation supprimée", kind: KIND_LABEL[c.run.kind ?? ""] ?? "?", at: c.run.created_at, taskId: c.run.task_id });
  return { signature: c.signature, count: same.length, window: GROUP_WINDOW, runs: same.slice(0, GROUP_LIST), kinds: [...new Set(same.map((g) => g.kind))] };
}

/** La fiche d'une exécution, ou null si elle n'existe pas ou n'est pas en échec (ni interrompue). */
export function failureCard(db: DatabaseSync, runId: number): FailureCard | null {
  const run = runRow(db, runId);
  if (!run) return null;
  const c = core(db, run);
  if (!c) return null;
  const lastText = c.lastDone ? stepText(c.lastDone) : null;
  return {
    run: {
      id: run.id,
      automationId: run.automation_id,
      name: run.name ?? "Automatisation supprimée",
      kind: KIND_LABEL[run.kind ?? ""] ?? "?",
      at: run.created_at,
      manual: run.manual === 1,
      taskId: run.task_id,
      devTaskId: run.dev_task_id,
    },
    outcome: c.outcome,
    interruption: c.interruption,
    engine: c.engine,
    traces: !c.task ? "absent" : c.steps.length ? "ok" : "partial",
    lastSuccess: c.lastDone ? { text: lastText ?? "étape non affichée (pas assainissable)", at: (c.lastDone as Step & { updated_at?: string }).updated_at ?? "" } : null,
    firstError: { step: c.stepLabel, message: c.message, omitted: c.omitted },
    log: logOf(c),
    group: groupOf(db, c),
  };
}

/** L'exécution a-t-elle une fiche ? (Sans tout calculer : pour le bouton dans l'historique.) */
export function hasFailureCard(db: DatabaseSync, run: AutomationRun): boolean {
  const row = { ...run, name: null, kind: null, a_engine: null } as RunRow;
  return classify(row, taskOf(db, run.task_id), devOf(db, run.dev_task_id)) !== null;
}
