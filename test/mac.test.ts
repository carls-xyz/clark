import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { checkPrefs, defaultPrefs, NotifyStore, setNotifyStore } from "../src/core/notify.ts";
import { PreviewService, previewIdleMinutes } from "../src/dev/preview.ts";
import { addProject, startDevTask } from "../src/dev/runner.ts";
import { macAttention } from "../src/gateway/attention.ts";
import { appScript, snapshot, startWeb } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { localParts } from "../src/scheduler/automations.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// Clark sur un Mac de 8 Go : un état plus léger, une veille quand personne ne regarde, l'aperçu arrêté
// quand il ne sert pas, et les notifications de l'app Mac.

const root = mkdtempSync(join(tmpdir(), "clark-mac-"));
process.env.CLARK_DEV_DIR = join(root, "worktrees");
after(() => rmSync(root, { recursive: true, force: true }));

const config = (webPort = 0): Config => ({ telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null });

function setup(t: TestContext, execute?: typeof executeTask) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const hub = createHub({ config: config(), store, journal, conversation }, { execute: execute ?? ((async () => ({ text: "", costUsd: 0, status: "done" })) as typeof executeTask) });
  t.after(() => store.db.isOpen && store.db.close());
  return { store, journal, conversation, hub };
}

const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => ok(port));
    });
  });

const until = async (check: () => boolean, what: string, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), what);
};

const LONG = "sortie ".repeat(500);

function finishedTask(store: Store, status: "accepted" | "review") {
  const projectId = Number(store.db.prepare("INSERT INTO projects (name, path, base_branch) VALUES (?, ?, 'main')").run(`Démo ${status}`, `/tmp/demo-${status}`).lastInsertRowid);
  const id = store.dev.create({ projectId, title: "Titre", instruction: "Refaire l'en-tête", status, engine: "claude", branch: "b", worktree: "/tmp/absent" });
  const at = new Date().toISOString();
  store.dev.update(id, {
    tests: JSON.stringify({ running: false, ok: true, code: 0, output: LONG, steps: [{ label: "Tests", command: "npm test", ok: true, output: LONG }] }),
    review_notes: JSON.stringify([{ round: 1, approve: true, issues: [], text: LONG, reviewer: "codex", at }]),
    thread: JSON.stringify([
      { who: "claude", kind: "note", text: "avant", at },
      { who: "toi", kind: "question", text: "Et sur mobile ?", at },
      { who: "claude", kind: "reponse", text: "C'est prévu.", at },
    ]),
  });
  return id;
}

test("état : une tâche finie n'envoie que l'essentiel, son détail se lit à part ; une tâche à relire reste entière", async (t) => {
  const { store, hub } = setup(t);
  const done = finishedTask(store, "accepted");
  const review = finishedTask(store, "review");
  const view = (id: number) => snapshot(hub).dev.tasks.find((x: any) => x.id === id) as any;

  const light = view(done);
  assert.ok(light.light, "la version du détail");
  assert.equal(light.tests.ok, true, "le verdict des tests reste");
  assert.equal(light.tests.output + light.tests.steps[0].output, "", "pas leurs sorties");
  assert.deepEqual(light.reviewNotes, []);
  assert.deepEqual(light.thread.map((e: any) => e.text), ["Et sur mobile ?", "C'est prévu."], "la carte de mission garde le dernier échange");
  assert.equal(light.instruction, "Refaire l'en-tête", "la recherche de la page Code lit la consigne");
  assert.ok(JSON.stringify(light).length < 4000, "léger");
  const full = view(review);
  assert.equal(full.light, null);
  assert.equal(full.tests.output, LONG);

  const port = await freePort();
  const web = await startWeb(hub, { port });
  t.after(() => web.close());
  const detail = (await (await fetch(`http://localhost:${port}/api/dev/tasks/${done}/detail`)).json()) as any;
  assert.equal(detail.light, light.light);
  assert.equal(detail.fields.tests.steps[0].output, LONG);
  assert.equal(detail.fields.reviewNotes.length, 1);
  assert.equal(detail.fields.thread.length, 3);
  assert.equal((await fetch(`http://localhost:${port}/api/dev/tasks/9999/detail`)).status, 404);

  store.dev.update(done, { thread: JSON.stringify([{ who: "toi", kind: "question", text: "Autre chose", at: new Date().toISOString() }]) });
  assert.notEqual(view(done).light, light.light, "un texte change : l'interface relit le détail");
});

/** Lit un flux d'événements ; `events` se remplit au fil de l'eau. */
async function follow(t: TestContext, url: string) {
  const stop = new AbortController();
  const res = await fetch(url, { signal: stop.signal });
  assert.equal(res.status, 200);
  const events: { event: string; data: any }[] = [];
  void (async () => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of res.body!) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
        const [first, second] = text.slice(0, end).split("\n");
        text = text.slice(end + 2);
        if (first.startsWith("event: ")) events.push({ event: first.slice(7), data: JSON.parse(second.slice(6)) });
      }
    }
  })().catch(() => {});
  t.after(() => stop.abort());
  return { events, stop: () => stop.abort() };
}

test("veille : un onglet caché et l'app Mac ne reçoivent que ce qui t'attend, et seulement quand ça change", async (t) => {
  const { store, hub } = setup(t);
  finishedTask(store, "review");
  const port = await freePort();
  const web = await startWeb(hub, { port });
  t.after(() => web.close());
  const base = `http://localhost:${port}/api/events`;
  const page = await follow(t, base);
  const hidden = await follow(t, `${base}?veille=onglet`);
  await until(() => page.events.length > 0 && hidden.events.length > 0, "premier envoi");
  assert.equal(page.events[0].event, "state");
  assert.equal(page.events[0].data.clark.macApp, false);
  assert.equal(hidden.events[0].event, "veille");
  assert.equal(hidden.events[0].data.dev, undefined, "ni tâches dev, ni idées, ni réglages");

  const app = await follow(t, `${base}?veille=mac`);
  await until(() => page.events.at(-1)!.data.clark.macApp === true, "Réglages voit l'app Mac branchée");
  await until(() => app.events.length === 1, "l'app a son premier relevé");
  assert.deepEqual(app.events[0].data, { waiting: 0, running: 0, notices: [] });

  const seen = page.events.length;
  hub.touch();
  await until(() => page.events.length > seen, "la page visible se redessine à chaque changement");
  assert.equal(hidden.events.length, 1, "rien de neuf : rien d'envoyé");
  assert.equal(app.events.length, 1);

  store.questions.ask({ taskId: 1, agent: "Rédacteur", question: "Ton **formel** ou détendu ?" });
  await until(() => hidden.events.at(-1)!.data.questions.length === 1 && app.events.at(-1)!.data.waiting === 1, "la question arrive");
  const notice = app.events.at(-1)!.data.notices.find((n: any) => n.card);
  assert.equal(notice.title, "Le Rédacteur te pose une question");
  assert.equal(notice.body, "Ton formel ou détendu ?", "sans la mise en forme");

  app.stop();
  await until(() => page.events.at(-1)!.data.clark.macApp === false, "app fermée : plus branchée");
});

test("app Mac : les genres choisis dans Réglages, les heures calmes, et pas de doublon avec la note du fil", async (t) => {
  const { store, journal, conversation, hub } = setup(t);
  const prefs = new NotifyStore(store.db);
  setNotifyStore(prefs);
  t.after(() => setNotifyStore(null));
  const notices = (now = new Date()) => macAttention(hub, () => "tâche", now).notices;

  assert.deepEqual(notices(), []);
  const q = store.questions.ask({ taskId: 1, question: "Quel jour ?" });
  await until(() => conversation.recent(OWNER_CHAT, 5).some((m) => m.kind === "approval"), "la note du fil");
  assert.deepEqual(notices().map((n) => n.id), [`question-${q}`], "la carte, pas la note qui l'annonce");
  conversation.add({ chatId: OWNER_CHAT, role: "clark", text: "C'est **fait**.", kind: "reply" });
  conversation.add({ chatId: OWNER_CHAT, role: "system", text: "Tâche dev #3 prête à relire.", kind: "dev" });
  conversation.add({ chatId: OWNER_CHAT, role: "system", text: "CI verte", kind: "pr" });
  conversation.add({ chatId: OWNER_CHAT, role: "system", text: "Rien de neuf", kind: "quiet" });
  assert.deepEqual(notices().map((n) => n.title), ["Clark te pose une question", "Clark a répondu", "Tâche de code"], "par défaut, ni PR ni notes");
  assert.deepEqual(notices().map((n) => n.body), ["Quel jour ?", "C'est fait.", "Tâche dev #3 prête à relire."]);
  assert.deepEqual(notices(new Date(Date.now() + 11 * 60_000)).map((n) => n.title), ["Clark te pose une question"], "une réponse d'il y a 11 min n'est plus une nouvelle");

  const p = defaultPrefs();
  prefs.set({ ...p, routes: { ...p.routes, reply: { ...p.routes.reply, mac: false } } });
  assert.equal(notices().some((n) => n.title === "Clark a répondu"), false, "coupé dans Réglages");
  prefs.set({ ...p, quiet: { on: true, from: "00:00", to: "23:59", approvals: true, alerts: true } });
  assert.deepEqual(notices(new Date(new Date().setHours(12))).map((n) => n.title), ["Clark te pose une question"], "heures calmes : sauf les accords et questions");

  prefs.set(p);
  const task = journal.create(OWNER_CHAT, "chat", "x");
  void hub.approveTask(task, { tool: "Bash", summary: "Commande shell :\nrm -rf ~/Desktop/*_brouillon*" });
  await until(() => hub.approvals(OWNER_CHAT).length === 1, "l'accord attend");
  assert.equal(notices().find((n) => n.id.startsWith("accord-"))?.body, "Commande shell : rm -rf ~/Desktop/*_brouillon*", "un accord se lit au caractère près");
  hub.resolveApproval(hub.approvals(OWNER_CHAT)[0].id, false);
  assert.equal(notices().some((n) => n.id.startsWith("accord-")), false, "tranché : l'app retire sa notification");

  // Des réglages enregistrés avant l'app Mac gardent leurs choix, et prennent ses valeurs par défaut.
  const old = checkPrefs({ routes: { reply: { telegram: false, imessage: true, browser: true } } }) as any;
  assert.equal(old.prefs.routes.reply.telegram, false);
  assert.equal(old.prefs.routes.reply.mac, true);
});

test("journal : les listes relues à chaque changement passent par un index", (t) => {
  const { store } = setup(t);
  const plan = (sql: string) => (store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(" | ");
  assert.match(plan("SELECT * FROM tasks WHERE status IN ('queued','running') AND parent_id IS NULL ORDER BY id"), /USING INDEX tasks_status/);
  assert.match(plan("SELECT * FROM tasks WHERE label = 'dev:1' ORDER BY id DESC LIMIT 1"), /USING INDEX tasks_label/);
  assert.match(plan("SELECT * FROM tasks WHERE parent_id = 4 ORDER BY id"), /USING INDEX tasks_parent/);
});

test("fuseau : le changer dans Réglages compte tout de suite, malgré le formateur gardé", (t) => {
  const before = process.env.CLARK_TZ;
  t.after(() => void (before === undefined ? delete process.env.CLARK_TZ : (process.env.CLARK_TZ = before)));
  const noon = new Date("2026-12-22T12:00:00Z");
  process.env.CLARK_TZ = "Europe/Paris";
  assert.equal(localParts(noon).hour, 13);
  process.env.CLARK_TZ = "America/New_York";
  assert.equal(localParts(noon).hour, 7);
  process.env.CLARK_TZ = "Pas/Un_Fuseau";
  assert.equal(typeof localParts(noon).hour, "number", "un nom faux retombe sur le fuseau du système");
});

test("aperçu : le serveur de dev s'arrête quand plus personne ne le regarde, et repart quand on rouvre sa page", async (t) => {
  const dir = join(root, "site");
  mkdirSync(dir);
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "t@t");
  sh("config", "user.name", "t");
  writeFileSync(join(dir, "index.html"), "<body>x</body>");
  sh("add", ".");
  sh("commit", "-q", "-m", "x");
  const { store, hub } = setup(t, (async (deps: any, taskId: number, opts: any) => {
    if (opts.cwd) writeFileSync(join(opts.cwd, "index.html"), "<body>y</body>");
    deps.journal.finish(taskId, "done", "Fait.", 0);
    return { text: "Fait.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask);
  const preview = new PreviewService(hub, { port: 0, webOrigins: ["http://localhost:4310"] });
  const port = await preview.listen();
  t.after(() => preview.stop());
  const p = (await addProject(hub, { name: "site", path: dir })) as any;
  const pid = join(root, "pid");
  store.dev.updateProject(p.id, { previewCommand: `node -e "require('fs').writeFileSync('${pid}',String(process.pid));require('http').createServer((q,s)=>{s.setHeader('Content-Type','text/html');s.end('<body>site</body>')}).listen(+process.argv[1])" $PORT` });
  const task = startDevTask(hub, { projectId: p.id, instruction: "Change le site" }) as any;
  await until(() => store.dev.get(task.id)!.status === "review", "prête à relire");
  assert.ok("ok" in (await preview.open(task.id)));
  const base = `http://127.0.0.1:${port}`;
  const html = { headers: { Accept: "text/html" } };
  const later = (minutes: number) => Date.now() + minutes * 60_000;

  assert.equal(await preview.restIfIdle(later(19)), false, "encore récent");
  assert.equal((await fetch(`${base}/__clark/vu`)).status, 204, "une page à l'écran le garde ouvert");
  assert.equal(await preview.restIfIdle(later(21)), true, "plus personne");
  assert.equal(preview.state(), null);
  const alive = () => {
    try {
      process.kill(Number(execFileSync("cat", [pid], { encoding: "utf8" })), 0);
      return true;
    } catch {
      return false;
    }
  };
  await until(() => !alive(), "le serveur de dev est vraiment arrêté");
  assert.equal((await fetch(`${base}/__clark/vu`)).status, 410, "la page restée ouverte se recharge");
  assert.equal((await fetch(`${base}/app.js`)).status, 404, "un fichier seul ne le relance pas");
  assert.equal(preview.state(), null);

  const waking = await fetch(base, html);
  assert.equal(waking.status, 503);
  assert.match(await waking.text(), /http-equiv="refresh"/, "la page se recharge seule");
  await until(() => preview.state()?.status === "ready", "relancé");
  assert.match(await (await fetch(base, html)).text(), /site/);

  // Tranchée pendant la pause : sa page le dit, sans relancer ni tourner en rond.
  assert.equal(await preview.restIfIdle(later(21)), true);
  store.dev.update(task.id, { status: "accepted" });
  await fetch(base, html);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await fetch(base, html)).status, 404);

  process.env.CLARK_PREVIEW_IDLE_MINUTES = "0";
  t.after(() => void delete process.env.CLARK_PREVIEW_IDLE_MINUTES);
  assert.equal(previewIdleMinutes(), 0);
  store.dev.update(task.id, { status: "review" });
  assert.ok("ok" in (await preview.open(task.id)));
  assert.equal(await preview.restIfIdle(later(10_000)), false, "0 : jamais");
  assert.ok(existsSync(pid));
});

test("interface : la page passe en veille après 20 s cachée, et reprend l'état complet dès qu'elle revient", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const script = appScript();
  const end = "\nwatchWhenHidden();\n";
  const code = script.slice(script.indexOf("let events = null;"), script.indexOf(end) + end.length);
  const opened: { url: string; closed: boolean; on: Record<string, (e: any) => void> }[] = [];
  class FakeSource {
    static CLOSED = 2;
    readyState = 1;
    closed = false;
    on: Record<string, (e: any) => void> = {};
    url: string;
    constructor(url: string) {
      this.url = `http://localhost${url}`;
      opened.push(this);
    }
    addEventListener(name: string, fn: (e: any) => void) {
      this.on[name] = fn;
    }
    close() {
      this.closed = true;
    }
  }
  const doc = { hidden: false, listeners: {} as Record<string, () => void>, addEventListener: (n: string, fn: () => void) => void (doc.listeners[n] = fn) };
  const calls: string[] = [];
  new Function(
    "EventSource",
    "document",
    "calls",
    `let state = null, view = "chat", pastId = null; const status = { dataset: {} };
     const loadHistory = () => {}, route = () => {}, renderMascot = () => {}, mergeDevDetails = () => calls.push("détails");
     const render = () => calls.push("tout"), renderTitle = () => calls.push("titre"), notifyNew = () => calls.push("notifications");
     ${code}`,
  )(FakeSource, doc, calls);
  const show = (hidden: boolean) => {
    doc.hidden = hidden;
    doc.listeners.visibilitychange();
  };
  assert.deepEqual(opened.map((o) => o.url), ["http://localhost/api/events"]);
  opened[0].on.state({ data: "{}" });
  assert.deepEqual(calls.splice(0), ["détails", "tout"]);

  show(true);
  t.mock.timers.tick(5_000);
  show(false);
  t.mock.timers.tick(60_000);
  assert.equal(opened.length, 1, "un aller-retour rapide ne change rien");

  show(true);
  t.mock.timers.tick(20_000);
  assert.equal(opened[0].closed, true);
  assert.match(opened[1].url, /veille=onglet$/);
  opened[1].on.veille({ data: "{}" });
  assert.deepEqual(calls.splice(0), ["titre", "notifications"], "l'interface cachée n'est pas redessinée");

  show(false);
  assert.equal(opened[1].closed, true);
  assert.equal(opened[2].url, "http://localhost/api/events");
});
