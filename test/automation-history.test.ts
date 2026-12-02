import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { automationHistoryPage, startWeb } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { automationHistory, runOutcome, sqliteUtc } from "../src/scheduler/automation-history.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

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

function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const fake = (async () => ({ text: "", costUsd: 0, status: "done" })) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake } });
  return { store, journal, hub };
}

const NOW = new Date("2026-12-02T14:00:00Z");
const ago = (hours: number, plusSeconds = 0) => sqliteUtc(new Date(NOW.getTime() - hours * 3_600_000 + plusSeconds * 1000));

/** Une exécution posée à la main, à une date donnée, avec sa tâche si besoin. */
function addRun(
  s: ReturnType<typeof setup>,
  automationId: number,
  at: string,
  run: { status?: string; phase?: string | null; note?: string | null; manual?: boolean },
  task?: { status: string; seconds: number; outcome?: string },
  devStatus?: string,
) {
  let taskId: number | null = null;
  if (task) {
    taskId = s.journal.create(1, "chat", "x");
    const end = sqliteUtc(new Date(Date.parse(`${at.replace(" ", "T")}Z`) + task.seconds * 1000));
    s.store.db.prepare("UPDATE tasks SET status = ?, created_at = ?, updated_at = ?, outcome = ? WHERE id = ?").run(task.status, at, end, task.outcome ?? null, taskId);
  }
  let devId: number | null = null;
  if (devStatus) {
    const project = s.store.dev.addProject({ name: `p${Math.random()}`, path: `/tmp/p${Math.random()}`, baseBranch: "main" });
    devId = s.store.dev.create({ projectId: project, title: "t", instruction: "i", engine: null, branch: "b", worktree: "/tmp/w", status: devStatus as any });
  }
  s.store.db
    .prepare("INSERT INTO automation_runs (automation_id, slot, manual, status, phase, note, task_id, dev_task_id, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)")
    .run(automationId, run.manual ? 1 : 0, run.status ?? "started", run.phase ?? null, run.note ?? null, taskId, devId, at);
}

test("historique : chaque issue suit le statut réel, les interruptions à part des échecs", () => {
  const t = (status: string, seconds: number, outcome: "quiet" | "failed" | null = null) => ({ status, created_at: "2026-12-01 09:00:00", updated_at: sqliteUtc(new Date(Date.parse("2026-12-01T09:00:00Z") + seconds * 1000)), outcome });
  const run = { status: "started" as const, phase: null, note: null };
  assert.deepEqual(runOutcome(run, t("done", 184)), { outcome: "success", seconds: 184 });
  assert.deepEqual(runOutcome(run, t("done", 0)), { outcome: "success", seconds: 0 }, "zéro reste zéro");
  assert.deepEqual(runOutcome({ ...run, status: "skipped", note: "Rien de neuf." }, t("done", 12, "quiet")), { outcome: "success", seconds: 12 }, "« rien de neuf » : la tâche a bien tourné");
  assert.deepEqual(runOutcome({ ...run, status: "failed" }, t("done", 30, "failed")), { outcome: "failed", seconds: 30 }, "compte rendu « pas abouti »");
  assert.deepEqual(runOutcome({ ...run, status: "failed" }, t("failed", 47)), { outcome: "failed", seconds: 47 });
  assert.deepEqual(runOutcome({ ...run, status: "failed" }, t("abandoned", 600)), { outcome: "interrupted", seconds: null }, "abandonnée : interrompue, pas en échec");
  assert.deepEqual(runOutcome(run, t("needs_check", 600)), { outcome: "interrupted", seconds: null });
  assert.deepEqual(runOutcome(run, t("running", 5)), { outcome: "running", seconds: null });
  assert.deepEqual(runOutcome({ status: "failed", phase: null, note: "Interrompue par un arrêt de Clark le 1 déc. à 09:01. Relancée si elle est encore dans les temps." }), { outcome: "interrupted", seconds: null });
  assert.deepEqual(runOutcome({ status: "failed", phase: null, note: "Projet introuvable (retiré ?)." }), { outcome: "failed", seconds: null });
  assert.deepEqual(runOutcome({ status: "skipped", phase: null, note: "Pré-vérification : code 1" }), { outcome: "skipped", seconds: null });
  assert.deepEqual(runOutcome({ status: "started", phase: "precheck", note: null }), { outcome: "running", seconds: null });
  assert.deepEqual(runOutcome(run, null, { status: "review" }), { outcome: "success", seconds: null }, "tâche dev : durée inconnue, pas inventée");
  assert.deepEqual(runOutcome(run, null, { status: "failed" }), { outcome: "failed", seconds: null });
  assert.deepEqual(runOutcome(run, null, { status: "working" }), { outcome: "running", seconds: null });
});

test("historique : les comptes portent sur toute la période, pages suivantes comprises", () => {
  const runs = Array.from({ length: 45 }, (_, i) => ({
    id: 45 - i,
    automation_id: 1,
    slot: null,
    manual: 0,
    status: (i % 9 === 0 ? "failed" : "started") as "failed" | "started",
    phase: null,
    note: i % 9 === 0 ? (i % 2 ? "Interrompue par un arrêt de Clark" : "Projet introuvable") : null,
    task_id: i % 9 === 0 ? null : i,
    dev_task_id: null,
    created_at: "2026-12-01 09:00:00",
    name: "Veille",
  }));
  const lookup = { task: () => ({ status: "done", created_at: "2026-12-01 09:00:00", updated_at: "2026-12-01 09:01:00" }), dev: () => null };
  const p1 = automationHistory(runs, lookup, { days: 30, from: "x", page: 1 });
  const p3 = automationHistory(runs, lookup, { days: 30, from: "x", page: 3 });
  assert.equal(p1.total, 45);
  assert.equal(p1.pages, 3);
  assert.equal(p1.rows.length, 20);
  assert.equal(p3.rows.length, 5);
  assert.deepEqual(p1.counts, p3.counts, "mêmes comptes sur chaque page");
  // i = 0, 9, 18, 27, 36 : pairs (0, 18, 36) en échec, impairs (9, 27) interrompus.
  assert.equal(p1.counts.failed, 3);
  assert.equal(p1.counts.interrupted, 2);
  assert.equal(p1.counts.success, 40);
  assert.equal(automationHistory(runs, lookup, { days: 30, from: "x", page: 99 }).page, 3, "une page trop loin revient à la dernière");
  assert.equal(automationHistory([], lookup, { days: 7, from: "x", page: 1 }).pages, 1, "vide : une page, aucune ligne");
});

test("historique : la période filtre les exécutions, les plus récentes d'abord", () => {
  const s = setup();
  const a = s.store.automations.create({ name: "Veille du soir", prompt: "Fais la veille", frequency: "daily", time: "21:00" });
  const b = s.store.automations.create({ name: "Point", prompt: "Fais le point", frequency: "daily", time: "09:00" });
  addRun(s, a, ago(2), {}, { status: "done", seconds: 0 });
  addRun(s, b, ago(30), { status: "failed", note: "Interrompue par un arrêt de Clark le 1 déc." });
  addRun(s, a, ago(24 * 10), { status: "failed" }, { status: "failed", seconds: 47 });
  addRun(s, b, ago(24 * 40), {}, { status: "done", seconds: 3725 });
  addRun(s, a, ago(24 * 100), {}, { status: "done", seconds: 10 });
  addRun(s, b, ago(1), { status: "skipped", note: "Pré-vérification : code 1" });
  addRun(s, b, ago(3), {}, undefined, "review");

  const week = automationHistoryPage(s.hub, 7, 1, NOW);
  assert.equal(week.total, 4);
  assert.deepEqual(
    week.rows.map((r) => [r.name, r.outcome, r.seconds]),
    [
      ["Point", "skipped", null],
      ["Veille du soir", "success", 0],
      ["Point", "success", null],
      ["Point", "interrupted", null],
    ],
    "plus récentes d'abord (par date), durée nulle gardée à 0, inconnue à null",
  );
  assert.deepEqual([week.counts.success, week.counts.interrupted, week.counts.failed, week.counts.skipped], [2, 1, 0, 1]);

  const month = automationHistoryPage(s.hub, 30, 1, NOW);
  assert.equal(month.total, 5);
  assert.equal(month.counts.failed, 1);
  assert.equal(automationHistoryPage(s.hub, 90, 1, NOW).total, 6, "100 jours : hors période");
});

test("historique : la route lit une période et une page, et refuse le reste", async () => {
  const s = setup();
  const a = s.store.automations.create({ name: "Veille", prompt: "Fais la veille", frequency: "daily", time: "21:00" });
  const now = new Date();
  for (let i = 0; i < 23; i++) addRun(s, a, sqliteUtc(new Date(now.getTime() - (i + 1) * 3_600_000)), {}, { status: i === 0 ? "failed" : "done", seconds: i });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const web = await startWeb(s.hub, { port });
  const get = (path: string) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method: "GET", headers: { Host: `localhost:${port}` } }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data || "{}") }));
      });
      req.on("error", reject);
      req.end();
    });
  try {
    const p2 = await get("/api/automations/history?jours=7&page=2");
    assert.equal(p2.status, 200);
    assert.equal(p2.body.total, 23);
    assert.equal(p2.body.pages, 2);
    assert.equal(p2.body.rows.length, 3);
    assert.equal(p2.body.counts.failed, 1, "l'échec de la page 1 est compté sur la page 2");
    assert.equal(p2.body.counts.success, 22);
    assert.equal((await get("/api/automations/history?jours=12")).status, 400);
    assert.equal((await get("/api/automations/history?jours=30&page=0")).status, 400);
    assert.equal((await get("/api/automations/history")).body.days, 30, "30 jours par défaut");
  } finally {
    await web.close();
  }
});
