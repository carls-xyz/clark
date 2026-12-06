import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { appScript, snapshot } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

test("À traiter : la transition remonte, le journal et le rafraîchissement gardent l'ordre", (ctx) => {
  const now = new Date("2026-12-01T12:00:00Z");
  ctx.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  const skillsDir = process.env.CLARK_CLAUDE_SKILLS_DIR;
  process.env.CLARK_CLAUDE_SKILLS_DIR = join(import.meta.dirname, "fixtures", "no-claude-skills");
  ctx.after(() => {
    if (skillsDir === undefined) delete process.env.CLARK_CLAUDE_SKILLS_DIR;
    else process.env.CLARK_CLAUDE_SKILLS_DIR = skillsDir;
  });
  const store = new Store(":memory:");
  ctx.after(() => store.db.close());
  const journal = new TaskJournal(store.db);
  const hub = createHub({ config: { telegram: null, roleEngines: {} } as Config, store, journal, conversation: new Conversation(store.db) });
  const projectId = Number(store.db.prepare("INSERT INTO projects (name, path, base_branch) VALUES ('Démo', '/tmp/demo', 'main')").run().lastInsertRowid);
  const add = (title: string, status: "working" | "review", at: string) => {
    const id = store.dev.create({ projectId, title, instruction: title, status, engine: "claude", branch: title, worktree: "/tmp/demo" });
    store.db.prepare("UPDATE dev_tasks SET created_at = ? WHERE id = ?").run(at, id);
    return id;
  };
  const morning = add("matin", "working", "2026-12-01 07:00:00");
  const newer = add("midi", "review", "2026-12-01 11:00:00");
  const tie = add("autre", "review", "2026-12-01 11:00:00");
  const legacy = add("ancienne", "review", "2026-11-20 11:00:00");

  const script = appScript();
  const inbox = script.slice(script.indexOf('let inboxMode = "waiting"'), script.indexOf("function finishInbox("));
  const count = script.slice(script.indexOf("function waitingCount("), script.indexOf("const DECISION_KINDS"));
  const render = new Function("state", `
    const $ = () => null;
    const statusGlyph = {};
    const matches = () => true;
    const esc = String;
    const sub = (_id, title, _count, body) => title + body;
    const renderApproval = () => "";
    const renderQuestion = () => "";
    const renderMailCard = () => "";
    const renderPost = () => "";
    const renderGoal = () => "";
    const renderProposal = () => "";
    const activityFilter = "";
    const liveRows = () => [];
    const newNotesCount = () => 0;
    const finishInbox = (html) => html;
    ${count}
    ${inbox}
    return { html: renderInbox(), waiting: waitingCount(), label: devChangeLabel };
  `);
  const order = (html: string) => [...html.matchAll(/href="#dev\/(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(order(render(snapshot(hub)).html), [tie, newer, legacy]);

  store.dev.update(morning, { tests: JSON.stringify({ running: true, at: Date.now() }) });
  ctx.mock.timers.tick(2 * 60000);
  const after = render(snapshot(hub));
  // Une tâche qui tourne (même ses tests) n'attend rien de toi : pas dans « À traiter ».
  assert.deepEqual(order(after.html), [tie, newer, legacy]);
  assert.doesNotMatch(after.html, /Tests lancés/);
  // Le verdict de la mission (le même que dans la conversation et la fiche) suit l'état.
  assert.match(after.html, /ancienne<\/span><span class="quiet">Démo · Prête à relire · à vérifier<\/span>/);
  assert.equal(after.waiting, 3);
  assert.equal(after.label({ change: "review", changedAt: "2026-12-01T12:10:00Z" }, Date.now()), "Prête à relire à l'instant");

  const run = journal.create(0, `dev:${morning}`, "Tests");
  journal.recordStep({ taskId: run, toolUseId: "test-log", tool: "log", input: {}, tier: "auto", status: "done" });
  store.dev.update(morning, { setup_log: JSON.stringify({ ok: true }) });
  assert.deepEqual(order(render(snapshot(hub)).html), order(after.html));

  store.dev.update(morning, { status: "review", tests: JSON.stringify({ running: false, ok: false }) });
  assert.match(render(snapshot(hub)).html, /Démo · Prête à relire à l'instant · tests en échec/);
  assert.deepEqual(order(render(snapshot(hub)).html), [morning, tie, newer, legacy], "à relire : elle remonte en tête");
  store.dev.transition(morning, ["review"], "accepted");
  // Acceptée : plus rien à faire, elle sort d'« À traiter » tout de suite (le Journal la garde 24 h).
  assert.deepEqual(order(render(snapshot(hub)).html), [tie, newer, legacy]);
  assert.doesNotMatch(render(snapshot(hub)).html, /Code, dernières 24 h/);
});

test("interface : l'arrêt cible seulement une réponse interruptible du fil affiché", () => {
  const script = appScript();
  const helper = script.slice(script.indexOf("function activeReply()"), script.indexOf('$("#stop-reply").addEventListener'));
  const select = new Function("state", "pastId", "view", `${helper}\nreturn activeReply();`);
  const running = [{ id: 1, conversationId: 7, stoppable: true }, { id: 2, conversationId: 8, stoppable: false }];
  const state = { conversationId: 7, running };
  assert.equal(select(state, null, "chat")?.id, 1);
  assert.equal(select(state, 8, "chat"), undefined);
  assert.equal(select(state, null, "inbox"), undefined);
});

test("interface : la tâche indique si les tests tournent ou si c'est à l'utilisateur de décider", () => {
  const s = appScript();
  const helper = s.slice(s.indexOf("function devProgress("), s.indexOf("function renderDevOpen("));
  const render = new Function("esc", `${helper}\nreturn renderDevProgress;`)(String);
  assert.match(render({ status: "working", tests: { running: true } }), /En cours · Vérification/);
  assert.equal(render({ status: "review", blockedOn: "accord" }), "", "la carte Décision affiche déjà l'accord");
  assert.match(render({ status: "review", tests: { ok: false } }), /Les tests ont échoué/);
  assert.match(render({ status: "working", checkpoint: "Correction en cours" }), /Correction en cours/);
  assert.equal(render({ status: "failed", error: "Quota atteint" }), "", "l'encadré « À trancher » affiche déjà la raison");
  assert.match(render({ status: "failed" }), /Tâche interrompue/, "sans raison : le résumé reste");
  const withState = new Function("esc", "state", `${helper}\nreturn renderDevProgress;`)(String, { dev: { parallel: 3 } });
  assert.match(withState({ status: "working", waiting: true }), /3 en même temps au plus/);
});

test("interface : les zones de src/web/app/ s'assemblent dans l'ordre, en un script valide", () => {
  const files = readdirSync(join(import.meta.dirname, "../src/web/app")).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 10);
  assert.ok(files.every((f) => /^\d{2}-[\w-]+\.js$/.test(f)), "noms NN-zone.js");
  const s = appScript();
  // L'ordre compte : les utilitaires d'abord, la connexion au serveur en dernier.
  assert.ok(s.indexOf("// ── Utilitaires") < s.indexOf("// ── Fil de la conversation"));
  assert.ok(s.trimEnd().length > 0 && s.lastIndexOf("// ── Connexion") > s.lastIndexOf("// ── Clark, la mascotte"));
  const file = join(mkdtempSync(join(tmpdir(), "clark-app-")), "app.mjs");
  writeFileSync(file, s);
  execFileSync(process.execPath, ["--check", file]);
});

test("interface : un titre Markdown collé au texte qui suit reste un titre", () => {
  const s = appScript();
  const start = s.indexOf("const esc = ");
  const md = s.slice(s.indexOf("function md("), s.indexOf("// Confirmations"));
  const run = new Function(`${s.slice(start, s.indexOf(";", s.indexOf("[c])", start)) + 1)}\n${md}\nreturn md;`)() as (src: string) => string;
  assert.equal(run("## Effort\nDeux soirées"), '<p class="h">Effort</p><p>Deux soirées</p>');
  assert.equal(run("Avant\n## Après\nfin"), '<p>Avant</p><p class="h">Après</p><p>fin</p>');
  assert.equal(run("```\n## pas un titre\n```"), "<pre><code>## pas un titre</code></pre>");
});
