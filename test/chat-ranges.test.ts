import assert from "node:assert/strict";
import { test } from "node:test";
import { Conversation } from "../src/core/conversation.ts";
import { goalChat } from "../src/core/goals.ts";
import { IDEAS_CHAT } from "../src/core/ideas.ts";
import { OWNER_CHAT } from "../src/core/hub.ts";
import { devChat, devCritiqueChat, devGroupChat, devReviewChat, moveCritiqueChats } from "../src/dev/store.ts";
import { devPreviewChat } from "../src/dev/preview-check.ts";
import { Store } from "../src/memory/store.ts";
import { automationChat } from "../src/scheduler/automations.ts";
import { HEARTBEAT_CHAT } from "../src/scheduler/heartbeat.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

test("fils à part : aucune conversation n'en partage une autre (numéros 1 à 999)", () => {
  const kinds: [string, (id: number) => number][] = [
    ["objectif", goalChat],
    ["tâche dev", devChat],
    ["plan de groupe", devGroupChat],
    ["relecture", devReviewChat],
    ["critique", devCritiqueChat],
    ["vérification d'aperçu", devPreviewChat],
    ["automatisation", (id) => automationChat({ id, chat_id: null })],
  ];
  const owner = new Map<number, string>([
    [OWNER_CHAT, "ta conversation"],
    [HEARTBEAT_CHAT, "tour de veille"],
    [IDEAS_CHAT, "tour d'idées"],
  ]);
  for (const [name, chat] of kinds)
    for (let id = 1; id < 1000; id++) {
      const c = chat(id);
      assert.ok(!owner.has(c), `${name} #${id} (fil ${c}) tombe sur : ${owner.get(c)}`);
      owner.set(c, `${name} #${id}`);
    }
});

test("anciennes critiques (5 000 000 + id) : déplacées une fois, la session suit sauf si une automatisation a le même numéro", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  new Conversation(store.db);
  const crit = (id: number) => {
    const t = journal.create(5_000_000 + id, `devcrit:${id}`, "critique");
    store.db.prepare("INSERT INTO messages (chat_id, role, text, task_id) VALUES (?, 'clark', 'avis', ?)").run(5_000_000 + id, t);
    store.setSession(5_000_000 + id, `session-${id}`);
    return t;
  };
  const a = crit(3);
  const b = crit(4);
  // L'automatisation n° 3 existe : la session du fil 5 000 003 est ambiguë.
  for (let i = 0; i < 3; i++) store.automations.create({ name: `Auto ${i + 1}`, prompt: "Fais le point", frequency: "daily", time: "09:00" });
  const auto = journal.create(5_000_003, "chat", "Fais le point");

  assert.equal(moveCritiqueChats(store.db), 2);
  assert.equal(journal.get(a)!.chat_id, devCritiqueChat(3));
  assert.equal(journal.get(b)!.chat_id, devCritiqueChat(4));
  assert.equal(journal.get(auto)!.chat_id, 5_000_003, "la tâche de l'automatisation reste à sa place");
  const msgChat = (t: number) => (store.db.prepare("SELECT chat_id FROM messages WHERE task_id = ?").get(t) as { chat_id: number }).chat_id;
  assert.equal(msgChat(a), devCritiqueChat(3));
  assert.equal(store.getSession(5_000_003), null, "session ambiguë : retirée");
  assert.equal(store.getSession(devCritiqueChat(3)), null);
  assert.equal(store.getSession(devCritiqueChat(4)), "session-4", "sans automatisation n° 4 : la session suit");
  assert.equal(moveCritiqueChats(store.db), 0, "déjà fait : rien à refaire");
});

test("anciennes critiques : leurs conversations suivent ; une conversation partagée avec l'automatisation est coupée", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const db = store.db;
  const conv = (chat: number) => Number(db.prepare("INSERT INTO conversations (chat_id, title) VALUES (?, 'fil')").run(chat).lastInsertRowid);
  const msg = (chat: number, c: number, task: number | null) => db.prepare("INSERT INTO messages (chat_id, role, text, task_id, conversation_id) VALUES (?, 'clark', 'x', ?, ?)").run(chat, task, c);
  // Critique n° 4 seule dans sa conversation ; critique n° 3 mêlée à l'automatisation n° 3.
  const c4 = conv(5_000_004);
  db.prepare("INSERT INTO conversation_current (chat_id, conversation_id) VALUES (?, ?)").run(5_000_004, c4);
  msg(5_000_004, c4, journal.create(5_000_004, "devcrit:4", "critique"));
  const c3 = conv(5_000_003);
  msg(5_000_003, c3, journal.create(5_000_003, "devcrit:3", "critique"));
  msg(5_000_003, c3, journal.create(5_000_003, "chat", "Fais le point"));
  for (let i = 0; i < 3; i++) store.automations.create({ name: `Auto ${i + 1}`, prompt: "Fais le point", frequency: "daily", time: "09:00" });

  moveCritiqueChats(db);
  const chatOf = (c: number) => (db.prepare("SELECT chat_id FROM conversations WHERE id = ?").get(c) as { chat_id: number }).chat_id;
  assert.equal(chatOf(c4), devCritiqueChat(4), "seule dans l'ancien fil : la conversation part entière");
  assert.equal((db.prepare("SELECT conversation_id FROM conversation_current WHERE chat_id = ?").get(devCritiqueChat(4)) as { conversation_id: number }).conversation_id, c4);
  assert.equal(db.prepare("SELECT 1 FROM conversation_current WHERE chat_id = ?").get(5_000_004), undefined);
  assert.equal(chatOf(c3), 5_000_003, "partagée : elle reste à l'automatisation");
  const moved = db.prepare("SELECT conversation_id FROM messages WHERE chat_id = ?").get(devCritiqueChat(3)) as { conversation_id: number };
  assert.notEqual(moved.conversation_id, c3);
  assert.equal(chatOf(moved.conversation_id), devCritiqueChat(3), "la critique a sa conversation dans le nouveau fil");
  // Rejouée : plus rien de décalé.
  moveCritiqueChats(db);
  const stale = db.prepare("SELECT COUNT(*) AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.chat_id != c.chat_id").get() as { n: number };
  assert.equal(stale.n, 0);
  void conversation;
});
