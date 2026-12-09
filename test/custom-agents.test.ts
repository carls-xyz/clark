import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { allContacts, contactOf, customDirectPrompt, isConversationAgent } from "../src/core/contacts.ts";
import { Conversation } from "../src/core/conversation.ts";
import { CustomAgents, customAgent, slugify } from "../src/core/custom-agents.ts";
import { agentLabel, missionPrompt } from "../src/core/delegation.ts";
import { startDelegations } from "../src/core/delegation-runner.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { Store } from "../src/memory/store.ts";
import { stepView, TaskJournal } from "../src/tasks/journal.ts";

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
const veilleur = { name: "Veilleur", specialty: "Veille e-commerce", mission: "Repérer chaque semaine les produits qui montent", instructions: "Garde 5 produits au plus, avec le lien." };

test("agents perso : création contrôlée, rôle stable, nom unique, modification et suppression", () => {
  const store = new Store(":memory:");
  const agents = new CustomAgents(store.db);
  assert.equal(slugify("Correcteur de CV — été"), "perso-correcteur-de-cv-ete");
  assert.deepEqual(agents.add({ name: "V", specialty: "x", mission: "assez long ici" }), { error: "Donne un nom à l'agent (2 caractères au moins)." });
  assert.ok("error" in agents.add({ name: "Veilleur", specialty: "", mission: "assez long ici" }));
  assert.ok("error" in agents.add({ name: "Veilleur", specialty: "x", mission: "court" }));
  assert.ok("error" in agents.add({ name: "Mousse", specialty: "x", mission: "un nom déjà pris" }));
  const a = agents.add(veilleur);
  assert.ok(!("error" in a));
  assert.equal(a.role, "perso-veilleur");
  assert.ok("error" in agents.add({ ...veilleur, name: "veilleur" }), "nom déjà pris, sans tenir compte de la casse");
  const b = agents.update(a.id, { ...veilleur, name: "Veilleur Shopify" });
  assert.ok(!("error" in b));
  assert.equal(b.role, "perso-veilleur", "le rôle (l'adresse, les conversations) ne change pas");
  assert.equal(customAgent("perso-veilleur")?.name, "Veilleur Shopify");
  assert.ok(agents.remove(a.id));
  assert.equal(customAgent("perso-veilleur"), null);
});

test("agents perso : contact, discussion directe et mission, toujours en lecture seule", () => {
  const store = new Store(":memory:");
  const a = new CustomAgents(store.db).add(veilleur);
  assert.ok(!("error" in a));
  assert.ok(isConversationAgent(a.role));
  assert.equal(isConversationAgent("perso-inconnu"), false);
  const c = allContacts().find((x) => x.role === a.role);
  assert.deepEqual(c && { name: c.name, badge: c.badge, access: c.access }, { name: "Veilleur", badge: "Veille e-commerce", access: "read" });
  assert.equal(contactOf(a.role).name, "Veilleur");
  const direct = customDirectPrompt(a.role, "Quoi de neuf ?");
  assert.match(direct, /^\[Discussion directe — Veilleur\]/);
  assert.match(direct, /Garde 5 produits au plus/);
  assert.match(direct, /Tu lis seulement/);
  assert.match(missionPrompt(a.role, "Trouve trois tendances"), /^\[Mission de Clark — Veilleur\][\s\S]*Tu lis seulement[\s\S]*Mission : Trouve trois tendances/);
  assert.equal(agentLabel(a.role), "Veilleur (Veille e-commerce)");
  assert.equal(stepView("mcp__memory__delegate", JSON.stringify({ agent: a.role, mission: "Trouve trois tendances" })).text, "confie à Veilleur (Veille e-commerce) « Trouve trois tendances »");
});

test("agents perso : Clark leur confie une mission en lecture seule ; un agent inconnu est refusé", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const a = new CustomAgents(store.db).add(veilleur);
  assert.ok(!("error" in a));
  const runs: { prompt: string; access?: string }[] = [];
  const execute = (async (_d, taskId, opts) => {
    runs.push({ prompt: opts.prompt, access: opts.access });
    journal.finish(taskId, "done", "Trois tendances : …", 0);
    return { text: "Trois tendances : …", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const stop = startDelegations(hub);
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Quoi de neuf côté boutique ?");
  journal.setSource(clarkTask, "web");
  conversation.add({ chatId: OWNER_CHAT, role: "user", text: "Quoi de neuf côté boutique ?", taskId: clarkTask });
  const t = memoryTools(store, { taskId: () => clarkTask, writeRefusal: () => null });
  assert.match(t.delegate.description, /perso-veilleur = Veilleur \(Veille e-commerce/);
  assert.match(await t.delegate.run({ agent: "perso-inconnu", mission: "Trouve trois tendances de la semaine" }), /^Agent inconnu/);
  const answer = await t.delegate.run({ agent: a.role, mission: "Trouve trois tendances de la semaine" });
  assert.match(answer, /^Réponse de Veilleur \(Veille e-commerce\) :/);
  assert.equal(runs[0].access, "read", "un agent perso ne peut jamais écrire");
  assert.match(runs[0].prompt, /^\[Mission de Clark — Veilleur\]/);
  stop();
});

test("mode équipe : Clark peut prendre un agent perso dans son plan, toujours en lecture seule, avec ses consignes", async () => {
  const { parsePlan, plannerPrompt, stepPrompt } = await import("../src/core/plan.ts");
  const store = new Store(":memory:");
  const a = new CustomAgents(store.db).add(veilleur);
  assert.ok(!("error" in a));
  assert.match(plannerPrompt("Quoi vendre ce mois-ci ?"), /Agents créés par [Ll]'utilisateur[\s\S]*- perso-veilleur : Veilleur \(Veille e-commerce\)/);
  const plan = parsePlan(
    JSON.stringify({
      steps: [
        { key: "veille", role: a.role, name: "Faux nom", mission: "", deliverable: "5 produits qui montent", dependsOn: [], access: "write" },
        { key: "revue", role: "relecteur", mission: "Vérifier la liste", deliverable: "liste vérifiée", dependsOn: ["veille"] },
      ],
    }),
  );
  assert.equal(plan.kind, "graph");
  if (plan.kind !== "graph") return;
  const step = plan.steps[0];
  assert.deepEqual({ role: step.role, name: step.name, access: step.access, mission: step.mission }, { role: "perso-veilleur", name: "Veilleur", access: "read", mission: veilleur.mission });
  const prompt = stepPrompt("Quoi vendre ?", step, [], "rendu.md");
  assert.match(prompt, /Tu es Veilleur, un agent créé par [Ll]'utilisateur/);
  assert.match(prompt, /Garde 5 produits au plus/);
  assert.match(prompt, /lecture seule/);
  // Un agent supprimé n'est plus proposé : son rôle devient un spécialiste temporaire, lui aussi en lecture seule.
  new CustomAgents(store.db).remove(a.id);
  const after = parsePlan(JSON.stringify({ steps: [{ key: "veille", role: "perso-veilleur", name: "Veilleur", mission: "Repérer les produits", deliverable: "liste", dependsOn: [] }] }));
  assert.equal(after.kind === "graph" && after.steps[0].role, "temporaire");
  assert.doesNotMatch(plannerPrompt("x"), /Agents créés par [Ll]'utilisateur/);
});

test("accès « ask » : chaque écriture demande l'accord, même dans le dossier de Clark ; les lectures passent", async () => {
  const { createPolicy } = await import("../src/policy/permissions.ts");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const taskId = journal.create(1, "perso-redacteur", "x");
  const asked: string[] = [];
  let answer = true;
  const approve = async (r: { tool: string }) => (asked.push(r.tool), answer);
  const ctx = (id: string) => ({ toolUseID: id, signal: new AbortController().signal }) as never;
  const policy = createPolicy({ store, journal, taskId, roots: [tmpdir()], approve, access: "ask" });
  const behavior = async (tool: string, input: Record<string, unknown>, id: string) => ((await policy(tool, input, ctx(id))) as { behavior: string }).behavior;
  // Lire : sans bouton.
  assert.equal(await behavior("Read", { file_path: join(tmpdir(), "a.md") }, "r1"), "allow");
  assert.equal(await behavior("mcp__memory__recall", { query: "x" }, "r2"), "allow");
  assert.deepEqual(asked, []);
  // Écrire dans son dossier, ou une note du coffre : un bouton à chaque fois.
  assert.equal(await behavior("Write", { file_path: join(tmpdir(), "a.md"), content: "x" }, "w1"), "allow");
  assert.equal(await behavior("mcp__memory__vault_write", { note: "Idées", content: "x" }, "w2"), "allow");
  answer = false;
  assert.equal(await behavior("Edit", { file_path: join(tmpdir(), "a.md") }, "w3"), "deny");
  assert.deepEqual(asked, ["Write", "mcp__memory__vault_write", "Edit"]);
});

test("agent perso qui écrit : sur Claude, avec un accord par écriture ; sans la case, lecture seule", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const agents = new CustomAgents(store.db);
  const writer = agents.add({ ...veilleur, name: "Rédacteur perso", canWrite: true });
  const reader = agents.add({ ...veilleur, name: "Lecteur perso" });
  assert.ok(!("error" in writer) && !("error" in reader));
  assert.equal(writer.can_write, 1);
  assert.equal(reader.can_write, 0);
  assert.match(missionPrompt(writer.role, "Écris le brouillon"), /chaque écriture attend l'accord de [Ll]'utilisateur/);
  assert.match(missionPrompt(reader.role, "Lis la note"), /Tu lis seulement/);
  const runs: { access?: string; engine: string }[] = [];
  const make = (engine: string) =>
    (async (_d, taskId, opts) => {
      runs.push({ access: opts.access, engine });
      journal.finish(taskId, "done", "ok", 0);
      return { text: "ok", costUsd: 0, status: "done" as const };
    }) as typeof executeTask;
  const hub = createHub({ config: { ...config, engine: "codex" } as Config, store, journal, conversation }, { execute: make("codex"), executors: { claude: make("claude"), codex: make("codex") } });
  const stop = startDelegations(hub);
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Prépare le brouillon");
  journal.setSource(clarkTask, "web");
  conversation.add({ chatId: OWNER_CHAT, role: "user", text: "Prépare le brouillon", taskId: clarkTask });
  const t = memoryTools(store, { taskId: () => clarkTask, writeRefusal: () => null });
  await t.delegate.run({ agent: writer.role, mission: "Écris le brouillon dans ton dossier" });
  await t.delegate.run({ agent: reader.role, mission: "Lis la note et résume-la" });
  assert.deepEqual(runs[0], { access: "ask", engine: "claude" }, "qui écrit : Claude, accord à chaque écriture");
  assert.equal(runs[1].access, "read");
  // Modifier la case change le droit.
  agents.update(writer.id, { ...veilleur, name: "Rédacteur perso", canWrite: false });
  assert.equal(customAgent(writer.role)?.can_write, 0);
  stop();
});
