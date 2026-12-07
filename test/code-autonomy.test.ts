import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { isAccepting } from "../src/dev/accepting.ts";
import { autopilotBlocker, isAutopilot } from "../src/dev/autopilot.ts";
import { autoMergeHold, mergePr, refreshPr, repairNeeded, sensitivePr, type PrStatus } from "../src/dev/pr.ts";
import { prHold, setPrHold, wantsPrOpen } from "../src/dev/pr-hold.ts";
import { addProject, messageDevTask, startDevTask } from "../src/dev/runner.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

/**
 * Autonomie « Tâches de code » : Clark accepte seul une version relue et verte, ouvre la PR, la répare
 * (CI rouge) et la fusionne — jamais sans relecture, sans tests, ni une PR marquée « Sensible ».
 */

const root = mkdtempSync(join(tmpdir(), "clark-auto-code-"));
process.env.CLARK_DEV_DIR = join(root, "worktrees");
process.env.CLARK_GH_BIN = resolve(import.meta.dirname, "../scripts/fake-gh.mjs");
process.env.FAKE_GH_STATE = join(root, "gh.json");
process.env.FAKE_GH_ORIGIN = join(root, "origin.git");
after(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => delete process.env.CLARK_AUTO_CODE);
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
  rmSync(process.env.FAKE_GH_ORIGIN!, { recursive: true, force: true });
  execFileSync("git", ["init", "-q", "--bare", process.env.FAKE_GH_ORIGIN!]);
  sh(dir, "remote", "add", "origin", process.env.FAKE_GH_ORIGIN!);
  sh(dir, "push", "-q", "origin", "main");
  return dir;
}

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;

const until = async (check: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  assert.ok(check(), "condition jamais atteinte");
};

/**
 * « Acceptée » est noté avant le commit et l'envoi sur la PR (src/dev/runner.ts, acceptNow). Relire la PR à ce
 * moment-là peut encore voir l'ancienne version (CI rouge) sur une machine chargée : on attend la fin réelle.
 */
const acceptedForReal = (store: Store, id: number) =>
  until(() => store.dev.get(id)!.status === "accepted" && Boolean(store.dev.get(id)!.commit) && !isAccepting(id), 40_000);

/** Un faux agent : il écrit un fichier ; relu par l'autre moteur, il est approuvé. */
function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const prompts: { engine: string; prompt: string }[] = [];
  const fake = (engine: string) =>
    (async (deps: any, taskId: number, opts: RunOptions) => {
      prompts.push({ engine, prompt: opts.prompt });
      let text = "Fait.\nBILAN : réussi";
      if (opts.prompt.startsWith("[Relecture croisée")) text = JSON.stringify({ approve: true, summary: "Bon.", issues: [] });
      else writeFileSync(join(opts.cwd!, `f-${taskId}-${prompts.length}.txt`), "ok\n");
      deps.journal.finish(taskId, "done", text, 0);
      return { text, costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake("claude"), executors: { claude: fake("claude"), codex: fake("codex") } });
  hub.setConnection("claude", { ready: true, account: "Pro", problem: null });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const said = () => conversation.messagesOf(conversation.current(OWNER_CHAT)).map((m) => m.text).join("\n");
  return { store, journal, conversation, hub, prompts, said };
}

test("réglage « toi » : rien ne change, le pilote reste un choix au lancement", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "toi", path: repo("toi"), testCommand: "true" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier de bienvenue" }) as any;
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.equal(store.dev.get(r.id)!.reviewer, null, "pas de relecture ajoutée");
  assert.equal(isAutopilot(hub, store.dev.get(r.id)!), false);
});

test("« accepte » : sans relecture possible (un seul moteur) ou sans tests, il rend la main en disant pourquoi", async () => {
  process.env.CLARK_AUTO_CODE = "accepte";
  const { hub, store, said } = setup();
  hub.setConnection("codex", { ready: false, account: null, problem: "pas connecté" });
  const p = (await addProject(hub, { name: "seul", path: repo("seul"), testCommand: "true" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier de bienvenue" }) as any;
  await until(() => /Pilote automatique arrêté/.test(said()));
  assert.equal(store.dev.get(r.id)!.status, "review", "pas acceptée");
  assert.match(said(), /personne d'autre ne l'a relue/);

  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const q = (await addProject(hub, { name: "sanstests", path: repo("sanstests") })) as any;
  const r2 = startDevTask(hub, { projectId: q.id, instruction: "Ajoute un fichier de bienvenue" }) as any;
  await until(() => store.dev.get(r2.id)!.status === "review" && store.dev.get(r2.id)!.review_state === "approved");
  await until(() => /pas de commande de test/.test(said()));
  assert.equal(store.dev.get(r2.id)!.status, "review");
});

test("comparaison : jamais acceptée seule (c'est Camille qui garde une version)", async () => {
  process.env.CLARK_AUTO_CODE = "tout";
  const { hub } = setup();
  assert.equal(isAutopilot(hub, { autopilot: 0, group_id: null, compare_with: 4 }), false);
  assert.equal(isAutopilot(hub, { autopilot: 0, group_id: null, compare_with: null }), true);
});

test("« tout » : relue et verte → acceptée, PR ouverte ; CI rouge → réparée seule ; verte et approuvée → fusionnée", async () => {
  process.env.CLARK_AUTO_CODE = "tout";
  writeFileSync(process.env.FAKE_GH_STATE!, JSON.stringify({ prs: {}, next: 7 }));
  const { hub, store, prompts, said } = setup();
  const p = (await addProject(hub, { name: "site", path: repo("site"), testCommand: "true" })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: "Ajoute un fichier de bienvenue" }) as any;
  assert.equal(store.dev.get(r.id)!.reviewer, "codex", "relue par l'autre moteur");
  await until(() => Boolean(store.dev.get(r.id)!.pr_url));
  const t = store.dev.get(r.id)!;
  assert.equal(t.status, "accepted");
  assert.ok(prompts.some((x) => x.engine === "codex" && x.prompt.startsWith("[Relecture croisée")));
  assert.match(said(), /PR ouverte.*je la fusionne quand elle est verte/s);

  // CI rouge sur la version d'origine : une tâche de suivi sur la branche de la PR, acceptée seule.
  await refreshPr(hub, { kind: "task", id: r.id });
  await until(() => store.dev.followUps(`task:${r.id}`).length === 1);
  const fix = store.dev.followUps(`task:${r.id}`)[0];
  assert.match(fix.title, /^Corrige la CI/);
  assert.match(said(), /la CI est rouge\. Je la répare seul \(tâche dev #\d+, essai 1 sur 2\)/);
  await acceptedForReal(store, fix.id);

  // La correction poussée : CI verte, relecture approuvée → fusionnée seule.
  await refreshPr(hub, { kind: "task", id: r.id });
  const gh = JSON.parse(readFileSync(process.env.FAKE_GH_STATE!, "utf8"));
  const n = Number(t.pr_url!.split("/").pop());
  assert.ok(gh.prs[n].merged, "fusionnée");
});

test("réparation : le conflit d'abord, la CI une fois finie, la relecture seulement pour une personne", () => {
  const base: PrStatus = { state: "OPEN", draft: false, number: 3, branch: "b", reviewDecision: null, checks: [], comments: [], seen: [], mergeable: "MERGEABLE", head: "abc" } as unknown as PrStatus;
  assert.equal(repairNeeded(base), null);
  assert.equal(repairNeeded({ ...base, mergeable: "CONFLICTING", checks: [{ name: "ci", state: "failure" }] } as PrStatus), "conflict");
  assert.equal(repairNeeded({ ...base, checks: [{ name: "ci", state: "failure" }, { name: "e2e", state: "pending" }] } as PrStatus), null, "la CI tourne encore");
  assert.equal(repairNeeded({ ...base, checks: [{ name: "ci", state: "failure" }] } as PrStatus), "ci");
  const review = { ...base, reviewDecision: "CHANGES_REQUESTED" };
  assert.equal(repairNeeded({ ...review, comments: [{ id: "1", author: "vercel[bot]", body: "Preview ready", path: null, line: null, at: "", kind: "comment" }] } as PrStatus), null, "un robot ne compte pas");
  assert.equal(repairNeeded({ ...review, comments: [{ id: "2", author: "julie", body: "Renomme la variable", path: "a.ts", line: 3, at: "", kind: "line" }] } as PrStatus), "review");
  assert.equal(repairNeeded({ ...review, seen: ["2"], comments: [{ id: "2", author: "julie", body: "Renomme", path: "a.ts", line: 3, at: "", kind: "line" }] } as PrStatus), null, "déjà traité");
  assert.equal(repairNeeded({ ...base, draft: true, mergeable: "CONFLICTING" } as PrStatus), null, "un brouillon n'est pas réparé");
});

test("PR d'auto-amélioration « Sensible » : jamais fusionnée seule", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "clark", path: repo("clark") })) as any;
  const g = store.dev.createGroup({ projectId: p.id, title: "Auto-amélioration : erreur du journal", instruction: "Corrige", engine: null, planWorktree: join(root, "plan") });
  // Branche absente : le diff ne se vérifie pas, la PR est marquée « Sensible » par prudence.
  store.dev.updateGroup(g, { status: "integrated", branch: "clark/inexistante", pr_url: "https://github.com/demo/site-demo/pull/99" });
  assert.equal(await sensitivePr(hub, { kind: "group", id: g }, "h1"), true);
  const id = store.dev.create({ projectId: p.id, title: "Ordinaire", instruction: "Ordinaire", engine: null, branch: "clark/x", worktree: join(root, "x"), status: "accepted" });
  assert.equal(await sensitivePr(hub, { kind: "task", id }, "h1"), false);
  void autopilotBlocker;
});

test("« laisse-la ouverte pour ma relecture » : reconnu dans la consigne, sans confondre avec une autre demande", () => {
  for (const yes of [
    "Si la retouche est vérifiée, ouvre une nouvelle PR qui contient uniquement cette modification et laisse-la ouverte pour ma relecture.",
    "Laisse la PR ouverte, je la relis ce soir",
    "garde cette PR ouverte",
    "Ne la fusionne pas.",
    "ouvre la PR sans la merger",
    "Je la fusionnerai moi-même",
    "pas de fusion automatique pour celle-ci",
  ])
    assert.ok(wantsPrOpen(yes), yes);
  for (const no of ["Laisse la PR #14 et sa branche Analytics intactes.", "Garde le menu ouvert sur mobile", "Fusionne-la quand la CI est verte", "Ouvre une PR"]) assert.equal(wantsPrOpen(no), false, no);
});

test("PR #17 : « laisse-la ouverte pour ma relecture » prime sur la fusion automatique (réparation, CI verte, redémarrage, retouche)", async () => {
  process.env.CLARK_AUTO_CODE = "tout";
  writeFileSync(process.env.FAKE_GH_STATE!, JSON.stringify({ prs: {}, next: 17 }));
  const { hub, store, journal, conversation, said } = setup();
  const p = (await addProject(hub, { name: "portfolio", path: repo("portfolio"), testCommand: "true" })) as any;
  const r = startDevTask(hub, {
    projectId: p.id,
    instruction: "Pars de `main` sur une nouvelle branche pour cette retouche mobile. Laisse la PR #14 et sa branche Analytics intactes. Si la retouche est vérifiée, ouvre une nouvelle PR qui contient uniquement cette modification et laisse-la ouverte pour ma relecture.",
  }) as any;
  const ref = { kind: "task" as const, id: r.id };
  assert.match(store.dev.get(r.id)!.pr_hold ?? "", /laisse-la ouverte pour ma relecture/, "retenue sur la tâche dès le lancement");
  await until(() => Boolean(store.dev.get(r.id)!.pr_url));
  assert.match(said(), /PR ouverte.*Tu as demandé de la laisser ouverte pour ta relecture : je ne la fusionne pas/s);
  const n = Number(store.dev.get(r.id)!.pr_url!.split("/").pop());
  const merged = () => Boolean(JSON.parse(readFileSync(process.env.FAKE_GH_STATE!, "utf8")).prs[n].merged);

  // CI rouge : la réparation se fait quand même (une tâche de suivi poussée sur la PR)…
  await refreshPr(hub, ref);
  await until(() => store.dev.followUps(`task:${r.id}`).length === 1);
  const fix = store.dev.followUps(`task:${r.id}`)[0];
  await acceptedForReal(store, fix.id);
  // … mais, verte et approuvée, elle n'est pas fusionnée.
  await refreshPr(hub, ref);
  assert.equal(merged(), false, "pas fusionnée malgré la CI verte");
  assert.match(said(), /prête à fusionner \(CI verte, sans conflit\)\. Tu as demandé de la laisser ouverte pour ta relecture : je ne la fusionne pas/);
  assert.match(JSON.stringify(await mergePr(hub, ref, "auto")), /laisser ouverte pour ta relecture/);

  // Redémarrage : un nouveau hub sur la même base relit la consigne. Même une tâche d'avant la colonne
  // (pr_hold vide) est couverte : la consigne d'origine est relue.
  const again = createHub({ config, store, journal, conversation }, {});
  store.db.prepare("UPDATE dev_tasks SET pr_hold = NULL WHERE id = ?").run(r.id);
  assert.ok(prHold(again, ref), "relue depuis la consigne d'origine");
  await refreshPr(again, ref);
  assert.equal(merged(), false, "toujours ouverte après le redémarrage");

  // Retouche : la tâche rouvre sur la branche de la PR ; pendant ce temps, rien ne se fusionne, et la
  // nouvelle version, poussée sur la PR, reste elle aussi en attente de Camille.
  assert.equal(await messageDevTask(hub, r.id, "Ajoute aussi une marge sous le titre"), "done");
  assert.match(autoMergeHold(hub, ref) ?? "", /relecture/);
  await until(() => store.dev.get(r.id)!.status === "accepted" && Boolean(store.dev.get(r.id)!.commit), 40_000);
  await refreshPr(hub, ref);
  assert.equal(merged(), false, "toujours ouverte après la retouche");

  // Le clic de Camille, lui, fusionne.
  const m = await mergePr(hub, ref, "user");
  assert.ok(typeof m === "object" && "ok" in m, JSON.stringify(m));
  assert.equal(merged(), true);
});

test("retouche en cours sur une tâche dont la PR est ouverte : ni fusion ni réparation automatiques", async () => {
  const { hub, store } = setup();
  const p = (await addProject(hub, { name: "retouche", path: repo("retouche") })) as any;
  const id = store.dev.create({ projectId: p.id, title: "Rouverte", instruction: "Ajoute un pied de page", engine: null, branch: "clark/r", worktree: join(root, "r"), status: "working" });
  store.dev.update(id, { pr_url: "https://github.com/demo/site-demo/pull/40" });
  assert.match(autoMergeHold(hub, { kind: "task", id }) ?? "", /retouche est en cours/);
  store.dev.update(id, { status: "accepted" });
  assert.equal(autoMergeHold(hub, { kind: "task", id }), null);
  // Camille peut la garder pour lui, puis rendre la main.
  setPrHold(hub, { kind: "task", id }, "bouton");
  assert.match(autoMergeHold(hub, { kind: "task", id }) ?? "", /relecture/);
  setPrHold(hub, { kind: "task", id }, null);
  assert.equal(autoMergeHold(hub, { kind: "task", id }), null);
});
