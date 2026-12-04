import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../src/memory/store.ts";
import { claudeSandbox } from "../src/engines/sandbox.ts";
import { createPolicy, forbiddenGit, isGitCommand } from "../src/policy/permissions.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

test("git et gh : reconnus même enchaînés, le reste non", () => {
  assert.equal(isGitCommand("git status"), true);
  assert.equal(isGitCommand("git add -A && git commit -m 'x' && git push -u origin clark/x"), true);
  assert.equal(isGitCommand("gh pr create --fill"), true);
  assert.equal(isGitCommand("GIT_AUTHOR_NAME=x git commit -m y"), true);
  assert.equal(isGitCommand("npm test && git push"), false, "un npm dans la chaîne reste dans le bac à sable");
  assert.equal(isGitCommand("ls"), false);
});

test("garde-fou git : pas de push forcé ni sur la branche principale ; la branche de la tâche passe", () => {
  assert.equal(forbiddenGit("git push -u origin clark/fix-menu"), null);
  assert.equal(forbiddenGit("git push"), null);
  assert.match(forbiddenGit("git push origin +clark/x")!, /Pas de push forcé/);
  assert.match(forbiddenGit("git push origin main")!, /Pas de push sur main/);
  assert.match(forbiddenGit("git push origin HEAD:main")!, /Pas de push sur main/);
  assert.match(forbiddenGit("git push origin clark/x:refs/heads/develop", "develop")!, /Pas de push sur develop/);
  assert.equal(forbiddenGit("git commit -m 'push sur main plus tard'"), null);
});

test("tâche de code : git passe par l'accord, le reste du shell non ; un push sur main est refusé sans demander", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const taskId = journal.create(2001, "dev:1", "x");
  const asked: string[] = [];
  const policy = createPolicy({ store, journal, taskId, roots: ["/w"], approve: async (r) => (asked.push(r.summary), true), autoBash: true, baseBranch: "main" });
  const run = (command: string, id: string) => policy("Bash", { command }, { toolUseID: id, signal: new AbortController().signal } as any);
  assert.equal((await run("npm test", "a"))?.behavior, "allow");
  assert.equal((await run("git push -u origin clark/x", "b"))?.behavior, "allow");
  assert.equal((await run("git push origin main", "c"))?.behavior, "deny");
  assert.deepEqual(asked, ["Commande shell :\ngit push -u origin clark/x"], "seul le git permis a demandé l'accord");
  assert.deepEqual(claudeSandbox([], { git: true })?.excludedCommands, ["git:*", "gh:*"]);
  assert.equal(claudeSandbox([])?.excludedCommands, undefined, "hors tâche de code, rien ne sort du bac à sable");
});
