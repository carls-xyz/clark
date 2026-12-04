import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { classifyAccess, isResumeRequest, parseVerdicts, PREVIEW_CHECK_PREFIX, previewChecksOf, startPreviewCheck } from "../src/dev/preview-check.ts";
import { messageDevTask } from "../src/dev/runner.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config: Config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null };
const root = mkdtempSync(join(tmpdir(), "clark-apercu-"));
const PR = "https://github.com/carls-xyz/portfolio/pull/4";

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "condition jamais atteinte");
};

/** Un faux aperçu Vercel : tant que « connecté » est faux, il renvoie vers une page de connexion. */
let loggedIn = false;
let server: Server;
let base = "";
before(async () => {
  server = createServer((req, res) => {
    if (req.url === "/login") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return void res.end("<!doctype html><title>Login – Vercel</title><h1>Log in to Vercel</h1><form><input name=email></form>");
    }
    if (!loggedIn) {
      res.writeHead(302, { Location: "/login" });
      return void res.end();
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>Portfolio</title><h1>Projets</h1><button>Ouvrir le dossier</button>");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(root, { recursive: true, force: true });
});

/** Un Clark sur une base fichier (pour le redémarrer), avec un faux agent de contrôle qui répond `reply()`. */
function boot(file: string, reply: () => string) {
  const store = new Store(file);
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const runs: { label: string; prompt: string; chat: number }[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    const t = deps.journal.get(taskId);
    runs.push({ label: t.label, prompt: opts.prompt, chat: t.chat_id });
    const text = reply();
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute, codex: execute } });
  return { store, journal, hub, runs };
}

/** La tâche dev du cas réel : acceptée, sa PR #4 ouverte. Rouvrir une tâche acceptée créerait une copie neuve. */
function devTask(store: Store) {
  const projectId = store.dev.addProject({ name: "portfolio", path: root, baseBranch: "main" });
  const id = store.dev.create({ projectId, title: "Dossiers du portfolio", instruction: "Corrige les dossiers", engine: null, branch: "clark/dossiers", worktree: join(root, "copie-absente"), status: "accepted" });
  store.dev.update(id, { pr_url: PR });
  return id;
}

const thread = (store: Store, id: number) => JSON.parse(store.dev.get(id)!.thread ?? "[]") as { who: string; kind: string; text: string }[];
const last = (store: Store, id: number) => thread(store, id).at(-1)!;

test("formulations de reprise, et ce qui n'en est pas une", () => {
  for (const s of ["C'est bon, reprends", "reprends", "Je me suis connecté, tu peux reprendre", "vas-y", "c’est fait, continue", "Relance la vérif"]) assert.ok(isResumeRequest(s), s);
  for (const s of ["Corrige le bouton", "reprends mais change la couleur du titre", "Pourquoi le build est rouge ?", "Ajoute un test"]) assert.ok(!isResumeRequest(s), s);
  // La page de connexion Vercel, qu'elle soit sur vercel.com ou sur l'aperçu lui-même.
  assert.match((classifyAccess({ url: "https://vercel.com/login?next=x", status: 200, title: "Login – Vercel", text: "" }, "https://p.vercel.app/") as any).reason, /connexion Vercel \(vercel\.com\/login\)/);
  assert.equal(classifyAccess({ url: "https://p.vercel.app/", status: 200, title: "Portfolio", text: "Projets" }, "https://p.vercel.app/").ok, true);
  assert.match((classifyAccess({ url: "https://p.vercel.app/", status: 404, title: "", text: "" }, "https://p.vercel.app/") as any).reason, /HTTP 404/);
  const v = parseVerdicts("Voilà.\nPASSÉ 1 : les dossiers s'ouvrent\n**ANOMALIE 2** : le lien ?dossier= ouvre le mauvais dossier\n1. ouvrir /?dossier=clark\n2. voir DogAPI\nBLOQUÉ : renvoyé vers vercel.com/login");
  assert.equal(v.verdicts.get(1)?.state, "passed");
  assert.equal(v.verdicts.get(2)?.state, "anomaly");
  assert.match(v.verdicts.get(2)!.note, /ouvrir \/\?dossier=clark\n2\. voir DogAPI$/, "les étapes de reproduction suivent l'anomalie");
  assert.match(v.blocked!, /vercel\.com\/login/);
});

test("aperçu derrière la connexion Vercel : en attente avec tout son contexte, puis « C'est bon, reprends » après un redémarrage donne le bilan dans le même fil", async () => {
  loggedIn = false;
  const file = join(root, "reprise.db");
  const first = boot(file, () => "ne doit pas tourner");
  const id = devTask(first.store);
  const url = `${base}/`;
  const checks = ["Les dossiers s'ouvrent et se ferment", "L'accès direct par ?dossier= ouvre le bon dossier", "Les trois nouveaux projets s'affichent"];
  assert.equal(startPreviewCheck(first.hub, id, { url, checks }), "done");
  await until(() => previewChecksOf(first.store.db, id)[0]?.status === "blocked");

  // Au blocage : le lien, la raison précise, ce qui est fait et ce qui reste, en base ; le fil dit comment débloquer.
  const held = previewChecksOf(first.store.db, id)[0]!;
  assert.equal(held.url, url);
  assert.match(held.reason!, /connexion Vercel \(127\.0\.0\.1\/login\)/);
  assert.deepEqual(held.checks.map((c) => c.state), ["todo", "todo", "todo"]);
  const told = last(first.store, id);
  assert.equal(told.who, "clark");
  assert.match(told.text, /Rien n'est encore vérifié/);
  assert.match(told.text, /Reste à vérifier :\n- Les dossiers s'ouvrent/);
  assert.match(told.text, /Pour débloquer : ouvre le navigateur de Clark .*connecte-toi à Vercel.*« C'est bon, reprends »/);
  assert.equal(first.runs.length, 0, "aucun tour de contrôle tant que l'accès est bloqué");
  first.store.db.close();

  // Redémarrage : un autre Clark sur la même base. Charles s'est connecté.
  loggedIn = true;
  const second = boot(file, () => "PASSÉ 1 : ouverture et fermeture correctes\nANOMALIE 2 : /?dossier=dogapi ouvre Clark\n1. ouvrir l'aperçu avec ?dossier=dogapi\n2. le dossier Clark s'ouvre\nINVÉRIFIABLE 3 : la section Projets ne charge pas les images hors connexion");
  const prior = { ...second.store.dev.get(id)! };
  assert.equal(await messageDevTask(second.hub, id, "C'est bon, reprends"), "done");
  await until(() => previewChecksOf(second.store.db, id)[0]?.status === "done");

  // Les contrôles restants, sans redonner le brief : le lien et les trois points viennent de la base.
  assert.equal(second.runs.length, 1);
  assert.equal(second.runs[0]!.label, `${PREVIEW_CHECK_PREFIX}${id}`);
  assert.match(second.runs[0]!.prompt, new RegExp(`Aperçu à vérifier : ${url.replace(/[.?]/g, "\\$&")}`));
  assert.match(second.runs[0]!.prompt, /1\. Les dossiers s'ouvrent et se ferment\n2\. L'accès direct par \?dossier= ouvre le bon dossier\n3\. Les trois nouveaux projets s'affichent/);
  const bilan = last(second.store, id);
  assert.equal(bilan.kind, "synthese");
  assert.match(bilan.text, /Vérifications passées \(1\) :\n- Les dossiers s'ouvrent et se ferment : ouverture et fermeture correctes/);
  assert.match(bilan.text, /Anomalies observées \(1\) :\n- L'accès direct par \?dossier= ouvre le bon dossier : \/\?dossier=dogapi ouvre Clark\n1\. ouvrir/);
  assert.match(bilan.text, /Points encore invérifiables \(1\) :\n- Les trois nouveaux projets s'affichent : la section Projets/);
  assert.ok(thread(second.store, id).some((e) => e.who === "toi" && e.text === "C'est bon, reprends"), "le message reste dans le fil");

  // Même tâche, même fil : pas de réouverture, de copie, de binôme ni de PR.
  const now = second.store.dev.get(id)!;
  for (const k of ["status", "branch", "worktree", "pr_url", "duo", "base_commit", "commit"] as const) assert.equal(now[k], prior[k], k);
  assert.equal(second.store.dev.list().length, 1, "aucune nouvelle tâche dev");
  const labels = (second.store.db.prepare("SELECT label FROM tasks").all() as { label: string }[]).map((r) => r.label);
  assert.deepEqual(labels, [`${PREVIEW_CHECK_PREFIX}${id}`], "aucun tour de binôme ni d'agent dev");
  second.store.db.close();
});

test("accès coupé en route, puis toujours bloqué à la reprise : il dit ce qui manque et attend ; la reprise suivante ne refait que le reste", async () => {
  loggedIn = true;
  const replies = ["PASSÉ 1 : les dossiers s'ouvrent\nBLOQUÉ : renvoyé vers vercel.com/login (Log in to Vercel)", "PASSÉ 1 : le bon dossier s'ouvre\nPASSÉ 2 : Clark, DogAPI et le troisième sont là"];
  const { store, hub, runs } = boot(":memory:", () => replies.shift() ?? "");
  const id = devTask(store);
  startPreviewCheck(hub, id, { url: `${base}/`, checks: ["Dossiers", "Accès par ?dossier=", "Trois nouveaux projets"] });
  await until(() => previewChecksOf(store.db, id)[0]?.status === "blocked");
  let c = previewChecksOf(store.db, id)[0]!;
  assert.deepEqual(c.checks.map((x) => x.state), ["passed", "todo", "todo"], "ce qui est vérifié reste vérifié");
  assert.match(last(store, id).text, /Déjà vérifié :\n- Dossiers \(passé\)/);

  // Charles n'est pas encore connecté : l'accès est retesté, rien d'autre ne tourne.
  loggedIn = false;
  assert.equal(await messageDevTask(hub, id, "reprends"), "done");
  await until(() => /Toujours bloqué/.test(last(store, id).text));
  c = previewChecksOf(store.db, id)[0]!;
  assert.equal(c.status, "blocked");
  assert.match(last(store, id).text, /Il manque encore : ouvre le navigateur de Clark/);
  assert.equal(runs.length, 1, "pas de tour de contrôle sans accès");

  loggedIn = true;
  assert.equal(await messageDevTask(hub, id, "je suis connecté, vas-y"), "done");
  await until(() => previewChecksOf(store.db, id)[0]?.status === "done");
  assert.equal(runs.length, 2);
  assert.match(runs[1]!.prompt, /Déjà vérifié, ne le refais pas :\n- Dossiers : passé/);
  assert.match(runs[1]!.prompt, /À vérifier maintenant :\n1\. Accès par \?dossier=\n2\. Trois nouveaux projets\n\n/);
  assert.match(last(store, id).text, /Vérifications passées \(3\)/);
  assert.match(last(store, id).text, /Anomalies observées \(0\) :\n- aucun/);
});

test("deux vérifications en attente dans le fil : une question courte, puis la réponse choisit", async () => {
  loggedIn = false;
  const { store, hub, runs } = boot(":memory:", () => "PASSÉ 1 : ok");
  const id = devTask(store);
  startPreviewCheck(hub, id, { url: `${base}/`, checks: ["Accueil"] });
  startPreviewCheck(hub, id, { url: `${base}/projets`, checks: ["Projets"] });
  await until(() => previewChecksOf(store.db, id).every((c) => c.status === "blocked"));
  loggedIn = true;

  assert.equal(await messageDevTask(hub, id, "C'est bon, reprends"), "done");
  const q = last(store, id);
  assert.equal(q.who, "clark");
  assert.match(q.text, /2 vérifications attendent dans ce fil :\n1\. .*\/ — l'aperçu redirige\n?.*\n2\. .*\/projets/);
  assert.match(q.text, /Laquelle je reprends \?/);
  assert.equal(runs.length, 0);

  assert.equal(await messageDevTask(hub, id, "la 2"), "done");
  await until(() => previewChecksOf(store.db, id)[1]!.status === "done");
  assert.equal(previewChecksOf(store.db, id)[0]!.status, "blocked", "l'autre attend toujours");
  assert.match(runs[0]!.prompt, /\/projets/);

  // Une fois une seule en attente, « reprends » la reprend sans question.
  assert.equal(await messageDevTask(hub, id, "reprends"), "done");
  await until(() => previewChecksOf(store.db, id)[0]!.status === "done");
  assert.equal(runs.length, 2);
});
