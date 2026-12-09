import { resolve, sep } from "node:path";
import type { MissionGuard } from "../core/mission-budget.ts";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import type { Store } from "../memory/store.ts";
import type { StepStatus, TaskJournal } from "../tasks/journal.ts";
import { JOURNAL_REFUSAL, noteJournalRefusal } from "../tasks/journal-health.ts";
import { networkRefusal } from "./network.ts";
import { legacyAskTool } from "../core/owner.ts";

/** Demande à l'utilisateur (bouton dans l'interface web ou sur Telegram). Résout true s'il valide, false sinon ou au délai dépassé. */
/** timeoutMs : délai de réponse propre à cette demande (une pause de budget attend plus longtemps). */
export type Approver = (request: { tool: string; summary: string; timeoutMs?: number }) => Promise<boolean>;

/**
 * Trois niveaux :
 *  - auto      : mémoire, lecture et recherche web. Rejouable sans risque.
 *  - workspace : fichiers, seulement dans les dossiers de Clark. Rejouable.
 *  - ask       : tout le reste (shell, fichiers ailleurs, futurs envois). Effet possible : validation.
 */
export type Tier = "auto" | "workspace" | "ask";

const AUTO = new Set(["WebSearch", "WebFetch", "TodoWrite"]);
const FILE_TOOLS = new Set(["Read", "Write", "Edit", "Glob", "Grep"]);

/**
 * L'effet d'un outil est indépendant de son niveau de validation : écrire dans le
 * workspace ou en mémoire passe sans bouton, mais reste une écriture. Après une
 * coupure, une écriture sans résultat enregistré doit être vérifiée, pas rejouée.
 * Tout outil inconnu est considéré comme une écriture.
 */
export type Effect = "read" | "write";
// Poser une question à l'utilisateur ou noter son avancement ne change rien au monde : ce sont des
// lectures (rejouables, permises en lecture seule).
const READ_ONLY = new Set([
  "Read",
  "Glob",
  "Grep",
  "WebSearch",
  "WebFetch",
  "TodoWrite",
  "mcp__memory__recall",
  "mcp__memory__ask_user",
  "mcp__memory__report_progress",
  // Dire « rien de neuf » ou « je n'ai pas abouti » ne marque que le tour de l'agent lui-même : sans
  // ça, un tour de veille (en lecture seule) ne pouvait rien signaler et passait toujours pour réussi.
  "mcp__memory__nothing_new",
  "mcp__memory__report_failure",
  // Une proposition n'agit sur rien : c'est l'utilisateur qui décide de la lancer.
  "mcp__memory__propose_initiative",
  // Noter une idée ou rendre l'avis sur une idée : rien ne change dehors, l'utilisateur trie ensuite.
  "mcp__memory__note_idea",
  "mcp__memory__idea_report",
  // Un compte rendu d'objectif ne change rien au monde.
  "mcp__memory__report_goal",
  "mcp__memory__use_skill",
  // Lire ses mails et son agenda ne change rien ; envoyer (send_mail) est une écriture.
  "mcp__memory__mail_search",
  "mcp__memory__mail_read",
  "mcp__memory__calendar_events",
  // Lire le web dans le navigateur ne change rien ; cliquer, écrire, choisir sont des écritures
  // (et le navigateur demande l'accord de l'utilisateur pour ce qui engage).
  // Ouvrir une page : en lecture seule, seulement vers les sites du tour d'idées (vérifié par l'outil et par
  // /internal/browser, qui voient l'adresse). Revenir en arrière (browser_back) est une écriture.
  "mcp__memory__browser_open",
  "mcp__memory__browser_read",
  "mcp__memory__browser_scroll",
  // Survoler, attendre un texte, lister ou changer d'onglet ne fait que regarder (un onglet sensible reste fermé
  // à l'agent). Presser une touche (browser_key) et fermer un onglet sont des écritures.
  "mcp__memory__browser_hover",
  "mcp__memory__browser_wait",
  "mcp__memory__browser_tabs",
  "mcp__memory__computer_screenshot",
  "mcp__memory__computer_scroll",
  // Lire ses iMessages ne change rien ; envoyer (send_imessage) est une écriture.
  "mcp__memory__messages_recent",
  // Lire et chercher dans Slack ne change rien ; poster (slack_send) est une écriture.
  "mcp__memory__slack_channels",
  "mcp__memory__slack_search",
  "mcp__memory__slack_read",
  "mcp__memory__messages_read",
  // Relire les conversations passées ne change rien : un agent en lecture seule doit pouvoir retrouver
  // ce qui a été dit (sans ça, une équipe perdait le fil d'une mission à l'autre).
  "mcp__memory__history_search",
  "mcp__memory__history_read",
  // Chercher et lire dans le coffre Obsidian ne change rien ; y écrire (vault_write) est une écriture.
  "mcp__memory__vault_search",
  "mcp__memory__vault_read",
]);

/**
 * Serveurs MCP ajoutés par l'utilisateur et déclarés « en lecture seule » : leurs outils passent
 * sans demander et restent permis aux agents en lecture seule. Les autres sont des écritures
 * qui demandent son accord à chaque appel. Tenu à jour par le hub depuis la base.
 */
let readOnlyMcp = new Set<string>();
export function setReadOnlyMcp(names: string[]) {
  readOnlyMcp = new Set(names);
}
/** « mcp__notion__search » → « notion » (null si ce n'est pas un outil MCP). */
export const mcpServerOf = (toolName: string) => (toolName.startsWith("mcp__") ? (toolName.split("__")[1] ?? null) : null);
const trustedMcpTool = (toolName: string) => {
  const server = mcpServerOf(toolName);
  return server !== null && server !== "memory" && readOnlyMcp.has(server);
};

export function effectOf(toolName: string): Effect {
  // L'ancien nom de l'outil de question (ask_ et le prénom) : une étape d'avant reste reconnue comme une lecture.
  const legacyAsk = legacyAskTool();
  const oldAsk = legacyAsk !== null && toolName === `mcp__memory__${legacyAsk}`;
  return READ_ONLY.has(toolName) || oldAsk || trustedMcpTool(toolName) ? "read" : "write";
}

export function isInside(path: string, roots: string[]): boolean {
  const abs = resolve(path);
  return roots.some((root) => abs === root || abs.startsWith(root.endsWith(sep) ? root : root + sep));
}

function targetPath(input: Record<string, unknown>): string | null {
  const p = input.file_path ?? input.path ?? input.notebook_path;
  return typeof p === "string" ? p : null;
}

export function classify(toolName: string, input: Record<string, unknown>, roots: string[]): Tier {
  if (toolName.startsWith("mcp__memory__") || AUTO.has(toolName) || trustedMcpTool(toolName)) return "auto";
  if (FILE_TOOLS.has(toolName)) {
    const path = targetPath(input);
    // Glob/Grep sans chemin opèrent dans le cwd, qui est le workspace.
    return path === null || isInside(path, roots) ? "workspace" : "ask";
  }
  return "ask";
}

export function summarize(toolName: string, input: Record<string, unknown>): string {
  if (toolName === "Bash") return `Commande shell :\n${String(input.command ?? "")}`;
  const server = mcpServerOf(toolName);
  if (server && server !== "memory") {
    return `Outil « ${toolName.split("__").slice(2).join("__")} » du serveur MCP ${server} :\n${JSON.stringify(input, null, 2).slice(0, 1500)}`;
  }
  const path = targetPath(input);
  if (path) return `${toolName} sur ${path}`;
  return `${toolName} ${JSON.stringify(input).slice(0, 500)}`;
}

/**
 * Droit d'une tâche. « read » : aucune écriture, quel que soit le niveau de l'outil
 * (fichier, shell, mémoire). Appliqué par le code, pas par la consigne : c'est le cas
 * du Chercheur, du Relecteur, et de toute reprise qui vérifie une écriture incertaine.
 * « ask » : écritures permises, mais chacune passe par l'accord de l'utilisateur (agents perso).
 */
export type Access = "read" | "write" | "ask";

export const READ_ONLY_REFUSAL =
  "Refusé : cet agent est en lecture seule. Il peut lire et chercher, pas écrire, modifier ni lancer de commande.";

export function createPolicy(opts: {
  store: Store;
  journal: TaskJournal;
  taskId: number;
  roots: string[];
  approve: Approver;
  access?: Access;
  attempt?: string;
  /** Tâche de code dans le bac à sable : le shell passe sans bouton (le bac à sable le confine). */
  autoBash?: boolean;
  /** Branche principale du projet (tâche de code) : jamais de push dessus, même avec l'accord. */
  baseBranch?: string;
  /** Dossier des commandes (la copie d'une tâche de code) : pour lire l'adresse de ses dépôts distants. */
  cwd?: string;
  /** Budget de tours de la mission (src/core/mission-budget.ts) : au-delà, pause jusqu'à l'accord de l'utilisateur. */
  guard?: MissionGuard | null;
}): CanUseTool {
  const { store, journal, taskId, roots, approve } = opts;
  const access = opts.access ?? "write";

  return async (toolName, input, { toolUseID }) => {
    const cmd = toolName === "Bash" ? String(input.command ?? "") : "";
    // git et gh sortent du bac à sable (réseau, .git du dépôt) : ils passent par l'accord, même en tâche de code.
    const tier = toolName === "Bash" && opts.autoBash && !isGitCommand(cmd) ? "workspace" : classify(toolName, input, roots);
    const step = { taskId, toolUseId: toolUseID, tool: toolName, input, tier, attempt: opts.attempt };
    const writes = effectOf(toolName) === "write";
    // L'intention est écrite avant l'action. Si le journal ne peut pas l'écrire, une action à effet est
    // refusée (une lecture passe) : tout ce qui change quelque chose doit pouvoir se relire après coup.
    const note = (status: StepStatus) => journal.tryRecordStep({ ...step, status });
    const audit = (decision: string) => {
      try {
        store.audit(toolName, decision, input);
      } catch {}
    };
    const noJournal = () => {
      noteJournalRefusal();
      audit("denied-journal");
      return { behavior: "deny" as const, message: JOURNAL_REFUSAL };
    };
    // Budget de tours dépassé : l'agent attend ici l'accord de l'utilisateur (À traiter) ; sans accord, il s'arrête.
    const overBudget = opts.guard ? await opts.guard.check() : null;
    if (overBudget) {
      note("denied");
      audit("denied-budget");
      return { behavior: "deny", message: overBudget };
    }
    const noGit = cmd ? forbiddenGit(cmd, opts.baseBranch) : null;
    if (noGit) {
      note("denied");
      audit("denied-git");
      return { behavior: "deny", message: noGit };
    }
    // Réseau limité par domaine (src/policy/network.ts) : en plus de l'accord, jamais à sa place.
    const noNet = cmd ? networkRefusal(cmd, opts.cwd ?? roots[0] ?? process.cwd()) : null;
    if (noNet) {
      note("denied");
      audit("denied-network");
      return { behavior: "deny", message: noNet };
    }

    if (access === "read" && writes) {
      note("denied");
      audit("denied-read-only");
      return { behavior: "deny", message: READ_ONLY_REFUSAL };
    }

    // « ask » (agent perso autorisé à écrire) : chaque écriture demande l'accord, même dans son dossier.
    if (tier !== "ask" && !(access === "ask" && writes)) {
      if (!note("running") && writes) return noJournal();
      audit(tier);
      return { behavior: "allow", updatedInput: input };
    }

    // Écrit avant de demander : si Clark redémarre ici, la validation sera redemandée.
    // Sans journal, une écriture n'est même pas proposée à l'utilisateur.
    if (!note("awaiting_approval") && writes) return noJournal();
    const ok = await approve({ tool: toolName, summary: summarize(toolName, input) });
    // « running » sur une étape à effet = effet inconnu tant que le résultat n'est pas écrit.
    const noted = note(ok ? "running" : "denied");
    audit(ok ? "approved" : "denied");
    if (ok && !noted && writes) return noJournal();
    return ok
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: "L'utilisateur a refusé (ou n'a pas répondu à temps). Propose une autre approche ou demande-lui." };
  };
}

/**
 * Réglage « Accords » (Réglages › Autonomie) : Clark donne-t-il seul cet accord ?
 * - demande : jamais, l'utilisateur clique ;
 * - sauf : oui, sauf ce qui sort ou se défait mal (iMessage, suppressions, git push, sudo, envois réseau…) ;
 * - tout : oui.
 * Dans tous les cas, une action engageante du navigateur (payer, valider un formulaire, publier) reste
 * demandée : c'est là que l'argent et les comptes publics de l'utilisateur sont en jeu.
 */
const RISKY_COMMAND =
  /\b(rm|rmdir|unlink|trash|shred)\b|\bgit\s+(push|reset\s+--hard|clean\b|branch\s+-D)|\bsudo\b|\bgh\s+(pr\s+merge|release|repo\s+delete|api\b[^\n]*-X\s*(POST|PUT|PATCH|DELETE))|\bnpm\s+publish\b|\bcurl\b[^\n]*(-X\s*(POST|PUT|PATCH|DELETE)|--data|-d\s)|\bkill(all)?\b|\blaunchctl\b|\bdiskutil\b|\bosascript\b/i;
/**
 * Ce qui ne se rattrape pas : effacer des fichiers (pas « git rm », que l'historique garde), vider la copie
 * (git clean, reset --hard), supprimer une branche, un dépôt, une release ou une ressource distante.
 * Même sur « tout seul », Clark te le demande.
 */
const PERMANENT_DELETE =
  /(?<!\bgit\s+)\b(rm|rmdir|unlink|shred|srm)\b|\bfind\b[^\n]*\s-delete\b|\bgit\s+(clean\b|reset\s+--hard|branch\s+-D\b|stash\s+(drop|clear)\b|push\b[^\n]*(--delete|\s:\S))|\bgh\s+(repo|release)\s+delete\b|\bgh\s+api\b[^\n]*-X\s*DELETE|\bcurl\b[^\n]*-X\s*DELETE/i;
export const isPermanentDelete = (tool: string, summary: string) => /delete|remove|destroy/i.test(tool) || PERMANENT_DELETE.test(summary);

export function selfApproves(level: string | undefined, tool: string, summary: string): boolean {
  if (tool === "browser") return false;
  // Prolonger un budget (tours d'une mission, plafond du mois) : toujours ta décision.
  if (tool === "budget") return false;
  if (isPermanentDelete(tool, summary)) return false;
  if (level === "tout") return true;
  if (level !== "sauf") return false;
  if (tool === "send_imessage" || tool.includes("send") || tool.includes("delete") || tool.includes("publish")) return false;
  return !RISKY_COMMAND.test(summary);
}

/**
 * git et gh dans une tâche de code : ils sortent du bac à sable (le réseau, et le .git du dépôt d'origine
 * que la copie partage), donc passent par l'accord (automatique avec le réglage Accords sur « tout seul »).
 * Vrai si chaque commande de l'appel est un git ou un gh (« git add -A && git commit -m … && git push »).
 */
export function isGitCommand(cmd: string): boolean {
  const parts = cmd.split(/&&|\|\||;|\n/).map((p) => p.trim().replace(/^(\w+=\S*\s+)+/, "")).filter(Boolean);
  return parts.length > 0 && parts.every((p) => /^(git|gh)\s/.test(p) || p === "git" || p === "gh");
}

/**
 * Le garde-fou qui tient quel que soit le réglage : pas de push forcé, et rien poussé directement sur la
 * branche principale (main, master ou la base du projet) — un agent pousse sa branche, la fusion passe par la PR.
 * null : permis.
 */
export function forbiddenGit(cmd: string, base = "main"): string | null {
  for (const part of cmd.split(/&&|\|\||;|\n/)) {
    const p = part.trim();
    if (!/^git\s+push\b/.test(p)) continue;
    if (/\s(--force(-with-lease)?|-f)(\s|=|$)|\s\+\S/.test(p)) return "Pas de push forcé : pousse sans --force (ou demande à l'utilisateur).";
    const targets = new Set(["main", "master", base]);
    const words = p.split(/\s+/).slice(2).filter((w) => !w.startsWith("-"));
    const refs = words.slice(1).flatMap((w) => w.split(":")).map((w) => w.replace(/^refs\/heads\//, "").replace(/^HEAD$/, ""));
    if (refs.some((r) => targets.has(r))) return `Pas de push sur ${base} : pousse ta branche, la fusion passe par la PR.`;
  }
  return null;
}
