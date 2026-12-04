import assert from "node:assert/strict";
import { test } from "node:test";
import { format } from "node:util";
import { waitFor } from "./_wait.ts";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { countErrors } from "../src/core/health.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { TEAM_LABEL } from "../src/core/team.ts";
import type { Transport } from "../src/engines/codex-app-server.ts";
import { createCodexEngine, refreshCodexState } from "../src/engines/codex.ts";
import { mergeQuota, readQuota, tightest, windowLabel, type Quota } from "../src/engines/quota.ts";
import { snapshot } from "../src/gateway/web.ts";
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

/** Réponse au format de `account/rateLimits/read` (horodatages en secondes). */
const response = (used5h: number, extra: Record<string, unknown> = {}) => ({
  ordinaryUsageAllowed: true,
  rateLimits: {
    limitId: "codex",
    planType: "plus",
    primary: { usedPercent: used5h, windowDurationMins: 300, resetsAt: 1_795_050_000 },
    secondary: { usedPercent: 61, windowDurationMins: 10080, resetsAt: 1_795_400_000 },
    rateLimitReachedType: null,
    ...extra,
  },
  rateLimitsByLimitId: null,
});

test("lecture du quota : fenêtres, pourcentages, remise à zéro, limite atteinte", () => {
  const q = readQuota(response(38), 0)!;
  assert.equal(q.plan, "plus");
  assert.deepEqual(
    q.windows.map((w) => [w.label, w.usedPercent, w.resetsAt]),
    [
      ["Fenêtre de 5 h", 38, 1_795_050_000_000],
      ["Fenêtre de 7 jours", 61, 1_795_400_000_000],
    ],
  );
  assert.equal(q.reached, false);
  assert.equal(tightest(q)!.usedPercent, 61);

  assert.equal(readQuota(response(100, { rateLimitReachedType: "rate_limit_reached" }))!.reached, true);
  assert.equal(readQuota({ ...response(10), ordinaryUsageAllowed: false })!.reached, true);
  assert.equal(readQuota({}), null, "pas de chiffres : rien d'inventé");
  assert.equal(windowLabel(60), "Fenêtre de 1 h");
});

test("mise à jour partielle : ce qui manque n'est pas effacé", () => {
  const first = readQuota(response(38))!;
  const next = mergeQuota(first, { rateLimits: { primary: { usedPercent: 52, windowDurationMins: 300, resetsAt: 1_795_050_000 } } })!;
  assert.deepEqual(next.windows.map((w) => w.usedPercent), [52, 61]);
  assert.equal(next.plan, "plus");
  assert.equal(mergeQuota(next, { rateLimits: { rateLimitReachedType: "rate_limit_reached" } })!.reached, true);
});

test("moteur Codex : quota lu, mis à jour pendant le tour, relu après", async () => {
  const seen: (Quota | null)[] = [];
  let toClark: (l: string) => void = () => {};
  let reads = 0;
  const transport: Transport = {
    write(line) {
      const m = JSON.parse(line);
      const reply = (result: unknown) => queueMicrotask(() => toClark(JSON.stringify({ id: m.id, result })));
      const send = (x: unknown) => queueMicrotask(() => toClark(JSON.stringify(x)));
      if (m.method === "initialize") reply({});
      else if (m.method === "account/read") reply({ account: { type: "chatgpt", planType: "plus" } });
      else if (m.method === "account/rateLimits/read") reply(response(reads++ === 0 ? 38 : 45));
      else if (m.method === "thread/start") reply({ thread: { id: "f" } });
      else if (m.method === "turn/start") {
        reply({ turn: { id: "u" } });
        send({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 44, windowDurationMins: 300, resetsAt: 1 } } } });
        send({ method: "turn/completed", params: { threadId: "f", turn: { status: "completed" } } });
      }
    },
    onLine: (fn) => (toClark = fn),
    onExit: () => {},
    close: () => {},
  };
  const engine = createCodexEngine({ transport: () => transport, onQuota: (q) => seen.push(q) });
  assert.equal((await engine.quota())!.windows[0].usedPercent, 38);

  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  await engine.execute({ config, store, journal }, id, { prompt: "x", resume: undefined, mode: "new", approve: async () => true });
  await waitFor(() => seen.length >= 3);

  assert.deepEqual(
    seen.map((q) => q?.windows[0].usedPercent),
    [38, 44, 45],
    "lecture, mise à jour pendant le tour, relecture après",
  );
  assert.equal(engine.lastQuota()!.windows[1].usedPercent, 61, "la fenêtre absente de la mise à jour est gardée");
});

function hubWith(quota: Quota, refreshQuota?: () => Promise<Quota | null>) {
  const calls: string[] = [];
  const execute: typeof executeTask = async (deps, taskId) => {
    if (deps.journal.get(taskId)!.label === "plan") {
      // Clark choisit l'équipe habituelle pour un écrit.
      deps.journal.finish(taskId, "done", '{"standard": true}', 0);
      return { text: '{"standard": true}', costUsd: 0, status: "done" };
    }
    calls.push(deps.journal.get(taskId)!.label);
    const text = deps.journal.get(taskId)!.label.startsWith("relecteur") ? "VERDICT : OK" : "…";
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  };
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const hub = createHub({ config, store, journal, conversation }, { execute, refreshQuota });
  hub.setQuota(quota);
  return { hub, calls, conversation, journal };
}

const quotaAt = (used: number, reached = false): Quota => ({
  plan: "plus",
  windows: [{ label: "Fenêtre de 5 h", usedPercent: used, durationMins: 300, resetsAt: Date.now() + 3600_000 }],
  reached,
  readAt: Date.now(),
});

test("équipe : quota atteint → pas lancée, avec l'heure de remise à zéro", async () => {
  const { hub, calls, conversation, journal } = hubWith(quotaAt(100, true));
  await hub.enqueue(OWNER_CHAT, "Prépare mes relances", TEAM_LABEL, "web");
  assert.deepEqual(calls, [], "aucun agent lancé");
  assert.equal(journal.get(1)!.status, "failed");
  assert.match(conversation.recent(OWNER_CHAT).at(-1)!.text, /Quota Codex atteint d'après la dernière lecture.*pas pu le revérifier.*à \d\d:\d\d/s);
});

test("équipe : quota presque épuisé → prévenu, puis lancée quand même", async () => {
  const { hub, calls, conversation } = hubWith(quotaAt(92));
  await hub.enqueue(OWNER_CHAT, "Prépare mes relances", TEAM_LABEL, "web");
  assert.ok(conversation.recent(OWNER_CHAT).some((m) => /presque épuisé : 92 % de la fenêtre de 5 h/.test(m.text)));
  assert.deepEqual(calls, ["chercheur", "redacteur:1", "relecteur:1"]);

  const quiet = hubWith(quotaAt(40));
  await quiet.hub.enqueue(OWNER_CHAT, "x", TEAM_LABEL, "web");
  assert.ok(!quiet.conversation.recent(OWNER_CHAT).some((m) => /presque épuisé/.test(m.text)), "pas d'alerte sous 90 %");
});

test("interface : le quota fait partie de l'état", () => {
  const { hub } = hubWith(quotaAt(38));
  assert.equal(snapshot(hub).quota!.windows[0].usedPercent, 38);
});

// ── Quota épuisé mais remis à zéro depuis : relu avant de refuser ────────

const exhaustedSince = (msAgo: number): Quota => ({
  plan: "plus",
  windows: [{ label: "Fenêtre de 5 h", usedPercent: 100, durationMins: 300, resetsAt: Date.now() - msAgo }],
  reached: true,
  readAt: Date.now() - 6 * 3600_000,
});

test("équipe : ancien quota épuisé, remise à zéro passée → relu une fois, l'équipe part", async () => {
  let reads = 0;
  const { hub, calls, conversation } = hubWith(exhaustedSince(60_000), async () => {
    reads++;
    return quotaAt(3);
  });
  await hub.enqueue(OWNER_CHAT, "Prépare mes relances", TEAM_LABEL, "web");
  assert.equal(reads, 1, "une seule relecture");
  assert.deepEqual(calls, ["chercheur", "redacteur:1", "relecteur:1"]);
  assert.equal(hub.quota()!.windows[0].usedPercent, 3, "l'interface affiche les chiffres frais");
  assert.ok(!conversation.recent(OWNER_CHAT).some((m) => /Quota Codex atteint/.test(m.text)));
});

test("équipe : quota épuisé et relu toujours épuisé → refus, sans boucler", async () => {
  let reads = 0;
  const { hub, calls, journal } = hubWith(quotaAt(100, true), async () => {
    reads++;
    return quotaAt(100, true);
  });
  await hub.enqueue(OWNER_CHAT, "Prépare mes relances", TEAM_LABEL, "web");
  assert.equal(reads, 1);
  assert.deepEqual(calls, []);
  assert.equal(journal.get(1)!.status, "failed");
  assert.match(journal.get(1)!.result!, /je viens de le revérifier/);
});

test("équipe : relecture impossible AVANT la remise à zéro → refus, en disant que le quota n'a pas été revérifié", async () => {
  const { hub, calls, journal } = hubWith(quotaAt(100, true), async () => {
    throw new Error("Codex injoignable");
  });
  await hub.enqueue(OWNER_CHAT, "Prépare mes relances", TEAM_LABEL, "web");
  assert.deepEqual(calls, []);
  assert.match(journal.get(1)!.result!, /d'après la dernière lecture \(à \d\d:\d\d\)\. Je n'ai pas pu le revérifier/);
});

test("moteur Codex : une relecture du quota qui échoue le signale au lieu de rendre l'ancien quota", async () => {
  let toClark: (l: string) => void = () => {};
  let fail = false;
  const transport: Transport = {
    write(line) {
      const m = JSON.parse(line);
      const answer = (x: unknown) => queueMicrotask(() => toClark(JSON.stringify({ id: m.id, ...(x as object) })));
      if (m.method === "initialize") answer({ result: {} });
      else if (m.method === "account/rateLimits/read") answer(fail ? { error: { code: -1, message: "injoignable" } } : { result: response(100, { rateLimitReachedType: "rate_limit_reached" }) });
    },
    onLine: (fn) => (toClark = fn),
    onExit: () => {},
    close: () => {},
  };
  const engine = createCodexEngine({ transport: () => transport });
  assert.equal((await engine.quota())!.reached, true);
  fail = true;
  await assert.rejects(engine.quota(), /injoignable/);
  assert.equal(engine.lastQuota()!.reached, true, "la dernière lecture reste affichée");
});

test("relecture périodique du quota Codex (refreshCodexState) : une panne réseau écrit une ligne par série, pas une par relecture ; une autre cause reste signalée", async () => {
  // Message réel du Codex App Server quand chatgpt.com ne répond pas (Mac hors ligne, réveil…).
  const NETWORK = "failed to fetch codex rate limits: error sending request for url (https://chatgpt.com/backend-api/wham/usage)";
  const OLD_SIGNATURE = "8ec289b32f"; // la ligne répétée relevée par l'auto-amélioration, une par quart d'heure
  let toClark: (l: string) => void = () => {};
  let mode: "ok" | "network" | "empty" | "http401" | "http500" = "ok";
  let reads = 0;
  const transport: Transport = {
    write(line) {
      const m = JSON.parse(line);
      const answer = (x: unknown) => queueMicrotask(() => toClark(JSON.stringify({ id: m.id, ...(x as object) })));
      if (m.method === "initialize") answer({ result: {} });
      else if (m.method === "account/read") answer({ result: { account: { type: "chatgpt", planType: "plus" } } });
      else if (m.method === "model/list") answer({ result: { data: [] } });
      else if (m.method === "account/rateLimits/read") {
        if (mode === "network") answer({ error: { code: -32603, message: NETWORK } });
        else if (mode === "empty") answer({ result: {} }); // réponse sans chiffres : autre cause d'échec
        else if (mode === "http401") answer({ error: { code: -32603, message: "failed to fetch codex rate limits: HTTP status 401" } });
        else if (mode === "http500") answer({ error: { code: -32603, message: "failed to fetch codex rate limits: HTTP status 500" } });
        else answer({ result: response(reads++ === 0 ? 38 : 45) });
      }
    },
    onLine: (fn) => (toClark = fn),
    onExit: () => {},
    close: () => {},
  };
  const seen: (Quota | null)[] = [];
  const engine = createCodexEngine({ transport: () => transport, onQuota: (q) => seen.push(q) });
  const connections: unknown[] = [];
  const hub = { setConnection: (_n: string, c: unknown) => void connections.push(c), setCatalog: () => {} } as unknown as Parameters<typeof refreshCodexState>[1];
  // Le point d'entrée de production : celui que refreshEngines appelle au démarrage et tous les quarts d'heure.
  const tick = () => refreshCodexState(engine, hub, { keepRunning: true });

  // Ce que Clark écrit au journal, rendu comme Node l'écrit (util.format, objets Error compris).
  const lines: string[] = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  for (const level of ["log", "warn", "error"] as const) console[level] = (...args: unknown[]) => void lines.push(format(...args));
  const log = () => lines.join("\n") + "\n";
  try {
    await tick();
    assert.equal(engine.lastQuota()!.windows[0].usedPercent, 38);
    assert.deepEqual(connections.at(-1), { ready: true, account: "ChatGPT plus", problem: null });

    // Un jour de rafale : 9 relectures d'affilée en échec (2 h 15 hors ligne, une par quart d'heure).
    mode = "network";
    for (let i = 0; i < 9; i++) await tick(); // l'échec ne remonte pas en exception
    assert.equal(engine.lastQuota()!.windows[0].usedPercent, 38, "la dernière lecture reste affichée");

    const during = countErrors(log());
    assert.ok(!during.some((e) => e.signature === OLD_SIGNATURE), "plus de ligne répétée à chaque relecture");
    assert.equal(during.length, 1, "la panne reste signalée, une seule fois");
    assert.equal(during[0].count, 1);
    assert.match(during[0].text, /échec de la relecture du quota Codex/);
    assert.match(during[0].text, /error sending request/, "la vraie raison reste dans la ligne");

    // Une AUTRE cause suit, sans lecture réussie entre les deux : elle est écrite à son tour (Santé la voit).
    mode = "empty";
    await tick();
    await tick();
    const other = countErrors(log()).find((e) => /chiffres de quota/.test(e.text));
    assert.ok(other, "le nouvel échec reste signalé");
    assert.equal(other.count, 1, "une fois pour sa série, pas une par relecture");

    // Deux causes qui ne diffèrent que par un chiffre (401 puis 500) : la signature de Santé les regroupe,
    // mais ce sont deux causes, donc deux lignes.
    mode = "http401";
    await tick();
    await tick();
    mode = "http500";
    await tick();
    const http = countErrors(log()).filter((e) => /HTTP status/.test(e.text));
    assert.equal(http.length, 1, "même signature Santé pour 401 et 500");
    assert.equal(http[0].count, 2, "le 500 qui suit le 401 est signalé, le 401 répété ne l'est qu'une fois");
    assert.ok(lines.some((l) => /HTTP status 500/.test(l)), "la nouvelle cause est écrite telle quelle");
    mode = "network";
    await tick();
    assert.equal(countErrors(log()).find((e) => /error sending request/.test(e.text))!.count, 2, "la panne réseau qui revient est de nouveau signalée");

    // Retour du réseau : le quota est relu et publié, la fin de la série est notée (sans compter comme erreur).
    mode = "ok";
    await tick();
    assert.equal(engine.lastQuota()!.windows[0].usedPercent, 45);
    assert.equal(seen.at(-1)!.windows[0].usedPercent, 45);
    assert.ok(lines.some((l) => /quota Codex relu de nouveau.*15 relectures/.test(l)), "le nombre de relectures manquées est gardé");
    assert.equal(countErrors(log()).length, 3, "la ligne de retour n'est pas une erreur");

    // Une nouvelle panne, plus tard : de nouveau visible dans Santé.
    mode = "network";
    await tick();
    assert.equal(countErrors(log()).find((e) => /error sending request/.test(e.text))!.count, 3, "chaque série de pannes compte une fois");
  } finally {
    Object.assign(console, original);
  }
});

test("équipe : remise à zéro passée mais relecture impossible → lancée, avec un avertissement", async () => {
  const { hub, calls, conversation } = hubWith(exhaustedSince(60_000), async () => {
    throw new Error("Codex injoignable");
  });
  await hub.enqueue(OWNER_CHAT, "Prépare mes relances", TEAM_LABEL, "web");
  assert.deepEqual(calls, ["chercheur", "redacteur:1", "relecteur:1"]);
  assert.ok(conversation.recent(OWNER_CHAT).some((m) => /remise à zéro est passée et je n'ai pas pu le relire/.test(m.text)));
});

test("équipe : quota sous la limite et à jour → pas de relecture inutile", async () => {
  let reads = 0;
  const { hub } = hubWith(quotaAt(40), async () => {
    reads++;
    return quotaAt(40);
  });
  await hub.enqueue(OWNER_CHAT, "x", TEAM_LABEL, "web");
  assert.equal(reads, 0);
});
