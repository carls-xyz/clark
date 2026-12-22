import { existsSync, readFileSync } from "node:fs";
import { BUDGET_TIMEOUT_MS, BUDGET_TOOL, missionGuard } from "./mission-budget.ts";
import { draftPart } from "./drafts.ts";
import { extname } from "node:path";
import { query, type EffortLevel, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { reportClaudeAuthLost, reportClaudeLimit } from "../engines/claude-probe.ts";
import { claudeMcpConfig } from "../mcp/servers.ts";
import { refreshOAuthTokens } from "../mcp/oauth.ts";
import { claudeSandbox, sharedReadPaths } from "../engines/sandbox.ts";
import type { Config } from "../config.ts";
import { paths } from "../config.ts";
import type { Store } from "../memory/store.ts";
import { memoryServer } from "../memory/tools.ts";
import { classify, createPolicy, type Access, type Approver } from "../policy/permissions.ts";
import { describeStep, uncertainSteps, type TaskJournal, type TaskStatus } from "../tasks/journal.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { onStop, wasStopped } from "./stops.ts";
import { onSteer } from "./steer.ts";
import { CLAUDE_LOGIN_COMMAND, claudeAuth, claudeEnv, isAuthLost } from "../engines/claude-auth.ts";

export type RunResult = { text: string; costUsd: number; status: TaskStatus };

export type Deps = {
  config: Config;
  store: Store;
  journal: TaskJournal;
  /**
   * Le moteur appelé par la boucle. Absent : celui du SDK (toujours le cas en production).
   * Les scénarios de non-régression (test/lecon-57.test.ts) y passent un moteur simulé, ou
   * enveloppent le vrai pour enregistrer ce qu'il fait.
   */
  query?: typeof query;
  /** Dossier de la mémoire cœur (consigne et dossier ouvert au moteur). Absent : paths.coreMemory (toujours en production). */
  coreMemoryDir?: string;
};

export type RunOptions = {
  prompt: string;
  resume: string | undefined;
  approve: Approver;
  mode: "new" | "recovery";
  /** « read » : toute écriture est refusée par le moteur. Par défaut : « write ». */
  access?: Access;
  /** Ne pas clore la tâche en cas de succès : une autre étape suit (vérification avant reprise). */
  keepOpen?: boolean;
  /** Tentative à laquelle appartient cette exécution (voir journal.startAttempt). */
  attempt?: string;
  /** Dossier de travail de cette tâche : la copie du dépôt pour une tâche dev. Par défaut, workspace. */
  cwd?: string;
  /** Modèle et effort pour ce tour seulement (réessai d'une tâche dev) ; sinon les réglages du moteur. */
  model?: string | null;
  effort?: string | null;
  /** Images jointes à la consigne (chemins absolus) : la capture d'un élément choisi en mode design. */
  images?: string[];
  /**
   * Tâche de code (dans une copie du dépôt) : plus d'étapes par tour, les dépendances du projet
   * lisibles dans le bac à sable, et le shell sans bouton (confiné : pas de réseau, écriture dans
   * la copie seulement) pour que l'agent lance lui-même tests et build.
   */
  codeTask?: boolean;
  /** Tâche de code : la branche principale du projet (jamais de push dessus, même avec l'accord). */
  baseBranch?: string;
};

/** Réglage « Dépense par mois » (CLARK_MAX_USD_PER_MONTH), lu à chaque tâche. 0 : pas de plafond. */
export function maxUsdPerMonth(raw = process.env.CLARK_MAX_USD_PER_MONTH): number {
  const n = Number(raw?.trim());
  return raw?.trim() && Number.isFinite(n) && n >= 0 ? n : 100;
}

/** Étapes par tour : une conversation reste courte, une tâche de code peut être longue. */
export const MAX_TURNS = 40;
export const CODE_MAX_TURNS = 150;

const ROOTS = [paths.workspace, paths.coreMemory];

const IMAGE_TYPES: Record<string, "image/jpeg" | "image/png" | "image/webp" | "image/gif"> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };

/** Le premier message : la consigne, avec ses images s'il y en a. */
function firstMessage(prompt: string, images: string[] = []): SDKUserMessage {
  if (!images.length) return { type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null };
  const blocks: any[] = [{ type: "text", text: prompt }];
  for (const file of images) {
    const type = IMAGE_TYPES[extname(file).toLowerCase()];
    if (!type || !existsSync(file)) continue;
    blocks.push({ type: "image", source: { type: "base64", media_type: type, data: readFileSync(file).toString("base64") } });
  }
  return { type: "user", message: { role: "user", content: blocks }, parent_tool_use_id: null };
}

/**
 * Entrée en flux : la consigne, puis les messages que l'utilisateur glisse pendant le tour
 * (priorité « next » : lus entre deux actions). Fermée dès la réponse finale.
 */
function inputChannel(first: SDKUserMessage) {
  const queue: SDKUserMessage[] = [first];
  let wake: (() => void) | undefined;
  let closed = false;
  async function* stream(): AsyncIterable<SDKUserMessage> {
    for (;;) {
      while (queue.length) yield queue.shift()!;
      if (closed) return;
      await new Promise<void>((r) => (wake = r));
      wake = undefined;
    }
  }
  return {
    stream: stream(),
    push(text: string): boolean {
      if (closed) return false;
      queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, priority: "next" });
      wake?.();
      return true;
    },
    close() {
      closed = true;
      wake?.();
    },
  };
}

/** La reprise de la session a échoué avant le moindre échange : rien n'a été exécuté. */
class ResumeFailed extends Error {}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : "[contenu non textuel]")).join("\n");
  }
  return "";
}

/**
 * Exécute une tâche du journal.
 * - mode "new"      : une demande fraîche. Si la conversation précédente ne peut pas être
 *                     rouverte et que rien n'a encore tourné, on en ouvre une nouvelle.
 * - mode "recovery" : reprise après redémarrage. Jamais de repli vers une session neuve :
 *                     ce serait rejouer la tâche depuis le début.
 */
export async function executeTask(
  deps: Deps,
  taskId: number,
  opts: RunOptions,
): Promise<RunResult> {
  const { config, store, journal } = deps;
  const task = journal.get(taskId);
  if (!task) throw new Error(`Tâche ${taskId} introuvable`);

  // Accès à Claude : clé API, ou ton abonnement Claude connecté par le flux officiel.
  const subscription = !config.hasApiKey && claudeAuth().mode === "subscription";
  if (!config.hasApiKey && !subscription) {
    const text = `Il me manque un accès à Claude. Connecte ton compte Claude dans Réglages › Moteurs, ou dans un terminal :

\`${CLAUDE_LOGIN_COMMAND}\`

(Ou ajoute ANTHROPIC_API_KEY dans .env pour passer par l'API.)`;
    journal.finish(taskId, "failed", text, 0, opts.attempt);
    return { text, costUsd: 0, status: "failed" };
  }

  // Avec l'abonnement, pas de facture à l'appel : les plafonds en dollars ne s'appliquent pas.
  const remaining = subscription ? Infinity : config.maxUsdPerDay - store.spentToday();
  if (remaining <= 0.01) {
    const text = `Budget du jour atteint (${config.maxUsdPerDay} $). Je reprends demain, ou monte CLARK_MAX_USD_PER_DAY.`;
    journal.finish(taskId, "failed", text, 0, opts.attempt);
    return { text, costUsd: 0, status: "failed" };
  }
  // Plafond du mois (Réglages › Dépense) : atteint, la tâche attend ton accord dans À traiter avant de partir.
  let monthLeft = Infinity;
  const perMonth = maxUsdPerMonth();
  if (!subscription && perMonth > 0) {
    const spent = store.spentThisMonth();
    monthLeft = perMonth - spent;
    if (monthLeft <= 0.01) {
      const ok = await opts.approve({
        tool: BUDGET_TOOL,
        summary: `Plafond du mois atteint :
${spent.toFixed(2)} $ dépensés ce mois (plafond ${perMonth} $, Réglages › Dépense). Cette tâche attend : la laisser partir (jusqu'à ${config.maxUsdPerTask} $) ?`,
        timeoutMs: BUDGET_TIMEOUT_MS,
      });
      if (!ok) {
        const text = `Plafond du mois atteint (${perMonth} $) : je n'ai rien lancé. Accorde la tâche dans À traiter, ou monte « Dépense par mois » dans Réglages › Dépense.`;
        journal.finish(taskId, "failed", text, 0, opts.attempt);
        return { text, costUsd: 0, status: "failed" };
      }
      monthLeft = config.maxUsdPerTask; // accordée pour cette tâche, dans sa limite ordinaire
    }
  }
  journal.setStatus(taskId, "running");
  journal.setAccess(taskId, opts.access ?? "write");
  // Budget de tours de la mission (délégation, tâche de code) : au-delà, pause jusqu'à ton accord.
  const guard = missionGuard(store.db, taskId, opts.approve);

  const attempt = async (resume: string | undefined, modelOverride?: string): Promise<RunResult> => {
    let text = "";
    let costUsd = 0;
    let status: TaskStatus = "failed";
    let sessionSeen = false;
    let resultSeen = false;

    const claudeChoice = store.choices.get("claude");
    const sandbox = claudeSandbox(opts.codeTask && opts.cwd ? sharedReadPaths(opts.cwd) : [], { git: Boolean(opts.codeTask) });
    const abort = new AbortController();
    const offStop = onStop(taskId, () => abort.abort());
    const effort = opts.effort ?? claudeChoice.effort;
    const input = inputChannel(firstMessage(opts.prompt, opts.images));
    // Seule la tâche de premier niveau reçoit les messages de l'utilisateur (pas un agent d'équipe).
    const offSteer = task.parent_id === null ? onSteer(taskId, async (text) => input.push(text)) : () => {};
    // Jetons OAuth des serveurs MCP en ligne : rafraîchis s'ils expirent bientôt, avant de les donner au moteur.
    await refreshOAuthTokens(store.mcp.enabled());
    try {
      const run = (deps.query ?? query)({
        prompt: input.stream,
        options: {
          // Modèle et puissance choisis dans l'interface, sinon CLARK_MODEL ; lus à chaque tâche.
          model: modelOverride ?? opts.model ?? claudeChoice.model ?? config.model,
          ...(effort ? { effort: effort as EffortLevel } : {}),
          abortController: abort,
          systemPrompt: buildSystemPrompt(store, deps.coreMemoryDir ?? paths.coreMemory, undefined, opts.prompt),
          cwd: opts.cwd ?? paths.workspace,
          additionalDirectories: [deps.coreMemoryDir ?? paths.coreMemory],
          settingSources: [], // isolé : n'hérite pas de ta config Claude Code perso
          strictMcpConfig: true, // seulement les serveurs MCP de Clark, jamais ceux de ton compte claude.ai
          tools: ["Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "Bash", "TodoWrite"],
          // Mémoire de Clark, puis les serveurs MCP ajoutés par l'utilisateur (lus à chaque tâche).
          mcpServers: {
            ...claudeMcpConfig(store.mcp.enabled()),
            memory: memoryServer(store, { taskId, readOnly: opts.access === "read", onProgress: () => journal.touch() }),
          },
          canUseTool: createPolicy({ store, journal, taskId, roots: ROOTS, approve: opts.approve, access: opts.access, attempt: opts.attempt, autoBash: Boolean(opts.codeTask && sandbox), cwd: opts.cwd ?? paths.workspace, guard, ...(opts.baseBranch ? { baseBranch: opts.baseBranch } : {}) }),
          ...(subscription ? {} : { maxBudgetUsd: Math.min(config.maxUsdPerTask, remaining, monthLeft) }),
          // Dossier Claude propre à Clark : sa connexion, ses sessions, rien de ta config perso.
          env: claudeEnv(),
          // Commandes shell confinées (Seatbelt) : dossier de travail seulement, pas de réseau.
          ...(sandbox ? { sandbox } : {}),
          maxTurns: opts.codeTask ? CODE_MAX_TURNS : MAX_TURNS,
          resume,
        },
      });

      for await (const msg of run) {
        if (!sessionSeen && "session_id" in msg && typeof msg.session_id === "string" && msg.session_id) {
          // Écrit dès le début : une coupure au milieu pourra reprendre cette session.
          sessionSeen = true;
          journal.setSession(taskId, msg.session_id);
          if (task.parent_id === null) store.setSession(task.chat_id, msg.session_id); // un agent d'équipe garde sa session pour lui
        }

        if (msg.type === "assistant") {
          for (const [k, block] of msg.message.content.entries()) {
            // Le texte déjà écrit : gardé comme brouillon si la réponse est arrêtée.
            if (block.type === "text") draftPart(taskId, `${msg.message.id ?? "m"}:${k}`, block.text);
            if (block.type !== "tool_use") continue;
            const input = (block.input ?? {}) as Record<string, unknown>;
            journal.announceStep({ taskId, toolUseId: block.id, tool: block.name, input, tier: classify(block.name, input, ROOTS), attempt: opts.attempt });
          }
        } else if (msg.type === "user" && Array.isArray(msg.message.content)) {
          for (const block of msg.message.content) {
            if (block.type !== "tool_result") continue;
            journal.completeStep(block.tool_use_id, toolResultText(block.content), block.is_error === true);
          }
        } else if (msg.type === "rate_limit_event") {
          reportClaudeLimit(msg.rate_limit_info);
        } else if (msg.type === "result") {
          // Réponse finale : plus de message à glisser, le flux se ferme et le tour se termine.
          resultSeen = true;
          offSteer();
          input.close();
          // Abonnement : le coût affiché par le SDK est indicatif, rien n'est facturé à l'appel.
          costUsd = subscription ? 0 : (msg.total_cost_usd ?? 0);
          if (msg.subtype === "success" && !msg.is_error) {
            status = "done";
            text = msg.result;
          } else if (msg.subtype === "success") {
            text = `Erreur de l'API : ${msg.result}`;
            if (isAuthLost(msg.result)) reportClaudeAuthLost();
          } else {
            text = stopReason(msg.subtype);
          }
        }
      }
    } catch (err) {
      if (wasStopped(taskId)) throw new Error("arrêté par l'utilisateur");
      // Le SDK rend d'abord le résultat (erreur de l'API, arrêt avant la fin…), puis lève « Claude Code
      // process exited with code N » quand le processus se termine. Le tour est déjà fini : on garde ce
      // résultat, qui dit la vraie cause, au lieu d'une « erreur en cours de route » qui la masque.
      // Seulement cette erreur de sortie, et seulement sans écriture incertaine : sinon failMidRun
      // (needs_check, vérification avant toute reprise). Journal : libellé fixe et code validé, rien de brut.
      // Une sortie SANS résultat (vrai plantage) reste une erreur en cours de route : non couverte ici.
      const exit = resultSeen ? processExitCode(err) : null;
      if (exit !== null && uncertainSteps(journal.steps(taskId)).length === 0) {
        console.warn(`[clark] tâche ${taskId} : sortie du processus Claude (code ${exit}) après le résultat, résultat gardé`);
      } else {
        if (!sessionSeen && resume && opts.mode === "new" && journal.steps(taskId).length === 0) {
          throw new ResumeFailed(err instanceof Error ? err.message : String(err));
        }
        throw err;
      }
    } finally {
      offStop();
      offSteer();
      input.close();
    }

    store.addSpend(costUsd, task.label);
    text = text.trim() || "(pas de réponse)";
    if (!(opts.keepOpen && status === "done")) journal.finish(taskId, status, text, costUsd, opts.attempt);
    return { text, costUsd, status };
  };

  let retried1m = false;
  try {
    return await attempt(opts.resume);
  } catch (err) {
    if (err instanceof ResumeFailed) {
      // Rien n'a tourné : ouvrir une conversation neuve ne rejoue aucune action.
      console.warn("[clark] reprise de la conversation impossible, nouvelle session :", err.message);
      if (task.parent_id === null) store.clearSession(task.chat_id);
      const r = await attempt(undefined);
      return { ...r, text: `(Je n'ai pas pu rouvrir notre conversation précédente, j'en ai commencé une nouvelle. Ma mémoire longue est intacte.)\n\n${r.text}` };
    }
    // « Usage credits required for 1M context » : erreur intermittente de l'abonnement. Si rien n'a
    // été écrit, on relance une fois sur une session neuve (la mémoire longue reste).
    if (/usage credits required for 1m context/i.test(String(err instanceof Error ? err.message : err)) && !retried1m && uncertainSteps(journal.steps(taskId)).length === 0) {
      retried1m = true;
      if (task.parent_id === null) store.clearSession(task.chat_id);
      console.warn(`[clark] tâche ${taskId} : erreur « 1M context », relance sur une session neuve`);
      try {
        journal.setStatus(taskId, "running");
        // Vu sur Sonnet 4.6 avec un abonnement : la relance part sur le modèle par défaut (Opus).
        const used = opts.model ?? store.choices.get("claude").model ?? config.model;
        const fallback = /sonnet/i.test(used) && !/sonnet/i.test(config.model) ? config.model : undefined;
        if (fallback) console.warn(`[clark] tâche ${taskId} : relance sur ${fallback} au lieu de ${used}`);
        return await attempt(undefined, fallback);
      } catch (again) {
        return failMidRun(journal, taskId, again, opts.attempt);
      }
    }
    // Avant de rendre la main : le hub sait alors que Claude est hors service et peut passer le relais.
    if (isAuthLost(err instanceof Error ? err.message : String(err))) reportClaudeAuthLost();
    return failMidRun(journal, taskId, err, opts.attempt);
  }
}

/**
 * Le code de sortie d'une erreur « Claude Code process exited with code N » du SDK (suivie ou non de
 * « . stderr: … »), ou null pour toute autre erreur. Seul le nombre est rendu, jamais le texte.
 */
function processExitCode(err: unknown): number | null {
  if (!(err instanceof Error)) return null;
  const m = /^Claude Code process exited with code (\d{1,3})(?:\. stderr: |$)/.exec(err.message);
  return m ? Number(m[1]) : null;
}

/** Erreur en cours de route : on ne relance rien automatiquement. */
export function failMidRun(journal: TaskJournal, taskId: number, err: unknown, attempt?: string): RunResult {
  const raw = err instanceof Error ? err.message : String(err);
  // Erreur de l'abonnement Claude, en clair plutôt que le message brut de l'API.
  const reason = /usage credits required for 1m context/i.test(raw)
    ? "la conversation est devenue trop longue pour ton abonnement Claude (le mode « 1M » demande des crédits payants) ; je repars d'un fil résumé"
    : isAuthLost(raw) && journal.get(taskId)?.engine !== "codex"
      ? "ma connexion à Claude a expiré : reconnecte-la dans Réglages › Moteurs"
      : raw;
  console.error(`[clark] tâche ${taskId} interrompue :`, err);
  journal.setEndReason(taskId, "error", attempt);
  const uncertain = uncertainSteps(journal.steps(taskId));
  if (uncertain.length) {
    const text = `Je me suis arrêté sur une erreur (${reason}).\n\nCette écriture a peut-être déjà eu lieu :\n${uncertain.map((s) => `- ${describeStep(s)}`).join("\n")}\n\nJe ne la refais pas sans toi. Si tu reprends, je vérifie d'abord son effet.`;
    journal.finish(taskId, "needs_check", text, 0, attempt);
    return { text, costUsd: 0, status: "needs_check" };
  }
  const text = `Je me suis arrêté sur une erreur (${reason}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`;
  journal.finish(taskId, "failed", text, 0, attempt);
  return { text, costUsd: 0, status: "failed" };
}

function stopReason(subtype: string): string {
  switch (subtype) {
    case "error_max_budget_usd":
      return "J'ai atteint le plafond de dépense pour cette tâche. Dis-moi si je continue.";
    case "error_max_turns":
      return "J'ai atteint le nombre maximum d'étapes pour cette tâche. Dis-moi si je continue.";
    default:
      return `Je me suis arrêté avant la fin (${subtype}).`;
  }
}
