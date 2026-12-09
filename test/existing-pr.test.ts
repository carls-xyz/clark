import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { delegationsOf } from "../src/core/delegation.ts";
import { runDelegation } from "../src/core/delegation-runner.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { matchPrs, matchPrsBy, publishIntent, sparedPrs, wantsFreshBranch, type OpenPr } from "../src/dev/existing-pr.ts";
import { readThread } from "../src/dev/thread.ts";
import { acceptDevTask, addProject, messageDevTask, startDevTask } from "../src/dev/runner.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

/**
 * « Publie le travail » alors que la PR est déjà ouverte : Clark répond avec son lien et son état, sans relais,
 * sans push et sans gh pr create (cas réel : neuf relais de binôme pour retrouver la PR #4 du portfolio).
 */

const root = mkdtempSync(join(tmpdir(), "clark-existing-pr-"));
process.env.CLARK_DEV_DIR = join(root, "worktrees");
process.env.CLARK_GH_BIN = resolve(import.meta.dirname, "../scripts/fake-gh.mjs");
process.env.FAKE_GH_STATE = join(root, "gh.json");
process.env.FAKE_GH_ORIGIN = join(root, "origin.git");
after(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const origin = () => process.env.FAKE_GH_ORIGIN!;
const originSha = (branch: string) => {
  try {
    return sh(root, "--git-dir", origin(), "rev-parse", branch);
  } catch {
    return null;
  }
};
const ghState = () => JSON.parse(readFileSync(process.env.FAKE_GH_STATE!, "utf8"));
const setPrs = (prs: Record<number, { head: string; title: string; createdSha?: string | null }>) =>
  writeFileSync(process.env.FAKE_GH_STATE!, JSON.stringify({ prs: Object.fromEntries(Object.entries(prs).map(([n, p]) => [n, { createdSha: null, ...p }])), next: 7 }));

function repo() {
  const dir = join(root, `portfolio-${Math.random().toString(36).slice(2, 7)}`);
  execFileSync("mkdir", ["-p", dir]);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "style.css"), ".muted {\n  color: #9a9a9a;\n}\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "départ");
  rmSync(origin(), { recursive: true, force: true });
  execFileSync("git", ["init", "-q", "--bare", origin()]);
  sh(dir, "remote", "add", "origin", origin());
  sh(dir, "push", "-q", "origin", "main");
  return dir;
}

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;

const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "condition jamais atteinte");
};

/** Faux agent : fonce la couleur ; un message de Charles devient un fichier (un changement à garder). */
function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: string[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    prompts.push(opts.prompt);
    const chat = opts.prompt.match(/L'utilisateur t'écrit dans le fil de la tâche dev #\d+ :\n« ([^»]+) »/);
    if (chat) writeFileSync(join(opts.cwd!, "suite.txt"), `${chat[1]}\n`);
    else writeFileSync(join(opts.cwd!, "style.css"), ".muted {\n  color: #595959;\n}\n");
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "Fait.\nBILAN : réussi", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  return { store, journal, conversation, hub, prompts };
}

/** Une tâche du portfolio faite, acceptée, et sa branche poussée sur GitHub (comme la #28). */
async function acceptedTask() {
  const dir = repo();
  const env = setup();
  const p = (await addProject(env.hub, { name: "portfolio", path: dir })) as any;
  const t = startDevTask(env.hub, { projectId: p.id, instruction: "Corrige le bug des dossiers dans la section Projets" }) as any;
  await until(() => env.store.dev.get(t.id)!.status === "review");
  assert.equal(await acceptDevTask(env.hub, t.id), "done");
  const branch = env.store.dev.get(t.id)!.branch;
  sh(dir, "push", "-q", "origin", branch);
  return { ...env, dir, project: p, id: t.id as number, branch };
}

test("intention : publier, suivre une PR, ou corriger", () => {
  assert.deepEqual(publishIntent("Publie le travail du portfolio"), { publish: true, fix: false, mentionsPr: false });
  assert.equal(publishIntent("Pousse cette branche et ouvre une PR vers main").publish, true);
  assert.equal(publishIntent("Où en est la PR ?").publish, true);
  assert.equal(publishIntent("Corrige aussi le titre sur la PR #4").fix, true);
  assert.equal(publishIntent("Vérifie le diff et le code, puis ouvre une PR").fix, false, "« le code » n'est pas une correction");
  assert.deepEqual(publishIntent("Ajoute un pied de page"), { publish: false, fix: true, mentionsPr: false });
  assert.equal(publishIntent("Pousse la branche clark/sur-mon-portfolio-corrige-le-bug et ouvre une PR").fix, false, "le nom de la branche ne compte pas");
  assert.equal(publishIntent("Publie `fix/corrige-titre`").fix, false);
});

test("correspondance : numéro, branche, mots du travail ; « la tâche #28 » n'est pas une PR", () => {
  const prs: OpenPr[] = [
    { number: 4, title: "Projets : dossiers corrigés et sélection à jour", url: "u4", branch: "clark/sur-mon-portfolio-corrige-le-bug", base: "main", draft: false },
    { number: 5, title: "Titre trop petit sur mobile", url: "u5", branch: "fix/titre-mobile", base: "main", draft: false },
  ];
  assert.deepEqual(matchPrs(prs, "Où en est la PR #5 ?").map((p) => p.number), [5]);
  assert.deepEqual(matchPrs(prs, "Retrouve le commit de la tâche #28 sur la branche clark/sur-mon-portfolio-corrige-le-bug et publie-la").map((p) => p.number), [4]);
  assert.deepEqual(matchPrs(prs, "Publie le travail du titre mobile").map((p) => p.number), [5]);
  assert.deepEqual(matchPrs(prs, "Publie le travail du portfolio", { project: "portfolio", branches: ["clark/sur-mon-portfolio-corrige-le-bug"] }).map((p) => p.number), [4]);
  assert.deepEqual(matchPrs(prs, "Publie le travail du portfolio", { project: "portfolio", branches: [] }), [], "demande vague, aucune branche connue : rien");
  assert.deepEqual(matchPrs(prs, "Publie la refonte de la page contact", { branches: [] }), []);
});

test("PR déjà ouverte sur la branche de la tâche : réponse dans la Discussion, sans relais, push ni gh pr create", async () => {
  const { store, hub, prompts, id, branch } = await acceptedTask();
  setPrs({ 4: { head: branch, title: "Projets : dossiers corrigés", createdSha: originSha(branch) } });
  const turns = prompts.length;
  const pushed = originSha(branch);

  const r = await messageDevTask(hub, id, `Retrouve le commit de la tâche #28 sur la branche \`${branch}\`. Vérifie le diff par rapport à main, pousse cette branche et ouvre une PR vers main. Donne-moi le lien.`);
  assert.equal(r, "done");
  await new Promise((res) => setTimeout(res, 300));

  const t = store.dev.get(id)!;
  assert.equal(t.status, "accepted", "la tâche n'est pas rouverte");
  assert.equal(prompts.length, turns, "aucun tour d'agent ni relais");
  assert.equal(originSha(branch), pushed, "rien poussé");
  assert.equal(Object.keys(ghState().prs).length, 1, "pas de gh pr create");
  assert.equal(ghState().next, 7);
  const answer = readThread(t).at(-1)!;
  assert.equal(answer.who, "clark");
  assert.match(answer.text, /La PR #4 est déjà ouverte : https:\/\/github\.com\/demo\/site-demo\/pull\/4/);
  assert.match(answer.text, /État : Un test échoue : lint\./);
  assert.match(answer.text, /Déjà confirmé : vérifications passées : tests/);
  assert.match(answer.text, /Reste à faire : CI en échec : lint ; changements demandés en relecture/);
  assert.match(answer.text, /rien poussé et pas ouvert d'autre PR/);
  assert.equal(t.pr_url, "https://github.com/demo/site-demo/pull/4", "Clark suit désormais cette PR");
});

test("conversation : « publie le travail du portfolio » avec la PR ouverte : la réponse, aucune tâche de code", async () => {
  const { store, journal, conversation, hub, prompts, project, branch } = await acceptedTask();
  setPrs({ 4: { head: branch, title: "Projets : dossiers corrigés", createdSha: originSha(branch) } });
  const turns = prompts.length;
  const tasks = store.dev.list().length;
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Publie le travail du portfolio");
  const delegations = delegationsOf(store.db);
  const id = delegations.add(clarkTask, "code", "Publie le travail du portfolio", project.name);
  await runDelegation(hub, delegations.claim()!);
  const d = delegations.get(id)!;
  assert.equal(d.status, "done");
  assert.match(d.result ?? "", /^Rien lancé : La PR #4 est déjà ouverte/);
  assert.equal(store.dev.list().length, tasks, "aucune tâche de code créée");
  assert.equal(prompts.length, turns);
  assert.equal(Object.keys(ghState().prs).length, 1);
  const said = conversation.messagesOf(conversation.current(OWNER_CHAT)).find((m) => m.agent === "code");
  assert.match(said?.text ?? "", /La PR #4 est déjà ouverte/);
});

test("conversation : deux PR ouvertes correspondent : une question avant d'agir, rien lancé", async () => {
  const { store, journal, hub, prompts, project, branch } = await acceptedTask();
  setPrs({ 4: { head: branch, title: "Projets : dossiers" }, 5: { head: "clark/autre-travail", title: "Projets : sélection" } });
  // Une seconde tâche du portfolio, déjà acceptée, sur la branche de la PR #5.
  store.dev.create({ projectId: project.id, title: "Sélection des projets", instruction: "Mets à jour la sélection des projets", engine: null, branch: "clark/autre-travail", worktree: join(root, "x"), status: "accepted" });
  const turns = prompts.length;
  const tasks = store.dev.list().length;
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Publie le travail du portfolio");
  const delegations = delegationsOf(store.db);
  const id = delegations.add(clarkTask, "code", "Publie le travail du portfolio", project.name);
  await runDelegation(hub, delegations.claim()!);
  const d = delegations.get(id)!;
  assert.match(d.result ?? "", /Plusieurs PR ouvertes peuvent correspondre sur portfolio : #5 .*#4 /);
  assert.match(d.result ?? "", /ask_user, réponses : PR #5, PR #4/);
  assert.equal(prompts.length, turns, "aucun relais");
  assert.equal(store.dev.list().length, tasks, "aucune tâche de code créée");
  assert.equal(Object.keys(ghState().prs).length, 2);
});

test("PR sans rapport et « publie » : Clark ouvre lui-même la PR de la tâche, sans relancer l'agent", async () => {
  const { store, hub, prompts, id, branch } = await acceptedTask();
  setPrs({ 5: { head: "fix/titre-mobile", title: "Titre trop petit sur mobile" } });
  const turns = prompts.length;
  const r = await messageDevTask(hub, id, "Publie ce travail : pousse la branche et ouvre une PR");
  assert.equal(r, "done");
  assert.equal(prompts.length, turns, "aucun tour d'agent : il n'a ni git distant ni réseau");
  const t = store.dev.get(id)!;
  assert.equal(t.status, "accepted");
  assert.equal(t.branch, branch);
  assert.ok(t.pr_url && !/pull\/5$/.test(t.pr_url), `sa propre PR, pas celle sans rapport (${t.pr_url})`);
  assert.ok(readThread(t).some((e) => e.who === "clark" && /^PR ouverte : /.test(e.text)));
});

test("correction demandée sur la PR ouverte : le travail se fait sur sa branche, et l'accepter met la PR à jour", async () => {
  const { store, hub, prompts, id, branch, dir } = await acceptedTask();
  setPrs({ 4: { head: branch, title: "Projets : dossiers corrigés" } });
  const before = originSha(branch)!;
  const turns = prompts.length;
  const r = await messageDevTask(hub, id, "Corrige aussi la couleur du titre sur la PR #4");
  assert.equal(r, "done");
  await until(() => store.dev.get(id)!.status === "review");
  assert.equal(prompts.length, turns + 1);
  const t = store.dev.get(id)!;
  assert.equal(t.branch, branch, "la branche de la PR, pas une nouvelle");
  assert.equal(t.existing_branch, 1);
  assert.equal(t.pr_url, "https://github.com/demo/site-demo/pull/4");
  assert.equal(await acceptDevTask(hub, id), "done");
  const now = originSha(branch)!;
  assert.notEqual(now, before, "la PR a reçu le commit");
  assert.equal(sh(dir, "--git-dir", origin(), "merge-base", "--is-ancestor", before, now), "", "sans réécrire l'histoire");
  assert.equal(Object.keys(ghState().prs).length, 1, "aucune nouvelle PR");
});

test("suivi d'une PR fusionnée pendant le travail : rien n'est poussé sur l'ancienne branche, le commit part sur une branche neuve avec sa PR", async () => {
  const { store, hub, id, branch, dir, conversation } = await acceptedTask();
  setPrs({ 4: { head: branch, title: "Projets : dossiers corrigés" } });
  assert.equal(await messageDevTask(hub, id, "Corrige aussi la couleur du titre sur la PR #4"), "done");
  await until(() => store.dev.get(id)!.status === "review");
  // Pendant ce temps, Charles fusionne la PR #4 (main avance jusqu'à sa branche).
  const merged = originSha(branch)!;
  sh(dir, "--git-dir", origin(), "update-ref", "refs/heads/main", merged);
  const st = ghState();
  st.prs[4].merged = true;
  writeFileSync(process.env.FAKE_GH_STATE!, JSON.stringify(st));

  assert.equal(await acceptDevTask(hub, id), "done");
  assert.equal(originSha(branch), merged, "l'ancienne branche, déjà fusionnée, ne reçoit rien");
  const t = store.dev.get(id)!;
  assert.equal(t.branch, `${branch}-suite`);
  assert.equal(t.existing_branch, 0);
  assert.equal(t.pr_of, null);
  assert.equal(t.pr_url, "https://github.com/demo/site-demo/pull/7", "une nouvelle PR");
  const head = originSha(t.branch)!;
  assert.equal(sh(dir, "--git-dir", origin(), "merge-base", "--is-ancestor", merged, head), "", "partie de main à jour");
  assert.match(sh(dir, "--git-dir", origin(), "show", `${head}:suite.txt`), /couleur du titre/, "le changement est bien dans la nouvelle branche");
  assert.ok(conversation.recent(OWNER_CHAT, 50).map((m: any) => m.text).some((x) => /fusionnée pendant le travail.*nouvelle PR https:\/\/github\.com\/demo\/site-demo\/pull\/7/.test(x)));
});

test("conversation : une correction qui vise une PR ouverte part sur sa branche", async () => {
  const { store, journal, hub, project, branch } = await acceptedTask();
  setPrs({ 4: { head: branch, title: "Projets : dossiers corrigés" } });
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Corrige le titre sur la PR #4");
  const delegations = delegationsOf(store.db);
  const id = delegations.add(clarkTask, "code", "Corrige aussi la couleur du titre sur la PR #4 du portfolio", project.name);
  await runDelegation(hub, delegations.claim()!);
  const d = delegations.get(id)!;
  assert.equal(d.status, "done");
  const child = store.dev.get(d.child_task_id!)!;
  assert.equal(child.branch, branch);
  assert.equal(child.existing_branch, 1);
  assert.equal(child.pr_url, "https://github.com/demo/site-demo/pull/4");
  await until(() => store.dev.get(child.id)!.status === "review");
  assert.equal(Object.keys(ghState().prs).length, 1);
});

test("une question sur une tâche acceptée : réponse tirée des faits, sans rouvrir ni relancer l'agent qui écrit", async () => {
  const { store, hub, prompts, id } = await acceptedTask();
  setPrs({});
  const turns = prompts.length;
  assert.equal(await messageDevTask(hub, id, "ok c push ?"), "done");
  await until(() => readThread(store.dev.get(id)!).some((e) => e.kind === "reponse"));
  assert.equal(store.dev.get(id)!.status, "accepted", "pas rouverte");
  assert.equal(prompts.length, turns + 1, "un seul tour, la réponse");
  assert.match(prompts.at(-1)!, /^\[Question de [Ll]'utilisateur sur la tâche dev #\d+\]/);
  assert.match(prompts.at(-1)!, /Pas de PR, rien n'est poussé sur GitHub/);
});

test("« push » sur une tâche à relire : Clark l'accepte puis ouvre la PR, l'agent ne fait rien", async () => {
  const dir = repo();
  const { store, hub, prompts } = setup();
  setPrs({});
  const p = (await addProject(hub, { name: "portfolio", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Corrige le bug des dossiers dans la section Projets" }) as any;
  await until(() => store.dev.get(t.id)!.status === "review");
  const turns = prompts.length;
  assert.equal(await messageDevTask(hub, t.id, "push sur github"), "done");
  const now = store.dev.get(t.id)!;
  assert.equal(prompts.length, turns);
  assert.equal(now.status, "accepted");
  assert.ok(now.commit);
  assert.ok(now.pr_url);
  assert.ok(readThread(now).some((e) => e.who === "clark" && /^PR ouverte : /.test(e.text)));
  assert.equal(await messageDevTask(hub, t.id, "push"), "done");
  assert.match(readThread(store.dev.get(t.id)!).at(-1)!.text, /est déjà ouverte : .*\n[\s\S]*pas ouvert d'autre PR/, "déjà publiée : il le dit, sans deuxième PR");
  assert.equal(Object.keys(ghState().prs).length, 1);
});

test("branche demandée : « pars de main sur une nouvelle branche » prime sur une PR ouverte, même citée pour être laissée intacte", async () => {
  const { store, journal, hub, project, branch } = await acceptedTask();
  // La PR Analytics est ouverte, sur la branche d'une tâche déjà là.
  setPrs({ 14: { head: branch, title: "Analytics : suivi des visites" } });
  const clarkTask = journal.create(OWNER_CHAT, "chat", "Retouche mobile");
  const delegations = delegationsOf(store.db);
  const mission = "Retouche mobile de la section Projets : pars de main sur une nouvelle branche, et laisse la PR #14 Analytics intacte.";
  const id = delegations.add(clarkTask, "code", mission, project.name);
  await runDelegation(hub, delegations.claim()!);
  const d = delegations.get(id)!;
  assert.equal(d.status, "done", d.result ?? "");
  const child = store.dev.get(d.child_task_id!)!;
  assert.notEqual(child.branch, branch, "pas la branche de la PR Analytics");
  assert.equal(child.existing_branch, 0);
  assert.equal(child.pr_url, null);
  assert.equal(child.pr_of, null);
  await until(() => store.dev.get(child.id)!.status === "review");
  assert.equal(Object.keys(ghState().prs).length, 1, "la PR Analytics n'est pas touchée");
});

test("désignation d'une PR : numéro ou branche oui, ressemblance du titre non ; PR à laisser intacte écartée", () => {
  const prs: OpenPr[] = [
    { number: 14, title: "Analytics : section Projets suivie", url: "u14", branch: "feat/analytics", base: "main", draft: false },
    { number: 15, title: "Titre mobile", url: "u15", branch: "fix/titre", base: "main", draft: false },
  ];
  assert.equal(wantsFreshBranch("Pars de main sur une nouvelle branche"), true);
  assert.equal(wantsFreshBranch("Repars de `main`"), true);
  assert.equal(wantsFreshBranch("Corrige la couleur du titre sur la PR #14"), false);
  assert.deepEqual(sparedPrs("Corrige le menu et laisse la PR #14 intacte"), [14]);
  assert.deepEqual(sparedPrs("Corrige la PR #14"), []);
  assert.deepEqual(matchPrsBy(prs, "Corrige la couleur du titre sur la PR #14"), { prs: [prs[0]], by: "number" });
  assert.equal(matchPrsBy(prs, "Corrige l'affichage de la section Projets").by, "words", "une ressemblance n'est pas une désignation");
  assert.deepEqual(matchPrs(prs, "Corrige le menu, laisse la PR #14 intacte, et regarde la PR #15").map((p) => p.number), [15]);
});
