import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationActivity, devActivity, stepOutput } from "../src/core/activity.ts";
import { Conversation, OWNER_CHAT } from "../src/core/conversation.ts";
import { devChat } from "../src/dev/store.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

test("activité d'une tâche dev : un tour par exécution, ses étapes, et le message qui l'a lancé", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const first = journal.create(devChat(7), "dev:7", "consigne");
  journal.setEngine(first, "claude");
  journal.announceStep({ taskId: first, toolUseId: "a", tool: "Bash", input: { command: "npm test" }, tier: "auto" });
  journal.completeStep("a", "✔ 12 tests\n", false);
  journal.announceStep({ taskId: first, toolUseId: "b", tool: "Edit", input: { file_path: "/w/style.css" }, tier: "auto" });
  journal.finish(first, "done", "Fait.", 0);
  const later = new Date(Date.now() + 5000).toISOString();
  store.db.prepare("UPDATE tasks SET created_at = datetime('now', '+10 seconds') WHERE id = ?").run(journal.create(devChat(7), "devq:7", "question"));
  const rounds = devActivity(store.db, 7, [{ who: "toi", text: "Pourquoi ce choix ?", at: later }]);
  assert.deepEqual(rounds.map((r) => [r.what, r.engine, r.trigger]), [["travail", "claude", null], ["question", null, "Pourquoi ce choix ?"]]);
  assert.deepEqual(rounds[0].steps.map((s) => [s.kind, s.status, s.output]), [["commande", "done", true], ["fichier", "running", false]]);
  assert.equal(stepOutput(store.db, rounds[0].steps[0].id)?.output, "✔ 12 tests\n");
  assert.equal(stepOutput(store.db, 9999), null);
  assert.deepEqual(devActivity(store.db, 8), [], "une autre tâche : rien");
});

test("activité d'une conversation : les tours de Clark, puis les agents à qui il a confié une mission", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const id = conversation.current(OWNER_CHAT);
  const turn = journal.create(OWNER_CHAT, "chat", "Fais le point");
  conversation.add({ chatId: OWNER_CHAT, role: "user", text: "Fais le point sur mes candidatures", taskId: turn });
  const child = journal.create(OWNER_CHAT, "chercheur", "mission", turn);
  journal.announceStep({ taskId: child, toolUseId: "w", tool: "WebSearch", input: { query: "studio pixel" }, tier: "auto" });
  const rounds = conversationActivity(store.db, id);
  assert.deepEqual(rounds.map((r) => [r.what, r.agent, r.trigger]), [["conversation", null, "Fais le point sur mes candidatures"], ["mission", "chercheur", null]]);
  assert.equal(rounds[1].steps.length, 1);
});
