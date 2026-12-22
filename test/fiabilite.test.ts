import assert from "node:assert/strict";
import { test } from "node:test";
import { waitFor } from "./_wait.ts";
import type { Config, EngineName } from "../src/config.ts";
import { executeTask as realExecute, failMidRun, type executeTask, type RunOptions, type RunResult } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { createClaudeLink, EXPIRED_RETRY_MS, isAuthLost, SESSION_EXPIRED } from "../src/engines/claude-auth.ts";
import { Store } from "../src/memory/store.ts";
import { launchAutomation } from "../src/scheduler/automation-run.ts";
import { automationChat } from "../src/scheduler/automations.ts";
import { BRIEF_CHAT, BRIEF_LABEL, runDueAutomations, startScheduler } from "../src/scheduler/cron.ts";
import { HEARTBEAT_LABEL } from "../src/scheduler/heartbeat.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
const EXPIRED = "Claude Code returned an error result: Failed to authenticate: OAuth session expired and could not be refreshed";
const OFF = { ready: false, account: null, problem: "pas connecté" };
const ON = { ready: true, account: "compte", problem: null };
/** Heure de Paris (hiver : UTC+1). */
const paris = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`);

type Call = { engine: string; taskId: number; opts: RunOptions };
function setup(run: (engine: EngineName, taskId: number, opts: RunOptions, x: { journal: TaskJournal }) => Promise<RunResult | null> = async () => null, over: Partial<Config> = {}, store = new Store(":memory:")) {
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const calls: Call[] = [];
  const fake = (engine: EngineName) =>
    (async (_d, taskId, opts) => {
      calls.push({ engine, taskId, opts });
      const special = await run(engine, taskId, opts, { journal });
      if (special) return special;
      journal.finish(taskId, "done", `réponse ${engine}`, 0);
      return { text: `réponse ${engine}`, costUsd: 0, status: "done" as const };
    }) as typeof executeTask;
  const hub = createHub({ config: { ...config, ...over }, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  const texts = (chat = OWNER_CHAT) => conversation.recent(chat).map((m) => m.text);
  return { store, journal, conversation, hub, calls, texts };
}
/** Avec le moteur de secours activé, le temps du test. */
async function withBackup(fn: () => Promise<void>) {
  process.env.CLARK_BACKUP_ENGINE = "on";
  try {
    await fn();
  } finally {
    delete process.env.CLARK_BACKUP_ENGINE;
  }
}

// ── Relais quand un moteur est déconnecté ────────────────────────────────

test("moteur de secours : Claude déconnecté → Codex prend le relais avec ses propres réglages, dit une fois ; Claude revient dès qu'il est reconnecté", () =>
  withBackup(async () => {
    const s = setup();
    s.hub.setConnection("codex", ON);
    s.hub.setConnection("claude", OFF);
    await s.hub.enqueue(OWNER_CHAT, "Bonjour", "chat", "web", { model: "claude-opus-5-5", effort: "high" } as never);
    await s.hub.enqueue(OWNER_CHAT, "Encore", "chat", "web");
    assert.deepEqual(s.calls.map((c) => c.engine), ["codex", "codex"]);
    assert.equal(s.calls[0].opts.model ?? null, null, "le modèle choisi pour Claude n'est pas donné à Codex");
    assert.equal(s.calls[0].opts.effort ?? null, null);
    const note = "Claude est déconnecté : je passe sur Codex en attendant. Pour le retrouver, reconnecte-le dans Réglages › Moteurs.";
    assert.equal(s.texts().filter((t) => t === note).length, 1, "dit une seule fois");
    s.hub.setConnection("claude", ON);
    await s.hub.enqueue(OWNER_CHAT, "Et là ?", "chat", "web");
    assert.equal(s.calls[2].engine, "claude");
    // Une nouvelle déconnexion se redit.
    s.hub.setConnection("claude", OFF);
    await s.hub.enqueue(OWNER_CHAT, "Zut", "chat", "web");
    assert.equal(s.calls[3].engine, "codex");
    assert.equal(s.texts().filter((t) => t === note).length, 2);
  }));

test("moteur de secours coupé, ou autre moteur déconnecté aussi : pas de relais", async () => {
  const s = setup();
  s.hub.setConnection("codex", ON);
  s.hub.setConnection("claude", OFF);
  assert.equal(s.hub.canWork(), false);
  assert.equal(s.hub.relief(), null);
  await s.hub.enqueue(OWNER_CHAT, "Bonjour", "chat", "web");
  assert.equal(s.calls[0].engine, "claude");
  await withBackup(async () => {
    assert.equal(s.hub.canWork(), true);
    assert.equal(s.hub.relief(), "codex");
    s.hub.setConnection("codex", OFF);
    assert.equal(s.hub.canWork(), false);
    await s.hub.enqueue(OWNER_CHAT, "Encore", "chat", "web");
    assert.equal(s.calls[1].engine, "claude");
  });
});

test("le tour de veille, lui, ne passe pas sur l'autre moteur", () =>
  withBackup(async () => {
    const s = setup();
    s.hub.setConnection("codex", ON);
    s.hub.setConnection("claude", OFF);
    await s.hub.enqueue(OWNER_CHAT, "Veille", HEARTBEAT_LABEL, "clark");
    assert.deepEqual(s.calls.map((c) => c.engine), ["claude"]);
  }));

test("session expirée en pleine demande : reprise sur l'autre moteur, avec les mêmes droits ; pas si quelque chose a déjà été écrit", () =>
  withBackup(async () => {
    let wrote = false;
    const s = setup(async (engine, taskId, _o, { journal }) => {
      if (engine !== "claude") return null;
      if (wrote) {
        journal.announceStep({ taskId, toolUseId: `w${taskId}`, tool: "Write", input: { file_path: "/w/a.md" }, tier: "workspace" });
        journal.completeStep(`w${taskId}`, "ok", false);
      }
      s.hub.setConnection("claude", OFF); // ce que fait index.ts quand la tâche signale la session expirée
      return failMidRun(journal, taskId, new Error(EXPIRED));
    });
    s.hub.setConnection("codex", ON);
    s.hub.setConnection("claude", ON);
    await s.hub.enqueue(OWNER_CHAT, "Lis mes notes", "chat", "web", { access: "read" });
    await waitFor(() => s.calls.length === 2);
    assert.deepEqual(s.calls.map((c) => [c.engine, c.opts.access]), [["claude", "read"], ["codex", "read"]], "une demande en lecture seule le reste");
    await waitFor(() => s.journal.get(s.calls[1].taskId)!.status === "done");
    assert.equal(s.hub.reliefOfTask(s.calls[0].taskId)?.id, s.calls[1].taskId);
    assert.ok(s.texts().some((t) => t.includes("ma connexion à Claude a expiré : reconnecte-la dans Réglages › Moteurs")), "l'erreur brute est traduite");

    wrote = true;
    s.hub.setConnection("claude", ON);
    await s.hub.enqueue(OWNER_CHAT, "Écris le fichier", "chat", "web");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.calls.length, 3, "du travail est déjà fait : on ne recommence pas du début");
  }));

test("automatisation relayée en cours de route : l'exécution suit la tâche qui a pris la suite", () =>
  withBackup(async () => {
    const s = setup(async (engine, taskId, _o, { journal }) => {
      if (engine !== "claude") return null;
      s.hub.setConnection("claude", OFF);
      return failMidRun(journal, taskId, new Error(EXPIRED));
    });
    s.hub.setConnection("codex", ON);
    s.hub.setConnection("claude", ON);
    const id = s.store.automations.create({ name: "Point", prompt: "Fais le point", frequency: "daily", time: "09:00", thread: "own" }, paris("2026-12-21", "08:00"));
    const runId = await launchAutomation(s.hub, s.store.automations.get(id)!, { manual: true });
    await waitFor(() => s.calls.length === 2);
    const codexTask = s.calls[1].taskId;
    await waitFor(() => s.store.automations.runs(id, 1)[0].task_id === codexTask);
    assert.equal(s.store.automations.runs(id, 1)[0].id, runId);
    assert.equal(s.journal.get(codexTask)!.status, "done");
    assert.equal(s.store.automations.get(id)!.last_task_id, codexTask);
  }));

test("le moteur principal suit sa connexion : l'état du démarrage ne reste pas affiché", () => {
  const s = setup();
  s.hub.setConnection("claude", { ready: false, account: null, problem: "session expirée. Lance une fois : claude setup-token" });
  assert.equal(s.hub.engine().ready, false);
  assert.match(s.hub.engine().problem!, /session expirée/);
  s.hub.setConnection("claude", { ready: true, account: "Claude Max", problem: null });
  assert.equal(s.hub.engine().ready, true);
  assert.equal(s.hub.engine().problem, null);
});

// ── La connexion à Claude ────────────────────────────────────────────────

test("connexion à Claude : une session expirée le reste tant que rien ne prouve le contraire ; une lecture ratée ne déconnecte pas", () => {
  assert.ok(isAuthLost(EXPIRED));
  assert.ok(isAuthLost("API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\"}}"));
  assert.ok(!isAuthLost("Claude Code process exited with code 1"));
  const on = { mode: "subscription" as const, plan: "Claude Max", problem: null };
  const none = (problem: string) => ({ mode: "none" as const, plan: null, problem });
  let at = 0;
  const link = createClaudeLink(on, () => at);
  link.reread(none("Claude Code n'a pas répondu"));
  assert.equal(link.current().mode, "subscription", "lecture ratée : l'état connu est gardé");
  link.lost();
  link.reread(on); // « claude auth status » se dit encore connecté
  assert.equal(link.current().problem, SESSION_EXPIRED);
  link.usage(false);
  assert.equal(link.current().mode, "none");
  link.usage(true);
  assert.equal(link.current().mode, "subscription", "usage du forfait relu : la session marche");
  link.lost();
  at += EXPIRED_RETRY_MS;
  link.usage(false);
  assert.equal(link.current().mode, "none", "le forfait donnait son usage : son absence veut dire que c'est toujours coupé");
  link.reconnected();
  assert.equal(link.current().mode, "subscription");
  link.reread(none("not_logged_in"));
  assert.equal(link.current().mode, "none", "vraiment déconnecté");

  // Un accès qui ne donne jamais son usage (clé API) est réessayé au bout d'un moment.
  const api = createClaudeLink({ mode: "api", plan: null, problem: null }, () => at);
  api.lost();
  api.usage(false);
  assert.equal(api.current().mode, "none");
  at += EXPIRED_RETRY_MS;
  api.usage(false);
  assert.equal(api.current().mode, "api");
});

// ── Brief et automatisations gardés ──────────────────────────────────────

test("brief : pas compté comme fait sans moteur ; il part dès qu'un moteur revient, pendant 4 h, une seule fois", () => {
  const s = setup();
  const sent: [number, string][] = [];
  let ready = false;
  const at = (time: string) => {
    const stop = startScheduler({ config: { ...config, briefHour: 8 }, store: s.store, ready: () => ready, now: () => paris("2026-12-22", time), enqueue: async (chat, _p, label) => void sent.push([chat, label]) });
    stop();
  };
  at("07:59");
  at("08:00");
  assert.deepEqual(sent, [], "aucun moteur");
  assert.equal(s.store.ranToday(BRIEF_LABEL), false);
  ready = true;
  at("12:00");
  assert.deepEqual(sent, [], "trop tard pour un brief du matin");
  at("11:59");
  assert.deepEqual(sent, [[BRIEF_CHAT, BRIEF_LABEL]]);
  at("11:59");
  assert.equal(sent.length, 1);
});

test("automatisation : sans moteur, l'occurrence n'est pas perdue ; elle part au retour du moteur", () => {
  const s = setup();
  const morning = paris("2026-12-22", "07:00");
  const any = s.store.automations.create({ name: "Point", prompt: "Fais le point", frequency: "daily", time: "09:00" }, morning);
  const codex = s.store.automations.create({ name: "Codex", prompt: "Relis", frequency: "daily", time: "09:00", engine: "codex" }, morning);
  const launched: number[] = [];
  const tick = (time: string, up: (e?: string) => boolean) => runDueAutomations(s.store.automations, (a) => launched.push(a.id), paris("2026-12-22", time), up);
  assert.equal(tick("09:00", (e) => e === "codex"), 1);
  assert.deepEqual(launched, [codex], "seule celle dont le moteur répond part");
  assert.equal(tick("09:40", () => true), 1);
  assert.deepEqual(launched, [codex, any]);
  assert.equal(tick("09:41", () => true), 0);
});

// ── Droits gardés après un redémarrage ───────────────────────────────────

test("redémarrage : une tâche en lecture seule, pas commencée ou coupée en route, repart en lecture seule", async () => {
  const s = setup();
  // Coupée dans la file : notée en lecture seule dès sa mise en file.
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const slow = setup(async () => (await hold, null));
  void slow.hub.enqueue(OWNER_CHAT, "Première", "chat", "web");
  void slow.hub.enqueue(OWNER_CHAT, "Regarde mes notes", "chat", "web", { access: "read" });
  await waitFor(() => slow.calls.length === 1);
  const queued = slow.journal.unfinished().find((t) => t.prompt === "Regarde mes notes")!;
  assert.equal(queued.status, "queued");
  assert.equal(queued.access, "read");
  release();

  const fresh = s.journal.create(OWNER_CHAT, "chat", "Regarde mes notes");
  s.journal.setAccess(fresh, "read");
  const cut = s.journal.create(OWNER_CHAT, "chat", "Lis le dossier");
  s.journal.setStatus(cut, "running");
  s.journal.setAccess(cut, "read");
  s.journal.announceStep({ taskId: cut, toolUseId: "r", tool: "Read", input: { file_path: "/w/a.md" }, tier: "read" as never });
  s.journal.completeStep("r", "ok", false);
  const writer = s.journal.create(OWNER_CHAT, "chat", "Écris le bilan");
  s.journal.setAccess(writer, "write");
  const asks = s.journal.create(OWNER_CHAT, "chat", "Range mes notes");
  s.journal.setAccess(asks, "ask");
  await s.hub.recover();
  await waitFor(() => s.calls.length === 4);
  const access = Object.fromEntries(s.calls.map((c) => [c.taskId, c.opts.access]));
  assert.equal(access[fresh], "read");
  assert.equal(access[cut], "read");
  assert.equal(access[asks], "ask", "ton accord à chaque écriture reste demandé");
  assert.equal(access[writer] ?? "write", "write", "une tâche qui pouvait écrire le peut encore");
});

test("« Reprendre » : sur le moteur qui avait commencé la tâche, aussi pour une automatisation, et les droits reviennent après la vérification", async () => {
  const seen: (string | null)[] = [];
  const s = setup(async (_e, taskId, opts, { journal }) => {
    journal.setAccess(taskId, opts.access ?? "write"); // comme les deux moteurs au départ d'un tour
    if (opts.access !== "read") return (seen.push(journal.get(taskId)!.access), null);
    return { text: "#1 : PAS FAIT, le fichier n'existe pas", costUsd: 0, status: "done" };
  });
  const task = (chat: number) => {
    const id = s.journal.create(chat, "chat", "Écris le bilan");
    s.journal.setEngine(id, "codex");
    s.journal.setStatus(id, "running");
    s.journal.announceStep({ taskId: id, toolUseId: `w${id}`, tool: "Write", input: { file_path: "/w/b.md" }, tier: "workspace" });
    s.journal.finish(id, "needs_check", "à vérifier", 0);
    return id;
  };
  const auto = s.store.automations.create({ name: "Bilan", prompt: "Écris le bilan", frequency: "daily", time: "09:00", thread: "own" });
  const id = task(automationChat(s.store.automations.get(auto)!)!);
  assert.equal(s.hub.resolveCheck(id, "resume"), "resumed");
  await waitFor(() => s.journal.get(id)!.status === "done");
  assert.deepEqual(s.calls.map((c) => c.engine), ["codex", "codex"]);
  assert.deepEqual(s.calls.map((c) => c.opts.access ?? "write"), ["read", "write"], "vérification en lecture seule, puis reprise");
  assert.deepEqual(seen, ["write"]);
  assert.equal(s.hub.resolveCheck(id, "resume"), "already");
  assert.equal(s.hub.resolveCheck(task(2001), "drop"), "already", "une tâche dev se reprend depuis sa fiche");
});

test("vérification sans suite : la tâche garde ses droits d'origine, pas ceux de la vérification", async () => {
  const s = setup(async (_e, taskId, opts, { journal }) => {
    journal.setAccess(taskId, opts.access ?? "write");
    return { text: "Je ne sais pas.", costUsd: 0, status: "done" };
  });
  const id = s.journal.create(OWNER_CHAT, "chat", "Écris le bilan");
  s.journal.setStatus(id, "running");
  s.journal.announceStep({ taskId: id, toolUseId: "w", tool: "Write", input: { file_path: "/w/b.md" }, tier: "workspace" });
  s.journal.finish(id, "needs_check", "à vérifier", 0);
  s.hub.resolveCheck(id, "resume");
  await waitFor(() => s.calls.length === 1 && s.journal.get(id)!.status === "needs_check");
  assert.equal(s.journal.get(id)!.access, "write");
});

// ── Base : deux écritures en même temps ──────────────────────────────────

test("base : une écriture attend la fin de celle d'un autre processus au lieu d'échouer", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawn } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "clark-base-"));
  try {
    const file = join(dir, "clark.db");
    const store = new Store(file);
    const code = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("BEGIN IMMEDIATE"); console.log("pris"); setTimeout(() => { db.exec("COMMIT"); db.close(); }, 400);`;
    const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((r) => child.stdout.once("data", () => r()));
    store.remember({ kind: "fact", content: "Écrit pendant que l'autre tenait la base", importance: 3 });
    assert.equal(store.count(), 1);
    store.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sans accès à Claude, le message dit où se connecter", async () => {
  const { setClaudeAuth } = await import("../src/engines/claude-auth.ts");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  setClaudeAuth({ mode: "none", plan: null, problem: "not_logged_in" });
  const id = journal.create(OWNER_CHAT, "chat", "x");
  const r = await realExecute({ config: { ...config, hasApiKey: false }, store, journal, conversation: new Conversation(store.db) } as never, id, { prompt: "x", resume: undefined, mode: "new", approve: async () => false });
  assert.equal(r.status, "failed");
  assert.match(r.text, /^Il me manque un accès à Claude\. .*Réglages › Moteurs/);
});
