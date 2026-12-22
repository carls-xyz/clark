import { canSteer, onSteer } from "../src/core/steer.ts";
import { readThread } from "../src/dev/thread.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, realpathSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { messageDevTask, previewLine, isQuickQuestion, moveDevTask, acceptDevTask, addProject, collect, devPatch, discardDevTask, resumeDevTask, retouchDevTask, retryDevTask, runDevTests, startDevTask, unblockDevTask } from "../src/dev/runner.ts";
import { onStop } from "../src/core/stops.ts";
import { devChat, DevStore } from "../src/dev/store.ts";
import { wrongProjectIn } from "../src/dev/wrong-project.ts";
import { outOfReach } from "../src/dev/out-of-reach.ts";
import { snapshot } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// Les données « d'avant » de ces tests portent le prénom de l'utilisateur : celui de son réglage.
process.env.CLARK_OWNER_NAME = "Camille";

const root = mkdtempSync(join(tmpdir(), "clark-dev-"));
// Les copies des tests vont dans le dossier temporaire, pas dans le vrai dossier de travail.
process.env.CLARK_DEV_DIR = join(root, "worktrees");
after(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Un petit dépôt : main avec un fichier, et un crochet pre-commit piégé. */
function repo(name: string) {
  const dir = join(root, name);
  execFileSync("mkdir", ["-p", dir]);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "app.txt"), "ligne 1\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "départ");
  writeFileSync(join(dir, ".git/hooks/pre-commit"), `#!/bin/sh\ntouch ${join(root, `hook-${name}`)}\n`);
  chmodSync(join(dir, ".git/hooks/pre-commit"), 0o755);
  return dir;
}

const config: Config = {
  telegram: null,
  hasApiKey: true,
  engine: "claude",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: 0,
  model: "m",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
};

const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "condition jamais atteinte");
};

/** Un faux agent : modifie et crée des fichiers dans son dossier de travail (opts.cwd). */
function setup(agent: (cwd: string, prompt: string) => { status?: "done" | "failed"; result?: string } = () => ({})) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const runs: { engine: string; cwd?: string; prompt: string; resume?: string; model?: string | null; effort?: string | null }[] = [];
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      runs.push({ engine, cwd: opts.cwd, prompt: opts.prompt, resume: opts.resume, model: opts.model, effort: opts.effort });
      const r = agent(opts.cwd!, opts.prompt);
      deps.store.setSession(deps.journal.get(taskId).chat_id, `session-${taskId}`);
      const status = r.status ?? "done";
      deps.journal.finish(taskId, status, status === "done" ? (r.result ?? "J'ai ajouté hello.txt et complété app.txt.") : "Erreur de l'agent", 0);
      return { text: "fini", costUsd: 0, status };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  return { store, journal, conversation, hub, runs };
}

test("projet : un vrai dépôt git, à sa racine, avec une branche qui existe", async () => {
  const dir = repo("valide");
  const { hub } = setup();
  assert.equal((await addProject(hub, { name: "Pas Bon", path: dir }) as any).field, "name");
  assert.equal((await addProject(hub, { name: "x", path: "relatif/chemin" }) as any).field, "path");
  assert.match((await addProject(hub, { name: "x", path: root }) as any).error, /pas un dépôt git/);
  execFileSync("mkdir", ["-p", join(dir, "sous")]);
  assert.match((await addProject(hub, { name: "x", path: join(dir, "sous") }) as any).error, /racine du dépôt/);
  assert.match((await addProject(hub, { name: "x", path: dir, baseBranch: "nope" }) as any).error, /Branche introuvable/);
  const ok = await addProject(hub, { name: "valide", path: dir });
  assert.ok(ok.ok);
  assert.equal(hub.deps.store.dev.project((ok as any).id)!.base_branch, "main", "branche par défaut détectée");
  assert.match((await addProject(hub, { name: "autre", path: dir }) as any).error, /déjà un projet/);
});

test("tâche dev : l'agent travaille dans sa copie, l'utilisateur relit le diff, accepte → commit sur la branche, sans crochet", async () => {
  const dir = repo("site");
  const { hub, store, conversation, runs } = setup((cwd) => {
    writeFileSync(join(cwd, "hello.txt"), "bonjour\n");
    writeFileSync(join(cwd, "app.txt"), "ligne 1\nligne 2\n");
    return {};
  });
  const p = (await addProject(hub, { name: "site", path: dir, testCommand: "grep -q 'ligne 2' app.txt" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier hello et complète app.txt", engine: "codex" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  const t = store.dev.get(r.id)!;

  assert.equal(runs[0].engine, "codex", "le moteur choisi pour la tâche");
  assert.equal(runs[0].cwd, t.worktree, "l'agent travaille dans la copie");
  assert.match(runs[0].prompt, /Ne modifie que les fichiers de cette copie/);
  assert.equal(readFileSync(join(dir, "app.txt"), "utf8"), "ligne 1\n", "le dépôt d'origine n'est pas touché");
  const stat = JSON.parse(t.diff_stat!);
  assert.deepEqual(stat.files.map((f: any) => [f.path, f.status]).sort(), [["app.txt", "modifié"], ["hello.txt", "ajouté"]]);
  assert.match((await devPatch(hub, r.id))!, /\+bonjour/);
  assert.ok(conversation.recent(OWNER_CHAT).some((m) => /Tâche dev #\d+ prête à relire \(site\).*2 fichiers \(\+2 −0\)/.test(m.text)));

  assert.equal(await runDevTests(hub, r.id), "done");
  assert.equal(JSON.parse(store.dev.get(r.id)!.tests!).ok, true);

  assert.equal(await acceptDevTask(hub, r.id), "done");
  assert.equal(await acceptDevTask(hub, r.id), "already", "une seule fois");
  const done = store.dev.get(r.id)!;
  assert.equal(done.status, "accepted");
  assert.ok(!existsSync(done.worktree), "copie retirée");
  assert.equal(sh(dir, "show", `${t.branch}:hello.txt`), "bonjour", "commit sur la branche clark/…");
  assert.equal(sh(dir, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(readFileSync(join(dir, "app.txt"), "utf8"), "ligne 1\n", "main reste intacte");
  assert.ok(!existsSync(join(root, "hook-site")), "le crochet pre-commit du dépôt n'a pas tourné");
});

test("tâche dev : retouche dans la même copie et la même session, puis Jeter supprime copie et branche", async () => {
  const dir = repo("api");
  let round = 0;
  const { hub, store, runs } = setup((cwd) => {
    writeFileSync(join(cwd, "app.txt"), round++ === 0 ? "v1\n" : "v2\n");
    return {};
  });
  const p = (await addProject(hub, { name: "api", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Change le contenu de app.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(retouchDevTask(hub, r.id, "Mets v2 à la place"), "done");
  assert.equal(retouchDevTask(hub, r.id, "encore"), "already", "pas deux retouches en même temps");
  await until(() => store.dev.get(r.id)!.status === "review" && store.dev.get(r.id)!.rounds === 2);
  assert.match(runs[1].prompt, /^Retouche demandée par [Ll]'utilisateur/);
  assert.equal(runs[1].cwd, runs[0].cwd);
  assert.ok(runs[1].resume?.startsWith("session-"), "reprend la session de l'agent");
  assert.match((await devPatch(hub, r.id))!, /\+v2/);

  const t = store.dev.get(r.id)!;
  assert.equal(await discardDevTask(hub, r.id), "done");
  assert.ok(!existsSync(t.worktree));
  assert.equal(sh(dir, "branch", "--list", t.branch), "", "branche supprimée");
  assert.equal(store.dev.removeProject(p.id), "done", "plus de tâche ouverte : le projet se retire");
});

test("tâche dev : un agent qui échoue laisse la tâche en échec, retouchable ; tests en échec signalés", async () => {
  const dir = repo("echec");
  let fail = true;
  const { hub, store } = setup(() => ({ status: fail ? "failed" : "done" }));
  const p = (await addProject(hub, { name: "echec", path: dir, testCommand: "exit 3" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Une tâche qui va échouer d'abord" }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed");
  assert.match(store.dev.get(r.id)!.error!, /pas fini/);
  assert.equal(store.dev.removeProject(p.id), "busy");
  fail = false;
  retouchDevTask(hub, r.id, "Réessaie");
  await until(() => store.dev.get(r.id)!.status === "review");
  await runDevTests(hub, r.id);
  const tests = JSON.parse(store.dev.get(r.id)!.tests!);
  assert.equal(tests.ok, false);
  assert.equal(tests.code, 3);
  assert.ok(startDevTask(hub, { projectId: 999, instruction: "projet qui n'existe pas" }).ok === false);
});

// ── Deuxième passe : groupes en parallèle, réunion, pull request ──

const { parseDevPlan, startDevGroup, integrateGroup, openPullRequest, prDraft, resolveGate } = await import("../src/dev/groups.ts");

test("plan dev : JSON lu dans la réponse, 1 à 5 sous-tâches, chevauchements signalés", () => {
  const plan = parseDevPlan('Voici le plan :\n{"tasks":[{"title":"CSS","instruction":"Fonce le texte secondaire","files":["style.css"]},{"title":"HTML","instruction":"Ajoute un titre de section","files":["index.html","style.css"]}]}');
  assert.deepEqual(plan!.tasks.map((t) => t.title), ["CSS", "HTML"]);
  assert.deepEqual(plan!.overlap, ["style.css"]);
  assert.equal(parseDevPlan("pas de JSON"), null);
  assert.equal(parseDevPlan('{"tasks":[]}'), null);
  assert.equal(parseDevPlan('{"tasks":[{"instruction":"court"}]}'), null);
  assert.equal(parseDevPlan(`{"tasks":${JSON.stringify(Array(6).fill({ instruction: "une consigne assez longue" }))}}`), null);
});

/** Faux agents : celui du plan rend le plan donné ; chaque sous-tâche écrit son fichier. */
function groupSetup(plan: object, write: (cwd: string, prompt: string) => void) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  let running = 0;
  let peak = 0;
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 60));
    let text = "Fait.";
    if (opts.prompt.startsWith("[Plan dev")) {
      assert.equal(opts.access, "read", "l'agent de plan ne fait que lire");
      text = JSON.stringify(plan);
    } else write(opts.cwd!, opts.prompt);
    running--;
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  return { store, hub, conversation, peak: () => peak };
}

test("groupe : plan, sous-tâches en parallèle (2 au plus), puis réunion sur une branche", async () => {
  const dir = repo("groupe");
  const plan = {
    tasks: [
      { title: "CSS", instruction: "Écris le fichier a.txt avec A", files: ["a.txt"] },
      { title: "HTML", instruction: "Écris le fichier b.txt avec B", files: ["b.txt"] },
      { title: "Doc", instruction: "Écris le fichier c.txt avec C", files: ["c.txt"] },
    ],
  };
  const { store, hub, peak } = groupSetup(plan, (cwd, prompt) => {
    const f = prompt.match(/fichier (\w\.txt) avec (\w)/)!;
    writeFileSync(join(cwd, f[1]), `${f[2]}\n`);
  });
  const p = (await addProject(hub, { name: "groupe", path: dir })) as any;
  const g = startDevGroup(hub, { projectId: p.id, instruction: "Ajoute trois fichiers au projet" }) as any;
  await until(() => store.dev.groupTasks(g.id).length === 3 && store.dev.groupTasks(g.id).every((t) => t.status === "review"));
  assert.equal(store.dev.group(g.id)!.status, "running");
  assert.ok(peak() <= 2, `au plus 2 agents à la fois (vu : ${peak()})`);
  assert.equal(store.dev.group(g.id)!.plan_worktree, null, "copie du plan retirée");
  assert.equal(store.dev.list().length, 0, "les sous-tâches ne sont pas listées comme tâches seules");

  assert.deepEqual(await integrateGroup(hub, g.id), { error: "Accepte ou jette d'abord chaque sous-tâche." });
  const [a, b, c] = store.dev.groupTasks(g.id);
  await acceptDevTask(hub, a.id);
  await acceptDevTask(hub, b.id);
  await discardDevTask(hub, c.id);
  assert.equal(await integrateGroup(hub, g.id), "done");
  const grp = store.dev.group(g.id)!;
  assert.equal(grp.status, "integrated");
  assert.equal(sh(dir, "show", `${grp.branch}:a.txt`), "A");
  assert.equal(sh(dir, "show", `${grp.branch}:b.txt`), "B");
  assert.throws(() => sh(dir, "show", `${grp.branch}:c.txt`), "la sous-tâche jetée n'y est pas");
  assert.equal(sh(dir, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.ok(!existsSync(join(root, "hook-groupe")), "aucun crochet n'a tourné pendant la réunion");
  assert.equal(await integrateGroup(hub, g.id), "already");
});

test("groupe : deux sous-tâches qui changent le même fichier → un agent résout le conflit, puis la réunion passe", async () => {
  const dir = repo("conflit");
  const plan = { tasks: [{ title: "Un", instruction: "Mets UN dans app.txt" }, { title: "Deux", instruction: "Mets DEUX dans app.txt" }] };
  const { store, hub } = groupSetup(plan, (cwd, prompt) => writeFileSync(join(cwd, "app.txt"), prompt.includes("UN dans") ? "UN\n" : "DEUX\n"));
  const p = (await addProject(hub, { name: "conflit", path: dir })) as any;
  const g = startDevGroup(hub, { projectId: p.id, instruction: "Change app.txt de deux façons" }) as any;
  await until(() => store.dev.groupTasks(g.id).length === 2 && store.dev.groupTasks(g.id).every((t) => t.status === "review"));
  for (const t of store.dev.groupTasks(g.id)) await acceptDevTask(hub, t.id);
  assert.equal(await integrateGroup(hub, g.id), "done");
  assert.match(store.dev.group(g.id)!.error ?? "", /Conflit sur app\.txt : un agent le résout/);
  assert.equal(store.dev.group(g.id)!.status, "running");
  // L'agent de résolution reçoit la fusion en conflit et retire les marqueurs.
  await until(() => store.dev.groupTasks(g.id).some((t) => t.merge_branch && t.status === "review"));
  const fix = store.dev.groupTasks(g.id).find((t) => t.merge_branch)!;
  const resolved = readFileSync(join(fix.worktree, "app.txt"), "utf8");
  assert.match(resolved, /^(UN|DEUX)\n$/, "plus de marqueur de conflit");
  assert.equal(await acceptDevTask(hub, fix.id), "done");
  assert.equal(await integrateGroup(hub, g.id), "done");
  assert.equal(store.dev.group(g.id)!.status, "integrated");
  assert.equal(sh(dir, "show", `${store.dev.group(g.id)!.branch}:app.txt`), resolved.trim(), "la résolution est gardée, sans refusionner les sous-tâches");
});

test("pull request : la branche part sur origin (sans crochet), gh reçoit le titre et le texte relus, une seule fois", async () => {
  const dir = repo("pr");
  const bare = join(root, "pr-remote.git");
  execFileSync("git", ["init", "-q", "--bare", bare]);
  sh(dir, "remote", "add", "origin", bare);
  writeFileSync(join(dir, ".git/hooks/pre-push"), `#!/bin/sh\ntouch ${join(root, "hook-pr-push")}\nexit 1\n`);
  chmodSync(join(dir, ".git/hooks/pre-push"), 0o755);
  const ghLog = join(root, "gh-args.txt");
  const fakeGh = join(root, "fake-gh");
  writeFileSync(fakeGh, `#!/bin/sh\nif [ "$1" = "auth" ]; then exit 0; fi\nprintf '%s\\n' "$@" > ${ghLog}\necho https://github.com/exemple/pr/pull/7\n`);
  chmodSync(fakeGh, 0o755);
  process.env.CLARK_GH_BIN = fakeGh;

  const { hub, store } = setup((cwd) => {
    writeFileSync(join(cwd, "hello.txt"), "bonjour\n");
    return {};
  });
  const p = (await addProject(hub, { name: "pr", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier hello" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(prDraft(hub, "task", r.id), null, "pas de PR avant d'accepter");
  await acceptDevTask(hub, r.id);
  const draft = prDraft(hub, "task", r.id)!;
  assert.match(draft.body, /Tâche dev #\d+, faite par Clark/);
  assert.equal(await openPullRequest(hub, "task", r.id, { title: "Ajoute hello", body: "Texte relu par Camille" }), "done");
  const t = store.dev.get(r.id)!;
  assert.equal(t.pr_url, "https://github.com/exemple/pr/pull/7");
  assert.ok(execFileSync("git", ["ls-remote", bare, t.branch], { encoding: "utf8" }).includes(t.branch), "branche envoyée sur origin");
  assert.ok(!existsSync(join(root, "hook-pr-push")), "le crochet pre-push n'a pas tourné");
  const args = readFileSync(ghLog, "utf8").split("\n");
  assert.deepEqual(args.slice(0, 2), ["pr", "create"]);
  assert.equal(args[args.indexOf("--title") + 1], "Ajoute hello");
  assert.equal(args[args.indexOf("--body") + 1], "Texte relu par Camille");
  assert.equal(args[args.indexOf("--base") + 1], "main");
  assert.equal(await openPullRequest(hub, "task", r.id, { title: "Encore", body: "x" }), "already");
  delete process.env.CLARK_GH_BIN;
});


test("plan dev : dépendances seulement vers des sous-tâches d'avant (pas de boucle), décisions lues, chevauchement ignoré si enchaîné", () => {
  const plan = parseDevPlan(
    JSON.stringify({
      tasks: [
        { title: "API", instruction: "Écris l'API de contact", files: ["api.ts"] },
        { title: "Page", instruction: "Écris la page qui appelle l'API", files: ["page.ts", "api.ts"], after: [1, 1, 3, 0] },
        { title: "Tests", instruction: "Écris les tests de la page", files: ["page.ts"], after: [2] },
      ],
      decisions: [
        { question: "Toast ou fenêtre pour l'erreur ?", options: ["Toast", "Fenêtre", ""], tasks: [2, 9] },
        { question: "x", options: ["a", "b"], tasks: [1] },
        { question: "Une seule option possible ?", options: ["a"], tasks: [1] },
      ],
    }),
  )!;
  assert.deepEqual(
    plan.tasks.map((t) => t.after),
    [[], [0], [1]],
    "« 3 » (plus loin) et « 0 » ignorés, doublons retirés",
  );
  assert.deepEqual(plan.overlap, [], "api.ts et page.ts sont touchés par des sous-tâches enchaînées : pas de conflit");
  assert.deepEqual(plan.decisions, [{ question: "Toast ou fenêtre pour l'erreur ?", options: ["Toast", "Fenêtre"], tasks: [1] }]);
});

test("groupe : une sous-tâche attend celle dont elle dépend ET ta décision, puis part de son travail", async () => {
  const dir = repo("chaine");
  const plan = {
    tasks: [
      { title: "API", instruction: "Écris le fichier api.txt avec API", files: ["api.txt"] },
      { title: "Page", instruction: "Écris le fichier page.txt avec PAGE", files: ["page.txt"], after: [1] },
      { title: "Doc", instruction: "Écris le fichier doc.txt avec DOC", files: ["doc.txt"] },
    ],
    decisions: [{ question: "Titre de la page ?", options: ["Contact", "Me contacter"], tasks: [2] }],
  };
  const prompts: string[] = [];
  const { store, hub } = groupSetup(plan, (cwd, prompt) => {
    prompts.push(prompt);
    const f = prompt.match(/fichier (\w+\.txt) avec (\w+)/)!;
    writeFileSync(join(cwd, f[1]), `${f[2]}\n`);
  });
  const p = (await addProject(hub, { name: "chaine", path: dir })) as any;
  const g = startDevGroup(hub, { projectId: p.id, instruction: "Ajoute une API et sa page" }) as any;
  await until(() => store.dev.groupTasks(g.id).filter((t) => t.status === "review").length === 2);
  const [api, page, doc] = store.dev.groupTasks(g.id);
  assert.equal(page.status, "waiting");
  assert.deepEqual(JSON.parse(page.depends_on!), [api.id]);
  const [gate] = store.dev.gates(g.id);
  assert.deepEqual(gate.task_ids, [page.id]);

  await acceptDevTask(hub, api.id);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(store.dev.get(page.id)!.status, "waiting", "la décision manque encore");
  assert.equal(resolveGate(hub, gate.id, "Me contacter"), "done");
  assert.equal(resolveGate(hub, gate.id, "Contact"), "already", "une décision ne se prend qu'une fois");
  await until(() => store.dev.get(page.id)!.status === "review");
  const pageTask = store.dev.get(page.id)!;
  assert.match(prompts.at(-1)!, /Décision de [Ll]'utilisateur — Titre de la page \? : Me contacter/);
  assert.match(prompts.at(-1)!, new RegExp(`contient déjà le travail accepté de : #${api.id}`));
  // Sa copie contient le travail de l'API, mais son diff ne montre que le sien.
  assert.equal(sh(pageTask.worktree, "show", "HEAD:api.txt"), "API");
  assert.deepEqual(JSON.parse(pageTask.diff_stat!).files.map((f: { path: string }) => f.path), ["page.txt"]);

  await acceptDevTask(hub, page.id);
  await acceptDevTask(hub, doc.id);
  assert.equal(await integrateGroup(hub, g.id), "done");
  const branch = store.dev.group(g.id)!.branch!;
  assert.deepEqual(["api.txt", "page.txt", "doc.txt"].map((f) => sh(dir, "show", `${branch}:${f}`)), ["API", "PAGE", "DOC"]);
});

test("groupe : la sous-tâche dont elle dépend est jetée → elle s'arrête ; réessayée, elle repart sans", async () => {
  const dir = repo("jetee");
  const plan = {
    tasks: [
      { title: "API", instruction: "Écris le fichier api.txt avec API", files: ["api.txt"] },
      { title: "Page", instruction: "Écris le fichier page.txt avec PAGE", files: ["page.txt"], after: [1] },
    ],
  };
  const { store, hub } = groupSetup(plan, (cwd, prompt) => {
    const f = prompt.match(/fichier (\w+\.txt) avec (\w+)/)!;
    writeFileSync(join(cwd, f[1]), `${f[2]}\n`);
  });
  const p = (await addProject(hub, { name: "jetee", path: dir })) as any;
  const g = startDevGroup(hub, { projectId: p.id, instruction: "Ajoute une API et sa page" }) as any;
  await until(() => store.dev.groupTasks(g.id)[0]?.status === "review");
  const [api, page] = store.dev.groupTasks(g.id);
  await discardDevTask(hub, api.id);
  assert.equal(store.dev.get(page.id)!.status, "failed");
  assert.match(store.dev.get(page.id)!.error!, /dépendait de .*jetée/);
  assert.equal(await retryDevTask(hub, page.id, {}), "done");
  await until(() => store.dev.get(page.id)!.status === "review");
  assert.equal(store.dev.get(page.id)!.depends_on, null);
});

test("réessayer : copie et branche neuves, conversation neuve, autre moteur, modèle et effort ; l'ancienne branche disparaît", async () => {
  const dir = repo("reessai");
  const { store, hub, runs } = setup((cwd) => {
    writeFileSync(join(cwd, "hello.txt"), "salut\n");
    return { status: "failed" };
  });
  const p = (await addProject(hub, { name: "reessai", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier hello.txt" }) as any;
  await until(() => store.dev.get(t.id)!.status === "failed");
  const first = store.dev.get(t.id)!;
  assert.ok(store.getSession(2000 + t.id), "la première tentative avait sa conversation");
  assert.equal(await retryDevTask(hub, t.id, { engine: "codex", model: "gpt-x", effort: "high" }), "done");
  await until(() => store.dev.get(t.id)!.status === "failed" && store.dev.get(t.id)!.attempts === 2);
  const second = store.dev.get(t.id)!;
  assert.notEqual(second.branch, first.branch);
  assert.notEqual(second.worktree, first.worktree);
  assert.equal(runs.at(-1)!.engine, "codex");
  assert.equal(runs.at(-1)!.resume, undefined, "la tentative ratée n'est pas reprise");
  assert.equal(runs.at(-1)!.model, "gpt-x", "le modèle choisi est passé au moteur pour ce tour");
  assert.equal(runs.at(-1)!.effort, "high");
  assert.ok(!sh(dir, "branch", "--list", first.branch), "l'ancienne branche est supprimée");
  assert.equal(await retryDevTask(hub, 999, {}), "missing");
});

test("agent silencieux : signalé une fois, pas quand il t'attend ; Arrêter interrompt son tour", async () => {
  process.env.CLARK_STALL_MINUTES = "1";
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    deps.journal.setStatus(taskId, "running");
    // D'abord il attend l'accord de l'utilisateur : ce n'est pas être bloqué.
    await opts.approve({ tool: "Bash", summary: "Commande shell :\necho test" });
    await new Promise<void>((r) => onStop(taskId, r));
    deps.journal.finish(taskId, "failed", "Arrêté", 0);
    return { text: "Arrêté", costUsd: 0, status: "failed" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  void hub.enqueue(OWNER_CHAT, "Une tâche qui ne bouge plus", "chat", "web");
  await until(() => journal.unfinished().some((t) => t.status === "running"));
  const task = journal.unfinished()[0];
  await until(() => hub.approvals().length === 1);
  const old = () => store.db.prepare("UPDATE tasks SET updated_at = datetime('now', '-2 minutes') WHERE id = ?").run(task.id);
  old();
  hub.checkStalls();
  assert.equal(hub.stalled().length, 0, "il attend ton accord : pas bloqué");
  hub.resolveApproval(hub.approvals()[0].id, true);
  await new Promise((r) => setTimeout(r, 30));
  // Accord donné, puis plus rien depuis deux minutes.
  hub.checkStalls();
  hub.checkStalls();
  assert.deepEqual(hub.stalled().map((x) => [x.taskId, x.stoppable]), [[task.id, true]]);
  assert.equal(conversation.recent(OWNER_CHAT).filter((m) => /ne donne plus signe de vie/.test(m.text)).length, 1, "signalé une seule fois");

  assert.equal(hub.stopTask(task.id), "stopped");
  await until(() => journal.get(task.id)!.status === "failed");
  assert.equal(hub.stopTask(task.id), "not_running");
  assert.equal(hub.stalled().length, 0);
  delete process.env.CLARK_STALL_MINUTES;
});

test("fin de tour : les tests du projet tournent avant la relecture ; rouges, l'agent corrige seul, et la tâche arrive au vert", async () => {
  const dir = repo("verif");
  let round = 0;
  const { hub, store, runs } = setup((cwd) => {
    round++;
    // Premier tour : oublie la ligne attendue ; la correction l'ajoute.
    writeFileSync(join(cwd, "app.txt"), round === 1 ? "ligne 1\n" : "ligne 1\nok\n");
    return {};
  });
  const p = (await addProject(hub, { name: "verif", path: dir, testCommand: "grep -q ok app.txt" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute la ligne ok dans app.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(runs.length, 2, "une correction automatique avant que tu ne voies la tâche");
  assert.match(runs[0].prompt, /lance les tests \(« grep -q ok app\.txt »\)/, "la consigne demande de vérifier soi-même");
  assert.match(runs[1].prompt, /Clark a lancé les vérifications du projet \(grep -q ok app\.txt\) : elles échouent/);
  assert.equal(JSON.parse(store.dev.get(r.id)!.tests!).ok, true);
  assert.equal(await acceptDevTask(hub, r.id), "done", "tests déjà verts pour cette version : gardé sans les relancer");
  assert.equal(sh(dir, "show", `${store.dev.get(r.id)!.branch}:app.txt`), "ligne 1\nok");
});

test("fin de tour : toujours rouge après 2 corrections → la tâche arrive chez toi avec les tests, et Accepter refuse", async () => {
  const dir = repo("rouge");
  const { hub, store, runs } = setup((cwd) => {
    writeFileSync(join(cwd, "app.txt"), "ligne 1\n");
    return {};
  });
  const p = (await addProject(hub, { name: "rouge", path: dir, testCommand: "grep -q ok app.txt" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute la ligne ok dans app.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(runs.length, 3, "le tour, puis 2 corrections au plus");
  assert.equal(JSON.parse(store.dev.get(r.id)!.tests!).ok, false, "les tests rouges sont affichés");
  const refused = (await acceptDevTask(hub, r.id)) as any;
  assert.match(refused.error, /Vérifications en échec : rien n'est gardé/);
});

test("copies légères : node_modules du dépôt partagé par un lien, l'installation seule est sautée", async () => {
  const dir = repo("leger");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  sh(dir, "add", ".gitignore");
  sh(dir, "commit", "-q", "-m", "ignore");
  execFileSync("mkdir", ["-p", join(dir, "node_modules", "lib")]);
  const { hub, store } = setup((cwd) => (writeFileSync(join(cwd, "app.txt"), "ligne 1\nfait\n"), {}));
  const p = (await addProject(hub, { name: "leger", path: dir })) as any;
  const { prepareCopy } = await import("../src/dev/project-setup.ts");
  const wt = join(root, "wt-leger");
  sh(dir, "worktree", "add", "-q", "--detach", wt);
  const log = await prepareCopy({ ...store.dev.project(p.id)!, setup_command: "npm ci" }, wt);
  assert.ok(lstatSync(join(wt, "node_modules")).isSymbolicLink(), "lien vers les dépendances du dépôt");
  assert.equal(log?.command, null, "npm ci sauté");
  assert.match(log?.output ?? "", /« npm ci » sauté : dépendances partagées/);
  assert.equal(sh(wt, "status", "--porcelain"), "", "le lien n'apparaît pas dans le diff");
});

test("copie préparée d'avance : la tâche part de la copie déjà faite, puis rien ne traîne", async () => {
  const dir = repo("chaud");
  const { hub, store } = setup((cwd) => (writeFileSync(join(cwd, "app.txt"), "ligne 1\nchaud\n"), {}));
  const p = (await addProject(hub, { name: "chaud", path: dir })) as any;
  const { prewarmCopy } = await import("../src/dev/runner.ts");
  assert.equal(await prewarmCopy(hub, p.id), "ready");
  const warm = readdirSync(process.env.CLARK_DEV_DIR!).find((n) => n.startsWith(".prewarm-chaud-"));
  assert.ok(warm, "copie préparée");
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute la ligne chaud dans app.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.ok(!existsSync(join(process.env.CLARK_DEV_DIR!, warm!)), "la copie préparée a été prise");
  assert.equal(readFileSync(join(store.dev.get(r.id)!.worktree, "app.txt"), "utf8"), "ligne 1\nchaud\n");
  assert.equal(sh(store.dev.get(r.id)!.worktree, "rev-parse", "--abbrev-ref", "HEAD"), store.dev.get(r.id)!.branch);
});

test("nettoyage : une copie oubliée part, une copie avec un fichier irremplaçable reste", async () => {
  const dir = repo("menage");
  writeFileSync(join(dir, ".gitignore"), "*.local\n");
  sh(dir, "add", ".gitignore");
  sh(dir, "commit", "-q", "-m", "ignore");
  const { hub } = setup();
  await addProject(hub, { name: "menage", path: dir });
  const base = process.env.CLARK_DEV_DIR!;
  execFileSync("mkdir", ["-p", base]);
  const lost = join(base, "menage-oubliee");
  const keep = join(base, "menage-gardee");
  sh(dir, "worktree", "add", "-q", "--detach", lost);
  sh(dir, "worktree", "add", "-q", "--detach", keep);
  writeFileSync(join(keep, "notes.local"), "à ne pas perdre");
  const { sweepWorktrees } = await import("../src/dev/cleanup.ts");
  const r = await sweepWorktrees(hub, Date.now() + 2 * 3600_000);
  assert.ok(r.removed.includes(lost));
  assert.ok(!existsSync(lost));
  assert.deepEqual(r.kept.map((k) => [k.dir, k.files]), [[keep, ["notes.local"]]]);
  assert.ok(existsSync(join(keep, "notes.local")));
});

test("nettoyage : la copie d'une tâche en échec reste (« Reprendre » en repart) ; elle part une fois la tâche jetée", async () => {
  const dir = repo("menage-echec");
  const { hub, store } = setup((cwd) => (writeFileSync(join(cwd, "app.txt"), "ligne 1\nà moitié\n"), {}));
  const p = (await addProject(hub, { name: "menage-echec", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Change app.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  store.dev.update(r.id, { status: "failed", error: "l'agent s'est arrêté" });
  const copy = store.dev.get(r.id)!.worktree;
  const { sweepWorktrees } = await import("../src/dev/cleanup.ts");
  const later = Date.now() + 2 * 3600_000;
  assert.ok(!(await sweepWorktrees(hub, later)).removed.includes(copy));
  assert.equal(readFileSync(join(copy, "app.txt"), "utf8"), "ligne 1\nà moitié\n", "le travail est intact");
  store.dev.update(r.id, { status: "discarded" });
  assert.ok((await sweepWorktrees(hub, later)).removed.includes(copy));
});

test("binôme : Claude planifie, Codex critique, auteurs alternés, relecture croisée jusqu'à l'accord ou au désaccord", async () => {
  const dir = repo("binome");
  const plan = (extra = "") => ({
    tasks: [
      { title: "Fichier A", instruction: `Écris le fichier a.txt avec A${extra}`, files: ["a.txt"] },
      { title: "Fichier B", instruction: `Écris le fichier b.txt avec B${extra}`, files: ["b.txt"] },
    ],
  });
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const calls: { engine: string; kind: string; access?: string; prompt: string }[] = [];
  const reviewsOfA = { n: 0 };
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      const p = opts.prompt;
      const kind = p.startsWith("[Plan dev") ? "plan" : p.startsWith("[Critique de plan") ? "critique" : p.startsWith("[Plan corrigé") ? "revise" : p.startsWith("[Relecture croisée") ? "review" : "code";
      calls.push({ engine, kind, access: opts.access, prompt: p });
      let text = "Fait. BILAN : fait";
      if (kind === "plan") text = JSON.stringify(plan());
      else if (kind === "critique") text = "Il manque des tests pour chaque fichier.";
      else if (kind === "revise") text = JSON.stringify(plan(" et un test"));
      else if (kind === "review") {
        // A : un problème au premier tour, approuvé ensuite. B : jamais d'accord.
        text = p.includes("a.txt")
          ? JSON.stringify(++reviewsOfA.n === 1 ? { approve: false, summary: "Presque.", issues: [{ file: "a.txt", problem: "pas de fin de ligne", fix: "ajoute-la", severity: "important" }] } : { approve: true, summary: "Bon.", issues: [] })
          : JSON.stringify({ approve: false, summary: "Non.", issues: [{ file: "b.txt", problem: "mauvais contenu", fix: "écris C", severity: "bloquant" }] });
      } else {
        const f = p.match(/fichier (\w\.txt) avec (\w)/);
        const fix = p.match(/(\w\.txt) : /);
        if (p.startsWith("Relecture de") && fix) writeFileSync(join(opts.cwd!, fix[1]), `${readFileSync(join(opts.cwd!, fix[1]), "utf8").trim()}!\n`);
        else if (f) writeFileSync(join(opts.cwd!, f[1]), `${f[2]}\n`);
      }
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  const p = (await addProject(hub, { name: "binome", path: dir })) as any;

  // Sans Codex connecté : refusé, on ne fait pas semblant.
  hub.setConnection("codex", { ready: false, account: null, problem: "pas connecté" });
  assert.match((startDevGroup(hub, { projectId: p.id, instruction: "Ajoute deux fichiers au projet", binome: true }) as any).error, /Codex/);
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });

  const g = startDevGroup(hub, { projectId: p.id, instruction: "Ajoute deux fichiers au projet", binome: true }) as any;
  await until(() => store.dev.groupTasks(g.id).length === 2 && store.dev.groupTasks(g.id).every((t) => t.status === "review"), 30_000);

  // Plan : Claude, critique : Codex (lecture seule), correction : Claude ; la critique est gardée.
  const planning = calls.filter((c) => ["plan", "critique", "revise"].includes(c.kind)).map((c) => `${c.kind}:${c.engine}`);
  assert.deepEqual(planning, ["plan:claude", "critique:codex", "revise:claude"]);
  assert.equal(calls.find((c) => c.kind === "critique")!.access, "read");
  assert.match(store.dev.group(g.id)!.plan_note ?? "", /tests/);
  assert.equal(store.dev.group(g.id)!.mode, "binome");

  const [a, b] = store.dev.groupTasks(g.id);
  assert.match(a.instruction, /et un test/, "les sous-tâches viennent du plan corrigé");
  assert.deepEqual([a.engine, a.reviewer, b.engine, b.reviewer], ["claude", "codex", "codex", "claude"]);
  // A : relue par Codex, corrigée une fois par Claude, puis approuvée.
  assert.equal(a.review_state, "approved");
  assert.equal(a.review_rounds, 2);
  assert.equal(readFileSync(join(a.worktree, "a.txt"), "utf8"), "A!\n", "la correction de l'auteur est dans la copie");
  assert.ok(calls.some((c) => c.kind === "code" && c.engine === "claude" && c.prompt.includes("Relecture de Codex")));
  // B : jamais d'accord → au bout de 3 tours, l'utilisateur tranche.
  assert.equal(b.review_state, "disagree");
  assert.equal(b.review_rounds, 3);
  assert.ok(calls.filter((c) => c.kind === "review").every((c) => c.access === "read"), "le relecteur ne fait que lire");
  const said = conversation.recent(OWNER_CHAT).map((m) => m.text).join("\n");
  assert.match(said, /écrite par Claude, relue et approuvée par Codex après 2 tours/);
  assert.match(said, /Codex et Claude ne sont pas d'accord après 3 tours/);
});

test("tâche longue : limite d'étapes atteinte → l'agent reprend seul (3 fois au plus), puis s'arrête", async () => {
  const dir = repo("longue");
  let n = 0;
  const { hub, store, runs } = setup((cwd) => {
    n++;
    writeFileSync(join(cwd, `part${n}.txt`), "x\n");
    return { status: "failed" };
  });
  // Le faux agent rend le texte d'arrêt du SDK quand on dépasse les étapes.
  const journal = (hub.deps as any).journal;
  const finish = journal.finish.bind(journal);
  journal.finish = (id: number, status: string, text: string, cost: number) => finish(id, status, status === "failed" ? "J'ai atteint le nombre maximum d'étapes pour cette tâche. Dis-moi si je continue." : text, cost);
  const p = (await addProject(hub, { name: "longue", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Une très longue tâche en plusieurs parties" }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed");
  assert.equal(runs.length, 4, "le tour, puis 3 relances");
  assert.match(runs[1].prompt, /limite d'étapes de ce tour \(relance 1 sur 3\)/);
  assert.equal(store.dev.get(r.id)!.auto_continues, 3);
});

test("pilote automatique : version verte acceptée seule ; rouge, il s'arrête et dit pourquoi ; groupe réuni seul", async () => {
  // Tâche seule, tests verts : acceptée sans l'utilisateur (la PR ne peut pas s'ouvrir ici : pas d'origin, il le dit).
  const dir = repo("pilote");
  const { hub, store, conversation } = setup((cwd) => {
    writeFileSync(join(cwd, "app.txt"), "ligne 1\nok\n");
    return {};
  });
  const p = (await addProject(hub, { name: "pilote", path: dir, testCommand: "grep -q ok app.txt" })) as any;
  const a = startDevTask(hub, { projectId: p.id, instruction: "Ajoute la ligne ok dans app.txt" }) as any;
  store.dev.update(a.id, { autopilot: 1 });
  await until(() => store.dev.get(a.id)!.status === "accepted" && Boolean(store.dev.get(a.id)!.commit));
  await until(() => conversation.recent(OWNER_CHAT).some((m) => /Pilote automatique : Tâche dev #\d+ accepté, mais la PR n'a pas pu s'ouvrir/.test(m.text)));

  // Tests rouges même après les corrections : rien n'est gardé, la main revient à l'utilisateur.
  const dir2 = repo("pilote-rouge");
  const red = setup((cwd) => {
    writeFileSync(join(cwd, "app.txt"), "ligne 1\n");
    return {};
  });
  const p2 = (await addProject(red.hub, { name: "pilote-rouge", path: dir2, testCommand: "grep -q ok app.txt" })) as any;
  const b = startDevTask(red.hub, { projectId: p2.id, instruction: "Ajoute la ligne ok dans app.txt" }) as any;
  red.store.dev.update(b.id, { autopilot: 1 });
  await until(() => red.conversation.recent(OWNER_CHAT).some((m) => /Pilote automatique arrêté sur #\d+ .*les tests sont rouges/.test(m.text)));
  assert.equal(red.store.dev.get(b.id)!.status, "review", "pas acceptée : tu décides");
});

test("pilote automatique : groupe — sous-tâches vertes acceptées, puis réunies sur une branche, sans toi", async () => {
  const dir = repo("pilote-groupe");
  const plan = { tasks: [{ title: "A", instruction: "Écris le fichier a.txt avec A", files: ["a.txt"] }, { title: "B", instruction: "Écris le fichier b.txt avec B", files: ["b.txt"] }] };
  const { store, hub } = groupSetup(plan, (cwd, prompt) => {
    const f = prompt.match(/fichier (\w\.txt) avec (\w)/);
    if (f) writeFileSync(join(cwd, f[1]), `${f[2]}\n`);
  });
  const p = (await addProject(hub, { name: "pilote-groupe", path: dir, testCommand: "true" })) as any;
  const g = startDevGroup(hub, { projectId: p.id, instruction: "Ajoute deux fichiers au projet" }) as any;
  store.dev.updateGroup(g.id, { autopilot: 1 });
  await until(() => store.dev.group(g.id)!.status === "integrated", 30_000);
  const grp = store.dev.group(g.id)!;
  assert.ok(store.dev.groupTasks(g.id).every((t) => t.status === "accepted"));
  assert.equal(sh(dir, "show", `${grp.branch}:a.txt`), "A");
  assert.equal(sh(dir, "show", `${grp.branch}:b.txt`), "B");
});

test("agent bloqué (« BILAN : bloqué — … ») : Clark montre ce qu'il attend, « Autoriser et reprendre » relance avec ton accord", async () => {
  const dir = repo("bloque");
  let turn = 0;
  const { hub, store, conversation, runs } = setup((cwd) => {
    turn++;
    writeFileSync(join(cwd, "a.txt"), `tour ${turn}\n`);
    return turn === 1 ? { result: "Fait en partie.\nBILAN : bloqué — accord de Camille pour modifier src/index.ts" } : { result: "Tout est branché.\nBILAN : réussi" };
  });
  const p = (await addProject(hub, { name: "bloque", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Branche le mode vision" }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed");
  assert.equal(store.dev.get(r.id)!.blocked_on, "accord de Camille pour modifier src/index.ts");
  // Une tâche bloquée avant la colonne blocked_on : ce qu'attend l'agent est relu dans l'erreur au démarrage.
  store.dev.update(r.id, { blocked_on: null });
  new DevStore(store.db);
  assert.equal(store.dev.get(r.id)!.blocked_on, "accord de Camille pour modifier src/index.ts");
  assert.match(conversation.messagesOf(conversation.current(1)).map((m) => m.text).join("\n"), /en pause .*Autoriser et reprendre/);

  const before = runs.length;
  assert.equal(unblockDevTask(hub, r.id), "done");
  await until(() => runs.length > before);
  assert.match(runs.at(-1)!.prompt, /[Ll]'utilisateur donne son accord pour : modifier src\/index\.ts\. C'est autorisé, même hors des fichiers prévus/);
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(store.dev.get(r.id)!.blocked_on, null);
  assert.equal(store.dev.get(r.id)!.error, null);
  assert.equal(unblockDevTask(hub, r.id), "already", "plus rien à autoriser");
});


test("binôme : le relecteur reçoit les vrais tests de Clark et les règles du projet (AGENTS.md)", async () => {
  const { crossReviewPrompt, testsForReview, planCritiquePrompt } = await import("../src/dev/binome.ts");
  const { devPrompt } = await import("../src/dev/runner.ts");
  const base = { id: 7, title: "Vision", instruction: "Branche la vision", summary: null, worktree: "/w", rounds: 2 };
  assert.match(testsForReview({ tests: JSON.stringify({ ok: true, round: 2 }), rounds: 2 }), /tous verts/);
  assert.match(testsForReview({ tests: JSON.stringify({ ok: false, output: "✖ adresse interne", round: 2 }), rounds: 2 }), /EN ÉCHEC[\s\S]*adresse interne/);
  assert.match(testsForReview({ tests: JSON.stringify({ ok: true, round: 1 }), rounds: 2 }), /pas lancés par Clark sur cette version/, "tests d'une version précédente");
  assert.match(testsForReview({ tests: null, rounds: 2 }), /Ne prends pas pour acquis/);

  const prompt = crossReviewPrompt({ ...base, tests: JSON.stringify({ ok: false, output: "boom", round: 2 }) }, "diff", "claude", 1, []);
  assert.match(prompt, /AGENTS\.md[\s\S]*point bloquant/);
  assert.match(prompt, /EN ÉCHEC/);
  assert.match(prompt, /appelants de ce qui change/);
  assert.match(planCritiquePrompt("clark", "/w", "x", "{}", "claude"), /AGENTS\.md/);
  const author = devPrompt({ ...base, branch: "b" } as any, "clark", "main", "npm test");
  assert.match(author, /AGENTS\.md/);
  assert.match(author, /modifie-le et signale-le/);
});

test("veille de la machine : le temps où le Mac dormait n'est pas du silence ; « Reprendre » relance une tâche arrêtée", async () => {
  const { createSleepWatch } = await import("../src/core/sleep.ts");
  const { resumeDevTask } = await import("../src/dev/runner.ts");
  // Le minuteur voit un trou de 10 min : une veille ; des battements réguliers n'en sont pas.
  let now = 1_000_000;
  const watch = createSleepWatch({ now: () => now, timer: false });
  now += 15_000;
  watch.tick();
  now += 10 * 60_000;
  watch.tick();
  assert.equal(watch.sleptBetween(0, now), 10 * 60_000 + 0);
  assert.equal(watch.sleptBetween(now - 60_000, now), 60_000, "seule la part de veille dans l'intervalle compte");

  // Agent silencieux depuis 2 min, mais la machine a dormi tout ce temps : pas signalé.
  process.env.CLARK_STALL_MINUTES = "1";
  try {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const conversation = new Conversation(store.db);
    const slept = { tick() {}, sleptBetween: (from: number, to: number) => to - from, stop() {} };
    const execute = (async (deps: any, taskId: number) => {
      deps.journal.setStatus(taskId, "running");
      await new Promise<void>((r) => onStop(taskId, r));
      deps.journal.finish(taskId, "failed", "Arrêté", 0);
      return { text: "Arrêté", costUsd: 0, status: "failed" };
    }) as unknown as typeof executeTask;
    const hub = createHub({ config, store, journal, conversation }, { execute, sleepWatch: slept });
    void hub.enqueue(OWNER_CHAT, "Une tâche pendant que le Mac dort", "chat", "web");
    await until(() => journal.unfinished().some((t) => t.status === "running"));
    const task = journal.unfinished()[0];
    store.db.prepare("UPDATE tasks SET updated_at = datetime('now', '-2 minutes') WHERE id = ?").run(task.id);
    hub.checkStalls();
    assert.equal(hub.stalled().length, 0, "la machine dormait");
    assert.ok(hub.sleptSinceActivity(task.id) >= 110_000);
    assert.equal(conversation.recent(OWNER_CHAT).filter((m) => /ne donne plus signe de vie/.test(m.text)).length, 0);
    hub.stopTask(task.id);
  } finally {
    delete process.env.CLARK_STALL_MINUTES;
  }

  // « Reprendre » : une tâche dev arrêtée repart dans sa copie, avec la consigne de finir.
  const dir = repo("reprise");
  let turn = 0;
  const { hub, store, runs } = setup((cwd) => {
    turn++;
    writeFileSync(join(cwd, "a.txt"), `tour ${turn}\n`);
    return turn === 1 ? { status: "failed" } : {};
  });
  const p = (await addProject(hub, { name: "reprise", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute a.txt proprement" }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed");
  const before = runs.length;
  assert.equal(await resumeDevTask(hub, r.id), "done");
  await until(() => runs.length > before);
  assert.match(runs.at(-1)!.prompt, /Reprends où tu en étais/);
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(await resumeDevTask(hub, r.id), "already");
});

test("binôme en désaccord : Clark résume, dit qui a raison, propose une retouche ; elle repart d'un clic", async () => {
  const { arbiterPrompt, parseArbiter, arbitrate, arbiterOf } = await import("../src/dev/binome.ts");
  assert.equal(parseArbiter("pas de json"), null);
  assert.equal(parseArbiter('{"summary": "", "recommendation": "accepter"}'), null);
  const parsed = parseArbiter('{"summary":"Reste la fenêtre du journal.","recommendation":"retoucher","retouch":"Suis le journal par position de lecture.","points":[{"point":"Fenêtre de 400 ko","side":"relecteur","why":"fausses récurrences"},{"point":"x","side":"???","why":""}]}');
  assert.equal(parsed?.recommendation, "retoucher");
  assert.deepEqual(parsed?.points.map((p) => p.side), ["relecteur", "entre les deux"]);
  assert.equal(parseArbiter('{"summary":"ok","recommendation":"accepter","retouch":"inutile"}')?.retouch, "", "pas de retouche si on accepte");

  const prompt = arbiterPrompt({ title: "Détection", instruction: "Fais la détection", summary: "DÉSACCORD : je garde les exemples", tests: JSON.stringify({ ok: true, round: 3 }), rounds: 3 }, [{ round: 3, approve: false, summary: "Reste un point", issues: [{ file: "src/core/improve.ts", problem: "texte libre persisté", fix: "libellés", severity: "bloquant" }], reviewer: "codex", at: "" }], "claude");
  assert.match(prompt, /DÉSACCORD : je garde les exemples/);
  assert.match(prompt, /\[bloquant\] src\/core\/improve\.ts : texte libre persisté/);
  assert.match(prompt, /tous verts/);

  // Une vraie tâche en désaccord : l'avis est rangé, puis effacé par la retouche lancée.
  const dir = repo("arbitre");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const runs: string[] = [];
  const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
    runs.push(opts.prompt);
    writeFileSync(join(opts.cwd!, "a.txt"), `v${runs.length}\n`);
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "fini", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const asked: string[] = [];
  const judge = async (p: string) => {
    asked.push(p);
    return '{"summary":"Claude a raison sur les exemples, Codex sur la fenêtre du journal.","recommendation":"retoucher","retouch":"Suis le journal par position de lecture et teste le passage de minuit.","points":[{"point":"Fenêtre de 400 ko","side":"relecteur","why":"fausses récurrences"}]}';
  };
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake }, judge });
  const p = (await addProject(hub, { name: "arbitre", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute a.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  store.dev.update(r.id, { reviewer: "codex", review_state: "disagree", review_rounds: 3 });
  assert.equal(await arbitrate(hub, r.id), true);
  const a = arbiterOf(store.dev.get(r.id)!);
  assert.equal(a?.recommendation, "retoucher");
  assert.match(a?.retouch ?? "", /position de lecture/);
  assert.equal(asked.length, 1);

  assert.equal(retouchDevTask(hub, r.id, a!.retouch), "done");
  assert.equal(store.dev.get(r.id)!.arbiter, null, "nouvel essai : l'ancien avis disparaît");
  await until(() => runs.length >= 2);
  assert.match(runs.at(-1)!, /Suis le journal par position de lecture/);
  // Plus en désaccord : pas d'avis possible.
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(await arbitrate(hub, r.id), false);
});

test("tâche arrêtée avant que sa copie soit prête : « Reprendre » la relance depuis le début, avec sa consigne", async () => {
  const { resumeDevTask } = await import("../src/dev/runner.ts");
  const dir = repo("sans-copie");
  const { hub, store, runs } = setup((cwd) => {
    writeFileSync(join(cwd, "a.txt"), "fait\n");
    return {};
  });
  const p = (await addProject(hub, { name: "sans-copie", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute a.txt avec le mot fait" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  // Comme la sous-tâche #20 : arrêtée sans point de départ (préparation interrompue).
  store.dev.update(r.id, { status: "failed", base_commit: null, error: "Copie du dépôt impossible : interrompue" });
  assert.match((retouchDevTask(hub, r.id, "reprends") as any).error, /jamais été préparée/, "une retouche sur rien est refusée");
  const before = runs.length;
  assert.equal(await resumeDevTask(hub, r.id), "done");
  await until(() => runs.length > before);
  assert.match(runs.at(-1)!.prompt, /Consigne de [Ll]'utilisateur : Ajoute a\.txt avec le mot fait/, "l'agent reçoit sa consigne");
  assert.doesNotMatch(runs.at(-1)!.prompt, /Reprends où tu en étais/);
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.ok(store.dev.get(r.id)!.base_commit, "copie recréée, avec son point de départ");
});

test("dépendances : une sous-tâche dont la dépendance a été fusionnée en « squash » (avec une retouche) démarre sans conflit", async () => {
  const dir = repo("squash");
  let n = 0;
  const { hub, store } = setup((cwd, prompt) => {
    n++;
    // La consigne d'une tâche cite celles dont elle dépend : on regarde la plus récente d'abord.
    if (/Consigne de l'utilisateur : Tâche C/.test(prompt)) writeFileSync(join(cwd, "c.txt"), "C\n");
    else if (/Consigne de l'utilisateur : Tâche B/.test(prompt)) writeFileSync(join(cwd, "b.txt"), "B\n");
    else writeFileSync(join(cwd, "app.txt"), "ligne 1\nA\n");
    return {};
  });
  const p = (await addProject(hub, { name: "squash", path: dir })) as any;
  const a = startDevTask(hub, { projectId: p.id, instruction: "Tâche A : complète app.txt" }) as any;
  await until(() => store.dev.get(a.id)!.status === "review");
  assert.equal(await acceptDevTask(hub, a.id), "done");
  const b = startDevTask(hub, { projectId: p.id, instruction: "Tâche B : ajoute b.txt", dependsOn: [a.id] }) as any;
  await until(() => store.dev.get(b.id)!.status === "review");
  assert.equal(await acceptDevTask(hub, b.id), "done");

  // La PR de A est fusionnée sur main en « squash », avec une retouche faite sur GitHub (même fichier, même ligne).
  writeFileSync(join(dir, "app.txt"), "ligne 1\nA (corrigé)\n");
  sh(dir, "-c", "core.hooksPath=/dev/null", "commit", "-qam", "A (#1)");
  store.dev.update(a.id, { pr_status: JSON.stringify({ state: "MERGED" }) });

  const c = startDevTask(hub, { projectId: p.id, instruction: "Tâche C : ajoute c.txt", dependsOn: [b.id] }) as any;
  await until(() => ["review", "failed"].includes(store.dev.get(c.id)!.status));
  const t = store.dev.get(c.id)!;
  assert.equal(t.status, "review", t.error ?? "");
  assert.equal(readFileSync(join(t.worktree, "app.txt"), "utf8"), "ligne 1\nA (corrigé)\n", "la version fusionnée de A est gardée");
  assert.equal(readFileSync(join(t.worktree, "b.txt"), "utf8"), "B\n", "le travail de B est là");
  assert.equal(readFileSync(join(t.worktree, "c.txt"), "utf8"), "C\n");
  assert.ok(n >= 3);
});

test("agent silencieux : un tour de fond est noté sans notification, une demande de l'utilisateur le prévient", async () => {
  process.env.CLARK_STALL_MINUTES = "1";
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (deps: any, taskId: number) => {
    deps.journal.setStatus(taskId, "running");
    await new Promise<void>((r) => onStop(taskId, r));
    deps.journal.finish(taskId, "failed", "Arrêté", 0);
    return { text: "Arrêté", costUsd: 0, status: "failed" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const kindFor = async (chat: number, source: string) => {
    void hub.enqueue(chat, "Un tour qui ne bouge plus", "chat", source);
    await until(() => journal.unfinished().some((t) => t.status === "running" && t.chat_id === chat));
    const t = journal.unfinished().find((x) => x.chat_id === chat)!;
    store.db.prepare("UPDATE tasks SET updated_at = datetime('now', '-2 minutes') WHERE id = ?").run(t.id);
    hub.checkStalls();
    const m = conversation.recent(OWNER_CHAT).filter((x) => /ne donne plus signe de vie/.test(x.text)).at(-1);
    hub.stopTask(t.id);
    await until(() => journal.get(t.id)!.status === "failed");
    return m?.kind;
  };
  assert.equal(await kindFor(0, "clark"), "quiet", "tour de veille : pas de notification");
  assert.equal(await kindFor(5_000_001, "automation:Veille du soir"), "quiet");
  assert.equal(await kindFor(OWNER_CHAT, "web"), "stalled", "ta demande : tu es prévenu");
  delete process.env.CLARK_STALL_MINUTES;
});

test("relecture croisée : un « approuvé » avec un point important ou bloquant n'est pas une approbation", async () => {
  const { parseReview } = await import("../src/dev/binome.ts");
  const verdict = (severity: string) => parseReview(JSON.stringify({ approve: true, summary: "Ok", issues: [{ file: "a.ts", problem: "souci", fix: "corrige", severity }] }))!;
  assert.equal(verdict("bloquant").approve, false);
  assert.equal(verdict("important").approve, false);
  assert.equal(verdict("mineur").approve, true);
  assert.equal(parseReview(JSON.stringify({ approve: true, summary: "Ok", issues: [] }))!.approve, true);
  // 15 remarques mineures puis un point bloquant : la gravité se juge sur toute la liste, et le bloquant reste affiché.
  const many = [...Array.from({ length: 15 }, (_, k) => ({ problem: `détail ${k}`, severity: "mineur" })), { problem: "faille", severity: "bloquant" }];
  const v = parseReview(JSON.stringify({ approve: true, summary: "Ok", issues: many }))!;
  assert.equal(v.approve, false);
  assert.equal(v.issues.length, 15);
  assert.equal(v.issues[0].problem, "faille");
});

test("pilote automatique : le groupe ne se réunit pas tant qu'une sous-tâche finit d'être acceptée (commit pas encore fait)", async () => {
  const { autopilotGroup } = await import("../src/dev/autopilot.ts");
  const { startAccepting, doneAccepting } = await import("../src/dev/accepting.ts");
  const store = new Store(":memory:");
  const pid = store.dev.addProject({ name: "p", path: "/tmp/p", baseBranch: "main" });
  const gid = store.dev.createGroup({ projectId: pid, title: "G", instruction: "x", engine: null, planWorktree: "/tmp/w" });
  store.dev.updateGroup(gid, { status: "running", autopilot: 1 });
  const ids = ["A", "B"].map((title) => {
    const id = store.dev.create({ projectId: pid, title, instruction: title, engine: null, branch: `b-${title}`, worktree: `/tmp/${title}`, status: "accepted" });
    store.dev.setGroup(id, gid);
    return id;
  });
  let integrated = 0;
  const deps = { accept: async () => "done", integrate: async () => (integrated++, "already"), draft: () => null, openPr: async () => undefined };
  const hub = { deps: { store } } as any;
  startAccepting(ids[0]);
  await autopilotGroup(hub, gid, deps);
  assert.equal(integrated, 0, "A n'a pas encore son commit : pas de réunion");
  doneAccepting(ids[0]);
  await autopilotGroup(hub, gid, deps);
  assert.equal(integrated, 1, "A a fini : la réunion part");
});

test("binôme en relais : deux plans, plan commun validé, Claude puis Codex écrivent dans la même copie, vérification, un seul diff", async () => {
  const dir = repo("duo");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const calls: { engine: string; kind: string; access?: string; cwd?: string; resume?: string }[] = [];
  const verifyAnswer = "VERDICT : à corriger\n- b.txt : il manque la fin de ligne";
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      const p = opts.prompt;
      const kind = (p.match(/^\[Binôme — ([^\]]+)\]/)?.[1] ?? "?").replace(/^ton plan$/, "plan");
      calls.push({ engine, kind, access: opts.access, cwd: opts.cwd, resume: opts.resume });
      let text = "";
      if (kind === "plan") text = `Plan de ${engine} : a.txt puis b.txt.`;
      else if (kind === "plan commun") text = "PLAN COMMUN : écrire a.txt puis b.txt\nPART CLAUDE : a.txt\nPART CODEX : b.txt, et relire a.txt\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : aucune";
      else if (kind === "validation du plan commun") text = "ACCORD\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : aucune";
      else if (kind === "premier relais") {
        writeFileSync(join(opts.cwd!, "a.txt"), "A\n");
        text = "CARNET : a.txt écrit.\nBILAN : réussi";
      } else if (kind === "second relais") {
        // Codex voit le travail de Claude dans la même copie, et l'améliore.
        assert.equal(readFileSync(join(opts.cwd!, "a.txt"), "utf8"), "A\n");
        writeFileSync(join(opts.cwd!, "a.txt"), "A!\n");
        writeFileSync(join(opts.cwd!, "b.txt"), "B");
        text = "CARNET : b.txt écrit, a.txt complété.\nBILAN : bloqué — suite complète non vérifiée, accès au dossier refusé par l’environnement";
      } else if (kind === "vérification du travail intégré") {
        assert.match(p, /b\.txt/, "la vérification voit le diff complet");
        text = verifyAnswer;
      } else if (kind === "dernier relais") {
        writeFileSync(join(opts.cwd!, "b.txt"), "B\n");
        text = "CARNET : fin de ligne ajoutée à b.txt.\nBILAN : réussi";
      }
      deps.store.setSession(deps.journal.get(taskId).chat_id, `session-${engine}-${calls.length}`);
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  const p = (await addProject(hub, { name: "duo", path: dir, testCommand: "test -f a.txt && test -f b.txt" })) as any;

  hub.setConnection("codex", { ready: false, account: null, problem: "pas connecté" });
  assert.match((startDevTask(hub, { projectId: p.id, instruction: "Ajoute deux fichiers au projet", duo: true }) as any).error, /Codex/);
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });

  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute deux fichiers au projet", duo: true }) as any;
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);

  assert.deepEqual(
    calls.map((c) => `${c.kind}:${c.engine}:${c.access ?? "write"}`),
    [
      "plan:claude:read",
      "plan:codex:read",
      "plan commun:claude:read",
      "validation du plan commun:codex:read",
      "premier relais:claude:write",
      "second relais:codex:write",
      "vérification du travail intégré:claude:read",
      "dernier relais:claude:write",
    ],
  );
  assert.equal(new Set(calls.map((c) => c.cwd)).size, 1, "une seule copie pour tous");
  // Chacun reprend sa propre conversation : Codex ne reçoit jamais la session de Claude.
  assert.ok(calls.filter((c) => c.engine === "codex" && c.resume).every((c) => c.resume!.startsWith("session-codex")));
  const t = store.dev.get(r.id)!;
  assert.equal(t.blocked_on, null);
  assert.equal(JSON.parse(t.tests!).ok, true);
  assert.equal(readFileSync(join(t.worktree, "a.txt"), "utf8"), "A!\n");
  assert.equal(readFileSync(join(t.worktree, "b.txt"), "utf8"), "B\n");
  const view = (await import("../src/dev/duo.ts")).duoView(t)!;
  assert.equal(view.phase, "done");
  assert.match(view.plan!, /^PLAN COMMUN/);
  assert.deepEqual(view.notebook.map((e) => e.who), ["Claude", "Codex", "Claude", "Codex", "Claude", "Claude"]);
  assert.ok(!existsSync(join(t.worktree, "CARNET.md")), "le carnet n'est pas dans la copie");
  assert.ok(conversation.recent(OWNER_CHAT).some((m) => /Binôme, tâche dev #\d+ prête à relire .*2 relais de Claude et 1 de Codex/.test(m.text)));
});

test("binôme en relais vérifié « prêt » : les tests de Clark portent sur la version rendue, pas sur le tour d'avant", async () => {
  const dir = repo("duo-pret");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
    const kind = (opts.prompt.match(/^\[Binôme — ([^\]]+)\]/)?.[1] ?? "?").replace(/^ton plan$/, "plan");
    let text = "";
    if (kind === "plan commun") text = "PLAN COMMUN : écrire a.txt\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : aucune";
    else if (kind === "validation du plan commun") text = "ACCORD\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : aucune";
    else if (kind === "premier relais" || kind === "second relais") {
      writeFileSync(join(opts.cwd!, "a.txt"), "A\n");
      text = "CARNET : a.txt.\nBILAN : réussi";
    } else if (kind === "vérification du travail intégré") text = "VERDICT : prêt";
    else text = "Plan : a.txt.";
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake } });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const p = (await addProject(hub, { name: "duo-pret", path: dir, testCommand: "test -f a.txt" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute a.txt", duo: true }) as any;
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
  const t = store.dev.get(r.id)!;
  const tests = JSON.parse(t.tests!);
  assert.equal(tests.ok, true);
  assert.equal(tests.round, t.rounds, "le tour de vérification compte : les tests sont relancés sur la version rendue");
});

test("binôme en relais : une question de produit arrête avant le code ; la réponse part dans le plan", async () => {
  const dir = repo("duo-question");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: string[] = [];
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      const p = opts.prompt;
      prompts.push(p);
      const kind = p.match(/^\[Binôme — ([^\]]+)\]/)?.[1] ?? "?";
      let text = "BILAN : réussi";
      if (kind === "plan commun") text = "PLAN COMMUN : un fichier\nPART CLAUDE : le fichier\nPART CODEX : les tests\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : Le fichier doit-il s'appeler x.txt ou y.txt ?";
      else if (kind === "validation du plan commun") text = "ACCORD\nQUESTION POUR L'UTILISATEUR : aucune";
      else if (kind === "vérification du travail intégré") text = "VERDICT : prêt";
      else if (kind === "premier relais") writeFileSync(join(opts.cwd!, "y.txt"), "ok\n");
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const p = (await addProject(hub, { name: "duo-question", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier au projet", duo: true }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed", 30_000);
  assert.match(store.dev.get(r.id)!.blocked_on ?? "", /x\.txt ou y\.txt/);
  assert.ok(!prompts.some((x) => x.startsWith("[Binôme — premier relais]")), "pas de code avant la réponse");

  assert.equal(retouchDevTask(hub, r.id, "y.txt"), "done");
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
  assert.match(prompts.find((x) => x.startsWith("[Binôme — premier relais]"))!, /Réponse de [Ll]'utilisateur à votre question : y\.txt/);
  assert.equal(store.dev.get(r.id)!.blocked_on, null);
});

test("fil d'une tâche : une question obtient une réponse sans toucher la copie ; un message attend le prochain tour", async () => {
  const dir = repo("fil");
  const { hub, store, runs } = setup((cwd, prompt) => {
    if (prompt.startsWith("[Question de l'utilisateur")) return { result: "J'ai choisi un fichier séparé pour garder app.txt court." };
    writeFileSync(join(cwd, "hello.txt"), "hello\n");
    return { result: "J'ai ajouté hello.txt.\nBILAN : réussi" };
  });
  const p = (await addProject(hub, { name: "fil", path: dir })) as any;
  const { askDevTask, noteDevTask, takePendingMessages, readThread } = await import("../src/dev/thread.ts");
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier hello.txt au projet" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.deepEqual(readThread(store.dev.get(r.id)!).map((e) => [e.who, e.kind, e.text]), [["claude", "synthese", "J'ai ajouté hello.txt."]], "la synthèse de l'agent, sans la ligne BILAN");

  const rounds = store.dev.get(r.id)!.rounds;
  assert.equal(askDevTask(hub, r.id, "Pourquoi un fichier séparé ?"), "done");
  await until(() => readThread(store.dev.get(r.id)!).some((e) => e.kind === "reponse"));
  const t = store.dev.get(r.id)!;
  assert.equal(t.status, "review", "une question ne relance rien");
  assert.equal(t.rounds, rounds, "pas de nouveau tour sur la copie");
  assert.equal(runs.at(-1)!.cwd, t.worktree, "l'agent lit la copie de la tâche");
  const thread = readThread(t);
  assert.deepEqual(thread.slice(1).map((e) => [e.who, e.kind, Boolean(e.pending)]), [["toi", "question", false], ["claude", "reponse", false]]);
  assert.match(thread.at(-1)!.text, /fichier séparé/);

  // Pendant le travail : le message est gardé, puis part une seule fois avec le tour suivant.
  assert.ok("error" in (noteDevTask(hub, r.id, "Garde le style du projet") as any), "rien à attendre : la tâche ne travaille pas");
  store.dev.update(r.id, { status: "working" });
  assert.equal(noteDevTask(hub, r.id, "Garde le style du projet"), "done");
  assert.match(takePendingMessages(hub, r.id)!, /Messages de [Ll]'utilisateur pendant le travail[\s\S]*- Garde le style du projet/);
  assert.equal(takePendingMessages(hub, r.id), null, "transmis une seule fois");
  store.dev.update(r.id, { status: "review" });
});

test("binôme en relais : « Laisse-les choisir » n'est pas une réponse, et la fin dépose une synthèse dans le fil", async () => {
  const dir = repo("duo-choix");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: string[] = [];
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      const p = opts.prompt;
      prompts.push(p);
      const kind = p.match(/^\[Binôme — ([^\]]+)\]/)?.[1] ?? "?";
      let text = "CARNET : fait.\nBILAN : réussi";
      if (kind === "plan commun") text = "PLAN COMMUN : un fichier\nPART CLAUDE : le fichier\nPART CODEX : relire\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : x.txt ou y.txt ?";
      else if (kind === "validation du plan commun") text = "ACCORD\nQUESTION POUR L'UTILISATEUR : aucune";
      else if (kind === "vérification du travail intégré") text = "VERDICT : prêt";
      else if (kind === "premier relais") writeFileSync(join(opts.cwd!, "x.txt"), "ok\n");
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const p = (await addProject(hub, { name: "duo-choix", path: dir })) as any;
  assert.ok(p.ok, JSON.stringify(p));
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier au projet", duo: true }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed", 30_000);
  assert.equal(unblockDevTask(hub, r.id), "done");
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
  const { duoView } = await import("../src/dev/duo.ts");
  const { readThread } = await import("../src/dev/thread.ts");
  const t = store.dev.get(r.id)!;
  const view = duoView(t)!;
  assert.ok(view.notebook.some((e) => e.text === "L'utilisateur vous laisse choisir."));
  assert.ok(!view.notebook.some((e) => /Réponse de [Ll]'utilisateur/.test(e.text)), "aucune fausse réponse dans le carnet");
  assert.match(prompts.find((x) => x.startsWith("[Binôme — premier relais]"))!, /Pas de préférence : choisissez/);
  assert.equal(view.phase, "done");
  const synth = readThread(t).find((e) => e.kind === "synthese")!;
  assert.equal(synth.who, "clark");
  assert.match(synth.text, /Ce qui a changé : 1 fichier \(\+1 −0\) : x\.txt[\s\S]*Testé :[\s\S]*À décider :/);
});

test("binôme fini : une retouche est un tour ordinaire et la tâche revient « à relire »", async () => {
  const dir = repo("duo-retouche");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      const kind = opts.prompt.match(/^\[Binôme — ([^\]]+)\]/)?.[1] ?? "retouche";
      let text = "CARNET : fait.\nBILAN : réussi";
      if (kind === "plan commun") text = "PLAN COMMUN : un fichier\nPART CLAUDE : le fichier\nPART CODEX : relire\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : aucune";
      else if (kind === "validation du plan commun") text = "ACCORD\nQUESTION POUR L'UTILISATEUR : aucune";
      else if (kind === "vérification du travail intégré") text = "VERDICT : prêt";
      else if (kind === "premier relais") writeFileSync(join(opts.cwd!, "x.txt"), "ok\n");
      else if (kind === "retouche") text = "Rien à changer.\nBILAN : réussi";
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const p = (await addProject(hub, { name: "duo-retouche", path: dir })) as any;
  assert.ok(p.ok, JSON.stringify(p));
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier au projet", duo: true }) as any;
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
  assert.equal(retouchDevTask(hub, r.id, "j'accepte, rien à retoucher"), "done");
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
});

test("binôme fini puis accepté : la suite demandée dans le fil est un seul tour du dernier auteur, pas un nouveau binôme", async () => {
  const dir = repo("duo-rouvert");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const kinds: string[] = [];
  const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
    const kind = opts.prompt.match(/^\[Binôme — ([^\]]+)\]/)?.[1] ?? "tour ordinaire";
    kinds.push(kind);
    let text = "CARNET : fait.\nBILAN : réussi";
    if (kind === "plan commun") text = "PLAN COMMUN : un fichier\nDÉSACCORDS : aucun\nQUESTION POUR L'UTILISATEUR : aucune";
    else if (kind === "validation du plan commun") text = "ACCORD\nQUESTION POUR L'UTILISATEUR : aucune";
    else if (kind === "vérification du travail intégré") text = "VERDICT : prêt";
    else if (kind === "premier relais") writeFileSync(join(opts.cwd!, "x.txt"), "ok\n");
    else if (kind === "tour ordinaire") {
      writeFileSync(join(opts.cwd!, "x.txt"), "plus gros\n");
      text = "Point agrandi.\nBILAN : réussi";
    }
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake } });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const p = (await addProject(hub, { name: "duo-rouvert", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier au projet", duo: true }) as any;
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
  assert.equal(await acceptDevTask(hub, r.id), "done");
  const before = kinds.length;
  assert.equal(await messageDevTask(hub, r.id, "mets le point un peu plus gros"), "done");
  await until(() => store.dev.get(r.id)!.status === "review", 30_000);
  assert.deepEqual(kinds.slice(before), ["tour ordinaire"], "ni plans, ni plan commun, ni relais");
  const t = store.dev.get(r.id)!;
  assert.equal(readFileSync(join(t.worktree, "x.txt"), "utf8"), "plus gros\n");
  assert.equal(readThread(t).filter((e) => e.who === "toi" && e.text === "mets le point un peu plus gros").length, 1, "le message n'est pas en double");
});

test("précision pendant le tour : glissée dans le tour en cours de l'agent, pas reportée au tour suivant", async () => {
  const dir = repo("en-cours");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const got: string[] = [];
  let turns = 0;
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    turns++;
    // Comme les vrais moteurs : la tâche de premier niveau accepte les messages pendant le tour.
    const off = onSteer(taskId, async (text) => (got.push(text), true));
    await until(() => got.length > 0 || turns > 1, 10_000);
    off();
    writeFileSync(join(opts.cwd!, "titre.txt"), got.length ? "bleu\n" : "rouge\n");
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "Fait.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const p = (await addProject(hub, { name: "en-cours", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un titre" }) as any;
  await until(() => store.dev.get(t.id)!.status === "working" && journal.unfinished().some((x) => canSteer(x.id)));
  assert.equal(await messageDevTask(hub, t.id, "ah, et garde le titre en bleu"), "done");
  await until(() => store.dev.get(t.id)!.status === "review");
  assert.equal(turns, 1, "un seul tour : la précision est entrée dedans");
  assert.match(got[0], /^\[Message de [Ll]'utilisateur pendant que tu travailles\]\nah, et garde le titre en bleu/);
  const thread = readThread(store.dev.get(t.id)!);
  assert.ok(thread.some((e) => e.who === "toi" && e.text === "ah, et garde le titre en bleu" && !e.pending), "dans le fil, sans attendre un tour suivant");
  assert.equal(readFileSync(join(store.dev.get(t.id)!.worktree, "titre.txt"), "utf8"), "bleu\n");
});

test("accords automatiques : un blocage technique (git illisible) n'est pas relancé en boucle ; une vraie demande d'accord l'est", async () => {
  const before = process.env.CLARK_AUTO_ACCORDS;
  process.env.CLARK_AUTO_ACCORDS = "tout";
  try {
    for (const [reason, expectTurns] of [
      ["métadonnées Git inaccessibles techniquement depuis cette copie", 1],
      ["il me faut ton accord pour modifier package.json", 2],
    ] as const) {
      const dir = repo(`accords-${expectTurns}`);
      const store = new Store(":memory:");
      const journal = new TaskJournal(store.db);
      const conversation = new Conversation(store.db);
      let turns = 0;
      const execute = (async (deps: any, taskId: number) => {
        turns++;
        const text = turns === 1 || expectTurns === 1 ? `Je ne peux pas continuer.\nBILAN : bloqué — ${reason}` : "Fait.\nBILAN : réussi";
        deps.journal.finish(taskId, "done", text, 0);
        return { text, costUsd: 0, status: "done" };
      }) as unknown as typeof executeTask;
      const hub = createHub({ config, store, journal, conversation }, { execute });
      const p = (await addProject(hub, { name: `accords-${expectTurns}`, path: dir })) as any;
      const t = startDevTask(hub, { projectId: p.id, instruction: "Change le titre" }) as any;
      await until(() => ["failed", "review"].includes(store.dev.get(t.id)!.status) && journal.unfinished().length === 0, 20_000);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(turns, expectTurns, reason);
      if (expectTurns === 1) {
        const now = store.dev.get(t.id)!;
        assert.equal(now.status, "failed");
        const last = readThread(now).filter((e) => e.who === "clark").at(-1)!;
        assert.match(last.text, /^Blocage technique : .*Un accord n'y change rien, je ne relance pas l'agent\.\nÀ faire : .*Réessayer de zéro/s);
      } else assert.equal(store.dev.get(t.id)!.status, "review");
    }
  } finally {
    if (before === undefined) delete process.env.CLARK_AUTO_ACCORDS;
    else process.env.CLARK_AUTO_ACCORDS = before;
  }
});

test("demande d'accord d'un agent de code : rattachée à sa tâche, pour y répondre sans quitter la tâche", async () => {
  const dir = repo("accord");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    const ok = await opts.approve({ tool: "Bash", summary: "Commande shell :\nnpm run build" });
    deps.journal.finish(taskId, "done", ok ? "Lancé." : "Rien lancé.", 0);
    return { text: ok ? "Lancé." : "Rien lancé.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const p = (await addProject(hub, { name: "accord", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Lance le build" }) as any;
  await until(() => hub.approvals().length === 1);
  const view = snapshot(hub).approvals;
  assert.deepEqual(view.map((a: any) => [a.devTask, a.summary]), [[t.id, "Commande shell :\nnpm run build"]]);
  hub.resolveApproval(hub.approvals()[0].id, true);
  await until(() => store.dev.get(t.id)!.status === "review");
});

test("mauvais projet : repéré dans ce que dit l'agent, avec le nom d'un vrai projet", () => {
  const projects = [
    { id: 1, name: "portfolio", path: "/p" },
    { id: 4, name: "clark", path: "/c" },
  ];
  assert.equal(wrongProjectIn(["Je n'écris rien.\nBILAN : bloqué — mauvais projet : portfolio"], 4, projects)?.id, 1);
  assert.equal(wrongProjectIn(["Tâche #28 : la copie ouverte est celle de clark, pas du portfolio. Je ne peux ni cloner…"], 4, projects)?.id, 1);
  assert.equal(wrongProjectIn(["Tâche #28 : la copie ouverte est celle de clark, pas du portfolio. Je ne peux ni cloner…"], 1, projects), null, "déjà sur le portfolio : surtout pas « Relancer sur clark »");
  assert.equal(wrongProjectIn(["mauvais projet : inconnu"], 4, projects), null, "un nom qu'on ne connaît pas");
  assert.equal(wrongProjectIn(["J'ai mis à jour la page portfolio du site."], 4, projects), null, "un mot du métier, pas un dépôt");
  assert.equal(wrongProjectIn([null, undefined, ""], 4, projects), null);
});

test("changer de projet : l'agent dit « mauvais projet », Clark propose le bon, la tâche repart de zéro sur ce dépôt", async () => {
  const a = repo("projet-a");
  const b = repo("projet-b");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: { prompt: string; cwd: string }[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    prompts.push({ prompt: opts.prompt, cwd: opts.cwd! });
    // Dans la copie de « vitrine » (projet a), la consigne vise « site » (projet b) : l'agent s'arrête et le dit.
    const text = opts.prompt.includes("du dépôt « vitrine »") ? "La consigne vise l'autre dépôt.\nBILAN : bloqué — mauvais projet : site" : "Fait.\nBILAN : réussi";
    if (!opts.prompt.includes("du dépôt « vitrine »")) writeFileSync(join(opts.cwd!, "page.txt"), "ok\n");
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const pa = (await addProject(hub, { name: "vitrine", path: a })) as any;
  const pb = (await addProject(hub, { name: "site", path: b })) as any;
  const t = startDevTask(hub, { projectId: pa.id, instruction: "Sur le site, corrige la page d'accueil" }) as any;
  await until(() => ["review", "failed"].includes(store.dev.get(t.id)!.status));
  assert.match(prompts[0].prompt, /Projets de [Ll]'utilisateur dans Clark, autres que celui-ci : « site »/);
  const first = store.dev.get(t.id)!;
  const view = snapshot(hub).dev.tasks.find((x: any) => x.id === t.id);
  assert.deepEqual(view?.suggestProject, { id: pb.id, name: "site" });

  assert.deepEqual(await moveDevTask(hub, t.id, pa.id), { error: "La tâche est déjà sur vitrine." });
  assert.equal(await moveDevTask(hub, t.id, pb.id), "done");
  await until(() => store.dev.get(t.id)!.status === "review" && prompts.length === 2);
  const moved = store.dev.get(t.id)!;
  assert.equal(moved.project_id, pb.id);
  assert.ok(moved.worktree !== first.worktree && !existsSync(first.worktree), "la copie de l'ancien dépôt est retirée");
  assert.equal(realpathSync(sh(moved.worktree, "rev-parse", "--path-format=absolute", "--git-common-dir").trim()), realpathSync(join(b, ".git")), "la nouvelle copie vient du dépôt « site »");
  assert.match(prompts[1].prompt, /du dépôt « site »/);
  assert.equal(snapshot(hub).dev.tasks.find((x: any) => x.id === t.id)?.suggestProject, null, "plus rien à proposer");
  assert.ok(JSON.parse(moved.thread ?? "[]").some((e: any) => /déplacée de vitrine vers site/.test(e.text)), "la discussion le dit");
});

test("changer de projet : un tour resté « en cours » sans agent derrière ne bloque pas", async () => {
  const a = repo("orphelin-a");
  const b = repo("orphelin-b");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  let calls = 0;
  const execute = (async (deps: any, taskId: number) => {
    calls++;
    // Premier tour : le moteur tombe sans fermer son tour (il reste « en cours » dans le journal).
    if (calls === 1) throw new Error("moteur tombé");
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "Fait.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const pa = (await addProject(hub, { name: "un", path: a })) as any;
  const pb = (await addProject(hub, { name: "deux", path: b })) as any;
  const t = startDevTask(hub, { projectId: pa.id, instruction: "Une consigne" }) as any;
  await until(() => store.dev.get(t.id)!.status === "failed");
  assert.equal(await moveDevTask(hub, t.id, pb.id), "done");
  await until(() => store.dev.get(t.id)!.status === "review");
  assert.equal(store.dev.get(t.id)!.project_id, pb.id);
});

test("changer de projet : deux clics pendant l'arrêt, un seul déplacement", async () => {
  const a = repo("double-a");
  const b = repo("double-b");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (deps: any, taskId: number) => {
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "Fait.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const pa = (await addProject(hub, { name: "un", path: a })) as any;
  const pb = (await addProject(hub, { name: "deux", path: b })) as any;
  const t = startDevTask(hub, { projectId: pa.id, instruction: "Une consigne" }) as any;
  await until(() => store.dev.get(t.id)!.status === "review");
  const [r1, r2] = await Promise.all([moveDevTask(hub, t.id, pb.id), moveDevTask(hub, t.id, pb.id)]);
  assert.deepEqual([r1, r2], ["done", { error: "Le changement de projet est déjà en cours." }]);
  await until(() => store.dev.get(t.id)!.status === "review");
  assert.equal(JSON.parse(store.dev.get(t.id)!.thread ?? "[]").filter((e: any) => /déplacée/.test(e.text)).length, 1);
});

test("question d'un agent arrêté ou fini : elle n'attend plus de réponse et disparaît", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const hub = createHub({ config, store, journal, conversation }, { execute: (async () => ({ text: "", costUsd: 0, status: "done" })) as unknown as typeof executeTask });
  const running = journal.create(OWNER_CHAT, "dev:1", "tour");
  journal.setStatus(running, "running");
  const done = journal.create(OWNER_CHAT, "dev:2", "tour");
  journal.finish(done, "done", "fini", 0);
  store.questions.ask({ taskId: running, question: "Je continue ?" });
  const old = store.questions.ask({ taskId: done, question: "Question d'un tour fini" });
  assert.deepEqual(hub.questions().map((q) => q.question), ["Je continue ?"]);
  assert.equal(store.questions.get(old)?.status, "expired");
});

test("agent bloqué sur une limite du bac à sable : Clark le fait finir sans, trois fois au plus, puis te demande", async () => {
  const dir = repo("bac-a-sable");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: string[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    prompts.push(opts.prompt);
    const text = "Je ne peux pas vérifier le rendu.\nBILAN : bloqué — le serveur doit être démarré hors du relais avant la vérification visuelle";
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const p = (await addProject(hub, { name: "bac", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Corrige le menu" }) as any;
  await until(() => store.dev.get(t.id)!.status === "failed");
  assert.equal(prompts.length, 4, "le tour d'origine, puis trois reprises seules");
  assert.match(prompts[1], /ne se fait pas depuis ton bac à sable, et ce n'est pas un blocage/);
  assert.match(prompts[0], /Tu ne peux ni démarrer un serveur, ni ouvrir le Terminal/);
  assert.equal(store.dev.get(t.id)!.blocked_on, "le serveur doit être démarré hors du relais avant la vérification visuelle");
  assert.equal(JSON.parse(store.dev.get(t.id)!.thread ?? "[]").filter((e: any) => /^Repris seul/.test(e.text)).length, 3);
  // « Autoriser et reprendre » : pour une limite du bac à sable, il dit de finir sans, pas « c'est autorisé ».
  assert.equal(unblockDevTask(hub, t.id), "done");
  await until(() => prompts.length === 5);
  assert.match(prompts[4], /Termine la consigne sans/);
});

test("agent bloqué, réglage Accords « tout seul » : Clark donne lui-même l'accord demandé", async () => {
  process.env.CLARK_AUTO_ACCORDS = "tout";
  try {
    const dir = repo("accord-seul");
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const conversation = new Conversation(store.db);
    const prompts: string[] = [];
    const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
      prompts.push(opts.prompt);
      const text = prompts.length === 1 ? "BILAN : bloqué — l'accord de Camille pour modifier src/utils.ts, hors du plan" : "Fait.\nBILAN : réussi";
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
    const hub = createHub({ config, store, journal, conversation }, { execute });
    const p = (await addProject(hub, { name: "accord", path: dir })) as any;
    const t = startDevTask(hub, { projectId: p.id, instruction: "Range les utilitaires" }) as any;
    await until(() => store.dev.get(t.id)!.status === "review");
    assert.match(prompts[1], /[Ll]'utilisateur donne son accord pour : modifier src\/utils\.ts, hors du plan/);
    assert.ok(JSON.parse(store.dev.get(t.id)!.thread ?? "[]").some((e: any) => /^Repris seul \(réglage Accords\)/.test(e.text)));
  } finally {
    delete process.env.CLARK_AUTO_ACCORDS;
  }
});

test("blocage qu'aucun accord ne lève (autre agent, push, autre projet) : pas de reprise seule, pas de « Autoriser »", async () => {
  process.env.CLARK_AUTO_ACCORDS = "tout";
  try {
    for (const [name, reason, expect] of [
      ["joindre", "il faut un moyen de joindre Boulon dans la tâche #43", /Demande-le à Clark dans la conversation/],
      ["pousser", "le push doit être lancé depuis le Mac", /Ouvrir une pull request/],
      ["ailleurs", "mauvais projet : autre-depot", /vise le projet « autre-depot »/],
    ] as const) {
      const dir = repo(`hors-portee-${name}`);
      const other = repo(`hors-portee-${name}-b`);
      const store = new Store(":memory:");
      const journal = new TaskJournal(store.db);
      const conversation = new Conversation(store.db);
      const prompts: string[] = [];
      const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
        prompts.push(opts.prompt);
        const text = `Rien de modifié.\nBILAN : bloqué — ${reason}`;
        deps.journal.finish(taskId, "done", text, 0);
        return { text, costUsd: 0, status: "done" };
      }) as unknown as typeof executeTask;
      const hub = createHub({ config, store, journal, conversation }, { execute });
      const p = (await addProject(hub, { name: `ici-${name}`, path: dir })) as any;
      const b = (await addProject(hub, { name: "autre-depot", path: other })) as any;
      const t = startDevTask(hub, { projectId: p.id, instruction: "Une consigne" }) as any;
      await until(() => store.dev.get(t.id)!.status === "failed");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(prompts.length, 1, `${name} : l'agent n'est pas relancé`);
      const done = store.dev.get(t.id)!;
      assert.equal(done.blocked_on, null, `${name} : rien à « autoriser »`);
      const thread = JSON.parse(done.thread ?? "[]");
      assert.ok(!thread.some((e: any) => /^Repris seul/.test(e.text)), `${name} : pas de reprise seule`);
      assert.ok(thread.some((e: any) => expect.test(e.text) && /un accord n'y change rien/i.test(e.text)), `${name} : le fil dit quoi faire`);
      if (name === "ailleurs") assert.deepEqual(snapshot(hub).dev.tasks.find((x: any) => x.id === t.id)?.suggestProject, { id: b.id, name: "autre-depot" });
    }
  } finally {
    delete process.env.CLARK_AUTO_ACCORDS;
  }
});

test("« push » sur une tâche arrêtée : Clark répond lui-même, l'agent n'est pas relancé", async () => {
  const dir = repo("push-arretee");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: string[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    prompts.push(opts.prompt);
    const text = "BILAN : bloqué — l'accord de Camille pour modifier src/utils.ts, hors du plan";
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const p = (await addProject(hub, { name: "push-arretee", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Range les utilitaires" }) as any;
  await until(() => store.dev.get(t.id)!.status === "failed");
  assert.equal(await messageDevTask(hub, t.id, "push"), "done");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(prompts.length, 1, "l'agent n'est pas relancé");
  const last = JSON.parse(store.dev.get(t.id)!.thread ?? "[]").at(-1);
  assert.equal(last.who, "clark");
  assert.match(last.text, /Pas encore publiable : l'agent est arrêté sur : modifier src\/utils\.ts/);
});

test("aperçu : la réponse rapide sait où il est", () => {
  assert.match(previewLine(null as any, { preview: null, rounds: 1 }), /pas encore démarré.*bouton « Aperçu »/);
  const rec = JSON.stringify({ status: "ready", round: 4, ready_round: 4, at: 0, url: "http://127.0.0.1:4320/", error: null, log: "" });
  assert.match(previewLine(null as any, { preview: rec, rounds: 4 }), /prêt sur la dernière version, à l'adresse http:\/\/127\.0\.0\.1:4320\//);
  assert.match(previewLine(null as any, { preview: rec, rounds: 6 }), /version précédente \(tour 4\)/);
});

test("hors de portée : ce qui se lève avec un accord n'est pas pris pour un blocage définitif", () => {
  assert.equal(outOfReach("l'accord de Camille pour modifier src/utils.ts, hors du plan", 1, []), null);
  assert.equal(outOfReach("le serveur doit être démarré hors du relais", 1, []), null);
  assert.equal(outOfReach(null, 1, []), null);
  assert.deepEqual(outOfReach("push interdit dans ce fil", 1, []), { kind: "push" });
  assert.deepEqual(outOfReach("Clark doit permettre d’envoyer un message à Boulon", 1, []), { kind: "capability" });
  assert.deepEqual(outOfReach("mauvais projet : clark", 1, [{ id: 2, name: "clark", path: "/x" }]), { kind: "project", project: { id: 2, name: "clark", path: "/x" } });
});

test("agent qui commite lui-même : accepter garde son commit (plus de « rien à garder »)", async () => {
  const dir = repo("commit-agent");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    writeFileSync(join(opts.cwd!, "note.txt"), "fait par l'agent\n");
    execFileSync("git", ["add", "note.txt"], { cwd: opts.cwd! });
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.email=a@b.c", "-c", "user.name=Agent", "commit", "-q", "-m", "Note de l'agent"], { cwd: opts.cwd! });
    deps.journal.finish(taskId, "done", "Commité.\nBILAN : réussi", 0);
    return { text: "Commité.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const p = (await addProject(hub, { name: "commit", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Ajoute une note et commite" }) as any;
  await until(() => store.dev.get(t.id)!.status === "review");
  assert.equal(await acceptDevTask(hub, t.id), "done");
  const done = store.dev.get(t.id)!;
  assert.ok(done.commit, "le commit de l'agent est gardé");
  assert.equal(sh(dir, "log", "-1", "--format=%s", done.branch), "Note de l'agent");
});

test("question pendant le travail : réponse tout de suite, à côté, sans attendre la fin du tour", async () => {
  assert.equal(isQuickQuestion("c'est push ?"), true);
  assert.equal(isQuickQuestion("Tu peux ajouter un test ?"), false, "une demande part avec le prochain tour");
  assert.equal(isQuickQuestion("ajoute un test"), false);
  const dir = repo("question-directe");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  let release!: () => void;
  const busy = new Promise<void>((r) => (release = r));
  const prompts: string[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    prompts.push(opts.prompt);
    if (opts.prompt.startsWith("[Question de l'utilisateur")) {
      deps.journal.finish(taskId, "done", "Non : rien n'est poussé, la tâche n'est pas encore acceptée.", 0);
      return { text: "Non.", costUsd: 0, status: "done" };
    }
    await busy;
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "Fait.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const p = (await addProject(hub, { name: "q", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Un long travail" }) as any;
  await until(() => store.dev.get(t.id)!.status === "working" && prompts.length === 1);
  assert.equal(await messageDevTask(hub, t.id, "c'est push ?"), "done");
  await until(() => JSON.parse(store.dev.get(t.id)!.thread ?? "[]").some((e: any) => e.kind === "reponse"));
  assert.equal(store.dev.get(t.id)!.status, "working", "le travail continue");
  assert.match(prompts[1], /Pas de PR, rien n'est poussé sur GitHub\./);
  const thread = JSON.parse(store.dev.get(t.id)!.thread ?? "[]");
  assert.deepEqual(thread.slice(-2).map((e: any) => [e.who, e.kind, Boolean(e.pending)]), [["toi", "question", false], ["claude", "reponse", false]]);
  release();
  await until(() => store.dev.get(t.id)!.status === "review");
});

test("tours qui se chevauchent : la fin du premier ne juge pas le second, encore en cours", async () => {
  const dir = repo("chevauche");
  const { hub, store, journal } = setup((cwd) => {
    writeFileSync(join(cwd, "hello.txt"), "bonjour\n");
    return { result: "Fait.\nBILAN : réussi" };
  });
  const p = (await addProject(hub, { name: "chevauche", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute hello", engine: "claude" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  const label = `dev:${r.id}`;
  // Le tour A vient de finir ; le tour B a été lancé pendant A et tourne encore (pas de résultat).
  store.dev.update(r.id, { status: "working" });
  const a = journal.create(devChat(r.id), label, "tour A");
  journal.finish(a, "done", "Fait.\nBILAN : réussi", 0);
  const b = journal.create(devChat(r.id), label, "tour B");
  await collect(hub, r.id, a);
  assert.equal(store.dev.get(r.id)!.status, "working", "la fin de A laisse B conclure : pas « l'agent n'a pas fini »");
  assert.equal(store.dev.get(r.id)!.error, null);
  // B finit : c'est lui qui conclut, avec son propre résultat.
  journal.finish(b, "done", "Tout est prêt.\nBILAN : réussi", 0);
  await collect(hub, r.id, b);
  assert.equal(store.dev.get(r.id)!.status, "review");
  assert.match(store.dev.get(r.id)!.summary ?? "", /Tout est prêt/);
});

test("un seul tour à la fois : Reprendre ou retoucher pendant que l'agent travaille est refusé, rien ne part", async () => {
  const dir = repo("occupe");
  const { hub, store, journal, runs } = setup((cwd) => {
    writeFileSync(join(cwd, "hello.txt"), "bonjour\n");
    return { result: "Fait.\nBILAN : réussi" };
  });
  const p = (await addProject(hub, { name: "occupe", path: dir })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute hello", engine: "claude" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  const before = runs.length;
  // Un tour est encore chez l'agent (dans le journal), alors que la tâche s'affiche arrêtée.
  const running = journal.create(devChat(r.id), `dev:${r.id}`, "tour en cours");
  store.dev.update(r.id, { status: "failed", error: "l'agent n'a pas fini" });
  assert.deepEqual(await resumeDevTask(hub, r.id), { error: "L'agent travaille encore sur cette tâche : attends la fin de son tour, ou arrête-le, avant de le relancer." });
  assert.match((retouchDevTask(hub, r.id, "Change le texte") as { error: string }).error, /travaille encore/);
  assert.equal(store.dev.get(r.id)!.status, "failed", "état inchangé");
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(runs.length, before, "aucun nouveau tour lancé");
  // Le tour fini, Reprendre repasse.
  journal.finish(running, "done", "Fait.\nBILAN : réussi", 0);
  assert.equal(await resumeDevTask(hub, r.id), "done");
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(runs.length, before + 1);
});

test("désaccord du binôme : Clark tranche à la place de Camille — retouche une fois, accepte, jamais « jeter »", async () => {
  const { crossReview, arbiterOf } = await import("../src/dev/binome.ts");
  const dir = repo("tranche");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
    // Le relecteur n'approuve jamais ; l'auteur écrit a.txt.
    const text = opts.prompt.startsWith("[Relecture croisée")
      ? JSON.stringify({ approve: false, summary: "Non.", issues: [{ file: "a.txt", problem: "mauvais contenu", fix: "écris B", severity: "bloquant" }] })
      : "Fait.\nBILAN : réussi";
    if (!opts.prompt.startsWith("[Relecture croisée")) writeFileSync(join(opts.cwd!, "a.txt"), "A\n");
    deps.journal.finish(taskId, "done", text, 0);
    return { text, costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  let verdict = "retoucher";
  const judge = async () =>
    JSON.stringify({ summary: "Codex a raison sur le contenu.", recommendation: verdict, retouch: verdict === "retoucher" ? "Écris B dans a.txt et ajoute un test." : "", points: [] });
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake }, judge });
  const p = (await addProject(hub, { name: "tranche", path: dir })) as any;
  assert.ok(p.ok, JSON.stringify(p));
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute a.txt" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");

  const retouched: string[] = [];
  let accepted = 0;
  const deps = {
    runTurn: async () => {},
    patchOf: async () => "",
    announce: async (text: string) => void (await hub.post(OWNER_CHAT, text, "system", "dev")),
    retouch: (_id: number, instruction: string) => (retouched.push(instruction), "done"),
    accept: async () => (accepted++, "done"),
  };
  // Dernier tour de relecture, toujours pas d'accord.
  const lastRound = async () => {
    store.dev.update(r.id, { status: "working", reviewer: "codex", review_rounds: 2, review_state: null, arbiter: null });
    await crossReview(hub, r.id, deps);
  };
  const said = () => conversation.recent(OWNER_CHAT).map((m) => m.text).join("\n");

  // 1. « Retoucher » : Clark lance lui-même sa retouche, et le dit.
  await lastRound();
  assert.deepEqual(retouched, ["Écris B dans a.txt et ajoute un test."]);
  assert.equal(store.dev.get(r.id)!.arbiter_retouches, 1);
  assert.match(said(), /J'ai tranché : Codex a raison sur le contenu\.\nJe lance moi-même la retouche/);
  assert.ok(readThread(store.dev.get(r.id)!).some((e) => e.who === "clark" && /J'ai tranché/.test(e.text)), "la décision est dans le fil de la tâche");

  // 2. Encore en désaccord après sa retouche : pas de seconde retouche, Camille décide (avec l'avis).
  await lastRound();
  assert.equal(retouched.length, 1, "une seule retouche de l'arbitre par consigne");
  assert.equal(arbiterOf(store.dev.get(r.id)!)?.recommendation, "retoucher", "l'avis reste pour Camille");
  assert.match(said(), /ne sont pas d'accord après 3 tours/);

  // 3. « Accepter » : la version est gardée (rien n'est fusionné).
  verdict = "accepter";
  await lastRound();
  assert.equal(accepted, 1);
  assert.match(said(), /j'ai accepté cette version \(rien n'est fusionné\)/);

  // 4. « Jeter » : jamais seul, Camille décide.
  verdict = "jeter";
  await lastRound();
  assert.equal(accepted, 1);
  assert.equal(store.dev.get(r.id)!.status, "review", "rien n'est jeté");
  assert.equal(arbiterOf(store.dev.get(r.id)!)?.recommendation, "jeter");

  // 5. Une consigne de Camille redonne droit à une retouche de l'arbitre.
  store.dev.update(r.id, { status: "review" });
  assert.equal(retouchDevTask(hub, r.id, "Change le contenu"), "done");
  assert.equal(store.dev.get(r.id)!.arbiter_retouches, 0);
  await until(() => store.dev.get(r.id)!.status === "review");
});

test("désaccord du binôme, réglage « Clark conseille » : il propose sa retouche, rien ne part sans Camille", async () => {
  const { crossReview, arbiterOf } = await import("../src/dev/binome.ts");
  const saved = process.env.CLARK_AUTO_ARBITRE;
  process.env.CLARK_AUTO_ARBITRE = "conseille";
  try {
    const dir = repo("conseille");
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const conversation = new Conversation(store.db);
    const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
      const review = opts.prompt.startsWith("[Relecture croisée");
      const text = review ? JSON.stringify({ approve: false, summary: "Non.", issues: [{ file: "a.txt", problem: "x", fix: "y", severity: "bloquant" }] }) : "Fait.\nBILAN : réussi";
      if (!review) writeFileSync(join(opts.cwd!, "a.txt"), "A\n");
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
    const judge = async () => JSON.stringify({ summary: "Codex a raison.", recommendation: "retoucher", retouch: "Écris B.", points: [] });
    const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake }, judge });
    const p = (await addProject(hub, { name: "conseille", path: dir })) as any;
    const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute a.txt" }) as any;
    await until(() => store.dev.get(r.id)!.status === "review");
    const retouched: string[] = [];
    store.dev.update(r.id, { status: "working", reviewer: "codex", review_rounds: 2 });
    await crossReview(hub, r.id, {
      runTurn: async () => {},
      patchOf: async () => "",
      announce: async (text: string) => void (await hub.post(OWNER_CHAT, text, "system", "dev")),
      retouch: (_id: number, instruction: string) => (retouched.push(instruction), "done"),
      accept: async () => "done",
    });
    assert.deepEqual(retouched, [], "rien ne part");
    assert.equal(arbiterOf(store.dev.get(r.id)!)?.retouch, "Écris B.");
    assert.match(conversation.recent(OWNER_CHAT).map((m) => m.text).join("\n"), /Mon avis : retoucher — une retouche est prête dans Dev/);
  } finally {
    if (saved === undefined) delete process.env.CLARK_AUTO_ARBITRE;
    else process.env.CLARK_AUTO_ARBITRE = saved;
  }
});
