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
import { waitFor } from "./_wait.ts";

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;

/** Des agents qui travaillent jusqu'à ce qu'on les libère, et notent l'ordre de départ. */
function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const started: string[] = [];
  const free = new Map<string, () => void>();
  const execute = (async (_d, taskId) => {
    const t = journal.get(taskId)!;
    const name = t.prompt;
    started.push(name);
    journal.setStatus(taskId, "running");
    await new Promise<void>((r) => free.set(name, r));
    journal.finish(taskId, "done", `fini : ${name}`, 0);
    return { text: `fini : ${name}`, costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const release = async (name: string) => {
    await waitFor(() => free.has(name));
    free.get(name)!();
  };
  return { store, journal, hub, started, release };
}

test("plafond : une demande de l'utilisateur ne reste jamais derrière les tours de fond", async () => {
  process.env.CLARK_MAX_AGENTS = "1";
  const { hub, started, release } = setup();
  // Un tour de veille occupe la seule place.
  void hub.enqueue(100, "veille-1", "heartbeat", "clark", { access: "read" });
  await waitFor(() => started.includes("veille-1"));
  // Un autre tour de fond attend sa place.
  void hub.enqueue(101, "veille-2", "heartbeat", "clark", { access: "read" });
  // Ta demande part tout de suite : un tour de fond déjà parti ne la fait pas attendre.
  void hub.enqueue(OWNER_CHAT, "ta demande", "chat", "web");
  await waitFor(() => started.includes("ta demande"));
  assert.ok(!started.includes("veille-2"), "le second tour de fond attend");
  // La veille finit : la place ne va pas au tour de fond tant que ta demande travaille.
  await release("veille-1");
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(!started.includes("veille-2"), "pas de place : ta demande l'occupe");
  await release("ta demande");
  await waitFor(() => started.includes("veille-2"));
  await release("veille-2");
  delete process.env.CLARK_MAX_AGENTS;
});

test("plafond : deux demandes de l'utilisateur au-delà du plafond attendent leur tour, puis passent avant le fond", async () => {
  process.env.CLARK_MAX_AGENTS = "1";
  const { hub, started, release } = setup();
  void hub.enqueue(OWNER_CHAT, "demande-1", "chat", "web");
  await waitFor(() => started.includes("demande-1"));
  void hub.enqueue(100, "veille", "heartbeat", "clark", { access: "read" });
  void hub.enqueue(5_000_001, "demande-2", "chat", "web");
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(started, ["demande-1"], "plafond atteint : les deux attendent");
  await release("demande-1");
  await waitFor(() => started.length === 2);
  assert.equal(started[1], "demande-2", "ta demande passe avant le tour de fond");
  await release("demande-2");
  await waitFor(() => started.includes("veille"));
  await release("veille");
  delete process.env.CLARK_MAX_AGENTS;
});

test("plafond : pas d'interblocage, la tâche qui attend sa délégation lui laisse sa place", async () => {
  process.env.CLARK_MAX_AGENTS = "1";
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const order: string[] = [];
  const execute = (async (_d, taskId, opts) => {
    const t = journal.get(taskId)!;
    journal.setStatus(taskId, "running");
    if (t.parent_id === null) {
      // Clark, à la seule place, confie une mission à Mousse et attend sa réponse.
      order.push("clark");
      const answer = await memoryTools(store, { taskId: () => taskId, writeRefusal: () => null }).delegate.run({ agent: "chercheur", mission: "Trouve la date de l'entretien." });
      journal.finish(taskId, "done", answer, 0);
      return { text: answer, costUsd: 0, status: "done" as const };
    }
    order.push("mousse");
    journal.finish(taskId, "done", "Le 3 décembre.", 0);
    return { text: "Le 3 décembre.", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const stop = startDelegations(hub);
  await hub.enqueue(OWNER_CHAT, "Quand est mon entretien ?", "chat", "web");
  stop();
  assert.deepEqual(order, ["clark", "mousse"]);
  assert.match(journal.get(1)!.result ?? "", /Le 3 décembre/);
  delete process.env.CLARK_MAX_AGENTS;
});

test("plafond : réglable, 3 par défaut, borné", async () => {
  const { maxAgents } = await import("../src/core/slots.ts");
  delete process.env.CLARK_MAX_AGENTS;
  assert.equal(maxAgents(), 3);
  process.env.CLARK_MAX_AGENTS = "5";
  assert.equal(maxAgents(), 5);
  process.env.CLARK_MAX_AGENTS = "0";
  assert.equal(maxAgents(), 3);
  process.env.CLARK_MAX_AGENTS = "50";
  assert.equal(maxAgents(), 10);
  delete process.env.CLARK_MAX_AGENTS;
});
