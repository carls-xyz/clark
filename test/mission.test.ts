import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { delegationsOf } from "../src/core/delegation.ts";
import { runDelegation } from "../src/core/delegation-runner.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { citedTasks, deliveredOf, isStatusRequest, missionCandidates, missionReport, missionRoute, missionState, readBlockContext, remainingOf, statusReply } from "../src/dev/mission.ts";
import { addProject, messageDevTask, startDevTask } from "../src/dev/runner.ts";
import { DevStore } from "../src/dev/store.ts";
import { readThread } from "../src/dev/thread.ts";
import { previewChecksOf } from "../src/dev/preview-check.ts";
import { Store } from "../src/memory/store.ts";
import { createServer, request } from "node:http";
import { startWeb } from "../src/gateway/web.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

/**
 * Une mission confiée, retrouvée plus tard : où elle en est (lu dans les résultats, pas dans ce que dit
 * l'agent), la tâche existante réutilisée plutôt qu'une seconde copie, et « reprends » qui repart du bon
 * point, même après un redémarrage.
 */

const root = mkdtempSync(join(tmpdir(), "clark-mission-"));
process.env.CLARK_DEV_DIR = join(root, "worktrees");
after(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(name: string) {
  const dir = join(root, name);
  execFileSync("mkdir", ["-p", dir]);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "app.txt"), "ligne 1\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "départ");
  return dir;
}

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;

const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "condition jamais atteinte");
};

function setup(agent: (cwd: string, prompt: string) => { result?: string } = () => ({}), store = new Store(":memory:")) {
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: string[] = [];
  const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
    prompts.push(opts.prompt);
    const r = agent(opts.cwd!, opts.prompt);
    deps.journal.finish(taskId, "done", r.result ?? "Fait.\nBILAN : réussi", 0);
    return { text: "fini", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake } });
  return { store, journal, conversation, hub, prompts };
}

test("intention : statut ou suivi (lecture), correction (agent), travail large à deux moteurs (binôme)", () => {
  for (const s of ["Où en est la tâche du portfolio ?", "Fais-moi le point sur le formulaire", "c'est fini ?", "quel est l'état de la mission vision"]) assert.ok(isStatusRequest(s), s);
  for (const s of ["Corrige le bouton du formulaire", "Où en est le bug ? corrige-le", "Ajoute un pied de page"]) assert.ok(!isStatusRequest(s), s);
  assert.equal(missionRoute("Où en est la tâche #28 ?", { bothEngines: true }), "lecture");
  assert.equal(missionRoute("Corrige la couleur du lien survolé dans style.css", { bothEngines: true }), "agent");
  assert.equal(missionRoute("Refonte de la page projets : filtres, tri et pagination", { bothEngines: true }), "binome");
  assert.equal(missionRoute("Refonte de la page projets : filtres, tri et pagination", { bothEngines: false }), "agent", "pas de binôme sans les deux moteurs");
  assert.equal(missionRoute("Corrige le lien, en binôme", { bothEngines: true }), "binome", "demandé explicitement");
  assert.equal(missionRoute("Refonte complète, un seul agent", { bothEngines: true }), "agent");
  assert.deepEqual(citedTasks("et la tâche #28, et tâche dev 12"), [28, 12]);
});

test("reste à faire : relu dans le compte rendu de l'agent", () => {
  assert.deepEqual(remainingOf("J'ai fait le menu.\n\nReste à faire :\n- brancher le formulaire\n- vérifier sur mobile\n\nBILAN : bloqué — clé API"), ["brancher le formulaire", "vérifier sur mobile"]);
  assert.deepEqual(remainingOf("Il reste à vérifier l'aperçu."), ["vérifier l'aperçu."]);
  assert.deepEqual(remainingOf(null), []);
});

test("état : terminé, à vérifier, bloqué — tiré des résultats enregistrés, jamais de l'affirmation de l'agent", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "site", path: repo("etat") })) as any;
  const mk = (fields: Record<string, unknown>) => {
    const id = store.dev.create({ projectId: p.id, title: "Pied de page", instruction: "Ajoute un pied de page", engine: null, branch: `b-${Math.random()}`, worktree: join(root, "x"), status: "review" });
    store.dev.update(id, fields as any);
    return store.dev.get(id)!;
  };
  const diff = JSON.stringify({ files: [{ path: "a" }, { path: "b" }], added: 4, removed: 1 });

  // L'agent dit « tests verts », mais aucun test n'a tourné et le projet n'a pas de commande : à vérifier.
  const claimed = mk({ diff_stat: diff, summary: "Tout marche, les tests passent.\nBILAN : réussi" });
  const s1 = missionState(hub, claimed);
  assert.equal(s1.verdict, "à vérifier");
  assert.match(s1.todo.join(), /rien n'a été testé/);
  assert.match(s1.headline, /^2 fichiers modifiés \(\+4 −1\) · reste à vérifier/);

  store.db.prepare("UPDATE projects SET test_command = 'npm test' WHERE id = ?").run(p.id);
  const green = mk({ diff_stat: diff, tests: JSON.stringify({ ok: true, at: new Date().toISOString() }) });
  const s2 = missionState(hub, green);
  assert.equal(s2.verdict, "terminé");
  assert.deepEqual(s2.done, ["2 fichiers modifiés (+4 −1)", "tests réussis"]);
  assert.match(s2.expected ?? "", /Relis le diff et accepte/);

  const red = mk({ diff_stat: diff, tests: JSON.stringify({ ok: false, code: 1 }) });
  assert.equal(missionState(hub, red).verdict, "à vérifier");
  assert.match(missionState(hub, red).todo.join(), /tests en échec \(code 1\)/);

  const stuck = mk({ status: "failed", blocked_on: "la clé API de Stripe (STRIPE_KEY) dans .env", diff_stat: diff });
  const s3 = missionState(hub, stuck);
  assert.equal(s3.verdict, "bloqué");
  assert.match(s3.expected ?? "", /^La clé API de Stripe.*puis écris « reprends » dans le fil/);
  assert.match(missionReport(hub, stuck), /— bloqué\.\n.*\nBloqué : la clé API de Stripe/s);
});

test("bloqué puis « reprends » dans le fil : le contexte survit au redémarrage ; toujours bloqué, il dit ce qui manque", async () => {
  let turn = 0;
  const store = new Store(":memory:");
  const { hub, prompts } = setup((cwd) => {
    turn++;
    writeFileSync(join(cwd, "app.txt"), `tour ${turn}\n`);
    return turn <= 2
      ? { result: "J'ai câblé le formulaire.\n\nReste à faire :\n- envoyer le paiement de test\n- vérifier le reçu\n\nBILAN : bloqué — la clé STRIPE_KEY dans .env" }
      : { result: "Paiement de test envoyé, reçu vérifié.\nBILAN : réussi" };
  }, store);
  const p = (await addProject(hub, { name: "boutique", path: repo("boutique") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Branche le paiement Stripe du panier" }) as any;
  await until(() => store.dev.get(r.id)!.status === "failed");
  const ctx = readBlockContext(store.dev.get(r.id)!)!;
  assert.equal(ctx.cause, "la clé STRIPE_KEY dans .env");
  assert.deepEqual(ctx.remaining, ["envoyer le paiement de test", "vérifier le reçu"]);
  assert.match(readThread(store.dev.get(r.id)!).at(-1)!.text, /Bloqué : la clé STRIPE_KEY.*\nIl restait : envoyer le paiement de test ; vérifier le reçu\.\nPour débloquer : .*« reprends »/s);

  // Redémarrage : un nouveau magasin sur la même base relit le contexte.
  new DevStore(store.db);
  const before = prompts.length;
  assert.equal(await messageDevTask(hub, r.id, "C'est bon, reprends"), "done");
  await until(() => prompts.length > before);
  assert.match(prompts.at(-1)!, /Il te restait : \n- envoyer le paiement de test\n- vérifier le reçu/);
  // Le même blocage revient : Clark le dit, avec ce qui manque précisément.
  await until(() => store.dev.get(r.id)!.status === "failed");
  assert.equal(readBlockContext(store.dev.get(r.id)!)!.repeats, 1);
  assert.match(readThread(store.dev.get(r.id)!).at(-1)!.text, /Toujours bloqué après la reprise\. Il manque précisément : la clé STRIPE_KEY dans \.env/);

  const again = prompts.length;
  assert.equal(await messageDevTask(hub, r.id, "reprends"), "done");
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(prompts.length, again + 1, "un seul tour, pas de nouvelle tâche");
  assert.equal(store.dev.get(r.id)!.blocked_on, null);
});

const writes = (cwd: string) => {
  writeFileSync(join(cwd, "app.txt"), `ligne 1\nligne ${Math.random()}\n`);
  return {};
};

test("fil : « où en est-on ? » se lit dans les résultats, sans tour d'agent ; « reprends » sur une tâche à relire ne relance rien", async () => {
  const { hub, store, prompts } = setup(writes);
  const p = (await addProject(hub, { name: "vitrine", path: repo("vitrine") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un pied de page avec la date" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  const turns = prompts.length;
  assert.equal(await messageDevTask(hub, r.id, "Où en est cette tâche ?"), "done");
  assert.match(readThread(store.dev.get(r.id)!).at(-1)!.text, /^Tâche dev #\d+ \(vitrine\) : « Ajoute un pied de page avec la date » — à vérifier\./);
  assert.equal(await messageDevTask(hub, r.id, "reprends"), "done");
  assert.match(readThread(store.dev.get(r.id)!).at(-1)!.text, /^Rien n'est en pause ici\./);
  assert.equal(prompts.length, turns, "aucun agent relancé");
});

test("conversation : une mission qui a déjà sa tâche continue dedans ; un statut se lit sans agent", async () => {
  const { hub, store, journal, conversation, prompts } = setup(writes);
  const p = (await addProject(hub, { name: "portfolio", path: repo("portfolio") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Corrige le filtre des projets par technologie sur la page projets" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  const tasks = store.dev.list().length;
  const delegations = delegationsOf(store.db);

  const ask = (mission: string) => delegations.add(journal.create(OWNER_CHAT, "chat", mission), "code", mission, "portfolio");
  const statusId = ask("Où en est le filtre des projets ?");
  await runDelegation(hub, delegations.claim()!);
  assert.match(delegations.get(statusId)!.result ?? "", /^Rien lancé \(lecture directe\) : Tâche dev #\d+ \(portfolio\)/);
  assert.equal(store.dev.list().length, tasks);

  const turns = prompts.length;
  const againId = ask("Corrige le filtre des projets par technologie : garde aussi la sélection dans l'adresse");
  await runDelegation(hub, delegations.claim()!);
  assert.match(delegations.get(againId)!.result ?? "", new RegExp(`continue dans la tâche de code #${r.id}`));
  assert.equal(store.dev.list().length, tasks, "pas de seconde copie");
  await until(() => prompts.length > turns);
  assert.ok(conversation.messagesOf(conversation.current(OWNER_CHAT)).some((m) => new RegExp(`déjà sa tâche de code #${r.id}`).test(m.text)));

  // Une mission sans rapport : une nouvelle tâche.
  ask("Ajoute une page de contact avec un formulaire");
  await runDelegation(hub, delegations.claim()!);
  assert.equal(store.dev.list().length, tasks + 1);
});

test("fin de tour : le bilan factuel part dans la conversation d'où vient la mission", async () => {
  const { hub, store, journal, conversation } = setup(writes);
  const p = (await addProject(hub, { name: "blog", path: repo("blog") })) as any;
  const delegations = delegationsOf(store.db);
  const mission = "Ajoute la date de publication sous chaque article du blog";
  const parent = journal.create(OWNER_CHAT, "chat", mission);
  delegations.add(parent, "code", mission, "blog");
  await runDelegation(hub, delegations.claim()!);
  const id = store.dev.list()[0].id;
  await until(() => store.dev.get(id)!.status === "review");
  await until(() => conversation.messagesOf(conversation.current(OWNER_CHAT)).some((m) => /prête à relire/.test(m.text)));
  const told = conversation.messagesOf(conversation.current(OWNER_CHAT)).find((m) => /prête à relire/.test(m.text))!;
  assert.equal(told.task_id, parent, "rattaché à la demande d'origine");
  assert.match(told.text, /Vérifié : 1 fichier modifié/);
  assert.match(told.text, /Reste à vérifier : pas de commande de test pour ce projet/);
  assert.match(told.text, /À toi : Regarde d'abord : pas de commande de test/);
  assert.equal(p.ok, true);
});

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

test("page Dev : une mission qui a déjà sa tâche est signalée avant de lancer ; « lancer quand même » la crée", async () => {
  const { hub, store } = setup(writes);
  const p = (await addProject(hub, { name: "atelier", path: repo("atelier") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Corrige le tri des commandes par date dans le tableau" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  const port = await freePort();
  const web = await startWeb(hub, { port });
  const send = (body: unknown) =>
    new Promise<{ status: number; data: any }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/api/dev/tasks", method: "POST", headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, "Content-Type": "application/json" } }, (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(raw || "{}") }));
      });
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
  try {
    const tasks = store.dev.list().length;
    const same = await send({ projectId: p.id, instruction: "Corrige le tri des commandes par date dans le tableau de bord" });
    assert.equal(same.status, 409);
    assert.equal(same.data.existing.kind, "task");
    assert.equal(same.data.existing.id, r.id);
    const status = await send({ projectId: p.id, instruction: "Où en est le tri des commandes ?" });
    assert.equal(status.status, 409);
    assert.equal(status.data.existing.kind, "report");
    assert.equal(store.dev.list().length, tasks, "rien lancé");
    const forced = await send({ projectId: p.id, instruction: "Corrige le tri des commandes par date dans le tableau de bord", force: true });
    assert.equal(forced.status, 201);
    assert.equal(store.dev.list().length, tasks + 1);
  } finally {
    await web.close();
  }
});

test("binôme : la longueur seule ne suffit pas ; une liste de petites corrections reste pour un agent", () => {
  const both = { bothEngines: true };
  const long = `Corrige le lien du pied de page. ${"Il doit pointer vers la page contact et rester souligné au survol, comme les autres liens du site. ".repeat(6)}`;
  assert.ok(long.split(/\s+/).length >= 80);
  assert.equal(missionRoute(long, both), "agent", "80 mots d'une seule correction");
  const checklist = "Petites retouches :\n- corrige la faute dans le titre\n- renomme le bouton Envoyer\n- aligne le logo\n- change la couleur du lien\n- retire l'espace en trop";
  assert.equal(missionRoute(checklist, both), "agent", "quatre puces ou plus, toutes courtes");
  const big = `Nouvelle page de réservation, en plusieurs parties :\n${Array.from({ length: 5 }, (_, i) => `- partie ${i + 1} : le formulaire de réservation avec ses champs, la validation côté client et côté serveur, les messages d'erreur clairs et l'enregistrement en base, puis l'envoi d'un récapitulatif par mail au client avec les détails`).join("\n")}`;
  assert.equal(missionRoute(big.replace("Nouvelle page", "Ajoute une page"), both), "binome", "long et fait de parties substantielles");
  assert.equal(missionRoute("Refonte de la page projets", both), "binome", "l'ampleur dite");
  assert.equal(missionRoute("Refonte de la page projets", { bothEngines: false }), "agent");
});

test("mission : deux tâches ressemblent autant à la demande, Clark demande laquelle au lieu de prendre la première", async () => {
  const { hub, store, journal, prompts } = setup(writes);
  const p = (await addProject(hub, { name: "atelier", path: repo("egalite") })) as any;
  const mk = (title: string) => store.dev.create({ projectId: p.id, title, instruction: title, engine: null, branch: `b-${Math.random()}`, worktree: join(root, "x"), status: "review" });
  const a = mk("Corrige le filtre des commandes par date");
  const b = mk("Corrige le filtre des commandes par client");
  const ask = "Corrige le filtre des commandes";
  assert.deepEqual(missionCandidates(hub, p.id, ask).map((t) => t.id).sort(), [a, b].sort());
  assert.deepEqual(missionCandidates(hub, p.id, "Corrige le filtre des commandes par client").map((t) => t.id), [b], "une seule tâche plus proche : celle-là");

  const tasks = store.dev.list().length;
  const turns = prompts.length;
  const delegations = delegationsOf(store.db);
  const id = delegations.add(journal.create(OWNER_CHAT, "chat", ask), "code", ask, "atelier");
  await runDelegation(hub, delegations.claim()!);
  const result = delegations.get(id)!.result ?? "";
  assert.match(result, /^Rien lancé\. Plusieurs tâches portent déjà une mission proche : #\d+ .*#\d+ /);
  assert.match(result, /ask_camille, réponses : Tâche #\d+, Tâche #\d+, Une nouvelle tâche/);
  assert.equal(store.dev.list().length, tasks, "aucune tâche créée");
  assert.equal(prompts.length, turns, "aucune tâche reprise");

  // Une demande de statut ambiguë : le point de chacune, pas une au hasard.
  const reply = statusReply(hub, p.id, "Où en est le filtre des commandes ?")!;
  assert.match(reply.text, /^Plusieurs tâches peuvent correspondre :/);
  assert.equal(reply.ids.length, 2);
  // Aucune reconnue et plusieurs en cours : le tour des tâches, et la question.
  const vague = statusReply(hub, p.id, "Où en est le travail ?")!;
  assert.match(vague.text, /^Je ne sais pas de quelle tâche tu parles\./);
});

test("tâche acceptée d'un groupe fini : la discussion la rouvre ; groupe encore en cours : refus qui dit où écrire", async () => {
  const { hub, store, prompts } = setup(writes);
  const p = (await addProject(hub, { name: "groupe", path: repo("groupe") })) as any;
  const group = (status: string, prState: string | null) => {
    const g = store.dev.createGroup({ projectId: p.id, title: "Auto-amélioration", instruction: "Corrige l'erreur du journal", engine: null, planWorktree: join(root, "plan") });
    store.dev.updateGroup(g, { status: status as any, pr_url: prState ? "https://github.com/demo/x/pull/142" : null, pr_status: prState ? JSON.stringify({ state: prState }) : null });
    return g;
  };
  const accepted = (g: number) => {
    const id = store.dev.create({ projectId: p.id, title: "Identifier la ligne de journal", instruction: "Identifier la ligne de journal et la corriger", engine: null, branch: `clark/journal-${g}`, worktree: join(root, `w-${g}`), status: "accepted", groupId: g } as any);
    // Comme la vraie : sa propre PR, fusionnée.
    store.db.prepare("UPDATE dev_tasks SET group_id = ?, pr_url = 'https://github.com/demo/x/pull/143', pr_status = ? WHERE id = ?").run(g, JSON.stringify({ state: "MERGED", number: 143 }), id);
    return id;
  };

  const done = accepted(group("integrated", "MERGED"));
  const turns = prompts.length;
  assert.equal(await messageDevTask(hub, done, "Ajoute aussi un test pour le cas vide"), "done");
  assert.equal(store.dev.get(done)!.group_id, null, "détachée du groupe fini");
  await until(() => prompts.length > turns);
  await until(() => store.dev.get(done)!.status === "review");

  const busy = accepted(group("integrated", "OPEN"));
  const r = await messageDevTask(hub, busy, "Ajoute aussi un test");
  assert.match((r as { error: string }).error, /groupe encore en cours/);
  assert.equal(store.dev.get(busy)!.status, "accepted");
});

test("tâche de suivi d'une PR : l'état de la PR est lu sur la tâche qui la porte", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "suivi", path: repo("suivi"), testCommand: "true" })) as any;
  const url = "https://github.com/demo/x/pull/3";
  const owner = store.dev.create({ projectId: p.id, title: "Projets", instruction: "Projets", engine: null, branch: "clark/projets", worktree: join(root, "o"), status: "accepted" });
  store.db.prepare("UPDATE dev_tasks SET pr_url = ?, pr_status = ? WHERE id = ?").run(url, JSON.stringify({ state: "OPEN", draft: false, number: 3, branch: "clark/projets", reviewDecision: "APPROVED", mergeable: "MERGEABLE", checks: [{ name: "ci", state: "success" }], comments: [], seen: [], head: "abc" }), owner);
  const fix = store.dev.create({ projectId: p.id, title: "Résous le conflit de la PR #3", instruction: "Résous le conflit", engine: null, branch: "clark/projets", worktree: join(root, "f"), status: "review" });
  store.db.prepare("UPDATE dev_tasks SET pr_url = ?, pr_of = ?, diff_stat = ?, tests = ? WHERE id = ?").run(url, `task:${owner}`, JSON.stringify({ files: [{ path: "a" }], added: 1, removed: 0 }), JSON.stringify({ ok: true }), fix);
  const s = missionState(hub, store.dev.get(fix)!);
  assert.doesNotMatch(s.todo.join(), /état pas encore lu/);
  assert.ok(s.done.some((x) => /^PR : /.test(x)), s.done.join(" | "));
  assert.equal(s.verdict, "terminé");
});

test("prêt à relire : livré, contrôles de la version proposée ; une retouche rend caducs les tests et l'aperçu d'avant", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "vitrine", path: repo("vitrine-carte"), testCommand: "true" })) as any;
  store.dev.updateProject(p.id, { previewPath: "index.html" });
  const id = store.dev.create({ projectId: p.id, title: "Menu mobile", instruction: "Refais le menu mobile", engine: null, branch: "clark/menu", worktree: join(root, "menu"), status: "review" });
  const diff = JSON.stringify({ files: [{ path: "index.html" }], added: 12, removed: 3 });
  store.dev.update(id, {
    rounds: 1,
    diff_stat: diff,
    summary: "**Fait.**\nLe menu s'ouvre maintenant en plein écran sur mobile. Le bouton de fermeture est en haut à droite. J'ai aussi revu les marges.\nBILAN : réussi",
    tests: JSON.stringify({ ok: true, round: 1, at: Date.now() }),
    preview: JSON.stringify({ status: "ready", round: 1, ready_round: 1, at: Date.now(), url: "http://127.0.0.1:5190/index.html", error: null, log: "" }),
  });
  let r = missionState(hub, store.dev.get(id)!).review!;
  assert.equal(r.delivered, "Le menu s'ouvre maintenant en plein écran sur mobile. Le bouton de fermeture est en haut à droite.");
  assert.equal(r.version, "tour 1");
  assert.deepEqual(r.checks.map((c) => [c.key, c.state]), [["tests", "ok"], ["apercu", "ok"]]);
  assert.deepEqual(r.stale, []);
  assert.equal(r.primary.label, "Voir l'aperçu");
  assert.equal(r.primary.href, "http://127.0.0.1:5190/index.html");
  assert.ok(r.links.some((l) => l.href === `#dev/${id}/diff`), "le diff est à un clic");

  // Retouche : un nouveau tour. Les tests et l'aperçu du tour 1 ne comptent plus.
  store.dev.update(id, { rounds: 2 });
  const s = missionState(hub, store.dev.get(id)!);
  r = s.review!;
  assert.equal(s.verdict, "à vérifier");
  assert.match(r.version, /^tour 2/);
  assert.deepEqual(r.checks.map((c) => [c.key, c.state]), [["tests", "todo"], ["apercu", "todo"]]);
  assert.deepEqual(r.stale, ["Tests réussis sur le tour 1", "Aperçu démarré au tour 1"]);
  assert.doesNotMatch(s.done.join(), /tests réussis/, "pas comptés comme vérifiés");
  assert.equal(r.primary.label, "Voir l'aperçu");
  assert.equal(r.primary.action, "preview", "pas encore démarré : la carte le lance");
});

test("PR laissée ouverte : CI du dernier commit, aperçu en ligne d'un ancien commit caduc, relire le diff de la PR", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "portfolio", path: repo("portfolio-carte"), testCommand: "true" })) as any;
  const url = "https://github.com/carls-xyz/portfolio/pull/17";
  const id = store.dev.create({ projectId: p.id, title: "Retouche mobile", instruction: "Ouvre une nouvelle PR et laisse-la ouverte pour ma relecture.", engine: null, branch: "clark/mobile", worktree: join(root, "mobile"), status: "accepted" });
  const st = (head: string, ci: string) => JSON.stringify({ state: "OPEN", draft: false, number: 17, branch: "clark/mobile", reviewDecision: null, mergeable: "MERGEABLE", checks: [{ name: "Vercel", state: ci, url: "https://portfolio-git-mobile.vercel.app" }], comments: [], seen: [], head });
  store.dev.update(id, { rounds: 1, commit: "aaaaaaa1111", pr_url: url, pr_status: st("aaaaaaa1111", "success"), diff_stat: JSON.stringify({ files: [{ path: "a.css" }], added: 4, removed: 1 }), tests: JSON.stringify({ ok: true, round: 1 }), summary: "Les cartes passent sur une colonne sous 600 px." });
  previewChecksOf(store.db, id); // la table se crée à la première lecture
  store.db.prepare("INSERT INTO dev_preview_checks (task_id, url, status, checks, round, head) VALUES (?, ?, 'done', ?, 1, 'aaaaaaa1111')").run(id, "https://portfolio-git-mobile.vercel.app", JSON.stringify([{ label: "Cartes sur une colonne", state: "passed", note: null }]));
  let r = missionState(hub, store.dev.get(id)!).review!;
  assert.match(r.hold ?? "", /laisse-la ouverte/);
  assert.match(r.version, /^commit aaaaaaa de la PR #17$/);
  assert.deepEqual(r.checks.map((c) => [c.key, c.state]), [["tests", "ok"], ["ci", "ok"], ["en-ligne", "ok"]]);
  assert.equal(r.primary.href, `${url}/files`);
  assert.match(r.decision, /Clark ne la fusionnera pas/);

  // Une correction poussée sur la PR (nouveau commit) : tests locaux et aperçu en ligne vérifiés avant ne comptent plus.
  store.dev.update(id, { pr_status: st("bbbbbbb2222", "pending") });
  r = missionState(hub, store.dev.get(id)!).review!;
  assert.match(r.version, /commit bbbbbbb de la PR #17 \(une correction a été poussée après ton commit aaaaaaa\)/);
  assert.deepEqual(r.checks.map((c) => [c.key, c.state]), [["tests", "todo"], ["ci", "wait"], ["en-ligne", "wait"]]);
  assert.ok(r.stale.some((x) => /Tests réussis sur ton commit aaaaaaa/.test(x)), r.stale.join(" | "));
  assert.ok(r.stale.some((x) => /Aperçu en ligne vérifié sur le commit aaaaaaa \(1\/1/.test(x)), r.stale.join(" | "));
});

test("livré : les phrases ne se coupent pas sur un nom de fichier", () => {
  assert.equal(
    deliveredOf("J'ai foncé le texte secondaire dans style.css (#9a9a9a → #595959, contraste 7:1) et noté le pourquoi dans CONTRASTE.md. À vérifier : le rendu des liens survolés.", "x"),
    "J'ai foncé le texte secondaire dans style.css (#9a9a9a → #595959, contraste 7:1) et noté le pourquoi dans CONTRASTE.md. À vérifier : le rendu des liens survolés.",
  );
  assert.equal(deliveredOf("Fait.\nBILAN : réussi", "2 fichiers modifiés."), "2 fichiers modifiés.");
});
