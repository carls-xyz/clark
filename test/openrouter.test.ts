import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { SETTINGS, validate } from "../src/core/settings.ts";
import type { Transport } from "../src/engines/codex-app-server.ts";
import { codexProcessEnv, createCodexEngine, openRouterModels, providersToml, splitModel } from "../src/engines/codex.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config: Config = {
  telegram: null,
  hasApiKey: false,
  engine: "codex",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: 0,
  model: "claude-opus-5-5",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
};

/**
 * Faux Codex App Server : répond aux requêtes de Clark selon un scénario, enregistre
 * tout ce que Clark envoie. `script` reçoit chaque message et peut répondre ou notifier.
 */
function fakeCodex(script: (msg: any, io: { reply: (r: unknown) => void; send: (m: unknown) => void; exit: (why: string) => void }) => void) {
  const sent: any[] = [];
  let toClark: (line: string) => void = () => {};
  let onExit: (why: string) => void = () => {};
  const transport: Transport = {
    write(line) {
      const msg = JSON.parse(line);
      sent.push(msg);
      queueMicrotask(() =>
        script(msg, {
          reply: (result) => toClark(JSON.stringify({ id: msg.id, result })),
          send: (m) => toClark(JSON.stringify(m)),
          exit: (why) => onExit(why),
        }),
      );
    },
    onLine: (fn) => (toClark = fn),
    onExit: (fn) => (onExit = fn),
    close: () => {},
  };
  return { transport, sent };
}

function setup(transport: Transport) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const engine = createCodexEngine({ transport: () => transport });
  const hub = createHub({ config, store, journal, conversation }, { execute: engine.execute });
  return { store, journal, conversation, hub, engine };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check(), "condition jamais atteinte");
};

afterEach(() => {
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.CLARK_OPENROUTER_MODELS;
});

const T = "thread-or";

/** Faux Codex sans compte ChatGPT : il ouvre le fil et répond tout de suite. */
function noChatgpt(msg: any, io: any) {
  switch (msg.method) {
    case "initialize":
      return io.reply({ userAgent: "fake" });
    case "account/read":
      return io.reply({ account: null, requiresOpenaiAuth: true });
    case "thread/start":
    case "thread/resume":
      return io.reply({ thread: { id: T } });
    case "turn/start":
      io.reply({ turn: { id: "turn-1", status: "inProgress" } });
      io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "Bonjour depuis OpenRouter.", phase: "final_answer" } } });
      io.send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
      return;
  }
}

test("openrouter : déclaré à Codex et sa clé transmise seulement quand elle existe", () => {
  assert.equal(providersToml({}), "");
  assert.deepEqual(Object.keys(codexProcessEnv([], { PATH: "/bin" })).includes("OPENROUTER_API_KEY"), false);
  const env = { PATH: "/bin", OPENROUTER_API_KEY: "sk-or-test" };
  const block = providersToml(env);
  assert.match(block, /\[model_providers\.openrouter\]/);
  assert.match(block, /base_url = "https:\/\/openrouter\.ai\/api\/v1"/);
  assert.match(block, /env_key = "OPENROUTER_API_KEY"/);
  assert.match(block, /wire_api = "responses"/);
  assert.doesNotMatch(block, /sk-or-test/, "la clé n'est jamais écrite dans la config");
  assert.equal(codexProcessEnv([], env).OPENROUTER_API_KEY, "sk-or-test");
});

test("openrouter : le préfixe du sélecteur dit chez quel fournisseur part le modèle", () => {
  assert.deepEqual(splitModel("openrouter:google/gemini-x"), { model: "google/gemini-x", provider: "openrouter" });
  assert.deepEqual(splitModel("gpt-5.5"), { model: "gpt-5.5", provider: null });
  assert.deepEqual(splitModel(null), { model: null, provider: null });
});

test("openrouter : seuls les modèles retenus qui savent appeler des outils sont proposés", async () => {
  const catalog = {
    data: [
      { id: "google/gemini-x", name: "Google: Gemini X", supported_parameters: ["tools", "reasoning_effort"] },
      { id: "mistralai/large", name: "Mistral Large", supported_parameters: ["tools"] },
      { id: "some/no-tools", name: "Sans outils", supported_parameters: ["temperature"] },
    ],
  };
  const fakeFetch = (async () => new Response(JSON.stringify(catalog), { status: 200 })) as typeof fetch;
  const r = await openRouterModels(["google/gemini-x", "mistralai/large", "some/no-tools", "absent/model"], fakeFetch);
  assert.deepEqual(r.models.map((m) => [m.id, m.name, m.efforts]), [
    ["openrouter:google/gemini-x", "Google: Gemini X · OpenRouter", ["low", "medium", "high"]],
    ["openrouter:mistralai/large", "Mistral Large · OpenRouter", []],
  ]);
  assert.deepEqual(r.skipped, ["some/no-tools", "absent/model"]);
  assert.deepEqual((await openRouterModels([], fakeFetch)).models, []);
});

test("openrouter : un modèle OpenRouter part sans compte ChatGPT, chez le bon fournisseur", async () => {
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  const { transport, sent } = fakeCodex(noChatgpt);
  const { hub, store, conversation } = setup(transport);
  store.choices.set("codex", { model: "openrouter:google/gemini-x", effort: null });
  void hub.enqueue(OWNER_CHAT, "Salut", "chat", "web");
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Bonjour depuis OpenRouter."));
  const start = sent.find((m) => m.method === "thread/start").params;
  assert.equal(start.modelProvider, "openrouter");
  assert.equal(start.model, "google/gemini-x");
  assert.equal(start.permissions, "clark", "même bac à sable qu'avec ChatGPT");
  assert.equal(sent.find((m) => m.method === "turn/start").params.model, "google/gemini-x");
});

test("openrouter : ses fils tournent sur un Codex à part, réglé sur OpenRouter, sans relire le quota ChatGPT", async () => {
  // Codex ne lance un tour que chez le fournisseur réglé pour son processus : un fil OpenRouter sur le
  // Codex du compte ChatGPT est refusé (« your current provider is openai »).
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  const lanes = { default: fakeCodex(noChatgpt), openrouter: fakeCodex(noChatgpt) };
  const store = new Store(":memory:");
  const conversation = new Conversation(store.db);
  const engine = createCodexEngine({ transport: (lane) => lanes[lane].transport });
  const hub = createHub({ config, store, journal: new TaskJournal(store.db), conversation }, { execute: engine.execute });
  store.choices.set("codex", { model: "openrouter:google/gemini-x", effort: null });
  void hub.enqueue(OWNER_CHAT, "Salut", "chat", "web");
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Bonjour depuis OpenRouter."));
  const methods = (lane: keyof typeof lanes) => lanes[lane].sent.map((m) => m.method);
  assert.ok(methods("openrouter").includes("thread/start") && methods("openrouter").includes("turn/start"), "fil et tour sur le Codex OpenRouter");
  assert.ok(!methods("default").includes("thread/start"), "rien sur le Codex ChatGPT");
  assert.ok(![...methods("default"), ...methods("openrouter")].includes("account/rateLimits/read"), "pas de quota ChatGPT relu");
  engine.close();
});

test("openrouter : sans clé, un modèle OpenRouter est refusé avec la marche à suivre", async () => {
  const { transport, sent } = fakeCodex(noChatgpt);
  const { hub, store, conversation } = setup(transport);
  store.choices.set("codex", { model: "openrouter:google/gemini-x", effort: null });
  void hub.enqueue(OWNER_CHAT, "Salut", "chat", "web");
  await until(() => conversation.recent(OWNER_CHAT).some((m) => /OPENROUTER_API_KEY/.test(m.text)));
  assert.ok(!sent.some((m) => m.method === "thread/start"), "aucun fil ouvert");
});

test("openrouter : Codex est prêt avec la seule clé OpenRouter, et il n'y a pas de quota ChatGPT à lire", async () => {
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  const { transport } = fakeCodex(noChatgpt);
  const engine = createCodexEngine({ transport: () => transport });
  assert.deepEqual(await engine.status(), { ready: true, account: "OpenRouter", problem: null, chatgpt: false });
  engine.close();
});

test("réglage « Modèles OpenRouter » : identifiants séparés par des virgules, ou vide", () => {
  const d = SETTINGS.find((x) => x.key === "openrouterModels")!;
  assert.equal(d.env, "CLARK_OPENROUTER_MODELS");
  for (const ok of ["", "google/gemini-3-pro", "google/gemini-3-pro, mistralai/mistral-large", "meta/muse-ember-1.1:free"]) assert.equal(validate(d, ok), null, ok);
  for (const bad of ["gemini", "a/b; rm -rf", "google/gemini x"]) assert.notEqual(validate(d, bad), null, bad);
});
