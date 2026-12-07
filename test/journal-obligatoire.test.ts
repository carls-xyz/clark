// Journal obligatoire (idée reprise d'Unharnessed : chaque action est journalisée, sinon elle n'a pas lieu).
// Si le journal ne peut pas écrire l'intention d'une action (ici : base verrouillée par un autre processus),
// toute action qui modifie quelque chose est refusée, avec une raison claire ; les lectures passent.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import type { Transport } from "../src/engines/codex-app-server.ts";
import { createCodexEngine } from "../src/engines/codex.ts";
import { Store } from "../src/memory/store.ts";
import { createPolicy } from "../src/policy/permissions.ts";
import { canWriteJournal, JOURNAL_REFUSAL, journalFailure, noteJournalOk } from "../src/tasks/journal-health.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const fileDb = () => join(mkdtempSync(join(tmpdir(), "clark-journal-")), "clark.db");

/** Un autre processus qui tient la base en écriture : SQLITE_BUSY pour Clark. */
function lock(path: string) {
  const other = new DatabaseSync(path);
  other.exec("BEGIN IMMEDIATE");
  return () => {
    other.exec("ROLLBACK");
    other.close();
  };
}

test("moteur Claude : base verrouillée → toute écriture refusée sans rien demander, les lectures passent", async () => {
  noteJournalOk();
  const path = fileDb();
  const store = new Store(path);
  const journal = new TaskJournal(store.db);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  let asked = 0;
  const policy = createPolicy({ store, journal, taskId: id, roots: ["/ws"], approve: async () => (asked++, true) });
  const ctx = (n: string) => ({ signal: new AbortController().signal, toolUseID: n }) as Parameters<typeof policy>[2];

  const unlock = lock(path);
  try {
    for (const [i, [tool, input]] of (
      [
        ["Write", { file_path: "/ws/a.md", content: "x" }], // dans son dossier : passerait sans bouton
        ["Bash", { command: "touch b" }], // demanderait l'accord
        ["mcp__memory__propose_memory", { content: "x" }],
        ["mcp__memory__send_mail", { to: "a@b.c" }],
      ] as const
    ).entries()) {
      const d = await policy(tool, input as Record<string, unknown>, ctx(`w${i}`));
      assert.equal(d?.behavior, "deny", tool);
      assert.equal((d as any)?.message, JOURNAL_REFUSAL, tool);
    }
    assert.equal(asked, 0, "sans journal, une écriture n'est même pas proposée à Camille");
    // Lire ne change rien : ça passe, même sans trace.
    assert.equal((await policy("Read", { file_path: "/ws/a.md" }, ctx("r1")))?.behavior, "allow");
    assert.equal((await policy("mcp__memory__recall", { query: "x" }, ctx("r2")))?.behavior, "allow");
    const f = journalFailure();
    assert.ok(f, "la panne est notée pour la page Santé");
    assert.match(f.error, /locked|busy/i);
    assert.equal(f.refused, 4);
  } finally {
    unlock();
  }

  // La base revient : l'écriture passe de nouveau, et la panne est levée.
  assert.equal((await policy("Write", { file_path: "/ws/a.md", content: "x" }, ctx("w-ok")))?.behavior, "allow");
  assert.equal(journalFailure(), null);
  assert.equal(journal.steps(id).find((s) => s.tool_use_id === "w-ok")?.status, "running");
});

test("moteur Claude : le journal tombe pendant que Camille décide → l'écriture validée est quand même refusée", async () => {
  noteJournalOk();
  const path = fileDb();
  const store = new Store(path);
  const journal = new TaskJournal(store.db);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  let unlock = () => {};
  const policy = createPolicy({
    store,
    journal,
    taskId: id,
    roots: ["/ws"],
    approve: async () => {
      unlock = lock(path);
      return true;
    },
  });
  const d = await policy("Bash", { command: "touch b" }, { signal: new AbortController().signal, toolUseID: "b1" } as Parameters<typeof policy>[2]);
  unlock();
  assert.equal(d?.behavior, "deny");
  assert.equal((d as any)?.message, JOURNAL_REFUSAL);
  noteJournalOk();
});

test("hors panne : rien ne change (écriture dans son dossier sans bouton, shell avec accord, étapes journalisées)", async () => {
  noteJournalOk();
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  let asked = 0;
  const policy = createPolicy({ store, journal, taskId: id, roots: ["/ws"], approve: async () => (asked++, true) });
  const ctx = (n: string) => ({ signal: new AbortController().signal, toolUseID: n }) as Parameters<typeof policy>[2];
  assert.equal((await policy("Write", { file_path: "/ws/a.md", content: "x" }, ctx("a")))?.behavior, "allow");
  assert.equal((await policy("Bash", { command: "touch b" }, ctx("b")))?.behavior, "allow");
  assert.equal(asked, 1);
  assert.deepEqual(journal.steps(id).map((s) => s.status), ["running", "running"]);
  assert.equal(journalFailure(), null);
});

test("serveur de mémoire de Codex : sonde du journal avant un outil à effet", () => {
  noteJournalOk();
  const path = fileDb();
  const store = new Store(path);
  const journal = new TaskJournal(store.db);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  assert.equal(canWriteJournal(store.db, id), true);
  const before = journal.get(id)!.updated_at;
  const unlock = lock(path);
  try {
    assert.equal(canWriteJournal(store.db, id), false);
    assert.ok(journalFailure());
  } finally {
    unlock();
  }
  assert.equal(canWriteJournal(store.db, id), true);
  assert.equal(journal.get(id)!.updated_at, before, "la sonde ne change rien à la tâche");
  noteJournalOk();
});

// ── Moteur Codex : même règle, et la raison glissée dans le tour ─────────────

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
const T = "thread-1";

test("moteur Codex : base verrouillée → l'outil de mémoire à effet est décliné, la lecture passe, la raison est dite à l'agent", async () => {
  noteJournalOk();
  const path = fileDb();
  const store = new Store(path);
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const sent: any[] = [];
  let toClark: (line: string) => void = () => {};
  let unlock = () => {};
  const calls = [
    { tool: "recall", args: { query: "x" } },
    { tool: "propose_memory", args: { content: "x" } },
  ];
  const ask = (send: (m: unknown) => void, n: number) => {
    const c = calls[n];
    send({ method: "item/started", params: { threadId: T, turnId: "turn-1", item: { type: "mcpToolCall", id: `call-${n}`, server: "memory", tool: c.tool, arguments: c.args, status: "inProgress" } } });
    send({
      id: 100 + n,
      method: "mcpServer/elicitation/request",
      params: { threadId: T, turnId: "turn-1", serverName: "memory", mode: "form", _meta: { codex_approval_kind: "mcp_tool_call", tool_name: c.tool, tool_params: c.args }, message: "?", requestedSchema: { type: "object", properties: {} } },
    });
  };
  const transport: Transport = {
    write(line) {
      const msg = JSON.parse(line);
      sent.push(msg);
      const reply = (result: unknown) => toClark(JSON.stringify({ id: msg.id, result }));
      const send = (m: unknown) => toClark(JSON.stringify(m));
      queueMicrotask(() => {
        switch (msg.method) {
          case "initialize":
            return reply({ userAgent: "fake" });
          case "account/read":
            return reply({ account: { type: "chatgpt" } });
          case "thread/start":
            return reply({ thread: { id: T } });
          case "turn/steer":
            return reply({});
          case "turn/start":
            reply({ turn: { id: "turn-1", status: "inProgress" } });
            unlock = lock(path); // un autre processus prend la base pendant le tour
            return ask(send, 0);
        }
        if (typeof msg.id === "number" && msg.id >= 100 && msg.result) {
          const n = msg.id - 100;
          if (n + 1 < calls.length) return ask(send, n + 1);
          unlock();
          send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "Fini.", phase: "final_answer" } } });
          send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
        }
      });
    },
    onLine: (fn) => (toClark = fn),
    onExit: () => {},
    close: () => {},
  };
  const hub = createHub({ config, store, journal, conversation }, { execute: createCodexEngine({ transport: () => transport }).execute });
  void hub.enqueue(OWNER_CHAT, "Retiens ça", "chat", "web");
  for (let i = 0; i < 400 && !conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."); i++) await new Promise((r) => setTimeout(r, 5));

  const answer = (n: number) => sent.find((m) => m.id === 100 + n && m.result)?.result?.action;
  assert.equal(answer(0), "accept", "une lecture passe sans journal");
  assert.equal(answer(1), "decline", "une écriture est déclinée sans journal");
  const steer = sent.find((m) => m.method === "turn/steer");
  assert.ok(steer, "Codex ne voit qu'un refus : la raison lui est glissée dans le tour");
  assert.match(steer.params.input[0].text, /journal de Clark ne peut pas écrire/);
  assert.equal(sent.filter((m) => m.method === "turn/steer").length, 1);
  noteJournalOk();
});

test("santé : journal en panne → point urgent (alerte), levé quand la base est de nouveau libre", async () => {
  const { healthReport } = await import("../src/core/health.ts");
  const { noteJournalFailure } = await import("../src/tasks/journal-health.ts");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const hub = createHub({ config, store, journal, conversation }, { execute: (async () => ({ text: "", costUsd: 0, status: "done" })) as any });
  const root = mkdtempSync(join(tmpdir(), "clark-health-journal-"));
  const src = { root, logFile: join(root, "absent.log"), backupDir: root, git: () => null, freeBytes: () => 50e9 };
  noteJournalOk();
  noteJournalFailure(new Error("database is locked"));
  const now = new Date();
  const p = healthReport(hub, { ...src, now }).problems.find((x) => x.id === "journal");
  assert.ok(p);
  assert.equal(p.alert, "urgent");
  assert.match(p.text, /database is locked/);
  // Trois minutes sans nouvelle étape : la santé vérifie que la base est libre, et lève le point.
  const later = new Date(now.getTime() + 3 * 60_000);
  assert.equal(healthReport(hub, { ...src, now: later }).problems.find((x) => x.id === "journal"), undefined);
  assert.equal(journalFailure(), null);
});
