import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { TEAM_LABEL } from "../src/core/team.ts";
import { snapshot, startWeb } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { failureCard, GROUP_WINDOW, normalizeError, sanitizeLine, UNKNOWN_STEP } from "../src/scheduler/failure-card.ts";
import type { AutomationKind } from "../src/scheduler/automations.ts";
import { TaskJournal, type StepStatus } from "../src/tasks/journal.ts";

/**
 * Fiches d'échec. Les données sont des fixtures anonymisées, reprises de la forme réelle des
 * enregistrements (automation_runs, tasks, steps) et des messages fixes écrits par Codex :
 *  1. « Veille du soir » (message, Codex) : flux coupé par Codex en cours de tour ;
 *  2. « Tri des mails » (équipe, Codex) : la même erreur, avec une autre adresse et un autre identifiant ;
 *  3. « Point du matin » (message, Codex) : tour interrompu avant la fin.
 */

const config: Config = {
  telegram: null,
  hasApiKey: true,
  engine: "claude",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: 0,
  model: "claude-opus-5-5",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
};

// La vue de l'historique lit aussi les skills du dossier personnel : un dossier vide, pour ne dépendre que de ce test.
process.env.CLARK_CLAUDE_SKILLS_DIR = join(mkdtempSync(join(tmpdir(), "clark-fiche-")), "skills");

function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute: typeof executeTask = async (deps, taskId) => {
    deps.journal.finish(taskId, "done", "Fait.", 0);
    return { text: "Fait.", costUsd: 0, status: "done" };
  };
  const hub = createHub({ config, store, journal, conversation }, { execute });
  let n = 0;
  /** Une automatisation (en pause : rien ne part tout seul). */
  const automation = (name: string, kind: AutomationKind = "chat") =>
    store.automations.create({ name, prompt: "Consigne de test", frequency: "daily", time: "09:00", kind, engine: "codex", enabled: false, ...(kind === "team" ? { team: true } : {}) });
  /** Une étape enregistrée comme le fait le moteur. */
  const step = (taskId: number, tool: string, input: unknown, status: StepStatus, output?: string) => {
    const id = `item-${++n}`;
    journal.announceStep({ taskId, toolUseId: id, tool, input, tier: "workspace" });
    if (status === "done" || status === "error") journal.completeStep(id, output ?? "ok", status === "error");
    else if (status !== "running") journal.recordStep({ taskId, toolUseId: id, tool, input, tier: "ask", status });
  };
  /** Une exécution avec sa tâche Codex, finie comme Codex la finit. */
  const run = (automationId: number, result: string, opts: { status?: "failed" | "needs_check" | "abandoned"; team?: boolean; endReason?: "interrupted" | "stopped" | "error"; steps?: (taskId: number) => void } = {}) => {
    const runId = store.automations.startRun(automationId, null, false);
    const taskId = journal.create(9_000_000, opts.team ? TEAM_LABEL : "chat", "Consigne de test");
    let stepsOn = taskId;
    if (opts.team) {
      stepsOn = journal.create(9_000_000, "chercheur", "mission", taskId);
      journal.setEngine(stepsOn, "codex");
    } else journal.setEngine(taskId, "codex");
    journal.startAttempt(taskId);
    opts.steps?.(stepsOn);
    journal.finish(taskId, opts.status ?? "failed", result, 0);
    if (opts.endReason) journal.setEndReason(taskId, opts.endReason);
    store.automations.updateRun(runId, { task_id: taskId, phase: null, status: "failed", note: result.slice(0, 300) });
    return { runId, taskId };
  };
  return { store, journal, hub, automation, run, step };
}

const STREAM = (q: string) => `Codex a échoué : stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses?${q})`;

test("fixtures : même erreur dans deux types d'automatisation, regroupée ; l'interruption à part", () => {
  const { store, automation, run, step } = setup();
  const veille = automation("Veille du soir");
  const tri = automation("Tri des mails", "team");
  const point = automation("Point du matin");

  const a = run(veille, STREAM("session=8f2a91c0d4e5b6a7"), {
    endReason: "error",
    steps: (t) => {
      step(t, "mcp__memory__recall", { query: "veille clark" }, "done");
      step(t, "WebFetch", { url: "https://news.example.org/rss?token=abc" }, "done");
    },
  });
  const b = run(tri, STREAM("session=19ab33ff00cc1122"), {
    team: true,
    endReason: "error",
    steps: (t) => step(t, "mcp__memory__mail_search", { query: "from:someone@example.com" }, "done"),
  });
  const c = run(point, "Je me suis arrêté avant la fin. Dis-moi si je continue.", {
    endReason: "interrupted",
    steps: (t) => {
      step(t, "Read", { file_path: "/Users/someone/Developer/projet/notes.md" }, "done");
      step(t, "Bash", { command: "npm test" }, "running");
    },
  });

  const fa = failureCard(store.db, a.runId)!;
  assert.equal(fa.outcome, "failed");
  assert.equal(fa.engine, "codex");
  assert.equal(fa.traces, "ok");
  assert.equal(fa.lastSuccess?.text, "lit news.example.org", "la dernière étape explicitement réussie");
  assert.equal(fa.firstError.step, UNKNOWN_STEP, "Codex coupé entre deux étapes : pas d'étape en faute");
  assert.match(fa.firstError.message!, /^stream disconnected before completion/);
  assert.doesNotMatch(fa.firstError.message!, /session=/, "le paramètre de l'adresse est masqué");
  assert.ok(fa.group);
  assert.equal(fa.group.count, 2, "la même cause, deux automatisations");
  assert.deepEqual(fa.group.kinds.sort(), ["message", "équipe"]);
  assert.deepEqual(fa.group.runs.map((r) => r.runId).sort(), [a.runId, b.runId].sort(), "accès aux exécutions d'origine");
  assert.equal(fa.group.window, GROUP_WINDOW);

  const fb = failureCard(store.db, b.runId)!;
  assert.equal(fb.engine, "codex", "équipe : le moteur de ses agents");
  assert.equal(fb.lastSuccess?.text, "mails", "une famille privée, sans son contenu");
  assert.doesNotMatch(JSON.stringify(fb), /someone@example\.com/);
  assert.equal(fb.group?.signature, fa.group.signature);

  const fc = failureCard(store.db, c.runId)!;
  assert.equal(fc.outcome, "interrupted");
  assert.equal(fc.interruption, "Le moteur s'est arrêté avant la fin");
  assert.equal(fc.group, null, "une interruption n'est jamais regroupée avec les échecs");
  assert.equal(fc.firstError.step, "commande : npm test", "l'étape en cours au moment de la coupure");
  assert.equal(fc.lastSuccess?.text, "lit Developer/projet/notes.md");
  assert.doesNotMatch(JSON.stringify(fc), /someone/);
  assert.deepEqual(
    fc.log.lines.map((l) => l.status),
    ["réussie", "coupée"],
  );
});

test("erreurs distinctes : jamais fusionnées (codes HTTP, hôtes, étapes différentes)", () => {
  const { store, automation, run, step } = setup();
  const x = automation("Alpha");
  const y = automation("Beta", "team");
  const r429 = run(x, "Codex a échoué : unexpected status 429 Too Many Requests", { endReason: "error" });
  const r500 = run(y, "Codex a échoué : unexpected status 500 Internal Server Error", { team: true, endReason: "error" });
  const host1 = run(x, "Codex a échoué : error sending request for url (https://api.github.com/repos)", { endReason: "error" });
  const host2 = run(x, "Codex a échoué : error sending request for url (https://chatgpt.com/backend-api)", { endReason: "error" });
  // Même message, mais pas à la même étape : causes distinctes.
  const atBash = run(x, "Je me suis arrêté sur une erreur (ENOENT: no such file). Aucune écriture n'était en cours : tu peux renvoyer ta demande.", {
    endReason: "error",
    steps: (t) => step(t, "Bash", { command: "cat x" }, "error", "ENOENT"),
  });
  const atRead = run(x, "Je me suis arrêté sur une erreur (ENOENT: no such file). Aucune écriture n'était en cours : tu peux renvoyer ta demande.", {
    endReason: "error",
    steps: (t) => step(t, "Read", { file_path: "x" }, "error", "ENOENT"),
  });
  const sig = (id: number) => failureCard(store.db, id)!.group!.signature;
  const all = [r429, r500, host1, host2, atBash, atRead].map((r) => sig(r.runId));
  assert.equal(new Set(all).size, all.length, "six causes, six signatures");
  for (const r of [r429, r500, host1, host2, atBash, atRead]) assert.equal(failureCard(store.db, r.runId)!.group!.count, 1);
  assert.equal(failureCard(store.db, atBash.runId)!.firstError.step, "commande : cat x");
  assert.equal(failureCard(store.db, atBash.runId)!.firstError.message, "ENOENT: no such file", "la raison, sans le texte de suivi");

  // Les parties variables (identifiant, date, grand nombre, durée) ne séparent pas la même cause.
  assert.equal(normalizeError("timeout after 30 s on job 123456 at 2026-12-01T10:00:00Z (id 9f8e7d6c5b4a)"), normalizeError("timeout after 45 s on job 654321 at 2026-12-02T11:30:00Z (id 0a1b2c3d4e5f)"));
  assert.notEqual(normalizeError("exit code 1"), normalizeError("exit code 2"));
});

test("erreurs inconnues et anciennes exécutions : états explicites, jamais regroupées", () => {
  const { store, automation, run } = setup();
  const x = automation("Ancienne");
  const y = automation("Autre");
  // Avant les tâches suivies : une exécution sans tâche ni étape, note vague.
  const old1 = store.automations.startRun(x, null, false);
  store.automations.updateRun(old1, { status: "failed", phase: null, note: "Pas abouti." });
  const old2 = store.automations.startRun(y, null, false);
  store.automations.updateRun(old2, { status: "failed", phase: null, note: "Pas abouti." });
  const f1 = failureCard(store.db, old1)!;
  assert.equal(f1.traces, "absent");
  assert.equal(f1.engine, null);
  assert.equal(f1.lastSuccess, null);
  assert.equal(f1.firstError.message, "Pas abouti.");
  assert.equal(f1.group, null, "une cause vague n'est pas regroupée");
  assert.deepEqual(f1.log, { lines: [], omitted: 0 });

  // Tâche sans étapes ni cause de fin (ancienne colonne absente) : « raison inconnue » de Codex.
  const u1 = run(x, "Codex a échoué : raison inconnue");
  const u2 = run(y, "Codex a échoué : raison inconnue");
  const fu = failureCard(store.db, u1.runId)!;
  assert.equal(fu.traces, "partial");
  assert.equal(fu.firstError.step, UNKNOWN_STEP);
  assert.equal(fu.group, null);
  assert.equal(failureCard(store.db, u2.runId)!.group, null);

  // Échec avant la tâche (projet retiré) : étape connue, cause précise.
  const launch = store.automations.startRun(x, null, false);
  store.automations.updateRun(launch, { status: "failed", phase: null, note: "Projet introuvable (retiré ?)." });
  assert.equal(failureCard(store.db, launch)!.firstError.step, "Lancement de l'automatisation");

  // Pas d'échec, pas de fiche.
  const ok = store.automations.startRun(x, null, false);
  store.automations.updateRun(ok, { status: "skipped", phase: null, note: "Rien de neuf." });
  assert.equal(failureCard(store.db, ok), null);
  assert.equal(failureCard(store.db, 999_999), null);
});

test("interruptions : arrêt de Clark, à ta demande, anciens textes sans signal, coupure pendant une écriture", () => {
  const { store, journal, automation, run } = setup();
  const x = automation("Veille");
  // Arrêt de Clark avant la création de la tâche : recoverInterrupted.
  const cut = store.automations.startRun(x, "2026-12-01T09:00", false, "precheck");
  store.automations.recoverInterrupted();
  const fcut = failureCard(store.db, cut)!;
  assert.equal(fcut.outcome, "interrupted");
  assert.equal(fcut.interruption, "Arrêt de Clark avant la création de la tâche");
  assert.equal(fcut.group, null);

  const stopped = run(x, "Arrêté à ta demande avant la fin.", { endReason: "stopped" });
  assert.equal(failureCard(store.db, stopped.runId)!.interruption, "Arrêtée à ta demande");
  // Ancienne tâche, sans cause de fin notée : le message fixe suffit.
  const legacy = run(x, "Je me suis arrêté avant la fin. Dis-moi si je continue.");
  assert.equal(journal.endReason(legacy.taskId), null);
  assert.equal(failureCard(store.db, legacy.runId)!.outcome, "interrupted");
  const recut = run(x, "J'ai été coupé pendant « Veille ».\n\nCette écriture a peut-être déjà eu lieu :\n- commande : x", { status: "needs_check" });
  assert.equal(failureCard(store.db, recut.runId)!.outcome, "interrupted");
  // Erreur avec une écriture incertaine : un échec, pas une interruption.
  const midRun = run(x, "Je me suis arrêté sur une erreur (socket hang up).\n\nCette écriture a peut-être déjà eu lieu :\n- commande : x", { status: "needs_check", endReason: "error" });
  assert.equal(failureCard(store.db, midRun.runId)!.outcome, "failed");
  assert.equal(failureCard(store.db, midRun.runId)!.firstError.message, "socket hang up");

  // Une nouvelle tentative efface la cause de fin de la précédente.
  journal.startAttempt(stopped.taskId);
  assert.equal(journal.endReason(stopped.taskId), null);
});

test("masquage : secrets et données privées masqués, l'extrait non assainissable est omis", () => {
  assert.equal(sanitizeLine("401 with key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA"), "401 with key sk-ant-•••");
  assert.equal(sanitizeLine("Authorization: Bearer abcdefghijklmnop1234"), "Authorization: •••");
  assert.equal(sanitizeLine("curl -H 'Bearer abcdefghijklmnop1234' x"), "curl -H 'Bearer •••' x");
  assert.equal(sanitizeLine("API_KEY=abc123 npm run deploy"), "API_KEY=••• npm run deploy");
  assert.equal(sanitizeLine("api_key=abc123 npm run deploy"), "api_key=••• npm run deploy");
  assert.equal(sanitizeLine("password: hunter2"), "password: •••");
  assert.equal(sanitizeLine("mail refusé pour jean.dupont@example.fr"), "mail refusé pour •••@•••");
  assert.equal(sanitizeLine("ENOENT /Users/jdupont/Documents/x.txt"), "ENOENT ~/Documents/x.txt");
  assert.equal(sanitizeLine("appel au 06 12 34 56 78"), "appel au •••");
  assert.equal(sanitizeLine("carte 4970 1012 3456 7890 refusée"), "carte ••• refusée");
  assert.equal(sanitizeLine("git clone https://user:pass@github.com/x/y"), "git clone https://•••@github.com/x/y");
  assert.equal(sanitizeLine("jeton 9f8e7d6c5b4a39281706f5e4d3c2b1a0ffee"), "jeton •••");
  assert.equal(sanitizeLine("-----BEGIN OPENSSH PRIVATE KEY----- b3BlbnNzaC1rZXk"), null);
  assert.equal(sanitizeLine("x".repeat(500), 50)!.length, 50, "borné");
  assert.equal(sanitizeLine("   "), null);

  const { store, automation, run, step } = setup();
  const x = automation("Déploiement");
  const r = run(x, "Codex a échoué : 401 Unauthorized for jean.dupont@example.fr with token=ghp_abcdefghijklmnopqrstuvwxyz0123", {
    endReason: "error",
    steps: (t) => {
      step(t, "Bash", { command: "export TOKEN=topsecretvalue && ./deploy.sh" }, "done");
      step(t, "Bash", { command: "./publish.sh" }, "error", "-----BEGIN RSA PRIVATE KEY-----\nMIIE...");
    },
  });
  const card = failureCard(store.db, r.runId)!;
  const json = JSON.stringify(card);
  for (const leak of ["jean.dupont", "ghp_abc", "topsecretvalue", "MIIE", "PRIVATE KEY"]) assert.ok(!json.includes(leak), `${leak} ne sort pas`);
  assert.equal(card.lastSuccess?.text, "commande : export TOKEN=••• && ./deploy.sh", "la valeur du jeton est masquée");
  assert.equal(card.firstError.step, "commande : ./publish.sh");
  assert.equal(card.log.lines.length, 2, "les deux étapes, sans la sortie qui contient la clé");
  assert.equal(card.log.omitted, 1, "la sortie non assainissable est omise et comptée");

  // Message entier non assainissable : omis, et pas regroupé.
  const y = run(x, "Codex a échoué : -----BEGIN PRIVATE KEY----- leaked", { endReason: "error" });
  const fy = failureCard(store.db, y.runId)!;
  assert.equal(fy.firstError.message, null);
  assert.equal(fy.firstError.omitted, true);
  assert.equal(fy.group, null);
});

test("périmètre du compteur : échecs seulement, sur les dernières exécutions, l'affichée toujours comptée", () => {
  const { store, automation, run } = setup();
  const x = automation("Veille", "chat");
  const y = automation("Équipe", "team");
  const old = run(x, STREAM("a=1"), { endReason: "error" });
  // Assez d'exécutions sautées pour faire sortir la plus ancienne du périmètre.
  const insert = store.db.prepare("INSERT INTO automation_runs (automation_id, manual, status, note) VALUES (?, 0, 'skipped', 'Rien de neuf.')");
  for (let i = 0; i < GROUP_WINDOW; i++) insert.run(x);
  const recent = run(y, STREAM("b=2"), { team: true, endReason: "error" });
  // Même texte mais interrompue, ou dans une autre exécution qui n'est pas en échec : pas comptée.
  run(x, "Je me suis arrêté avant la fin. Dis-moi si je continue.", { endReason: "interrupted" });

  const card = failureCard(store.db, recent.runId)!;
  assert.equal(card.group?.count, 1, "l'ancienne est hors du périmètre des 200 dernières");
  const oldCard = failureCard(store.db, old.runId)!;
  assert.equal(oldCard.group?.count, 2, "vue depuis l'ancienne : la récente (dans le périmètre) et elle-même");
  assert.ok(oldCard.group?.runs.some((g) => g.runId === old.runId));
});

test("historique des automatisations : le drapeau « fiche » et la route", async () => {
  const { store, hub, automation, run } = setup();
  const x = automation("Veille du soir");
  const failed = run(x, STREAM("s=1"), { endReason: "error" });
  const skipped = store.automations.startRun(x, null, false);
  store.automations.updateRun(skipped, { status: "skipped", phase: null, note: "Rien de neuf." });

  const runs = (snapshot(hub) as any).automations.find((a: any) => a.id === x).runs;
  assert.equal(runs.find((r: any) => r.id === failed.runId).fiche, true);
  assert.equal(runs.find((r: any) => r.id === skipped).fiche, false);

  const port = 20000 + Math.floor(Math.random() * 20000);
  let web: Awaited<ReturnType<typeof startWeb>>;
  try {
    web = await startWeb(hub, { port });
  } catch {
    return; // bac à sable sans serveur local : la route est vérifiée hors du bac à sable
  }
  const get = (path: string) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, headers: { Host: `localhost:${port}` } }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data || "{}") }));
      });
      req.on("error", reject);
      req.end();
    });
  try {
    const ok = await get(`/api/automations/runs/${failed.runId}/fiche`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.outcome, "failed");
    assert.equal((await get(`/api/automations/runs/${skipped}/fiche`)).status, 404);
  } finally {
    await (web as any).close?.();
  }
});
