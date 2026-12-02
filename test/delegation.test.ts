import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { startDelegations } from "../src/core/delegation-runner.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;

test("chef d'orchestre : Clark confie une mission à Mousse, attend sa réponse, qui s'affiche signée", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const runs: { prompt: string; access?: string; parent: number | null }[] = [];
  const execute = (async (_d, taskId, opts) => {
    runs.push({ prompt: opts.prompt, access: opts.access, parent: journal.get(taskId)!.parent_id });
    journal.finish(taskId, "done", "Studio Pixel : relance prévue le 20/11 (note-1).", 0);
    return { text: "Studio Pixel : relance prévue le 20/11 (note-1).", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const stop = startDelegations(hub);
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Où en est Studio Pixel ?");
  journal.setSource(clarkTask, "web");
  conversation.add({ chatId: OWNER_CHAT, role: "user", text: "Où en est Studio Pixel ?", taskId: clarkTask });
  const t = memoryTools(store, { taskId: () => clarkTask, writeRefusal: () => null });
  const answer = await t.delegate.run({ agent: "chercheur", mission: "Trouve où en est la candidature Studio Pixel dans les notes." });
  assert.match(answer, /^Réponse de Mousse \(Recherche\) :\nStudio Pixel : relance prévue/);
  assert.match(runs[0].prompt, /^\[Mission de Clark — Mousse\]\nTu es Mousse, le Chercheur/);
  assert.equal(runs[0].access, "read");
  assert.equal(runs[0].parent, clarkTask, "sous-tâche de la demande de Clark");
  const signed = conversation.messagesOf(conversation.current(OWNER_CHAT)).find((m) => m.agent === "chercheur");
  assert.equal(signed?.text, "Studio Pixel : relance prévue le 20/11 (note-1).");
  // Un agent en discussion directe ne peut pas déléguer.
  const direct = journal.create(OWNER_CHAT, "chat", "[Discussion directe — Mousse]\nbonjour");
  assert.match(await memoryTools(store, { taskId: () => direct, writeRefusal: () => null }).delegate.run({ agent: "redacteur", mission: "écris quelque chose de long" }), /^Refusé/);
  // Code sans projet ajouté : Clark le dit au lieu de coder lui-même.
  assert.match(await t.start_code_task.run({ instruction: "Corrige le bug des dossiers du portfolio" }), /Aucun projet de code/);
  stop();
});

test("délégation : un agent qui n'a rien pu lire rend un échec, pas une réponse", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (_d, taskId) => {
    journal.announceStep({ taskId, toolUseId: `m${taskId}`, tool: "mcp__memory__mail_search", input: {}, tier: "auto" });
    journal.completeStep(`m${taskId}`, "erreur : Google n'est pas configuré", true);
    journal.finish(taskId, "done", "Aucun mail de Studio Pixel cette semaine.", 0);
    return { text: "Aucun mail de Studio Pixel cette semaine.", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const stop = startDelegations(hub);
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Studio Pixel a répondu ?");
  journal.setSource(clarkTask, "web");
  const t = memoryTools(store, { taskId: () => clarkTask, writeRefusal: () => null });
  const answer = await t.delegate.run({ agent: "chercheur", mission: "Cherche un mail de Studio Pixel." });
  assert.match(answer, /Mousse n'a rien pu lire \(Google n'est pas configuré\)/);
  assert.doesNotMatch(answer, /^Réponse de Mousse/);
  assert.equal(conversation.messagesOf(conversation.current(OWNER_CHAT)).some((m) => m.agent === "chercheur"), false, "pas affiché comme une réponse");
  stop();
});

test("redémarrage pendant une délégation : ni sous-tâche orpheline, ni demande de Clark bloquée « à vérifier »", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  // Avant la coupure : Clark avait confié une mission à Mousse, qui tournait.
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Où en est Studio Pixel ?");
  journal.setSource(clarkTask, "web");
  journal.setStatus(clarkTask, "running");
  journal.recordStep({ taskId: clarkTask, toolUseId: "deleg-1", tool: "mcp__memory__delegate", input: { agent: "chercheur", mission: "x" }, tier: "auto", status: "running" });
  const { delegationsOf } = await import("../src/core/delegation.ts");
  const delegations = delegationsOf(store.db);
  const d = delegations.add(clarkTask, "chercheur", "Trouve où en est Studio Pixel.");
  delegations.claim();
  const child = journal.create(OWNER_CHAT, "chercheur", "[Mission de Clark — Mousse]", clarkTask);
  delegations.setChild(d, child);
  journal.setStatus(child, "running");

  // Redémarrage.
  const execute = (async (_d, taskId) => {
    journal.finish(taskId, "done", "Repris.", 0);
    return { text: "Repris.", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const stop = startDelegations(hub);
  await hub.recover();
  stop();
  assert.notEqual(journal.get(child)!.status, "running", "la mission coupée n'est plus « en cours »");
  assert.notEqual(journal.get(clarkTask)!.status, "needs_check", "déléguer n'écrit rien : rien à vérifier");
});

test("modèle des agents : le niveau donné par Clark devient le modèle et l'effort du moteur, un cran plus bas si le quota est haut", async () => {
  const { modelForTier, effortForTier, chooseForTier } = await import("../src/core/agent-tier.ts");
  const claude = [
    { id: "claude-opus", name: "Opus", description: "", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    { id: "claude-sonnet", name: "Sonnet", description: "", efforts: ["low", "medium", "high"], defaultEffort: "medium", isDefault: true },
    { id: "claude-haiku", name: "Haiku", description: "", efforts: [], defaultEffort: null },
  ];
  const codex = [
    { id: "gpt-codex-max", name: "Codex Max", description: "", efforts: ["medium", "high", "xhigh"], defaultEffort: "high" },
    { id: "gpt-codex", name: "Codex", description: "", efforts: ["low", "medium", "high"], defaultEffort: "medium", isDefault: true },
    { id: "gpt-codex-mini", name: "Codex Mini", description: "", efforts: ["low", "medium"], defaultEffort: "medium" },
  ];
  assert.deepEqual(["rapide", "standard", "approfondi"].map((t) => modelForTier("claude", claude, t as any)?.id), ["claude-haiku", "claude-sonnet", "claude-opus"]);
  assert.deepEqual(["rapide", "standard", "approfondi"].map((t) => modelForTier("codex", codex, t as any)?.id), ["gpt-codex-mini", "gpt-codex", "gpt-codex-max"]);
  assert.equal(effortForTier(claude[0], "approfondi"), "high");
  assert.equal(effortForTier(claude[2], "rapide"), null, "pas d'effort proposé : celui du modèle");
  assert.equal(modelForTier("claude", [], "rapide"), null, "liste pas encore lue : modèle des réglages");

  const hub = (pct: number) => ({ catalog: () => ({ catalog: { models: claude, readAt: 0 }, error: null }), quotaOf: () => ({ windows: [{ usedPercent: pct }] }) as any }) as any;
  assert.deepEqual(chooseForTier(hub(10), "claude", "approfondi"), { tier: "approfondi", asked: "approfondi", model: "claude-opus", modelName: "Opus", effort: "high", lowered: false });
  const busy = chooseForTier(hub(85), "claude", "approfondi");
  assert.deepEqual([busy.tier, busy.model, busy.lowered], ["standard", "claude-sonnet", true]);
  assert.equal(chooseForTier(hub(95), "claude", "rapide").tier, "rapide", "déjà au plus bas");
});

test("délégation : la mission part avec le modèle de son niveau, et le fil le dit (sauf réglage coupé)", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const runs: { model?: string | null; effort?: string | null }[] = [];
  const execute = (async (_d, taskId, opts) => {
    runs.push({ model: opts.model, effort: opts.effort });
    journal.finish(taskId, "done", "Fait.", 0);
    return { text: "Fait.", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  hub.setCatalog("claude", { models: [{ id: "claude-haiku", name: "Haiku", description: "", efforts: ["low", "medium"], defaultEffort: "low" }, { id: "claude-opus", name: "Opus", description: "", efforts: ["low", "high"], defaultEffort: "high" }], readAt: 0 });
  const stop = startDelegations(hub);
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Trouve la date");
  journal.setSource(clarkTask, "web");
  const t = memoryTools(store, { taskId: () => clarkTask, writeRefusal: () => null });
  await t.delegate.run({ agent: "chercheur", mission: "Retrouve la date de la relance Studio Pixel.", niveau: "rapide", pourquoi: "simple recherche" });
  assert.deepEqual(runs.at(-1), { model: "claude-haiku", effort: "low" });
  const note = conversation.messagesOf(conversation.current(OWNER_CHAT)).find((m) => m.role === "system" && /Mousse · Haiku \(rapide\) : simple recherche/.test(m.text));
  assert.ok(note, "le choix est affiché dans le fil");
  assert.equal(note!.task_id, clarkTask, "rattaché à la demande : pas repris comme « affiché à Camille »");

  process.env.CLARK_AGENT_MODELS = "off";
  await t.delegate.run({ agent: "chercheur", mission: "Retrouve encore la date de la relance.", niveau: "approfondi" });
  assert.deepEqual(runs.at(-1), { model: undefined, effort: undefined }, "réglage coupé : le modèle choisi pour le moteur");
  delete process.env.CLARK_AGENT_MODELS;
  stop();
});
