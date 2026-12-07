// Plafond mensuel et budget de tours par mission : la limite atteinte, la tâche s'arrête proprement, te
// prévient dans À traiter, et reprend sur ton accord (jamais sur celui de Clark lui-même).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "../src/config.ts";
import { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { delegationsOf } from "../src/core/delegation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { BUDGET_CONTINUE, BUDGET_REFUSAL, BUDGET_TIMEOUT_MS, missionGuard, missionOf, missionUsage, turnBudget } from "../src/core/mission-budget.ts";
import { Settings } from "../src/core/settings.ts";
import { createCodexEngine } from "../src/engines/codex.ts";
import { Store } from "../src/memory/store.ts";
import { createPolicy, selfApproves } from "../src/policy/permissions.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config: Config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null };

function withEnv<T>(vars: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  return run().finally(() => {
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
}

const steps = (journal: TaskJournal, taskId: number, n: number, from = 0) => {
  for (let i = 0; i < n; i++) journal.recordStep({ taskId, toolUseId: `old-${taskId}-${from + i}`, tool: "Read", input: {}, tier: "auto", status: "running" });
};

test("missions : une tâche de code (toutes ses exécutions) ou une délégation ; une conversation n'en est pas une", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const a = journal.create(2001, "dev:7", "x");
  const b = journal.create(2001, "dev:7", "relance");
  steps(journal, a, 2);
  steps(journal, b, 3);
  const m = missionOf(store.db, b)!;
  assert.equal(m.key, "dev:7");
  assert.deepEqual(missionUsage(store.db, m, 10), { used: 5, limit: 10 }, "relances comprises");
  const parent = journal.create(OWNER_CHAT, "chat", "x");
  const del = delegationsOf(store.db);
  const d = del.add?.(parent, "chercheur", "cherche") ?? (store.db.prepare("INSERT INTO delegations (task_id, role, mission) VALUES (?, 'chercheur', 'cherche')").run(parent).lastInsertRowid as number);
  const child = journal.create(OWNER_CHAT, "chercheur", "x", parent);
  store.db.prepare("UPDATE delegations SET child_task_id = ? WHERE id = ?").run(child, Number(d));
  assert.equal(missionOf(store.db, child)?.key, `delegation:${Number(d)}`);
  assert.equal(missionOf(store.db, parent), null);
  assert.equal(turnBudget(""), 500);
  assert.equal(turnBudget("0"), 0);
});

test("moteur Claude : budget atteint → pause, accord demandé (À traiter, 6 h) ; oui : un budget de plus ; non : arrêt propre", async () => {
  await withEnv({ CLARK_MAX_TURNS_PER_MISSION: "3" }, async () => {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const id = journal.create(2001, "dev:1", "x");
    steps(journal, id, 3);
    const asked: { tool: string; summary: string; timeoutMs?: number }[] = [];
    let answer = true;
    const approve = async (r: { tool: string; summary: string; timeoutMs?: number }) => (asked.push(r), answer);
    const policy = createPolicy({ store, journal, taskId: id, roots: ["/ws"], approve, guard: missionGuard(store.db, id, approve) });
    const ctx = (n: string) => ({ signal: new AbortController().signal, toolUseID: n }) as Parameters<typeof policy>[2];
    // Oui : la mission repart, avec 3 tours de plus.
    assert.equal((await policy("Read", { file_path: "/ws/a" }, ctx("r1")))?.behavior, "allow");
    assert.equal(asked.length, 1);
    assert.equal(asked[0].tool, "budget");
    assert.equal(asked[0].timeoutMs, BUDGET_TIMEOUT_MS);
    assert.match(asked[0].summary, /La tâche de code #1 a fait 3 tours \(budget 3/);
    assert.deepEqual(missionUsage(store.db, missionOf(store.db, id)!, 3), { used: 4, limit: 6 });
    assert.equal((await policy("Read", { file_path: "/ws/b" }, ctx("r2")))?.behavior, "allow");
    assert.equal(asked.length, 1, "pas de nouvelle question tant que le budget prolongé n'est pas épuisé");
    // Non : chaque action suivante est refusée avec la consigne de s'arrêter, sans redemander.
    steps(journal, id, 1, 100);
    answer = false;
    const d = await policy("Bash", { command: "npm test" }, ctx("b1"));
    assert.equal(d?.behavior, "deny");
    assert.equal((d as any).message, BUDGET_REFUSAL);
    assert.equal((await policy("Read", { file_path: "/ws/c" }, ctx("r3")))?.behavior, "deny");
    assert.equal(asked.length, 2);
  });
});

test("hors mission, ou budget coupé (0) : rien ne change", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const chat = journal.create(OWNER_CHAT, "chat", "x");
  await withEnv({ CLARK_MAX_TURNS_PER_MISSION: "1" }, async () => assert.equal(missionGuard(store.db, chat, async () => true), null));
  const dev = journal.create(2001, "dev:2", "x");
  await withEnv({ CLARK_MAX_TURNS_PER_MISSION: "0" }, async () => assert.equal(missionGuard(store.db, dev, async () => true), null));
});

test("prolonger un budget : toujours ta décision, même avec Accords sur « tout seul »", () => {
  assert.equal(selfApproves("tout", "budget", "Budget de tours atteint"), false);
  assert.equal(selfApproves("sauf", "budget", "Plafond du mois atteint"), false);
});

test("À traiter : la pause de budget est une demande d'accord qui attend 6 h, pas 10 minutes", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const hub = createHub({ config, store, journal, conversation }, { execute: (async () => ({ text: "", costUsd: 0, status: "done" })) as any });
  const id = journal.create(OWNER_CHAT, "chat", "x");
  const pending = hub.approveTask(id, { tool: "budget", summary: "Budget de tours atteint :\n…", timeoutMs: BUDGET_TIMEOUT_MS });
  const [a] = hub.approvals();
  assert.equal(a.expiresAt - a.createdAt, BUDGET_TIMEOUT_MS);
  assert.ok(hub.resolveApproval(a.id, true));
  assert.equal(await pending, true);
});

// ── Plafond du mois (moteur Claude avec une clé API) ─────────────────────

const fakeQuery = (ran: { n: number; budget?: number }) =>
  ((params: Parameters<typeof query>[0]) =>
    (async function* () {
      ran.n++;
      ran.budget = params.options?.maxBudgetUsd;
      yield { type: "result", subtype: "success", is_error: false, result: "fait", total_cost_usd: 0.2, session_id: "s" } as any;
    })()) as typeof query;

test("plafond du mois atteint : la tâche attend ton accord ; non → rien lancé ; oui → elle part, dans sa limite par tâche", async () => {
  await withEnv({ CLARK_MAX_USD_PER_MONTH: "2" }, async () => {
    for (const yes of [false, true]) {
      const store = new Store(":memory:");
      const journal = new TaskJournal(store.db);
      store.addSpend(2.5, "chat"); // ce mois (et aujourd'hui : 2,5 $ sur 5 $ par jour, le jour n'est pas atteint)
      const id = journal.create(OWNER_CHAT, "chat", "x");
      const asked: { tool: string; summary: string }[] = [];
      const ran = { n: 0 } as { n: number; budget?: number };
      const r = await executeTask({ config, store, journal, query: fakeQuery(ran) }, id, { prompt: "x", resume: undefined, mode: "new", approve: async (q) => (asked.push(q), yes) });
      assert.equal(asked.length, 1);
      assert.equal(asked[0].tool, "budget");
      assert.match(asked[0].summary, /2\.50 \$ dépensés ce mois \(plafond 2 \$/);
      if (yes) {
        assert.equal(r.status, "done");
        assert.equal(ran.n, 1);
        assert.equal(ran.budget, 1, "accordée dans sa limite par tâche");
      } else {
        assert.equal(r.status, "failed");
        assert.match(r.text, /Plafond du mois atteint \(2 \$\) : je n'ai rien lancé/);
        assert.equal(ran.n, 0);
      }
    }
  });
});

test("sous le plafond du mois : rien n'est demandé, et le reste du mois borne la dépense de la tâche", async () => {
  await withEnv({ CLARK_MAX_USD_PER_MONTH: "3" }, async () => {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    store.addSpend(2.6, "chat");
    const id = journal.create(OWNER_CHAT, "chat", "x");
    const ran = { n: 0 } as { n: number; budget?: number };
    await executeTask({ config, store, journal, query: fakeQuery(ran) }, id, { prompt: "x", resume: undefined, mode: "new", approve: async () => assert.fail("rien à demander") });
    assert.ok(Math.abs((ran.budget ?? 0) - 0.4) < 1e-9);
  });
});

test("réglages : « Dépense par mois » à côté de jour et tâche, « Tours par mission » dans Moteurs", () => {
  const view = new Settings(new Store(":memory:").db).view();
  const depense = view.filter((x) => x.section === "Dépense").map((x) => x.key);
  assert.deepEqual(depense, ["usdDay", "usdMonth", "usdTask"]);
  assert.equal(view.find((x) => x.key === "turnsMission")?.section, "Moteurs");
});

// ── Moteur Codex : le tour est interrompu, ton accord relance le fil ─────────

test("moteur Codex : budget atteint → tour interrompu, accord demandé ; oui → le fil reprend où il en était", async () => {
  await withEnv({ CLARK_MAX_TURNS_PER_MISSION: "2" }, async () => {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const conversation = new Conversation(store.db);
    const sent: any[] = [];
    let toClark: (line: string) => void = () => {};
    const T = "thread-1";
    let turns = 0;
    const cmd = (n: number, status: string) => ({ type: "commandExecution", id: `exec-${n}`, command: `/bin/zsh -lc 'echo ${n}'`, cwd: "/ws", status, commandActions: [{ type: "unknown" }], aggregatedOutput: "", exitCode: 0 });
    const transport = {
      write(line: string) {
        const msg = JSON.parse(line);
        sent.push(msg);
        const reply = (result: unknown) => toClark(JSON.stringify({ id: msg.id, result }));
        const send = (m: unknown) => toClark(JSON.stringify(m));
        queueMicrotask(() => {
          if (msg.method === "initialize") return reply({ userAgent: "fake" });
          if (msg.method === "account/read") return reply({ account: { type: "chatgpt" } });
          if (msg.method === "thread/start") return reply({ thread: { id: T } });
          if (msg.method === "turn/interrupt") {
            reply({});
            return send({ method: "turn/completed", params: { threadId: T, turn: { id: `turn-${turns}`, status: "interrupted", error: null } } });
          }
          if (msg.method === "turn/start") {
            turns++;
            reply({ turn: { id: `turn-${turns}`, status: "inProgress" } });
            if (turns === 1) {
              // Trois commandes dans le bac à sable (sans demande d'accord) : la troisième dépasse le budget de 2.
              for (const n of [1, 2, 3]) {
                send({ method: "item/started", params: { threadId: T, turnId: "turn-1", item: cmd(n, "inProgress") } });
                send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: cmd(n, "completed") } });
              }
              return;
            }
            send({ method: "item/completed", params: { threadId: T, turnId: `turn-${turns}`, item: { type: "agentMessage", id: "m2", text: "Terminé après la pause.", phase: "final_answer" } } });
            return send({ method: "turn/completed", params: { threadId: T, turn: { id: `turn-${turns}`, status: "completed", error: null } } });
          }
        });
      },
      onLine: (fn: (line: string) => void) => (toClark = fn),
      onExit: () => {},
      close: () => {},
    };
    const hub = createHub({ config: { ...config, engine: "codex", hasApiKey: false }, store, journal, conversation }, { execute: createCodexEngine({ transport: () => transport }).execute });
    // Une délégation : sa tâche d'agent est la mission.
    const parent = journal.create(OWNER_CHAT, "chat", "x");
    const child = journal.create(OWNER_CHAT, "chercheur", "cherche", parent);
    delegationsOf(store.db);
    store.db.prepare("INSERT INTO delegations (task_id, role, mission, child_task_id) VALUES (?, 'chercheur', 'cherche', ?)").run(parent, child);
    const run = createCodexEngine({ transport: () => transport }).execute(hub.deps, child, { prompt: "cherche", resume: undefined, mode: "new", approve: (r) => hub.approveTask(child, r) });
    for (let i = 0; i < 400 && hub.approvals().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(sent.some((m) => m.method === "turn/interrupt"), "le tour est interrompu au dépassement");
    const [a] = hub.approvals();
    assert.equal(a.tool, "budget");
    assert.match(a.summary, /La mission confiée à chercheur a fait \d+ tours \(budget 2/);
    assert.ok(hub.resolveApproval(a.id, true));
    const r = await run;
    assert.equal(r.status, "done");
    assert.equal(r.text, "Terminé après la pause.");
    const restart = sent.filter((m) => m.method === "turn/start")[1];
    assert.equal(restart?.params.input[0].text, BUDGET_CONTINUE);
  });
});
