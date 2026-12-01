import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { changeOf, isoUtc, lastChangeAt } from "../src/dev/store.ts";
import { snapshot } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// « À traiter » trie les tâches de code sur leur dernière transition qui compte (changedAt) :
// un changement d'état, le début ou la fin des tests. Ni un log ni un rafraîchissement.

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
const root = mkdtempSync(join(tmpdir(), "clark-dev-changes-"));
after(() => {
  mock.timers.reset();
  rmSync(root, { recursive: true, force: true });
});
// La vue lit aussi les skills du dossier personnel : un dossier vide, pour ne dépendre que de ce test.
process.env.CLARK_CLAUDE_SKILLS_DIR = join(root, "skills");
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T12:00:00Z").getTime() });

function setup(path = ":memory:") {
  const store = new Store(path);
  const hub = createHub({ config, store, journal: new TaskJournal(store.db), conversation: new Conversation(store.db) });
  const projectId = addProject(store);
  return { store, hub, projectId };
}

function addProject(store: Store): number {
  const r = store.db.prepare("INSERT OR IGNORE INTO projects (name, path, base_branch) VALUES ('demo', '/tmp/demo', 'main')").run();
  return Number(r.lastInsertRowid) || (store.db.prepare("SELECT id FROM projects WHERE name = 'demo'").get() as { id: number }).id;
}

/** Une tâche à l'état donné, créée à la date SQLite donnée (UTC), sans transition connue. */
function task(store: Store, projectId: number, title: string, status: "working" | "review", createdAt: string): number {
  const id = store.dev.create({ projectId, title, instruction: "x", engine: "claude", branch: `b-${title}`, worktree: `/tmp/w-${title}`, status });
  store.db.prepare("UPDATE dev_tasks SET created_at = ?, changed_at = NULL, change_kind = NULL WHERE id = ?").run(createdAt, id);
  return id;
}

const order = (hub: ReturnType<typeof setup>["hub"]) =>
  snapshot(hub)
    .dev.tasks.slice()
    .sort((a: any, b: any) => String(b.changedAt).localeCompare(String(a.changedAt)) || b.id - a.id)
    .map((t: any) => t.title);

test("une tâche du matin dont les tests démarrent passe devant une tâche plus récente inchangée", () => {
  const { store, hub, projectId } = setup();
  const morning = task(store, projectId, "matin", "review", "2026-12-01 07:00:00");
  task(store, projectId, "midi", "review", "2026-12-01 11:00:00");
  assert.deepEqual(order(hub), ["midi", "matin"], "avant : l'ordre de création");
  store.dev.update(morning, { tests: JSON.stringify({ running: true, at: Date.now() }) });
  const view = snapshot(hub).dev.tasks.find((t: any) => t.id === morning)!;
  assert.equal(view.change, "tests_started");
  assert.deepEqual(order(hub), ["matin", "midi"], "après : la tâche qui a bougé remonte");
  // Fin des tests : une transition aussi, avec son résultat.
  store.dev.update(morning, { tests: JSON.stringify({ running: false, ok: false, at: Date.now() }) });
  assert.equal(store.dev.get(morning)!.change_kind, "tests_failed");
});

test("un log, un diff ou le même état réécrit ne changent ni la date ni l'ordre", () => {
  const { store, hub, projectId } = setup();
  const a = task(store, projectId, "a", "working", "2026-12-01 07:00:00");
  task(store, projectId, "b", "review", "2026-12-01 09:00:00");
  store.dev.update(a, { status: "review" });
  const before = store.dev.get(a)!;
  assert.equal(before.change_kind, "review");
  const first = order(hub);
  assert.deepEqual(first, ["a", "b"]);
  store.db.prepare("UPDATE dev_tasks SET changed_at = '2026-12-01T10:00:00.000Z' WHERE id = ?").run(a);
  store.dev.update(a, { setup_log: JSON.stringify({ ok: true }) });
  store.dev.update(a, { diff_stat: JSON.stringify({ files: [], added: 1, removed: 0 }), pending_turn: null, summary: "log" });
  store.dev.update(a, { status: "review" });
  assert.equal(store.dev.transition(a, ["review"], "review"), true);
  const t = store.dev.get(a)!;
  assert.equal(t.changed_at, "2026-12-01T10:00:00.000Z", "date intacte");
  assert.equal(t.change_kind, "review");
  assert.deepEqual(order(hub), first, "rafraîchir donne le même ordre");
});

test("tests effacés, transition refusée : rien ne bouge ; un relancement après coupure compte", () => {
  const { store, projectId } = setup();
  const a = task(store, projectId, "a", "review", "2026-12-01 07:00:00");
  store.dev.update(a, { tests: null });
  assert.equal(store.dev.get(a)!.changed_at, null);
  assert.equal(store.dev.transition(a, ["failed"], "working"), false);
  assert.equal(store.dev.get(a)!.changed_at, null, "refusée : pas de date");
  // Tests coupés par un redémarrage : « en cours » reste dans la base. Le lancement suivant compte.
  store.db.prepare("UPDATE dev_tasks SET tests = ? WHERE id = ?").run(JSON.stringify({ running: true, at: 1 }), a);
  store.dev.update(a, { tests: JSON.stringify({ running: true, at: 2 }) });
  assert.equal(store.dev.get(a)!.change_kind, "tests_started");
  assert.equal(store.dev.transition(a, ["review"], "accepted"), true);
  assert.equal(store.dev.get(a)!.change_kind, "accepted");
});

test("une tâche ancienne, sans transition connue, se classe à sa date de création", () => {
  const { store, hub, projectId } = setup();
  const old = task(store, projectId, "ancienne", "review", "2026-11-20 08:30:00");
  const view = snapshot(hub).dev.tasks.find((t: any) => t.id === old)!;
  assert.equal(view.changedAt, "2026-11-20T08:30:00.000Z");
  assert.equal(view.change, null, "on ne devine pas une transition");
  assert.equal(lastChangeAt({ changed_at: null, created_at: "2026-11-20 08:30:00" }), "2026-11-20T08:30:00.000Z");
  assert.equal(isoUtc("2026-12-01T10:00:00.000Z"), "2026-12-01T10:00:00.000Z");
});

test("l'ordre reste le même après réouverture de la base (redémarrage)", () => {
  const path = join(root, "clark.db");
  const one = setup(path);
  const morning = task(one.store, one.projectId, "matin", "review", "2026-12-01 07:00:00");
  task(one.store, one.projectId, "midi", "review", "2026-12-01 11:00:00");
  one.store.dev.update(morning, { tests: JSON.stringify({ running: true, at: Date.now() }) });
  const before = order(one.hub);
  one.store.db.close();
  const two = setup(path);
  assert.deepEqual(order(two.hub), before);
  assert.deepEqual(before, ["matin", "midi"]);
  two.store.db.close();
});

test("l'instantané garde les changements récents au-delà des limites de la vue Dev", () => {
  const { store, hub, projectId } = setup();
  const morning = task(store, projectId, "matin", "working", "2026-12-01 07:00:00");
  const group = () => store.dev.createGroup({ projectId, title: "groupe", instruction: "x", engine: "claude", planWorktree: "/tmp/group" });
  const oldGroup = group();
  const child = task(store, projectId, "sous-tâche", "working", "2026-12-01 07:00:00");
  store.dev.setGroup(child, oldGroup);
  for (let i = 0; i < 30; i++) task(store, projectId, `nouvelle-${i}`, "working", "2026-12-01 11:00:00");
  for (let i = 0; i < 20; i++) group();

  const before = snapshot(hub).dev;
  assert.ok(!before.tasks.some((t) => t.id === morning));
  assert.ok(!before.groups.some((g) => g.id === oldGroup));
  for (const id of [morning, child]) store.dev.update(id, { tests: JSON.stringify({ running: true, at: Date.now() }) });
  const after = snapshot(hub).dev;
  assert.equal(after.tasks.find((t) => t.id === morning)?.change, "tests_started");
  assert.equal(after.groups.find((g) => g.id === oldGroup)?.tasks.find((t) => t.id === child)?.change, "tests_started");
  assert.equal(after.tasks.length, 31);
  assert.equal(after.groups.length, 21);
  store.db.close();
});

test("changeOf : un nouvel état l'emporte sur la fin des tests", () => {
  const running = JSON.stringify({ running: true, at: 1 });
  assert.equal(changeOf({ status: "working", tests: running }, { status: "review", tests: JSON.stringify({ running: false, ok: false }) }), "review");
  assert.equal(changeOf({ status: "review", tests: running }, { tests: JSON.stringify({ running: false, ok: true }) }), "tests_ok");
  assert.equal(changeOf({ status: "review", tests: running }, { tests: running }), null, "mêmes tests réécrits");
  assert.equal(changeOf({ status: "review", tests: null }, { status: "review" }), null);
});
